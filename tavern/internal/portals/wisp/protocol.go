package wisp

import (
	"encoding/binary"
	"strings"
	"unicode/utf8"
)

const (
	packetConnect  byte = 0x01
	packetData     byte = 0x02
	packetContinue byte = 0x03
	packetClose    byte = 0x04

	streamTypeTCP byte = 0x01
	streamTypeUDP byte = 0x02

	closeReasonVoluntary    byte = 0x02
	closeReasonNetworkError byte = 0x03
	closeReasonInvalidInfo  byte = 0x41
	closeReasonUnreachable  byte = 0x42
	closeReasonTimeout      byte = 0x43
	closeReasonRefused      byte = 0x44
	closeReasonThrottled    byte = 0x49

	initialBufferSize uint32 = 128
	continueThreshold uint32 = 64
	maxTCPChunkSize          = 64 * 1024
	maxWSReadLimit    int64  = 1 << 20
	maxDstAddrLen            = 253
	maxActiveStreams         = 512
)

func encodeContinue(streamID uint32, bufferRemaining uint32) []byte {
	frame := make([]byte, 9)
	frame[0] = packetContinue
	binary.LittleEndian.PutUint32(frame[1:5], streamID)
	binary.LittleEndian.PutUint32(frame[5:9], bufferRemaining)
	return frame
}

func encodeData(streamID uint32, payload []byte) []byte {
	frame := make([]byte, 5+len(payload))
	frame[0] = packetData
	binary.LittleEndian.PutUint32(frame[1:5], streamID)
	copy(frame[5:], payload)
	return frame
}

func encodeClose(streamID uint32, reason byte) []byte {
	frame := make([]byte, 6)
	frame[0] = packetClose
	binary.LittleEndian.PutUint32(frame[1:5], streamID)
	frame[5] = reason
	return frame
}

func parseConnect(payload []byte) (byte, string, uint16, bool) {
	if len(payload) < 4 {
		return 0, "", 0, false
	}
	streamType := payload[0]
	if streamType != streamTypeTCP && streamType != streamTypeUDP {
		return 0, "", 0, false
	}
	dstPort := binary.LittleEndian.Uint16(payload[1:3])
	if dstPort == 0 {
		return 0, "", 0, false
	}
	dstAddr := string(payload[3:])
	if dstAddr == "" || len(dstAddr) > maxDstAddrLen || !utf8.ValidString(dstAddr) {
		return 0, "", 0, false
	}
	return streamType, dstAddr, dstPort, true
}

func mapCloseReason(data []byte) byte {
	msg := strings.TrimSpace(string(data))
	if msg == "" || strings.EqualFold(msg, "EOF") {
		return closeReasonVoluntary
	}
	lower := strings.ToLower(msg)
	switch {
	case strings.Contains(lower, "timeout") || strings.Contains(lower, "timed out"):
		return closeReasonTimeout
	case strings.Contains(lower, "refused"):
		return closeReasonRefused
	case strings.Contains(lower, "unreachable"):
		return closeReasonUnreachable
	default:
		return closeReasonNetworkError
	}
}
