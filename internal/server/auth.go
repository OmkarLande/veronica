package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/OmkarLande/veronica/internal/audit"
	"github.com/OmkarLande/veronica/internal/secure"
	"github.com/OmkarLande/veronica/internal/team"
)

const (
	sessionCookie = "vero_session"
	sessionTTL    = 12 * time.Hour
	confirmTTL    = 10 * time.Minute // how long an entered password covers sensitive changes
	stepTTL       = 5 * time.Minute  // time to type the two-factor code after the password

	failsPerIP   = 5
	failsPerUser = 20 // higher, so a stranger can't lock someone out with a handful of tries
	failsWindow  = 15 * time.Minute
)

// ---------- who is asking ----------

type ctxKey struct{}

func actorOf(r *http.Request) team.Actor { a, _ := r.Context().Value(ctxKey{}).(team.Actor); return a }

// session returns the signed-in person, or false if the cookie is invalid, expired, from
// before a sign-out, or belongs to someone disabled.
func (s *Server) session(r *http.Request) (team.Actor, bool) {
	c, err := r.Cookie(sessionCookie)
	if err != nil {
		return team.Actor{}, false
	}
	ses, ok := s.keys.VerifySession(c.Value)
	if !ok {
		return team.Actor{}, false
	}
	u, ok := s.team.Get(ses.User)
	if !ok || u.Disabled || u.Epoch != ses.Epoch {
		return team.Actor{}, false
	}
	return team.Actor{User: u, Write: true, At: ses.At}, true
}

func (s *Server) requireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		a, ok := s.session(r)
		if !ok {
			writeErr(w, http.StatusUnauthorized, "not logged in")
			return
		}
		// CSRF: state-changing calls must carry a custom header, which a
		// cross-site form or image can't send.
		if r.Method != http.MethodGet && r.Header.Get("X-Veronica") != "1" {
			writeErr(w, http.StatusForbidden, "missing X-Veronica header")
			return
		}
		if a.User.MustSetUpTwoFactor() && r.URL.Path != "/api/me" && !strings.HasPrefix(r.URL.Path, "/api/me/") {
			writeErrCode(w, http.StatusForbidden, "setup_2fa", "set up two-factor login first")
			return
		}
		s.team.Seen(a.User)
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), ctxKey{}, a)))
	})
}

func (s *Server) setSession(w http.ResponseWriter, u team.User) {
	now := time.Now()
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookie, Value: s.keys.SignSession(secure.Session{User: u.ID, Epoch: u.Epoch, At: now, Exp: now.Add(sessionTTL)}), Path: "/",
		HttpOnly: true, Secure: s.cfg.SecureCookie, SameSite: http.SameSiteStrictMode, MaxAge: int(sessionTTL.Seconds()),
	})
}

// writeErrCode is writeErr with a code the dashboard reacts to.
func writeErrCode(w http.ResponseWriter, status int, code, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg, "code": code})
}

// ---------- failed tries ----------

type loginLimiter struct {
	mu    sync.Mutex
	fails map[string][]time.Time
}

func newLoginLimiter() *loginLimiter { return &loginLimiter{fails: map[string][]time.Time{}} }

// take counts one try for ip and one for name before it is checked, so parallel guesses
// can't slip past the limit. A good try calls giveBack. ok is false when a limit is reached.
func (l *loginLimiter) take(ip, name string) (giveBack func(), ok bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	for k, ts := range l.fails { // times are in order, so the last one decides
		if now.Sub(ts[len(ts)-1]) > failsWindow {
			delete(l.fails, k)
		}
	}
	name = strings.ToLower(name)
	if len(name) > 64 {
		name = name[:64]
	}
	keys := map[string]int{"ip:" + ip: failsPerIP, "user:" + name: failsPerUser}
	for k, max := range keys {
		n := 0
		for _, t := range l.fails[k] {
			if now.Sub(t) <= failsWindow {
				n++
			}
		}
		if n >= max {
			return nil, false
		}
	}
	for k := range keys {
		l.fails[k] = append(l.fails[k], now)
	}
	return func() {
		l.mu.Lock()
		defer l.mu.Unlock()
		for k := range keys {
			for i, t := range l.fails[k] {
				if t.Equal(now) {
					l.fails[k] = append(l.fails[k][:i:i], l.fails[k][i+1:]...)
					break
				}
			}
			if len(l.fails[k]) == 0 {
				delete(l.fails, k)
			}
		}
	}, true
}

// ---------- signing in ----------

type credentials struct {
	Username string `json:"username"`
	Password string `json:"password"`
	Step     string `json:"step"` // proof of a correct password, for the second request
	Code     string `json:"code"` // authenticator or recovery code
}

var (
	errBlocked  = errors.New("Too many failed attempts. Try again in 15 minutes.")
	errPassword = errors.New("Wrong username or password.")
	errCode     = errors.New("That code is wrong or was already used. Try the newest one.")
	errStep     = errors.New("Signing in took too long. Enter your password again.")
)

// authenticate is the one way in, shared by the login page and the page that connects
// Claude. With a step but no error, the password was right and a code is needed next.
func (s *Server) authenticate(r *http.Request, c credentials, where string) (u team.User, step string, err error) {
	ip := clientIP(r)
	if c.Step != "" {
		var ok bool
		if u, ok = s.checkStep(c.Step); !ok {
			return u, "", errStep
		}
		c.Username = u.Username
	}
	giveBack, ok := s.limiter.take(ip, c.Username)
	if !ok {
		return u, "", errBlocked
	}
	fail := func(err error) (team.User, string, error) {
		s.audit.Write(audit.Entry{User: c.Username, IP: ip, Action: "login.failed", Detail: where})
		time.Sleep(500 * time.Millisecond)
		return team.User{}, "", err
	}
	if c.Step == "" {
		if u, ok = s.checkPassword(c.Username, c.Password); !ok {
			return fail(errPassword)
		}
	}
	if u.HasTwoFactor() {
		if c.Code == "" {
			giveBack()
			return u, s.newStep(u), nil
		}
		recovery, err := s.team.UseCode(u.ID, c.Code)
		if err != nil {
			return fail(errCode)
		}
		if recovery {
			s.audit.Write(audit.Entry{User: u.Username, UserID: u.ID, IP: ip, Action: "login.recovery", Detail: strconv.Itoa(len(u.RecoveryHash)-1) + " recovery codes left"})
		}
	}
	giveBack()
	return u, "", nil
}

// checkPassword takes as long for an unknown name as for a wrong password.
func (s *Server) checkPassword(name, password string) (team.User, bool) {
	u, ok := s.team.ByName(name)
	hash := u.PasswordHash
	if !ok || u.Role == team.Owner {
		hash = s.cfg.AdminPasswordHash
	}
	match := secure.CheckPassword(hash, password)
	return u, ok && match && !u.Disabled
}

// newStep proves for a few minutes that u entered the right password.
func (s *Server) newStep(u team.User) string {
	v := u.ID + "." + strconv.Itoa(u.Epoch) + "." + strconv.FormatInt(time.Now().Add(stepTTL).Unix(), 10)
	return v + "." + s.keys.MAC("login-step\x1f"+v)
}

func (s *Server) checkStep(step string) (team.User, bool) {
	p := strings.Split(step, ".")
	if len(p) != 4 || !secureEqual(p[3], s.keys.MAC("login-step\x1f"+strings.Join(p[:3], "."))) {
		return team.User{}, false
	}
	exp, err := strconv.ParseInt(p[2], 10, 64)
	u, ok := s.team.Get(p[0])
	return u, ok && err == nil && time.Now().Unix() < exp && !u.Disabled && strconv.Itoa(u.Epoch) == p[1]
}

func authStatus(err error) int {
	if err == errBlocked {
		return http.StatusTooManyRequests
	}
	return http.StatusUnauthorized
}

func (s *Server) login(w http.ResponseWriter, r *http.Request) {
	var c credentials
	if err := decode(r, &c); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	u, step, err := s.authenticate(r, c, "")
	switch {
	case err == errStep:
		writeErrCode(w, http.StatusUnauthorized, "restart", err.Error())
	case err != nil:
		writeErr(w, authStatus(err), err.Error())
	case step != "":
		writeJSON(w, map[string]string{"step": step})
	default:
		s.setSession(w, u)
		s.audit.Write(audit.Entry{User: u.Username, UserID: u.ID, IP: clientIP(r), Action: "login"})
		writeJSON(w, map[string]string{"user": u.Username})
	}
}

func (s *Server) logout(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{Name: sessionCookie, Value: "", Path: "/", MaxAge: -1,
		HttpOnly: true, Secure: s.cfg.SecureCookie, SameSite: http.SameSiteStrictMode})
	writeJSON(w, map[string]bool{"ok": true})
}

// ---------- your own account ----------

func (s *Server) registerMe(api *apiMux) {
	api.route("GET /api/me", anyone, s.me)
	api.route("POST /api/me/confirm", anyone, dashboardOnly(s.confirmPassword))
	api.route("POST /api/me/signout-all", anyone, dashboardOnly(s.signOutAll))
	api.route("POST /api/me/2fa/start", anyone, dashboardOnly(s.sensitive(s.startTwoFactor)))
	api.route("POST /api/me/2fa", anyone, dashboardOnly(s.sensitive(s.enableTwoFactor)))
	api.route("DELETE /api/me/2fa", anyone, dashboardOnly(s.sensitive(s.disableTwoFactor)))
}

// dashboardOnly keeps MCP clients away from someone's login.
func dashboardOnly(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if actorOf(r).Via != "" {
			writeErr(w, http.StatusForbidden, "only possible in the dashboard")
			return
		}
		h(w, r)
	}
}

// sensitive asks for the password again unless it was entered in the last ten minutes,
// so a stolen open session can't change who may sign in.
func (s *Server) sensitive(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if time.Since(actorOf(r).At) > confirmTTL {
			writeErrCode(w, http.StatusForbidden, "confirm", "enter your password to continue")
			return
		}
		h(w, r)
	}
}

func (s *Server) me(w http.ResponseWriter, r *http.Request) {
	u := actorOf(r).User
	writeJSON(w, map[string]any{
		"user": u.Username, "id": u.ID, "role": u.Role, "grants": grantsOut(u.Grants),
		"twoFactor": u.HasTwoFactor(), "mustSetUp2fa": u.MustSetUpTwoFactor(), "recoveryLeft": len(u.RecoveryHash),
		"routing": s.caddy.Enabled(), "publicUrl": s.publicURL(r),
		"dashboardDomain": s.cfg.DashboardDomain, "hooksDomain": s.cfg.HooksDomain,
	})
}

func (s *Server) confirmPassword(w http.ResponseWriter, r *http.Request) {
	var in struct{ Password string }
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	u := actorOf(r).User
	giveBack, ok := s.limiter.take(clientIP(r), u.Username)
	if !ok {
		writeErr(w, http.StatusTooManyRequests, errBlocked.Error())
		return
	}
	if _, ok := s.checkPassword(u.Username, in.Password); !ok {
		s.record(r, "confirm.failed", "", "")
		time.Sleep(500 * time.Millisecond)
		writeErr(w, http.StatusForbidden, "Wrong password.") // not 401: the session is still fine
		return
	}
	giveBack()
	s.setSession(w, u)
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *Server) signOutAll(w http.ResponseWriter, r *http.Request) {
	if err := s.team.SignOut(actorOf(r).User.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.record(r, "signout.all", "", "")
	s.logout(w, r)
}

func (s *Server) startTwoFactor(w http.ResponseWriter, r *http.Request) {
	u, secret := actorOf(r).User, team.NewTOTPSecret()
	s.setupMu.Lock()
	s.setup[u.ID] = secret
	s.setupMu.Unlock()
	// The host tells several Veronicas apart in the authenticator app.
	label := "Veronica"
	if s.cfg.DashboardDomain != "" {
		label += " " + s.cfg.DashboardDomain
	}
	uri := "otpauth://totp/" + url.PathEscape(label+":"+u.Username) + "?secret=" + secret + "&issuer=" + url.PathEscape(label)
	writeJSON(w, map[string]string{"secret": secret, "uri": uri})
}

func (s *Server) enableTwoFactor(w http.ResponseWriter, r *http.Request) {
	var in struct{ Code string }
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	u := actorOf(r).User
	s.setupMu.Lock()
	secret := s.setup[u.ID]
	s.setupMu.Unlock()
	if secret == "" {
		writeErr(w, http.StatusConflict, "This setup expired. Reload the page and scan the new code.")
		return
	}
	codes, err := s.team.EnableTwoFactor(u.ID, secret, in.Code)
	if errors.Is(err, team.ErrWrongCode) {
		writeErr(w, http.StatusBadRequest, "That code doesn't match. Check that your phone's clock is right and enter the newest code.")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.setupMu.Lock()
	delete(s.setup, u.ID)
	s.setupMu.Unlock()
	s.record(r, "2fa.enable", "", "")
	writeJSON(w, map[string]any{"recoveryCodes": codes})
}

func (s *Server) disableTwoFactor(w http.ResponseWriter, r *http.Request) {
	u := actorOf(r).User
	if u.Role != team.Member {
		writeErr(w, http.StatusForbidden, "The owner and admins must use two-factor login. Set it up again to move it to a new phone.")
		return
	}
	if err := s.team.DisableTwoFactor(u.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.record(r, "2fa.disable", "", "")
	writeJSON(w, map[string]bool{"ok": true})
}
