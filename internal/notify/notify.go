// Package notify delivers short alerts to a configured channel: a generic JSON
// webhook, a Discord webhook, a Telegram bot or SMTP email. Standard library only.
package notify

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/smtp"
	"strings"
	"time"

	"github.com/OmkarLande/veronica/internal/store"
)

// Types are the values of Account.Type for kind "notify".
var Types = map[string]bool{"webhook": true, "discord": true, "telegram": true, "email": true}

var client = &http.Client{Timeout: 15 * time.Second}

// Event is one alert. Title and Body are Veronica's default wording; a channel with a
// Template replaces the whole message with it, filling {{kind}}, {{name}}, {{detail}},
// {{title}} and {{body}}.
type Event struct {
	Kind   string // one of Kinds, or test
	Name   string // what it is about: project, database, server, backup target
	Detail string // the error or a short note
	Title  string
	Body   string
}

// Kinds are the event kinds a user can switch off in Settings, with their default.
// Events that notified before the switches existed default to on.
var Kinds = map[string]bool{
	"backup_ok": false, "backup_failed": true, "db_write": false,
	"build_started": false, "deploy_ok": false, "deploy_failed": true,
	"down": true, "recovered": true,
	"cloud_started": false, "cloud_ok": false, "cloud_failed": false,
}

// Enabled reports whether an event of kind is sent, given the saved choices.
// Kinds that cannot be switched (test) are always sent.
func Enabled(saved map[string]bool, kind string) bool {
	if on, ok := saved[kind]; ok {
		return on
	}
	def, known := Kinds[kind]
	return def || !known
}

func (e Event) render(tpl string) string {
	return strings.NewReplacer("{{kind}}", e.Kind, "{{name}}", e.Name, "{{detail}}", e.Detail, "{{title}}", e.Title, "{{body}}", e.Body).Replace(tpl)
}

// Send delivers one event through the channel described by a.
//
//	webhook:  Endpoint = URL, Secret = optional bearer token
//	discord:  Endpoint = Discord webhook URL
//	telegram: Secret = bot token, Target = chat id
//	email:    Endpoint = smtp host:port, AccessKey = user, Secret = password, From = sender, Target = recipient
func Send(ctx context.Context, a store.Account, ev Event) error {
	title, body := ev.Title, ev.Body
	text, discord := title+"\n"+body, "**"+title+"**\n"+body
	if a.Template != "" {
		body = ev.render(a.Template)
		text, discord = body, body
	}
	switch a.Type {
	case "webhook":
		hdr := map[string]string{}
		if a.Secret != "" {
			hdr["Authorization"] = "Bearer " + a.Secret
		}
		return postJSON(ctx, a.Endpoint, hdr, map[string]string{"title": title, "message": body, "text": text, "kind": ev.Kind, "name": ev.Name, "detail": ev.Detail, "source": "veronica"})
	case "discord":
		return postJSON(ctx, a.Endpoint, nil, map[string]string{"content": discord})
	case "telegram":
		return postJSON(ctx, "https://api.telegram.org/bot"+a.Secret+"/sendMessage", nil,
			map[string]string{"chat_id": a.Target, "text": text})
	case "email":
		return sendMail(ctx, a, title, body)
	}
	return fmt.Errorf("unknown notification type %q", a.Type)
}

func postJSON(ctx context.Context, url string, hdr map[string]string, v any) error {
	b, _ := json.Marshal(v)
	req, err := http.NewRequestWithContext(ctx, "POST", url, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	for k, val := range hdr {
		req.Header.Set(k, val)
	}
	resp, err := client.Do(req)
	if err != nil {
		return errors.New(scrub(err.Error(), url))
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 300))
		return fmt.Errorf("%s: %s", resp.Status, strings.TrimSpace(string(msg)))
	}
	return nil
}

// scrub removes a URL (which can embed a bot token or webhook secret) from an error.
func scrub(msg, url string) string { return strings.ReplaceAll(msg, url, "<url>") }

func sendMail(ctx context.Context, a store.Account, title, body string) error {
	host, _, err := net.SplitHostPort(a.Endpoint)
	if err != nil {
		return errors.New("SMTP server must look like host:port")
	}
	from := a.From
	msg := "From: Veronica <" + from + ">\r\nTo: " + a.Target + "\r\nSubject: " + strings.NewReplacer("\r", " ", "\n", " ").Replace(title) +
		"\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n" + body + "\r\n"
	d := net.Dialer{Timeout: 15 * time.Second}
	conn, err := d.DialContext(ctx, "tcp", a.Endpoint)
	if err != nil {
		return err
	}
	if strings.HasSuffix(a.Endpoint, ":465") {
		conn = tls.Client(conn, &tls.Config{ServerName: host})
	}
	_ = conn.SetDeadline(time.Now().Add(30 * time.Second))
	c, err := smtp.NewClient(conn, host)
	if err != nil {
		return err
	}
	defer c.Close()
	if ok, _ := c.Extension("STARTTLS"); ok {
		if err := c.StartTLS(&tls.Config{ServerName: host}); err != nil {
			return err
		}
	}
	if a.Secret != "" {
		if err := c.Auth(smtp.PlainAuth("", a.AccessKey, a.Secret, host)); err != nil {
			return err
		}
	}
	if err := c.Mail(from); err != nil {
		return err
	}
	if err := c.Rcpt(a.Target); err != nil {
		return err
	}
	w, err := c.Data()
	if err != nil {
		return err
	}
	if _, err := w.Write([]byte(msg)); err != nil {
		return err
	}
	if err := w.Close(); err != nil {
		return err
	}
	return c.Quit()
}
