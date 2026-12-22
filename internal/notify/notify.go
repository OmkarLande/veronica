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

	"github.com/OmkarLande/veronica/internal/netguard"
)

// Types are the values of Channel.Type.
var Types = map[string]bool{"webhook": true, "discord": true, "telegram": true, "email": true}

// A project's channels are edited by people who aren't admins, so they reach only the
// public internet. Global ones may reach other machines, but never the control network.
var clients = map[netguard.Scope]*http.Client{
	netguard.NoControl:  netguard.Client(netguard.NoControl, 15*time.Second),
	netguard.PublicOnly: netguard.Client(netguard.PublicOnly, 15*time.Second),
}

// Scope is how far the channel may connect.
func (c Channel) Scope() netguard.Scope {
	if c.ProjectID != "" {
		return netguard.PublicOnly
	}
	return netguard.NoControl
}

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

// Kind describes an event that can be switched on and off.
type Kind struct {
	Project   bool // a project can have its own switch for it
	DefaultOn bool // used when nobody chose
}

// Kinds are the events with a switch. Those that notified before the switches existed
// default to on.
var Kinds = map[string]Kind{
	"deploy_failed": {true, true}, "down": {true, true}, "recovered": {true, true},
	"build_started": {true, false}, "deploy_ok": {true, false},
	"backup_failed": {false, true},
	"backup_ok":     {}, "db_write": {}, "cloud_started": {}, "cloud_ok": {}, "cloud_failed": {},
}

func (e Event) render(tpl string) string {
	return strings.NewReplacer("{{kind}}", e.Kind, "{{name}}", e.Name, "{{detail}}", e.Detail, "{{title}}", e.Title, "{{body}}", e.Body).Replace(tpl)
}

// Send delivers one event through a channel.
//
//	webhook:  Endpoint = URL, Secret = optional bearer token
//	discord:  Endpoint = Discord webhook URL
//	telegram: Secret = bot token, Target = chat id
//	email:    Endpoint = smtp host:port, Username = user, Secret = password, Sender = from, Target = recipient
func Send(ctx context.Context, a Channel, ev Event) error {
	title, body := ev.Title, ev.Body
	text, discord := title+"\n"+body, "**"+title+"**\n"+body
	if a.Template != "" {
		body = ev.render(a.Template)
		text, discord = body, body
	}
	postJSON := func(ctx context.Context, url string, hdr map[string]string, v any) error {
		return postJSON(ctx, clients[a.Scope()], url, hdr, v)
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

func postJSON(ctx context.Context, client *http.Client, url string, hdr map[string]string, v any) error {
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

func sendMail(ctx context.Context, a Channel, title, body string) error {
	host, _, err := net.SplitHostPort(a.Endpoint)
	if err != nil {
		return errors.New("SMTP server must look like host:port")
	}
	from := a.Sender
	msg := "From: Veronica <" + from + ">\r\nTo: " + a.Target + "\r\nSubject: " + strings.NewReplacer("\r", " ", "\n", " ").Replace(title) +
		"\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n" + body + "\r\n"
	conn, err := netguard.Dialer(a.Scope()).DialContext(ctx, "tcp", a.Endpoint)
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
		if err := c.Auth(smtp.PlainAuth("", a.Username, a.Secret, host)); err != nil {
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
