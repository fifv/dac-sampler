package main

import (
	"context"
	"encoding/binary"
	"errors"
	"math"
	"net/http/httptest"
	"os"
	"testing"
	"time"
)

func TestLoopbackRouteValidation(t *testing.T) {
	a := &API{}
	for _, origin := range []string{"https://example.org", "http://192.168.1.20:5161", "null"} {
		r := httptest.NewRequest("GET", "http://192.168.1.20:18787/ws/loopback", nil)
		r.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		a.Handler().ServeHTTP(w, r)
		if w.Code != 400 || w.Header().Get("Access-Control-Allow-Origin") != "*" {
			t.Fatalf("%s did not reach device validation: %d", origin, w.Code)
		}
	}
	r := httptest.NewRequest("GET", "http://127.0.0.1:18787/ws/loopback", nil)
	w := httptest.NewRecorder()
	a.Handler().ServeHTTP(w, r)
	if w.Code != 400 {
		t.Fatalf("Missing device accepted: %d", w.Code)
	}
}

func TestLoopbackPCMAndFloat(t *testing.T) {
	for _, bits := range []int{16, 24, 32} {
		raw := make([]byte, bits/8*2)
		raw[bits/8-1] = 0x80
		raw[len(raw)-1] = 0x40
		packet, err := loopbackPacket(raw, 1, LoopbackFormat{48000, 2, bits, bits / 4, false}, 1, 42)
		if err != nil {
			t.Fatal(err)
		}
		if string(packet[:4]) != "LOP1" || binary.LittleEndian.Uint32(packet[16:]) != 42 || binary.LittleEndian.Uint16(packet[10:]) != 1 {
			t.Fatal("bad packet header")
		}
		if math.Float32frombits(binary.LittleEndian.Uint32(packet[20:])) != -1 || math.Float32frombits(binary.LittleEndian.Uint32(packet[24:])) != .5 {
			t.Fatalf("bad %d-bit PCM conversion", bits)
		}
	}
	raw := make([]byte, 4)
	binary.LittleEndian.PutUint32(raw, math.Float32bits(-.125))
	packet, err := loopbackPacket(raw, 1, LoopbackFormat{96000, 1, 32, 4, true}, 0, 0)
	if err != nil || math.Float32frombits(binary.LittleEndian.Uint32(packet[20:])) != -.125 {
		t.Fatal("float conversion", err)
	}
	packet, err = loopbackPacket(nil, 2, LoopbackFormat{48000, 2, 32, 8, true}, 2, 0)
	if err != nil || len(packet) != 36 || binary.LittleEndian.Uint32(packet[20:]) != 0 {
		t.Fatal("silent packet", err)
	}
	binary.LittleEndian.PutUint32(raw, math.Float32bits(float32(math.NaN())))
	if _, err := loopbackPacket(raw, 1, LoopbackFormat{48000, 1, 32, 4, true}, 0, 0); err == nil {
		t.Fatal("accepted NaN")
	}
	if _, err := loopbackPacket(nil, 1, LoopbackFormat{48000, 2, 32, 8, true}, 0, 0); err == nil {
		t.Fatal("accepted missing samples")
	}
}
func TestLoopbackMixFormat(t *testing.T) {
	data := make([]byte, 40)
	binary.LittleEndian.PutUint16(data, 0xfffe)
	binary.LittleEndian.PutUint16(data[2:], 2)
	binary.LittleEndian.PutUint32(data[4:], 96000)
	binary.LittleEndian.PutUint16(data[12:], 8)
	binary.LittleEndian.PutUint16(data[14:], 32)
	binary.LittleEndian.PutUint16(data[16:], 22)
	binary.LittleEndian.PutUint32(data[24:], 3)
	copy(data[28:], []byte{0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71})
	f, err := parseLoopbackFormat(data)
	if err != nil || f.Rate != 96000 || !f.Float || f.Channels != 2 {
		t.Fatal(f, err)
	}
	data[24] = 99
	if _, err := parseLoopbackFormat(data); err == nil {
		t.Fatal("accepted unknown subformat")
	}
	if _, err := parseLoopbackFormat(data[:17]); err == nil {
		t.Fatal("accepted truncated format")
	}
}
func TestLoopbackHardwareSmoke(t *testing.T) {
	if os.Getenv("DAC_SAMPLER_LOOPBACK_SMOKE") != "1" {
		t.Skip("explicit local hardware check only")
	}
	devices, err := listLoopbackDevices()
	if err != nil {
		t.Fatal(err)
	}
	var chosen LoopbackDevice
	for _, device := range devices {
		t.Logf("Output: %s (default=%v)", device.Name, device.Default)
		if device.Default {
			chosen = device
		}
	}
	if chosen.ID == "" {
		t.Fatal("No default output")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	packets, nonzero := 0, 0
	err = captureLoopback(ctx, chosen.ID, func(packet []byte) error {
		packets++
		for i := 20; i < len(packet); i += 4 {
			if math.Abs(float64(math.Float32frombits(binary.LittleEndian.Uint32(packet[i:])))) > 1e-6 {
				nonzero++
			}
		}
		return nil
	})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal(err)
	}
	if packets == 0 {
		t.Fatal("No loopback data")
	}
	t.Logf("Captured %d packets, %d nonzero samples from %s; stopped at deadline", packets, nonzero, chosen.Name)
}
