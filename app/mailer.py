"""Email building, personalization, SMTP sending and connection testing."""
import html
import imaplib
import random
import re
import smtplib
import socket
import ssl
import time
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid

import db
import secure

PROVIDERS = {
    "gmail": {"label": "Gmail", "smtp_host": "smtp.gmail.com", "smtp_port": 465, "smtp_security": "ssl",
              "imap_host": "imap.gmail.com", "imap_port": 993, "imap_security": "ssl"},
    "outlook": {"label": "Outlook / Hotmail", "smtp_host": "smtp-mail.outlook.com", "smtp_port": 587,
                "smtp_security": "starttls", "imap_host": "outlook.office365.com", "imap_port": 993,
                "imap_security": "ssl"},
    "zoho": {"label": "Zoho Mail", "smtp_host": "smtp.zoho.com", "smtp_port": 465, "smtp_security": "ssl",
             "imap_host": "imap.zoho.com", "imap_port": 993, "imap_security": "ssl"},
    "yahoo": {"label": "Yahoo Mail", "smtp_host": "smtp.mail.yahoo.com", "smtp_port": 465, "smtp_security": "ssl",
              "imap_host": "imap.mail.yahoo.com", "imap_port": 993, "imap_security": "ssl"},
}

TIMEOUT = 30


# ---------------------------------------------------------------- personalization

VAR_RE = re.compile(r"\{\{\s*([^{}]+?)\s*\}\}")
SPIN_RE = re.compile(r"\{([^{}]*\|[^{}]*)\}")


def norm_key(name):
    k = re.sub(r"[^a-z0-9]+", "_", (name or "").strip().lower()).strip("_")
    return k


def lead_vars(lead, account=None):
    v = {}
    if lead:
        custom = db.jload(lead.get("custom"), {})
        for k, val in custom.items():
            v[norm_key(k)] = str(val or "").strip()
        for k in ("email", "first_name", "last_name", "company"):
            v[k] = str(lead.get(k) or "").strip()
        full = (v.get("first_name", "") + " " + v.get("last_name", "")).strip()
        v.setdefault("full_name", full)
        v.setdefault("name", full)
        if v.get("email") and "@" in v["email"]:
            v.setdefault("domain", v["email"].split("@", 1)[1])
    if account:
        sender = (account.get("from_name") or "").strip()
        v["sender_name"] = sender
        v["sender_first_name"] = sender.split(" ")[0] if sender else ""
        v["sender_email"] = account.get("email", "")
    v["day_of_week"] = time.strftime("%A")
    return v


def render(text, variables, rng=None, missing=None):
    """Fill {{variables}} (with optional {{var|fallback}}) and spin {a|b|c} choices."""
    rng = rng or random
    text = text or ""

    def var_sub(m):
        inner = m.group(1)
        parts = [p.strip() for p in inner.split("|")]
        key = norm_key(parts[0])
        if key == "random" and len(parts) > 1:
            return rng.choice(parts[1:])
        if key == "signature":
            return "{{signature}}"
        value = variables.get(key, "")
        if value:
            return value
        if len(parts) > 1:
            return parts[1]
        if missing is not None:
            missing.add(parts[0])
        return ""

    text = VAR_RE.sub(var_sub, text)
    for _ in range(10):
        new = SPIN_RE.sub(lambda m: rng.choice(m.group(1).split("|")), text)
        if new == text:
            break
        text = new
    return text


def compose_body(body, account, settings):
    sig = (account.get("signature") or "").strip() if account else ""
    if "{{signature}}" in body:
        body = body.replace("{{signature}}", sig)
    elif sig:
        body = body.rstrip() + "\n\n" + sig
    if settings.get("optout_enabled", "1") == "1" and settings.get("optout_text", "").strip():
        body = body.rstrip() + "\n\n" + settings["optout_text"].strip()
    if settings.get("postal_address", "").strip():
        body = body.rstrip() + "\n\n" + settings["postal_address"].strip()
    return body.strip() + "\n"


URL_RE = re.compile(r"(https?://[^\s<>\"]+|www\.[^\s<>\"]+)")


def text_to_html(text):
    out = []
    for line in text.split("\n"):
        esc = html.escape(line)
        esc = URL_RE.sub(lambda m: '<a href="%s">%s</a>' % (
            m.group(1) if m.group(1).startswith("http") else "http://" + m.group(1), m.group(1)), esc)
        out.append(esc)
    return '<div dir="ltr">' + "<br>\n".join(out) + "</div>"


def build_message(account, to_addr, subject, body, in_reply_to="", references=""):
    msg = EmailMessage()
    domain = account["email"].split("@", 1)[1] if "@" in account["email"] else "localhost"
    mid = make_msgid(domain=domain)
    msg["From"] = formataddr((account.get("from_name") or "", account["email"]))
    msg["To"] = to_addr
    msg["Subject"] = subject
    msg["Date"] = formatdate(localtime=True)
    msg["Message-ID"] = mid
    if in_reply_to:
        msg["In-Reply-To"] = in_reply_to
        msg["References"] = (references + " " + in_reply_to).strip() if in_reply_to not in references else references
    msg["List-Unsubscribe"] = "<mailto:%s?subject=unsubscribe>" % account["email"]
    msg.set_content(body)
    msg.add_alternative(text_to_html(body), subtype="html")
    return msg, mid


# ---------------------------------------------------------------- connections

def account_password(account):
    return secure.decrypt(account.get("password_enc", ""))


def smtp_connect(cfg, password):
    host, port, sec = cfg["smtp_host"], int(cfg["smtp_port"]), cfg.get("smtp_security", "ssl")
    ctx = ssl.create_default_context()
    if sec == "ssl":
        s = smtplib.SMTP_SSL(host, port, timeout=TIMEOUT, context=ctx)
    else:
        s = smtplib.SMTP(host, port, timeout=TIMEOUT)
        s.ehlo()
        if sec == "starttls":
            s.starttls(context=ctx)
            s.ehlo()
    if password:
        s.login(cfg.get("username") or cfg["email"], password)
    return s


def imap_connect(cfg, password):
    host, port, sec = cfg["imap_host"], int(cfg["imap_port"]), cfg.get("imap_security", "ssl")
    if sec == "ssl":
        m = imaplib.IMAP4_SSL(host, port, ssl_context=ssl.create_default_context(), timeout=TIMEOUT)
    else:
        m = imaplib.IMAP4(host, port, timeout=TIMEOUT)
        if sec == "starttls":
            m.starttls(ssl_context=ssl.create_default_context())
    m.login(cfg.get("username") or cfg["email"], password)
    return m


def send(account, msg, to_addr):
    s = smtp_connect(account, account_password(account))
    try:
        s.send_message(msg, from_addr=account["email"], to_addrs=[to_addr])
    finally:
        try:
            s.quit()
        except Exception:
            pass


def friendly_error(exc, provider="gmail", where="smtp"):
    """Turn technical errors into plain English."""
    text = str(exc)
    if isinstance(exc, (smtplib.SMTPAuthenticationError,)) or (
            isinstance(exc, imaplib.IMAP4.error) and re.search(r"auth|credential|login|invalid", text, re.I)):
        if provider == "gmail":
            return ("Gmail did not accept the password. Use a 16-letter App Password "
                    "(not your normal Gmail password). See the steps in 'Add account'.")
        if provider == "outlook":
            return ("Outlook refused the login. Microsoft has turned off password logins for most personal "
                    "Outlook/Hotmail accounts, so this kind of account may not work. Gmail works best.")
        return "The email provider did not accept the username or password."
    if isinstance(exc, (smtplib.SMTPConnectError, smtplib.SMTPServerDisconnected)):
        return "The mail server didn't answer properly (it may be busy for a moment). Campaign Studio tries again in a few minutes."
    if isinstance(exc, (socket.gaierror,)):
        return "Could not reach the mail server. Check your internet connection and the server name."
    if isinstance(exc, (socket.timeout, TimeoutError)):
        return "The mail server took too long to answer. Check your internet connection and try again."
    if isinstance(exc, ConnectionRefusedError):
        return "The mail server refused the connection. Check the server name and port."
    if isinstance(exc, ssl.SSLError):
        return "Secure connection failed. Check the port and security setting."
    if "daily user sending" in text.lower() or "5.4.5" in text:
        return "Gmail's daily sending limit was reached. Sending from this account resumes tomorrow."
    return text[:300] or exc.__class__.__name__


def test_connection(cfg, password):
    """Returns dict with smtp/imap results."""
    result = {"smtp_ok": False, "imap_ok": False, "smtp_error": "", "imap_error": ""}
    provider = cfg.get("provider", "custom")
    try:
        s = smtp_connect(cfg, password)
        try:
            s.quit()
        except Exception:
            pass
        result["smtp_ok"] = True
    except Exception as e:  # noqa: BLE001
        result["smtp_error"] = friendly_error(e, provider, "smtp")
    try:
        m = imap_connect(cfg, password)
        try:
            m.logout()
        except Exception:
            pass
        result["imap_ok"] = True
    except Exception as e:  # noqa: BLE001
        result["imap_error"] = friendly_error(e, provider, "imap")
    return result
