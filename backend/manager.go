package main

import (
	"context"
	"fmt"
	"sync"
	"time"
)

type Status struct {
	Type          string `json:"type"`
	State         string `json:"state"`
	Port          string `json:"port"`
	Message       string `json:"message"`
	SessionID     uint64 `json:"sessionId"`
	BytesReceived uint64 `json:"bytesReceived"`
	DroppedBytes  uint64 `json:"droppedBytes"`
	Clients       int    `json:"clients"`
}
type event struct {
	status Status
	data   []byte
}
type subscriber struct {
	queue  chan event
	done   chan struct{}
	closed bool
}
type activePort struct {
	serialHandle
	once sync.Once
}

func (p *activePort) Close() error {
	var err error
	p.once.Do(func() { err = p.serialHandle.Close() })
	return err
}

type Manager struct {
	mu                sync.Mutex
	config            Config
	status            Status
	driver            serialDriver
	wake              chan struct{}
	active            *activePort
	version           uint64
	clients           map[*subscriber]struct{}
	queueSize         int
	retryMin, timeMax time.Duration
}

func newManager(c Config, d serialDriver) *Manager {
	return &Manager{config: c, driver: d, wake: make(chan struct{}, 1), clients: make(map[*subscriber]struct{}), queueSize: 256, retryMin: 500 * time.Millisecond, timeMax: 5 * time.Second, status: Status{Type: "status", State: "disconnected", Message: "Starting USB discovery"}}
}
func (m *Manager) Config() Config         { m.mu.Lock(); defer m.mu.Unlock(); return m.config }
func (m *Manager) Status() Status         { m.mu.Lock(); defer m.mu.Unlock(); return m.snapshotLocked() }
func (m *Manager) snapshotLocked() Status { s := m.status; s.Clients = len(m.clients); return s }
func (m *Manager) Update(c Config) {
	m.mu.Lock()
	m.config = c
	m.version++
	p := m.active
	m.mu.Unlock()
	if p != nil {
		p.Close()
	}
	select {
	case m.wake <- struct{}{}:
	default:
	}
}
func (m *Manager) Subscribe() *subscriber {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := &subscriber{queue: make(chan event, m.queueSize), done: make(chan struct{})}
	m.clients[s] = struct{}{}
	s.queue <- event{status: m.snapshotLocked()}
	return s
}
func (m *Manager) Unsubscribe(s *subscriber) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.closeClientLocked(s)
}
func (m *Manager) closeClientLocked(s *subscriber) {
	if !s.closed {
		s.closed = true
		delete(m.clients, s)
		close(s.done)
	}
}
func (m *Manager) broadcastLocked(data []byte) {
	// Disconnect slow consumers rather than blocking acquisition or growing memory.
	// A new WebSocket resets the frontend parser before forwarding resumes.
	for s := range m.clients {
		select {
		case s.queue <- event{status: m.snapshotLocked(), data: data}:
		default:
			m.status.DroppedBytes += uint64(len(data))
			for {
				select {
				case e := <-s.queue:
					m.status.DroppedBytes += uint64(len(e.data))
				default:
					goto drained
				}
			}
		drained:
			m.closeClientLocked(s)
		}
	}
}
func (m *Manager) setState(state, port, message string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.status.State = state
	m.status.Port = port
	m.status.Message = message
	m.broadcastLocked(nil)
}
func (m *Manager) wait(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-m.wake:
		return true
	case <-t.C:
		return true
	}
}
func (m *Manager) Run(ctx context.Context) {
	go func() {
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				m.mu.Lock()
				m.broadcastLocked(nil)
				m.mu.Unlock()
			}
		}
	}()
	go func() {
		<-ctx.Done()
		m.mu.Lock()
		p := m.active
		m.mu.Unlock()
		if p != nil {
			p.Close()
		}
	}()
	defer m.setState("disconnected", "", "Bridge stopped")
	delay := m.retryMin
	for ctx.Err() == nil {
		m.mu.Lock()
		c, v := m.config, m.version
		m.mu.Unlock()
		if !c.AutoConnect {
			m.setState("disconnected", "", "Automatic connection is paused")
			if !m.wait(ctx, time.Second) {
				return
			}
			continue
		}
		m.setState("scanning", "", "Looking for USB CDC device")
		ports, err := m.driver.Ports()
		var selected PortInfo
		if err == nil {
			selected, err = selectPort(c, ports)
		}
		if err != nil {
			m.setState("disconnected", "", err.Error())
			if !m.wait(ctx, delay) {
				return
			}
			delay = min(delay*2, m.timeMax)
			continue
		}
		m.setState("connecting", selected.Path, "Opening "+selected.Path)
		handle, err := m.driver.Open(selected.Path, c.BaudRate)
		if err != nil {
			m.setState("error", selected.Path, fmt.Sprintf("Cannot open %s: %v", selected.Path, err))
			if !m.wait(ctx, delay) {
				return
			}
			delay = min(delay*2, m.timeMax)
			continue
		}
		p := &activePort{serialHandle: handle}
		m.mu.Lock()
		if m.version != v || ctx.Err() != nil {
			m.mu.Unlock()
			p.Close()
			continue
		}
		m.active = p
		m.status.SessionID++
		m.status.State = "connected"
		m.status.Port = selected.Path
		m.status.Message = "CDC connection open"
		m.broadcastLocked(nil)
		m.mu.Unlock()
		delay = m.retryMin
		buffer := make([]byte, 8192)
		for ctx.Err() == nil {
			n, readErr := p.Read(buffer)
			m.mu.Lock()
			changed := m.version != v
			if n > 0 && !changed {
				payload := append([]byte(nil), buffer[:n]...)
				m.status.BytesReceived += uint64(n)
				m.broadcastLocked(payload)
			}
			m.mu.Unlock()
			if changed {
				break
			}
			if readErr != nil {
				err = readErr
				break
			}
		}
		p.Close()
		m.mu.Lock()
		m.active = nil
		m.mu.Unlock()
		if ctx.Err() != nil {
			return
		}
		message := "Connection settings changed"
		if err != nil {
			message = fmt.Sprintf("Device disconnected: %v", err)
		}
		m.setState("disconnected", "", message)
		if !m.wait(ctx, delay) {
			return
		}
	}
}
