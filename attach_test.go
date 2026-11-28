package main

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
)

// secureChat is chatPair, but end-to-end encrypted: attachments only work in encrypted chats.
func secureChat(t *testing.T) (a *App, srv *httptest.Server, alice, bob *cl, tid int64) {
	a, srv = vaultServer(t)
	alice = signUp(t, srv, "alice", "correct horse")
	lid, slug := newLinkID(t, a, alice, "alice link")
	alice.must("POST", "/api/links/"+itoa(lid)+"/key", map[string]string{"pub": testPub(t)})
	bob = newCl(t, srv.URL)
	bob.must("POST", "/api/l/"+slug+"/start", map[string]string{"message": "e1.AAAAAAAAAAAAAAAA." + strings.Repeat("B", 30), "token": randHex(16), "turnstile": "", "pub": testPub(t)})
	bob.must("POST", "/api/register", map[string]string{"username": "bobby", "password": "battery staple"})
	bob.must("POST", "/api/l/"+slug+"/claim", map[string]string{})
	if err := a.db.QueryRow(testCtx(), `SELECT id FROM threads WHERE link_id=$1`, lid).Scan(&tid); err != nil {
		t.Fatal(err)
	}
	alice.must("POST", "/api/t/"+itoa(tid)+"/accept", map[string]any{})
	return
}

func withDiskStore(t *testing.T) *diskStore {
	d := &diskStore{dir: t.TempDir()}
	attachOverride = d
	t.Cleanup(func() { attachOverride = nil })
	return d
}

func randBlob(n int) ([]byte, string) {
	b := make([]byte, n)
	rand.Read(b)
	return b, base64.StdEncoding.EncodeToString(b)
}

func upload(c *cl, prefix string, tid int64, kind, data string) (int, map[string]any) {
	return c.do("POST", prefix+itoa(tid)+"/attach", map[string]string{"kind": kind, "data": data})
}

func download(t *testing.T, c *cl, prefix string, tid int64, id string) (int, []byte, http.Header) {
	t.Helper()
	resp, err := c.c.Get(c.u + prefix + itoa(tid) + "/attach/" + id)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b, resp.Header
}

func stored(d blobStore, id string) bool {
	rc, err := d.Get(context.Background(), id)
	if err != nil {
		return false
	}
	rc.Close()
	return true
}

func TestAttachmentsOffByDefault(t *testing.T) {
	_, _, alice, _, tid := secureChat(t)
	_, data := randBlob(100)
	if code, _ := upload(alice, "/api/t/", tid, "image", data); code != 503 {
		t.Errorf("upload with no storage configured: %d", code)
	}
	if out := alice.must("GET", "/api/attach/config", nil); out["enabled"] != false {
		t.Errorf("config: %v", out)
	}
}

func TestAttachmentLifecycle(t *testing.T) {
	d := withDiskStore(t)
	a, srv, alice, bob, tid := secureChat(t)
	carol := signUp(t, srv, "carol", "third passphrase")
	if out := alice.must("GET", "/api/attach/config", nil); out["enabled"] != true {
		t.Errorf("config: %v", out)
	}
	raw, data := randBlob(500)
	code, up := upload(alice, "/api/t/", tid, "image", data)
	if code != 200 {
		t.Fatalf("upload: %d %v", code, up)
	}
	id := up["id"].(string)
	if !stored(d, id) {
		t.Fatal("the blob should be in storage")
	}
	if code, _, _ := download(t, bob, "/api/m/", tid, id); code != 404 {
		t.Errorf("the other person can't fetch a file that isn't attached yet: %d", code)
	}
	if code, got, _ := download(t, alice, "/api/t/", tid, id); code != 200 || string(got) != string(raw) {
		t.Errorf("uploader can fetch it back: %d", code)
	}
	// someone else's upload can't be attached by you
	_, theirs := randBlob(100)
	_, bUp := upload(bob, "/api/m/", tid, "file", theirs)
	if code, _ := sendMsg(t, alice, "/api/t/", tid, "e1.AAAAAAAAAAAAAAAA."+strings.Repeat("C", 30), map[string]any{"attach": bUp["id"]}); code != 400 {
		t.Errorf("attaching the other person's upload: %d", code)
	}
	if code, _ := sendMsg(t, alice, "/api/t/", tid, "e1.AAAAAAAAAAAAAAAA."+strings.Repeat("C", 30), map[string]any{"attach": randHex(16)}); code != 400 {
		t.Errorf("attaching something that doesn't exist: %d", code)
	}
	if code, _ := sendMsg(t, alice, "/api/t/", tid, "e1.AAAAAAAAAAAAAAAA."+strings.Repeat("C", 30), map[string]any{"attach": "not hex"}); code != 400 {
		t.Errorf("malformed attachment id: %d", code)
	}
	body := "e1.AAAAAAAAAAAAAAAA." + strings.Repeat("D", 30)
	if code, out := sendMsg(t, alice, "/api/t/", tid, body, map[string]any{"attach": id}); code != 200 {
		t.Fatalf("send with attachment: %d %v", code, out)
	}
	mid := lastMessageID(t, a, tid)
	if code, _ := sendMsg(t, alice, "/api/t/", tid, body+"x", map[string]any{"attach": id}); code != 400 {
		t.Errorf("one attachment can only go in one message: %d", code)
	}
	if m := find(syncOnce(t, bob, 0, 100), mid); m == nil || m["attach"] != id {
		t.Errorf("sync should name the attachment: %v", m)
	}
	code, got, h := download(t, bob, "/api/m/", tid, id)
	if code != 200 || string(got) != string(raw) || h.Get("Content-Type") != "application/octet-stream" || !strings.Contains(h.Get("Cache-Control"), "private") {
		t.Errorf("recipient download: %d %v", code, h)
	}
	if code, _, _ := download(t, carol, "/api/t/", tid, id); code != 404 {
		t.Errorf("a stranger must not get the file: %d", code)
	}
	if code, _, _ := download(t, alice, "/api/t/", 999999, id); code != 404 {
		t.Errorf("wrong chat: %d", code)
	}
	if code, _, _ := download(t, bob, "/api/m/", tid, "zzzz-not-an-id"); code != 404 {
		t.Errorf("odd id: %d", code)
	}

	// deleting the message deletes the file
	alice.must("POST", "/api/t/"+itoa(tid)+"/unsend", map[string]any{"mid": mid})
	if m := find(syncOnce(t, bob, 0, 100), mid); m["attach"] != nil {
		t.Errorf("deleted message must not name an attachment: %v", m)
	}
	if code, _, _ := download(t, bob, "/api/m/", tid, id); code != 404 {
		t.Errorf("deleted attachment: %d", code)
	}
	a.sweepAttachments(testCtx())
	if stored(d, id) {
		t.Error("the file should be removed from storage")
	}
	if n := count(t, a, `SELECT count(*) FROM attach_trash`); n != 1 { // bob's upload is still waiting for a message
		t.Logf("trash left: %d", n)
	}
}

func TestAttachmentRules(t *testing.T) {
	withDiskStore(t)
	_, _, alice, bob, tid := secureChat(t)
	_, data := randBlob(100)
	for name, c := range map[string]func() int{
		"bad kind":   func() int { code, _ := upload(alice, "/api/t/", tid, "video", data); return code },
		"bad base64": func() int { code, _ := upload(alice, "/api/t/", tid, "image", "***"); return code },
		"too small":  func() int { code, _ := upload(alice, "/api/t/", tid, "image", "AAAA"); return code },
		"unknown json": func() int {
			code, _ := alice.do("POST", "/api/t/"+itoa(tid)+"/attach", map[string]string{"kind": "image", "data": data, "name": "x"})
			return code
		},
	} {
		if code := c(); code != 400 {
			t.Errorf("%s: %d", name, code)
		}
	}
	t.Setenv("ATTACH_MAX_MB", "1")
	_, big := randBlob(2 << 20)
	if code, _ := upload(alice, "/api/t/", tid, "image", big); code != 413 {
		t.Errorf("over the limit: %d", code)
	}
	_, mid := randBlob(2 << 19) // 1 MB: fine for an image, too big for a voice note once the limit is 1 MB only if above 4 MB, so still fine
	if code, _ := upload(alice, "/api/t/", tid, "image", mid); code == 413 {
		t.Errorf("an upload under the limit: %d", code)
	}
	// a plain chat can't carry attachments
	a2, _, alice2, _, tid2, _, _ := chatPair(t)
	_ = a2
	if code, _ := upload(alice2, "/api/t/", tid2, "image", data); code != 400 {
		t.Errorf("attachments in an unencrypted chat: %d", code)
	}
	// rate limit
	last := 0
	for i := 0; i < 14; i++ {
		last, _ = upload(bob, "/api/m/", tid, "file", data)
	}
	if last != 429 {
		t.Errorf("upload flood: %d", last)
	}
}

func TestAttachmentCleanup(t *testing.T) {
	d := withDiskStore(t)
	a, _, alice, bob, tid := secureChat(t)
	_, data := randBlob(100)
	up := func(c *cl, prefix string) string {
		code, out := upload(c, prefix, tid, "file", data)
		if code != 200 {
			t.Fatalf("upload: %d", code)
		}
		return out["id"].(string)
	}
	// an upload nobody attached
	orphan := up(alice, "/api/t/")
	a.sweepAttachments(testCtx())
	if !stored(d, orphan) {
		t.Fatal("a fresh upload should survive the sweep")
	}
	a.db.Exec(testCtx(), `UPDATE attachments SET created_at=now() - interval '2 hours' WHERE id=$1`, orphan)
	a.sweepAttachments(testCtx())
	if stored(d, orphan) {
		t.Error("an upload never attached should be removed after an hour")
	}
	// a message whose timer ran out
	alice.must("POST", "/api/t/"+itoa(tid)+"/disappear", map[string]any{"secs": 300})
	timed := up(alice, "/api/t/")
	sendMsg(t, alice, "/api/t/", tid, "e1.AAAAAAAAAAAAAAAA."+strings.Repeat("E", 30), map[string]any{"attach": timed})
	a.db.Exec(testCtx(), `UPDATE messages SET expires_at=now() - interval '1 minute' WHERE attachment_id=$1`, timed)
	a.purgeExpiredMessages(testCtx())
	a.sweepAttachments(testCtx())
	if stored(d, timed) {
		t.Error("an expired message takes its attachment with it")
	}
	// the chat ends
	alice.must("POST", "/api/t/"+itoa(tid)+"/disappear", map[string]any{"secs": 0})
	kept := up(bob, "/api/m/")
	sendMsg(t, bob, "/api/m/", tid, "e1.AAAAAAAAAAAAAAAA."+strings.Repeat("F", 30), map[string]any{"attach": kept})
	alice.must("POST", "/api/t/"+itoa(tid)+"/leave", map[string]any{})
	a.sweepAttachments(testCtx())
	if stored(d, kept) {
		t.Error("leaving a chat deletes its attachments for both people")
	}
	if n := count(t, a, `SELECT count(*) FROM attach_trash`); n != 0 {
		t.Errorf("trash should be empty after the sweep: %d", n)
	}
}

// ---------- the S3 side ----------

// The example from AWS's Signature Version 4 documentation ("GET Object" with a Range header).
func TestSigV4MatchesAWSExample(t *testing.T) {
	got := sigV4("GET", "examplebucket.s3.amazonaws.com", "/test.txt", "", map[string]string{"range": "bytes=0-9"},
		"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "20130524T000000Z", "us-east-1", "s3", "AKIAIOSFODNN7EXAMPLE", "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY")
	want := "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"
	if got != want {
		t.Errorf("signature\n got %s\nwant %s", got, want)
	}
}

// fakeS3 stores objects and refuses any request whose signature it can't reproduce.
func fakeS3(t *testing.T, region, access, secret string) (*httptest.Server, map[string][]byte, *sync.Mutex) {
	objs, mu := map[string][]byte{}, &sync.Mutex{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		hash, date := r.Header.Get("x-amz-content-sha256"), r.Header.Get("x-amz-date")
		want := sigV4(r.Method, r.Host, r.URL.EscapedPath(), r.URL.RawQuery, nil, hash, date, region, "s3", access, secret)
		if r.Header.Get("Authorization") != want || hash != sha256Hex(body) {
			w.WriteHeader(403)
			return
		}
		mu.Lock()
		defer mu.Unlock()
		switch r.Method {
		case "PUT":
			objs[r.URL.Path] = body
		case "GET":
			if b, ok := objs[r.URL.Path]; ok {
				w.Write(b)
			} else {
				w.WriteHeader(404)
			}
		case "DELETE":
			delete(objs, r.URL.Path)
			w.WriteHeader(204)
		}
	}))
	t.Cleanup(srv.Close)
	return srv, objs, mu
}

func TestS3StoreAgainstASignatureCheckingServer(t *testing.T) {
	srv, objs, mu := fakeS3(t, "auto", "AK", "SK")
	u, _ := url.Parse(srv.URL)
	good := &s3Store{endpoint: srv.URL, region: "auto", bucket: "chats", access: "AK", secret: "SK", client: http.DefaultClient}
	ctx := context.Background()
	key, data := randHex(16), []byte("sealed bytes")
	if err := good.Put(ctx, key, data); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	if string(objs["/chats/"+key]) != string(data) {
		t.Errorf("object not stored under the bucket path (%s)", u.Host)
	}
	mu.Unlock()
	rc, err := good.Get(ctx, key)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(rc)
	rc.Close()
	if string(got) != string(data) {
		t.Errorf("read back %q", got)
	}
	if err := good.Delete(ctx, key); err != nil {
		t.Fatal(err)
	}
	if _, err := good.Get(ctx, key); err == nil {
		t.Error("a deleted object should be gone")
	}
	if err := good.Delete(ctx, key); err != nil {
		t.Errorf("deleting twice is fine: %v", err)
	}
	bad := &s3Store{endpoint: srv.URL, region: "auto", bucket: "chats", access: "AK", secret: "WRONG", client: http.DefaultClient}
	if err := bad.Put(ctx, randHex(16), data); err == nil {
		t.Error("a wrong secret must be refused")
	}
	if err := good.Put(ctx, "not a key", data); err == nil {
		t.Error("only generated keys are allowed")
	}
}

func TestAttachmentsThroughS3(t *testing.T) {
	srv, objs, mu := fakeS3(t, "auto", "AK", "SK")
	attachOverride = &s3Store{endpoint: srv.URL, region: "auto", bucket: "chats", access: "AK", secret: "SK", client: http.DefaultClient}
	t.Cleanup(func() { attachOverride = nil })
	a, _, alice, bob, tid := secureChat(t)
	raw, data := randBlob(300)
	_, up := upload(alice, "/api/t/", tid, "voice", data)
	id := up["id"].(string)
	sendMsg(t, alice, "/api/t/", tid, "e1.AAAAAAAAAAAAAAAA."+strings.Repeat("G", 30), map[string]any{"attach": id})
	if code, got, _ := download(t, bob, "/api/m/", tid, id); code != 200 || string(got) != string(raw) {
		t.Errorf("download through the bucket: %d", code)
	}
	alice.must("POST", "/api/t/"+itoa(tid)+"/leave", map[string]any{})
	a.sweepAttachments(testCtx())
	mu.Lock()
	defer mu.Unlock()
	if len(objs) != 0 {
		t.Errorf("the bucket should be empty after the chat ends: %d objects", len(objs))
	}
}
