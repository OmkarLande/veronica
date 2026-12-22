package server

import (
	"archive/zip"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"sort"
	"strings"
	"time"

	"context"

	"github.com/OmkarLande/veronica/internal/store"
	"github.com/OmkarLande/veronica/internal/team"
)

// Folder sizes, multi-select zip download and share links for the storage browser.

func (s *Server) registerStorageShare(api *apiMux) {
	api.route("GET /api/storage/size", need(team.InfraManage, global), s.storageSize)
	api.route("GET /api/storage/zip", need(team.InfraManage, global), s.storageZip)
	api.route("GET /api/storage/shares", need(team.InfraManage, global), s.shareList)
	api.route("POST /api/storage/shares", need(team.InfraManage, global), s.shareCreate)
	api.route("DELETE /api/storage/shares/{token}", need(team.InfraManage, global), s.shareDelete)
}

// storageSize totals the objects under a folder (the UI asks per visible folder).
func (s *Server) storageSize(w http.ResponseWriter, r *http.Request) {
	cl := s.storageReady(w, r)
	if cl == nil {
		return
	}
	prefix := r.URL.Query().Get("prefix") // "" = the whole bucket
	if prefix != "" && (storageKey(prefix) != nil || !strings.HasSuffix(prefix, "/")) {
		writeErr(w, http.StatusBadRequest, "prefix must be a folder ending in /")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), time.Minute)
	defer cancel()
	objs, err := cl.List(ctx, prefix)
	if err != nil {
		storageErr(w, err)
		return
	}
	var bytes int64
	var latest time.Time
	files := 0
	for _, o := range objs {
		if !strings.HasSuffix(o.Key, "/") {
			bytes += o.Size
			files++
			if o.LastModified.After(latest) {
				latest = o.LastModified
			}
		}
	}
	writeJSON(w, map[string]any{"bytes": bytes, "files": files, "latest": latest})
}

// storageZip streams the chosen files and folders as one zip.
func (s *Server) storageZip(w http.ResponseWriter, r *http.Request) {
	cl := s.storageReady(w, r)
	if cl == nil {
		return
	}
	picked := r.URL.Query()["key"]
	if len(picked) == 0 {
		writeErr(w, http.StatusBadRequest, "pick at least one file or folder")
		return
	}
	type entry struct{ key, name string }
	var entries []entry
	for _, k := range picked {
		if err := storageKey(k); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		if !strings.HasSuffix(k, "/") {
			entries = append(entries, entry{k, path.Base(k)})
			continue
		}
		keys, err := keysUnder(r.Context(), cl, k)
		if err != nil {
			storageErr(w, err)
			return
		}
		for _, sub := range keys {
			if !strings.HasSuffix(sub, "/") {
				entries = append(entries, entry{sub, path.Base(k) + "/" + sub[len(k):]})
			}
		}
	}
	if len(entries) > storageMaxBulk {
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("more than %d files: download in smaller parts", storageMaxBulk))
		return
	}
	name := "storage-download"
	if len(picked) == 1 && strings.HasSuffix(picked[0], "/") {
		name = path.Base(picked[0])
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+url.PathEscape(name+".zip"))
	zw := zip.NewWriter(w)
	for _, e := range entries {
		resp, err := cl.Get(r.Context(), e.key)
		if err != nil {
			return // headers are sent: a broken zip beats a silently partial one
		}
		fw, err := zw.CreateHeader(&zip.FileHeader{Name: e.name, Method: zip.Deflate})
		if err == nil {
			_, err = io.Copy(fw, resp.Body)
		}
		resp.Body.Close()
		if err != nil {
			return
		}
	}
	zw.Close()
}

// ---------- share links ----------

const s3MaxPresign = 7 * 24 * time.Hour // S3's own limit for presigned URLs

type shareView struct {
	Token     string    `json:"token"`
	Key       string    `json:"key"`
	URL       string    `json:"url"`
	ExpiresAt time.Time `json:"expiresAt"` // zero = never
	CreatedAt time.Time `json:"createdAt"`
	CreatedBy string    `json:"createdBy"`
}

func (s *Server) shareView(r *http.Request, sh store.Share) shareView {
	return shareView{sh.Token, sh.Key, s.apiBase(r) + "/s/" + sh.Token, sh.ExpiresAt, sh.CreatedAt, sh.CreatedBy}
}

func (s *Server) shareList(w http.ResponseWriter, r *http.Request) {
	out := []shareView{}
	for _, sh := range s.store.Shares() {
		out = append(out, s.shareView(r, sh))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	writeJSON(w, out)
}

// shareCreate makes a link to one file. kind "s3" is a presigned URL straight
// from the bucket (max 7 days, cannot be revoked); "veronica" is served by
// Veronica, can last forever (seconds 0) and can be revoked.
func (s *Server) shareCreate(w http.ResponseWriter, r *http.Request) {
	cl := s.storageReady(w, r)
	if cl == nil {
		return
	}
	var in struct {
		Key     string `json:"key"`
		Seconds int64  `json:"seconds"`
		Kind    string `json:"kind"`
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := storageKey(in.Key); err != nil || strings.HasSuffix(in.Key, "/") {
		writeErr(w, http.StatusBadRequest, "key must be a file")
		return
	}
	if in.Seconds < 0 {
		writeErr(w, http.StatusBadRequest, "seconds must be 0 (never) or more")
		return
	}
	switch in.Kind {
	case "s3":
		ttl := time.Duration(in.Seconds) * time.Second
		if ttl <= 0 || ttl > s3MaxPresign {
			writeErr(w, http.StatusBadRequest, "S3 links last 1 second to 7 days: use a Veronica link for longer or no expiry")
			return
		}
		u, err := cl.Presign(in.Key, ttl)
		if err != nil {
			storageErr(w, err)
			return
		}
		s.record(r, "storage.share", in.Key, "s3 link, "+ttl.String())
		writeJSON(w, map[string]any{"url": u, "expiresAt": time.Now().Add(ttl)})
	case "veronica":
		b := make([]byte, 24)
		if _, err := rand.Read(b); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		sh := store.Share{Token: base64.RawURLEncoding.EncodeToString(b), Key: in.Key, Account: s.account(r, "storage").ID, CreatedAt: time.Now(), CreatedBy: actorOf(r).Label()}
		detail := "never expires"
		if in.Seconds > 0 {
			sh.ExpiresAt = sh.CreatedAt.Add(time.Duration(in.Seconds) * time.Second)
			detail = "expires " + sh.ExpiresAt.Format(time.RFC3339)
		}
		if err := s.store.AddShare(sh); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		s.record(r, "storage.share", in.Key, "veronica link, "+detail)
		writeJSON(w, s.shareView(r, sh))
	default:
		writeErr(w, http.StatusBadRequest, `kind must be "veronica" or "s3"`)
	}
}

func (s *Server) shareDelete(w http.ResponseWriter, r *http.Request) {
	tok := r.PathValue("token")
	sh, ok := s.store.Share(tok)
	if !ok {
		writeErr(w, http.StatusNotFound, "no such link")
		return
	}
	if err := s.store.DeleteShare(tok); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.record(r, "storage.unshare", sh.Key, "")
	writeJSON(w, map[string]bool{"ok": true})
}

// shareDownload is the public side of a Veronica link (no login).
func (s *Server) shareDownload(w http.ResponseWriter, r *http.Request) {
	sh, ok := s.store.Share(r.PathValue("token"))
	acct, _ := s.store.ResolveAccount("storage", sh.Account) // links made before accounts existed have none
	cl := s3Client(acct)
	if !ok || !cl.Configured() || (!sh.ExpiresAt.IsZero() && time.Now().After(sh.ExpiresAt)) {
		http.NotFound(w, r) // same answer for unknown, expired and unconfigured
		return
	}
	s.streamObject(w, r, cl, sh.Key, true)
}
