package main

import (
	"context"
	"errors"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
)

type speechRateLimit struct {
	fault
	seconds int
}

func (e speechRateLimit) Unwrap() error   { return e.fault }
func (speechRateLimit) ErrorCode() string { return "TTS_RATE_LIMITED" }

func speechLimit(seconds int) speechRateLimit {
	return speechRateLimit{fault{429, "配音服务繁忙，请稍后重试"}, max(seconds, 1)}
}

func speechRetrySeconds(header string) int {
	header = strings.TrimSpace(header)
	if n, err := strconv.ParseInt(header, 10, 32); err == nil && n >= 0 {
		return max(1, int(n))
	}
	if date, err := http.ParseTime(header); err == nil {
		return max(1, int(math.Ceil(time.Until(date).Seconds())))
	}
	return 2
}

type speechGate struct {
	slot   chan struct{}
	resume time.Time // accessed only by the holder of slot
}

func (s *server) limitedSpeech(ctx context.Context, run func() (any, error)) (any, error) {
	key := aiValue(ctx, "DASHSCOPE_WORKSPACE_ID")
	entry, _ := s.speechGates.LoadOrStore(key, &speechGate{slot: make(chan struct{}, 1)})
	gate := entry.(*speechGate)
	timer := time.NewTimer(12 * time.Second)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-timer.C:
		return nil, speechLimit(2)
	case gate.slot <- struct{}{}:
	}
	defer func() { <-gate.slot }()
	if wait := time.Until(gate.resume); wait > 0 {
		return nil, speechLimit(int(math.Ceil(wait.Seconds())))
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	raw, err := run()
	var upstream providerHTTPError
	if errors.As(err, &upstream) && upstream.httpStatus == 429 {
		limit := speechLimit(speechRetrySeconds(upstream.retryAfter))
		gate.resume = time.Now().Add(time.Duration(limit.seconds) * time.Second)
		return nil, limit
	}
	return raw, err
}
