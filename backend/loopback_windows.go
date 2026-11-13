//go:build windows && (amd64 || arm64)

package main

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"runtime"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// A small 64-bit COM binding limited to enumeration and read-only WASAPI
// loopback. Reference: tools in the user's go-playground/try-loopback and the
// Windows SDK mmdeviceapi.h/audioclient.h vtable order. All COM work stays on
// the calling locked OS thread, and every allocated object/buffer is released.
type audioCOM struct{ vtable *[16]uintptr }

//go:uintptrescapes
func (c *audioCOM) call(method int, args ...uintptr) error {
	args = append([]uintptr{uintptr(unsafe.Pointer(c))}, args...)
	hr, _, _ := syscall.SyscallN(c.vtable[method], args...)
	runtime.KeepAlive(c)
	return audioHRESULT(hr)
}
func (c *audioCOM) release() {
	if c != nil {
		_ = c.call(2)
	}
}
func audioHRESULT(hr uintptr) error {
	if int32(hr) < 0 {
		return fmt.Errorf("Windows audio error 0x%08X (check that the output is connected and available in shared mode)", uint32(hr))
	}
	return nil
}

var audioOLE = windows.NewLazySystemDLL("ole32.dll")
var audioInit = audioOLE.NewProc("CoInitializeEx")
var audioUninit = audioOLE.NewProc("CoUninitialize")
var audioCreate = audioOLE.NewProc("CoCreateInstance")
var audioFree = audioOLE.NewProc("CoTaskMemFree")
var audioVariantClear = audioOLE.NewProc("PropVariantClear")

func audioGUID(s string) windows.GUID {
	g, err := windows.GUIDFromString(s)
	if err != nil {
		panic(err)
	}
	return g
}

var audioEnumeratorClass = audioGUID("{BCDE0395-E52F-467C-8E3D-C4579291692E}")
var audioEnumeratorIID = audioGUID("{A95664D2-9614-4F35-A746-DE8DB63617E6}")
var audioClientIID = audioGUID("{1CB9AD4C-DBFA-4C32-B178-C2F568A703B2}")
var audioCaptureIID = audioGUID("{C8ADBD64-E71E-48A0-A4DE-185C395CD317}")

type audioPropertyKey struct {
	ID  windows.GUID
	PID uint32
}

var audioFriendlyName = audioPropertyKey{audioGUID("{A45C254E-DF1C-4EFD-8020-67D146A850E0}"), 14}

func newAudioEnumerator() (*audioCOM, error) {
	var enumerator *audioCOM
	hr, _, _ := audioCreate.Call(uintptr(unsafe.Pointer(&audioEnumeratorClass)), 0, 1, uintptr(unsafe.Pointer(&audioEnumeratorIID)), uintptr(unsafe.Pointer(&enumerator)))
	return enumerator, audioHRESULT(hr)
}
func audioDeviceInfo(device *audioCOM) (LoopbackDevice, error) {
	var id *uint16
	if err := device.call(5, uintptr(unsafe.Pointer(&id))); err != nil {
		return LoopbackDevice{}, err
	}
	result := LoopbackDevice{ID: windows.UTF16PtrToString(id)}
	audioFree.Call(uintptr(unsafe.Pointer(id)))
	var properties *audioCOM
	if err := device.call(4, 0, uintptr(unsafe.Pointer(&properties))); err != nil {
		return result, err
	}
	defer properties.release()
	// PROPVARIANT is 24 bytes on 64-bit Windows; VT_LPWSTR's pointer is at offset 8.
	var value struct {
		VT       uint16
		Reserved [3]uint16
		Pointer  *uint16
		Extra    uint64
	}
	if err := properties.call(5, uintptr(unsafe.Pointer(&audioFriendlyName)), uintptr(unsafe.Pointer(&value))); err != nil {
		return result, err
	}
	defer audioVariantClear.Call(uintptr(unsafe.Pointer(&value)))
	if value.VT != 31 || value.Pointer == nil {
		return result, errors.New("audio device has no friendly name")
	}
	result.Name = windows.UTF16PtrToString(value.Pointer)
	return result, nil
}
func listLoopbackDevices() ([]LoopbackDevice, error) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	hr, _, _ := audioInit.Call(0, 0)
	if err := audioHRESULT(hr); err != nil {
		return nil, err
	}
	defer audioUninit.Call()
	enumerator, err := newAudioEnumerator()
	if err != nil {
		return nil, err
	}
	defer enumerator.release()
	defaultID := ""
	var defaultDevice *audioCOM
	if enumerator.call(4, 0, 1, uintptr(unsafe.Pointer(&defaultDevice))) == nil {
		info, e := audioDeviceInfo(defaultDevice)
		if e == nil {
			defaultID = info.ID
		}
		defaultDevice.release()
	}
	var collection *audioCOM
	if err := enumerator.call(3, 0, 1, uintptr(unsafe.Pointer(&collection))); err != nil {
		return nil, err
	}
	defer collection.release()
	var count uint32
	if err := collection.call(3, uintptr(unsafe.Pointer(&count))); err != nil {
		return nil, err
	}
	result := []LoopbackDevice{}
	for i := uint32(0); i < count; i++ {
		var device *audioCOM
		if err := collection.call(4, uintptr(i), uintptr(unsafe.Pointer(&device))); err != nil {
			return nil, err
		}
		info, err := audioDeviceInfo(device)
		device.release()
		if err != nil {
			return nil, err
		}
		info.Default = info.ID == defaultID
		result = append(result, info)
	}
	return result, nil
}
func captureLoopback(ctx context.Context, id string, send func([]byte) error) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	hr, _, _ := audioInit.Call(0, 0)
	if err := audioHRESULT(hr); err != nil {
		return err
	}
	defer audioUninit.Call()
	enumerator, err := newAudioEnumerator()
	if err != nil {
		return err
	}
	defer enumerator.release()
	wideID, err := windows.UTF16PtrFromString(id)
	if err != nil {
		return err
	}
	var device *audioCOM
	if err := enumerator.call(5, uintptr(unsafe.Pointer(wideID)), uintptr(unsafe.Pointer(&device))); err != nil {
		return err
	}
	defer device.release()
	var client *audioCOM
	if err := device.call(3, uintptr(unsafe.Pointer(&audioClientIID)), 1, 0, uintptr(unsafe.Pointer(&client))); err != nil {
		return err
	}
	defer client.release()
	var formatPtr *byte
	if err := client.call(8, uintptr(unsafe.Pointer(&formatPtr))); err != nil {
		return err
	}
	defer audioFree.Call(uintptr(unsafe.Pointer(formatPtr)))
	header := unsafe.Slice(formatPtr, 18)
	extra := int(binary.LittleEndian.Uint16(header[16:]))
	format, err := parseLoopbackFormat(unsafe.Slice(formatPtr, 18+extra))
	if err != nil {
		return err
	}
	// Shared mode, LOOPBACK, 200 ms buffer, no sample-rate conversion.
	if err := client.call(3, 0, 0x20000, 2000000, 0, uintptr(unsafe.Pointer(formatPtr)), 0); err != nil {
		return err
	}
	var capture *audioCOM
	if err := client.call(14, uintptr(unsafe.Pointer(&audioCaptureIID)), uintptr(unsafe.Pointer(&capture))); err != nil {
		return err
	}
	defer capture.release()
	if err := client.call(10); err != nil {
		return err
	}
	defer client.call(11)
	ticker := time.NewTicker(5 * time.Millisecond)
	defer ticker.Stop()
	var sequence uint32
	lastData := time.Now()
	idle := false
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
		for {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			var pending uint32
			if err := capture.call(5, uintptr(unsafe.Pointer(&pending))); err != nil {
				return err
			}
			if pending == 0 {
				break
			}
			var data *byte
			var frames, flags uint32
			if err := capture.call(3, uintptr(unsafe.Pointer(&data)), uintptr(unsafe.Pointer(&frames)), uintptr(unsafe.Pointer(&flags)), 0, 0); err != nil {
				return err
			}
			var raw []byte
			if frames > 65536 {
				_ = capture.call(4, uintptr(frames))
				return errors.New("oversized loopback buffer")
			}
			if flags&2 == 0 && data != nil {
				raw = unsafe.Slice(data, int(frames)*format.Align)
			}
			if idle {
				flags |= 1
				idle = false
			}
			packet, err := loopbackPacket(raw, int(frames), format, flags, sequence)
			released := capture.call(4, uintptr(frames))
			if err != nil {
				return err
			}
			if released != nil {
				return released
			}
			if err := send(packet); err != nil {
				return err
			}
			sequence++
			lastData = time.Now()
		}
		// WASAPI may deliver no buffers when the endpoint is idle. Send explicit
		// digital silence so the realtime view does not freeze on the last music.
		if time.Since(lastData) >= 100*time.Millisecond {
			flags := uint32(2)
			if !idle {
				flags |= 1
				idle = true
			}
			packet, err := loopbackPacket(nil, format.Rate/10, format, flags, sequence)
			if err != nil {
				return err
			}
			if err := send(packet); err != nil {
				return err
			}
			sequence++
			lastData = time.Now()
		}
	}
}
