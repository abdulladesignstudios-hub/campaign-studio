"""Lead finder: you paste a list of businesses (from an AI chat, a spreadsheet, anywhere) and Campaign Studio visits
each business's own website to find a real contact email address, and checks every address before it's used.

AI tools are good at naming real businesses and their websites, but they often guess email addresses. So an email
from the list is only trusted once it's found on the business's own website; otherwise it's kept but marked Risky."""
import html
import json
import logging
import os
import re
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import urllib.robotparser
from concurrent.futures import ThreadPoolExecutor

import db
import paste
import verify
import version

log = logging.getLogger("finder")

WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 CampaignStudio/%s" % version.VERSION

FREE_MAIL = {"gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "yahoo.co.in", "yahoo.com.au", "yahoo.ca", "yahoo.fr",
             "yahoo.de", "ymail.com", "rocketmail.com", "hotmail.com", "hotmail.co.uk", "hotmail.com.au", "hotmail.fr",
             "outlook.com", "outlook.com.au", "live.com", "live.com.au", "live.co.uk", "msn.com", "icloud.com", "me.com",
             "mac.com", "aol.com", "proton.me", "protonmail.com", "zoho.com", "gmx.com", "gmx.de", "gmx.net", "mail.com",
             "yandex.com", "yandex.ru", "web.de", "t-online.de", "orange.fr", "free.fr", "libero.it", "rediffmail.com",
             "bigpond.com", "bigpond.net.au", "optusnet.com.au", "btinternet.com", "comcast.net", "att.net",
             "sbcglobal.net", "verizon.net", "qq.com", "163.com", "naver.com", "fastmail.com"}
JUNK_DOMAINS = ("example.", "domain.com", "email.com", "yourdomain", "yoursite", "website.com", "sentry", "wixpress.com",
                "w3.org", "schema.org", "googleapis.com", "godaddy.com", "squarespace.com", "mysite.com", "company.com",
                "test.com", "sample.com", "placeholder", "latofonts", "@2x", "jquery", "cloudflare")
# never a business's front desk: reporting / legal / system addresses
JUNK_LOCAL = re.compile(r"^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|abuse|privacy|dpo|gdpr|webmaster|hostmaster|"
                        r"root|example|your-?email|your-?name|name|email|user|username|test|"
                        r"scams?|fraud|stop-?fraud|report-?fraud|phishing|spam|security|cyber|legal|compliance|dmca|"
                        r"copyright|unsubscribe|bounces?|foi|whistle-?blow\w*|ombudsman|data-?protection|"
                        r"accessibility|investor\w*|shareholder\w*)$", re.I)
# real inboxes, but a poor first contact: used only when there's nothing better
LOW_LOCAL = re.compile(r"(career|jobs|recruit|^hr$|^hr[.-]|press|media|billing|invoice|accounts?payable|payroll|support|"
                       r"help|feedback|complain|quality|marketing|newsletter|donat|volunteer|alumni|student|events?$)", re.I)
GOOD_LOCAL = re.compile(r"^(info|hello|hi|contact|enquir|inquir|office|admin|reception|front-?desk|appointments?|bookings?|"
                        r"reservations?|sales|team|mail|studio|shop|store|orders?|owner|manager|practice|clinic|service)", re.I)
EMAIL_TEXT = re.compile(r"[A-Za-z0-9][A-Za-z0-9._%+-]{0,63}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,18}")
OBFUSCATED = re.compile(r"([A-Za-z0-9._%+-]{1,64})\s*[\[\(\{]\s*at\s*[\]\)\}]\s*([A-Za-z0-9-]{1,63}(?:\s*[\[\(\{]\s*dot\s*[\]\)\}]\s*[A-Za-z0-9-]{1,63})+)", re.I)
CF_ATTR = re.compile(r'data-cfemail="([0-9a-fA-F]{6,})"')
CF_HREF = re.compile(r"/cdn-cgi/l/email-protection#([0-9a-fA-F]{6,})")
HREF = re.compile(r"<a\s[^>]*href\s*=\s*[\"']([^\"'#]+)[\"'][^>]*>(.*?)</a>", re.I | re.S)
CONTACT_WORDS = re.compile(r"contact|about|impressum|kontakt|reach|get-?in-?touch|enquir|inquir|team|connect|location|find-?us|visit", re.I)
SOCIAL = ("facebook.com", "fb.com", "instagram.com", "linkedin.com", "twitter.com", "x.com", "tiktok.com", "youtube.com",
          "wa.me", "whatsapp.com", "linktr.ee", "google.com", "goo.gl", "tripadvisor.", "booking.com", "yelp.")
VENDOR_LOCAL = re.compile(r"^(website|web|webmaster|webdesign|design|designer|seo|hosting|dev|developer|agency|marketing|support|help|wordpress|wp)$", re.I)
IMAGE_EXT = re.compile(r"\.(png|jpe?g|gif|svg|webp|bmp|ico|css|js|woff2?|ttf|mp4|pdf)$", re.I)
# second-level labels under a country code (example.com.au, example.co.uk, example.org.nz ...)
SECOND_LEVEL = {"co", "com", "org", "net", "ac", "gov", "govt", "edu", "ltd", "plc", "nhs", "sch", "gob", "gouv", "go", "or",
                "ne", "id", "asn", "nom", "mil", "biz", "info", "med"}
PUBLIC_BODY = {"gov", "govt", "edu", "ac", "nhs", "mil", "gob", "gouv", "go"}
NAME_FILLER = {"the", "and", "of", "for", "in", "at", "by", "on", "pty", "ltd", "inc", "llc", "co", "company", "group", "services",
               "service", "centre", "center", "clinic", "clinics", "medical", "health", "care", "practice", "studio", "shop",
               "store", "cbd", "north", "south", "east", "west", "street", "st", "road", "rd", "new", "best", "family", "local",
               "dental", "dentist", "dentists", "dentistry", "plumbing", "plumber", "plumbers", "electrical", "electrician",
               "hair", "salon", "salons", "beauty", "barber", "barbers", "barbershop", "design", "designs", "skin", "spa",
               "physio", "physiotherapy", "cafe", "restaurant", "bar", "gas", "air", "auto", "motors", "law", "lawyers",
               "legal", "realty", "real", "estate", "fitness", "gym", "yoga", "pilates", "vet", "veterinary", "pet", "pets",
               "nails", "lash", "lashes", "brows", "massage", "therapy", "solutions", "trades", "tradesman", "pty", "australia",
               "sydney", "melbourne", "brisbane", "adelaide", "perth", "hobart", "darwin", "canberra", "city", "town"}
# booking and website-builder platforms: their own addresses are never the business's
PLATFORMS = ("fresha.com", "gettimely.com", "timely.com", "mingley.com.au", "mase.cloud", "setmore.com", "booksy.com",
             "vagaro.com", "squareup.com", "square.site", "calendly.com", "acuityscheduling.com", "simplybook.me",
             "hotdoc.com.au", "healthengine.com.au", "cliniko.com", "halaxy.com", "nookal.com", "phorest.com",
             "shortcutssoftware.com", "wixsite.com", "business.site", "myshopify.com", "linktr.ee", "carrd.co", "beacons.ai",
             "bookwell.com.au", "mindbodyonline.com", "zenoti.com", "treatwell.com", "opentable.com", "resdiary.com",
             "nowbookit.com", "quandoo.com", "sevenrooms.com", "hipages.com.au", "oneflare.com.au", "airtasker.com",
             "yellowpages.com.au", "truelocal.com.au", "localsearch.com.au", "bupa.com.au")

COPYRIGHT = re.compile(r"(?:©|\(c\)|copyright)[^0-9<>]{0,25}((?:19|20)\d\d)(?:\s*[-–]\s*((?:19|20)\d\d))?", re.I)
STALE_YEARS = 6

JOBS = {}
_lock = threading.Lock()
_robots = {}
_site_cache = {}            # (website, name) -> (time, best, emails, status): a website checked recently isn't visited again
SITE_CACHE_SECS = 7 * 24 * 3600
_ctx_relaxed = ssl.create_default_context()
_ctx_relaxed.check_hostname = False
_ctx_relaxed.verify_mode = ssl.CERT_NONE


class FinderError(Exception):
    pass


# ======================================================================= helpers

def host_of(url):
    try:
        h = urllib.parse.urlsplit(url).hostname or ""
    except ValueError:
        return ""
    return h.lower().removeprefix("www.")


def org_domain(host):
    """The part of a host name that belongs to one organisation: shop.example.com.au -> example.com.au."""
    parts = (host or "").lower().strip(".").removeprefix("www.").split(".")
    if len(parts) >= 3 and len(parts[-1]) == 2 and parts[-2] in SECOND_LEVEL:
        return ".".join(parts[-3:])
    return ".".join(parts[-2:])


def _public_body(host):
    """Government, university and health-service domains: many separate bodies share one ending (nsw.gov.au)."""
    labels = (host or "").lower().split(".")
    return len(labels) >= 2 and (labels[-1] in ("gov", "edu", "mil") or labels[-2] in PUBLIC_BODY)


def same_org(domain, host):
    """Is an email at `domain` from the same organisation as the website on `host`?"""
    domain = (domain or "").lower()
    host = (host or "").lower().removeprefix("www.")
    if not domain or not host:
        return False
    if domain == host or domain.endswith("." + host):
        return True
    if _public_body(domain) or _public_body(host):
        # a government site only matches its own office's address (health.nsw.gov.au, never all of nsw.gov.au)
        return host.endswith("." + domain) and domain.count(".") >= 3
    return org_domain(domain) == org_domain(host)


def _name_words(name):
    return [w for w in re.findall(r"[a-z0-9]+", (name or "").lower()) if len(w) >= 3 and w not in NAME_FILLER]


def _name_core(name):
    """The business's own name without trade and place words, joined: "D&Y Hair Design" -> "dy", "Kis Hair" -> "kis"."""
    out = ""
    for w in re.findall(r"[a-z0-9]+", (name or "").lower()):
        if w in NAME_FILLER or w in ("the", "and", "of", "on", "at", "by", "in", "for"):
            if out:
                break
            continue
        out += w
    return out


def name_match(text, name):
    """How strongly a mailbox or domain name matches the business's name (0 = not at all)."""
    t = re.sub(r"[^a-z0-9]", "", (text or "").lower())
    score = sum(1 for w in _name_words(name) if len(w) >= 4 and w in t)
    core = _name_core(name)
    if len(core) >= 3 and core in t:
        score += 1
    full = re.sub(r"[^a-z0-9]", "", re.sub(r"(the|and|pty|ltd)", "", (name or "").lower()))
    if len(full) >= 8 and full in t:   # "Brisbane City Dental" -> brisbanecitydental1@gmail.com
        score += 2
    return score


def is_platform(host):
    h = (host or "").lower().removeprefix("www.")
    return any(h == p or h.endswith("." + p) for p in PLATFORMS)


def looks_like_business(text, name, site_host=""):
    """Does a domain or mailbox name (e.g. "tspc", "smithplumbing") look like it belongs to this business?"""
    t = re.sub(r"[^a-z0-9]", "", (text or "").lower())
    if len(t) < 3:
        return False
    site = re.sub(r"[^a-z0-9]", "", org_domain(site_host).split(".")[0]) if site_host else ""
    if len(site) >= 4 and (site in t or t in site):
        return True
    if site and len(os.path.commonprefix([t, site])) >= 5:   # dyhaircollins@ on dyhairdesign.com.au
        return True
    words = re.findall(r"[a-z0-9]+", (name or "").lower())
    initials = "".join(w[0] for w in words if w not in ("the", "and", "of", "&"))
    if len(initials) >= 3 and t == initials:
        return True
    return name_match(t, name) > 0


def clean_website(url):
    url = (url or "").strip().split()[0] if (url or "").strip() else ""
    if not url:
        return ""
    if not re.match(r"^https?://", url, re.I):
        url = "http://" + url.lstrip("/")
    try:
        p = urllib.parse.urlsplit(url)
    except ValueError:
        return ""
    if not p.hostname or "." not in p.hostname:
        return ""
    return urllib.parse.urlunsplit((p.scheme.lower(), p.netloc, p.path or "/", p.query, ""))


def is_social(url):
    h = host_of(url)
    return any(h == s or h.endswith("." + s) or h.startswith(s) for s in SOCIAL)


# ======================================================================= email finder

def _cf_decode(hexstr):
    try:
        b = bytes.fromhex(hexstr)
        return "".join(chr(c ^ b[0]) for c in b[1:])
    except (ValueError, IndexError):
        return ""


def extract_emails(page):
    """All plausible email addresses in an HTML page (handles mailto links, HTML entities,
    Cloudflare's email protection and "name [at] site [dot] com")."""
    text = html.unescape(page)
    text = re.sub(r"%(20|0a|0d|09|3c|3e|22)", " ", text, flags=re.I)   # url-encoded spaces and brackets around an address
    text = urllib.parse.unquote(text.replace("%40", "@")) if "%40" in text else text
    found = []
    for m in CF_ATTR.findall(page) + CF_HREF.findall(page):
        found.append(_cf_decode(m))
    for m in OBFUSCATED.finditer(text):
        found.append(m.group(1) + "@" + re.sub(r"\s*[\[\(\{]\s*dot\s*[\]\)\}]\s*", ".", m.group(2), flags=re.I))
    found += EMAIL_TEXT.findall(text)
    out = []
    for e in found:
        e = e.strip().strip(".").lower()
        if e.startswith("mailto:"):
            e = e[7:]
        if not e or "@" not in e or len(e) > 80 or IMAGE_EXT.search(e):
            continue
        local, _, dom = e.partition("@")
        if JUNK_LOCAL.match(local) or any(j in e for j in JUNK_DOMAINS) or re.search(r"\d{6,}", local):
            continue
        if not re.match(r"^[a-z0-9.-]+\.[a-z]{2,18}$", dom) or ".." in e:
            continue
        if e not in out:
            out.append(e)
    return out


def rank_emails(emails, website, name=""):
    """Best first. Keeps the business's own addresses; drops addresses of other organisations that happen to be on
    the page (a regulator in the footer, a partner clinic, the web designer)."""
    host = host_of(website)
    if is_platform(host):
        host = ""   # a booking or builder site: its domain isn't the business's

    def tier(e):
        local, _, dom = e.partition("@")
        if same_org(dom, host):
            return 3
        if dom in FREE_MAIL:
            return 2 if looks_like_business(local, name, host) else 1
        if not _public_body(dom) and looks_like_business(org_domain(dom).split(".")[0], name, host):
            return 2
        return 0

    tiers = {e: tier(e) for e in emails}
    best = max(tiers.values(), default=0)
    keep = [e for e in emails if tiers[e] > 0 and (tiers[e] >= 2 or best < 3)]

    def score(e):
        local = e.partition("@")[0]
        s = tiers[e] * 100 + 15 * name_match(local, name)
        if GOOD_LOCAL.match(local):
            s += 10
        if LOW_LOCAL.search(local):
            s -= 60
        return s
    return sorted(keep, key=score, reverse=True)


def _robots_ok(url):
    p = urllib.parse.urlsplit(url)
    root = "%s://%s" % (p.scheme, p.netloc)
    rp = _robots.get(root)
    if rp is None:
        rp = urllib.robotparser.RobotFileParser()
        try:
            txt = _fetch_raw(root + "/robots.txt", 6, 200_000)[0]
            rp.parse(txt.splitlines())
        except Exception:  # noqa: BLE001
            rp.parse([])
        _robots[root] = rp
    try:
        return rp.can_fetch("CampaignStudio", url)
    except Exception:  # noqa: BLE001
        return True


def _fetch_raw(url, timeout, max_bytes):
    req = urllib.request.Request(url, headers={"User-Agent": WEB_UA, "Accept": "text/html,application/xhtml+xml,*/*;q=0.5",
                                               "Accept-Language": "en"})
    try:
        r = urllib.request.urlopen(req, timeout=timeout)
    except urllib.error.URLError as e:
        if "CERTIFICATE" not in str(e).upper() and "SSL" not in str(e).upper():
            raise
        # a lot of small-business sites have expired certificates; we only read public text, so carry on
        r = urllib.request.urlopen(req, timeout=timeout, context=_ctx_relaxed)
    with r:
        ctype = r.headers.get("Content-Type", "")
        if ctype and "html" not in ctype and "text" not in ctype:
            return "", r.geturl()
        deadline = time.time() + timeout * 1.5
        chunks, size = [], 0
        while size < max_bytes:
            chunk = r.read(min(65536, max_bytes - size))
            if not chunk:
                break
            chunks.append(chunk)
            size += len(chunk)
            if time.time() > deadline:   # trickling: use what arrived
                break
        raw = b"".join(chunks)
        cs = r.headers.get_content_charset() or "utf-8"
        try:
            return raw.decode(cs, "replace"), r.geturl()
        except LookupError:
            return raw.decode("utf-8", "replace"), r.geturl()


def fetch_page(url):
    if not _robots_ok(url):
        return None, url
    return _fetch_raw(url, 10, 1_500_000)


def site_year(page):
    """The newest copyright year on a page (e.g. "© 2016-2019 Smith Plumbing" -> 2019), or None."""
    years = []
    for a, b in COPYRIGHT.findall(html.unescape(page or "")[-200_000:]):
        years += [int(y) for y in (a, b) if y]
    return max(years) if years else None


def find_email(website, name=""):
    """Returns (best_email, all_emails, status, info). status: found | none | blocked | error | social | no_site.
    info: {"year": newest copyright year on the home page, "dropped": addresses thrown out and why}."""
    info = {"year": None, "dropped": []}
    t0 = time.time()
    if not website:
        return "", [], "no_site", info
    if is_social(website):
        return "", [], "social", info
    try:
        page, final = fetch_page(website)
    except urllib.error.HTTPError as e:
        return "", [], "blocked" if e.code in (401, 403, 429, 503) else "error", info
    except Exception as e:  # noqa: BLE001
        log.debug("fetch %s failed: %s", website, e)
        if website.startswith("http://"):
            try:
                page, final = fetch_page("https://" + website[7:])
            except Exception:  # noqa: BLE001
                return "", [], "error", info
        else:
            return "", [], "error", info
    if page is None:
        return "", [], "blocked", info
    info["year"] = site_year(page)
    emails = extract_emails(page)
    site_host = host_of(final) or host_of(website)
    if not any(same_org(e.partition("@")[2], site_host) for e in emails):
        links = []
        for href, label in HREF.findall(page):
            if not (CONTACT_WORDS.search(href) or CONTACT_WORDS.search(re.sub(r"<[^>]+>", "", label))):
                continue
            if href.lower().startswith(("mailto:", "tel:", "javascript:")):
                continue
            full = urllib.parse.urljoin(final, href.strip())
            if host_of(full) != site_host or IMAGE_EXT.search(urllib.parse.urlsplit(full).path):
                continue
            full = full.split("#")[0]
            if full not in links and full.rstrip("/") != final.rstrip("/"):
                links.append(full)
        if not links:
            root = "%s://%s" % (urllib.parse.urlsplit(final).scheme, urllib.parse.urlsplit(final).netloc)
            links = [root + "/contact", root + "/contact-us"]
        links.sort(key=lambda u: 0 if "contact" in u.lower() or "kontakt" in u.lower() else 1)
        links = links[:3]
        # sites with only a contact form often still print their address in the privacy policy or terms
        for href, label in HREF.findall(page):
            if re.search(r"privacy|terms|policy|legal", href + " " + re.sub(r"<[^>]+>", "", label), re.I):
                full = urllib.parse.urljoin(final, href.strip()).split("#")[0]
                if host_of(full) == site_host and full not in links and len(links) < 5:
                    links.append(full)
        for link in links:
            if time.time() - t0 > 35:   # one slow website mustn't hold up the rest
                break
            try:
                p2, _f = fetch_page(link)
            except Exception:  # noqa: BLE001
                continue
            if p2:
                for e in extract_emails(p2):
                    if e not in emails:
                        emails.append(e)
            if any(same_org(e.partition("@")[2], site_host) for e in emails):
                break
    # drop the web designer's address that many small-business sites have in the footer ("website@agency.com")
    emails = [e for e in emails if not (not same_org(e.partition("@")[2], site_host) and e.partition("@")[2] not in FREE_MAIL
                                        and VENDOR_LOCAL.match(e.partition("@")[0]))]
    emails = rank_emails(emails, final, name)
    good = []
    for e in emails:   # never hand over an address that would bounce or isn't a real inbox
        verdict, why = verify.check(e)
        if verdict == "bad":
            info["dropped"].append([e, why])
        else:
            good.append(e)
    return (good[0] if good else ""), good[:5], ("found" if good else "none"), info


def find_email_cached(website, name=""):
    key = ((website or "").lower().rstrip("/"), (name or "").lower())
    hit = _site_cache.get(key)
    if hit and time.time() - hit[0] < SITE_CACHE_SECS:
        return hit[1], list(hit[2]), hit[3], dict(hit[4])
    best, emails, status, info = find_email(website, name)
    if status in ("found", "none", "social", "no_site"):  # not errors: a site that didn't load gets another try
        with _lock:
            _site_cache[key] = (time.time(), best, list(emails), status, dict(info))
            if len(_site_cache) > 20000:
                for k in sorted(_site_cache, key=lambda k: _site_cache[k][0])[:5000]:
                    _site_cache.pop(k, None)
    return best, emails, status, info


def grade(email, website, name, year=None):
    """How safe this lead's email is: ("best" | "good" | "risky", plain-English reason).
    best:  found on the business's own website, at the business's own domain, and that domain takes email
    good:  found on their website and clearly theirs (e.g. smithplumbing@gmail.com for Smith Plumbing)
    risky: on their website but doesn't match the business, the website looks years out of date, or the domain
           couldn't be checked: these are left unticked, so they only go to a campaign if you choose them"""
    if not email:
        return "", ""
    local, _, dom = email.partition("@")
    verdict, why = verify.check(email)
    if verdict == "bad":
        return "bad", why
    if verdict == "unsure":
        return "risky", why
    host = host_of(website)
    if is_platform(host):
        host = ""
    stale = bool(year and year <= time.localtime().tm_year - STALE_YEARS)
    if same_org(dom, host):
        if stale:
            return "good", "At their own domain, but their website hasn't been updated since %d" % year
        return "best", "On their own website, at their own domain"
    if stale:
        return "risky", "Their website hasn't been updated since %d, so this inbox may not be read any more" % year
    if dom in FREE_MAIL and looks_like_business(local, name, host):
        return "good", "On their website, and the address matches the business name"
    if not _public_body(dom) and looks_like_business(org_domain(dom).split(".")[0], name, host):
        return "good", "On their website, at a domain that matches the business"
    return "risky", "On their website, but the address doesn't match the business's name or domain"


# ======================================================================= jobs

def _existing_emails():
    return {r["email"] for r in db.q("SELECT DISTINCT email FROM leads")} | {r["email"] for r in db.q("SELECT email FROM suppressions")}


def stop(jid):
    """Stop right away: the screen is told at once, and slow web requests finish quietly in the background."""
    job = JOBS.get(jid)
    if not job:
        return None
    job["cancel"] = True
    if job["status"] == "running":
        job["status"] = "cancelled"
        job["phase"] = "done"
        job["message"] = "Stopped."
        job["finished"] = time.time()
        for r in job["results"]:
            if r["status"] in ("queued", "checking"):
                r["status"] = "skipped"
        job["rev"] += 1
    return job


def _new_job(source, what, place, limit, message):
    with _lock:
        jid = "%x" % int(time.time() * 1000)
        while jid in JOBS:
            jid = "%x" % (int(jid, 16) + 1)
        job = {"id": jid, "status": "running", "phase": "locating", "message": message, "source": source,
               "what": what, "place": place, "limit": limit, "found": 0, "with_site": 0, "checked": 0, "emails": 0,
               "results": [], "preview": [], "area": None, "error": None, "note": "", "cancel": False,
               "started": time.time(), "finished": None, "rev": 0}
        for k in [k for k, j in JOBS.items() if j["status"] != "running" and time.time() - j["started"] > 6 * 3600]:
            JOBS.pop(k, None)
        JOBS[jid] = job
    return job


MAX_LIST = 1000


def start_list(label, text):
    """A list you pasted: read it, then go to each business's website for its real email."""
    rows = paste.parse(text)
    if not rows:
        raise FinderError("Couldn't find any businesses in what you pasted. Paste the list with each business's "
                          "name and website (a table, a numbered list or spreadsheet rows all work).")
    if not any(r.get("website") or r.get("email") for r in rows):
        raise FinderError("There are no websites or email addresses in what you pasted, so there's nothing to check. "
                          "Paste the AI's whole answer: each business with its website.")
    too_many = len(rows) > MAX_LIST
    rows = rows[:MAX_LIST]
    clean = []
    for i, p in enumerate(rows):
        def f(k, n=300):
            return re.sub(r"\s+", " ", str(p.get(k) or "")).strip()[:n]
        site = f("website", 800)
        site = clean_website(site) if re.match(r"^https?://", site, re.I) and "google." not in host_of(site) else ""
        listed = f("email", 254).lower()
        guessed_site = False
        if not site and listed:
            # an email at the business's own domain tells us where its website is
            dom = listed.partition("@")[2]
            if dom and dom not in FREE_MAIL and not verify.check(listed)[0] == "bad":
                site, guessed_site = "https://" + dom, True
        clean.append({"key": "ls:%d:%s" % (i, (listed or site or f("name")).lower()[:200]), "name": f("name", 200),
                      "first_name": f("first_name", 80), "category": f("category", 120), "address": f("address"),
                      "phone": f("phone", 60), "website": site, "site_guessed": guessed_site, "listed_email": listed,
                      "lat": None, "lon": None})
    label = re.sub(r"\s+", " ", str(label or "")).strip()[:150] or time.strftime("List from %d %b, %H:%M")
    job = _new_job("list", label, "", len(clean), "Read %d businesses from your list…" % len(clean))
    job["place_label"] = ""
    if too_many:
        job["note"] = "Only the first %d businesses were used. Paste the rest separately." % MAX_LIST
    threading.Thread(target=_run, args=(job, clean), daemon=True, name="finder-" + job["id"]).start()
    return job


def _run(job, places):
    try:
        existing = _existing_emails()
        results = []
        for i, p in enumerate(places):
            results.append(dict(p, id=i, email="", emails=[], email_source="", existing=False, quality="", quality_note="",
                                status="closed" if p.get("closed") else "queued" if p["website"] or p.get("listed_email") else "no_site"))
        job["results"] = results
        job["found"] = len(results)
        job["with_site"] = sum(1 for r in results if r["status"] == "queued")
        job["rev"] += 1
        job["phase"] = "websites"
        job["message"] = "Visiting websites to find email addresses…"
        todo = [r for r in results if r["status"] == "queued"]

        def work(r):
            if job["cancel"]:
                return
            r["status"] = "checking"
            r["dropped"] = []
            job["rev"] += 1
            try:
                best, emails, status, info = find_email_cached(r["website"], r["name"]) if r["website"] else ("", [], "no_site", {})
            except Exception:  # noqa: BLE001
                log.exception("email finder crashed on %s", r["website"])
                best, emails, status, info = "", [], "error", {}
            if r.get("site_guessed") and status == "error":
                status = "no_site"   # we only guessed the website from their email; it not loading says little
            listed = r.get("listed_email") or ""
            if listed and listed in emails:
                best = listed   # the email in your list is on their website: the best confirmation there is
                emails = [listed] + [e for e in emails if e != listed]
            q, note = grade(best, r["website"], r["name"], info.get("year")) if best else ("", "")
            if listed and best and listed != best and q != "bad":
                note = (note + ". " if note else "") + "Your list said %s, but their website shows this one" % listed
            if listed and not best:
                # not on their website: keep it, but only if the address can work, and never ticked by itself
                verdict, why = verify.check(listed)
                if verdict == "bad":
                    r["dropped"] = [[listed, why]]
                else:
                    best, emails, q = listed, [listed], "risky"
                    note = ("Only from your list: it isn't on their website, so it may be a guess. Check it before you use it"
                            if r["website"] and status in ("found", "none") else
                            "Only from your list: we couldn't open their website to confirm it, so it may be a guess"
                            if r["website"] and not r.get("site_guessed") else
                            "Only from your list, with no website to confirm it on, so it may be a guess")
                    status = "found"
            if q == "bad":   # can't happen (bad ones are dropped), but never pass one on
                best, emails, status, q, note = "", [], "none", "", ""
            if job["cancel"]:
                if best and not r["email"]:  # keep an email that arrived just after Stop
                    r.update(email=best, emails=emails, email_source="list" if q == "risky" and best == listed else "website",
                             status="found", existing=best in existing,
                             quality=q, quality_note=note)
                    job["emails"] = sum(1 for x in results if x["email"])
                    job["rev"] += 1
                return
            r["dropped"] = (r.get("dropped") or []) + (info.get("dropped") or [])[:5]
            r["year"] = info.get("year")
            if best:
                r.update(email=best, emails=emails, email_source="list" if q == "risky" and best == listed else "website",
                         existing=best in existing, quality=q, quality_note=note)
            r["status"] = "found" if r["email"] else status
            with _lock:
                job["checked"] += 1
                job["emails"] = sum(1 for x in results if x["email"])
                job["rev"] += 1

        with ThreadPoolExecutor(max_workers=10) as pool:
            list(pool.map(work, todo))
        # websites that didn't load (often just a slow minute on the internet connection) get one more try
        retry = [r for r in results if r["status"] == "error"]
        if retry and not job["cancel"]:
            job["message"] = "Trying %d websites that didn't load the first time…" % len(retry)
            with _lock:
                job["checked"] -= len(retry)
                job["rev"] += 1
            with ThreadPoolExecutor(max_workers=5) as pool:
                list(pool.map(work, retry))
        if job["cancel"]:
            raise InterruptedError
        job["phase"] = "done"
        job["message"] = "Done."
    except InterruptedError:
        if job["status"] != "cancelled":
            job["status"] = "cancelled"
            job["phase"] = "done"
            job["message"] = "Stopped."
            for r in job["results"]:
                if r["status"] in ("queued", "checking"):
                    r["status"] = "skipped"
    except Exception as e:  # noqa: BLE001
        log.exception("finder job failed")
        if not job["cancel"]:
            job["status"] = "error"
            job["error"] = "Something went wrong: %s" % e
    finally:
        if job["status"] == "running":
            job["status"] = "done"
        job["finished"] = job["finished"] or time.time()
        job["rev"] += 1
        if job["results"]:
            _save_history(job)


def _save_history(job):
    try:
        payload = json.dumps({k: job[k] for k in ("source", "what", "place", "results", "area", "found", "with_site", "emails")})
        label = "%s in %s" % (job["what"], job["place"]) if job["place"] else job["what"]
        # collected the same search again with at least everything from last time: keep only the newer copy
        keys = {r["key"] for r in job["results"]}
        for o in db.q("SELECT id, payload FROM finder_searches WHERE label=?", (label,)):
            old = {r.get("key") for r in db.jload(o["payload"], {}).get("results", [])}
            if old <= keys:
                db.run("DELETE FROM finder_searches WHERE id=?", (o["id"],))
        job["history_id"] = db.run("INSERT INTO finder_searches(created_at, label, source, payload) VALUES(?,?,?,?)",
               (time.time(), label, job["source"], payload))
        for o in db.q("SELECT id FROM finder_searches ORDER BY id DESC LIMIT -1 OFFSET 30"):
            db.run("DELETE FROM finder_searches WHERE id=?", (o["id"],))
    except Exception:  # noqa: BLE001
        log.exception("couldn't save search history")


def snapshot(job):
    keep = ("id", "status", "phase", "message", "source", "what", "place", "limit", "found", "with_site", "checked",
            "emails", "results", "area", "error", "note", "started", "finished", "rev")
    out = {k: job.get(k) for k in keep}
    out["place_label"] = job.get("place_label", job["place"])
    if job["phase"] == "searching" and not job["results"]:
        out["preview"] = job.get("preview", [])
    return out


def history():
    return [{"id": r["id"], "label": r["label"], "source": r["source"], "created_at": r["created_at"]}
            for r in db.q("SELECT id, label, source, created_at FROM finder_searches ORDER BY id DESC")]


def load_history(hid):
    r = db.q1("SELECT * FROM finder_searches WHERE id=?", (hid,))
    if not r:
        return None
    d = db.jload(r["payload"], {})
    existing = _existing_emails()
    for x in d.get("results", []):
        x["existing"] = bool(x.get("email")) and x["email"] in existing
    d.update(id="h%d" % r["id"], status="done", phase="done", message="", checked=d.get("with_site", 0),
             started=r["created_at"], finished=r["created_at"], error=None, note="", rev=1,
             place_label=d.get("place", ""), limit=len(d.get("results", [])))
    return d


def results_for(jid):
    if str(jid).startswith("h"):
        d = load_history(int(str(jid)[1:]))
        return d["results"] if d else None
    j = JOBS.get(jid)
    return j["results"] if j else None
