package main

import (
	"context"
	"encoding/json"
	"github.com/coder/websocket"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"
)

type controlDevice struct {
	ID     string          `json:"id"`
	Name   string          `json:"name"`
	Online bool            `json:"online"`
	State  json.RawMessage `json:"state"`
	send   chan any
	cancel context.CancelFunc
}
type controlLease struct {
	DeviceID string `json:"deviceId"`
	RunID    string `json:"runId"`
	Kind     string `json:"kind"`
}
type controlPending struct {
	from, to string
	timer    *time.Timer
	action   string
}
type controlHub struct {
	mu      sync.Mutex
	devices map[string]*controlDevice
	pending map[string]controlPending
	lease   *controlLease
}
type controlMessage struct {
	Type    string          `json:"type"`
	ID      string          `json:"id"`
	Name    string          `json:"name"`
	To      string          `json:"to"`
	Action  string          `json:"action"`
	Error   string          `json:"error"`
	Payload json.RawMessage `json:"payload"`
	State   json.RawMessage `json:"state"`
}

func newControlHub() *controlHub {
	return &controlHub{devices: map[string]*controlDevice{}, pending: map[string]controlPending{}}
}
func (h *controlHub) send(d *controlDevice, v any) {
	if d != nil && d.Online {
		select {
		case d.send <- v:
		default:
			d.cancel()
		}
	}
}
func (h *controlHub) broadcast() {
	list := make([]*controlDevice, 0, len(h.devices))
	for _, d := range h.devices {
		list = append(list, d)
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].Online != list[j].Online {
			return list[i].Online
		}
		a, b := strings.ToLower(list[i].Name), strings.ToLower(list[j].Name)
		if a != b {
			return a < b
		}
		return list[i].ID < list[j].ID
	})
	// Marshal under the lock; queued snapshots must not alias mutable devices.
	b, _ := json.Marshal(map[string]any{"type": "devices", "devices": list, "lease": h.lease})
	for _, d := range h.devices {
		h.send(d, json.RawMessage(b))
	}
}
func measurementAction(action string) bool {
	return action == "response" || action == "separation" || action == "distortion"
}
func (h *controlHub) receive(d *controlDevice, m controlMessage) {
	h.mu.Lock()
	defer h.mu.Unlock()
	switch m.Type {
	case "forget":
		target := h.devices[m.To]
		if target != nil && target.Online {
			h.send(d, map[string]any{"type": "ack", "id": m.ID, "error": "Device is online. Only offline devices can be removed."})
			return
		}
		delete(h.devices, m.To)
		h.broadcast()
		h.send(d, map[string]any{"type": "ack", "id": m.ID, "error": ""})
	case "ping":
		h.send(d, map[string]string{"type": "pong"})
	case "publish":
		if len(m.State) > 0 && json.Valid(m.State) {
			d.State = m.State
			if len(m.Name) > 0 && len(m.Name) <= 160 {
				d.Name = m.Name
			}
			h.broadcast()
		}
	case "finish":
		if h.lease != nil && h.lease.DeviceID == d.ID && h.lease.RunID == m.ID {
			h.lease = nil
			h.broadcast()
		}
	case "ack":
		if p, ok := h.pending[m.ID]; ok && p.to == d.ID {
			p.timer.Stop()
			delete(h.pending, m.ID)
			h.send(h.devices[p.from], map[string]any{"type": "ack", "id": m.ID, "error": m.Error})
			if m.Error != "" && h.lease != nil && h.lease.RunID == m.ID {
				h.lease = nil
				h.broadcast()
			}
		}
	case "command":
		reject := func(message string) { h.send(d, map[string]any{"type": "ack", "id": m.ID, "error": message}) }
		if !recordID.MatchString(m.ID) {
			reject("Invalid command ID")
			return
		}
		if _, exists := h.pending[m.ID]; exists {
			return
		}
		target := h.devices[m.To]
		if target == nil || !target.Online {
			reject("Playback device is offline. Select an online device.")
			return
		}
		if m.Action != "patch" && m.Action != "output" && m.Action != "start" && m.Action != "stop" && !measurementAction(m.Action) {
			reject("Unknown playback command")
			return
		}
		if h.lease != nil && m.Action != "stop" {
			reject("A measurement owns playback. Stop it before changing the signal or starting another run.")
			return
		}
		if m.Action != "stop" {
			for _, p := range h.pending {
				if p.to == m.To {
					reject("Playback device is applying another command. Try again.")
					return
				}
			}
		}
		if measurementAction(m.Action) {
			for _, p := range h.pending {
				if p.action == "start" {
					reject("Another playback device is starting. Stop it before measuring.")
					return
				}
			}
			for _, peer := range h.devices {
				var s struct {
					Playing  bool `json:"playing"`
					Starting bool `json:"starting"`
				}
				_ = json.Unmarshal(peer.State, &s)
				if peer.ID != m.To && peer.Online && (s.Playing || s.Starting) {
					reject("Stop output on " + peer.Name + " before measuring.")
					return
				}
			}
			h.lease = &controlLease{DeviceID: m.To, RunID: m.ID, Kind: m.Action}
			h.broadcast()
		}
		timer := time.AfterFunc(12*time.Second, func() {
			h.mu.Lock()
			defer h.mu.Unlock()
			if p, ok := h.pending[m.ID]; ok {
				delete(h.pending, m.ID)
				h.send(h.devices[p.from], map[string]any{"type": "ack", "id": m.ID, "error": "Playback device did not respond; it was disconnected and playback will stop."})
				if target.Online {
					target.cancel()
				}
			}
		})
		h.pending[m.ID] = controlPending{from: d.ID, to: m.To, timer: timer, action: m.Action}
		h.send(target, map[string]any{"type": "command", "id": m.ID, "action": m.Action, "payload": m.Payload})
	}
}
func (h *controlHub) serve(w http.ResponseWriter, r *http.Request) {
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(2 << 20)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	helloCtx, c := context.WithTimeout(ctx, 5*time.Second)
	_, b, err := conn.Read(helloCtx)
	c()
	if err != nil {
		return
	}
	var hello controlMessage
	if json.Unmarshal(b, &hello) != nil || hello.Type != "hello" || !recordID.MatchString(hello.ID) {
		return
	}
	h.mu.Lock()
	id := hello.ID
	if old := h.devices[id]; old != nil && old.Online {
		id = id + "-" + time.Now().Format("150405000000")
	}
	d := &controlDevice{ID: id, Name: hello.Name, Online: true, State: json.RawMessage(`null`), send: make(chan any, 32), cancel: cancel}
	h.devices[id] = d
	h.send(d, map[string]any{"type": "welcome", "id": id})
	h.broadcast()
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		d.Online = false
		if h.lease != nil && h.lease.DeviceID == d.ID {
			h.lease = nil
		}
		for id, p := range h.pending {
			if p.to == d.ID {
				p.timer.Stop()
				delete(h.pending, id)
				h.send(h.devices[p.from], map[string]any{"type": "ack", "id": id, "error": "Playback device disconnected; measurement stopped."})
			}
		}
		h.broadcast()
	}()
	go func() {
		defer cancel()
		for {
			_, b, err := conn.Read(ctx)
			if err != nil {
				return
			}
			var m controlMessage
			if json.Unmarshal(b, &m) == nil {
				h.receive(d, m)
			}
		}
	}()
	heartbeat := time.NewTicker(5 * time.Second)
	defer heartbeat.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case v := <-d.send:
			b, _ := json.Marshal(v)
			writeCtx, c := context.WithTimeout(ctx, 2*time.Second)
			err := conn.Write(writeCtx, websocket.MessageText, b)
			c()
			if err != nil {
				return
			}
		case <-heartbeat.C:
			pingCtx, c := context.WithTimeout(ctx, 3*time.Second)
			err := conn.Ping(pingCtx)
			c()
			if err != nil {
				return
			}
		}
	}
}
