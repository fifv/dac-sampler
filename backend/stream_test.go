package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestStreamBatchesBytesWithoutChangingOrder(t *testing.T) {
	s := &subscriber{queue: make(chan event, 1002), done: make(chan struct{})}
	status := Status{Type: "status", State: "connected", SessionID: 1}
	s.queue <- event{status: status}
	var expected []byte
	for i := range 1000 {
		data := bytes.Repeat([]byte{byte(i)}, 64)
		expected = append(expected, data...)
		s.queue <- event{status: status, data: data}
	}
	s.queue <- event{status: status}
	var actual []byte
	texts, binaries := 0, 0
	err := forwardStream(context.Background(), s, func(kind websocket.MessageType, data []byte) error {
		if kind == websocket.MessageText {
			texts++
			if texts == 2 {
				return io.EOF
			}
		} else {
			binaries++
			if len(data) > streamBatchBytes {
				t.Fatal("unbounded batch")
			}
			actual = append(actual, data...)
		}
		return nil
	})
	if !errors.Is(err, io.EOF) || !bytes.Equal(actual, expected) || binaries > 8 {
		t.Fatalf("batching: %v, %d messages, %d/%d bytes", err, binaries, len(actual), len(expected))
	}
}

func TestStreamFlushesBeforeSessionTransition(t *testing.T) {
	s := &subscriber{queue: make(chan event, 6), done: make(chan struct{})}
	first := Status{Type: "status", State: "connected", SessionID: 1}
	second := first
	second.SessionID = 2
	s.queue <- event{status: first}
	s.queue <- event{status: first, data: []byte{1, 2}}
	s.queue <- event{status: first, data: []byte{3}}
	s.queue <- event{status: second}
	s.queue <- event{status: second, data: []byte{4, 5}}
	s.queue <- event{status: second}
	var session uint64
	var got [2][]byte
	texts := 0
	err := forwardStream(context.Background(), s, func(kind websocket.MessageType, data []byte) error {
		if kind == websocket.MessageText {
			var status Status
			if err := json.Unmarshal(data, &status); err != nil {
				t.Fatal(err)
			}
			session = status.SessionID
			texts++
			if texts == 3 {
				return io.EOF
			}
		} else {
			if session < 1 || session > 2 {
				t.Fatal("data before status")
			}
			got[session-1] = append(got[session-1], data...)
		}
		return nil
	})
	if !errors.Is(err, io.EOF) || !bytes.Equal(got[0], []byte{1, 2, 3}) || !bytes.Equal(got[1], []byte{4, 5}) {
		t.Fatalf("mixed sessions: %v %v", got, err)
	}
}

func TestStreamFlushesSparseDataOnTimer(t *testing.T) {
	s := &subscriber{queue: make(chan event, 1), done: make(chan struct{})}
	s.queue <- event{status: Status{State: "connected", SessionID: 1}, data: []byte{42}}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	got := false
	err := forwardStream(ctx, s, func(kind websocket.MessageType, data []byte) error {
		if kind == websocket.MessageBinary {
			got = bytes.Equal(data, []byte{42})
			return io.EOF
		}
		return nil
	})
	if !got || !errors.Is(err, io.EOF) {
		t.Fatalf("sparse fragment not flushed: %v", err)
	}
}

func TestSlowClientDoesNotInterruptHealthyClient(t *testing.T) {
	m := newManager(defaultConfig(), &fakeDriver{})
	m.queueSize = 2
	m.status.SessionID = 7
	m.status.State = "connected"
	slow, fast := m.Subscribe(), m.Subscribe()
	<-slow.queue
	<-fast.queue
	for i := byte(1); i <= 4; i++ {
		m.mu.Lock()
		m.broadcastLocked([]byte{i})
		m.mu.Unlock()
		e := <-fast.queue
		if !bytes.Equal(e.data, []byte{i}) || e.status.SessionID != 7 || e.status.State != "connected" {
			t.Fatalf("healthy stream changed: %+v", e)
		}
	}
	select {
	case <-slow.done:
	default:
		t.Fatal("slow client not removed")
	}
	select {
	case <-fast.done:
		t.Fatal("healthy client removed")
	default:
	}
	if m.Status().DroppedBytes != 3 || m.Status().Clients != 1 {
		t.Fatal(m.Status())
	}
}
