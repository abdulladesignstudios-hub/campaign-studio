"""Background workers: the sender (runs campaigns) and the reply checker (reads your inbox)."""
import email
import logging
import random
import re
import json
import os
import smtplib
import socket
import subprocess
import threading
import time
from email import policy
from email.utils import parseaddr

import db
import mailer

log = logging.getLogger("engine")

wake = threading.Event()        # set to run the sender right away
check_now = threading.Event()   # set to check inboxes right away
_stop = threading.Event()
_send_lock = threading.Lock()

MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]


def qmarks(items):
    return ",".join("?" * len(items)) or "NULL"


# ---------------------------------------------------------------- limits & schedule

STARTED_AT = time.time()
INBOX_FRESH = 600       # an account only sends if its inbox was looked at in the last 10 minutes, since the app started
FOLLOWUP_FRESH = 90     # a follow-up needs a successful look in the last 90 seconds (so nobody who replied gets one)


def inbox_fresh(acct, secs, ok_only=False):
    t = acct.get("last_checked_at") or 0
    if t < STARTED_AT or t < time.time() - secs:
        return False
    return not (ok_only and acct.get("imap_error"))


def account_age_days(acct):
    created = acct.get("created_at") or time.time()
    return max(0, int(round((db.local_midnight() - db.local_midnight(created)) / 86400)))


def effective_limit(acct):
    limit = int(acct.get("daily_limit") or 0)
    if acct.get("ramp_enabled"):
        ramp = int(acct.get("ramp_start") or 0) + int(acct.get("ramp_step") or 0) * account_age_days(acct)
        limit = min(limit, max(1, ramp))
    return limit


def sent_today_account(account_id):
    return db.val("SELECT COUNT(*) FROM messages WHERE direction='out' AND account_id=? AND kind IN ('campaign','manual') "
                  "AND created_at>=?", (account_id, db.local_midnight()), 0)


def sent_today_campaign(campaign_id):
    return db.val("SELECT COUNT(*) FROM messages WHERE direction='out' AND campaign_id=? AND kind='campaign' "
                  "AND created_at>=?", (campaign_id, db.local_midnight()), 0)


def in_window(camp, ts=None):
    lt = time.localtime(ts or time.time())
    days = db.jload(camp.get("days"), [0, 1, 2, 3, 4])
    if lt.tm_wday not in days:
        return False
    hm = "%02d:%02d" % (lt.tm_hour, lt.tm_min)
    start, end = camp.get("start_time") or "00:00", camp.get("end_time") or "23:59"
    if start <= end:
        return start <= hm < end
    return hm >= start or hm < end


def next_window_start(camp):
    days = db.jload(camp.get("days"), [0, 1, 2, 3, 4])
    if not days:
        return None
    try:
        sh, sm = [int(x) for x in (camp.get("start_time") or "09:00").split(":")]
    except ValueError:
        sh, sm = 9, 0
    base = db.local_midnight()
    now = time.time()
    for i in range(0, 9):
        lt = time.localtime(base + i * 86400 + 3 * 3600)
        if lt.tm_wday not in days:
            continue
        cand = time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, sh, sm, 0, 0, 0, -1))
        if cand > now:
            return cand
    return None


def fmt_when(ts):
    if not ts:
        return ""
    lt = time.localtime(ts)
    today = time.localtime()
    hm = time.strftime("%H:%M", lt)
    if lt.tm_yday == today.tm_yday and lt.tm_year == today.tm_year:
        return "today at " + hm
    if ts - db.local_midnight() < 2 * 86400:
        return "tomorrow at " + hm
    return "%s %d %s at %s" % (DAY_NAMES[lt.tm_wday], lt.tm_mday, MONTHS[lt.tm_mon - 1], hm)


def followup_owner_ids(camp):
    """Accounts that keep their own follow-ups: still in the campaign and not paused by you (a broken or resting
    account's follow-ups wait for it, instead of arriving as a "Re:" from someone the lead never heard from)."""
    ids = [int(i) for i in db.jload(camp.get("account_ids"), [])]
    if not ids:
        return []
    return [r["id"] for r in db.q("SELECT id FROM accounts WHERE id IN (%s) AND paused=0" % qmarks(ids), ids)]


def usable_accounts(camp):
    ids = [int(i) for i in db.jload(camp.get("account_ids"), [])]
    if not ids:
        return []
    return db.q("SELECT * FROM accounts WHERE id IN (%s) AND status='ok' AND paused=0" % qmarks(ids), ids)


# ---------------------------------------------------------------- leads

def sync_leads(camp):
    """Add any leads from the campaign's lists that are not in the campaign yet."""
    list_ids = [int(i) for i in db.jload(camp.get("list_ids"), [])]
    if not list_ids:
        db.run("DELETE FROM campaign_leads WHERE campaign_id=? AND status='pending'", (camp["id"],))
        return
    marks = qmarks(list_ids)
    db.run("INSERT OR IGNORE INTO campaign_leads(campaign_id, lead_id, email, status, next_send_at) "
           "SELECT ?, MIN(id), email, 'pending', 0 FROM leads WHERE list_id IN (%s) GROUP BY email" % marks,
           [camp["id"]] + list_ids)
    db.run("DELETE FROM campaign_leads WHERE campaign_id=? AND status='pending' AND "
           "(lead_id IS NULL OR lead_id NOT IN (SELECT id FROM leads WHERE list_id IN (%s)))" % marks,
           [camp["id"]] + list_ids)


def suppressed(email_addr):
    return db.q1("SELECT * FROM suppressions WHERE email=?", (email_addr.lower(),))


def suppress(email_addr, reason):
    db.run("INSERT OR IGNORE INTO suppressions(email, reason, created_at) VALUES(?,?,?)",
           (email_addr.lower(), reason, time.time()))


FREE_DOMAINS = re.compile(r"^(gmail|googlemail|yahoo|ymail|rocketmail|hotmail|outlook|live|msn|icloud|me|mac|aol|"
                          r"proton|protonmail|pm|gmx|zoho|zohomail|yandex|mail|inbox|qq|163|126|tutanota|tuta|fastmail|"
                          r"hey|rediffmail|web|t-online|orange|free|libero|seznam)\.", re.I)
NOREPLY = re.compile(r"^(no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer-daemon|postmaster)([+@])", re.I)


def domain_of(addr):
    return (addr or "").rsplit("@", 1)[-1].lower() if "@" in (addr or "") else ""


def company_domain(addr):
    """The company part of an address, or '' for free providers like gmail.com (those aren't one company)."""
    d = domain_of(addr)
    return "" if not d or FREE_DOMAINS.match(d) else d


TYPO_DOMAINS = {
    "gmial.com": "gmail.com", "gmai.com": "gmail.com", "gamil.com": "gmail.com", "gnail.com": "gmail.com",
    "gmail.co": "gmail.com", "gmail.cm": "gmail.com", "gmail.con": "gmail.com", "gmaill.com": "gmail.com",
    "gmal.com": "gmail.com", "gmail.om": "gmail.com", "gmail.comm": "gmail.com", "gmali.com": "gmail.com",
    "hotmial.com": "hotmail.com", "hotmai.com": "hotmail.com", "hotmail.co": "hotmail.com", "hotmail.con": "hotmail.com",
    "hotmal.com": "hotmail.com", "yaho.com": "yahoo.com", "yahooo.com": "yahoo.com", "yahoo.co": "yahoo.com",
    "yahoo.con": "yahoo.com", "outlok.com": "outlook.com", "outlook.co": "outlook.com", "outlook.con": "outlook.com",
    "iclod.com": "icloud.com", "icloud.co": "icloud.com", "icoud.com": "icloud.com",
}
_domain_cache = {}
DOMAIN_CHECK = True   # tests switch this off


def _nslookup(domain, rtype):
    try:
        flags = 0x08000000 if os.name == "nt" else 0  # CREATE_NO_WINDOW
        out = subprocess.run(["nslookup", "-type=" + rtype, domain], capture_output=True, text=True, timeout=12,
                             creationflags=flags)
        return (out.stdout or "") + (out.stderr or "")
    except Exception:  # noqa: BLE001  (nslookup missing, timeout...)
        return None


def domain_ok(domain):
    """True if the domain can receive email, False if it definitely can't, None if we couldn't tell."""
    domain = (domain or "").lower().strip(".")
    if not domain or not DOMAIN_CHECK:
        return None
    if domain in _domain_cache:
        return _domain_cache[domain]
    row = db.q1("SELECT ok, checked_at FROM domain_checks WHERE domain=?", (domain,))
    if row and time.time() - (row["checked_at"] or 0) < 30 * 86400:
        _domain_cache[domain] = bool(row["ok"])
        return _domain_cache[domain]
    result = None
    out = _nslookup(domain, "mx")
    if out is not None:
        low = out.lower()
        if "mail exchanger" in low:
            result = True
        elif "non-existent domain" in low or "nxdomain" in low:
            result = False
    if result is None and out is not None:
        try:  # no MX record: a domain with a normal address can still receive mail
            socket.getaddrinfo(domain, 25)
            result = True
        except Exception:  # noqa: BLE001
            result = None   # not sure (maybe offline) -> don't block anyone
    if result is not None:
        _domain_cache[domain] = result
        db.run("INSERT OR REPLACE INTO domain_checks(domain, ok, checked_at) VALUES(?,?,?)",
               (domain, 1 if result else 0, time.time()))
    return result


def skip_reason(camp, cl):
    """Why this lead should not get an email right now, or None if it's fine to send."""
    addr = cl["email"].lower()
    sup = suppressed(addr)
    if sup:
        return ("bounced" if sup["reason"] == "bounce" else "skipped"), "On your do-not-contact list"
    if NOREPLY.match(addr):
        return "skipped", "This is a no-reply address, nobody reads it"
    if db.q1("SELECT id FROM accounts WHERE lower(email)=?", (addr,)):
        return "skipped", "This is one of your own sending accounts"
    if cl["status"] == "pending":
        dom_all = domain_of(addr)
        if dom_all in TYPO_DOMAINS:
            return "skipped", "Looks like a typo in the address (did you mean @%s?)" % TYPO_DOMAINS[dom_all]
        import verify  # (here: verify imports this module)
        verdict, why = verify.check(addr)
        if verdict == "bad":
            return "skipped", why
        if cl["lead_id"] and not db.q1("SELECT id FROM leads WHERE id=?", (cl["lead_id"],)):
            return "skipped", "Lead was deleted"
        if db.get_setting("skip_contacted", "1") == "1":
            other = db.q1("SELECT c.name FROM campaign_leads cl JOIN campaigns c ON c.id=cl.campaign_id "
                          "WHERE cl.email=? AND cl.campaign_id<>? AND (cl.last_sent_at IS NOT NULL OR cl.status='active') "
                          "LIMIT 1", (addr, camp["id"]))
            if other:
                return "skipped", "Already emailed in campaign \"%s\"" % other["name"]
    dom = company_domain(addr)
    if dom and camp.get("stop_on_reply") and db.get_setting("company_stop", "1") == "1":
        if db.q1("SELECT id FROM campaign_leads WHERE campaign_id=? AND email<>? AND status IN ('replied','unsubscribed') "
                 "AND email LIKE ? LIMIT 1", (camp["id"], addr, "%@" + dom)):
            return "skipped", "Someone else at %s already replied" % dom
    return None


def _followup_queries(cid, acct, usable_ids, now):
    return [
        # 1) follow-ups that are due and belong to this account
        ("SELECT * FROM campaign_leads WHERE campaign_id=? AND status='active' AND account_id=? AND next_send_at<=? "
         "ORDER BY next_send_at LIMIT 1", (cid, acct["id"], now)),
        # 2) follow-ups whose original account is no longer available
        ("SELECT * FROM campaign_leads WHERE campaign_id=? AND status='active' AND next_send_at<=? "
         "AND (account_id IS NULL OR account_id NOT IN (%s)) ORDER BY next_send_at LIMIT 1" % qmarks(usable_ids),
         [cid, now] + list(usable_ids)),
    ]


def followup_due(camp, acct, usable_ids, now):
    return any(db.q1(sql, args) for sql, args in _followup_queries(camp["id"], acct, usable_ids, now))


def pick_lead(camp, acct, usable_ids, now, followups=True):
    cid = camp["id"]
    queries = (_followup_queries(cid, acct, usable_ids, now) if followups else []) + [
        # 3) brand new leads
        ("SELECT * FROM campaign_leads WHERE campaign_id=? AND status='pending' AND COALESCE(next_send_at,0)<=? "
         "ORDER BY id LIMIT 1", (cid, now)),
    ]
    for sql, args in queries:
        for _ in range(200):
            cl = db.q1(sql, args)
            if not cl:
                break
            why = skip_reason(camp, cl)
            if not why:
                return cl
            db.run("UPDATE campaign_leads SET status=?, error=?, next_send_at=0 WHERE id=?", (why[0], why[1], cl["id"]))
    return None


BOUNCE_MIN, BOUNCE_RATE = 20, 0.08

# A real bounce: the address doesn't exist. A block: the address is fine, but Gmail (or the other side) refused to
# carry the email because it looked like spam. Blocks must never put a good address on the do-not-contact list.
REAL_BOUNCE = re.compile(r"\b5\.1\.\d+\b|address not found|does ?n[o']t exist|user unknown|unknown user|no such user|"
                         r"mailbox (is )?(unavailable|not found|disabled)|invalid recipient|recipient address rejected|"
                         r"account (has been )?disabled", re.I)
SENDER_BLOCKED = re.compile(r"\*\*\s*message blocked\s*\*\*|has been blocked|support\.google\.com/mail/answer/69585|"
                            r"unsolicited|block ?list|blacklist|\b5\.7\.(1|26|28|350|708)\b.{0,200}(spam|policy|reputation|"
                            r"rejected|blocked)", re.I | re.S)
REST_HOURS = 24


def is_blocked_notice(text):
    return bool(SENDER_BLOCKED.search(text or "")) and not REAL_BOUNCE.search(text or "")


def rest_account(acct_id, hours=REST_HOURS):
    """Gmail blocked an email from this account: give it a rest so it doesn't get blocked for longer."""
    until = time.time() + hours * 3600
    db.run("UPDATE accounts SET next_send_at=MAX(COALESCE(next_send_at,0), ?), last_error=? WHERE id=?",
           (until, "Gmail blocked some emails from going out because it thought they looked like spam (the addresses "
                   "are fine). This account rests until %s, then continues. To avoid it: lower this account's daily "
                   "limit for a week or two, or spread the campaign over more accounts." % fmt_when(until), acct_id))


def undo_blocked_send(out, retry_at=0):
    """An email that Gmail blocked never reached the person: count it as not sent so they get it again later."""
    if not out or out["kind"] != "campaign":
        return
    db.run("UPDATE messages SET kind='blocked' WHERE id=?", (out["id"],))
    cl = db.q1("SELECT * FROM campaign_leads WHERE id=?", (out["campaign_lead_id"],))
    step = int(out["step"] or 0)
    if not cl or int(cl["next_step"] or 0) != step + 1 or cl["status"] not in ("active", "completed", "bounced"):
        return   # the lead moved on (or replied) since: leave it alone
    note = "Gmail blocked this email from going out (the address is fine). It will be sent again."
    prev = db.q1("SELECT * FROM messages WHERE campaign_lead_id=? AND direction='out' AND kind='campaign' AND step<? "
                 "ORDER BY step DESC, id DESC LIMIT 1", (cl["id"], step))
    if step == 0 or not prev:
        db.run("UPDATE campaign_leads SET status='pending', next_step=0, next_send_at=?, thread_subject='', "
               "last_message_id='', refs='', last_sent_at=NULL, error=? WHERE id=?", (retry_at, note, cl["id"]))
    else:
        refs = (cl.get("refs") or "").split()
        if refs and out.get("in_reply_to") and refs[-1] == out["in_reply_to"]:
            refs = refs[:-1]
        db.run("UPDATE campaign_leads SET status='active', next_step=?, next_send_at=?, last_message_id=?, refs=?, "
               "last_sent_at=?, error=? WHERE id=?",
               (step, retry_at, prev["message_id"], " ".join(refs), prev["created_at"], note, cl["id"]))
    log.warning("Gmail blocked the email to %s (step %d); it will be sent again", out["lead_email"], step + 1)


def repair_blocked():
    """Older versions counted Gmail's "Message blocked" notices as bounces and put good addresses on the
    do-not-contact list. Fix those once at start."""
    for m in db.q("SELECT * FROM messages WHERE direction='in' AND kind='bounce'"):
        if not is_blocked_notice(m["body"]):
            continue
        try:
            db.run("UPDATE messages SET kind='blocked' WHERE id=?", (m["id"],))
            out = db.q1("SELECT * FROM messages WHERE direction='out' AND lead_email=? AND kind='campaign' AND "
                        "created_at<=? ORDER BY created_at DESC LIMIT 1", (m["lead_email"], m["created_at"]))
            undo_blocked_send(out, 0)
            if not db.q1("SELECT id FROM messages WHERE direction='in' AND kind='bounce' AND lead_email=?", (m["lead_email"],)):
                db.run("DELETE FROM suppressions WHERE email=? AND reason='bounce'", (m["lead_email"],))
        except Exception:  # noqa: BLE001
            log.exception("could not repair blocked notice %s", m["id"])


def bounce_counts(cid):
    attempted = db.val("SELECT COUNT(*) FROM campaign_leads WHERE campaign_id=? AND (last_sent_at IS NOT NULL OR "
                       "(status='bounced' AND error LIKE 'Address rejected%'))", (cid,), 0)
    bounced = db.val("SELECT COUNT(*) FROM campaign_leads WHERE campaign_id=? AND status='bounced' AND "
                     "(last_sent_at IS NOT NULL OR error LIKE 'Address rejected%')", (cid,), 0)
    return attempted, bounced


def bounce_counts_json(cid):
    return json.dumps(list(bounce_counts(cid)))


def check_bounce_rate(camp):
    """Pause a campaign whose emails bounce a lot. Too many bounces get email accounts blocked."""
    if not camp or camp["status"] != "active":
        return False
    attempted, bounced = bounce_counts(camp["id"])
    base = db.jload(camp.get("bounce_base"), [0, 0]) or [0, 0]
    a, b = attempted - int(base[0]), bounced - int(base[1])
    if a >= BOUNCE_MIN and b / float(a) > BOUNCE_RATE:
        reason = ("Paused automatically: %d of the last %d emails bounced (%d%%). That many bounces can get your email "
                  "account blocked. Remove old or made-up addresses from the list, then press Resume."
                  % (b, a, round(100.0 * b / a)))
        db.run("UPDATE campaigns SET status='paused', pause_reason=? WHERE id=? AND status='active'", (reason, camp["id"]))
        return True
    return False


def maybe_complete(camp):
    left = db.val("SELECT COUNT(*) FROM campaign_leads WHERE campaign_id=? AND status IN ('pending','active')",
                  (camp["id"],), 0)
    total = db.val("SELECT COUNT(*) FROM campaign_leads WHERE campaign_id=?", (camp["id"],), 0)
    if total and not left:
        db.run("UPDATE campaigns SET status='completed' WHERE id=? AND status='active'", (camp["id"],))
        return True
    return False


# ---------------------------------------------------------------- sending

def step_versions(step):
    """[(subject, body), ...]: version A is the step itself, B/C come from its 'variants'."""
    extra = step.get("variants") or []
    if isinstance(extra, str):
        extra = db.jload(extra, [])
    out = [(step.get("subject") or "", step.get("body") or "")]
    for v in extra[:3]:
        if isinstance(v, dict) and (v.get("body") or "").strip():
            out.append((v.get("subject") or "", v.get("body") or ""))
    return out


def pick_variant(cl, step_index, n):
    """Spread leads evenly over the versions (A, B, A, B...), the same answer every time for a lead."""
    return (int(cl.get("id") or 0) + step_index) % n if n > 1 else 0


def build_for_lead(camp, acct, cl, step_index, steps, settings, subject_override=None, body_override=None, variant=None):
    step = steps[step_index]
    lead = db.q1("SELECT * FROM leads WHERE id=?", (cl.get("lead_id"),)) if cl.get("lead_id") else None
    lead = lead or {"email": cl["email"]}
    variables = mailer.lead_vars(lead, acct)
    versions = step_versions(step)
    if variant is None:
        variant = pick_variant(cl, step_index, len(versions))
    variant = max(0, min(int(variant), len(versions) - 1))
    v_subject, v_body = versions[variant]
    subj_tpl = v_subject if subject_override is None else subject_override
    body_tpl = v_body if body_override is None else body_override
    thread_subject = cl.get("thread_subject") or ""
    in_reply_to, refs = "", ""
    if step_index > 0 and not (subj_tpl or "").strip():
        if thread_subject:
            subject = thread_subject if thread_subject.lower().startswith("re:") else "Re: " + thread_subject
            in_reply_to, refs = cl.get("last_message_id") or "", cl.get("refs") or ""
        else:
            first = steps[0]["subject"] if steps else ""
            subject = "Re: " + mailer.render(first, variables)
    else:
        subject = mailer.render(subj_tpl, variables) or "(no subject)"
    body = mailer.compose_body(mailer.render(body_tpl, variables), acct, settings)
    return subject, body, in_reply_to, refs, variant


def send_step(camp, acct, cl, steps):
    idx = int(cl["next_step"] or 0)
    if idx >= len(steps):
        db.run("UPDATE campaign_leads SET status='completed', next_send_at=0 WHERE id=?", (cl["id"],))
        return
    settings = db.all_settings()
    subject, body, in_reply_to, refs, variant = build_for_lead(camp, acct, cl, idx, steps, settings)
    msg, mid = mailer.build_message(acct, cl["email"], subject, body, in_reply_to, refs)
    now = time.time()
    # write the email down as "sending" first: if the app stops between Gmail taking it and us recording it,
    # recover() counts it as sent instead of sending the same email again
    pending = db.run("INSERT INTO messages(campaign_id, campaign_lead_id, account_id, direction, lead_email, from_addr, to_addr, "
                     "step, subject, body, message_id, in_reply_to, kind, is_read, created_at, variant) "
                     "VALUES(?,?,?,'out',?,?,?,?,?,?,?,?,'sending',1,?,?)",
                     (camp["id"], cl["id"], acct["id"], cl["email"], acct["email"], cl["email"], idx, subject, body, mid,
                      in_reply_to, now, variant))
    sent = False
    try:
        mailer.send(acct, msg, cl["email"])
        sent = True
    except smtplib.SMTPRecipientsRefused as e:
        reason = "; ".join("%s %s" % (v[0], v[1].decode("utf-8", "replace") if isinstance(v[1], bytes) else v[1])
                           for v in e.recipients.values())[:300]
        if is_blocked_notice(reason):
            rest_account(acct["id"])
            return
        db.run("UPDATE campaign_leads SET status='bounced', error=? WHERE id=?", ("Address rejected: " + reason, cl["id"]))
        suppress(cl["email"], "bounce")
        _space_account(acct, short=True)
        return
    except smtplib.SMTPAuthenticationError as e:
        db.run("UPDATE accounts SET status='error', last_error=? WHERE id=?",
               (mailer.friendly_error(e, acct.get("provider")), acct["id"]))
        return
    except smtplib.SMTPResponseException as e:
        text = str(e)
        if is_blocked_notice(text):
            rest_account(acct["id"])
        elif "daily user sending" in text.lower() or "5.4.5" in text or "quota" in text.lower():
            tomorrow = db.local_midnight() + 86400 + 3600
            db.run("UPDATE accounts SET next_send_at=?, last_error=? WHERE id=?",
                   (tomorrow, mailer.friendly_error(e, acct.get("provider")), acct["id"]))
        elif 500 <= int(e.smtp_code or 0) < 600:
            db.run("UPDATE campaign_leads SET status='failed', error=? WHERE id=?", (text[:300], cl["id"]))
            _space_account(acct, short=True)
        else:
            db.run("UPDATE accounts SET next_send_at=?, last_error=? WHERE id=?",
                   (now + 300, mailer.friendly_error(e, acct.get("provider")), acct["id"]))
        return
    except Exception as e:  # network problems etc. -> try again in 5 minutes
        log.warning("send failed for %s: %s", cl["email"], e)
        db.run("UPDATE accounts SET next_send_at=?, last_error=? WHERE id=?",
               (now + 300, mailer.friendly_error(e, acct.get("provider")), acct["id"]))
        return
    finally:
        if not sent:  # it didn't go out: forget it
            db.run("DELETE FROM messages WHERE id=? AND kind='sending'", (pending,))

    _record_sent(camp["id"], acct, cl, steps, idx, subject, mid, in_reply_to, refs, now)
    db.run("UPDATE messages SET kind='campaign' WHERE id=?", (pending,))
    db.run("UPDATE accounts SET last_error='' WHERE id=?", (acct["id"],))
    _space_account(acct)


def _record_sent(campaign_id, acct, cl, steps, idx, subject, mid, in_reply_to, refs, now):
    """Move the lead on to its next step after an email went out."""
    nxt = idx + 1
    if nxt < len(steps):
        status, next_at = "active", now + max(0, int(steps[nxt]["delay_days"] or 0)) * 86400
    else:
        status, next_at = "completed", 0
    if in_reply_to:
        thread_subject, new_refs = cl.get("thread_subject") or subject, (refs + " " + in_reply_to).strip()
    else:
        thread_subject, new_refs = subject, ""
    db.run("UPDATE campaign_leads SET status=?, account_id=?, next_step=?, next_send_at=?, thread_subject=?, "
           "last_message_id=?, refs=?, last_sent_at=?, error='' WHERE id=? AND status IN ('pending','active')",
           (status, acct["id"], nxt, next_at, thread_subject, mid, new_refs, now, cl["id"]))
    db.run("UPDATE campaign_leads SET last_message_id=?, refs=?, last_sent_at=? WHERE id=? AND status NOT IN ('pending','active')",
           (mid, new_refs, now, cl["id"]))
    db.run("UPDATE campaigns SET last_sent_at=? WHERE id=?", (now, campaign_id))


def recover():
    """Emails that were going out when the app stopped or crashed. Gmail may already have sent them, so they count as
    sent and those leads move on: missing one follow-up is better than sending someone the same email twice."""
    for m in db.q("SELECT * FROM messages WHERE kind='sending' AND direction='out'"):
        try:
            cl = db.q1("SELECT * FROM campaign_leads WHERE id=?", (m["campaign_lead_id"],))
            if cl and cl["status"] in ("pending", "active") and int(cl["next_step"] or 0) == int(m["step"] or 0):
                steps = db.q("SELECT * FROM steps WHERE campaign_id=? ORDER BY position", (m["campaign_id"],))
                acct = db.q1("SELECT * FROM accounts WHERE id=?", (m["account_id"],)) or {"id": m["account_id"]}
                _record_sent(m["campaign_id"], acct, cl, steps, int(m["step"] or 0), m["subject"], m["message_id"],
                             m["in_reply_to"] or "", cl.get("refs") or "", m["created_at"])
            db.run("UPDATE messages SET kind='campaign' WHERE id=?", (m["id"],))
            log.warning("an email to %s was being sent when the app stopped; counted as sent", m["lead_email"])
        except Exception:  # noqa: BLE001
            log.exception("could not recover message %s", m["id"])


def _space_account(acct, short=False):
    lo, hi = float(acct.get("min_delay") or 1), float(acct.get("max_delay") or 1)
    if hi < lo:
        lo, hi = hi, lo
    wait = random.uniform(lo, hi) * 60
    if short:
        wait = min(wait, 60)
    db.run("UPDATE accounts SET next_send_at=? WHERE id=?", (time.time() + wait, acct["id"]))


def tick():
    recover()
    if db.get_setting("paused_all") == "1":
        return
    camps = db.q("SELECT * FROM campaigns WHERE status='active' ORDER BY last_sent_at ASC")
    for camp in camps:
        sync_leads(camp)
        steps = db.q("SELECT * FROM steps WHERE campaign_id=? ORDER BY position", (camp["id"],))
        if not steps or maybe_complete(camp):
            continue
        if not in_window(camp):
            continue
        if sent_today_campaign(camp["id"]) >= int(camp["daily_limit"] or 0):
            continue
        accts = usable_accounts(camp)
        usable_ids = followup_owner_ids(camp)
        random.shuffle(accts)
        for acct in accts:
            acct = db.q1("SELECT * FROM accounts WHERE id=?", (acct["id"],))
            now = time.time()
            if not acct or acct["status"] != "ok" or (acct["next_send_at"] or 0) > now:
                continue
            if sent_today_account(acct["id"]) >= effective_limit(acct):
                continue
            if not inbox_fresh(acct, INBOX_FRESH):
                check_now.set()   # e.g. the computer was off or asleep: read new replies first, then send
                continue
            followups_ok = inbox_fresh(acct, FOLLOWUP_FRESH, ok_only=True)
            if not followups_ok and followup_due(camp, acct, usable_ids, now):
                if not acct.get("imap_error"):
                    check_now.set()   # a follow-up is due: look for a reply first (takes a few seconds)
                    continue
                # the inbox can't be read, so nobody can tell who replied: follow-ups wait, first emails still go
            cl = pick_lead(camp, acct, usable_ids, now, followups=followups_ok)
            if not cl:
                continue
            with _send_lock:
                send_step(camp, acct, cl, steps)
            if check_bounce_rate(db.q1("SELECT * FROM campaigns WHERE id=?", (camp["id"],))):
                break
            if sent_today_campaign(camp["id"]) >= int(camp["daily_limit"] or 0):
                break
        maybe_complete(camp)


def campaign_hint(camp):
    """Plain-English explanation of what a campaign is doing right now."""
    st = camp["status"]
    if st == "draft":
        return {"text": "Not launched yet", "tone": "muted"}
    if st == "paused":
        if camp.get("pause_reason"):
            return {"text": camp["pause_reason"], "tone": "bad"}
        return {"text": "Paused. Press Resume to continue sending.", "tone": "warn"}
    pending = db.val("SELECT COUNT(*) FROM campaign_leads WHERE campaign_id=? AND status='pending'", (camp["id"],), 0)
    active = db.val("SELECT COUNT(*) FROM campaign_leads WHERE campaign_id=? AND status='active'", (camp["id"],), 0)
    if st == "completed" or (pending == 0 and active == 0):
        return {"text": "Finished: every lead went through the sequence.", "tone": "done"}
    if db.get_setting("paused_all") == "1":
        return {"text": "All sending is paused (switch at the top of the window).", "tone": "warn"}
    accts = usable_accounts(camp)
    if not accts:
        return {"text": "No working email account is selected. Check 'Email accounts'.", "tone": "bad"}
    if not in_window(camp):
        nxt = next_window_start(camp)
        return {"text": "Outside sending hours. Starts again %s." % fmt_when(nxt) if nxt
                else "No sending days selected.", "tone": "wait"}
    if sent_today_campaign(camp["id"]) >= int(camp["daily_limit"] or 0):
        return {"text": "Today's limit for this campaign is reached. Continues tomorrow.", "tone": "wait"}
    room = [a for a in accts if sent_today_account(a["id"]) < effective_limit(a)]
    if not room:
        return {"text": "Your email accounts reached today's limit. Continues tomorrow.", "tone": "wait"}
    now = time.time()
    if not any(inbox_fresh(a, INBOX_FRESH) for a in room):
        return {"text": "Checking your inbox for replies first, then sending.", "tone": "ok"}
    held = [a for a in accts if a.get("imap_error") and
            db.val("SELECT COUNT(*) FROM campaign_leads WHERE campaign_id=? AND status='active' AND account_id=? AND "
                   "next_send_at<=?", (camp["id"], a["id"], now), 0)]
    if held:
        return {"text": "Follow-ups from %s are on hold: Campaign Studio can't read that inbox, so it can't tell who "
                        "replied. Fix it in 'Email accounts'. First emails still go out." % held[0]["email"], "tone": "warn"}
    due = db.val("SELECT COUNT(*) FROM campaign_leads WHERE campaign_id=? AND status='active' AND next_send_at<=?",
                 (camp["id"], now), 0)
    if pending == 0 and due == 0:
        nxt = db.val("SELECT MIN(next_send_at) FROM campaign_leads WHERE campaign_id=? AND status='active'",
                     (camp["id"],), 0)
        return {"text": "Waiting for follow-ups. Next one is due %s." % fmt_when(nxt), "tone": "wait"}
    soonest = min((a["next_send_at"] or 0) for a in room)
    if soonest > now + 3600 and all((a.get("last_error") or "").startswith("Gmail blocked") for a in room
                                    if (a["next_send_at"] or 0) > now + 3600):
        return {"text": "Gmail blocked some emails, so sending rests until %s (the addresses are fine). "
                        "See 'Email accounts'." % fmt_when(soonest), "tone": "warn"}
    if soonest > now + 30:
        return {"text": "Sending. Next email around %s." % time.strftime("%H:%M", time.localtime(soonest)), "tone": "ok"}
    return {"text": "Sending now.", "tone": "ok"}


# ---------------------------------------------------------------- test emails & manual replies

def send_test(camp, steps, step_index, to_addr, subject_override=None, body_override=None, account_id=None, variant=0):
    acct = None
    if account_id:
        acct = db.q1("SELECT * FROM accounts WHERE id=?", (account_id,))
    if not acct:
        ids = db.jload(camp.get("account_ids"), [])
        if ids:
            acct = db.q1("SELECT * FROM accounts WHERE id IN (%s) ORDER BY id LIMIT 1" % qmarks(ids), ids)
    if not acct:
        acct = db.q1("SELECT * FROM accounts ORDER BY id LIMIT 1")
    if not acct:
        raise ValueError("Connect an email account first.")
    list_ids = db.jload(camp.get("list_ids"), [])
    lead = None
    if list_ids:
        lead = db.q1("SELECT * FROM leads WHERE list_id IN (%s) ORDER BY id LIMIT 1" % qmarks(list_ids), list_ids)
    fake_cl = {"email": to_addr or acct["email"], "lead_id": lead["id"] if lead else None}
    subject, body, _, _, _ = build_for_lead(camp, acct, fake_cl, step_index, steps, db.all_settings(),
                                            subject_override, body_override, variant=variant)
    msg, _ = mailer.build_message(acct, to_addr or acct["email"], "[Test] " + subject, body)
    try:
        mailer.send(acct, msg, to_addr or acct["email"])
    except Exception as e:  # noqa: BLE001
        raise ValueError(mailer.friendly_error(e, acct.get("provider")))
    return to_addr or acct["email"]


def send_manual_reply(lead_email, text):
    lead_email = lead_email.lower()
    last_in = db.q1("SELECT * FROM messages WHERE lead_email=? AND direction='in' ORDER BY created_at DESC LIMIT 1",
                    (lead_email,))
    last_any = db.q1("SELECT * FROM messages WHERE lead_email=? ORDER BY created_at DESC LIMIT 1", (lead_email,))
    ref = last_in or last_any
    acct = db.q1("SELECT * FROM accounts WHERE id=?", (ref["account_id"],)) if ref else None
    if not acct:
        acct = db.q1("SELECT * FROM accounts ORDER BY id LIMIT 1")
    if not acct:
        raise ValueError("Connect an email account first.")
    subject = (ref or {}).get("subject") or ""
    if not subject.lower().startswith("re:"):
        subject = "Re: " + subject
    in_reply_to = (ref or {}).get("message_id") or ""
    cl = db.q1("SELECT * FROM campaign_leads WHERE email=? ORDER BY last_sent_at DESC LIMIT 1", (lead_email,))
    refs = (cl or {}).get("refs") or ""
    if cl and cl.get("last_message_id") and cl["last_message_id"] not in refs:
        refs = (refs + " " + cl["last_message_id"]).strip()
    body = text.strip()
    sig = (acct.get("signature") or "").strip()
    if sig:
        body += "\n\n" + sig
    msg, mid = mailer.build_message(acct, lead_email, subject, body + "\n", in_reply_to, refs)
    try:
        mailer.send(acct, msg, lead_email)
    except Exception as e:  # noqa: BLE001
        raise ValueError(mailer.friendly_error(e, acct.get("provider")))
    db.run("INSERT INTO messages(campaign_id, campaign_lead_id, account_id, direction, lead_email, from_addr, to_addr, "
           "step, subject, body, message_id, in_reply_to, kind, is_read, created_at) "
           "VALUES(?,?,?,'out',?,?,?,NULL,?,?,?,?,'manual',1,?)",
           ((cl or {}).get("campaign_id"), (cl or {}).get("id"), acct["id"], lead_email, acct["email"], lead_email,
            subject, body, mid, in_reply_to, time.time()))
    return True


# ---------------------------------------------------------------- reply & bounce detection

AUTO_SUBJECT = re.compile(r"^\s*(auto(matic)?[ -]?(reply|response)|out of (the )?office|ooo\b|away from|"
                          r"abwesen|r[ée]ponse automatique|respuesta autom|risposta automatica)", re.I)
UNSUB = re.compile(r"\b(unsubscribe|remove me|take me off|opt[ -]?out|stop (emailing|e-mailing|sending|contacting)|"
                   r"(do not|don't|dont) (email|e-mail|contact|message) me)\b", re.I)
MSGID_RE = re.compile(r"<[^<>\s]+@[^<>\s]+>")
EMAIL_RE = re.compile(r"[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")


def html_to_text(s):
    s = re.sub(r"(?is)<(script|style|head).*?</\1>", "", s)
    s = re.sub(r"(?i)<br\s*/?>|</p>|</div>|</tr>|</li>|</h\d>", "\n", s)
    s = re.sub(r"(?s)<[^>]+>", "", s)
    import html as _html
    s = _html.unescape(s)
    s = re.sub(r"[ \t\r\f\v]+\n", "\n", s)
    return re.sub(r"\n{3,}", "\n\n", s).strip()


def extract_text(m):
    try:
        part = m.get_body(preferencelist=("plain", "html"))
    except Exception:  # noqa: BLE001
        part = None
    if part is None:
        return ""
    try:
        content = part.get_content()
    except Exception:  # noqa: BLE001
        payload = part.get_payload(decode=True) or b""
        content = payload.decode("utf-8", "replace")
    if not isinstance(content, str):
        content = str(content)
    if part.get_content_type() == "text/html":
        content = html_to_text(content)
    return content.replace("\r\n", "\n").strip()[:20000]


def new_text(body):
    """The part of a reply the person actually wrote (without the quoted older email)."""
    t = body or ""
    cut = len(t)
    for pat in (r"(?ms)^\s*On\s.{0,300}?wrote:\s*$", r"(?m)^\s*-{2,}\s*Original Message", r"(?m)^\s*>",
                r"(?m)^\s*From:\s.+\n\s*(Sent|Date):", r"(?m)^_{10,}"):
        m = re.search(pat, t)
        if m:
            cut = min(cut, m.start())
    return t[:cut].strip()


def _is_auto(h):
    auto = str(h.get("Auto-Submitted", "") or "").strip().lower()
    if auto and auto != "no":
        return True
    if h.get("X-Autoreply") or h.get("X-Autorespond") or h.get("X-Autoresponse"):
        return True
    if str(h.get("Precedence", "") or "").strip().lower() == "auto_reply":
        return True
    return bool(AUTO_SUBJECT.search(str(h.get("Subject", "") or "")))


def _fetch(M, uid, what):
    typ, data = M.uid("FETCH", str(uid), "(%s)" % what)
    if typ != "OK" or not data:
        return b""
    for item in data:
        if isinstance(item, tuple) and len(item) > 1:
            return item[1]
    return b""


def _record_inbound(acct, h, raw_full, lead_email, campaign_id, campaign_lead_id, kind):
    m = email.message_from_bytes(raw_full, policy=policy.default)
    mid = str(m.get("Message-ID", "") or "").strip()
    if mid and db.q1("SELECT id FROM messages WHERE message_id=? AND direction='in'", (mid,)):
        return None
    body = extract_text(m)
    if kind == "reply" and UNSUB.search(new_text(body)):
        kind = "unsubscribe"
    db.run("INSERT INTO messages(campaign_id, campaign_lead_id, account_id, direction, lead_email, from_addr, to_addr, "
           "step, subject, body, message_id, in_reply_to, kind, is_read, created_at) "
           "VALUES(?,?,?,'in',?,?,?,NULL,?,?,?,?,?,?,?)",
           (campaign_id, campaign_lead_id, acct["id"], lead_email,
            parseaddr(str(m.get("From", "")))[1].lower(), acct["email"], str(m.get("Subject", "") or ""), body, mid,
            str(m.get("In-Reply-To", "") or ""), kind, 1 if kind in ("auto", "bounce", "blocked") else 0, time.time()))
    return kind


def _apply_reply(lead_email, kind):
    now = time.time()
    if kind == "unsubscribe":
        suppress(lead_email, "unsubscribed")
        db.run("UPDATE campaign_leads SET status='unsubscribed', replied_at=COALESCE(replied_at, ?), next_send_at=0 "
               "WHERE email=? AND status IN ('pending','active','completed','replied')", (now, lead_email))
    elif kind == "reply":
        db.run("UPDATE campaign_leads SET replied_at=COALESCE(replied_at, ?) WHERE email=? AND last_sent_at IS NOT NULL",
               (now, lead_email))
        db.run("UPDATE campaign_leads SET status='replied', next_send_at=0 WHERE email=? AND status IN ('pending','active','completed') "
               "AND campaign_id IN (SELECT id FROM campaigns WHERE stop_on_reply=1)", (lead_email,))
        db.run("UPDATE campaign_leads SET status='replied' WHERE email=? AND status='completed' AND last_sent_at IS NOT NULL",
               (lead_email,))
    if kind in ("reply", "unsubscribe") and db.get_setting("company_stop", "1") == "1":
        dom = company_domain(lead_email)
        if dom:
            like = "%@" + dom
            db.run("UPDATE campaign_leads SET status='skipped', error=?, next_send_at=0 WHERE email<>? AND email LIKE ? "
                   "AND status IN ('pending','active') AND campaign_id IN "
                   "(SELECT DISTINCT campaign_id FROM campaign_leads WHERE email=?) AND campaign_id IN "
                   "(SELECT id FROM campaigns WHERE stop_on_reply=1)",
                   ("Someone else at %s already replied" % dom, lead_email, like, lead_email))


def _notice_text(raw):
    """Readable text of a bounce notice (its parts may be base64 or quoted-printable)."""
    out = []
    try:
        m = email.message_from_bytes(raw, policy=policy.default)
        for part in m.walk():
            if part.is_multipart():
                continue
            try:
                c = part.get_content()
            except Exception:  # noqa: BLE001
                c = (part.get_payload(decode=True) or b"").decode("utf-8", "replace")
            if isinstance(c, str):
                out.append(c)
            elif isinstance(c, bytes):
                out.append(c.decode("utf-8", "replace"))
    except Exception:  # noqa: BLE001
        pass
    return "\n".join(out) or raw.decode("utf-8", "replace")


def process_uid(M, acct, uid):
    hdr_raw = _fetch(M, uid, "BODY.PEEK[HEADER.FIELDS (FROM SUBJECT MESSAGE-ID IN-REPLY-TO REFERENCES AUTO-SUBMITTED "
                             "X-AUTOREPLY X-AUTORESPOND X-AUTORESPONSE PRECEDENCE CONTENT-TYPE X-FAILED-RECIPIENTS)]")
    if not hdr_raw:
        return
    h = email.message_from_bytes(hdr_raw, policy=policy.compat32)
    from_addr = parseaddr(str(h.get("From", "")))[1].lower()
    ctype = str(h.get("Content-Type", "") or "").lower()
    if from_addr == acct["email"].lower():
        return
    # ---- bounces
    if from_addr.startswith(("mailer-daemon@", "postmaster@")) or "multipart/report" in ctype:
        raw = _fetch(M, uid, "BODY.PEEK[]")
        text = raw.decode("utf-8", "replace")
        cands = set()
        for v in (h.get_all("X-Failed-Recipients") or []):
            cands.update(e.lower() for e in EMAIL_RE.findall(str(v)))
        cands.update(e.lower() for e in re.findall(r"(?im)^(?:Final|Original)-Recipient:\s*rfc822;\s*<?([^\s>]+)", text))
        ids = MSGID_RE.findall(text)
        if ids:
            for row in db.q("SELECT DISTINCT lead_email FROM messages WHERE direction='out' AND message_id IN (%s)"
                            % qmarks(ids), ids):
                cands.add(row["lead_email"])
        blocked = is_blocked_notice(_notice_text(raw))
        for addr in cands:
            cl = db.q1("SELECT * FROM campaign_leads WHERE email=? AND last_sent_at IS NOT NULL ORDER BY last_sent_at DESC "
                       "LIMIT 1", (addr,))
            if not cl:
                continue
            if blocked:
                if _record_inbound(acct, h, raw, addr, cl["campaign_id"], cl["id"], "blocked"):
                    out = None
                    if ids:
                        out = db.q1("SELECT * FROM messages WHERE direction='out' AND lead_email=? AND message_id IN (%s) "
                                    "ORDER BY id DESC LIMIT 1" % qmarks(ids), [addr] + ids)
                    out = out or db.q1("SELECT * FROM messages WHERE direction='out' AND lead_email=? AND kind='campaign' "
                                       "ORDER BY id DESC LIMIT 1", (addr,))
                    undo_blocked_send(out, time.time() + REST_HOURS * 3600)
                    rest_account((out or {}).get("account_id") or acct["id"])
                continue
            if _record_inbound(acct, h, raw, addr, cl["campaign_id"], cl["id"], "bounce"):
                suppress(addr, "bounce")
                db.run("UPDATE campaign_leads SET status='bounced', error='Email bounced (address does not exist or "
                       "rejected the message)', next_send_at=0 WHERE email=? AND status IN ('pending','active','completed')",
                       (addr,))
                for c in db.q("SELECT * FROM campaigns WHERE status='active' AND id IN "
                              "(SELECT campaign_id FROM campaign_leads WHERE email=?)", (addr,)):
                    check_bounce_rate(c)
        return
    # ---- replies
    ids = MSGID_RE.findall(str(h.get("In-Reply-To", "") or "") + " " + str(h.get("References", "") or ""))
    matched = None
    if ids:
        matched = db.q1("SELECT * FROM messages WHERE direction='out' AND message_id IN (%s) ORDER BY id DESC LIMIT 1"
                        % qmarks(ids), ids)
    lead_email = matched["lead_email"] if matched else from_addr
    cl = db.q1("SELECT * FROM campaign_leads WHERE email=? AND last_sent_at IS NOT NULL ORDER BY last_sent_at DESC LIMIT 1",
               (lead_email,))
    subj = str(h.get("Subject", "") or "")
    if (not matched and not cl and company_domain(from_addr) and not NOREPLY.match(from_addr)
            and re.match(r"\s*(re|aw|sv|antw|fw|fwd)\s*:", subj, re.I) and db.get_setting("company_stop", "1") == "1"):
        # e.g. you emailed john@acme.com and mary@acme.com wrote back in a new email
        like = "%@" + company_domain(from_addr)
        cl = db.q1("SELECT * FROM campaign_leads WHERE email LIKE ? AND last_sent_at IS NOT NULL "
                   "ORDER BY last_sent_at DESC LIMIT 1", (like,))
        if cl:
            lead_email = cl["email"]
    if not matched and not cl:
        return
    raw = _fetch(M, uid, "BODY.PEEK[]")
    if not raw:
        return
    kind = "auto" if _is_auto(h) else "reply"
    kind = _record_inbound(acct, h, raw, lead_email, (cl or matched or {}).get("campaign_id"),
                           (cl or {}).get("id") or (matched or {}).get("campaign_lead_id"), kind)
    if kind in ("reply", "unsubscribe"):
        _apply_reply(lead_email, kind)


SPAM_NAMES = ("[Gmail]/Spam", "[Google Mail]/Spam", "Junk", "Spam", "Junk Email", "Junk E-mail", "INBOX.Spam", "INBOX.Junk")


ALL_NAMES = ("[Gmail]/All Mail", "[Google Mail]/All Mail", "Archive", "INBOX.Archive")
TRASH_NAMES = ("[Gmail]/Trash", "[Google Mail]/Trash", "[Gmail]/Bin", "[Google Mail]/Bin", "Trash", "Deleted Items",
               "Deleted Messages", "INBOX.Trash")


def find_extra_folders(M):
    """Where else a reply can be: Spam, archived (Gmail's All Mail) or deleted (Trash), e.g. read on your phone and
    archived while the computer was off."""
    try:
        typ, data = M.list()
    except Exception:  # noqa: BLE001
        return []
    found, names = {}, []
    for line in data or []:
        if not isinstance(line, bytes):
            continue
        text = line.decode("utf-8", "replace")
        m = re.match(r'\((?P<flags>[^)]*)\)\s+(?:"[^"]*"|NIL)\s+(?P<name>.+)$', text)
        if not m:
            continue
        name = m.group("name").strip()
        if name.startswith('"') and name.endswith('"'):
            name = name[1:-1].replace('\\"', '"')
        flags = m.group("flags").lower()
        if "\\noselect" in flags:
            continue
        for flag, role in (("\\junk", "spam"), ("\\all", "all"), ("\\archive", "archive"), ("\\trash", "trash")):
            if flag in flags:
                found.setdefault(role, name)
        names.append(name)
    for role, cands in (("spam", SPAM_NAMES), ("trash", TRASH_NAMES)):
        if role not in found:
            hit = next((n for c in cands for n in names if n.lower() == c.lower()), None)
            if hit:
                found[role] = hit
    if "all" not in found and "archive" not in found:
        hit = next((n for c in ALL_NAMES for n in names if n.lower() == c.lower()), None)
        if hit:
            found["all"] = hit
    return [found[r] for r in ("spam", "all", "archive", "trash") if r in found and found[r].upper() != "INBOX"]


def find_spam_folder(M):
    try:
        typ, data = M.list()
    except Exception:  # noqa: BLE001
        return None
    names = []
    for line in data or []:
        if not isinstance(line, bytes):
            continue
        text = line.decode("utf-8", "replace")
        m = re.match(r'\((?P<flags>[^)]*)\)\s+(?:"[^"]*"|NIL)\s+(?P<name>.+)$', text)
        if not m:
            continue
        name = m.group("name").strip()
        if name.startswith('"') and name.endswith('"'):
            name = name[1:-1].replace('\\"', '"')
        if "\\junk" in m.group("flags").lower():
            return name
        names.append(name)
    for cand in SPAM_NAMES:
        for n in names:
            if n.lower() == cand.lower():
                return n
    return None


def _scan_folder(M, acct, folder, state):
    """Look at new messages in one folder. state = (uidvalidity, last_uid); returns the new state."""
    box = "INBOX" if folder == "INBOX" else '"%s"' % folder.replace('"', '\\"')
    typ, _ = M.select(box, readonly=True)
    if typ != "OK":
        raise RuntimeError("Could not open the %s folder" % folder)
    uv_data = M.response("UIDVALIDITY")[1]
    uv = uv_data[0] if uv_data and uv_data[0] is not None else b""
    uv = uv.decode() if isinstance(uv, bytes) else str(uv)
    last_uid = int(state[1] or 0) if (state[0] or "") == uv else 0
    if last_uid:
        typ, data = M.uid("SEARCH", None, "UID %d:*" % (last_uid + 1))
    else:
        lt = time.localtime((acct["created_at"] or time.time()) - 2 * 86400)
        since = "%02d-%s-%d" % (lt.tm_mday, MONTHS[lt.tm_mon - 1], lt.tm_year)
        typ, data = M.uid("SEARCH", None, "SINCE", since)
    uids = sorted(int(x) for x in ((data or [b""])[0] or b"").split() if int(x) > last_uid)
    max_uid = last_uid
    for uid in uids[:400]:
        try:
            process_uid(M, acct, uid)
        except Exception:  # noqa: BLE001
            log.exception("could not process message %s in %s", uid, folder)
        max_uid = max(max_uid, uid)
    return uv, max_uid


def check_replies(acct):
    M = mailer.imap_connect(acct, mailer.account_password(acct))
    try:
        uv, max_uid = _scan_folder(M, acct, "INBOX", (acct["imap_uidvalidity"], acct["imap_last_uid"]))
        db.run("UPDATE accounts SET imap_uidvalidity=?, imap_last_uid=?, last_checked_at=?, imap_error='' WHERE id=?",
               (uv, max_uid, time.time(), acct["id"]))
        # replies that landed in Spam, or that you archived or deleted (e.g. on your phone), count too
        for folder in find_extra_folders(M):
            try:
                row = db.q1("SELECT * FROM imap_folders WHERE account_id=? AND folder=?", (acct["id"], folder)) or {}
                uv2, max2 = _scan_folder(M, acct, folder, (row.get("uidvalidity"), row.get("last_uid")))
                db.run("INSERT OR REPLACE INTO imap_folders(account_id, folder, uidvalidity, last_uid) VALUES(?,?,?,?)",
                       (acct["id"], folder, uv2, max2))
            except Exception as e:  # noqa: BLE001
                log.warning("%s folder check failed for %s: %s", folder, acct["email"], e)
    finally:
        try:
            M.logout()
        except Exception:  # noqa: BLE001
            pass


# ---------------------------------------------------------------- threads

def _sender_loop():
    while not _stop.is_set():
        try:
            tick()
        except Exception:  # noqa: BLE001
            log.exception("sender tick failed")
        wake.wait(timeout=15)
        wake.clear()


def _reply_loop():
    time.sleep(1)
    while not _stop.is_set():
        force = check_now.is_set()
        check_now.clear()
        for acct in db.q("SELECT * FROM accounts"):
            if not force and time.time() - (acct["last_checked_at"] or 0) < 180:
                continue
            try:
                check_replies(acct)
            except Exception as e:  # noqa: BLE001
                log.warning("inbox check failed for %s: %s", acct["email"], e)
                db.run("UPDATE accounts SET imap_error=?, last_checked_at=? WHERE id=?",
                       (mailer.friendly_error(e, acct.get("provider"), "imap"), time.time(), acct["id"]))
        check_now.wait(timeout=60)


def start():
    try:
        repair_blocked()
    except Exception:  # noqa: BLE001
        log.exception("repair_blocked failed")
    threading.Thread(target=_sender_loop, name="sender", daemon=True).start()
    threading.Thread(target=_reply_loop, name="replies", daemon=True).start()


def stop():
    _stop.set()
    wake.set()
    check_now.set()
