package main

import (
	"bytes"
	"encoding/binary"
	"errors"
	"math"
)

// Admin uploads preserve MPEG Layer III or use browser-decoded PCM WAVE.
// Inspect the actual frames on the server without trusting file names or client durations.
func publicAudioFormat(b []byte) (string, float64, error) {
	if len(b) >= 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WAVE" {
		var rate, alignment, dataSize int
		end := int(binary.LittleEndian.Uint32(b[4:8])) + 8
		if end > len(b) || end < 12 {
			return "", 0, errors.New("WAV 文件不完整")
		}
		for pos := 12; pos+8 <= end; {
			size := int(binary.LittleEndian.Uint32(b[pos+4 : pos+8]))
			start := pos + 8
			if size > end-start {
				return "", 0, errors.New("WAV 音频数据不完整")
			}
			switch string(b[pos : pos+4]) {
			case "fmt ":
				if size < 16 {
					return "", 0, errors.New("WAV 编码无效")
				}
				fmtData := b[start : start+size]
				encoding := binary.LittleEndian.Uint16(fmtData)
				channels := int(binary.LittleEndian.Uint16(fmtData[2:]))
				rate = int(binary.LittleEndian.Uint32(fmtData[4:]))
				bits := int(binary.LittleEndian.Uint16(fmtData[14:]))
				alignment = int(binary.LittleEndian.Uint16(fmtData[12:]))
				if encoding != 1 || channels < 1 || channels > 2 || rate < 8000 || rate > 192000 || (bits != 8 && bits != 16 && bits != 24 && bits != 32) || alignment != channels*bits/8 {
					return "", 0, errors.New("请上传可解码的单声道或立体声音频")
				}
			case "data":
				dataSize = size
			}
			pos = start + size + (size % 2)
		}
		if rate > 0 && alignment > 0 && dataSize >= alignment && dataSize%alignment == 0 {
			return "wav", float64(dataSize/alignment) / float64(rate), nil
		}
		return "", 0, errors.New("WAV 文件缺少音轨")
	}
	pos := 0
	if bytes.HasPrefix(b, []byte("ID3")) && len(b) >= 10 {
		size := 0
		for _, n := range b[6:10] {
			if n >= 128 {
				return "", 0, errors.New("MP3 标签无效")
			}
			size = (size << 7) + int(n)
		}
		pos = 10 + size
		if b[3] == 4 && b[5]&16 != 0 {
			pos += 10
		}
	}
	end := len(b)
	if end >= 128 && string(b[end-128:end-125]) == "TAG" {
		end -= 128
	}
	if end >= 32 && string(b[end-32:end-24]) == "APETAGEX" {
		size := int(binary.LittleEndian.Uint32(b[end-20 : end-16]))
		if size >= 32 && size <= end {
			end -= size
		}
	}
	rates := [3]int{44100, 48000, 32000}
	v1 := [16]int{0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320}
	v2 := [16]int{0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160}
	frames := 0
	duration := 0.0
	for pos+4 <= end && b[pos] == 0xff && b[pos+1]&0xe0 == 0xe0 {
		version, layer := (b[pos+1]>>3)&3, (b[pos+1]>>1)&3
		sampleIndex := (b[pos+2] >> 2) & 3
		if version == 1 || layer != 1 || sampleIndex == 3 {
			break
		}
		rate := rates[sampleIndex]
		bits := v1[b[pos+2]>>4]
		samples := 1152
		if version != 3 {
			rate /= 2
			bits = v2[b[pos+2]>>4]
			samples = 576
			if version == 0 {
				rate /= 2
			}
		}
		length := samples*bits*1000/(8*rate) + int((b[pos+2]>>1)&1)
		if bits == 0 || length < 4 || length > end-pos {
			break
		}
		pos += length
		frames++
		duration += float64(samples) / float64(rate)
	}
	if frames >= 2 && pos <= end && len(bytes.Trim(b[pos:end], "\x00")) == 0 {
		return "mp3", math.Round(duration*1000) / 1000, nil
	}
	return "", 0, errors.New("未识别到完整的 MP3 或 PCM WAV 音轨")
}
