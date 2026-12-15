package caddy

import (
	"strings"
	"testing"
)

// Every routed host compresses responses before proxying.
func TestBuildEncodesBeforeProxy(t *testing.T) {
	b, err := New("http://127.0.0.1:2019", "").build([]Route{{Host: "app.example.com", Upstream: "app:3000"}})
	if err != nil {
		t.Fatal(err)
	}
	s := string(b)
	enc, proxy := strings.Index(s, `"handler":"encode"`), strings.Index(s, `"handler":"reverse_proxy"`)
	if enc < 0 || proxy < 0 || enc > proxy {
		t.Fatalf("want encode before reverse_proxy, got %s", s)
	}
}
