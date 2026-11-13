package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

type Config struct {
	AutoConnect  bool   `json:"autoConnect"`
	Port         string `json:"port"`
	VID          string `json:"vid"`
	PID          string `json:"pid"`
	SerialNumber string `json:"serialNumber"`
	BaudRate     int    `json:"baudRate"`
}

func defaultConfig() Config {
	return Config{AutoConnect: true, VID: "0483", PID: "5740", BaudRate: 115200}
}

var usbID = regexp.MustCompile(`^[0-9A-Fa-f]{4}$`)

func (c *Config) validate() error {
	c.Port = strings.TrimSpace(c.Port)
	c.VID = strings.ToUpper(strings.TrimSpace(c.VID))
	c.PID = strings.ToUpper(strings.TrimSpace(c.PID))
	c.SerialNumber = strings.TrimSpace(c.SerialNumber)
	if (c.VID != "" && !usbID.MatchString(c.VID)) || (c.PID != "" && !usbID.MatchString(c.PID)) {
		return errors.New("VID and PID must be empty or four hexadecimal digits")
	}
	if c.BaudRate < 1 || c.BaudRate > 4000000 {
		return errors.New("baudRate must be between 1 and 4000000")
	}
	for _, s := range []string{c.Port, c.SerialNumber} {
		if len(s) > 256 || strings.ContainsAny(s, "\x00\r\n") {
			return errors.New("invalid port or serial number")
		}
	}
	return nil
}

func loadConfig(path string) (Config, error) {
	c := defaultConfig()
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return c, nil
	}
	if err != nil {
		return c, err
	}
	if len(b) > 8192 {
		return c, errors.New("config file is too large")
	}
	if err = json.Unmarshal(b, &c); err != nil {
		return c, fmt.Errorf("read config: %w", err)
	}
	return c, c.validate()
}

func saveConfig(path string, c Config) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".config-*.tmp")
	if err != nil {
		return err
	}
	name := f.Name()
	defer os.Remove(name)
	if err = f.Chmod(0600); err != nil {
		f.Close()
		return err
	}
	if _, err = f.Write(append(b, '\n')); err != nil {
		f.Close()
		return err
	}
	if err = f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	return os.Rename(name, path)
}
