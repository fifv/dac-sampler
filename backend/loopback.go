package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"time"

	"github.com/coder/websocket"
)

type LoopbackDevice struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Default bool   `json:"default"`
}
type LoopbackFormat struct {
	Rate, Channels, Bits, Align int
	Float                       bool
}

// LOP1 packets are independent of the MCU protocol: 20-byte header followed by
// interleaved float32 LE. No DSP, mixing, resampling or volume changes in Go.
func loopbackPacket(raw []byte, frames int, format LoopbackFormat, flags, sequence uint32) ([]byte, error) {
	if frames < 1 || frames > 65536 || format.Channels < 1 || format.Channels > 8 || format.Rate < 8000 || format.Rate > 384000 ||
		(format.Bits != 16 && format.Bits != 24 && format.Bits != 32) || (format.Float && format.Bits != 32) || format.Align != format.Channels*format.Bits/8 {
		return nil, errors.New("unsupported loopback packet format")
	}
	silent := flags&2 != 0
	if !silent && len(raw) != frames*format.Align {
		return nil, errors.New("incomplete loopback buffer")
	}
	data := make([]byte, 20+frames*format.Channels*4)
	copy(data, "LOP1")
	binary.LittleEndian.PutUint32(data[4:], uint32(format.Rate))
	binary.LittleEndian.PutUint16(data[8:], uint16(format.Channels))
	binary.LittleEndian.PutUint16(data[10:], uint16(flags&3))
	binary.LittleEndian.PutUint32(data[12:], uint32(frames))
	binary.LittleEndian.PutUint32(data[16:], sequence)
	if silent {
		return data, nil
	}
	for i := 0; i < frames*format.Channels; i++ {
		offset := i * format.Bits / 8
		var value float32
		switch {
		case format.Float:
			value = math.Float32frombits(binary.LittleEndian.Uint32(raw[offset:]))
		case format.Bits == 16:
			value = float32(int16(binary.LittleEndian.Uint16(raw[offset:]))) / 32768
		case format.Bits == 24:
			word := int32(raw[offset]) | int32(raw[offset+1])<<8 | int32(raw[offset+2])<<16
			value = float32(word<<8>>8) / 8388608
		case format.Bits == 32:
			value = float32(int32(binary.LittleEndian.Uint32(raw[offset:]))) / 2147483648
		}
		if math.IsNaN(float64(value)) || math.IsInf(float64(value), 0) {
			return nil, errors.New("non-finite loopback sample")
		}
		binary.LittleEndian.PutUint32(data[20+i*4:], math.Float32bits(value))
	}
	return data, nil
}

func (a *API) loopbackDevices(w http.ResponseWriter, r *http.Request) {
	devices, err := listLoopbackDevices()
	if err != nil {
		apiError(w, 503, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"devices": devices})
}
func (a *API) loopbackSocket(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("device")
	if id == "" || len(id) > 1024 {
		apiError(w, 400, "Select a named loopback device")
		return
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(1024)
	ctx, cancel := context.WithCancel(conn.CloseRead(r.Context()))
	defer cancel()
	// Capture must never block behind a slow browser while holding a WASAPI buffer.
	queue := make(chan []byte, 32)
	done := make(chan error, 1)
	go func() {
		done <- captureLoopback(ctx, id, func(packet []byte) error {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case queue <- packet:
				return nil
			default:
				return errors.New("Loopback consumer is too slow; restart monitoring")
			}
		})
	}()
	defer func() { cancel(); <-done }()
	write := func(kind websocket.MessageType, data []byte) error {
		c, stop := context.WithTimeout(ctx, time.Second)
		defer stop()
		return conn.Write(c, kind, data)
	}
	for {
		select {
		case <-ctx.Done():
			return
		case packet := <-queue:
			if err := write(websocket.MessageBinary, packet); err != nil {
				return
			}
		case err := <-done:
			done <- err // leave completion for deferred cleanup
			if err != nil && ctx.Err() == nil {
				data, _ := json.Marshal(map[string]string{"error": fmt.Sprintf("Loopback stopped: %v", err)})
				_ = write(websocket.MessageText, data)
			}
			return
		}
	}
}
