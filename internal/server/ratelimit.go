package server

import (
	"net/http"
	"net/netip"
	"strconv"
	"sync"
	"time"
)

// maxLimitedIPs bounds perIP's memory. When it is reached, a new address replaces a random one,
// whose count starts over: a flood of addresses can loosen the limit but not lock anyone out.
const maxLimitedIPs = 10_000

// perIP answers 429 once an address has called next n times in the current window. Every call
// of perIP counts on its own.
func perIP(n int, window time.Duration, next http.HandlerFunc) http.HandlerFunc {
	var (
		mu    sync.Mutex
		calls = map[netip.Prefix]int{}
		ends  time.Time
	)
	return func(w http.ResponseWriter, r *http.Request) {
		key := ipKey(clientIP(r))
		mu.Lock()
		now := time.Now()
		if !now.Before(ends) {
			clear(calls)
			ends = now.Add(window)
		}
		if _, known := calls[key]; !known && len(calls) >= maxLimitedIPs {
			for k := range calls {
				delete(calls, k)
				break
			}
		}
		over := calls[key] >= n
		if !over {
			calls[key]++
		}
		wait := ends.Sub(now)
		mu.Unlock()
		if over {
			w.Header().Set("Retry-After", strconv.Itoa(int(wait/time.Second)+1))
			writeErr(w, http.StatusTooManyRequests, "too many requests; try again later")
			return
		}
		next(w, r)
	}
}

// ipKey groups IPv6 by /64, which one machine usually has to itself. Anything that isn't an
// address gets the zero Prefix.
func ipKey(ip string) netip.Prefix {
	a, err := netip.ParseAddr(ip)
	if err != nil {
		return netip.Prefix{}
	}
	a = a.Unmap()
	bits := 32
	if a.Is6() {
		bits = 64
	}
	p, _ := a.Prefix(bits)
	return p
}
