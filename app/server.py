"""Local web server: serves the app screens and the JSON API (only reachable from this computer)."""
import csv
import io
import json
import logging
import mimetypes
import os
import re
import secrets
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import db
import engine
import finder
import heat
import insights
import mailer
import secure
import shortcuts
import version

log = logging.getLogger("server")
WEB_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")
TOKEN = secrets.token_hex(16)
APP_DIR = os.path.dirname(os.path.abspath(__file__))


def _code_stamp():
    """Newest modification time of the app's .py files (0 in the installed app, which has none)."""
    try:
        return max((os.path.getmtime(os.path.join(APP_DIR, f)) for f in os.listdir(APP_DIR) if f.endswith(".py")), default=0)
    except OSError:
        return 0


CODE_STAMP = _code_stamp()
ROUTES = []
EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$")
SERVER = None


class ApiError(Exception):
    def __init__(self, msg, status=400):
        super().__init__(msg)
        self.msg = msg
        self.status = status


class Req:
    def __init__(self, body, query):
        self.body = body if isinstance(body, dict) else {}
        self.query = query

    def get(self, key, default=None):
        return self.body.get(key, default)

    def need(self, key, label=None):
        v = self.body.get(key)
        if v is None or (isinstance(v, str) and not v.strip()):
            raise ApiError("Please fill in %s." % (label or key))
        return v


def route(method, pattern):
    def deco(fn):
        ROUTES.append((method, re.compile("^" + pattern + "$"), fn))
        return fn
    return deco


def as_int(v, default=0, lo=None, hi=None):
    try:
        n = int(float(v))
    except (TypeError, ValueError):
        n = default
    if lo is not None:
        n = max(lo, n)
    if hi is not None:
        n = min(hi, n)
    return n


def valid_email(e):
    return bool(EMAIL_RE.match((e or "").strip()))


# ======================================================================= general

@route("GET", "/api/ping")
def api_ping(req):
    return {"app": "campaign-studio", "data": os.path.normcase(os.path.abspath(db.DATA_DIR))}


@route("GET", "/api/state")
def api_state(req):
    accounts = db.q("SELECT * FROM accounts")
    lead_count = db.val("SELECT COUNT(*) FROM leads", (), 0)
    camps = db.q("SELECT * FROM campaigns ORDER BY created_at DESC")
    has_campaign = db.val("SELECT COUNT(*) FROM steps WHERE TRIM(body)!=''", (), 0) > 0
    launched = any(c["status"] in ("active", "paused", "completed") for c in camps)
    midnight = db.local_midnight()
    # ?campaign=<id>: the Home dashboard for one campaign only
    fid = as_int(req.query.get("campaign"), 0, 0)
    focus = next((c for c in camps if c["id"] == fid), None) if fid else None
    cf, ca = (" AND campaign_id=?", (focus["id"],)) if focus else ("", ())
    today_sent = db.val("SELECT COUNT(*) FROM messages WHERE direction='out' AND kind='campaign' AND created_at>=?" + cf,
                        (midnight,) + ca, 0)
    if focus:
        capacity = min(int(focus["daily_limit"] or 0),
                       sum(engine.effective_limit(a) for a in engine.usable_accounts(focus)))
    else:
        capacity = sum(engine.effective_limit(a) for a in accounts if a["status"] == "ok" and not a["paused"])
    sent_total = db.val("SELECT COUNT(*) FROM messages WHERE direction='out' AND kind='campaign'" + cf, ca, 0)
    contacted = db.val("SELECT COUNT(*) FROM campaign_leads WHERE last_sent_at IS NOT NULL" + cf, ca, 0)
    replies = db.val("SELECT COUNT(*) FROM campaign_leads WHERE replied_at IS NOT NULL" + cf, ca, 0)
    bounces = db.val("SELECT COUNT(*) FROM campaign_leads WHERE status='bounced'" + cf, ca, 0)
    interested = db.val("SELECT COUNT(DISTINCT email) FROM campaign_leads WHERE interest IN ('interested','meeting')" + cf,
                        ca, 0)
    unread = db.val("SELECT COUNT(DISTINCT lead_email) FROM messages WHERE direction='in' AND is_read=0", (), 0)
    chart = []
    for i in range(13, -1, -1):
        start = db.local_midnight(midnight - i * 86400 + 3 * 3600)
        end = db.local_midnight(start + 27 * 3600)
        chart.append({
            "day": time.strftime("%d %b", time.localtime(start)),
            "sent": db.val("SELECT COUNT(*) FROM messages WHERE direction='out' AND kind='campaign' AND created_at>=? "
                           "AND created_at<?" + cf, (start, end) + ca, 0),
            "replies": db.val("SELECT COUNT(*) FROM messages WHERE direction='in' AND kind IN ('reply','unsubscribe') "
                              "AND created_at>=? AND created_at<?" + cf, (start, end) + ca, 0),
        })
    active = []
    for c in camps:
        if (focus and c["id"] == focus["id"]) or (not focus and c["status"] in ("active", "paused")):
            active.append({"id": c["id"], "name": c["name"], "status": c["status"], "hint": engine.campaign_hint(c),
                           **campaign_stats(c["id"])})
    problems = []
    for a in accounts:
        if a["status"] != "ok":
            problems.append({"id": a["id"], "email": a["email"], "error": a["last_error"] or "Login problem"})
        elif a["imap_error"]:
            problems.append({"id": a["id"], "email": a["email"],
                             "error": "Can't read replies: " + a["imap_error"]})
    next_send = None
    now = time.time()
    for c in camps:
        if c["status"] != "active" or not engine.in_window(c):
            continue
        for a in engine.usable_accounts(c):
            if engine.sent_today_account(a["id"]) < engine.effective_limit(a):
                t = max(now, a["next_send_at"] or 0)
                next_send = t if next_send is None else min(next_send, t)
    spark = [d["sent"] for d in chart]
    return {
        "version": version.VERSION, "next_send_at": next_send, "now": now,
        "spark_sent": spark, "spark_replies": [d["replies"] for d in chart],
        "checklist": {"account": bool(accounts), "leads": lead_count > 0, "campaign": has_campaign, "launched": launched},
        "today_sent": today_sent, "capacity": capacity, "sent_total": sent_total, "contacted": contacted,
        "replies": replies, "bounces": bounces, "interested": interested, "unread": unread,
        "reply_rate": round(100.0 * replies / contacted, 1) if contacted else 0,
        "chart": chart, "active_campaigns": active, "problems": problems,
        "paused_all": db.get_setting("paused_all") == "1",
        "account_count": len(accounts),
        "focus": focus["id"] if focus else None,
        "campaigns": [{"id": c["id"], "name": c["name"], "status": c["status"]} for c in camps],
    }


@route("GET", "/api/settings")
def api_settings(req):
    s = db.all_settings()
    try:
        s["startup_enabled"] = shortcuts.startup_enabled()
        s["desktop_shortcut"] = os.path.exists(shortcuts.desktop_shortcut_path())
    except Exception:  # noqa: BLE001
        s["startup_enabled"] = False
        s["desktop_shortcut"] = False
    s["data_dir"] = db.DATA_DIR
    s.pop("google_places_key", None)
    return s


@route("PUT", "/api/settings")
def api_settings_save(req):
    for key in ("optout_enabled", "optout_text", "postal_address", "skip_contacted", "company_stop"):
        if key in req.body:
            v = req.body[key]
            if isinstance(v, bool):
                v = "1" if v else "0"
            db.set_setting(key, str(v)[:2000])
    return api_settings(req)


@route("POST", "/api/pause-all")
def api_pause_all(req):
    db.set_setting("paused_all", "1" if req.get("paused") else "0")
    engine.wake.set()
    return {"paused_all": db.get_setting("paused_all") == "1"}


@route("POST", "/api/startup")
def api_startup(req):
    try:
        return {"startup_enabled": shortcuts.set_startup(bool(req.get("enabled")))}
    except Exception as e:  # noqa: BLE001
        raise ApiError("Could not change the start-up setting: %s" % e)


@route("POST", "/api/desktop-shortcut")
def api_desktop_shortcut(req):
    try:
        return {"path": shortcuts.create_desktop_shortcut()}
    except Exception as e:  # noqa: BLE001
        raise ApiError("Could not create the shortcut: %s" % e)


@route("POST", "/api/open-data-folder")
def api_open_data(req):
    os.startfile(db.DATA_DIR)  # noqa: S606
    return {"ok": True}


@route("POST", "/api/quit")
def api_quit(req):
    def stop():
        time.sleep(0.5)
        engine.stop()
        if SERVER:
            SERVER.shutdown()
        os._exit(0)
    threading.Thread(target=stop, daemon=True).start()
    return {"ok": True}


# ======================================================================= accounts

ACCOUNT_FIELDS = ("from_name", "signature", "daily_limit", "min_delay", "max_delay", "ramp_enabled", "ramp_start",
                  "ramp_step", "paused", "smtp_host", "smtp_port", "smtp_security", "imap_host", "imap_port",
                  "imap_security", "username")


def account_public(a):
    out = {k: v for k, v in a.items() if k != "password_enc"}
    out["sent_today"] = engine.sent_today_account(a["id"])
    out["limit_today"] = engine.effective_limit(a)
    out["warming"] = bool(a["ramp_enabled"]) and out["limit_today"] < int(a["daily_limit"] or 0)
    out["provider_label"] = mailer.PROVIDERS.get(a["provider"], {}).get("label", "Custom")
    return out


def account_cfg_from(req, existing=None):
    provider = req.get("provider") or (existing or {}).get("provider") or "gmail"
    cfg = dict(existing or {})
    cfg["provider"] = provider
    cfg["email"] = (req.get("email") or cfg.get("email") or "").strip().lower()
    if provider in mailer.PROVIDERS:
        cfg.update({k: v for k, v in mailer.PROVIDERS[provider].items() if k != "label"})
    for k in ("smtp_host", "smtp_port", "smtp_security", "imap_host", "imap_port", "imap_security", "username"):
        if req.get(k) not in (None, ""):
            cfg[k] = req.get(k)
    if not cfg.get("username"):
        cfg["username"] = cfg["email"]
    if not cfg.get("smtp_host") or not cfg.get("imap_host"):
        raise ApiError("Please fill in the mail server details.")
    return cfg


def clean_password(pw, provider):
    pw = (pw or "").strip()
    if provider == "gmail":
        pw = pw.replace(" ", "")
    return pw


@route("GET", "/api/accounts")
def api_accounts(req):
    return {"accounts": [account_public(a) for a in db.q("SELECT * FROM accounts ORDER BY id")],
            "providers": {k: v["label"] for k, v in mailer.PROVIDERS.items()}}


@route("POST", "/api/accounts/test")
def api_accounts_test(req):
    existing = db.q1("SELECT * FROM accounts WHERE id=?", (req.get("id"),)) if req.get("id") else None
    cfg = account_cfg_from(req, existing)
    pw = clean_password(req.get("password"), cfg["provider"]) or (mailer.account_password(existing) if existing else "")
    if not pw:
        raise ApiError("Please paste the password.")
    return mailer.test_connection(cfg, pw)


@route("POST", "/api/accounts")
def api_accounts_add(req):
    cfg = account_cfg_from(req)
    if not valid_email(cfg["email"]):
        raise ApiError("That doesn't look like a valid email address.")
    if db.q1("SELECT id FROM accounts WHERE email=?", (cfg["email"],)):
        raise ApiError("This email account is already connected.")
    pw = clean_password(req.need("password", "the password"), cfg["provider"])
    test = mailer.test_connection(cfg, pw)
    if not test["smtp_ok"]:
        raise ApiError(test["smtp_error"] or "Could not log in to send email.")
    from_name = (req.get("from_name") or "").strip()
    sig = req.get("signature")
    if sig is None:
        sig = from_name
    aid = db.run("INSERT INTO accounts(email, from_name, provider, smtp_host, smtp_port, smtp_security, imap_host, "
                 "imap_port, imap_security, username, password_enc, daily_limit, min_delay, max_delay, ramp_enabled, "
                 "ramp_start, ramp_step, signature, status, last_error, imap_error, created_at) "
                 "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'ok','',?,?)",
                 (cfg["email"], from_name, cfg["provider"], cfg["smtp_host"], as_int(cfg["smtp_port"], 465),
                  cfg.get("smtp_security", "ssl"), cfg["imap_host"], as_int(cfg["imap_port"], 993),
                  cfg.get("imap_security", "ssl"), cfg["username"], secure.encrypt(pw),
                  as_int(req.get("daily_limit"), 30, 1, 2000), as_int(req.get("min_delay"), 5, 1, 600),
                  as_int(req.get("max_delay"), 12, 1, 600), 1 if req.get("ramp_enabled", True) else 0,
                  as_int(req.get("ramp_start"), 10, 1, 2000), as_int(req.get("ramp_step"), 3, 0, 500), sig,
                  "" if test["imap_ok"] else test["imap_error"], time.time()))
    # every existing draft campaign gets the new account automatically
    for c in db.q("SELECT id, account_ids FROM campaigns WHERE status='draft'"):
        ids = db.jload(c["account_ids"], [])
        if aid not in ids:
            db.run("UPDATE campaigns SET account_ids=? WHERE id=?", (json.dumps(ids + [aid]), c["id"]))
    engine.check_now.set()
    return {"account": account_public(db.q1("SELECT * FROM accounts WHERE id=?", (aid,))), "test": test}


@route("PUT", r"/api/accounts/(\d+)")
def api_accounts_update(req, aid):
    a = db.q1("SELECT * FROM accounts WHERE id=?", (aid,))
    if not a:
        raise ApiError("Account not found", 404)
    sets, args = [], []
    ints = {"daily_limit": (1, 2000), "min_delay": (1, 600), "max_delay": (1, 600), "ramp_start": (1, 2000),
            "ramp_step": (0, 500), "smtp_port": (1, 65535), "imap_port": (1, 65535)}
    for k in ACCOUNT_FIELDS:
        if k in req.body:
            v = req.body[k]
            if k in ints:
                v = as_int(v, a[k], *ints[k])
            elif k in ("ramp_enabled", "paused"):
                v = 1 if v else 0
            else:
                v = str(v or "")
            sets.append("%s=?" % k)
            args.append(v)
    pw = clean_password(req.get("password"), a["provider"])
    if pw:
        cfg = dict(a)
        for k in ("smtp_host", "smtp_port", "smtp_security", "imap_host", "imap_port", "imap_security", "username"):
            if k in req.body:
                cfg[k] = req.body[k]
        test = mailer.test_connection(cfg, pw)
        if not test["smtp_ok"]:
            raise ApiError(test["smtp_error"])
        sets += ["password_enc=?", "status='ok'", "last_error=''", "imap_error=?"]
        args += [secure.encrypt(pw), "" if test["imap_ok"] else test["imap_error"]]
    if sets:
        db.run("UPDATE accounts SET %s WHERE id=?" % ",".join(sets), args + [aid])
    engine.wake.set()
    return {"account": account_public(db.q1("SELECT * FROM accounts WHERE id=?", (aid,)))}


@route("POST", r"/api/accounts/(\d+)/test")
def api_accounts_retest(req, aid):
    a = db.q1("SELECT * FROM accounts WHERE id=?", (aid,))
    if not a:
        raise ApiError("Account not found", 404)
    test = mailer.test_connection(a, mailer.account_password(a))
    if test["smtp_ok"]:
        db.run("UPDATE accounts SET status='ok', last_error='', next_send_at=0 WHERE id=?", (aid,))
    else:
        db.run("UPDATE accounts SET status='error', last_error=? WHERE id=?", (test["smtp_error"], aid))
    db.run("UPDATE accounts SET imap_error=? WHERE id=?", ("" if test["imap_ok"] else test["imap_error"], aid))
    engine.wake.set()
    engine.check_now.set()
    return {"test": test, "account": account_public(db.q1("SELECT * FROM accounts WHERE id=?", (aid,)))}


@route("DELETE", r"/api/accounts/(\d+)")
def api_accounts_delete(req, aid):
    db.run("DELETE FROM accounts WHERE id=?", (aid,))
    for c in db.q("SELECT id, account_ids FROM campaigns"):
        ids = [i for i in db.jload(c["account_ids"], []) if int(i) != int(aid)]
        db.run("UPDATE campaigns SET account_ids=? WHERE id=?", (json.dumps(ids), c["id"]))
    return {"ok": True}


# ======================================================================= lead lists

@route("GET", "/api/lists")
def api_lists(req):
    rows = db.q("SELECT l.*, (SELECT COUNT(*) FROM leads WHERE list_id=l.id) AS count FROM lead_lists l "
                "ORDER BY l.created_at DESC")
    camps = db.q("SELECT id, name, list_ids FROM campaigns")
    for r in rows:
        r["campaigns"] = [c["name"] for c in camps if r["id"] in db.jload(c["list_ids"], [])]
    total = db.val("SELECT COUNT(DISTINCT email) FROM leads", (), 0)
    sup = db.val("SELECT COUNT(*) FROM suppressions", (), 0)
    return {"lists": rows, "total_unique": total, "suppressed": sup}


@route("POST", "/api/lists")
def api_lists_add(req):
    name = req.need("name", "a name for the list").strip()[:120]
    lid = db.run("INSERT INTO lead_lists(name, created_at) VALUES(?,?)", (name, time.time()))
    return {"id": lid, "name": name}


@route("PUT", r"/api/lists/(\d+)")
def api_lists_rename(req, lid):
    db.run("UPDATE lead_lists SET name=? WHERE id=?", (req.need("name", "a name").strip()[:120], lid))
    return {"ok": True}


@route("DELETE", r"/api/lists/(\d+)")
def api_lists_delete(req, lid):
    db.run("DELETE FROM leads WHERE list_id=?", (lid,))
    db.run("DELETE FROM lead_lists WHERE id=?", (lid,))
    for c in db.q("SELECT id, list_ids FROM campaigns"):
        ids = [i for i in db.jload(c["list_ids"], []) if int(i) != int(lid)]
        db.run("UPDATE campaigns SET list_ids=? WHERE id=?", (json.dumps(ids), c["id"]))
    return {"ok": True}


@route("GET", r"/api/lists/(\d+)/leads")
def api_list_leads(req, lid):
    lst = db.q1("SELECT * FROM lead_lists WHERE id=?", (lid,))
    if not lst:
        raise ApiError("List not found", 404)
    search = (req.query.get("search") or "").strip().lower()
    offset = as_int(req.query.get("offset"), 0, 0)
    where, args = "list_id=?", [lid]
    if search:
        where += " AND (LOWER(email) LIKE ? OR LOWER(first_name) LIKE ? OR LOWER(last_name) LIKE ? OR LOWER(company) LIKE ?)"
        args += ["%" + search + "%"] * 4
    total = db.val("SELECT COUNT(*) FROM leads WHERE " + where, args, 0)
    rows = db.q("SELECT l.*, (SELECT reason FROM suppressions s WHERE s.email=l.email) AS suppressed FROM leads l "
                "WHERE " + where + " ORDER BY id LIMIT 100 OFFSET ?", args + [offset])
    cols = []
    for r in rows:
        r["custom"] = db.jload(r["custom"], {})
        for k in r["custom"]:
            if k not in cols:
                cols.append(k)
        st = db.q1("SELECT cl.status, c.name FROM campaign_leads cl JOIN campaigns c ON c.id=cl.campaign_id "
                   "WHERE cl.email=? ORDER BY cl.last_sent_at DESC LIMIT 1", (r["email"],))
        r["campaign_status"] = st
    return {"list": lst, "total": total, "leads": rows, "columns": cols[:8], "offset": offset}


def parse_csv(text):
    text = (text or "").lstrip("﻿").replace("\r\n", "\n").replace("\r", "\n")
    if not text.strip():
        raise ApiError("The file looks empty.")
    sample = text[:20000]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    rows = [r for r in csv.reader(io.StringIO(text), dialect) if any((c or "").strip() for c in r)]
    if not rows:
        raise ApiError("The file looks empty.")
    first = rows[0]
    has_header = not any(valid_email(c) for c in first)
    width = max(len(r) for r in rows)
    if has_header:
        headers = [(c or "").strip() or "Column %d" % (i + 1) for i, c in enumerate(first)]
        data = rows[1:]
    else:
        headers, data = [], rows
    while len(headers) < width:
        headers.append("Column %d" % (len(headers) + 1))
    return headers, data


def guess_mapping(headers, data):
    m = {"email": None, "first_name": None, "last_name": None, "full_name": None, "company": None}
    for i, h in enumerate(headers):
        k = mailer.norm_key(h)
        if m["email"] is None and ("email" in k or k in ("mail", "e_mail")):
            m["email"] = i
        elif m["first_name"] is None and k in ("first_name", "firstname", "first", "given_name", "fname"):
            m["first_name"] = i
        elif m["last_name"] is None and k in ("last_name", "lastname", "last", "surname", "family_name", "lname"):
            m["last_name"] = i
        elif m["full_name"] is None and k in ("name", "full_name", "fullname", "contact", "contact_name"):
            m["full_name"] = i
        elif m["company"] is None and k in ("company", "company_name", "organization", "organisation", "business",
                                            "account_name", "brand", "store", "shop"):
            m["company"] = i
    if m["email"] is None:
        best, best_n = None, 0
        for i in range(len(headers)):
            n = sum(1 for r in data[:50] if i < len(r) and valid_email(r[i]))
            if n > best_n:
                best, best_n = i, n
        m["email"] = best
    return m


@route("POST", "/api/leads/preview")
def api_leads_preview(req):
    headers, data = parse_csv(req.need("text", "a file or pasted leads"))
    mapping = guess_mapping(headers, data)
    return {"headers": headers, "sample": [r + [""] * (len(headers) - len(r)) for r in data[:5]],
            "total": len(data), "mapping": mapping}


@route("POST", "/api/leads/import")
def api_leads_import(req):
    headers, data = parse_csv(req.need("text", "a file or pasted leads"))
    mapping = req.get("mapping") or guess_mapping(headers, data)
    ei = mapping.get("email")
    if ei is None or ei == "":
        raise ApiError("Please choose which column has the email addresses.")
    ei = int(ei)
    lid = req.get("list_id")
    if not lid:
        name = (req.get("new_list_name") or "").strip() or ("Leads " + time.strftime("%d %b %Y"))
        lid = db.run("INSERT INTO lead_lists(name, created_at) VALUES(?,?)", (name[:120], time.time()))
    elif not db.q1("SELECT id FROM lead_lists WHERE id=?", (lid,)):
        raise ApiError("That list no longer exists.")

    def col(row, key):
        i = mapping.get(key)
        if i is None or i == "":
            return ""
        i = int(i)
        return (row[i] if i < len(row) else "").strip()

    used = {int(v) for v in mapping.values() if v not in (None, "")}
    added = dup = invalid = sup = 0
    now = time.time()
    c = db.conn()
    c.execute("BEGIN")
    try:
        for row in data:
            email_addr = (row[ei] if ei < len(row) else "").strip().strip("<>").lower()
            if not valid_email(email_addr):
                invalid += 1
                continue
            first, last = col(row, "first_name"), col(row, "last_name")
            full = col(row, "full_name")
            if full and not first:
                parts = full.split(None, 1)
                first = parts[0]
                if not last and len(parts) > 1:
                    last = parts[1]
            custom = {headers[i]: (row[i] if i < len(row) else "").strip()
                      for i in range(len(headers)) if i not in used and headers[i]}
            cur = c.execute("INSERT OR IGNORE INTO leads(list_id, email, first_name, last_name, company, custom, created_at) "
                            "VALUES(?,?,?,?,?,?,?)",
                            (lid, email_addr, first[:200], last[:200], col(row, "company")[:200],
                             json.dumps(custom), now))
            if cur.rowcount:
                added += 1
                if c.execute("SELECT 1 FROM suppressions WHERE email=?", (email_addr,)).fetchone():
                    sup += 1
            else:
                dup += 1
        c.execute("COMMIT")
    except Exception:
        c.execute("ROLLBACK")
        raise
    for camp in db.q("SELECT * FROM campaigns WHERE status IN ('active','draft','paused')"):
        if int(lid) in db.jload(camp["list_ids"], []):
            engine.sync_leads(camp)
    return {"list_id": int(lid), "added": added, "duplicates": dup, "invalid": invalid, "suppressed": sup}


@route("POST", "/api/leads")
def api_leads_add(req):
    lid = req.need("list_id", "a list")
    email_addr = req.need("email", "an email address").strip().lower()
    if not valid_email(email_addr):
        raise ApiError("That doesn't look like a valid email address.")
    cur = db.conn().execute("INSERT OR IGNORE INTO leads(list_id, email, first_name, last_name, company, custom, created_at) "
                            "VALUES(?,?,?,?,?,'{}',?)",
                            (lid, email_addr, (req.get("first_name") or "").strip(), (req.get("last_name") or "").strip(),
                             (req.get("company") or "").strip(), time.time()))
    if not cur.rowcount:
        raise ApiError("This email is already in the list.")
    return {"ok": True}


@route("DELETE", r"/api/leads/(\d+)")
def api_leads_delete(req, lead_id):
    db.run("DELETE FROM leads WHERE id=?", (lead_id,))
    return {"ok": True}


@route("GET", "/api/suppressions")
def api_suppressions(req):
    return {"items": db.q("SELECT * FROM suppressions ORDER BY created_at DESC LIMIT 2000")}


@route("POST", "/api/suppressions")
def api_suppressions_add(req):
    found = {e.lower() for e in re.findall(r"[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", req.get("text") or "")}
    for e in found:
        engine.suppress(e, "manual")
        db.run("UPDATE campaign_leads SET status='skipped', error='On your do-not-contact list', next_send_at=0 "
               "WHERE email=? AND status IN ('pending','active')", (e,))
    return {"added": len(found)}


@route("DELETE", "/api/suppressions")
def api_suppressions_delete(req):
    db.run("DELETE FROM suppressions WHERE email=?", ((req.query.get("email") or "").lower(),))
    return {"ok": True}


# ======================================================================= campaigns

DEFAULT_STEPS = [
    {"delay_days": 0, "subject": "Quick question, {{first_name|there}}",
     "body": "{Hi|Hello|Hey} {{first_name|there}},\n\n"
             "I came across {{company|your business}} and wanted to reach out.\n\n"
             "[Write 1-2 sentences about what you do and how it helps them.]\n\n"
             "Would you be open to a quick chat this week?\n\n"
             "{{signature}}"},
    {"delay_days": 3, "subject": "",
     "body": "Hi {{first_name|there}},\n\nJust following up on my note above. Is this something you'd be interested in?\n\n"
             "{{signature}}"},
    {"delay_days": 4, "subject": "",
     "body": "Hi {{first_name|there}},\n\nI don't want to fill up your inbox, so this is my last note. "
             "If the timing isn't right, no worries at all.\n\n{{signature}}"},
]


def campaign_stats(cid):
    r = db.q1("SELECT COUNT(*) AS total, "
              "SUM(CASE WHEN last_sent_at IS NOT NULL THEN 1 ELSE 0 END) AS contacted, "
              "SUM(CASE WHEN replied_at IS NOT NULL THEN 1 ELSE 0 END) AS replied, "
              "SUM(CASE WHEN status='bounced' THEN 1 ELSE 0 END) AS bounced, "
              "SUM(CASE WHEN status='unsubscribed' THEN 1 ELSE 0 END) AS unsubscribed, "
              "SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) AS pending, "
              "SUM(CASE WHEN status='active' THEN 1 ELSE 0 END) AS in_progress, "
              "SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) AS completed, "
              "SUM(CASE WHEN status IN ('failed','skipped') THEN 1 ELSE 0 END) AS skipped, "
              "SUM(CASE WHEN interest IN ('interested','meeting') THEN 1 ELSE 0 END) AS interested "
              "FROM campaign_leads WHERE campaign_id=?", (cid,)) or {}
    r = {k: (v or 0) for k, v in r.items()}
    r["sent"] = db.val("SELECT COUNT(*) FROM messages WHERE campaign_id=? AND direction='out' AND kind='campaign'", (cid,), 0)
    r["sent_today"] = engine.sent_today_campaign(cid)
    r["reply_rate"] = round(100.0 * r["replied"] / r["contacted"], 1) if r.get("contacted") else 0
    return r


def campaign_full(c):
    out = dict(c)
    out["list_ids"] = db.jload(c["list_ids"], [])
    out["account_ids"] = db.jload(c["account_ids"], [])
    out["days"] = db.jload(c["days"], [0, 1, 2, 3, 4])
    out["stop_on_reply"] = bool(c["stop_on_reply"])
    out["steps"] = db.q("SELECT id, position, delay_days, subject, body, variants FROM steps WHERE campaign_id=? "
                        "ORDER BY position", (c["id"],))
    for st in out["steps"]:
        st["variants"] = [{"subject": v.get("subject") or "", "body": v.get("body") or ""}
                          for v in db.jload(st.get("variants"), []) if isinstance(v, dict)]
    out["stats"] = campaign_stats(c["id"])
    out["hint"] = engine.campaign_hint(c)
    out["step_stats"] = insights.step_variant_stats(c["id"], out["steps"])
    # rough time estimate
    accts = engine.usable_accounts(c)
    per_day = min(int(c["daily_limit"] or 0), sum(int(a["daily_limit"] or 0) for a in accts)) if accts else 0
    total_sends = max(0, out["stats"]["pending"]) * len(out["steps"])
    seq_days = sum(int(s["delay_days"] or 0) for s in out["steps"][1:])
    out["estimate_days"] = max(-(-total_sends // per_day), seq_days + 1) if (per_day and total_sends) else None
    return out


@route("GET", "/api/campaigns")
def api_campaigns(req):
    out = []
    for c in db.q("SELECT * FROM campaigns ORDER BY created_at DESC"):
        out.append({"id": c["id"], "name": c["name"], "status": c["status"], "created_at": c["created_at"],
                    "hint": engine.campaign_hint(c), "stats": campaign_stats(c["id"]),
                    "steps": db.val("SELECT COUNT(*) FROM steps WHERE campaign_id=?", (c["id"],), 0)})
    return {"campaigns": out}


@route("POST", "/api/campaigns")
def api_campaigns_add(req):
    name = (req.get("name") or "").strip() or "My campaign"
    account_ids = [a["id"] for a in db.q("SELECT id FROM accounts ORDER BY id")]
    list_ids = req.get("list_ids") or []
    cid = db.run("INSERT INTO campaigns(name, status, list_ids, account_ids, created_at) VALUES(?, 'draft', ?, ?, ?)",
                 (name[:150], json.dumps(list_ids), json.dumps(account_ids), time.time()))
    for i, s in enumerate(DEFAULT_STEPS):
        db.run("INSERT INTO steps(campaign_id, position, delay_days, subject, body) VALUES(?,?,?,?,?)",
               (cid, i, s["delay_days"], s["subject"], s["body"]))
    c = db.q1("SELECT * FROM campaigns WHERE id=?", (cid,))
    engine.sync_leads(c)
    return {"id": cid}


def get_campaign(cid):
    c = db.q1("SELECT * FROM campaigns WHERE id=?", (cid,))
    if not c:
        raise ApiError("Campaign not found", 404)
    return c


@route("GET", r"/api/campaigns/(\d+)")
def api_campaign(req, cid):
    return campaign_full(get_campaign(cid))


@route("PUT", r"/api/campaigns/(\d+)")
def api_campaign_save(req, cid):
    c = get_campaign(cid)
    b = req.body
    sets, args = [], []
    if "name" in b:
        sets.append("name=?")
        args.append((b["name"] or "My campaign").strip()[:150])
    for key in ("list_ids", "account_ids", "days"):
        if key in b:
            sets.append("%s=?" % key)
            args.append(json.dumps([int(x) for x in (b[key] or [])]))
    for key in ("start_time", "end_time"):
        if key in b:
            v = str(b[key] or "")
            if not re.match(r"^\d{2}:\d{2}$", v):
                raise ApiError("Please pick valid sending hours.")
            sets.append("%s=?" % key)
            args.append(v)
    if "daily_limit" in b:
        sets.append("daily_limit=?")
        args.append(as_int(b["daily_limit"], 50, 1, 10000))
    if "stop_on_reply" in b:
        sets.append("stop_on_reply=?")
        args.append(1 if b["stop_on_reply"] else 0)
    if sets:
        db.run("UPDATE campaigns SET %s WHERE id=?" % ",".join(sets), args + [cid])
    if "steps" in b:
        steps = b["steps"] or []
        if not steps:
            raise ApiError("A campaign needs at least one email.")
        db.run("DELETE FROM steps WHERE campaign_id=?", (cid,))
        for i, s in enumerate(steps[:20]):
            variants = [{"subject": (v.get("subject") or "")[:500], "body": (v.get("body") or "")[:50000]}
                        for v in (s.get("variants") or [])[:3] if isinstance(v, dict)]
            db.run("INSERT INTO steps(campaign_id, position, delay_days, subject, body, variants) VALUES(?,?,?,?,?,?)",
                   (cid, i, 0 if i == 0 else as_int(s.get("delay_days"), 3, 0, 365),
                    (s.get("subject") or "")[:500], (s.get("body") or "")[:50000], json.dumps(variants)))
        # leads waiting for a step that no longer exists are finished
        db.run("UPDATE campaign_leads SET status='completed', next_send_at=0 WHERE campaign_id=? AND status='active' "
               "AND next_step>=?", (cid, len(steps[:20])))
    c = get_campaign(cid)
    if c["status"] in ("draft", "active", "paused"):
        engine.sync_leads(c)
    engine.wake.set()
    return campaign_full(c)


def launch_problems(c):
    full = campaign_full(c)
    problems = []
    if not full["list_ids"]:
        problems.append("Choose at least one lead list.")
    elif full["stats"]["total"] == 0:
        problems.append("The selected lead lists are empty. Import some leads first.")
    if not full["steps"]:
        problems.append("Write at least one email.")
    else:
        if not full["steps"][0]["subject"].strip():
            problems.append("Email 1 needs a subject line.")
        for i, s in enumerate(full["steps"]):
            if not s["body"].strip():
                problems.append("Email %d is empty." % (i + 1))
            if "[Write" in s["body"]:
                problems.append("Email %d still has the [placeholder text] in square brackets. Replace it with your "
                                "own words." % (i + 1))
            for j, v in enumerate(s.get("variants") or []):
                name = "Email %d version %s" % (i + 1, "BCD"[j])
                if not v["body"].strip():
                    problems.append("%s is empty. Write it or remove the version." % name)
                if "[Write" in v["body"]:
                    problems.append("%s still has [placeholder text]." % name)
                if i == 0 and not v["subject"].strip():
                    problems.append("%s needs a subject line." % name)
    if not full["account_ids"]:
        problems.append("Choose at least one email account to send from.")
    elif not engine.usable_accounts(c):
        problems.append("None of the selected email accounts are working. Check 'Email accounts'.")
    if not full["days"]:
        problems.append("Choose at least one sending day.")
    if full["start_time"] == full["end_time"]:
        problems.append("The sending hours start and end at the same time.")
    return problems


@route("POST", r"/api/campaigns/(\d+)/launch")
def api_campaign_launch(req, cid):
    c = get_campaign(cid)
    problems = launch_problems(c)
    if problems:
        raise ApiError(" ".join(problems))
    db.run("UPDATE campaigns SET status='active', launched_at=COALESCE(launched_at, ?) WHERE id=?", (time.time(), cid))
    engine.wake.set()
    return campaign_full(get_campaign(cid))


@route("GET", r"/api/campaigns/(\d+)/check")
def api_campaign_check(req, cid):
    return {"problems": launch_problems(get_campaign(cid))}


@route("POST", r"/api/campaigns/(\d+)/pause")
def api_campaign_pause(req, cid):
    db.run("UPDATE campaigns SET status='paused' WHERE id=? AND status='active'", (cid,))
    return campaign_full(get_campaign(cid))


@route("POST", r"/api/campaigns/(\d+)/resume")
def api_campaign_resume(req, cid):
    c = get_campaign(cid)
    if c["status"] == "draft":
        return api_campaign_launch(req, cid)
    db.run("UPDATE campaigns SET status='active', pause_reason='', bounce_base=? WHERE id=?",
           (engine.bounce_counts_json(cid), cid))
    engine.sync_leads(c)
    engine.wake.set()
    return campaign_full(get_campaign(cid))


@route("POST", r"/api/campaigns/(\d+)/duplicate")
def api_campaign_duplicate(req, cid):
    c = get_campaign(cid)
    nid = db.run("INSERT INTO campaigns(name, status, list_ids, account_ids, days, start_time, end_time, daily_limit, "
                 "stop_on_reply, created_at) VALUES(?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?)",
                 (c["name"] + " (copy)", c["list_ids"], c["account_ids"], c["days"], c["start_time"], c["end_time"],
                  c["daily_limit"], c["stop_on_reply"], time.time()))
    for s in db.q("SELECT * FROM steps WHERE campaign_id=? ORDER BY position", (cid,)):
        db.run("INSERT INTO steps(campaign_id, position, delay_days, subject, body, variants) VALUES(?,?,?,?,?,?)",
               (nid, s["position"], s["delay_days"], s["subject"], s["body"], s.get("variants") or "[]"))
    engine.sync_leads(db.q1("SELECT * FROM campaigns WHERE id=?", (nid,)))
    return {"id": nid}


@route("DELETE", r"/api/campaigns/(\d+)")
def api_campaign_delete(req, cid):
    db.run("DELETE FROM campaigns WHERE id=?", (cid,))
    return {"ok": True}


def _editor_steps(c, req):
    steps = req.get("steps")
    if steps:
        return [{"subject": s.get("subject") or "", "body": s.get("body") or "", "delay_days": s.get("delay_days", 0),
                 "variants": s.get("variants") or []} for s in steps]
    return db.q("SELECT * FROM steps WHERE campaign_id=? ORDER BY position", (c["id"],))


@route("POST", r"/api/campaigns/(\d+)/preview")
def api_campaign_preview(req, cid):
    c = get_campaign(cid)
    if req.get("list_ids") is not None:
        c = dict(c, list_ids=json.dumps(req.get("list_ids")))
    steps = _editor_steps(c, req)
    idx = as_int(req.get("step"), 0, 0, max(0, len(steps) - 1))
    list_ids = db.jload(c["list_ids"], [])
    lead, total = None, 0
    if list_ids:
        marks = engine.qmarks(list_ids)
        total = db.val("SELECT COUNT(*) FROM leads WHERE list_id IN (%s)" % marks, list_ids, 0)
        offset = as_int(req.get("lead_index"), 0, 0) % total if total else 0
        lead = db.q1("SELECT * FROM leads WHERE list_id IN (%s) ORDER BY id LIMIT 1 OFFSET ?" % marks,
                     list_ids + [offset])
    acct = None
    ids = db.jload(c["account_ids"], [])
    if ids:
        acct = db.q1("SELECT * FROM accounts WHERE id IN (%s) ORDER BY id LIMIT 1" % engine.qmarks(ids), ids)
    acct = acct or db.q1("SELECT * FROM accounts ORDER BY id LIMIT 1") or {"email": "you@example.com", "from_name": "You",
                                                                           "signature": "You"}
    sample = lead or {"email": "alex@example.com", "first_name": "Alex", "last_name": "Smith", "company": "Example Co",
                      "custom": "{}"}
    variables = mailer.lead_vars(sample, acct)
    missing = set()
    step = steps[idx] if steps else {"subject": "", "body": ""}
    versions = engine.step_versions(step) if steps else [("", "")]
    v_idx = as_int(req.get("variant"), 0, 0, len(versions) - 1)
    v_subject, v_body = versions[v_idx]
    if idx > 0 and not (v_subject or "").strip():
        subject = "Re: " + mailer.render(steps[0]["subject"], variables)
    else:
        subject = mailer.render(v_subject, variables, missing=missing)
    body = mailer.compose_body(mailer.render(v_body, variables, missing=missing), acct, db.all_settings())
    custom_keys = sorted({mailer.norm_key(k) for k in db.jload(sample.get("custom"), {}).keys()})
    return {"subject": subject, "body": body, "lead": {k: sample.get(k) for k in ("email", "first_name", "last_name",
                                                                                  "company")},
            "is_sample": lead is None, "lead_total": total, "missing": sorted(missing),
            "from": "%s <%s>" % (acct.get("from_name") or "", acct.get("email")), "custom_keys": custom_keys}


@route("POST", r"/api/campaigns/(\d+)/test")
def api_campaign_test(req, cid):
    c = get_campaign(cid)
    steps = _editor_steps(c, req)
    idx = as_int(req.get("step"), 0, 0, max(0, len(steps) - 1))
    to = (req.get("to") or "").strip()
    if to and not valid_email(to):
        raise ApiError("That doesn't look like a valid email address.")
    try:
        sent_to = engine.send_test(c, steps, idx, to or None, variant=as_int(req.get("variant"), 0, 0, 3))
    except ValueError as e:
        raise ApiError(str(e))
    return {"sent_to": sent_to}


@route("GET", r"/api/campaigns/(\d+)/leads")
def api_campaign_leads(req, cid):
    status = req.query.get("status") or ""
    offset = as_int(req.query.get("offset"), 0, 0)
    where, args = "cl.campaign_id=?", [cid]
    if status == "replied":
        where += " AND cl.replied_at IS NOT NULL"
    elif status:
        where += " AND cl.status=?"
        args.append(status)
    total = db.val("SELECT COUNT(*) FROM campaign_leads cl WHERE " + where, args, 0)
    rows = db.q("SELECT cl.*, l.first_name, l.last_name, l.company, a.email AS account_email FROM campaign_leads cl "
                "LEFT JOIN leads l ON l.id=cl.lead_id LEFT JOIN accounts a ON a.id=cl.account_id WHERE " + where +
                " ORDER BY COALESCE(cl.last_sent_at, 0) DESC, cl.id LIMIT 100 OFFSET ?", args + [offset])
    return {"total": total, "leads": rows, "offset": offset}


# ======================================================================= insights, activity

@route("GET", "/api/insights")
def api_insights(req):
    return insights.insights(as_int(req.query.get("days"), 30, 0, 3650))


@route("GET", "/api/activity")
def api_activity(req):
    return {"items": insights.activity(as_int(req.query.get("limit"), 30, 1, 200),
                                       as_int(req.query.get("campaign"), 0, 0) or None)}


def _browser_exe(name):
    pf, pf86, local = os.environ.get("ProgramFiles", ""), os.environ.get("ProgramFiles(x86)", ""), os.environ.get("LOCALAPPDATA", "")
    paths = {"chrome": [os.path.join(b, "Google", "Chrome", "Application", "chrome.exe") for b in (pf, pf86, local)],
             "edge": [os.path.join(b, "Microsoft", "Edge", "Application", "msedge.exe") for b in (pf86, pf, local)]}
    return next((p for p in paths.get(name, []) if p and os.path.exists(p)), None)


@route("POST", "/api/finder/open-maps")
def api_finder_open_maps(req):
    """Open Google Maps in the browser that has the extension (not just the default browser)."""
    import subprocess
    url = "https://www.google.com/maps"
    name = db.get_setting("ext_browser") or ""
    exe = _browser_exe(name) or (None if name else _browser_exe("chrome"))
    if exe:
        subprocess.Popen([exe, url], creationflags=getattr(subprocess, "DETACHED_PROCESS", 0), close_fds=True)
        return {"browser": "Microsoft Edge" if exe.lower().endswith("msedge.exe") else "Google Chrome"}
    import webbrowser
    webbrowser.open(url)
    return {"browser": ""}


@route("POST", "/api/open-url")
def api_open_url(req):
    url = (req.get("url") or "").strip()
    if not re.match(r"^https?://[^\s]+$", url):
        raise ApiError("Invalid link")
    import webbrowser
    webbrowser.open(url)
    return {"ok": True}


# ======================================================================= lead finder

def _finder_job(jid):
    if jid.startswith("h"):
        d = finder.load_history(int(jid[1:]))
        if not d:
            raise ApiError("That search is no longer saved.", 404)
        return d
    j = finder.JOBS.get(jid)
    if not j:
        raise ApiError("That search has expired. Run it again.", 404)
    return finder.snapshot(j)


EXT_SEEN = {"at": 0.0}  # when the browser extension last talked to us (it checks in every 30 s while its panel is open)


@route("GET", "/api/finder/meta")
def api_finder_meta(req):
    running = [finder.snapshot(j)["id"] for j in finder.JOBS.values() if j["status"] == "running"]
    return {"history": finder.history(), "running": running[-1] if running else None,
            "sell": finder.current_sell(), "sells": heat.SELLS,
            "ext_seen": EXT_SEEN["at"], "now": time.time()}


def _set_sell(v):
    v = str(v or "")
    if v not in heat.SELL_KEYS:
        raise ApiError("Pick what you sell from the list.")
    db.set_setting("sell", v)
    return {"sell": v}


@route("POST", "/api/finder/sell")
def api_finder_sell(req):
    """What you sell: decides which businesses are marked hot."""
    return _set_sell(req.get("sell"))


@route("GET", r"/api/finder/jobs/([0-9a-fh]+)")
def api_finder_job(req, jid):
    return _finder_job(jid)


@route("POST", r"/api/finder/jobs/([0-9a-f]+)/stop")
def api_finder_stop(req, jid):
    j = finder.stop(jid)
    return finder.snapshot(j) if j else {"ok": True}


@route("DELETE", "/api/finder/history")
def api_finder_history_clear(req):
    """Clear all searches (the leads you already added to lists stay)."""
    for j in list(finder.JOBS.values()):
        finder.stop(j["id"])
    finder.JOBS.clear()
    db.run("DELETE FROM finder_searches")
    return {"ok": True}


@route("DELETE", r"/api/finder/jobs/([0-9a-fh]+)")
def api_finder_job_delete(req, jid):
    """Remove one search from the page."""
    if jid.startswith("h"):
        db.run("DELETE FROM finder_searches WHERE id=?", (int(jid[1:]),))
        return {"ok": True}
    j = finder.JOBS.get(jid)
    if j:
        finder.stop(jid)
        finder.JOBS.pop(jid, None)
        if j.get("history_id"):
            db.run("DELETE FROM finder_searches WHERE id=?", (j["history_id"],))
    return {"ok": True}


@route("DELETE", r"/api/finder/history/(\d+)")
def api_finder_history_delete(req, hid):
    db.run("DELETE FROM finder_searches WHERE id=?", (hid,))
    return {"ok": True}


@route("POST", "/api/finder/save")
def api_finder_save(req):
    results = finder.results_for(str(req.need("job_id", "a search")))
    if results is None:
        raise ApiError("That search has expired. Run it again.", 404)
    ids = {int(i) for i in (req.get("ids") or [])}
    rows = [r for r in results if r["id"] in ids and r.get("email")]
    if not rows:
        raise ApiError("Tick at least one business that has an email address.")
    buf = io.StringIO()
    w = csv.writer(buf)
    extra = any(r.get("rating") or r.get("maps_url") for r in rows)
    heat.apply(rows, finder.current_sell())
    hot = any(r.get("heat") for r in rows)
    w.writerow(["Email", "Company", "Website", "Phone", "Address", "Category"] + (["Rating", "Reviews", "Maps link"] if extra else [])
               + (["Lead", "Why"] if hot else []))
    for r in rows:
        w.writerow([r["email"], r["name"], r.get("website", ""), r.get("phone", ""), r.get("address", ""), r.get("category", "")] +
                   ([r.get("rating", ""), r.get("reviews", ""), r.get("maps_url", "")] if extra else []) +
                   ([(r.get("heat") or "").capitalize(), "; ".join(r.get("heat_why") or [])] if hot else []))
    return api_leads_import(Req({"text": buf.getvalue(), "mapping": {"email": 0, "company": 1},
                                 "list_id": req.get("list_id"), "new_list_name": req.get("new_list_name")}, {}))


# ======================================================================= browser extension (Google Maps collector)

def ext_key():
    k = db.get_setting("ext_key", "")
    if not k:
        k = secrets.token_hex(10)
        db.set_setting("ext_key", k)
    return k


def ext_key_ok(given):
    return bool(given) and secrets.compare_digest(str(given), ext_key())


def _port():
    return SERVER.server_address[1] if SERVER else 8765


@route("GET", "/api/finder/extension")
def api_finder_extension(req):
    return {"code": "CS-%d-%s" % (_port(), ext_key()), "folder": extension_folder(create=False)}


@route("POST", "/api/finder/extension/reset")
def api_finder_extension_reset(req):
    db.set_setting("ext_key", secrets.token_hex(10))
    return api_finder_extension(req)


def extension_source():
    here = os.path.dirname(os.path.abspath(__file__))
    for cand in (os.path.join(here, "extension"), os.path.join(here, "..", "extension")):
        if os.path.isfile(os.path.join(cand, "manifest.json")):
            return os.path.normpath(cand)
    return None


def extension_folder(create=True):
    """A stable copy of the extension next to the user's data, so Chrome can load it from a normal folder."""
    dest = os.path.join(os.path.dirname(os.path.abspath(db.DATA_DIR)), "Maps Extension")
    if not create:
        return dest
    src = extension_source()
    if not src:
        raise ApiError("The extension files are missing from this copy of Campaign Studio.")
    import shutil
    os.makedirs(dest, exist_ok=True)
    wanted = set()
    for base, _dirs, files in os.walk(src):
        rel = os.path.relpath(base, src)
        os.makedirs(os.path.join(dest, rel), exist_ok=True)
        for f in files:
            wanted.add(os.path.normcase(os.path.normpath(os.path.join(rel, f))))
            shutil.copy2(os.path.join(base, f), os.path.join(dest, rel, f))
    # remove files an older version had (e.g. the old popup), so the folder matches this version exactly
    for base, _dirs, files in os.walk(dest):
        for f in files:
            rel = os.path.normcase(os.path.normpath(os.path.relpath(os.path.join(base, f), dest)))
            if rel not in wanted:
                try:
                    os.remove(os.path.join(base, f))
                except OSError:
                    pass
    return dest


@route("POST", "/api/restart")
def api_restart(req):
    """Restarts Campaign Studio, e.g. after its files were updated while it was running. The page reloads by itself."""
    import subprocess
    import sys

    def go():
        time.sleep(0.4)  # let the reply reach the page first
        try:
            SERVER.shutdown()
            SERVER.server_close()
        except Exception:  # noqa: BLE001
            log.exception("restart: stopping the server")
        args = [sys.executable] + ([] if getattr(sys, "frozen", False) else [os.path.abspath(sys.argv[0])]) + sys.argv[1:]
        if "--no-window" not in args:
            args.append("--no-window")  # the open window reloads itself
        flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        log.info("restarting: %s", args)
        try:
            subprocess.Popen(args, creationflags=flags, close_fds=True, cwd=os.path.dirname(os.path.abspath(sys.argv[0])))
        except Exception:  # noqa: BLE001
            log.exception("restart: starting the new copy failed")
        logging.shutdown()
        os._exit(0)

    # not a daemon thread: stopping the server ends the main loop, and Python must wait for this to start the new copy
    threading.Thread(target=go, daemon=False).start()
    return {"ok": True}


@route("POST", "/api/finder/extension/open-folder")
def api_finder_extension_open(req):
    folder = extension_folder()
    os.startfile(folder)  # noqa: S606  (opens Windows Explorer)
    return {"folder": folder}


@route("GET", "/api/ext/hello")
def api_ext_hello(req):
    EXT_SEEN["at"] = time.time()
    b = req.query.get("browser")
    if b in ("chrome", "edge") and db.get_setting("ext_browser") != b:
        db.set_setting("ext_browser", b)
    return {"app": "campaign-studio", "version": version.VERSION, "port": _port(), "sell": finder.current_sell(), "sells": heat.SELLS}


@route("POST", "/api/ext/sell")
def api_ext_sell(req):
    EXT_SEEN["at"] = time.time()
    return _set_sell(req.get("sell"))


@route("GET", r"/api/ext/jobs/([0-9a-f]+)")
def api_ext_job(req, jid):
    """How the email search for a batch the extension sent is going (shown in the extension's side panel)."""
    j = finder.JOBS.get(jid)
    if not j:
        raise ApiError("Campaign Studio was restarted, so this search's progress is gone. Its results are under Find leads.", 404)
    EXT_SEEN["at"] = time.time()
    out = {k: j[k] for k in ("id", "status", "what", "found", "with_site", "checked", "emails")}
    res = j.get("results") or []
    out["safe"] = sum(1 for r in res if r.get("email") and r.get("quality") in ("best", "good"))
    out["risky"] = sum(1 for r in res if r.get("email") and r.get("quality") == "risky")
    out["closed"] = sum(1 for r in res if r.get("status") == "closed")
    out["dropped"] = sum(len(r.get("dropped") or []) for r in res)
    out["sell"] = finder.current_sell()
    h = heat.apply(res, out["sell"])
    # hot and warm leads you can actually email
    out["hot"] = sum(1 for r in res if r.get("heat") == "hot" and r.get("email"))
    out["warm"] = sum(1 for r in res if r.get("heat") == "warm" and r.get("email"))
    out["hot_all"] = h["hot"]
    out["hidden_reviews"] = h["hidden_reviews"]
    return out


@route("POST", "/api/ext/places")
def api_ext_places(req):
    places = req.get("places")
    if not isinstance(places, list) or not places:
        raise ApiError("No businesses were sent.")
    try:
        job = finder.start_places(req.get("label"), places)
    except finder.FinderError as e:
        raise ApiError(str(e)) from None
    return {"job_id": job["id"], "count": job["limit"], "url": "http://127.0.0.1:%d/#/find/%s" % (_port(), job["id"])}


# ======================================================================= inbox

@route("GET", "/api/inbox")
def api_inbox(req):
    flt = req.query.get("filter") or "all"
    rows = db.q("SELECT lead_email, MAX(created_at) AS last_at, "
                "SUM(CASE WHEN direction='in' AND is_read=0 THEN 1 ELSE 0 END) AS unread FROM messages "
                "WHERE lead_email IN (SELECT DISTINCT lead_email FROM messages WHERE direction='in' AND kind IN "
                "('reply','unsubscribe','auto')) GROUP BY lead_email ORDER BY last_at DESC LIMIT 500")
    out = []
    for r in rows:
        last_in = db.q1("SELECT subject, body, kind, created_at FROM messages WHERE lead_email=? AND direction='in' "
                        "AND kind != 'bounce' ORDER BY created_at DESC LIMIT 1", (r["lead_email"],))
        cl = db.q1("SELECT cl.interest, cl.status, c.name AS campaign FROM campaign_leads cl LEFT JOIN campaigns c "
                   "ON c.id=cl.campaign_id WHERE cl.email=? ORDER BY COALESCE(cl.replied_at, cl.last_sent_at) DESC LIMIT 1",
                   (r["lead_email"],))
        lead = db.q1("SELECT first_name, last_name, company FROM leads WHERE email=? ORDER BY id DESC LIMIT 1",
                     (r["lead_email"],)) or {}
        item = {"email": r["lead_email"], "last_at": r["last_at"], "unread": r["unread"],
                "name": ((lead.get("first_name") or "") + " " + (lead.get("last_name") or "")).strip(),
                "company": lead.get("company") or "",
                "subject": (last_in or {}).get("subject", ""),
                "snippet": engine.new_text((last_in or {}).get("body", ""))[:160],
                "kind": (last_in or {}).get("kind", ""),
                "interest": (cl or {}).get("interest", ""), "campaign": (cl or {}).get("campaign", "")}
        if flt == "unread" and not item["unread"]:
            continue
        if flt == "interested" and item["interest"] not in ("interested", "meeting"):
            continue
        if flt == "auto" and item["kind"] != "auto":
            continue
        if flt == "all" and item["kind"] == "auto":
            continue
        out.append(item)
    return {"threads": out}


@route("GET", "/api/inbox/thread")
def api_inbox_thread(req):
    email_addr = (req.query.get("email") or "").lower()
    msgs = db.q("SELECT m.*, a.email AS account_email FROM messages m LEFT JOIN accounts a ON a.id=m.account_id "
                "WHERE m.lead_email=? ORDER BY m.created_at", (email_addr,))
    for m in msgs:
        m["new_text"] = engine.new_text(m["body"]) if m["direction"] == "in" else m["body"]
    db.run("UPDATE messages SET is_read=1 WHERE lead_email=? AND direction='in'", (email_addr,))
    lead = db.q1("SELECT * FROM leads WHERE email=? ORDER BY id DESC LIMIT 1", (email_addr,)) or {}
    if lead:
        lead["custom"] = db.jload(lead.get("custom"), {})
    cl = db.q1("SELECT cl.*, c.name AS campaign FROM campaign_leads cl LEFT JOIN campaigns c ON c.id=cl.campaign_id "
               "WHERE cl.email=? ORDER BY COALESCE(cl.replied_at, cl.last_sent_at) DESC LIMIT 1", (email_addr,))
    return {"email": email_addr, "messages": msgs, "lead": lead, "campaign_lead": cl,
            "suppressed": bool(db.q1("SELECT 1 AS x FROM suppressions WHERE email=?", (email_addr,)))}


@route("POST", "/api/inbox/reply")
def api_inbox_reply(req):
    email_addr = req.need("email")
    text = req.need("body", "your reply")
    try:
        engine.send_manual_reply(email_addr, text)
    except ValueError as e:
        raise ApiError(str(e))
    return api_inbox_thread(Req({}, {"email": email_addr}))


@route("POST", "/api/inbox/interest")
def api_inbox_interest(req):
    email_addr = req.need("email").lower()
    interest = req.get("interest") or ""
    if interest not in ("", "interested", "meeting", "later", "not_interested", "wrong_person"):
        raise ApiError("Unknown label")
    db.run("UPDATE campaign_leads SET interest=? WHERE email=?", (interest, email_addr))
    return {"ok": True}


@route("POST", "/api/inbox/refresh")
def api_inbox_refresh(req):
    engine.check_now.set()
    return {"ok": True}


@route("POST", "/api/inbox/unsubscribe")
def api_inbox_unsub(req):
    email_addr = req.need("email").lower()
    engine.suppress(email_addr, "manual")
    db.run("UPDATE campaign_leads SET status='unsubscribed', next_send_at=0 WHERE email=? AND status IN ('pending','active')",
           (email_addr,))
    return {"ok": True}


# ======================================================================= HTTP plumbing

class Handler(BaseHTTPRequestHandler):
    server_version = "CampaignStudio/1.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # keep quiet
        pass

    def _send(self, status, body, ctype):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, obj, status=200):
        self._send(status, json.dumps(obj, default=str).encode("utf-8"), "application/json; charset=utf-8")

    def do_GET(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def do_PUT(self):
        self._dispatch("PUT")

    def do_DELETE(self):
        self._dispatch("DELETE")

    def _dispatch(self, method):
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0].strip("[]").lower()
        if host not in ("127.0.0.1", "localhost"):
            return self._send(403, b"Forbidden", "text/plain")
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if 0 < length <= 60 * 1024 * 1024 else b""
        if path.startswith("/api/"):
            if path.startswith("/api/ext/"):
                if not ext_key_ok(self.headers.get("X-Ext-Key")):
                    return self._json({"error": "Not paired. Copy the pairing code from Campaign Studio (Find leads → Extension setup)."}, 401)
            elif path != "/api/ping" and self.headers.get("X-App-Token") != TOKEN:
                return self._json({"error": "Please close this window and open Campaign Studio again."}, 403)
            try:
                body = json.loads(raw.decode("utf-8")) if raw else {}
            except ValueError:
                return self._json({"error": "Bad request"}, 400)
            query = {k: v[0] for k, v in urllib.parse.parse_qs(parsed.query).items()}
            for m, rx, fn in ROUTES:
                if m != method:
                    continue
                mt = rx.match(path)
                if not mt:
                    continue
                try:
                    result = fn(Req(body, query), *mt.groups())
                except ApiError as e:
                    return self._json({"error": e.msg}, e.status)
                except Exception as e:  # noqa: BLE001
                    log.exception("API error on %s %s", method, path)
                    return self._json({"error": "Something went wrong: %s" % e}, 500)
                return self._json(result if result is not None else {"ok": True})
            return self._json({"error": "Not found"}, 404)
        if method != "GET":
            return self._send(404, b"Not found", "text/plain")
        rel = "index.html" if path in ("/", "/index.html") else path.lstrip("/")
        full = os.path.normpath(os.path.join(WEB_DIR, rel))
        if not full.startswith(WEB_DIR + os.sep) or not os.path.isfile(full):
            return self._send(404, b"Not found", "text/plain")
        with open(full, "rb") as f:
            data = f.read()
        if rel == "index.html":
            data = data.replace(b"__APP_TOKEN__", TOKEN.encode())
            # the program files changed after this copy started (an update): the page asks for a restart
            data = data.replace(b"__APP_STALE__", b"1" if _code_stamp() > CODE_STAMP + 1 else b"0")
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "image/svg+xml"):
            ctype += "; charset=utf-8"
        self._send(200, data, ctype)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False

    def handle_error(self, request, client_address):
        log.exception("connection error")


def make_server(port):
    global SERVER
    mimetypes.add_type("application/javascript", ".js")
    mimetypes.add_type("text/css", ".css")
    SERVER = Server(("127.0.0.1", port), Handler)
    # after an update, refresh the extension folder Chrome loads from (the user then clicks reload in chrome://extensions)
    try:
        if os.path.isdir(extension_folder(create=False)):
            extension_folder()
    except Exception:  # noqa: BLE001
        log.exception("couldn't refresh the extension folder")
    return SERVER
