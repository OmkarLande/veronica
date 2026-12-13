package s3

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

// AWS documentation example "GET Bucket (List Objects)" for SigV4.
func TestSignAWSVector(t *testing.T) {
	c := &Client{Region: "us-east-1", AccessKey: "AKIAIOSFODNN7EXAMPLE", SecretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"}
	req, _ := http.NewRequest("GET", "https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J", nil)
	now, _ := time.Parse("20060102T150405Z", "20130524T000000Z")
	c.sign(req, emptySHA, now)
	want := "Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7"
	if got := req.Header.Get("Authorization"); !strings.HasSuffix(got, want) {
		t.Fatalf("signature mismatch:\n got %s\nwant ...%s", got, want)
	}
}

func TestObjectURL(t *testing.T) {
	c := &Client{Endpoint: "https://acct.r2.cloudflarestorage.com", Bucket: "bk"}
	u, _ := c.objectURL("veronica/db 1/x+y.sql.gz")
	if u.String() != "https://acct.r2.cloudflarestorage.com/bk/veronica/db%201/x%2By.sql.gz" {
		t.Fatal(u.String())
	}
	a := &Client{Bucket: "bk", Region: "ap-south-1"}
	u, _ = a.objectURL("a/b.gz")
	if u.String() != "https://bk.s3.ap-south-1.amazonaws.com/a/b.gz" {
		t.Fatal(u.String())
	}
}

func TestDottedBucketUsesPathStyle(t *testing.T) {
	c := &Client{Bucket: "storage.chaicode.com", Region: "ap-south-1"}
	u, _ := c.objectURL("a b.png")
	if u.String() != "https://s3.ap-south-1.amazonaws.com/storage.chaicode.com/a%20b.png" {
		t.Fatal(u.String())
	}
}

func TestListPageAndCopy(t *testing.T) {
	var copySrc, signed string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "PUT" {
			copySrc = r.Header.Get("X-Amz-Copy-Source")
			signed = r.Header.Get("Authorization")
			w.Write([]byte(`<CopyObjectResult/>`))
			return
		}
		w.Write([]byte(`<ListBucketResult><IsTruncated>false</IsTruncated>
<Contents><Key>docs/</Key><Size>0</Size></Contents><Contents><Key>docs/a.txt</Key><Size>3</Size></Contents>
<CommonPrefixes><Prefix>docs/img/</Prefix></CommonPrefixes></ListBucketResult>`))
	}))
	defer srv.Close()
	c := &Client{Endpoint: srv.URL, Bucket: "bk", AccessKey: "k", SecretKey: "s"}

	objs, dirs, next, err := c.ListPage(context.Background(), "docs/", "")
	if err != nil || next != "" || len(objs) != 1 || objs[0].Key != "docs/a.txt" || len(dirs) != 1 || dirs[0] != "docs/img/" {
		t.Fatalf("got %v %v %q %v", objs, dirs, next, err)
	}
	if err := c.Copy(context.Background(), "docs/a b.txt", "docs/c.txt"); err != nil {
		t.Fatal(err)
	}
	if copySrc != "/bk/docs/a%20b.txt" || !strings.Contains(signed, "x-amz-copy-source") {
		t.Fatalf("copy header %q, auth %q", copySrc, signed)
	}
}

// AWS documentation example "Query string authentication" (presigned GET).
func TestPresignAWSVector(t *testing.T) {
	c := &Client{Region: "us-east-1", AccessKey: "AKIAIOSFODNN7EXAMPLE", SecretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"}
	u, _ := url.Parse("https://examplebucket.s3.amazonaws.com/test.txt")
	now, _ := time.Parse("20060102T150405Z", "20130524T000000Z")
	got := c.presignURL(u, 24*time.Hour, now)
	want := "X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"
	if !strings.HasSuffix(got, want) {
		t.Fatal(got)
	}
}
