package server

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestPerIP(t *testing.T) {
	call := func(h http.HandlerFunc, ip string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "/", nil)
		r.RemoteAddr = "10.0.0.2:1"
		r.Header.Set("X-Forwarded-For", ip)
		w := httptest.NewRecorder()
		h(w, r)
		return w
	}
	ok := func(w http.ResponseWriter, r *http.Request) {}

	h := perIP(2, time.Hour, ok)
	for i, c := range []struct {
		ip   string
		code int
	}{
		{"1.1.1.1", 200}, {"1.1.1.1", 200}, {"1.1.1.1", 429}, {"::ffff:1.1.1.1", 429}, {"2.2.2.2", 200},
		{"2001:db8::1", 200}, {"2001:db8::2", 200}, {"2001:db8::3", 429}, {"2001:db8:0:1::1", 200},
		{"junk", 200}, {"other junk", 200}, {"more junk", 429},
	} {
		w := call(h, c.ip)
		if w.Code != c.code {
			t.Errorf("call %d from %s: %d, want %d", i, c.ip, w.Code, c.code)
		}
		if s, _ := strconv.Atoi(w.Header().Get("Retry-After")); c.code == 429 && (s < 1 || s > 3601) {
			t.Errorf("Retry-After = %q", w.Header().Get("Retry-After"))
		}
	}

	h = perIP(1, 50*time.Millisecond, ok)
	call(h, "1.1.1.1")
	time.Sleep(60 * time.Millisecond)
	if w := call(h, "1.1.1.1"); w.Code != 200 {
		t.Errorf("after the window: %d", w.Code)
	}

	h = perIP(1, time.Hour, ok)
	for i := range maxLimitedIPs {
		call(h, fmt.Sprintf("5.5.%d.%d", i/256, i%256))
	}
	if a, b := call(h, "1.1.1.1"), call(h, "2.2.2.2"); a.Code != 200 || b.Code != 429 {
		t.Errorf("past the memory bound: %d, %d, want 200, 429", a.Code, b.Code)
	}
}

func TestMachineEndpointsAreLimited(t *testing.T) {
	s := newTestServer(t)
	for path, n := range map[string]int{"/hooks/github/x": 600, "/mcp": 600, "/oauth/token": 120, "/oauth/register": 20} {
		for i := range n {
			if w := s.do("", "POST", path, nil); w.Code == 429 {
				t.Fatalf("%s: limited after %d calls", path, i)
			}
		}
		s.want(s.do("", "POST", path, nil), 429, "too many")
	}
	if w := s.do("", "GET", "/healthz", nil); !strings.Contains(w.Body.String(), "ok") {
		t.Errorf("healthz: %d", w.Code)
	}
}
