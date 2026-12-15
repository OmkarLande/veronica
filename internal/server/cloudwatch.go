package server

import (
	"context"
	"time"

	"github.com/OmkarLande/veronica/internal/notify"
	"github.com/OmkarLande/veronica/internal/render"
	"github.com/OmkarLande/veronica/internal/vercel"
)

// Vercel and Render build alerts. Veronica doesn't run those builds, so while one of
// the cloud_* notifications is on it polls each account every two minutes and
// notifies when a build is seen in a new phase. A build first seen more than five
// minutes after it was created only counts once it changes again, so old builds and
// restarts don't flood the channel.

type cloudBuild struct {
	id, name, state, detail string
	created                 time.Time
}

// cloudPhase maps a Vercel or Render state to started, ok or failed ("" = ignore).
func cloudPhase(state string) string {
	switch state {
	case "QUEUED", "INITIALIZING", "BUILDING", "created", "build_in_progress", "update_in_progress", "pre_deploy_in_progress":
		return "started"
	case "READY", "live":
		return "ok"
	case "ERROR", "build_failed", "update_failed", "pre_deploy_failed":
		return "failed"
	}
	return ""
}

var cloudTitles = map[string]string{"started": "🔨 Build started: ", "ok": "✅ Deployed: ", "failed": "❌ Build failed: "}

func (s *Server) watchCloud() {
	seen := map[string]string{} // build id -> last phase
	for {
		time.Sleep(2 * time.Minute)
		saved := s.store.Settings().Notify
		if !notify.Enabled(saved, "cloud_started") && !notify.Enabled(saved, "cloud_ok") && !notify.Enabled(saved, "cloud_failed") {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		for _, b := range s.cloudBuilds(ctx) {
			ph := cloudPhase(b.state)
			last, known := seen[b.id]
			if ph == "" || ph == last {
				continue
			}
			seen[b.id] = ph
			if known || time.Since(b.created) < 5*time.Minute {
				s.notify(notify.Event{Kind: "cloud_" + ph, Name: b.name, Detail: b.detail, Title: cloudTitles[ph] + b.name, Body: b.detail})
			}
		}
		cancel()
	}
}

// cloudBuilds lists recent builds of every Vercel and Render account; an account that
// errors is skipped this round.
func (s *Server) cloudBuilds(ctx context.Context) []cloudBuild {
	var out []cloudBuild
	for _, a := range s.store.Accounts("vercel") {
		ds, err := (&vercel.Client{Token: a.Secret, TeamID: a.TeamID}).Deployments(ctx, "", 20)
		if err != nil {
			continue
		}
		for _, d := range ds {
			out = append(out, cloudBuild{id: "vercel:" + d.ID, name: "Vercel · " + d.Name, state: d.State,
				detail: d.Target + " · " + d.Branch + " · " + d.Message, created: time.UnixMilli(d.Created)})
		}
	}
	for _, a := range s.store.Accounts("render") {
		c := &render.Client{Token: a.Secret}
		svcs, err := c.Services(ctx)
		if err != nil {
			continue
		}
		for _, sv := range svcs {
			if sv.Suspended {
				continue
			}
			ds, err := c.Deploys(ctx, sv.ID, 1)
			if err != nil {
				continue
			}
			for _, d := range ds {
				created, _ := time.Parse(time.RFC3339, d.CreatedAt)
				out = append(out, cloudBuild{id: "render:" + d.ID, name: "Render · " + sv.Name, state: d.Status,
					detail: d.Trigger + " · " + d.Message, created: created})
			}
		}
	}
	return out
}
