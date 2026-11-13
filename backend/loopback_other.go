//go:build !windows || (!amd64 && !arm64)

package main

import (
	"context"
	"errors"
)

func listLoopbackDevices() ([]LoopbackDevice, error) {
	return nil, errors.New("PC loopback requires a 64-bit Windows bridge")
}
func captureLoopback(context.Context, string, func([]byte) error) error {
	return errors.New("PC loopback requires a 64-bit Windows bridge")
}
