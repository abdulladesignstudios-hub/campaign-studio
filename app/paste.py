"""Reads a list of businesses pasted from anywhere: an AI chat (Gemini, ChatGPT, Claude), a spreadsheet, a web page
or plain notes, and picks out each business's name, website and email.

Handles the shapes AI tools usually answer in:
  - tables:          | Business | Website | Email |      (and the |---| line under the header)
  - numbered lists:  1. **Smile Dental** - smiledental.com - info@smiledental.com
  - blocks:          1. Smile Dental
                        Website: smiledental.com
                        Email: info@smiledental.com
  - spreadsheet rows copied from Excel or Google Sheets (tabs) and CSV text
"""
import csv
import io
import re

EMAIL = re.compile(r"[A-Za-z0-9][A-Za-z0-9._%+-]{0,63}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,18}")
URL = re.compile(r"(?:https?://|www\.)[^\s<>()\[\]|,;\"']+", re.I)
# a bare domain like smiledental.com, smile-dental.com.au or kowalski.pl (not part of an email address). In loose text
# it must end in a known ending or any two-letter country code written in lowercase (so "Mr.Ed" is not a website).
GTLDS = ("com|net|org|biz|info|co|io|ai|me|tv|app|dev|xyz|pro|club|online|site|website|web|page|link|space|top|one|plus|"
         "shop|store|boutique|fashion|style|jewelry|beauty|hair|salon|spa|fit|fitness|yoga|golf|dance|music|art|gallery|"
         "photo|photography|design|graphics|studio|agency|media|digital|marketing|tech|software|systems|network|cloud|"
         "solutions|services|consulting|company|group|partners|ventures|capital|fund|finance|money|tax|accountant|"
         "insurance|law|legal|lawyer|attorney|dental|dentist|health|clinic|care|doctor|medical|hospital|pharmacy|vet|"
         "pet|pets|restaurant|cafe|coffee|bar|pub|pizza|kitchen|menu|wine|beer|hotel|travel|tours|events|wedding|"
         "flowers|florist|garden|farm|bio|eco|green|energy|solar|house|homes|land|estate|properties|realty|rentals|"
         "construction|builders|contractors|roofing|plumbing|cleaning|repair|auto|cars|academy|school|education|"
         "center|centre|works|world|global|today|life|live|news|london|nyc|berlin|paris|tokyo|sydney|melbourne|dubai|"
         "africa|asia|eu")
DOMAIN = re.compile(r"(?<![@\w.-])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:(?:" + GTLDS + r")|(?-i:[a-z]{2}))"
                    r"(?:\.(?-i:[a-z]{2}))?)(?:/[^\s<>()\[\]|,;\"']*)?(?![\w@-])", re.I)
# a value that sits under a "Website" heading: any domain-shaped value counts, whatever its ending
ANY_DOMAIN = re.compile(r"^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}\.?(?:/[^\s<>()\[\]|,;\"']*)?$", re.I)
PHONE = re.compile(r"(?<![\w])(?:\+?\d[\d\s().-]{6,}\d)(?![\w])")
MD_LINK = re.compile(r"\[([^\]]*)\]\(([^)\s]+)\)")
NUMBERED = re.compile(r"^\s*(?:\d{1,4}[.)]|[-*•·▪◦‣–])\s+")
KEY_VALUE = re.compile(r"^\s*(?:[-*•·]\s*)?\**([A-Za-z][A-Za-z /&'-]{1,30}?)\**\s*[:：]\s*(.+)$")

# which column holds what, from the words in its header
FIELDS = [
    ("email", re.compile(r"e-?mail|mail address|contact email", re.I)),
    ("website", re.compile(r"web|site|url|domain|link|homepage", re.I)),
    ("first_name", re.compile(r"first\s*name|contact\s*name|owner|contact person|^contact$|^name of contact|manager|dentist name|doctor", re.I)),
    ("phone", re.compile(r"phone|tel|mobile|cell|number", re.I)),
    ("address", re.compile(r"address|location|suburb|city|area|street", re.I)),
    ("category", re.compile(r"category|type|industry|specialt|service|niche", re.I)),
    ("name", re.compile(r"business|company|practice|clinic|name|organi[sz]ation|firm|shop|store|restaurant|brand|title|^lead", re.I)),
]
NOT_A_VALUE = re.compile(r"^(?:n/?a|none|not (?:listed|available|found|public(?:ly)?(?: listed| available)?)|unknown|-+|—|tbd|"
                         r"no (?:email|website)|not provided|contact form(?: only)?|\?|null)$", re.I)
SKIP_LINE = re.compile(r"^(?:here (?:is|are)|sure[,!]|below (?:is|are)|i (?:found|couldn|can)|note:|disclaimer|please (?:note|verify)|"
                       r"these (?:are|were)|let me know|would you like|i hope|keep in mind|important:|sources?:)", re.I)


def _clean(s):
    s = MD_LINK.sub(lambda m: m.group(2) if URL.match(m.group(2)) and (not m.group(1) or "." in m.group(1)) else m.group(1), s or "")
    s = re.sub(r"\*\*|__|`|\[\d+\]", "", s)          # bold, code marks, citation numbers like [1]
    s = re.sub(r"<[^>]+>", " ", s)
    return re.sub(r"\s+", " ", s).strip(" \t-–—:|*")


def _value(s):
    s = _clean(s)
    return "" if NOT_A_VALUE.match(s) else s


def _website(s, labelled=False):
    """The website in s. labelled: s sits under a "Website" heading, so any domain-shaped value counts."""
    s = _clean(s)
    m = URL.search(s)
    if m:
        u = m.group(0).rstrip(".,)")
    else:
        m = DOMAIN.search(s.replace("mailto:", ""))
        if m and not EMAIL.search(s[max(0, m.start() - 1):m.end() + 1]):
            u = m.group(0).rstrip(".,)")
        elif labelled and ANY_DOMAIN.match(s) and "@" not in s:
            u = s.rstrip(".,)")
        else:
            return ""
    if not re.match(r"^https?://", u, re.I):
        u = "https://" + u
    return u


def _email(s):
    m = EMAIL.search(_clean(s).replace("mailto:", " "))
    return m.group(0).lower().rstrip(".") if m else ""


def _field_of(header):
    h = _clean(header).lower()
    if not h:
        return None
    for key, rx in FIELDS:
        if rx.search(h):
            return key
    return None


def _from_cells(cells, mapping):
    row = {}
    for i, key in mapping.items():
        if i >= len(cells) or not key:
            continue
        raw = cells[i]
        if key == "email":
            v = _email(raw)
        elif key == "website":
            v = _website(raw, labelled=True)
        else:
            v = _value(raw)
        if v and not row.get(key):
            row[key] = v
    # anything the headers didn't name: an email or website sitting in another column
    for c in cells:
        if not row.get("email") and _email(c):
            row["email"] = _email(c)
        if not row.get("website") and not _email(c) and _website(c):
            row["website"] = _website(c)
    return row


def _from_line(line):
    """One business written on one line, in any order: name, website, email, phone."""
    text = _clean(NUMBERED.sub("", line))
    email = _email(text)
    site = _website(text.replace(email, " ")) if email else _website(text)
    name = URL.sub(" ", text.replace(email, " ") if email else text)
    if site:
        name = re.sub(re.escape(re.sub(r"^https?://", "", site)), " ", name, flags=re.I)
    name = re.sub(r"(?i)\b(?:website|site|web|email|e-mail|phone|tel|contact)\s*[:：]?", " ", name)
    name = PHONE.sub(" ", name)
    name = re.split(r"\s[-–—|•·]\s|\s\(|[,;]\s", name.strip())[0]
    name = re.sub(r"\s+", " ", name).strip(" -–—:|,;()")
    phone = PHONE.search(text.replace(email, " ") if email else text)
    return {"name": name[:200], "email": email, "website": site, "phone": phone.group(0).strip() if phone else ""}


def _split_table_line(line):
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|"):
        s = s[:-1]
    return [c.strip() for c in s.split("|")]


def _rows_from_grid(grid):
    """A table (from an AI's | | lines, tabs or CSV). Uses the header row when there is one."""
    grid = [r for r in grid if any(c.strip() for c in r)]
    if not grid:
        return []
    head = [_field_of(c) for c in grid[0]]
    has_header = sum(1 for h in head if h) >= 2 and not any(_email(c) for c in grid[0])
    if has_header:
        mapping = {}
        used = set()
        for i, h in enumerate(head):
            # "Business name" and "Contact name": the first name-ish column is the business
            if h == "first_name" and "name" not in used and not any(x == "name" for x in head):
                h = "name"
            if h and h not in used:
                mapping[i] = h
                used.add(h)
        if "name" not in used:
            free = [i for i in range(len(grid[0])) if i not in mapping]
            if free:
                mapping[free[0]] = "name"
        body = grid[1:]
    else:
        mapping = None
        body = grid
    out = []
    for cells in body:
        if mapping:
            row = _from_cells(cells, mapping)
        else:
            row = _from_line(" - ".join(c for c in cells if c.strip()))
            if cells and _value(cells[0]) and not _email(cells[0]) and not _website(cells[0]):
                row["name"] = _value(cells[0])
        out.append(row)
    return out


def parse(text):
    """Returns a list of {name, website, email, phone, address, category, first_name} (only the keys it found)."""
    text = (text or "").replace("\r\n", "\n").replace("\r", "\n").replace(" ", " ")
    lines = [ln.rstrip() for ln in text.split("\n")]
    rows = []

    # 1) an AI table: lines with | between cells
    table = [ln for ln in lines if ln.count("|") >= 2]
    if len(table) >= 2:
        grid = [_split_table_line(ln) for ln in table if not re.match(r"^\s*\|?\s*:?-{2,}", ln)]
        rows = _rows_from_grid(grid)
    # 2) spreadsheet rows (tabs) or CSV with a header
    elif sum(1 for ln in lines if "\t" in ln) >= 2:
        rows = _rows_from_grid([ln.split("\t") for ln in lines if "\t" in ln])
    elif lines and lines[0].count(",") >= 1 and sum(1 for c in lines[0].split(",") if _field_of(c)) >= 2:
        rows = _rows_from_grid(list(csv.reader(io.StringIO("\n".join(ln for ln in lines if ln.strip())))))
    else:
        # 3) a numbered list or blocks of "Key: value" lines
        cur = None

        def flush():
            if cur and (cur.get("name") or cur.get("email") or cur.get("website")):
                rows.append(dict(cur))

        for ln in lines:
            if not ln.strip():
                continue
            plain = _clean(ln)
            if not plain or (SKIP_LINE.match(plain) and not _email(plain) and not _website(plain)):
                continue
            kv = KEY_VALUE.match(ln)
            key = _field_of(kv.group(1)) if kv else None
            if kv and key and not re.match(r"^\s*\d{1,4}[.)]\s", ln):
                v = kv.group(2)
                val = _email(v) if key == "email" else _website(v, labelled=True) if key == "website" else _value(v)
                if key == "name" and re.search(r"contact|owner|person|dentist|doctor", kv.group(1), re.I):
                    key = "first_name"
                if key == "name" and (cur is None or cur.get("name")):
                    flush()   # "Business name: …" opens the next business
                    cur = {}
                if cur is None:
                    cur = {}
                if val and not cur.get(key):
                    cur[key] = val
                continue
            starts_new = bool(NUMBERED.match(ln)) or cur is None or (not ln.startswith((" ", "\t")) and (
                cur.get("email") or cur.get("website")))
            item = _from_line(ln)
            if starts_new:
                flush()
                cur = {k: v for k, v in item.items() if v}
            else:
                for k, v in item.items():
                    if v and not cur.get(k) and k != "name":
                        cur[k] = v
                if not cur.get("name") and item.get("name"):
                    cur["name"] = item["name"]
        flush()

    out, seen = [], set()
    for r in rows:
        r = {k: (v or "").strip()[:300] for k, v in r.items() if v and str(v).strip()}
        if r.get("email") and not r.get("name"):
            r["name"] = r["email"].partition("@")[2].split(".")[0].replace("-", " ").title()
        if not r.get("name") and r.get("website"):
            r["name"] = re.sub(r"^www\.", "", re.sub(r"^https?://", "", r["website"])).split("/")[0].split(".")[0].replace("-", " ").title()
        if not r.get("name") or len(r["name"]) < 2 or SKIP_LINE.match(r["name"]):
            continue
        if not (r.get("email") or r.get("website")) and len(r["name"].split()) > 12:
            continue   # a sentence, not a business
        key = (r.get("email") or r.get("website") or r["name"]).lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(r)
    return out
