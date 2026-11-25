"""Checks an email address before it's ever used, without sending anything.

Most home internet blocks the port that would let us ask a mail server "does this mailbox exist?", so this checks
everything that can be checked from any computer:
  - the address is written correctly, isn't a typo of a big provider (gmial.com) and isn't a throwaway inbox
  - it isn't a placeholder from a website template (info@yourdomain.com, name@example.com)
  - its domain really has a mail server (no mail server = every email to it bounces)
The email finder then adds how sure it is that the address belongs to the business (an address found on the
business's own website, at its own domain, is the safest kind there is).
"""
import os
import random
import re
import socket
import struct
import subprocess
import threading
import time

import engine

# big providers: always receive email, no need to look them up
KNOWN_OK = {"gmail.com", "googlemail.com", "yahoo.com", "yahoo.com.au", "yahoo.co.uk", "yahoo.co.in", "yahoo.ca", "ymail.com",
            "hotmail.com", "hotmail.com.au", "hotmail.co.uk", "outlook.com", "outlook.com.au", "live.com", "live.com.au",
            "msn.com", "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "zoho.com", "gmx.com",
            "bigpond.com", "bigpond.net.au", "optusnet.com.au", "iinet.net.au", "tpg.com.au", "btinternet.com",
            "comcast.net", "att.net", "sbcglobal.net", "verizon.net", "fastmail.com"}
DISPOSABLE = {"mailinator.com", "guerrillamail.com", "guerrillamail.net", "sharklasers.com", "10minutemail.com",
              "temp-mail.org", "tempmail.net", "tempail.com", "yopmail.com", "trashmail.com", "getnada.com", "dispostable.com",
              "maildrop.cc", "throwawaymail.com", "fakeinbox.com", "mintemail.com", "mohmal.com", "emailondeck.com",
              "burnermail.io", "spamgourmet.com", "mailnesia.com", "tempmailo.com", "minuteinbox.com", "tempr.email",
              "discard.email", "mailpoof.com", "emailfake.com", "spambox.us", "33mail.com"}
# addresses that come with website templates and demo content, never a real business's inbox
PLACEHOLDER_DOMAINS = {"example.com", "example.org", "example.net", "domain.com", "yourdomain.com", "yoursite.com",
                       "yourwebsite.com", "yourcompany.com", "yourbusiness.com", "company.com", "website.com", "mysite.com",
                       "email.com", "test.com", "sample.com", "doe.com", "mydomain.com", "domain.com.au", "website.com.au",
                       "yourdomain.com.au", "companyname.com", "businessname.com"}
# (only the unmistakable ones: generic words like info@ or email@ can be a real business's inbox)
PLACEHOLDER_LOCAL = re.compile(r"^(john\.?doe|jane\.?doe|your\.?name|your\.?email|your\.?address|first\.?name|"
                               r"first\.?last|firstname\.?lastname|name\.?surname)$", re.I)
SYNTAX = re.compile(r"^[a-z0-9](?:[a-z0-9._%+'-]{0,62}[a-z0-9_-])?@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,18}$")

_cache = {}
_lock = threading.Lock()
CHECK = True   # tests switch DNS lookups off


# ---------------------------------------------------------------- a tiny DNS client
# Windows' nslookup asks only the first DNS server, which at home is often an IPv6 one that doesn't answer. So we
# ask the same servers Windows uses ourselves: IPv4 ones first, then public ones as a last resort.
_servers = None


def dns_servers():
    global _servers
    if _servers is not None:
        return _servers
    found = []
    try:
        if os.name == "nt":
            out = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command",
                                  "(Get-DnsClientServerAddress | ForEach-Object { $_.ServerAddresses }) -join ' '"],
                                 capture_output=True, text=True, timeout=20, creationflags=0x08000000).stdout or ""
            found = out.split()
        else:
            with open("/etc/resolv.conf") as f:
                found = [ln.split()[1] for ln in f if ln.startswith("nameserver") and len(ln.split()) > 1]
    except Exception:  # noqa: BLE001
        found = []
    v4 = [s for s in found if re.match(r"^\d+\.\d+\.\d+\.\d+$", s) and not s.startswith(("127.", "0."))]
    v6 = [s for s in found if ":" in s and not s.lower().startswith(("fec0", "::1"))]
    order = []
    for s in v4 + ["1.1.1.1", "8.8.8.8"] + v6:
        if s not in order:
            order.append(s)
    _servers = order
    return order


def _dns_name(data, off):
    labels, end, hops = [], None, 0
    while True:
        n = data[off]
        if n & 0xC0 == 0xC0:          # pointer to a name earlier in the message
            if end is None:
                end = off + 2
            off = ((n & 0x3F) << 8) | data[off + 1]
            hops += 1
            if hops > 30:
                raise ValueError("loop")
            continue
        off += 1
        if n == 0:
            break
        labels.append(data[off:off + n].decode("ascii", "replace"))
        off += n
    return ".".join(labels), (end if end is not None else off)


def dns_mx(domain, server, timeout=3.0):
    """Ask one DNS server for a domain's mail servers. Returns (rcode, [(preference, host)])."""
    tid = random.randrange(65536)
    q = struct.pack(">HHHHHH", tid, 0x0100, 1, 0, 0, 0)
    for label in domain.split("."):
        b = label.encode("idna")
        q += bytes([len(b)]) + b
    q += b"\0" + struct.pack(">HH", 15, 1)
    fam = socket.AF_INET6 if ":" in server else socket.AF_INET
    with socket.socket(fam, socket.SOCK_DGRAM) as s:
        s.settimeout(timeout)
        s.sendto(q, (server, 53))
        while True:
            data, _ = s.recvfrom(4096)
            if len(data) >= 12 and struct.unpack(">H", data[:2])[0] == tid:
                break
    _tid, flags, qd, an, _ns, _ar = struct.unpack(">HHHHHH", data[:12])
    off = 12
    for _ in range(qd):
        _, off = _dns_name(data, off)
        off += 4
    mx = []
    for _ in range(an):
        _, off = _dns_name(data, off)
        rtype, _rclass, _ttl, rdlen = struct.unpack(">HHIH", data[off:off + 10])
        off += 10
        if rtype == 15:
            mx.append((struct.unpack(">H", data[off:off + 2])[0], _dns_name(data, off + 2)[0]))
        off += rdlen
    return flags & 0x0F, mx


def _lookup(domain):
    for server in dns_servers()[:5]:
        try:
            rcode, mx = dns_mx(domain, server)
        except Exception:  # noqa: BLE001  (no answer from this server: try the next)
            continue
        if rcode == 3:
            return "no"                 # the domain doesn't exist
        if rcode != 0:
            continue                    # this server had a problem: ask another
        if mx and all(h in ("", ".") for _p, h in mx):
            return "no"                 # "null MX": the domain announces it takes no email
        return "yes" if mx else "no"    # the domain exists but has no mail server
    return None


def mail_servers(domain):
    """"yes" (it has mail servers), "no" (it doesn't exist, or says it takes no email) or None (couldn't tell)."""
    domain = (domain or "").lower().strip(".")
    hit = _cache.get(domain)
    if hit and time.time() - hit[0] < 24 * 3600:
        return hit[1]
    result = _lookup(domain)
    if result is not None:
        with _lock:
            _cache[domain] = (time.time(), result)
        return result
    out = engine._nslookup(domain, "mx")   # last resort: Windows' own tool
    if out is not None:
        low = out.lower()
        if "non-existent domain" in low or "nxdomain" in low:
            result = "no"
        elif re.search(r"mail exchanger = (\(root\)|\.\s*$)", low, re.M):
            result = "no"          # "null MX": this domain announces it takes no email
        elif "mail exchanger" in low:
            result = "yes"
        elif "responsible mail addr" in low or "primary name server" in low:
            result = "no"          # the domain exists but has no mail server
    if result is not None:
        with _lock:
            _cache[domain] = (time.time(), result)
    return result


def check(addr):
    """Returns (verdict, reason). verdict: "ok" (fine to email), "unsure" (couldn't check the domain right now)
    or "bad" (would bounce, or isn't a real business inbox: never use it)."""
    a = (addr or "").strip().lower()
    if not SYNTAX.match(a) or ".." in a or ".@" in a:
        return "bad", "Not a valid email address"
    local, _, dom = a.partition("@")
    if dom in engine.TYPO_DOMAINS:
        return "bad", "Typo in the address (did they mean @%s?)" % engine.TYPO_DOMAINS[dom]
    if dom in DISPOSABLE:
        return "bad", "A throwaway inbox"
    if dom in PLACEHOLDER_DOMAINS or PLACEHOLDER_LOCAL.match(local):
        return "bad", "A placeholder from a website template, not a real inbox"
    if dom in KNOWN_OK or not CHECK or not engine.DOMAIN_CHECK:
        return "ok", ""
    ms = mail_servers(dom)
    if ms == "no":
        return "bad", "%s has no mail server, so email to it bounces" % dom
    if ms is None:
        return "unsure", "Couldn't check %s just now" % dom
    return "ok", ""
