package netguard

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"
)

func TestAllowed(t *testing.T) {
	for addr, want := range map[string][2]bool{ // allowed for NoControl, PublicOnly
		"172.30.250.3": {false, false}, "::ffff:172.30.250.3": {false, false},
		"172.30.251.3": {true, false}, "127.0.0.1": {true, false}, "10.0.0.5": {true, false}, "192.168.1.1": {true, false},
		"169.254.169.254": {true, false}, "100.64.0.1": {true, false}, "0.0.0.0": {true, false}, "::1": {true, false},
		"fd00::1": {true, false}, "fe80::1": {true, false}, "64:ff9b::ac1e:fa03": {true, false}, "255.255.255.255": {true, false},
		"1.1.1.1": {true, true}, "2606:4700::1111": {true, true},
	} {
		ip := netip.MustParseAddr(addr)
		if got := [2]bool{Allowed(ip, NoControl) == nil, Allowed(ip, PublicOnly) == nil}; got != want {
			t.Errorf("%s: got %v, want %v", addr, got, want)
		}
	}
	if Allowed(netip.Addr{}, PublicOnly) == nil {
		t.Error("an empty address is allowed")
	}
}

func TestClientChecksEveryHop(t *testing.T) {
	inside := httptest.NewServer(http.RedirectHandler("http://172.30.250.3:2375/containers/json", http.StatusTemporaryRedirect))
	defer inside.Close()
	if _, err := Client(NoControl, 5*time.Second).Get(inside.URL); !errors.Is(err, ErrBlocked) {
		t.Fatalf("a redirect into the control network: %v", err)
	}
	if _, err := Client(PublicOnly, 5*time.Second).Get(inside.URL); err == nil || !strings.Contains(err.Error(), "private address") {
		t.Fatalf("a loopback address: %v", err)
	}
	if _, err := Client(PublicOnly, 5*time.Second).Get(strings.Replace(inside.URL, "127.0.0.1", "localhost", 1)); err == nil || !strings.Contains(err.Error(), "private address") {
		t.Fatalf("a name that points inside: %v", err)
	}
	for _, u := range []string{"http://172.30.250.3:2375", "http://[::ffff:172.30.250.3]/", "://", "http:///x"} {
		if CheckURL(context.Background(), u, NoControl) == nil {
			t.Errorf("%s passed", u)
		}
	}
}
