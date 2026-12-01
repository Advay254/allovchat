package main

import (
	"context"
	"net/http"
	"strconv"
	"sync"
	"time"
)

// Link management and signed-in devices.
//
// Links can stop accepting new chats on their own: at a set time (expires_at) or after the first chat (one_time).
// Chats already started are never affected, they keep their own end time. Guests who open an expired or used link
// see the same "isn't active" page as for a paused link, so nobody learns why.

const linksSchema = `
ALTER TABLE links ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS one_time BOOLEAN NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS used_at TIMESTAMPTZ;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS label TEXT NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS last_used TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS sessions_owner ON sessions(owner_id) WHERE owner_id IS NOT NULL;
` + devSchema

var lifetimeOK = map[int]bool{0: true, 1: true, 6: true, 24: true, 72: true, 168: true, 720: true}

func (a *App) linksRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/links/summary", a.linksSummary)
	mux.HandleFunc("GET /api/links/{id}/meta", a.linkMeta)
	mux.HandleFunc("POST /api/links/{id}/lifetime", a.linkLifetime)
	mux.HandleFunc("GET /api/sessions", a.sessionsList)
	mux.HandleFunc("POST /api/sessions/revoke", a.sessionRevoke)
	mux.HandleFunc("POST /api/sessions/revoke-others", a.sessionsRevokeOthers)
	mux.HandleFunc("POST /api/sessions/label", a.sessionLabel)
	a.devRoutes(mux)
}

// linkRows returns each link with its chat counts, in one query. unread counts what guests wrote that the owner hasn't opened.
// With a link id it returns just that link.
func (a *App) linkRows(ctx context.Context, base string, oid int64, only int64) ([]map[string]any, error) {
	rows, err := a.rowsOut(ctx, `SELECT l.id, l.slug, l.label, l.active, l.expires_at, l.one_time, l.used_at, l.ttl_hours, l.pubkey<>'' AS encrypted, l.created_at,
			(l.expires_at IS NOT NULL AND l.expires_at <= now()) AS expired, (l.used_at IS NOT NULL AND l.one_time) AS used,
			COALESCE(c.chats,0) AS chats, COALESCE(c.pending,0) AS pending, COALESCE(c.unread,0) AS unread, c.last_at
		FROM links l
		LEFT JOIN LATERAL (
			SELECT count(*) FILTER (WHERE t.status<>'blocked') AS chats, count(*) FILTER (WHERE t.status='pending') AS pending,
				COALESCE(sum(u.n),0)::bigint AS unread, max(t.last_at) AS last_at
			FROM threads t
			LEFT JOIN LATERAL (SELECT count(*) AS n FROM messages m WHERE m.thread_id=t.id AND m.side='v' AND m.read_at IS NULL AND m.deleted_at IS NULL AND (m.expires_at IS NULL OR m.expires_at>now())) u ON true
			WHERE t.link_id=l.id AND t.expires_at>now() AND t.status<>'blocked'
		) c ON true
		WHERE l.owner_id=$1 AND ($2::bigint=0 OR l.id=$2) ORDER BY l.id DESC`, oid, only)
	if err != nil {
		return nil, err
	}
	for _, r := range rows {
		r["url"] = base + "/l/" + r["slug"].(string)
		// open: a guest who follows the link right now can start a chat
		r["open"] = r["active"] == true && r["expired"] == false && r["used"] == false
	}
	return rows, nil
}

// linksSummary feeds the Home and Links screens: every link with its counts, and the totals.
func (a *App) linksSummary(w http.ResponseWriter, r *http.Request) {
	oid, ok := a.owner(w, r)
	if !ok {
		return
	}
	rows, err := a.linkRows(r.Context(), a.base(r), oid, 0)
	if err != nil {
		a.fail500(w, "links summary", err)
		return
	}
	var chats, pending, unread, open int64
	for _, l := range rows {
		chats += l["chats"].(int64)
		pending += l["pending"].(int64)
		unread += toInt64(l["unread"])
		if l["open"] == true {
			open++
		}
	}
	jsonOut(w, 200, map[string]any{"links": rows, "totals": map[string]any{"links": len(rows), "open_links": open, "chats": chats, "pending": pending, "unread": unread}})
}

func toInt64(v any) int64 {
	switch n := v.(type) {
	case int64:
		return n
	case int32:
		return int64(n)
	case float64:
		return int64(n)
	}
	return 0
}

// linkMeta gives the app what it needs to draw a QR code and a share card: the full address and the link's state.
// The QR image itself is drawn on the device.
func (a *App) linkMeta(w http.ResponseWriter, r *http.Request) {
	oid, ok := a.owner(w, r)
	if !ok {
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		fail(w, 404, "Not found")
		return
	}
	rows, err := a.linkRows(r.Context(), a.base(r), oid, id)
	if err != nil {
		a.fail500(w, "link meta", err)
		return
	}
	if len(rows) == 0 {
		fail(w, 404, "Not found")
		return
	}
	jsonOut(w, 200, rows[0])
}

// linkLifetime sets when a link stops taking new chats. expires_in_hours is counted from now (0 means never),
// one_time makes the link close after the next chat starts, and reset_used opens a used one-time link for one more chat.
// Each field is optional, and each sets an exact state.
func (a *App) linkLifetime(w http.ResponseWriter, r *http.Request) {
	oid, ok := a.owner(w, r)
	if !ok {
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		fail(w, 404, "Not found")
		return
	}
	var in struct {
		Hours     *int  `json:"expires_in_hours"`
		OneTime   *bool `json:"one_time"`
		ResetUsed *bool `json:"reset_used"`
	}
	if !readJSON(w, r, &in) {
		return
	}
	if (in.Hours == nil && in.OneTime == nil && in.ResetUsed == nil) || (in.Hours != nil && !lifetimeOK[*in.Hours]) {
		fail(w, 400, "Pick one of the listed times")
		return
	}
	ct, err := a.db.Exec(r.Context(), `UPDATE links SET
		expires_at = CASE WHEN $3::int IS NULL THEN expires_at WHEN $3::int = 0 THEN NULL ELSE now() + make_interval(hours => $3::int) END,
		one_time = COALESCE($4::boolean, one_time),
		used_at = CASE WHEN COALESCE($5::boolean, false) THEN NULL ELSE used_at END
		WHERE id=$1 AND owner_id=$2`, id, oid, in.Hours, in.OneTime, in.ResetUsed)
	if err != nil {
		a.fail500(w, "link lifetime", err)
		return
	}
	if ct.RowsAffected() == 0 {
		fail(w, 404, "Not found")
		return
	}
	a.cache.delPrefix("info:")
	jsonOut(w, 200, map[string]any{"ok": true})
}

// ---------- signed-in devices ----------

var sessionTouched sync.Map // session hash -> last time it was written to the database

// touchSession records that a session was used, at most once every five minutes, without slowing the request down.
func (a *App) touchSession(r *http.Request) {
	h := currentSession(r)
	if h == "" {
		return
	}
	if v, ok := sessionTouched.Load(h); ok && time.Since(v.(time.Time)) < 5*time.Minute {
		return
	}
	sessionTouched.Store(h, time.Now())
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		a.exec(ctx, "touch session", `UPDATE sessions SET last_used=now() WHERE id=$1`, h)
	}()
}

// sessionsList shows where the account is signed in. ids are short and only good for revoking; they can't be used to sign in.
func (a *App) sessionsList(w http.ResponseWriter, r *http.Request) {
	oid, ok := a.owner(w, r)
	if !ok {
		return
	}
	rows, err := a.rowsOut(r.Context(), `SELECT substr(id,1,16) AS id, kind, label, created_at, last_used, expires_at, (id=$2) AS current
		FROM sessions WHERE owner_id=$1 AND kind IN ('owner','app') AND expires_at>now()
		ORDER BY (id=$2) DESC, COALESCE(last_used, created_at) DESC LIMIT 50`, oid, currentSession(r))
	if err != nil {
		a.fail500(w, "sessions list", err)
		return
	}
	for _, s := range rows {
		if s["label"] == "" {
			if s["kind"] == "app" {
				s["label"] = "Android app"
			} else {
				s["label"] = "Web browser"
			}
		}
	}
	jsonOut(w, 200, map[string]any{"sessions": rows})
}

// sessionRevoke signs one other device out. To leave this device, sign out instead.
func (a *App) sessionRevoke(w http.ResponseWriter, r *http.Request) {
	oid, ok := a.owner(w, r)
	if !ok {
		return
	}
	var in struct {
		ID string `json:"id"`
	}
	if !readJSON(w, r, &in) {
		return
	}
	if !hexID.MatchString(in.ID) || len(in.ID) != 16 {
		fail(w, 400, "That device couldn't be found")
		return
	}
	ct, err := a.db.Exec(r.Context(), `DELETE FROM sessions WHERE owner_id=$1 AND substr(id,1,16)=$2 AND id<>$3 AND kind IN ('owner','app')`, oid, in.ID, currentSession(r))
	if err != nil {
		a.fail500(w, "session revoke", err)
		return
	}
	if ct.RowsAffected() == 0 {
		fail(w, 404, "That device couldn't be found")
		return
	}
	a.cache.delPrefix("s:")
	a.audit(r.Context(), "device signed out", "owner #"+strconv.FormatInt(oid, 10))
	jsonOut(w, 200, map[string]any{"ok": true})
}

// sessionsRevokeOthers signs out every device except the one asking. Repeating it changes nothing.
func (a *App) sessionsRevokeOthers(w http.ResponseWriter, r *http.Request) {
	oid, ok := a.owner(w, r)
	if !ok {
		return
	}
	ct, err := a.db.Exec(r.Context(), `DELETE FROM sessions WHERE owner_id=$1 AND id<>$2 AND kind IN ('owner','app')`, oid, currentSession(r))
	if err != nil {
		a.fail500(w, "sessions revoke others", err)
		return
	}
	a.cache.delPrefix("s:")
	if ct.RowsAffected() > 0 {
		a.audit(r.Context(), "other devices signed out", "owner #"+strconv.FormatInt(oid, 10))
	}
	jsonOut(w, 200, map[string]any{"ok": true, "signed_out": ct.RowsAffected()})
}

// sessionLabel lets a device name itself ("Pixel 7"), so the list is readable.
func (a *App) sessionLabel(w http.ResponseWriter, r *http.Request) {
	oid, ok := a.owner(w, r)
	if !ok {
		return
	}
	var in struct {
		Label string `json:"label"`
	}
	if !readJSON(w, r, &in) {
		return
	}
	if !a.exec(r.Context(), "session label", `UPDATE sessions SET label=$3 WHERE id=$2 AND owner_id=$1`, oid, currentSession(r), clip(in.Label, 40)) {
		fail(w, 500, "Something went wrong on our side. Please try again in a moment.")
		return
	}
	jsonOut(w, 200, map[string]any{"ok": true})
}
