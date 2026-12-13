package server

import "testing"

func TestMergeDomains(t *testing.T) {
	cur := map[string]string{"myapp-api": "myapp-api.example.com", "myapp-web": "myapp.example.com"}
	got, err := mergeDomains(cur, map[string]string{"myapp-api": "", "backup": " Backup.EXAMPLE.com "})
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := got["myapp-api"]; ok {
		t.Error("empty value should remove the domain")
	}
	if got["myapp-web"] != "myapp.example.com" || got["backup"] != "backup.example.com" {
		t.Errorf("merge result: %v", got)
	}
	if cur["myapp-api"] != "myapp-api.example.com" {
		t.Error("input map was modified")
	}
	for _, bad := range []map[string]string{
		{"api; rm -rf /": "a.example.com"},
		{"api": "not a domain"},
		{"api": "https://a.example.com"},
	} {
		if _, err := mergeDomains(nil, bad); err == nil {
			t.Errorf("expected an error for %v", bad)
		}
	}
}
