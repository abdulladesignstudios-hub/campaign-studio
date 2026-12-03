"""Numbers behind the Insights page, the A/B results and the live activity feed."""
import time

import db
import engine

DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]


def _pct(a, b, digits=1):
    return round(100.0 * a / b, digits) if b else 0


def reply_attribution(where="1=1", args=()):
    """For every lead that replied: which step and version (A/B) got the reply."""
    out = []
    for cl in db.q("SELECT id, campaign_id, replied_at, account_id FROM campaign_leads WHERE replied_at IS NOT NULL AND "
                   + where, args):
        m = db.q1("SELECT step, COALESCE(variant,0) AS variant, created_at FROM messages WHERE campaign_lead_id=? AND "
                  "direction='out' AND kind='campaign' AND created_at<=? ORDER BY created_at DESC LIMIT 1",
                  (cl["id"], cl["replied_at"] + 60))
        if m:
            out.append(dict(cl, step=m["step"] or 0, variant=m["variant"] or 0, sent_at=m["created_at"]))
    return out


def step_variant_stats(cid, steps):
    sent = {(r["step"], r["variant"]): r["n"] for r in db.q(
        "SELECT step, COALESCE(variant,0) AS variant, COUNT(*) AS n FROM messages WHERE campaign_id=? AND "
        "direction='out' AND kind='campaign' GROUP BY step, COALESCE(variant,0)", (cid,))}
    replies = {}
    for r in reply_attribution("campaign_id=?", (cid,)):
        replies[(r["step"], r["variant"])] = replies.get((r["step"], r["variant"]), 0) + 1
    out = []
    for i, st in enumerate(steps):
        n = max(len(engine.step_versions(st)), 1 + max([v for (s, v) in sent if s == i] or [0]))
        vs = []
        for v in range(n):
            s_n, r_n = sent.get((i, v), 0), replies.get((i, v), 0)
            vs.append({"variant": v, "label": "ABCD"[v] if v < 4 else str(v + 1), "sent": s_n, "replies": r_n,
                       "rate": _pct(r_n, s_n)})
        if len(vs) > 1 and all(x["sent"] >= 20 for x in vs):
            best = max(vs, key=lambda x: x["rate"])
            if best["rate"] > 0 and sum(1 for x in vs if x["rate"] == best["rate"]) == 1:
                best["winner"] = True
        out.append({"sent": sum(x["sent"] for x in vs), "replies": sum(x["replies"] for x in vs), "variants": vs})
    return out


def activity(limit=40, campaign_id=None):
    only = " AND m.campaign_id=?" if campaign_id else ""
    # a Gmail "message blocked" notice shows too (its email is marked 'blocked' and sent again later)
    rows = db.q("SELECT m.id, m.direction, m.kind, m.step, m.lead_email, m.created_at, m.campaign_id, "
                "c.name AS campaign FROM messages m LEFT JOIN campaigns c ON c.id=m.campaign_id "
                "WHERE (m.kind IN ('campaign','manual','reply','unsubscribe','bounce') OR "
                "(m.kind='blocked' AND m.direction='in'))" + only +
                " ORDER BY m.created_at DESC LIMIT ?", ((campaign_id, limit) if campaign_id else (limit,)))
    names, items = {}, []
    for r in rows:
        if r["lead_email"] not in names:
            lead = db.q1("SELECT first_name, last_name, company FROM leads WHERE email=? ORDER BY id DESC LIMIT 1",
                         (r["lead_email"],)) or {}
            names[r["lead_email"]] = (("%s %s" % (lead.get("first_name") or "", lead.get("last_name") or "")).strip(),
                                      lead.get("company") or "")
        name, company = names[r["lead_email"]]
        if r["direction"] == "out":
            kind = "manual" if r["kind"] == "manual" else ("sent" if (r["step"] or 0) == 0 else "followup")
        else:
            kind = {"reply": "reply", "unsubscribe": "unsub", "bounce": "bounce", "blocked": "blocked"}.get(r["kind"], "reply")
        items.append({"id": r["id"], "kind": kind, "email": r["lead_email"], "name": name, "company": company,
                      "step": (r["step"] or 0) + 1, "campaign": r["campaign"] or "", "campaign_id": r["campaign_id"],
                      "at": r["created_at"]})
    return items


def health(acct, since):
    sent = db.val("SELECT COUNT(*) FROM messages WHERE account_id=? AND direction='out' AND kind='campaign' AND "
                  "created_at>=?", (acct["id"], since), 0)
    contacted = db.val("SELECT COUNT(*) FROM campaign_leads WHERE account_id=? AND last_sent_at>=?", (acct["id"], since), 0)
    bounced = db.val("SELECT COUNT(*) FROM campaign_leads WHERE account_id=? AND status='bounced' AND "
                     "COALESCE(last_sent_at, 0)>=?", (acct["id"], since), 0)
    replied = db.val("SELECT COUNT(*) FROM campaign_leads WHERE account_id=? AND replied_at>=?", (acct["id"], since), 0)
    unsub = db.val("SELECT COUNT(*) FROM campaign_leads WHERE account_id=? AND status='unsubscribed' AND "
                   "COALESCE(replied_at, 0)>=?", (acct["id"], since), 0)
    bounce_rate = _pct(bounced, contacted)
    unsub_rate = _pct(unsub, contacted)
    score = 100
    notes = []
    if acct["status"] != "ok":
        score -= 45
        notes.append("Can't log in")
    if acct.get("imap_error"):
        score -= 10
        notes.append("Can't read replies")
    if contacted >= 10:
        score -= min(40, bounce_rate * 6)
        score -= min(15, unsub_rate * 3)
        if bounce_rate > 5:
            notes.append("High bounce rate")
    limit = int(acct.get("daily_limit") or 0)
    if limit > 50:
        score -= 10
        notes.append("Daily limit above 50")
    if acct.get("ramp_enabled") and engine.effective_limit(acct) < limit:
        notes.append("Warming up")
    score = max(0, min(100, int(round(score))))
    label = "Excellent" if score >= 90 else "Good" if score >= 75 else "Watch it" if score >= 55 else "At risk"
    return {"id": acct["id"], "email": acct["email"], "sent": sent, "contacted": contacted, "bounced": bounced,
            "replied": replied, "bounce_rate": bounce_rate, "reply_rate": _pct(replied, contacted), "score": score,
            "label": label, "notes": notes, "limit_today": engine.effective_limit(acct), "daily_limit": limit,
            "sent_today": engine.sent_today_account(acct["id"])}


def insights(days, campaign_id=None):
    """The Insights page: every campaign together, or one campaign (campaign_id)."""
    now = time.time()
    since = 0 if not days else db.local_midnight(now - (days - 1) * 86400)
    camp = db.q1("SELECT * FROM campaigns WHERE id=?", (campaign_id,)) if campaign_id else None
    cf, ca = (" AND campaign_id=?", (camp["id"],)) if camp else ("", ())
    sent = db.val("SELECT COUNT(*) FROM messages WHERE direction='out' AND kind='campaign' AND created_at>=?" + cf,
                  (since,) + ca, 0)
    contacted = db.val("SELECT COUNT(DISTINCT campaign_lead_id) FROM messages WHERE direction='out' AND kind='campaign' "
                       "AND step=0 AND created_at>=?" + cf, (since,) + ca, 0)
    replied = db.val("SELECT COUNT(*) FROM campaign_leads WHERE replied_at>=?" + cf, (since,) + ca, 0)
    interested = db.val("SELECT COUNT(*) FROM campaign_leads WHERE interest IN ('interested','meeting') AND "
                        "COALESCE(replied_at, last_sent_at, 0)>=?" + cf, (since,) + ca, 0)
    meetings = db.val("SELECT COUNT(*) FROM campaign_leads WHERE interest='meeting' AND "
                      "COALESCE(replied_at, last_sent_at, 0)>=?" + cf, (since,) + ca, 0)
    bounced = db.val("SELECT COUNT(*) FROM campaign_leads WHERE status='bounced' AND "
                     "(COALESCE(last_sent_at, 0)>=? OR error LIKE 'Address rejected%')" + cf, (since,) + ca, 0)
    unsub = db.val("SELECT COUNT(*) FROM campaign_leads WHERE status='unsubscribed' AND COALESCE(replied_at, 0)>=?" + cf,
                   (since,) + ca, 0)
    # Gmail refused to carry these (it thought they looked like spam). Not bounces: the addresses are fine and the
    # emails are sent again later, but too many of them means an account is sending too much.
    blocked = db.val("SELECT COUNT(*) FROM messages WHERE direction='in' AND kind='blocked' AND created_at>=?" + cf,
                     (since,) + ca, 0)

    # daily series
    first = db.val("SELECT MIN(created_at) FROM messages WHERE direction='out' AND kind='campaign'" + cf, ca, None)
    span = days or (max(14, min(180, int((now - first) / 86400) + 1)) if first else 30)
    midnight = db.local_midnight(now)
    series = []
    for i in range(span - 1, -1, -1):
        start = db.local_midnight(midnight - i * 86400 + 3 * 3600)
        end = db.local_midnight(start + 27 * 3600)
        series.append({
            "date": time.strftime("%Y-%m-%d", time.localtime(start)),
            "label": time.strftime("%d %b", time.localtime(start)).lstrip("0"),
            "sent": db.val("SELECT COUNT(*) FROM messages WHERE direction='out' AND kind='campaign' AND created_at>=? "
                           "AND created_at<?" + cf, (start, end) + ca, 0),
            "replies": db.val("SELECT COUNT(*) FROM messages WHERE direction='in' AND kind IN ('reply','unsubscribe') "
                              "AND created_at>=? AND created_at<?" + cf, (start, end) + ca, 0),
        })

    # when replies arrive, and which send times get replies
    arrive = [[0] * 24 for _ in range(7)]
    for r in db.q("SELECT created_at FROM messages WHERE direction='in' AND kind IN ('reply','unsubscribe') AND "
                  "created_at>=?" + cf, (since,) + ca):
        lt = time.localtime(r["created_at"])
        arrive[lt.tm_wday][lt.tm_hour] += 1
    send_cells = [[[0, 0] for _ in range(24)] for _ in range(7)]
    attribution = reply_attribution("replied_at>=?" + cf, (since,) + ca)
    replied_msgs = {(a["id"], a["step"]) for a in attribution}
    for m in db.q("SELECT campaign_lead_id, step, created_at FROM messages WHERE direction='out' AND kind='campaign' AND "
                  "created_at>=?" + cf, (since,) + ca):
        lt = time.localtime(m["created_at"])
        cell = send_cells[lt.tm_wday][lt.tm_hour]
        cell[0] += 1
        if (m["campaign_lead_id"], m["step"] or 0) in replied_msgs:
            cell[1] += 1

    # which email in the sequence gets the replies
    by_step = {}
    for a in attribution:
        by_step[a["step"]] = by_step.get(a["step"], 0) + 1
    steps = [{"step": k + 1, "replies": v, "share": _pct(v, len(attribution), 0)} for k, v in sorted(by_step.items())]

    # the leaderboard always compares every campaign, over the chosen time range like the rest of the page
    camps, camp_list = [], []
    for c in db.q("SELECT * FROM campaigns WHERE status!='draft' ORDER BY created_at DESC"):
        camp_list.append({"id": c["id"], "name": c["name"], "status": c["status"]})
        c_sent = db.val("SELECT COUNT(*) FROM messages WHERE campaign_id=? AND direction='out' AND kind='campaign' AND "
                        "created_at>=?", (c["id"], since), 0)
        c_cont = db.val("SELECT COUNT(DISTINCT campaign_lead_id) FROM messages WHERE campaign_id=? AND direction='out' "
                        "AND kind='campaign' AND step=0 AND created_at>=?", (c["id"], since), 0)
        c_rep = db.val("SELECT COUNT(*) FROM campaign_leads WHERE campaign_id=? AND replied_at>=?", (c["id"], since), 0)
        c_bnc = db.val("SELECT COUNT(*) FROM campaign_leads WHERE campaign_id=? AND status='bounced' AND "
                       "(COALESCE(last_sent_at, 0)>=? OR error LIKE 'Address rejected%')", (c["id"], since), 0)
        c_int = db.val("SELECT COUNT(*) FROM campaign_leads WHERE campaign_id=? AND interest IN ('interested','meeting') "
                       "AND COALESCE(replied_at, last_sent_at, 0)>=?", (c["id"], since), 0)
        camps.append({"id": c["id"], "name": c["name"], "status": c["status"], "sent": c_sent, "contacted": c_cont,
                      "replied": c_rep, "interested": c_int, "reply_rate": _pct(c_rep, c_cont),
                      "bounce_rate": _pct(c_bnc, c_cont)})
    camps.sort(key=lambda x: (x["reply_rate"], x["replied"]), reverse=True)

    acct_ids = set(db.jload(camp["account_ids"], [])) if camp else None
    accounts = [health(a, since) for a in db.q("SELECT * FROM accounts ORDER BY id")
                if acct_ids is None or a["id"] in acct_ids]

    # GitHub-style calendar: last 52 weeks
    cal_start = db.local_midnight(midnight - 363 * 86400 + 3 * 3600)
    per_day = {}
    for r in db.q("SELECT created_at FROM messages WHERE direction='out' AND kind IN ('campaign','manual') AND "
                  "created_at>=?" + cf, (cal_start,) + ca):
        k = time.strftime("%Y-%m-%d", time.localtime(r["created_at"]))
        per_day[k] = per_day.get(k, 0) + 1
    calendar = []
    for i in range(363, -1, -1):
        t = db.local_midnight(midnight - i * 86400 + 3 * 3600)
        k = time.strftime("%Y-%m-%d", time.localtime(t))
        calendar.append({"date": k, "wday": time.localtime(t).tm_wday, "n": per_day.get(k, 0)})

    # plain-English takeaways
    tips = []
    if contacted:
        rr = _pct(replied, contacted)
        tone = "great" if rr >= 5 else "ok" if rr >= 2 else "low"
        tips.append({"tone": "good" if tone == "great" else "info" if tone == "ok" else "warn",
                     "text": "Your reply rate is %s%%. %s" % (rr, {
                         "great": "That's above the typical 1–5% for cold email. Keep doing what you're doing.",
                         "ok": "That's normal for cold email. Try a more specific first line to push it higher.",
                         "low": "That's on the low side. Shorter emails that mention the person's company usually help."}[tone])})
    if steps and len(attribution) >= 3:
        top = max(steps, key=lambda x: x["replies"])
        if top["step"] > 1:
            tips.append({"tone": "good", "text": "Email %d gets %d%% of your replies. Follow-ups are doing real work, "
                                                 "so don't cut them." % (top["step"], top["share"])})
        else:
            tips.append({"tone": "info", "text": "Most replies (%d%%) come from your first email." % top["share"]})
    best, best_rate = None, -1
    for d in range(7):
        for h in range(0, 24, 2):
            s_n = send_cells[d][h][0] + send_cells[d][h + 1][0]
            r_n = send_cells[d][h][1] + send_cells[d][h + 1][1]
            if s_n >= 8 and _pct(r_n, s_n) > best_rate:
                best, best_rate = (d, h), _pct(r_n, s_n)
    if best and best_rate > 0:
        tips.append({"tone": "good", "text": "Emails sent on %s between %02d:00 and %02d:00 get your best reply rate "
                                             "(%s%%)." % (DAY_NAMES[best[0]], best[1], best[1] + 2, best_rate)})
    elif replied:
        flat = [(arrive[d][h], d, h) for d in range(7) for h in range(24)]
        n, d, h = max(flat)
        if n:
            tips.append({"tone": "info", "text": "People reply most often on %s around %02d:00." % (DAY_NAMES[d], h)})
    b_rate = _pct(bounced, contacted)
    if contacted >= 10:
        tips.append({"tone": "good" if b_rate < 2 else "warn" if b_rate < 5 else "bad",
                     "text": "Bounce rate %s%%. %s" % (b_rate, "Healthy, your lists are clean." if b_rate < 2 else
                                                       "Keep it under 2%: remove old or guessed addresses." if b_rate < 5
                                                       else "Too high. This can get your email account blocked. Clean your lists.")})
    if blocked:
        tips.append({"tone": "warn" if blocked >= 3 else "info",
                     "text": "Gmail stopped %s from going out because it thought %s like spam. These aren't bounces: "
                             "the addresses are fine and the app sends %s again after a rest. If it keeps happening, "
                             "lower the daily limit of the account that sent %s, or make the emails more personal."
                             % ("1 email" if blocked == 1 else "%d emails" % blocked, "it looked" if blocked == 1
                                else "they looked", "it" if blocked == 1 else "them", "it" if blocked == 1 else "them")})
    if not contacted:
        tips.append({"tone": "info", "text": ("This campaign hasn't sent anything in this time range yet." if camp else
                                              "Launch a campaign and your insights will appear here as emails go out "
                                              "and replies come in.")})

    return {
        "days": days, "campaign": camp["id"] if camp else None, "campaign_list": camp_list,
        "totals": {"sent": sent, "contacted": contacted, "replied": replied,
                   "reply_rate": _pct(replied, contacted), "interested": interested, "meetings": meetings,
                   "bounced": bounced, "bounce_rate": b_rate, "unsubscribed": unsub, "blocked": blocked,
                   "positive_rate": _pct(interested, replied)},
        "funnel": [{"label": "Contacted", "n": contacted}, {"label": "Replied", "n": replied},
                   {"label": "Interested", "n": interested}, {"label": "Meetings", "n": meetings}],
        "series": series, "arrive": arrive,
        "send_rate": [[[c[0], c[1]] for c in row] for row in send_cells],
        "steps": steps, "campaigns": camps, "accounts": accounts, "calendar": calendar, "tips": tips,
    }
