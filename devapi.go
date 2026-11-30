package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
)

// Developer API: scoped API keys, a REST API under /api/v1, and signed webhooks.
//
// An API key belongs to one account and carries scopes. It is shown once and stored only as a SHA-256 hash.
// The API gives the same access the account owner has in the app, no more. It never sees message text: in an encrypted
// chat the bodies it returns and accepts are ciphertext. A bot that needs to read or write messages holds its own
// key pair, as the owner of its own link, and encrypts and decrypts itself (see docs/api.md and examples/bot.mjs).
//
// Webhooks carry metadata only (ids, status, sides). They are signed with HMAC-SHA256 over a timestamp and the body.

const devSchema = `
CREATE TABLE IF NOT EXISTS api_keys(id BIGSERIAL PRIMARY KEY, owner_id BIGINT NOT NULL REFERENCES owners(id) ON DELETE CASCADE, name TEXT NOT NULL, prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, scopes TEXT[] NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_used TIMESTAMPTZ, expires_at TIMESTAMPTZ, revoked_at TIMESTAMPTZ);
CREATE INDEX IF NOT EXISTS api_keys_owner ON api_keys(owner_id);
CREATE TABLE IF NOT EXISTS webhook_endpoints(id BIGSERIAL PRIMARY KEY, owner_id BIGINT NOT NULL REFERENCES owners(id) ON DELETE CASCADE, url TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', events TEXT[] NOT NULL, secret TEXT NOT NULL, active BOOLEAN NOT NULL DEFAULT true, fail_count INT NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS webhook_endpoints_owner ON webhook_endpoints(owner_id);
CREATE TABLE IF NOT EXISTS webhook_events(id BIGSERIAL PRIMARY KEY, owner_id BIGINT NOT NULL, type TEXT NOT NULL, data JSONB NOT NULL, fanned BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS webhook_events_new ON webhook_events(id) WHERE NOT fanned;
CREATE INDEX IF NOT EXISTS webhook_events_age ON webhook_events(created_at);
CREATE TABLE IF NOT EXISTS webhook_deliveries(id BIGSERIAL PRIMARY KEY, endpoint_id BIGINT NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE, event_id BIGINT NOT NULL REFERENCES webhook_events(id) ON DELETE CASCADE, status TEXT NOT NULL DEFAULT 'pending', attempts INT NOT NULL DEFAULT 0, next_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_code INT, last_error TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), delivered_at TIMESTAMPTZ);
CREATE INDEX IF NOT EXISTS webhook_deliveries_due ON webhook_deliveries(next_at) WHERE status='pending';
CREATE INDEX IF NOT EXISTS webhook_deliveries_endpoint ON webhook_deliveries(endpoint_id, id DESC);
CREATE OR REPLACE FUNCTION wh_has_endpoint(o BIGINT) RETURNS boolean AS $$ SELECT EXISTS(SELECT 1 FROM webhook_endpoints WHERE owner_id = o AND active) $$ LANGUAGE sql STABLE;
CREATE OR REPLACE FUNCTION wh_thread_created() RETURNS trigger AS $$ DECLARE o BIGINT; BEGIN
  SELECT owner_id INTO o FROM links WHERE id = NEW.link_id;
  IF o IS NOT NULL AND wh_has_endpoint(o) THEN INSERT INTO webhook_events(owner_id, type, data) VALUES (o, 'chat.created', json_build_object('chat_id', NEW.id, 'link_id', NEW.link_id, 'status', NEW.status, 'e2e', NEW.e2e)::jsonb); END IF;
  RETURN NULL; END $$ LANGUAGE plpgsql;
CREATE OR REPLACE FUNCTION wh_thread_status() RETURNS trigger AS $$ DECLARE o BIGINT; BEGIN
  SELECT owner_id INTO o FROM links WHERE id = NEW.link_id;
  IF o IS NOT NULL AND wh_has_endpoint(o) THEN INSERT INTO webhook_events(owner_id, type, data) VALUES (o, 'chat.updated', json_build_object('chat_id', NEW.id, 'link_id', NEW.link_id, 'status', NEW.status)::jsonb); END IF;
  RETURN NULL; END $$ LANGUAGE plpgsql;
CREATE OR REPLACE FUNCTION wh_thread_ended() RETURNS trigger AS $$ DECLARE o BIGINT; BEGIN
  SELECT owner_id INTO o FROM links WHERE id = OLD.link_id;
  IF o IS NOT NULL AND wh_has_endpoint(o) THEN INSERT INTO webhook_events(owner_id, type, data) VALUES (o, 'chat.ended', json_build_object('chat_id', OLD.id, 'link_id', OLD.link_id)::jsonb); END IF;
  RETURN OLD; END $$ LANGUAGE plpgsql;
CREATE OR REPLACE FUNCTION wh_message_created() RETURNS trigger AS $$ DECLARE o BIGINT; enc BOOLEAN; BEGIN
  SELECT l.owner_id, t.e2e INTO o, enc FROM threads t JOIN links l ON l.id = t.link_id WHERE t.id = NEW.thread_id;
  IF o IS NOT NULL AND wh_has_endpoint(o) THEN INSERT INTO webhook_events(owner_id, type, data) VALUES (o, 'message.created', json_build_object('chat_id', NEW.thread_id, 'message_id', NEW.id, 'side', NEW.side, 'has_attachment', NEW.attachment_id IS NOT NULL, 'e2e', enc)::jsonb); END IF;
  RETURN NULL; END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS wh_threads_created ON threads;
CREATE TRIGGER wh_threads_created AFTER INSERT ON threads FOR EACH ROW EXECUTE FUNCTION wh_thread_created();
DROP TRIGGER IF EXISTS wh_threads_status ON threads;
CREATE TRIGGER wh_threads_status AFTER UPDATE OF status ON threads FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION wh_thread_status();
DROP TRIGGER IF EXISTS wh_threads_ended ON threads;
CREATE TRIGGER wh_threads_ended BEFORE DELETE ON threads FOR EACH ROW EXECUTE FUNCTION wh_thread_ended();
DROP TRIGGER IF EXISTS wh_messages_created ON messages;
CREATE TRIGGER wh_messages_created AFTER INSERT ON messages FOR EACH ROW EXECUTE FUNCTION wh_message_created();
`

var keyScopes = map[string]string{
	"links:read":      "List and read links",
	"links:write":     "Create, pause and delete links",
	"chats:read":      "Read chat metadata (never message text)",
	"chats:write":     "Accept, block and end chats",
	"messages:read":   "Read messages (ciphertext in encrypted chats)",
	"messages:send":   "Send messages (ciphertext in encrypted chats)",
	"webhooks:manage": "Create and delete webhooks",
}

var webhookEvents = map[string]bool{"chat.created": true, "chat.updated": true, "chat.ended": true, "message.created": true, "ping": true}

const (
	maxKeysPerAccount     = 10
	maxWebhooksPerAccount = 5
	keyRatePerMinute      = 600
)

func (a *App) devRoutes(mux *http.ServeMux) {
	// managed by a signed-in person in the app
	mux.HandleFunc("GET /api/keys", a.session(a.keysList))
	mux.HandleFunc("POST /api/keys", a.session(a.keysCreate))
	mux.HandleFunc("POST /api/keys/{id}/revoke", a.session(a.keysRevoke))
	mux.HandleFunc("GET /api/webhooks", a.session(a.webhooksList))
	mux.HandleFunc("POST /api/webhooks", a.session(a.webhooksCreate))
	mux.HandleFunc("POST /api/webhooks/{id}/delete", a.session(a.webhooksDelete))
	mux.HandleFunc("POST /api/webhooks/{id}/test", a.session(a.webhooksTest))
	mux.HandleFunc("GET /api/webhooks/{id}/deliveries", a.session(a.webhooksDeliveries))
	// the developer API, used with a key
	mux.HandleFunc("GET /api/v1/openapi.json", a.openAPI)
	mux.HandleFunc("GET /api/v1/account", a.v1("", a.v1Account))
	mux.HandleFunc("GET /api/v1/links", a.v1("links:read", a.v1Links))
	mux.HandleFunc("POST /api/v1/links", a.v1("links:write", a.v1LinkCreate))
	mux.HandleFunc("GET /api/v1/links/{id}", a.v1("links:read", a.v1Link))
	mux.HandleFunc("POST /api/v1/links/{id}/pause", a.v1("links:write", a.v1LinkPause))
	mux.HandleFunc("POST /api/v1/links/{id}/delete", a.v1("links:write", a.v1LinkDelete))
	mux.HandleFunc("GET /api/v1/chats", a.v1("chats:read", a.v1Chats))
	mux.HandleFunc("GET /api/v1/chats/{id}", a.v1("chats:read", a.v1Chat))
	mux.HandleFunc("POST /api/v1/chats/{id}/accept", a.v1("chats:write", a.v1ChatAct("open")))
	mux.HandleFunc("POST /api/v1/chats/{id}/block", a.v1("chats:write", a.v1ChatAct("blocked")))
	mux.HandleFunc("POST /api/v1/chats/{id}/end", a.v1("chats:write", a.v1ChatEnd))
	mux.HandleFunc("GET /api/v1/chats/{id}/messages", a.v1("messages:read", a.v1Messages))
	mux.HandleFunc("POST /api/v1/chats/{id}/messages", a.v1("messages:send", a.v1Send))
	mux.HandleFunc("POST /api/v1/chats/{id}/read", a.v1("messages:read", a.v1MarkRead))
	mux.HandleFunc("GET /api/v1/webhooks", a.v1("webhooks:manage", a.webhooksList))
	mux.HandleFunc("POST /api/v1/webhooks", a.v1("webhooks:manage", a.webhooksCreate))
	mux.HandleFunc("POST /api/v1/webhooks/{id}/delete", a.v1("webhooks:manage", a.webhooksDelete))
	mux.HandleFunc("POST /api/v1/webhooks/{id}/test", a.v1("webhooks:manage", a.webhooksTest))
	mux.HandleFunc("GET /api/v1/webhooks/{id}/deliveries", a.v1("webhooks:manage", a.webhooksDeliveries))
	if webhookWorkerOn {
		webhookOnce.Do(func() { go a.webhookWorker(context.Background()) })
	}
}

// session adapts a handler for a signed-in person.
func (a *App) session(f func(http.ResponseWriter, *http.Request, int64)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if oid, ok := a.owner(w, r); ok {
			f(w, r, oid)
		}
	}
}

// v1 adapts a handler for an API key that has the given scope ("" means any valid key).
func (a *App) v1(scope string, f func(http.ResponseWriter, *http.Request, int64)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if oid, ok := a.keyAuth(w, r, scope); ok {
			f(w, r, oid)
		}
	}
}

func hasScope(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// keyAuth checks the key, its scope and its rate limit. A wrong, revoked, expired or unknown key all get the same answer.
func (a *App) keyAuth(w http.ResponseWriter, r *http.Request, scope string) (int64, bool) {
	ip := clientIP(r)
	key := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	bad := func() (int64, bool) {
		w.Header().Set("WWW-Authenticate", `Bearer realm="allovchat"`)
		if !a.rl.allow("badkey:"+ip, 30, 10*time.Minute) {
			tooMany(w, time.Minute)
			return 0, false
		}
		fail(w, 401, "Invalid API key")
		return 0, false
	}
	if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer alv_") || len(key) != 52 {
		return bad()
	}
	var kid, oid int64
	var scopes []string
	var exp, rev *time.Time
	var dis bool
	err := a.db.QueryRow(r.Context(), `SELECT k.id, k.owner_id, k.scopes, k.expires_at, k.revoked_at, o.disabled FROM api_keys k JOIN owners o ON o.id=k.owner_id WHERE k.key_hash=$1`, sha256hex(key)).Scan(&kid, &oid, &scopes, &exp, &rev, &dis)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && (rev != nil || dis || (exp != nil && exp.Before(time.Now())))) {
		return bad()
	}
	if err != nil {
		a.fail500(w, "api key lookup", err)
		return 0, false
	}
	if scope != "" && !hasScope(scopes, scope) {
		fail(w, 403, "This API key doesn't have the scope "+scope)
		return 0, false
	}
	if !a.rl.allow("key:"+strconv.FormatInt(kid, 10), keyRatePerMinute, time.Minute) {
		tooMany(w, time.Minute)
		return 0, false
	}
	if v, ok := keyTouched.Load(kid); !ok || time.Since(v.(time.Time)) > 5*time.Minute {
		keyTouched.Store(kid, time.Now())
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			a.exec(ctx, "touch key", `UPDATE api_keys SET last_used=now() WHERE id=$1`, kid)
		}()
	}
	return oid, true
}

var keyTouched sync.Map

// ---------- managing keys (signed-in person) ----------

func (a *App) keysList(w http.ResponseWriter, r *http.Request, oid int64) {
	rows, err := a.rowsOut(r.Context(), `SELECT id, name, prefix, scopes, created_at, last_used, expires_at, revoked_at FROM api_keys WHERE owner_id=$1 ORDER BY id DESC LIMIT 50`, oid)
	if err != nil {
		a.fail500(w, "keys list", err)
		return
	}
	jsonOut(w, 200, map[string]any{"keys": rows, "scopes": keyScopes})
}

// keysCreate makes a key and returns it. This is the only time the key can be seen.
func (a *App) keysCreate(w http.ResponseWriter, r *http.Request, oid int64) {
	var in struct {
		Name          string   `json:"name"`
		Scopes        []string `json:"scopes"`
		ExpiresInDays *int     `json:"expires_in_days"`
	}
	if !readJSON(w, r, &in) {
		return
	}
	name := clip(in.Name, 40)
	if name == "" || len(in.Scopes) == 0 || len(in.Scopes) > len(keyScopes) || (in.ExpiresInDays != nil && (*in.ExpiresInDays < 1 || *in.ExpiresInDays > 365)) {
		fail(w, 400, "Give the key a name and at least one scope")
		return
	}
	seen := map[string]bool{}
	for _, s := range in.Scopes {
		if _, ok := keyScopes[s]; !ok || seen[s] {
			fail(w, 400, "Unknown or repeated scope: "+clip(s, 30))
			return
		}
		seen[s] = true
	}
	if !a.rl.allow("keymk:"+strconv.FormatInt(oid, 10), 10, time.Hour) {
		fail(w, 429, "Too many keys made. Try again later")
		return
	}
	var n int
	if err := a.db.QueryRow(r.Context(), `SELECT count(*) FROM api_keys WHERE owner_id=$1 AND revoked_at IS NULL`, oid).Scan(&n); err != nil {
		a.fail500(w, "keys count", err)
		return
	}
	if n >= maxKeysPerAccount {
		fail(w, 403, "You have reached the limit of active keys. Revoke one first.")
		return
	}
	key := "alv_" + randHex(24)
	var id int64
	err := a.db.QueryRow(r.Context(), `INSERT INTO api_keys(owner_id, name, prefix, key_hash, scopes, expires_at) VALUES($1,$2,$3,$4,$5, CASE WHEN $6::int IS NULL THEN NULL ELSE now() + make_interval(days => $6::int) END) RETURNING id`,
		oid, name, key[:12], sha256hex(key), in.Scopes, in.ExpiresInDays).Scan(&id)
	if err != nil {
		a.fail500(w, "key create", err)
		return
	}
	a.audit(r.Context(), "api key created", "owner #"+strconv.FormatInt(oid, 10))
	jsonOut(w, 200, map[string]any{"id": id, "key": key, "name": name, "prefix": key[:12], "scopes": in.Scopes, "note": "Copy this key now. It can't be shown again."})
}

func (a *App) keysRevoke(w http.ResponseWriter, r *http.Request, oid int64) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		fail(w, 404, "Not found")
		return
	}
	ct, err := a.db.Exec(r.Context(), `UPDATE api_keys SET revoked_at=COALESCE(revoked_at, now()) WHERE id=$1 AND owner_id=$2`, id, oid)
	if err != nil {
		a.fail500(w, "key revoke", err)
		return
	}
	if ct.RowsAffected() == 0 {
		fail(w, 404, "Not found")
		return
	}
	a.audit(r.Context(), "api key revoked", "owner #"+strconv.FormatInt(oid, 10))
	jsonOut(w, 200, map[string]any{"ok": true})
}

// ---------- the API ----------

func pathID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		fail(w, 404, "Not found")
		return 0, false
	}
	return id, true
}

func (a *App) v1Account(w http.ResponseWriter, r *http.Request, oid int64) {
	var u string
	if err := a.db.QueryRow(r.Context(), `SELECT username FROM owners WHERE id=$1`, oid).Scan(&u); err != nil {
		a.fail500(w, "v1 account", err)
		return
	}
	rows, err := a.linkRows(r.Context(), a.base(r), oid, 0)
	if err != nil {
		a.fail500(w, "v1 account links", err)
		return
	}
	var chats, pending, unread int64
	for _, l := range rows {
		chats += l["chats"].(int64)
		pending += l["pending"].(int64)
		unread += toInt64(l["unread"])
	}
	jsonOut(w, 200, map[string]any{"username": u, "links": len(rows), "chats": chats, "pending": pending, "unread": unread})
}

func (a *App) v1Links(w http.ResponseWriter, r *http.Request, oid int64) {
	rows, err := a.linkRows(r.Context(), a.base(r), oid, 0)
	if err != nil {
		a.fail500(w, "v1 links", err)
		return
	}
	jsonOut(w, 200, map[string]any{"links": rows})
}

func (a *App) v1Link(w http.ResponseWriter, r *http.Request, oid int64) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	rows, err := a.linkRows(r.Context(), a.base(r), oid, id)
	if err != nil {
		a.fail500(w, "v1 link", err)
		return
	}
	if len(rows) == 0 {
		fail(w, 404, "Not found")
		return
	}
	jsonOut(w, 200, rows[0])
}

// v1LinkCreate makes a link. A bot that wants end-to-end encrypted chats passes the public half of its own key pair as
// pub, so guests encrypt to it. idempotency_key (16 to 64 hex characters) makes a retry return the same link.
func (a *App) v1LinkCreate(w http.ResponseWriter, r *http.Request, oid int64) {
	var in struct {
		Label string `json:"label"`
		Pub   string `json:"pub"`
		Idem  string `json:"idempotency_key"`
	}
	if !readJSON(w, r, &in) {
		return
	}
	label := clip(in.Label, 60)
	if label == "" || (in.Pub != "" && !validPub(in.Pub)) || (in.Idem != "" && !hexID.MatchString(in.Idem)) {
		fail(w, 400, "Give the link a name. pub must be a P-256 public key and idempotency_key 16 to 64 hex characters.")
		return
	}
	ctx := r.Context()
	var id int64
	if in.Idem != "" && a.db.QueryRow(ctx, `SELECT id FROM links WHERE owner_id=$1 AND idem=$2`, oid, in.Idem).Scan(&id) == nil {
		a.v1LinkOut(w, r, oid, id, 200)
		return
	}
	var n int
	if err := a.db.QueryRow(ctx, `SELECT count(*) FROM links WHERE owner_id=$1`, oid).Scan(&n); err != nil {
		a.fail500(w, "v1 link count", err)
		return
	}
	if n >= a.set.num("max_links_per_owner") {
		fail(w, 403, "You've reached the link limit")
		return
	}
	err := a.db.QueryRow(ctx, `INSERT INTO links(owner_id, slug, label, pubkey, idem) VALUES($1,$2,$3,$4,NULLIF($5,'')) ON CONFLICT (owner_id, idem) WHERE idem IS NOT NULL DO NOTHING RETURNING id`, oid, randSlug(8), label, in.Pub, in.Idem).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		err = a.db.QueryRow(ctx, `SELECT id FROM links WHERE owner_id=$1 AND idem=$2`, oid, in.Idem).Scan(&id)
	}
	if err != nil {
		a.fail500(w, "v1 link create", err)
		return
	}
	a.v1LinkOut(w, r, oid, id, 201)
}

func (a *App) v1LinkOut(w http.ResponseWriter, r *http.Request, oid, id int64, code int) {
	rows, err := a.linkRows(r.Context(), a.base(r), oid, id)
	if err != nil || len(rows) == 0 {
		a.fail500(w, "v1 link out", errors.New("link not found after create"))
		return
	}
	jsonOut(w, code, rows[0])
}

func (a *App) v1LinkPause(w http.ResponseWriter, r *http.Request, oid int64) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var in struct {
		Paused *bool `json:"paused"`
	}
	if !readJSON(w, r, &in) {
		return
	}
	if in.Paused == nil {
		fail(w, 400, "paused must be true or false")
		return
	}
	ct, err := a.db.Exec(r.Context(), `UPDATE links SET active=$3 WHERE id=$1 AND owner_id=$2`, id, oid, !*in.Paused)
	if err != nil {
		a.fail500(w, "v1 pause", err)
		return
	}
	if ct.RowsAffected() == 0 {
		fail(w, 404, "Not found")
		return
	}
	a.cache.delPrefix("info:")
	jsonOut(w, 200, map[string]any{"ok": true})
}

func (a *App) v1LinkDelete(w http.ResponseWriter, r *http.Request, oid int64) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	ct, err := a.db.Exec(r.Context(), `DELETE FROM links WHERE id=$1 AND owner_id=$2`, id, oid)
	if err != nil {
		a.fail500(w, "v1 link delete", err)
		return
	}
	if ct.RowsAffected() == 0 {
		fail(w, 404, "Not found")
		return
	}
	a.cache.delPrefix("info:")
	jsonOut(w, 200, map[string]any{"ok": true})
}

const v1ChatCols = `t.id, l.id AS link_id, t.status, t.created_at, t.last_at, t.expires_at, t.e2e, t.pub_v AS guest_pub, l.pubkey AS link_pub, t.disappear_secs,
	(SELECT count(*) FROM messages m WHERE m.thread_id=t.id AND m.side='v' AND m.read_at IS NULL AND m.deleted_at IS NULL AND (m.expires_at IS NULL OR m.expires_at>now())) AS unread,
	(SELECT COALESCE(max(id),0) FROM messages m WHERE m.thread_id=t.id) AS last_message_id`

func (a *App) v1Chats(w http.ResponseWriter, r *http.Request, oid int64) {
	q := r.URL.Query()
	linkID, _ := strconv.ParseInt(q.Get("link_id"), 10, 64)
	status := q.Get("status")
	limit := 50
	if s := q.Get("limit"); s != "" {
		n, err := strconv.Atoi(s)
		if err != nil || n < 1 || n > 200 {
			fail(w, 400, "limit must be 1 to 200")
			return
		}
		limit = n
	}
	if status != "" && status != "pending" && status != "open" && status != "blocked" {
		fail(w, 400, "status must be pending, open or blocked")
		return
	}
	rows, err := a.rowsOut(r.Context(), `SELECT `+v1ChatCols+` FROM threads t JOIN links l ON l.id=t.link_id WHERE l.owner_id=$1 AND t.expires_at>now() AND ($2::bigint=0 OR l.id=$2) AND ($3='' OR t.status=$3) ORDER BY t.last_at DESC LIMIT $4`, oid, linkID, status, limit)
	if err != nil {
		a.fail500(w, "v1 chats", err)
		return
	}
	jsonOut(w, 200, map[string]any{"chats": rows})
}

func (a *App) v1Chat(w http.ResponseWriter, r *http.Request, oid int64) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	rows, err := a.rowsOut(r.Context(), `SELECT `+v1ChatCols+` FROM threads t JOIN links l ON l.id=t.link_id WHERE t.id=$1 AND l.owner_id=$2 AND t.expires_at>now()`, id, oid)
	if err != nil {
		a.fail500(w, "v1 chat", err)
		return
	}
	if len(rows) == 0 {
		fail(w, 404, "Not found")
		return
	}
	jsonOut(w, 200, rows[0])
}

// v1Own confirms a chat belongs to the key's account.
func (a *App) v1Own(w http.ResponseWriter, r *http.Request, oid int64) (int64, bool) {
	id, ok := pathID(w, r)
	if !ok {
		return 0, false
	}
	var n int
	if err := a.db.QueryRow(r.Context(), `SELECT 1 FROM threads t JOIN links l ON l.id=t.link_id WHERE t.id=$1 AND l.owner_id=$2 AND t.expires_at>now()`, id, oid).Scan(&n); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			fail(w, 404, "Not found")
		} else {
			a.fail500(w, "v1 own", err)
		}
		return 0, false
	}
	return id, true
}

func (a *App) v1ChatAct(to string) func(http.ResponseWriter, *http.Request, int64) {
	return func(w http.ResponseWriter, r *http.Request, oid int64) {
		tid, ok := a.v1Own(w, r, oid)
		if !ok {
			return
		}
		ctx := r.Context()
		ct, err := a.db.Exec(ctx, `UPDATE threads SET status=$2::text WHERE id=$1 AND ($2::text='blocked' OR status='pending')`, tid, to)
		if err != nil {
			a.fail500(w, "v1 chat status", err)
			return
		}
		if to == "open" && ct.RowsAffected() > 0 {
			a.notifyMuteAware(tid, "v", "accepted")
		}
		if to == "blocked" {
			a.exec(ctx, "v1 block guest", `INSERT INTO blocks(owner_id, vid_hash) SELECT l.owner_id, t.vid_hash FROM threads t JOIN links l ON l.id=t.link_id WHERE t.id=$1 AND t.vid_hash<>'' ON CONFLICT DO NOTHING`, tid)
		}
		a.hub.pub(tid, map[string]any{"t": "status", "v": to})
		jsonOut(w, 200, map[string]any{"ok": true})
	}
}

func (a *App) v1ChatEnd(w http.ResponseWriter, r *http.Request, oid int64) {
	tid, ok := a.v1Own(w, r, oid)
	if !ok {
		return
	}
	a.leave(w, r, tid, "o")
}

// v1Messages returns messages after a given id, oldest first. In an encrypted chat the bodies are ciphertext.
// Reading through the API never marks anything as read, use /read for that.
func (a *App) v1Messages(w http.ResponseWriter, r *http.Request, oid int64) {
	tid, ok := a.v1Own(w, r, oid)
	if !ok {
		return
	}
	q := r.URL.Query()
	after, _ := strconv.ParseInt(q.Get("after"), 10, 64)
	limit := 100
	if s := q.Get("limit"); s != "" {
		n, err := strconv.Atoi(s)
		if err != nil || n < 1 || n > 200 {
			fail(w, 400, "limit must be 1 to 200")
			return
		}
		limit = n
	}
	_, guest := a.flags(r.Context(), tid)
	rows, err := a.rowsOut(r.Context(), `SELECT id, side, body, created_at AS ts, cid, reply_to, (deleted_at IS NOT NULL) AS deleted, expires_at, attachment_id AS attach,
		(read_at IS NOT NULL AND (side='v' OR $4::bool)) AS read FROM messages WHERE thread_id=$1 AND id>$2 AND (expires_at IS NULL OR expires_at>now()) ORDER BY id LIMIT $3`, tid, after, limit, guest.Receipts)
	if err != nil {
		a.fail500(w, "v1 messages", err)
		return
	}
	next := after
	if len(rows) > 0 {
		next = rows[len(rows)-1]["id"].(int64)
	}
	jsonOut(w, 200, map[string]any{"messages": rows, "next_after": next, "more": len(rows) == limit})
}

// v1Send posts a message as the account owner. The body is ciphertext in an encrypted chat and plain text otherwise,
// with the same rules, limits and idempotency (cid) as the app.
func (a *App) v1Send(w http.ResponseWriter, r *http.Request, oid int64) {
	tid, ok := a.v1Own(w, r, oid)
	if !ok {
		return
	}
	a.send(w, r, tid, "o")
}

func (a *App) v1MarkRead(w http.ResponseWriter, r *http.Request, oid int64) {
	tid, ok := a.v1Own(w, r, oid)
	if !ok {
		return
	}
	ctx := r.Context()
	if n, err := a.db.Exec(ctx, `UPDATE messages SET read_at=now() WHERE thread_id=$1 AND side='v' AND read_at IS NULL`, tid); err == nil && n.RowsAffected() > 0 && a.sideOf(ctx, tid, "o").Receipts {
		a.hub.pub(tid, map[string]any{"t": "read", "s": "o"})
	}
	jsonOut(w, 200, map[string]any{"ok": true})
}

// ---------- webhooks ----------

var (
	webhookWorkerOn     = true
	webhookAllowPrivate = false // only tests turn this on
	webhookOnce         sync.Once
	cgnat               = &net.IPNet{IP: net.IPv4(100, 64, 0, 0), Mask: net.CIDRMask(10, 32)}
)

func blockedIP(ip net.IP) bool {
	if webhookAllowPrivate {
		return false
	}
	if v4 := ip.To4(); v4 != nil && (v4[0] == 0 || cgnat.Contains(v4)) {
		return true
	}
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified() || ip.IsMulticast()
}

// ssrfControl runs after the name is resolved, right before connecting, so a hostname can't point at an internal address.
func ssrfControl(network, address string, _ syscall.RawConn) error {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return err
	}
	if ip := net.ParseIP(host); ip == nil || blockedIP(ip) {
		return errors.New("that address isn't allowed")
	}
	return nil
}

var webhookClient = &http.Client{
	Timeout:       8 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	Transport:     &http.Transport{DialContext: (&net.Dialer{Timeout: 5 * time.Second, Control: ssrfControl}).DialContext, DisableKeepAlives: true},
}

// webhookURLOK accepts only public https addresses.
func webhookURLOK(raw string) (string, bool) {
	u, err := url.Parse(raw)
	if err != nil || len(raw) > 300 || u.Host == "" || u.User != nil || u.Fragment != "" {
		return "", false
	}
	if u.Scheme != "https" && !(webhookAllowPrivate && u.Scheme == "http") {
		return "", false
	}
	host := u.Hostname()
	if strings.EqualFold(host, "localhost") || strings.HasSuffix(strings.ToLower(host), ".localhost") || strings.HasSuffix(strings.ToLower(host), ".internal") {
		return "", false
	}
	if ip := net.ParseIP(host); ip != nil {
		if blockedIP(ip) {
			return "", false
		}
	} else if ips, err := net.LookupIP(host); err == nil {
		for _, ip := range ips {
			if blockedIP(ip) {
				return "", false
			}
		}
	}
	return u.String(), true
}

func (a *App) webhooksList(w http.ResponseWriter, r *http.Request, oid int64) {
	rows, err := a.rowsOut(r.Context(), `SELECT id, url, description, events, active, fail_count, created_at FROM webhook_endpoints WHERE owner_id=$1 ORDER BY id DESC`, oid)
	if err != nil {
		a.fail500(w, "webhooks list", err)
		return
	}
	jsonOut(w, 200, map[string]any{"webhooks": rows})
}

// webhooksCreate registers an address and returns its signing secret, once.
func (a *App) webhooksCreate(w http.ResponseWriter, r *http.Request, oid int64) {
	var in struct {
		URL         string   `json:"url"`
		Events      []string `json:"events"`
		Description string   `json:"description"`
	}
	if !readJSON(w, r, &in) {
		return
	}
	u, ok := webhookURLOK(strings.TrimSpace(in.URL))
	if !ok {
		fail(w, 400, "The address must be a public https URL")
		return
	}
	if len(in.Events) == 0 || len(in.Events) > len(webhookEvents) {
		fail(w, 400, "Pick at least one event")
		return
	}
	seen := map[string]bool{}
	for _, e := range in.Events {
		if !webhookEvents[e] || seen[e] {
			fail(w, 400, "Unknown or repeated event: "+clip(e, 30))
			return
		}
		seen[e] = true
	}
	var n int
	if err := a.db.QueryRow(r.Context(), `SELECT count(*) FROM webhook_endpoints WHERE owner_id=$1`, oid).Scan(&n); err != nil {
		a.fail500(w, "webhooks count", err)
		return
	}
	if n >= maxWebhooksPerAccount {
		fail(w, 403, "You have reached the webhook limit")
		return
	}
	secret := "whsec_" + randHex(24)
	var id int64
	if err := a.db.QueryRow(r.Context(), `INSERT INTO webhook_endpoints(owner_id, url, description, events, secret) VALUES($1,$2,$3,$4,$5) RETURNING id`, oid, u, clip(in.Description, 80), in.Events, secret).Scan(&id); err != nil {
		a.fail500(w, "webhook create", err)
		return
	}
	jsonOut(w, 200, map[string]any{"id": id, "url": u, "events": in.Events, "secret": secret, "note": "Copy the secret now. It can't be shown again."})
}

func (a *App) webhooksDelete(w http.ResponseWriter, r *http.Request, oid int64) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	ct, err := a.db.Exec(r.Context(), `DELETE FROM webhook_endpoints WHERE id=$1 AND owner_id=$2`, id, oid)
	if err != nil {
		a.fail500(w, "webhook delete", err)
		return
	}
	if ct.RowsAffected() == 0 {
		fail(w, 404, "Not found")
		return
	}
	jsonOut(w, 200, map[string]any{"ok": true})
}

// webhooksTest queues a ping to one address, and turns a switched-off address back on.
func (a *App) webhooksTest(w http.ResponseWriter, r *http.Request, oid int64) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	var n int
	if a.db.QueryRow(ctx, `UPDATE webhook_endpoints SET active=true, fail_count=0 WHERE id=$1 AND owner_id=$2 RETURNING 1`, id, oid).Scan(&n) != nil {
		fail(w, 404, "Not found")
		return
	}
	if !a.rl.allow("whtest:"+strconv.FormatInt(id, 10), 6, time.Minute) {
		fail(w, 429, "Slow down a little")
		return
	}
	var ev int64
	if err := a.db.QueryRow(ctx, `INSERT INTO webhook_events(owner_id, type, data, fanned) VALUES($1,'ping','{}'::jsonb,true) RETURNING id`, oid).Scan(&ev); err != nil {
		a.fail500(w, "webhook test", err)
		return
	}
	a.exec(ctx, "webhook test delivery", `INSERT INTO webhook_deliveries(endpoint_id, event_id) VALUES($1,$2)`, id, ev)
	jsonOut(w, 200, map[string]any{"ok": true})
}

func (a *App) webhooksDeliveries(w http.ResponseWriter, r *http.Request, oid int64) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	rows, err := a.rowsOut(r.Context(), `SELECT d.id, e.type, d.status, d.attempts, d.last_code, d.last_error, d.created_at, d.delivered_at, d.next_at
		FROM webhook_deliveries d JOIN webhook_events e ON e.id=d.event_id JOIN webhook_endpoints w ON w.id=d.endpoint_id WHERE d.endpoint_id=$1 AND w.owner_id=$2 ORDER BY d.id DESC LIMIT 50`, id, oid)
	if err != nil {
		a.fail500(w, "webhook deliveries", err)
		return
	}
	jsonOut(w, 200, map[string]any{"deliveries": rows})
}

var webhookDelays = []time.Duration{30 * time.Second, 2 * time.Minute, 10 * time.Minute, time.Hour, 3 * time.Hour, 6 * time.Hour, 12 * time.Hour}

const webhookMaxAttempts = 8

// webhookWorker hands events to the addresses that asked for them. It runs for the life of the server.
func (a *App) webhookWorker(ctx context.Context) {
	t := time.NewTicker(3 * time.Second)
	defer t.Stop()
	for {
		a.webhookTick(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (a *App) webhookTick(ctx context.Context) {
	a.exec(ctx, "webhook fanout", `WITH ev AS (UPDATE webhook_events SET fanned=true WHERE NOT fanned RETURNING id, owner_id, type)
		INSERT INTO webhook_deliveries(endpoint_id, event_id) SELECT e.id, ev.id FROM ev JOIN webhook_endpoints e ON e.owner_id=ev.owner_id AND e.active AND e.events @> ARRAY[ev.type]`)
	rows, err := a.db.Query(ctx, `UPDATE webhook_deliveries SET next_at = now() + interval '2 minutes' WHERE id IN (SELECT id FROM webhook_deliveries WHERE status='pending' AND next_at <= now() ORDER BY next_at LIMIT 20 FOR UPDATE SKIP LOCKED) RETURNING id, endpoint_id, event_id`)
	if err != nil {
		return
	}
	type due struct{ id, endpoint, event int64 }
	byEndpoint := map[int64][]due{}
	for rows.Next() {
		var d due
		if rows.Scan(&d.id, &d.endpoint, &d.event) == nil {
			byEndpoint[d.endpoint] = append(byEndpoint[d.endpoint], d)
		}
	}
	rows.Close()
	// One address gets its events in the order they happened. Different addresses are served in parallel.
	var wg sync.WaitGroup
	for _, list := range byEndpoint {
		sort.Slice(list, func(i, j int) bool { return list[i].event < list[j].event })
		wg.Add(1)
		go func(list []due) {
			defer wg.Done()
			for _, d := range list {
				a.webhookDeliver(ctx, d.id)
			}
		}(list)
	}
	wg.Wait()
	a.exec(ctx, "webhook cleanup", `DELETE FROM webhook_events WHERE created_at < now() - interval '3 days'`)
}

// signWebhook returns the value of the X-Allov-Signature header: the timestamp and an HMAC-SHA256 of "timestamp.body".
func signWebhook(secret string, ts int64, body []byte) string {
	m := hmac.New(sha256.New, []byte(secret))
	m.Write([]byte(strconv.FormatInt(ts, 10) + "."))
	m.Write(body)
	return "t=" + strconv.FormatInt(ts, 10) + ",v1=" + hex.EncodeToString(m.Sum(nil))
}

func (a *App) webhookDeliver(ctx context.Context, id int64) {
	var endpoint, attempts int
	var eventID int64
	var url, secret, typ string
	var active bool
	var data []byte
	var created time.Time
	err := a.db.QueryRow(ctx, `SELECT d.endpoint_id, d.event_id, d.attempts, e.url, e.secret, e.active, v.type, v.data, v.created_at
		FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id=d.endpoint_id JOIN webhook_events v ON v.id=d.event_id WHERE d.id=$1`, id).Scan(&endpoint, &eventID, &attempts, &url, &secret, &active, &typ, &data, &created)
	if err != nil {
		a.exec(ctx, "webhook orphan", `UPDATE webhook_deliveries SET status='failed', last_error='address removed' WHERE id=$1`, id)
		return
	}
	if !active {
		a.exec(ctx, "webhook inactive", `UPDATE webhook_deliveries SET status='failed', last_error='address switched off' WHERE id=$1`, id)
		return
	}
	body, _ := json.Marshal(map[string]any{"id": "evt_" + strconv.FormatInt(eventID, 10), "type": typ, "created_at": created.UTC().Format(time.RFC3339), "data": json.RawMessage(data)})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	code, msg := 0, ""
	if err == nil {
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", "allovchat-webhooks/1")
		req.Header.Set("X-Allov-Event", typ)
		req.Header.Set("X-Allov-Delivery", strconv.FormatInt(id, 10))
		req.Header.Set("X-Allov-Signature", signWebhook(secret, time.Now().Unix(), body))
		var resp *http.Response
		if resp, err = webhookClient.Do(req); err == nil {
			io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
			resp.Body.Close()
			code = resp.StatusCode
			if code/100 != 2 {
				msg = "answered " + strconv.Itoa(code)
			}
		}
	}
	if err != nil {
		msg = clip(strings.ReplaceAll(err.Error(), url, "the address"), 200)
	}
	attempts++
	if msg == "" {
		a.exec(ctx, "webhook sent", `UPDATE webhook_deliveries SET status='sent', attempts=$2, last_code=$3, last_error='', delivered_at=now() WHERE id=$1`, id, attempts, code)
		a.exec(ctx, "webhook ok", `UPDATE webhook_endpoints SET fail_count=0 WHERE id=$1`, endpoint)
		return
	}
	if attempts >= webhookMaxAttempts {
		a.exec(ctx, "webhook failed", `UPDATE webhook_deliveries SET status='failed', attempts=$2, last_code=NULLIF($3,0), last_error=$4 WHERE id=$1`, id, attempts, code, msg)
		a.exec(ctx, "webhook strike", `UPDATE webhook_endpoints SET fail_count=fail_count+1, active=(fail_count+1 < 30) WHERE id=$1`, endpoint)
		return
	}
	a.exec(ctx, "webhook retry", `UPDATE webhook_deliveries SET attempts=$2, last_code=NULLIF($3,0), last_error=$4, next_at=now()+make_interval(secs => $5) WHERE id=$1`, id, attempts, code, msg, webhookDelays[attempts-1].Seconds())
}

// ---------- the OpenAPI description ----------

type apiParam struct{ Name, In, Type, Doc string }
type apiEndpoint struct {
	Method, Path, Summary, Scope string
	Params                       []apiParam
	Body                         map[string]string // field -> "type: description"
	Returns                      string
}

var apiEndpoints = []apiEndpoint{
	{"GET", "/api/v1/account", "Account summary", "", nil, nil, "Account"},
	{"GET", "/api/v1/links", "List links with counts", "links:read", nil, nil, "Links"},
	{"POST", "/api/v1/links", "Create a link", "links:write", nil, map[string]string{"label": "string: name of the link", "pub": "string, optional: public half of your P-256 key pair, makes chats end-to-end encrypted", "idempotency_key": "string, optional: 16 to 64 hex characters, a retry returns the same link"}, "Link"},
	{"GET", "/api/v1/links/{id}", "Read one link", "links:read", []apiParam{{"id", "path", "integer", "Link id"}}, nil, "Link"},
	{"POST", "/api/v1/links/{id}/pause", "Pause or resume a link", "links:write", []apiParam{{"id", "path", "integer", "Link id"}}, map[string]string{"paused": "boolean: true to pause, false to resume"}, "Ok"},
	{"POST", "/api/v1/links/{id}/delete", "Delete a link and its chats", "links:write", []apiParam{{"id", "path", "integer", "Link id"}}, nil, "Ok"},
	{"GET", "/api/v1/chats", "List chats (metadata only)", "chats:read", []apiParam{{"link_id", "query", "integer", "Only this link"}, {"status", "query", "string", "pending, open or blocked"}, {"limit", "query", "integer", "1 to 200, default 50"}}, nil, "Chats"},
	{"GET", "/api/v1/chats/{id}", "Read one chat's metadata", "chats:read", []apiParam{{"id", "path", "integer", "Chat id"}}, nil, "Chat"},
	{"POST", "/api/v1/chats/{id}/accept", "Accept a pending chat", "chats:write", []apiParam{{"id", "path", "integer", "Chat id"}}, nil, "Ok"},
	{"POST", "/api/v1/chats/{id}/block", "Block the guest of a chat", "chats:write", []apiParam{{"id", "path", "integer", "Chat id"}}, nil, "Ok"},
	{"POST", "/api/v1/chats/{id}/end", "End a chat for both people now", "chats:write", []apiParam{{"id", "path", "integer", "Chat id"}}, nil, "Ok"},
	{"GET", "/api/v1/chats/{id}/messages", "Read messages (ciphertext in encrypted chats)", "messages:read", []apiParam{{"id", "path", "integer", "Chat id"}, {"after", "query", "integer", "Only messages after this id"}, {"limit", "query", "integer", "1 to 200, default 100"}}, nil, "Messages"},
	{"POST", "/api/v1/chats/{id}/messages", "Send a message (ciphertext in encrypted chats)", "messages:send", []apiParam{{"id", "path", "integer", "Chat id"}}, map[string]string{"body": "string: ciphertext (e1.iv.data) in an encrypted chat, plain text otherwise", "cid": "string, optional: 16 to 64 hex characters, a retry never posts twice", "reply": "integer, optional: id of the message being answered"}, "Ok"},
	{"POST", "/api/v1/chats/{id}/read", "Mark the guest's messages as read", "messages:read", []apiParam{{"id", "path", "integer", "Chat id"}}, nil, "Ok"},
	{"GET", "/api/v1/webhooks", "List webhooks", "webhooks:manage", nil, nil, "Webhooks"},
	{"POST", "/api/v1/webhooks", "Create a webhook (the secret is shown once)", "webhooks:manage", nil, map[string]string{"url": "string: public https address", "events": "array: chat.created, chat.updated, chat.ended, message.created, ping", "description": "string, optional"}, "Webhook"},
	{"POST", "/api/v1/webhooks/{id}/delete", "Delete a webhook", "webhooks:manage", []apiParam{{"id", "path", "integer", "Webhook id"}}, nil, "Ok"},
	{"POST", "/api/v1/webhooks/{id}/test", "Send a ping event and switch the address back on", "webhooks:manage", []apiParam{{"id", "path", "integer", "Webhook id"}}, nil, "Ok"},
	{"GET", "/api/v1/webhooks/{id}/deliveries", "Recent deliveries of a webhook", "webhooks:manage", []apiParam{{"id", "path", "integer", "Webhook id"}}, nil, "Deliveries"},
}

// openAPI serves the machine-readable description, built from the same table as this file's routes.
func (a *App) openAPI(w http.ResponseWriter, r *http.Request) {
	paths := map[string]any{}
	for _, e := range apiEndpoints {
		op := map[string]any{"summary": e.Summary, "security": []any{map[string]any{"apiKey": []string{}}},
			"description": "Scope: " + orAny(e.Scope),
			"responses": map[string]any{
				"200": map[string]any{"description": e.Returns},
				"400": map[string]any{"$ref": "#/components/responses/Error"}, "401": map[string]any{"$ref": "#/components/responses/Error"},
				"403": map[string]any{"$ref": "#/components/responses/Error"}, "404": map[string]any{"$ref": "#/components/responses/Error"},
				"429": map[string]any{"$ref": "#/components/responses/Error"}}}
		var params []any
		for _, p := range e.Params {
			params = append(params, map[string]any{"name": p.Name, "in": p.In, "required": p.In == "path", "description": p.Doc, "schema": map[string]any{"type": p.Type}})
		}
		if params != nil {
			op["parameters"] = params
		}
		if e.Body != nil {
			props := map[string]any{}
			for f, d := range e.Body {
				t, doc, _ := strings.Cut(d, ": ")
				props[f] = map[string]any{"type": strings.Split(t, ",")[0], "description": doc}
			}
			op["requestBody"] = map[string]any{"required": true, "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "properties": props}}}}
		}
		item, _ := paths[e.Path].(map[string]any)
		if item == nil {
			item = map[string]any{}
			paths[e.Path] = item
		}
		item[strings.ToLower(e.Method)] = op
	}
	scopes := map[string]any{}
	for k, v := range keyScopes {
		scopes[k] = v
	}
	spec := map[string]any{
		"openapi": "3.0.3",
		"info": map[string]any{"title": "allovchat developer API", "version": "1.0.0",
			"description": "Send requests from a server, never from a browser. Message bodies are ciphertext in encrypted chats: the API cannot read them. Errors always look like {\"error\": \"message\"}. POST bodies must be JSON with Content-Type: application/json. Webhooks carry metadata only and are signed, see docs/api.md."},
		"servers":    []any{map[string]any{"url": a.base(r)}},
		"paths":      paths,
		"components": map[string]any{"securitySchemes": map[string]any{"apiKey": map[string]any{"type": "http", "scheme": "bearer", "description": "An API key (alv_...). Scopes: " + fmt.Sprint(scopes)}}, "responses": map[string]any{"Error": map[string]any{"description": "Error", "content": map[string]any{"application/json": map[string]any{"schema": map[string]any{"type": "object", "properties": map[string]any{"error": map[string]any{"type": "string"}}}}}}}},
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "public, max-age=300")
	json.NewEncoder(w).Encode(spec)
}

func orAny(s string) string {
	if s == "" {
		return "any valid key"
	}
	return s
}
