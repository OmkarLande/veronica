package config

import "testing"

func TestMaxBuilds(t *testing.T) {
	for in, want := range map[string]int{
		"1": 1, "8": 8, "": 2, "0": 2, "-3": 2, "many": 2, "1.5": 2, "99999999999999999999": 2,
	} {
		if got := maxBuilds(in); got != want {
			t.Errorf("maxBuilds(%q) = %d, want %d", in, got, want)
		}
	}
}
