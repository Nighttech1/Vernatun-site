"""First-party visit measurement. Only opaque identifiers, Moscow day and campaign leave this service."""
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import threading
import time
from datetime import datetime, timezone, timedelta
from http.cookies import SimpleCookie, CookieError
from pathlib import Path
from urllib.request import Request, urlopen

SITE_ORIGIN = "https://vernatunspeakclub.com"
INGEST = "https://content.vernatunspeakclub.com/api/growth-workspace/analytics/events"
COOKIE = "vernatun_growth"
MOSCOW = timezone(timedelta(hours=3))
CARD = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,59}")
DB = Path(os.environ.get("GROWTH_SITE_DB", "/var/lib/vernatun-web/livekit/growth-visits.sqlite3"))


def signature(secret, value):
    return hmac.new(secret.encode(), value.encode(), hashlib.sha256).hexdigest()


def visitor(cookie_header, secret):
    cookies = SimpleCookie()
    try:
        cookies.load(cookie_header)
    except CookieError:
        pass
    parsed = cookies.get(COOKIE)
    if parsed:
        raw, _, proof = parsed.value.partition(".")
        if re.fullmatch(r"[a-f0-9]{32}", raw) and hmac.compare_digest(signature(secret, raw), proof):
            return raw, parsed.value
    raw = secrets.token_hex(16)
    return raw, raw + "." + signature(secret, raw)


def connection():
    db = sqlite3.connect(DB, timeout=5)
    db.execute("CREATE TABLE IF NOT EXISTS visits (id TEXT PRIMARY KEY, payload TEXT NOT NULL, seen INTEGER NOT NULL, sent INTEGER NOT NULL DEFAULT 0)")
    return db


def enqueue(raw, content, secret, now):
    person = signature(secret, "visitor:" + raw)
    day = now.astimezone(MOSCOW).date().isoformat()
    event_id = signature(secret, ":".join([person, day, content]))
    event = {"id": event_id, "kind": "visit", "personId": person, "at": now.isoformat()}
    if content:
        event["contentId"] = content
    with connection() as db:
        db.execute("INSERT OR IGNORE INTO visits (id,payload,seen) VALUES (?,?,?)", (event_id, json.dumps(event), int(now.timestamp())))


def handle(handler):
    token = os.environ.get("GROWTH_SITE_EVENT_SECRET", "")
    if len(token) < 32 or handler.headers.get("DNT") == "1" or handler.headers.get("Sec-GPC") == "1":
        handler._json(200, {"tracked": False})
        return
    if handler.headers.get("Origin") != SITE_ORIGIN or not handler.headers.get("Content-Type", "").startswith("application/json"):
        handler._json(403, {"error": "forbidden"})
        return
    try:
        length = int(handler.headers.get("Content-Length", "0"))
        if not 1 <= length <= 256:
            raise ValueError()
        payload = json.loads(handler.rfile.read(length))
        content = payload.get("contentId", "") if isinstance(payload, dict) else None
        if not isinstance(content, str) or (content and not CARD.fullmatch(content)):
            raise ValueError()
    except (ValueError, UnicodeError):
        handler._json(400, {"error": "bad_visit"})
        return
    raw, signed = visitor(handler.headers.get("Cookie", ""), token)
    try:
        enqueue(raw, content, token, datetime.now(timezone.utc))
    except (sqlite3.Error, OSError):
        handler._json(503, {"error": "temporarily_unavailable"})
        return
    handler.send_response(204)
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("Set-Cookie", f"{COOKIE}={signed}; Path=/api/lounge/growth-visit; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax")
    handler.end_headers()


def flush(token):
    with connection() as db:
        rows = db.execute("SELECT id,payload FROM visits WHERE sent=0 ORDER BY seen,id LIMIT 32").fetchall()
        if rows:
            body = json.dumps({"source": "site", "events": [json.loads(row[1]) for row in rows]}).encode()
            req = Request(INGEST, data=body, headers={"Content-Type": "application/json", "Authorization": "Bearer " + token})
            with urlopen(req, timeout=8) as response:
                if response.status not in (200,201,202,204):
                    raise OSError("delivery_failed")
            db.executemany("UPDATE visits SET sent=1 WHERE id=?", [(row[0],) for row in rows])
        db.execute("DELETE FROM visits WHERE sent=1 AND seen < ?", (int(time.time()) - 35 * 86400,))
    return len(rows)


def start():
    token = os.environ.get("GROWTH_SITE_EVENT_SECRET", "")
    if len(token) < 32:
        return

    def worker():
        while True:
            try:
                count = flush(token)
                time.sleep(1 if count == 32 else 30)
            except (sqlite3.Error, OSError):
                time.sleep(60)
    threading.Thread(target=worker, name="growth-site-delivery", daemon=True).start()
