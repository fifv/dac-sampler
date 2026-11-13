package main

import (
	"bytes"
	"encoding/binary"
	"errors"
)

func parseLoopbackFormat(data []byte) (LoopbackFormat, error) {
	fail := errors.New("unsupported Windows mix format; use PCM or float32 with 1–8 channels")
	if len(data) < 18 {
		return LoopbackFormat{}, fail
	}
	tag := binary.LittleEndian.Uint16(data)
	f := LoopbackFormat{Channels: int(binary.LittleEndian.Uint16(data[2:])), Rate: int(binary.LittleEndian.Uint32(data[4:])),
		Align: int(binary.LittleEndian.Uint16(data[12:])), Bits: int(binary.LittleEndian.Uint16(data[14:]))}
	if tag == 0xfffe {
		if len(data) < 40 || binary.LittleEndian.Uint16(data[16:]) < 22 || !bytes.Equal(data[28:40], []byte{0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71}) {
			return f, fail
		}
		subformat := binary.LittleEndian.Uint32(data[24:])
		if subformat != 1 && subformat != 3 {
			return f, fail
		}
		tag = uint16(subformat)
	}
	f.Float = tag == 3
	if tag != 1 && tag != 3 {
		return f, fail
	}
	_, err := loopbackPacket(nil, 1, f, 2, 0)
	if err != nil {
		return f, fail
	}
	return f, nil
}
