package main

import (
	"fmt"
	"io"
	"sort"
	"strings"
	"time"

	"go.bug.st/serial"
	"go.bug.st/serial/enumerator"
)

type PortInfo struct {
	Path         string `json:"path"`
	VID          string `json:"vid"`
	PID          string `json:"pid"`
	SerialNumber string `json:"serialNumber"`
	Product      string `json:"product"`
	IsUSB        bool   `json:"isUSB"`
}
type serialHandle interface {
	io.Reader
	io.Closer
}
type serialDriver interface {
	Ports() ([]PortInfo, error)
	Open(string, int) (serialHandle, error)
}
type systemSerial struct{}

func (systemSerial) Ports() ([]PortInfo, error) {
	list, err := enumerator.GetDetailedPortsList()
	if err != nil {
		return nil, err
	}
	result := make([]PortInfo, 0, len(list))
	for _, p := range list {
		result = append(result, PortInfo{p.Name, strings.ToUpper(p.VID), strings.ToUpper(p.PID), p.SerialNumber, p.Product, p.IsUSB})
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Path < result[j].Path })
	return result, nil
}
func (systemSerial) Open(path string, baud int) (serialHandle, error) {
	p, err := serial.Open(path, &serial.Mode{BaudRate: baud, DataBits: 8, Parity: serial.NoParity, StopBits: serial.OneStopBit})
	if err != nil {
		return nil, err
	}
	if err = p.SetReadTimeout(250 * time.Millisecond); err != nil {
		p.Close()
		return nil, err
	}
	return p, nil
}

// A remembered USB identity takes precedence over a stale OS-assigned path.
// Without a serial identity, an explicit path is never silently changed.
func selectPort(c Config, ports []PortInfo) (PortInfo, error) {
	if c.Port != "" {
		for _, p := range ports {
			if p.Path == c.Port && (c.SerialNumber == "" || (p.IsUSB && p.SerialNumber == c.SerialNumber)) {
				return p, nil
			}
		}
		if c.SerialNumber == "" {
			return PortInfo{}, fmt.Errorf("Waiting for selected port %s", c.Port)
		}
	}
	var found []PortInfo
	for _, p := range ports {
		if p.IsUSB && matchesIDs(c, p) && (c.SerialNumber == "" || p.SerialNumber == c.SerialNumber) {
			found = append(found, p)
		}
	}
	if len(found) == 0 {
		return PortInfo{}, fmt.Errorf("Waiting for a matching USB CDC device")
	}
	if len(found) > 1 {
		return PortInfo{}, fmt.Errorf("%d matching devices; select a port or USB serial number", len(found))
	}
	return found[0], nil
}
func matchesIDs(c Config, p PortInfo) bool {
	return (c.VID == "" || strings.EqualFold(c.VID, p.VID)) && (c.PID == "" || strings.EqualFold(c.PID, p.PID))
}
