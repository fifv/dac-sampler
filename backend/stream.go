package main

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/coder/websocket"
)

var errSlowConsumer = errors.New("slow stream consumer")

const streamBatchBytes = 16 * 1024
const streamBatchDelay = 20 * time.Millisecond

// Coalesce raw serial fragments without interpreting the audio protocol. Each
// browser gets its own bounded queue and writer; a stalled one cannot block CDC.
func forwardStream(ctx context.Context, s *subscriber, write func(websocket.MessageType, []byte) error) error {
	var previous Status
	batch := make([]byte, 0, streamBatchBytes)
	timer := time.NewTimer(streamBatchDelay)
	timer.Stop()
	defer timer.Stop()
	var deadline <-chan time.Time
	flush := func() error {
		timer.Stop()
		deadline = nil
		if len(batch) == 0 {
			return nil
		}
		err := write(websocket.MessageBinary, batch)
		batch = batch[:0]
		return err
	}
	for {
		select {
		case <-s.done:
			return errSlowConsumer
		default:
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-s.done:
			return errSlowConsumer
		case <-deadline:
			if err := flush(); err != nil {
				return err
			}
		case e := <-s.queue:
			if len(e.data) == 0 || e.status.State != previous.State || e.status.SessionID != previous.SessionID {
				// Finish the old session's bytes before announcing any transition.
				if err := flush(); err != nil {
					return err
				}
				b, _ := json.Marshal(e.status)
				if err := write(websocket.MessageText, b); err != nil {
					return err
				}
				previous = e.status
			}
			if len(e.data) == 0 {
				continue
			}
			if len(batch)+len(e.data) > streamBatchBytes {
				if err := flush(); err != nil {
					return err
				}
			}
			if len(batch) == 0 {
				timer.Reset(streamBatchDelay)
				deadline = timer.C
			}
			batch = append(batch, e.data...)
			if len(batch) >= streamBatchBytes {
				if err := flush(); err != nil {
					return err
				}
			}
		}
	}
}
