package main

import (
	"context"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSpeechLimitSharesCooldownAndPreservesProviderDelay(t *testing.T) {
	s := &server{}
	calls := 0
	try := func() error {
		_, err := s.limitedSpeech(context.Background(), func() (any, error) {
			calls++
			return nil, providerHTTPError{httpStatus: 429, retryAfter: "9"}
		})
		return err
	}
	for range 2 {
		w := httptest.NewRecorder()
		respond(w, nil, try())
		if w.Code != 429 || w.Header().Get("Retry-After") != "9" || !strings.Contains(w.Body.String(), "TTS_RATE_LIMITED") {
			t.Fatalf("unexpected rate limit: %d %v %s", w.Code, w.Header(), w.Body.String())
		}
	}
	if calls != 1 {
		t.Fatalf("provider called %d times", calls)
	}
}

func TestSpeechGateSerializesAndCancelsWaiters(t *testing.T) {
	s := &server{}
	started, release, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		s.limitedSpeech(context.Background(), func() (any, error) {
			close(started)
			<-release
			return nil, nil
		})
	}()
	<-started
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := s.limitedSpeech(ctx, func() (any, error) { t.Fatal("called provider after cancellation"); return nil, nil })
	close(release)
	<-done
	if !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}
