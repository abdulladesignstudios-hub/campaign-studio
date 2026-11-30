"""SQLite storage for Campaign Studio. Each thread gets its own connection."""
import json
import os
import sqlite3
import sys
import threading
import time

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FROZEN = bool(getattr(sys, "frozen", False))  # running from the installed .exe
if os.environ.get("CS_DATA_DIR"):
    DATA_DIR = os.environ["CS_DATA_DIR"]
elif FROZEN:
    DATA_DIR = os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "Campaign Studio", "Data")
else:
    DATA_DIR = os.path.join(ROOT_DIR, "data")
DB_PATH = os.path.join(DATA_DIR, "campaign_studio.db")

_local = threading.local()

SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS imap_folders (account_id INTEGER, folder TEXT, uidvalidity TEXT, last_uid INTEGER DEFAULT 0,
  PRIMARY KEY(account_id, folder));
CREATE TABLE IF NOT EXISTS finder_searches (id INTEGER PRIMARY KEY, created_at REAL, label TEXT, source TEXT, payload TEXT);

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  from_name TEXT DEFAULT '',
  provider TEXT DEFAULT 'gmail',
  smtp_host TEXT, smtp_port INTEGER, smtp_security TEXT DEFAULT 'ssl',
  imap_host TEXT, imap_port INTEGER, imap_security TEXT DEFAULT 'ssl',
  username TEXT, password_enc TEXT,
  daily_limit INTEGER DEFAULT 30,
  min_delay INTEGER DEFAULT 5,
  max_delay INTEGER DEFAULT 12,
  ramp_enabled INTEGER DEFAULT 1,
  ramp_start INTEGER DEFAULT 10,
  ramp_step INTEGER DEFAULT 3,
  signature TEXT DEFAULT '',
  status TEXT DEFAULT 'ok',
  last_error TEXT DEFAULT '',
  paused INTEGER DEFAULT 0,
  next_send_at REAL DEFAULT 0,
  imap_uidvalidity TEXT DEFAULT '',
  imap_last_uid INTEGER DEFAULT 0,
  last_checked_at REAL DEFAULT 0,
  imap_error TEXT DEFAULT '',
  created_at REAL
);

CREATE TABLE IF NOT EXISTS lead_lists (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  created_at REAL
);

CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY,
  list_id INTEGER NOT NULL REFERENCES lead_lists(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  first_name TEXT DEFAULT '',
  last_name TEXT DEFAULT '',
  company TEXT DEFAULT '',
  custom TEXT DEFAULT '{}',
  created_at REAL,
  UNIQUE(list_id, email)
);

CREATE TABLE IF NOT EXISTS suppressions (
  email TEXT PRIMARY KEY,
  reason TEXT DEFAULT 'manual',
  created_at REAL
);

CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT DEFAULT 'draft',
  list_ids TEXT DEFAULT '[]',
  account_ids TEXT DEFAULT '[]',
  days TEXT DEFAULT '[0,1,2,3,4]',
  start_time TEXT DEFAULT '09:00',
  end_time TEXT DEFAULT '17:00',
  daily_limit INTEGER DEFAULT 50,
  stop_on_reply INTEGER DEFAULT 1,
  created_at REAL,
  launched_at REAL,
  last_sent_at REAL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS steps (
  id INTEGER PRIMARY KEY,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  delay_days INTEGER DEFAULT 3,
  subject TEXT DEFAULT '',
  body TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS campaign_leads (
  id INTEGER PRIMARY KEY,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  lead_id INTEGER,
  email TEXT NOT NULL,
  status TEXT DEFAULT 'pending',
  account_id INTEGER,
  next_step INTEGER DEFAULT 0,
  next_send_at REAL DEFAULT 0,
  thread_subject TEXT DEFAULT '',
  last_message_id TEXT DEFAULT '',
  refs TEXT DEFAULT '',
  last_sent_at REAL,
  replied_at REAL,
  error TEXT DEFAULT '',
  interest TEXT DEFAULT '',
  UNIQUE(campaign_id, email)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  campaign_id INTEGER,
  campaign_lead_id INTEGER,
  account_id INTEGER,
  direction TEXT,
  lead_email TEXT,
  from_addr TEXT,
  to_addr TEXT,
  step INTEGER,
  subject TEXT,
  body TEXT,
  message_id TEXT,
  in_reply_to TEXT,
  kind TEXT DEFAULT '',
  is_read INTEGER DEFAULT 1,
  created_at REAL
);

CREATE INDEX IF NOT EXISTS idx_cl_campaign ON campaign_leads(campaign_id, status);
CREATE INDEX IF NOT EXISTS idx_cl_email ON campaign_leads(email);
CREATE INDEX IF NOT EXISTS idx_msg_lead ON messages(lead_email);
CREATE INDEX IF NOT EXISTS idx_msg_created ON messages(direction, created_at);
CREATE INDEX IF NOT EXISTS idx_msg_mid ON messages(message_id);
CREATE INDEX IF NOT EXISTS idx_msg_kind ON messages(kind);
CREATE INDEX IF NOT EXISTS idx_leads_list ON leads(list_id);
"""

DEFAULT_SETTINGS = {
    "optout_enabled": "1",
    "optout_text": "P.S. Not interested? Just reply \"unsubscribe\" and I won't email you again.",
    "postal_address": "",
    "paused_all": "0",
    "skip_contacted": "1",
    "company_stop": "1",
}


def conn():
    c = getattr(_local, "conn", None)
    if c is None:
        os.makedirs(DATA_DIR, exist_ok=True)
        c = sqlite3.connect(DB_PATH, timeout=30, isolation_level=None, check_same_thread=False)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA journal_mode=WAL")
        c.execute("PRAGMA foreign_keys=ON")
        c.execute("PRAGMA busy_timeout=30000")
        _local.conn = c
    return c


def init():
    c = conn()
    c.executescript(SCHEMA)
    for k, v in DEFAULT_SETTINGS.items():
        c.execute("INSERT OR IGNORE INTO settings(key, value) VALUES(?, ?)", (k, v))
    for table, col, typ in (("campaigns", "pause_reason", "TEXT DEFAULT ''"), ("campaigns", "bounce_base", "TEXT DEFAULT ''"),
                            ("steps", "variants", "TEXT DEFAULT '[]'"), ("messages", "variant", "INTEGER DEFAULT 0")):
        cols = {r[1] for r in c.execute("PRAGMA table_info(%s)" % table).fetchall()}
        if col not in cols:
            c.execute("ALTER TABLE %s ADD COLUMN %s %s" % (table, col, typ))
    c.execute("CREATE INDEX IF NOT EXISTS idx_msg_campaign ON messages(campaign_id, direction)")
    # leftovers from older versions: the paid edition, the Google Maps extension (incl. its pairing key) and an
    # unused domain cache
    c.execute("DELETE FROM settings WHERE key IN ('ext_key', 'ext_browser', 'sell', 'google_places_key')")
    c.execute("DROP TABLE IF EXISTS domain_checks")


def q(sql, args=()):
    return [dict(r) for r in conn().execute(sql, args).fetchall()]


def q1(sql, args=()):
    r = conn().execute(sql, args).fetchone()
    return dict(r) if r else None


def val(sql, args=(), default=None):
    r = conn().execute(sql, args).fetchone()
    if r is None or r[0] is None:
        return default
    return r[0]


def run(sql, args=()):
    return conn().execute(sql, args).lastrowid


def get_setting(key, default=None):
    v = val("SELECT value FROM settings WHERE key=?", (key,))
    return default if v is None else v


def set_setting(key, value):
    run("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (key, str(value)))


def all_settings():
    return {r["key"]: r["value"] for r in q("SELECT key, value FROM settings")}


def jload(s, default):
    try:
        v = json.loads(s) if s else default
        return v if v is not None else default
    except (ValueError, TypeError):
        return default


def now():
    return time.time()


def local_midnight(ts=None):
    t = time.localtime(ts if ts is not None else time.time())
    return time.mktime((t.tm_year, t.tm_mon, t.tm_mday, 0, 0, 0, 0, 0, -1))
