package main

import (
	"context"
	"errors"
	"io"
	"sync"
	"testing"
	"time"
)

type readResult struct {
	data []byte
	err  error
}
type fakePort struct {
	reads  chan readResult
	closed chan struct{}
	once   sync.Once
}

func newFakePort() *fakePort {
	return &fakePort{reads: make(chan readResult, 8), closed: make(chan struct{})}
}
func (p *fakePort) Read(b []byte) (int, error) {
	select {
	case <-p.closed:
		return 0, io.ErrClosedPipe
	case r := <-p.reads:
		return copy(b, r.data), r.err
	}
}
func (p *fakePort) Close() error { p.once.Do(func() { close(p.closed) }); return nil }

type fakeDriver struct {
	mu        sync.Mutex
	ports     []PortInfo
	handles   []*fakePort
	openCount int
	openError error
	listError error
}

func (d *fakeDriver) Ports() ([]PortInfo, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]PortInfo(nil), d.ports...), d.listError
}
func (d *fakeDriver) Open(string, int) (serialHandle, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.openCount++
	if d.openError != nil {
		return nil, d.openError
	}
	if len(d.handles) == 0 {
		return nil, errors.New("no fake handle")
	}
	p := d.handles[0]
	d.handles = d.handles[1:]
	return p, nil
}
func (d *fakeDriver) count() int { d.mu.Lock(); defer d.mu.Unlock(); return d.openCount }
func eventually(t *testing.T, f func() bool) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if f() {
			return
		}
		time.Sleep(2 * time.Millisecond)
	}
	t.Fatal("condition did not become true")
}
func startManager(t *testing.T, m *Manager) (context.CancelFunc, <-chan struct{}) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); m.Run(ctx) }()
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Error("manager shutdown timed out")
		}
	})
	return cancel, done
}
func testUSB() PortInfo {
	return PortInfo{Path: "COM7", VID: "0483", PID: "5740", SerialNumber: "board-a", IsUSB: true}
}

func TestReconnectAndRawForwarding(t *testing.T) {
	p1, p2 := newFakePort(), newFakePort()
	d := &fakeDriver{ports: []PortInfo{testUSB()}, handles: []*fakePort{p1, p2}}
	m := newManager(defaultConfig(), d)
	m.retryMin = 5 * time.Millisecond
	m.timeMax = 20 * time.Millisecond
	s := m.Subscribe()
	defer m.Unsubscribe(s)
	cancel, done := startManager(t, m)
	eventually(t, func() bool { return m.Status().SessionID == 1 })
	p1.reads <- readResult{data: []byte{0, 1, 255, 10}}
	eventually(t, func() bool { return m.Status().BytesReceived == 4 })
	found := false
	for !found {
		select {
		case e := <-s.queue:
			if len(e.data) > 0 {
				if string(e.data) != string([]byte{0, 1, 255, 10}) {
					t.Fatal("raw bytes changed")
				}
				if e.status.SessionID != 1 {
					t.Fatal("incorrect data session")
				}
				found = true
			}
		case <-time.After(time.Second):
			t.Fatal("no raw data event")
		}
	}
	p1.reads <- readResult{err: io.EOF}
	eventually(t, func() bool { return m.Status().SessionID == 2 && m.Status().State == "connected" })
	if d.count() != 2 {
		t.Fatalf("opens=%d", d.count())
	}
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("shutdown blocked")
	}
	select {
	case <-p2.closed:
	default:
		t.Fatal("active serial not closed")
	}
}
func TestPauseClosesPortAndStopsRetry(t *testing.T) {
	p := newFakePort()
	d := &fakeDriver{ports: []PortInfo{testUSB()}, handles: []*fakePort{p}}
	m := newManager(defaultConfig(), d)
	m.retryMin = 5 * time.Millisecond
	startManager(t, m)
	eventually(t, func() bool { return m.Status().State == "connected" })
	c := m.Config()
	c.AutoConnect = false
	m.Update(c)
	eventually(t, func() bool {
		return m.Status().State == "disconnected" && m.Status().Message == "Automatic connection is paused"
	})
	select {
	case <-p.closed:
	default:
		t.Fatal("port not closed")
	}
	if d.count() != 1 {
		t.Fatal("unexpected reconnect")
	}
}
func TestMissingDeviceDoesNotOpenOrStopManager(t *testing.T) {
	d := &fakeDriver{}
	m := newManager(defaultConfig(), d)
	m.retryMin = 5 * time.Millisecond
	m.timeMax = 10 * time.Millisecond
	_, done := startManager(t, m)
	eventually(t, func() bool { return m.Status().Message == "Waiting for a matching USB CDC device" })
	if d.count() != 0 {
		t.Fatal("opened absent device")
	}
	select {
	case <-done:
		t.Fatal("manager exited")
	default:
	}
}
func TestSlowClientDisconnectedAndLossCounted(t *testing.T) {
	m := newManager(defaultConfig(), &fakeDriver{})
	m.queueSize = 1
	s := m.Subscribe()
	<-s.queue
	m.mu.Lock()
	m.broadcastLocked([]byte{1, 2, 3})
	m.broadcastLocked([]byte{4, 5})
	m.mu.Unlock()
	select {
	case <-s.done:
	default:
		t.Fatal("slow client not disconnected")
	}
	if status := m.Status(); status.DroppedBytes != 5 || status.Clients != 0 {
		t.Fatalf("status=%+v", status)
	}
}
func TestOpenFailureRetriesWithBackoff(t *testing.T) {
	d := &fakeDriver{ports: []PortInfo{testUSB()}, openError: errors.New("busy")}
	m := newManager(defaultConfig(), d)
	m.retryMin = 10 * time.Millisecond
	m.timeMax = 20 * time.Millisecond
	startManager(t, m)
	eventually(t, func() bool { return d.count() >= 2 })
	if d.count() > 10 {
		t.Fatal("retry busy loop")
	}
}

func TestConnectedHeartbeatReportsByteCounters(t *testing.T) {
	p := newFakePort()
	d := &fakeDriver{ports: []PortInfo{testUSB()}, handles: []*fakePort{p}}
	m := newManager(defaultConfig(), d)
	s := m.Subscribe()
	defer m.Unsubscribe(s)
	startManager(t, m)
	eventually(t, func() bool { return m.Status().State == "connected" })
	p.reads <- readResult{data: []byte{1, 2, 3}}
	deadline := time.After(2 * time.Second)
	for {
		select {
		case e := <-s.queue:
			if len(e.data) == 0 && e.status.State == "connected" && e.status.BytesReceived == 3 && e.status.Clients == 1 {
				return
			}
		case <-deadline:
			t.Fatal("no periodic counter status while serial read waits")
		}
	}
}
