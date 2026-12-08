package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestUploadReadFailureStatus(t *testing.T) {
	for _, v := range []struct {
		err    error
		status int
	}{{&http.MaxBytesError{Limit: 16}, 413}, {context.DeadlineExceeded, 408}, {io.ErrUnexpectedEOF, 499}, {context.Canceled, 499}, {errors.New("bad reader"), 400}} {
		if got := requestBodyError(v.err).(fault).status; got != v.status {
			t.Fatalf("%v -> %d", v.err, got)
		}
	}
}

func TestGzipSessionResponse(t *testing.T) {
	s := &server{secret: "local-test"}
	call := func(name, path string, encodings ...string) *httptest.ResponseRecorder {
		r := signedGatewayRequest(s, "GET", path, actor{UserID: "u", SessionID: "s", Name: name})
		for _, encoding := range encodings {
			r.Header.Add("Accept-Encoding", encoding)
		}
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		return w
	}
	const path = "/v1/session"
	base := call("", path).Body.Len()
	for _, tc := range []struct {
		size       int
		encodings  []string
		compressed bool
	}{
		{1023, []string{"gzip"}, false},
		{1024, []string{"br", "GZip;q=0.5"}, true},
		{2048, []string{"br, gzip"}, true},
		{2048, []string{"gzip;q=0, br"}, false},
		{2048, []string{"x-gzip-test"}, false},
		{2048, nil, false},
	} {
		name := strings.Repeat("a", tc.size-base)
		plain := call(name, path)
		w := call(name, path, tc.encodings...)
		headers := w.Result().Header
		vary := headers.Values("Vary")
		if w.Code != 200 || (headers.Get("Content-Encoding") == "gzip") != tc.compressed ||
			!slices.Contains(vary, "Origin") || !slices.Contains(vary, "Accept-Encoding") || headers.Get("X-Request-Id") == "" {
			t.Fatalf("%+v: %d %v", tc, w.Code, headers)
		}
		body := w.Body.Bytes()
		if tc.compressed {
			gz, err := gzip.NewReader(bytes.NewReader(body))
			if err != nil {
				t.Fatal(err)
			}
			body, err = io.ReadAll(gz)
			gz.Close()
			if err != nil {
				t.Fatal(err)
			}
		}
		if len(body) != tc.size || !bytes.Equal(body, plain.Body.Bytes()) {
			t.Fatalf("%+v: response changed", tc)
		}
	}
	r := httptest.NewRequest("GET", "/v1/music/file/missing", nil)
	r.Header.Set("Accept-Encoding", "gzip")
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	if slices.Contains(w.Result().Header.Values("Vary"), "Accept-Encoding") {
		t.Fatal("binary route entered JSON negotiation")
	}
}

type deadlineRecorder struct {
	*httptest.ResponseRecorder
	deadline time.Time
}

func (w *deadlineRecorder) SetWriteDeadline(d time.Time) error { w.deadline = d; return nil }

func TestGzipPreservesStatusAndController(t *testing.T) {
	for _, tc := range []struct {
		value  any
		err    error
		status int
	}{
		{accepted{strings.Repeat("a", 2048)}, nil, 202},
		{nil, exchangeFail(403, "DEVICE_REPLACED", strings.Repeat("a", 2048)), 403},
	} {
		w := &deadlineRecorder{ResponseRecorder: httptest.NewRecorder()}
		gz := &gzipResponseWriter{ResponseWriter: w}
		if err := http.NewResponseController(gz).SetWriteDeadline(time.Now()); err != nil || w.deadline.IsZero() {
			t.Fatal("write deadline did not reach underlying writer", err)
		}
		respond(gz, tc.value, tc.err)
		if w.Code != tc.status || w.Result().Header.Get("Content-Encoding") != "gzip" {
			t.Fatal("compressed status", w.Code, w.Header())
		}
	}
}
func TestProviderPoolAndAddressFallback(t *testing.T) {
	firstClient, secondClient := providerClient(), providerClient()
	firstClient.Timeout = 0
	if firstClient.Transport != secondClient.Transport || secondClient.Timeout == 0 {
		t.Fatal("pool changed")
	}
	var calls int
	first, other := net.Pipe()
	defer other.Close()
	conn, err := dialProviderAddresses(t.Context(), "tcp", "443", []net.IPAddr{{IP: net.IPv4(8, 8, 8, 8)}, {IP: net.IPv4(1, 1, 1, 1)}}, func(context.Context, string, string) (net.Conn, error) {
		calls++
		if calls == 1 {
			return nil, errors.New("unreachable")
		}
		return first, nil
	})
	if err != nil || calls != 2 {
		t.Fatal(err, calls)
	}
	conn.Close()
}
