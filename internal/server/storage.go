package server

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/OmkarLande/veronica/internal/s3"
	"github.com/OmkarLande/veronica/internal/team"
)

// Storage browser: view, edit, upload, rename/move and delete objects in one
// S3-compatible bucket (Settings → Storage), separate from the backup bucket.

const (
	storageMaxUpload   = 64 << 20 // buffered in memory to hash it for SigV4
	storageMaxTextRead = 1 << 20
	storageMaxBulk     = 5000 // shortcut: folder move/delete stops here, raise or page it when a folder outgrows it
)

func (s *Server) registerStorage(api *apiMux) {
	api.route("GET /api/storage", need(team.InfraManage, global), s.storageList)
	api.route("GET /api/storage/text", need(team.InfraManage, global), s.storageText)
	api.route("PUT /api/storage/text", need(team.InfraManage, global), s.storagePutText)
	api.route("GET /api/storage/object", need(team.InfraManage, global), s.storageGet)
	api.route("PUT /api/storage/object", need(team.InfraManage, global), s.storagePutRaw)
	api.route("DELETE /api/storage/object", need(team.InfraManage, global), s.storageDelete)
	api.route("POST /api/storage/move", need(team.InfraManage, global), s.storageMove)
	s.registerStorageShare(api)
}

// storageReady returns the client, or writes a 400 pointing at Settings.
func (s *Server) storageReady(w http.ResponseWriter, r *http.Request) *s3.Client {
	cl := s3Client(s.account(r, "storage"))
	if !cl.Configured() {
		writeErr(w, http.StatusBadRequest, "No storage bucket connected (Settings → Storage buckets)")
		return nil
	}
	return cl
}

// storageKey validates an object key or folder prefix (trailing "/").
func storageKey(k string) error {
	switch {
	case k == "" || len(k) > 1024:
		return errors.New("key is required (max 1024 bytes)")
	case strings.HasPrefix(k, "/"):
		return errors.New("key must not start with /")
	case !utf8.ValidString(k) || strings.ContainsAny(k, "\x00\r\n"):
		return errors.New("key has invalid characters")
	}
	return nil
}

func storageErr(w http.ResponseWriter, err error) {
	if errors.Is(err, s3.ErrNotFound) {
		writeErr(w, http.StatusNotFound, "no such object")
		return
	}
	writeErr(w, http.StatusBadGateway, err.Error())
}

type storageFile struct {
	Key      string    `json:"key"`
	Size     int64     `json:"size"`
	Modified time.Time `json:"modified"`
}

func (s *Server) storageList(w http.ResponseWriter, r *http.Request) {
	cl := s.storageReady(w, r)
	if cl == nil {
		return
	}
	prefix := r.URL.Query().Get("prefix")
	if prefix != "" {
		if err := storageKey(prefix); err != nil || !strings.HasSuffix(prefix, "/") {
			writeErr(w, http.StatusBadRequest, "prefix must be a folder ending in /")
			return
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	objs, dirs, next, err := cl.ListPage(ctx, prefix, r.URL.Query().Get("after"))
	if err != nil {
		storageErr(w, err)
		return
	}
	files := make([]storageFile, 0, len(objs))
	for _, o := range objs {
		files = append(files, storageFile{o.Key, o.Size, o.LastModified})
	}
	if dirs == nil {
		dirs = []string{}
	}
	writeJSON(w, map[string]any{"bucket": cl.Bucket, "prefix": prefix, "folders": dirs, "files": files, "next": next})
}

// fileKey answers 400 unless key names a file (not a folder).
func fileKey(w http.ResponseWriter, key string) bool {
	if storageKey(key) != nil || strings.HasSuffix(key, "/") {
		writeErr(w, http.StatusBadRequest, "key must be a file")
		return false
	}
	return true
}

// storageText returns an object as UTF-8 text (for MCP; the dashboard reads the object itself, at any size).
func (s *Server) storageText(w http.ResponseWriter, r *http.Request) {
	cl := s.storageReady(w, r)
	if cl == nil {
		return
	}
	key := r.URL.Query().Get("key")
	if !fileKey(w, key) {
		return
	}
	resp, err := cl.Get(r.Context(), key)
	if err != nil {
		storageErr(w, err)
		return
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, storageMaxTextRead+1))
	if err != nil {
		storageErr(w, err)
		return
	}
	if len(b) > storageMaxTextRead {
		writeErr(w, http.StatusRequestEntityTooLarge, "file is over 1 MB: download it instead")
		return
	}
	if !utf8.Valid(b) || bytes.IndexByte(b, 0) >= 0 {
		writeErr(w, http.StatusUnsupportedMediaType, "not a text file: download it instead")
		return
	}
	writeJSON(w, map[string]any{"key": key, "size": len(b), "contentType": resp.Header.Get("Content-Type"), "content": string(b)})
}

func (s *Server) put(w http.ResponseWriter, r *http.Request, cl *s3.Client, key, ctype string, body []byte) {
	ctype = cmp.Or(ctype, mime.TypeByExtension(path.Ext(key)), "application/octet-stream")
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Minute)
	defer cancel()
	if err := cl.PutBytes(ctx, key, body, ctype); err != nil {
		storageErr(w, err)
		return
	}
	s.record(r, "storage.put", key, fmt.Sprintf("%d bytes", len(body)))
	writeJSON(w, map[string]any{"key": key, "size": len(body)})
}

func (s *Server) storagePutText(w http.ResponseWriter, r *http.Request) {
	cl := s.storageReady(w, r)
	if cl == nil {
		return
	}
	key := r.URL.Query().Get("key")
	var in struct {
		Content     string `json:"content"`
		ContentType string `json:"contentType"`
	}
	if !fileKey(w, key) {
		return
	}
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	s.put(w, r, cl, key, in.ContentType, []byte(in.Content))
}

// storagePutRaw takes the request body as the object: uploads, and "new folder"
// (a key ending in "/" with an empty body).
func (s *Server) storagePutRaw(w http.ResponseWriter, r *http.Request) {
	cl := s.storageReady(w, r)
	if cl == nil {
		return
	}
	key := r.URL.Query().Get("key")
	if err := storageKey(key); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, storageMaxUpload))
	if err != nil {
		writeErr(w, http.StatusRequestEntityTooLarge, "upload is over 64 MB")
		return
	}
	if strings.HasSuffix(key, "/") && len(b) > 0 {
		writeErr(w, http.StatusBadRequest, "a folder key must have an empty body")
		return
	}
	s.put(w, r, cl, key, r.Header.Get("Content-Type"), b)
}

func (s *Server) storageGet(w http.ResponseWriter, r *http.Request) {
	cl := s.storageReady(w, r)
	if cl == nil {
		return
	}
	key := r.URL.Query().Get("key")
	if !fileKey(w, key) {
		return
	}
	s.streamObject(w, r, cl, key, r.URL.Query().Get("download") == "1")
}

func (s *Server) streamObject(w http.ResponseWriter, r *http.Request, cl *s3.Client, key string, download bool) {
	resp, err := cl.GetRange(r.Context(), key, r.Header.Get("Range")) // video and audio seek with ranges
	if err != nil {
		storageErr(w, err)
		return
	}
	defer resp.Body.Close()
	h := w.Header()
	ct := cmp.Or(resp.Header.Get("Content-Type"), "application/octet-stream")
	if strings.HasSuffix(ct, "/octet-stream") { // what an upload without a type gets (binary/ on AWS); browsers need the real one to show it
		ct = cmp.Or(mime.TypeByExtension(path.Ext(key)), ct)
	}
	if !download && strings.EqualFold(path.Ext(key), ".pdf") {
		// The dashboard shows PDFs in a frame. Forcing the type keeps HTML named .pdf from running there.
		ct = "application/pdf"
		h.Set("X-Frame-Options", "SAMEORIGIN")
		h.Set("Content-Security-Policy", "frame-ancestors 'self'")
	}
	h.Set("Content-Type", ct)
	for _, k := range []string{"Content-Length", "Content-Range", "Accept-Ranges"} {
		if v := resp.Header.Get(k); v != "" {
			h.Set(k, v)
		}
	}
	h.Set("Cache-Control", "no-store")
	// Bucket content is untrusted: stop HTML/SVG/XML from running scripts on the dashboard origin.
	if l := strings.ToLower(ct); strings.Contains(l, "html") || strings.Contains(l, "xml") || strings.Contains(l, "javascript") {
		h.Set("Content-Security-Policy", "sandbox")
	}
	if download {
		h.Set("Content-Disposition", "attachment; filename*=UTF-8''"+url.PathEscape(path.Base(key)))
	}
	w.WriteHeader(resp.StatusCode) // 200, or 206 for a range
	_, _ = io.Copy(w, resp.Body)
}

// keysUnder lists every object key under a folder prefix, capped at storageMaxBulk.
func keysUnder(ctx context.Context, cl *s3.Client, prefix string) ([]string, error) {
	objs, err := cl.List(ctx, prefix)
	if err != nil {
		return nil, err
	}
	if len(objs) > storageMaxBulk {
		return nil, fmt.Errorf("folder has more than %d objects: handle it in smaller parts", storageMaxBulk)
	}
	keys := make([]string, len(objs))
	for i, o := range objs {
		keys[i] = o.Key
	}
	return keys, nil
}

func (s *Server) storageDelete(w http.ResponseWriter, r *http.Request) {
	cl := s.storageReady(w, r)
	if cl == nil {
		return
	}
	key := r.URL.Query().Get("key")
	if err := storageKey(key); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Minute)
	defer cancel()
	keys := []string{key}
	if strings.HasSuffix(key, "/") { // folder: delete everything under it
		var err error
		if keys, err = keysUnder(ctx, cl, key); err != nil {
			storageErr(w, err)
			return
		}
	}
	for _, k := range keys {
		if err := cl.Delete(ctx, k); err != nil {
			storageErr(w, err)
			return
		}
	}
	s.record(r, "storage.delete", key, fmt.Sprintf("%d object(s)", len(keys)))
	writeJSON(w, map[string]any{"deleted": len(keys)})
}

// storageMove renames a file, or a folder (both keys end in "/"). It copies
// first and deletes the originals only once every copy worked.
func (s *Server) storageMove(w http.ResponseWriter, r *http.Request) {
	cl := s.storageReady(w, r)
	if cl == nil {
		return
	}
	var in struct{ From, To string }
	if err := decode(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := storageKey(in.From); err != nil {
		writeErr(w, http.StatusBadRequest, "from: "+err.Error())
		return
	}
	if err := storageKey(in.To); err != nil {
		writeErr(w, http.StatusBadRequest, "to: "+err.Error())
		return
	}
	dir := strings.HasSuffix(in.From, "/")
	if dir != strings.HasSuffix(in.To, "/") {
		writeErr(w, http.StatusBadRequest, "move a folder to a folder name (ending /) and a file to a file name")
		return
	}
	if in.From == in.To || (dir && strings.HasPrefix(in.To, in.From)) {
		writeErr(w, http.StatusBadRequest, "can't move onto itself or into itself")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Minute)
	defer cancel()

	srcs := []string{in.From}
	if dir {
		var err error
		if srcs, err = keysUnder(ctx, cl, in.From); err != nil {
			storageErr(w, err)
			return
		}
	}
	clash, err := cl.List(ctx, in.To) // refuse to overwrite anything
	if err != nil {
		storageErr(w, err)
		return
	}
	for _, o := range clash {
		if dir || o.Key == in.To {
			writeErr(w, http.StatusConflict, "destination already exists: "+o.Key)
			return
		}
	}
	for _, k := range srcs {
		if err := cl.Copy(ctx, k, in.To+k[len(in.From):]); err != nil {
			storageErr(w, fmt.Errorf("copy %s: %w (originals untouched)", k, err))
			return
		}
	}
	for _, k := range srcs {
		if err := cl.Delete(ctx, k); err != nil {
			storageErr(w, fmt.Errorf("copied, but deleting %s failed: %w", k, err))
			return
		}
	}
	s.record(r, "storage.move", in.From, "→ "+in.To)
	writeJSON(w, map[string]any{"moved": len(srcs)})
}
