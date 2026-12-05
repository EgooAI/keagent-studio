package main

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"testing"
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
