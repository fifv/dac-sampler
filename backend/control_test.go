package main

import (
	"context"
	"encoding/json"
	"github.com/coder/websocket"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestControlStableOrderAndForgetOffline(t *testing.T) {
	h := newControlHub()
	viewer := &controlDevice{ID: "viewer", Name: "Viewer", Online: true, send: make(chan any, 64), cancel: func() {}}
	h.devices[viewer.ID] = viewer
	h.devices["offline"] = &controlDevice{ID: "offline", Name: "Android", Online: false}
	h.devices["online-b"] = &controlDevice{ID: "online-b", Name: "Chrome", Online: true, send: make(chan any, 64), cancel: func() {}}
	h.devices["online-a"] = &controlDevice{ID: "online-a", Name: "Chrome", Online: true, send: make(chan any, 64), cancel: func() {}}
	for i := 0; i < 12; i++ {
		h.broadcast()
		b, _ := json.Marshal(<-viewer.send)
		var snapshot struct {
			Devices []controlDevice `json:"devices"`
		}
		if err := json.Unmarshal(b, &snapshot); err != nil {
			t.Fatal(err)
		}
		ids := []string{}
		for _, d := range snapshot.Devices {
			ids = append(ids, d.ID)
		}
		if !reflect.DeepEqual(ids, []string{"online-a", "online-b", "viewer", "offline"}) {
			t.Fatalf("unstable order: %v", ids)
		}
	}
	h.receive(viewer, controlMessage{Type: "forget", ID: "remove-live", To: "online-a"})
	b, _ := json.Marshal(<-viewer.send)
	var ack struct {
		Error string `json:"error"`
	}
	_ = json.Unmarshal(b, &ack)
	if ack.Error == "" || h.devices["online-a"] == nil {
		t.Fatal("online device removal must be rejected")
	}
	h.receive(viewer, controlMessage{Type: "forget", ID: "remove-old", To: "offline"})
	if h.devices["offline"] != nil {
		t.Fatal("offline device was not removed")
	}
	// The removal snapshot is sent before the success acknowledgement.
	b, _ = json.Marshal(<-viewer.send)
	if strings.Contains(string(b), `"id":"offline"`) {
		t.Fatal("removed device still in snapshot")
	}
	<-viewer.send
	// A previously removed browser can join again with the same identity.
	h.devices["offline"] = &controlDevice{ID: "offline", Name: "Android", Online: true, send: make(chan any, 64), cancel: func() {}}
	h.receive(viewer, controlMessage{Type: "forget", ID: "stale-remove", To: "offline"})
	b, _ = json.Marshal(<-viewer.send)
	_ = json.Unmarshal(b, &ack)
	if ack.Error == "" || !h.devices["offline"].Online {
		t.Fatal("stale removal deleted a reconnected browser")
	}
}

func TestControlRoutesCommandsLocksRunAndForwardsResults(t *testing.T) {
	h := newControlHub()
	peer := func(id string) *controlDevice {
		d := &controlDevice{ID: id, Name: id, Online: true, State: json.RawMessage(`{}`), send: make(chan any, 64), cancel: func() {}}
		h.devices[id] = d
		return d
	}
	host, phone, other := peer("pc"), peer("phone"), peer("other")
	read := func(d *controlDevice, kind string) map[string]json.RawMessage {
		t.Helper()
		for {
			select {
			case v := <-d.send:
				b, _ := json.Marshal(v)
				var m map[string]json.RawMessage
				_ = json.Unmarshal(b, &m)
				var typ string
				_ = json.Unmarshal(m["type"], &typ)
				if typ == kind {
					return m
				}
			default:
				t.Fatalf("No %s sent to %s", kind, d.ID)
				return nil
			}
		}
	}
	h.receive(phone, controlMessage{Type: "command", ID: "run1", To: "pc", Action: "response"})
	if h.lease == nil || h.lease.DeviceID != "pc" {
		t.Fatal("no measurement lease")
	}
	if string(read(host, "command")["action"]) != `"response"` {
		t.Fatal("wrong command")
	}
	h.receive(other, controlMessage{Type: "command", ID: "run2", To: "other", Action: "distortion"})
	if len(read(other, "ack")["error"]) < 4 {
		t.Fatal("concurrent measurement accepted")
	}
	h.receive(phone, controlMessage{Type: "command", ID: "edit", To: "pc", Action: "patch", Payload: json.RawMessage(`{"generator":{"frequency":200}}`)})
	if len(read(phone, "ack")["error"]) < 4 {
		t.Fatal("edit accepted during measurement")
	}
	h.receive(other, controlMessage{Type: "ack", ID: "run1"})
	if _, ok := h.pending["run1"]; !ok {
		t.Fatal("wrong device acknowledged command")
	}
	h.receive(host, controlMessage{Type: "ack", ID: "run1"})
	if string(read(phone, "ack")["error"]) != `""` {
		t.Fatal("ack not forwarded")
	}
	h.receive(host, controlMessage{Type: "publish", State: json.RawMessage(`{"response":{"active":false,"rows":[{"frequencyHz":1000,"responseDb":0}]}}`)})
	if !strings.Contains(string(host.State), "frequencyHz") {
		t.Fatal("results lost")
	}
	h.receive(other, controlMessage{Type: "finish", ID: "run1"})
	if h.lease == nil {
		t.Fatal("wrong host released lease")
	}
	h.receive(host, controlMessage{Type: "finish", ID: "run1"})
	if h.lease != nil {
		t.Fatal("lease not released")
	}
	h.receive(phone, controlMessage{Type: "command", ID: "start1", To: "pc", Action: "start"})
	read(host, "command")
	h.receive(other, controlMessage{Type: "command", ID: "run3", To: "other", Action: "response"})
	if len(read(other, "ack")["error"]) < 4 {
		t.Fatal("measurement raced a starting generator")
	}
	h.receive(host, controlMessage{Type: "ack", ID: "start1"})
}

func TestControlHostDisconnectReleasesRunAndReportsOffline(t *testing.T) {
	h := newControlHub()
	s := httptest.NewServer(http.HandlerFunc(h.serve))
	defer s.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	dial := func(id string) *websocket.Conn {
		c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(s.URL, "http"), nil)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := json.Marshal(controlMessage{Type: "hello", ID: id, Name: id})
		if err = c.Write(ctx, websocket.MessageText, b); err != nil {
			t.Fatal(err)
		}
		return c
	}
	host := dial("host")
	defer host.CloseNow()
	phone := dial("phone")
	defer phone.CloseNow()
	read := func(c *websocket.Conn, kind string) map[string]json.RawMessage {
		t.Helper()
		for {
			_, b, err := c.Read(ctx)
			if err != nil {
				t.Fatal(err)
			}
			var m map[string]json.RawMessage
			_ = json.Unmarshal(b, &m)
			var typ string
			_ = json.Unmarshal(m["type"], &typ)
			if typ == kind {
				return m
			}
		}
	}
	read(host, "welcome")
	read(phone, "welcome")
	b, _ := json.Marshal(controlMessage{Type: "command", ID: "measure", To: "host", Action: "response"})
	_ = phone.Write(ctx, websocket.MessageText, b)
	read(host, "command")
	host.CloseNow()
	if len(read(phone, "ack")["error"]) < 4 {
		t.Fatal("disconnect not reported")
	}
	for {
		m := read(phone, "devices")
		if string(m["lease"]) == "null" {
			var list []controlDevice
			_ = json.Unmarshal(m["devices"], &list)
			for _, d := range list {
				if d.ID == "host" && !d.Online {
					return
				}
			}
		}
	}
}
