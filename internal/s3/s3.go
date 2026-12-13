// Package s3 is a minimal S3 client (PUT, LIST, DELETE) using AWS Signature
// V4 and only the standard library. Works with AWS S3, Cloudflare R2, MinIO
// and other S3-compatible stores.
package s3

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strings"
	"time"
)

type Client struct {
	Endpoint  string // "" = AWS (virtual-hosted style); otherwise path-style, e.g. https://<acct>.r2.cloudflarestorage.com
	Region    string
	Bucket    string
	AccessKey string
	SecretKey string
	HTTP      *http.Client
}

func (c *Client) Configured() bool {
	return c.Bucket != "" && c.AccessKey != "" && c.SecretKey != ""
}

func (c *Client) region() string {
	if c.Region == "" {
		return "us-east-1"
	}
	return c.Region
}

func (c *Client) httpClient() *http.Client {
	if c.HTTP != nil {
		return c.HTTP
	}
	return &http.Client{Timeout: 30 * time.Minute}
}

// objectURL builds the URL for key ("" = bucket root).
func (c *Client) objectURL(key string) (*url.URL, error) {
	var base string
	if c.Endpoint == "" && !strings.Contains(c.Bucket, ".") { // dotted bucket names break the wildcard TLS cert
		base = fmt.Sprintf("https://%s.s3.%s.amazonaws.com/", c.Bucket, c.region())
	} else if c.Endpoint == "" {
		base = fmt.Sprintf("https://s3.%s.amazonaws.com/%s/", c.region(), c.Bucket)
	} else {
		base = strings.TrimRight(c.Endpoint, "/") + "/" + c.Bucket + "/"
	}
	u, err := url.Parse(base)
	if err != nil {
		return nil, err
	}
	u.Path += key
	u.RawPath = u.Path[:len(u.Path)-len(key)] + encodePath(key)
	return u, nil
}

// PutFile uploads a local file.
func (c *Client) PutFile(ctx context.Context, key, path, contentType string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	h := sha256.New()
	size, err := io.Copy(h, f)
	if err != nil {
		return err
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return err
	}
	u, err := c.objectURL(key)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, u.String(), f)
	if err != nil {
		return err
	}
	req.ContentLength = size
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	c.sign(req, hex.EncodeToString(h.Sum(nil)), time.Now().UTC())
	return c.do(req, nil)
}

// PutBytes uploads a small payload (used for connection tests).
func (c *Client) PutBytes(ctx context.Context, key string, data []byte, contentType ...string) error {
	u, err := c.objectURL(key)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, u.String(), strings.NewReader(string(data)))
	if err != nil {
		return err
	}
	req.ContentLength = int64(len(data))
	if len(contentType) > 0 && contentType[0] != "" {
		req.Header.Set("Content-Type", contentType[0])
	}
	sum := sha256.Sum256(data)
	c.sign(req, hex.EncodeToString(sum[:]), time.Now().UTC())
	return c.do(req, nil)
}

func (c *Client) Delete(ctx context.Context, key string) error {
	u, err := c.objectURL(key)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, u.String(), nil)
	if err != nil {
		return err
	}
	c.sign(req, emptySHA, time.Now().UTC())
	return c.do(req, nil)
}

type Object struct {
	Key          string    `xml:"Key"`
	Size         int64     `xml:"Size"`
	LastModified time.Time `xml:"LastModified"`
}

// List returns all objects under prefix, sorted by key.
func (c *Client) List(ctx context.Context, prefix string) ([]Object, error) {
	var out []Object
	token := ""
	for {
		u, err := c.objectURL("")
		if err != nil {
			return nil, err
		}
		q := url.Values{"list-type": {"2"}, "prefix": {prefix}}
		if token != "" {
			q.Set("continuation-token", token)
		}
		u.RawQuery = canonicalQuery(q)
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
		if err != nil {
			return nil, err
		}
		c.sign(req, emptySHA, time.Now().UTC())
		var res struct {
			Contents              []Object `xml:"Contents"`
			IsTruncated           bool     `xml:"IsTruncated"`
			NextContinuationToken string   `xml:"NextContinuationToken"`
		}
		if err := c.do(req, &res); err != nil {
			return nil, err
		}
		out = append(out, res.Contents...)
		if !res.IsTruncated || res.NextContinuationToken == "" {
			break
		}
		token = res.NextContinuationToken
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Key < out[j].Key })
	return out, nil
}

// ListPage returns one page (up to 1000 entries) of the folder at prefix:
// objects directly in it and its sub-folder prefixes. next is "" on the last page.
func (c *Client) ListPage(ctx context.Context, prefix, token string) (objs []Object, dirs []string, next string, err error) {
	u, err := c.objectURL("")
	if err != nil {
		return nil, nil, "", err
	}
	q := url.Values{"list-type": {"2"}, "prefix": {prefix}, "delimiter": {"/"}}
	if token != "" {
		q.Set("continuation-token", token)
	}
	u.RawQuery = canonicalQuery(q)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, nil, "", err
	}
	c.sign(req, emptySHA, time.Now().UTC())
	var res struct {
		Contents       []Object `xml:"Contents"`
		CommonPrefixes []struct {
			Prefix string `xml:"Prefix"`
		} `xml:"CommonPrefixes"`
		IsTruncated           bool   `xml:"IsTruncated"`
		NextContinuationToken string `xml:"NextContinuationToken"`
	}
	if err := c.do(req, &res); err != nil {
		return nil, nil, "", err
	}
	for _, o := range res.Contents {
		if o.Key != prefix { // skip the folder's own placeholder object
			objs = append(objs, o)
		}
	}
	for _, d := range res.CommonPrefixes {
		dirs = append(dirs, d.Prefix)
	}
	if res.IsTruncated {
		next = res.NextContinuationToken
	}
	return objs, dirs, next, nil
}

// Get opens an object. The caller closes Body.
func (c *Client) Get(ctx context.Context, key string) (*http.Response, error) {
	u, err := c.objectURL(key)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	c.sign(req, emptySHA, time.Now().UTC())
	resp, err := c.httpClient().Do(req)
	if err != nil {
		return nil, fmt.Errorf("s3: %w", err)
	}
	if resp.StatusCode >= 300 {
		resp.Body.Close()
		if resp.StatusCode == http.StatusNotFound {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("s3: HTTP %d", resp.StatusCode)
	}
	return resp, nil
}

// Copy duplicates src to dst inside the bucket (metadata is kept).
func (c *Client) Copy(ctx context.Context, src, dst string) error {
	u, err := c.objectURL(dst)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, u.String(), nil)
	if err != nil {
		return err
	}
	req.Header.Set("X-Amz-Copy-Source", "/"+c.Bucket+"/"+encodePath(src))
	c.sign(req, emptySHA, time.Now().UTC())
	// S3 can answer 200 with an <Error> body, so parse it.
	var res struct {
		Code    string `xml:"Code"`
		Message string `xml:"Message"`
	}
	if err := c.do(req, &res); err != nil {
		return err
	}
	if res.Code != "" {
		return fmt.Errorf("s3 %s: %s", res.Code, res.Message)
	}
	return nil
}

func (c *Client) do(req *http.Request, into any) error {
	resp, err := c.httpClient().Do(req)
	if err != nil {
		return fmt.Errorf("s3: %w", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if resp.StatusCode >= 300 {
		var e struct {
			Code    string `xml:"Code"`
			Message string `xml:"Message"`
		}
		if xml.Unmarshal(body, &e) == nil && e.Code != "" {
			return fmt.Errorf("s3 %s: %s", e.Code, e.Message)
		}
		return fmt.Errorf("s3: HTTP %d", resp.StatusCode)
	}
	if into != nil {
		return xml.Unmarshal(body, into)
	}
	return nil
}

// ---- Signature V4 ----

const emptySHA = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

func (c *Client) sign(req *http.Request, payloadHash string, now time.Time) {
	amzDate := now.Format("20060102T150405Z")
	date := now.Format("20060102")
	req.Header.Set("X-Amz-Date", amzDate)
	req.Header.Set("X-Amz-Content-Sha256", payloadHash)
	host := req.URL.Host

	headers := map[string]string{
		"host":                 host,
		"x-amz-content-sha256": payloadHash,
		"x-amz-date":           amzDate,
	}
	if ct := req.Header.Get("Content-Type"); ct != "" {
		headers["content-type"] = ct
	}
	for k := range req.Header {
		if lk := strings.ToLower(k); strings.HasPrefix(lk, "x-amz-") && headers[lk] == "" {
			headers[lk] = req.Header.Get(k)
		}
	}
	names := make([]string, 0, len(headers))
	for k := range headers {
		names = append(names, k)
	}
	sort.Strings(names)
	var canonHeaders strings.Builder
	for _, k := range names {
		canonHeaders.WriteString(k + ":" + strings.TrimSpace(headers[k]) + "\n")
	}
	signedHeaders := strings.Join(names, ";")

	path := req.URL.EscapedPath()
	if path == "" {
		path = "/"
	}
	canonReq := strings.Join([]string{
		req.Method, path, req.URL.RawQuery, canonHeaders.String(), signedHeaders, payloadHash,
	}, "\n")

	scope := date + "/" + c.region() + "/s3/aws4_request"
	sum := sha256.Sum256([]byte(canonReq))
	toSign := "AWS4-HMAC-SHA256\n" + amzDate + "\n" + scope + "\n" + hex.EncodeToString(sum[:])

	sig := c.signature(date, toSign)

	req.Header.Set("Authorization", fmt.Sprintf("AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		c.AccessKey, scope, signedHeaders, sig))
}

func (c *Client) signature(date, toSign string) string {
	k := hmacSHA([]byte("AWS4"+c.SecretKey), date)
	k = hmacSHA(k, c.region())
	k = hmacSHA(k, "s3")
	k = hmacSHA(k, "aws4_request")
	return hex.EncodeToString(hmacSHA(k, toSign))
}

// Presign returns a GET URL for key that works without credentials until ttl
// runs out. S3 caps ttl at 7 days.
func (c *Client) Presign(key string, ttl time.Duration) (string, error) {
	u, err := c.objectURL(key)
	if err != nil {
		return "", err
	}
	return c.presignURL(u, ttl, time.Now().UTC()), nil
}

func (c *Client) presignURL(u *url.URL, ttl time.Duration, now time.Time) string {
	amzDate, date := now.Format("20060102T150405Z"), now.Format("20060102")
	scope := date + "/" + c.region() + "/s3/aws4_request"
	q := canonicalQuery(url.Values{
		"X-Amz-Algorithm":     {"AWS4-HMAC-SHA256"},
		"X-Amz-Credential":    {c.AccessKey + "/" + scope},
		"X-Amz-Date":          {amzDate},
		"X-Amz-Expires":       {fmt.Sprint(int(ttl.Seconds()))},
		"X-Amz-SignedHeaders": {"host"},
	})
	canon := strings.Join([]string{"GET", u.EscapedPath(), q, "host:" + u.Host + "\n", "host", "UNSIGNED-PAYLOAD"}, "\n")
	sum := sha256.Sum256([]byte(canon))
	sig := c.signature(date, "AWS4-HMAC-SHA256\n"+amzDate+"\n"+scope+"\n"+hex.EncodeToString(sum[:]))
	out := *u
	out.RawQuery = q + "&X-Amz-Signature=" + sig
	return out.String()
}

func hmacSHA(key []byte, data string) []byte {
	m := hmac.New(sha256.New, key)
	m.Write([]byte(data))
	return m.Sum(nil)
}

// encodePath URI-encodes each segment of an object key (RFC 3986), keeping '/'.
func encodePath(key string) string {
	parts := strings.Split(key, "/")
	for i, p := range parts {
		parts[i] = uriEncode(p)
	}
	return strings.Join(parts, "/")
}

func uriEncode(s string) string {
	var b strings.Builder
	for _, c := range []byte(s) {
		if (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '~' {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func canonicalQuery(q url.Values) string {
	keys := make([]string, 0, len(q))
	for k := range q {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var parts []string
	for _, k := range keys {
		for _, v := range q[k] {
			parts = append(parts, uriEncode(k)+"="+uriEncode(v))
		}
	}
	return strings.Join(parts, "&")
}

var ErrNotFound = errors.New("not found")
var ErrNotConfigured = errors.New("S3 is not configured (Settings → Backups)")
