// Package netguard makes outgoing connections to addresses people type in. Veronica sits
// on its own control network next to the Docker proxy, so nobody may point an alert or a
// health check there. The check runs on the address actually dialled, so a domain name or
// a redirect can't get around it.
package netguard

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"syscall"
	"time"
)

// Scope is how far a connection may reach.
type Scope int

const (
	NoControl  Scope = iota // anywhere except Veronica's control network
	PublicOnly              // the public internet only
)

var ErrBlocked = errors.New("this address isn't allowed: it is inside Veronica's own network")
var errPrivate = errors.New("this address isn't allowed: it is a private address, not a public one")

var control = netip.MustParsePrefix("172.30.250.0/24") // veronica_ctl in deploy/docker-compose.yml

// notPublic are ranges Go doesn't call private but that still lead inside: shared
// carrier addresses, "this network", benchmarking, reserved, and IPv6 forms that wrap IPv4.
var notPublic = func() (out []netip.Prefix) {
	for _, p := range []string{"0.0.0.0/8", "100.64.0.0/10", "192.0.0.0/24", "198.18.0.0/15", "240.0.0.0/4", "64:ff9b::/96", "64:ff9b:1::/48", "2002::/16", "2001::/32", "::/96", "fec0::/10"} {
		out = append(out, netip.MustParsePrefix(p))
	}
	return out
}()

// Allowed checks one address.
func Allowed(ip netip.Addr, s Scope) error {
	ip = ip.Unmap().WithZone("")
	if control.Contains(ip) {
		return ErrBlocked
	}
	if s != PublicOnly {
		return nil
	}
	if !ip.IsValid() || !ip.IsGlobalUnicast() || ip.IsPrivate() {
		return errPrivate
	}
	for _, p := range notPublic {
		if p.Contains(ip) {
			return errPrivate
		}
	}
	return nil
}

// Dialer refuses forbidden addresses after the name is resolved.
func Dialer(s Scope) *net.Dialer {
	return &net.Dialer{Timeout: 15 * time.Second, Control: func(_, addr string, _ syscall.RawConn) error {
		ap, err := netip.ParseAddrPort(addr)
		if err != nil {
			return fmt.Errorf("%w (%s)", ErrBlocked, addr)
		}
		return Allowed(ap.Addr(), s)
	}}
}

// Client is an HTTP client that connects through Dialer, redirects included. It ignores
// HTTP_PROXY: a proxy would make the connection for us, unchecked.
func Client(s Scope, timeout time.Duration) *http.Client {
	return &http.Client{Timeout: timeout, Transport: &http.Transport{
		DialContext: Dialer(s).DialContext, TLSHandshakeTimeout: 10 * time.Second,
		MaxIdleConns: 20, IdleConnTimeout: 30 * time.Second, ForceAttemptHTTP2: true,
	}}
}

// CheckURL tells someone early that a URL won't work. A name that doesn't resolve yet is
// fine here; the dialer still checks it on every use.
func CheckURL(ctx context.Context, raw string, s Scope) error {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" {
		return errors.New("that URL looks invalid")
	}
	return CheckHost(ctx, u.Hostname(), s)
}

// CheckHost is CheckURL for a bare host name or address.
func CheckHost(ctx context.Context, host string, s Scope) error {
	if ip, err := netip.ParseAddr(strings.Trim(host, "[]")); err == nil {
		return Allowed(ip, s)
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return nil
	}
	for _, ip := range ips {
		if err := Allowed(ip, s); err != nil {
			return err
		}
	}
	return nil
}
