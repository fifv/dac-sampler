package main

import "testing"

func TestSelectPort(t *testing.T) {
	usb := PortInfo{Path: "COM7", VID: "0483", PID: "5740", SerialNumber: "board-a", IsUSB: true}
	other := usb
	other.Path = "COM8"
	other.SerialNumber = "board-b"
	tests := []struct {
		name  string
		c     Config
		ports []PortInfo
		want  string
		bad   bool
	}{
		{"missing", defaultConfig(), nil, "", true},
		{"unique", defaultConfig(), []PortInfo{usb}, "COM7", false},
		{"ambiguous", defaultConfig(), []PortInfo{usb, other}, "", true},
		{"nonUSB excluded", Config{BaudRate: 115200}, []PortInfo{{Path: "COM1"}}, "", true},
		{"explicit port overrides filter", Config{Port: "COM7", VID: "1234"}, []PortInfo{usb}, "COM7", false},
		{"explicit identified port overrides filter", Config{Port: "COM7", VID: "1234", SerialNumber: "board-a"}, []PortInfo{usb}, "COM7", false},
		{"explicit missing never switches", Config{Port: "COM9"}, []PortInfo{usb}, "", true},
		{"identity survives path change", Config{Port: "COM3", VID: "0483", PID: "5740", SerialNumber: "board-a"}, []PortInfo{usb, other}, "COM7", false},
		{"reused path wrong identity", Config{Port: "COM8", VID: "0483", PID: "5740", SerialNumber: "board-a"}, []PortInfo{usb, other}, "COM7", false},
		{"wrong identity waits", Config{Port: "COM7", SerialNumber: "missing"}, []PortInfo{usb}, "", true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := selectPort(tt.c, tt.ports)
			if (err != nil) != tt.bad {
				t.Fatalf("error %v, want bad=%v", err, tt.bad)
			}
			if got.Path != tt.want {
				t.Fatalf("path %q, want %q", got.Path, tt.want)
			}
		})
	}
}
