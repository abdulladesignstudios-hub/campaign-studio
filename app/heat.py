"""Hot leads: which businesses most likely need what YOU sell.

The user picks "What do you sell?" once. Every business found on Google Maps is then marked
hot / warm / cold from simple, public signals: its Google rating and reviews, and what its
website shows (how old it is, whether it works on phones, online booking, hiring, social links).
"""
import re
import time

# what the user sells -> label shown in the picker
SELLS = [
    ("web", "Websites & web design"),
    ("marketing", "Marketing, SEO & reviews"),
    ("booking", "Booking & business software"),
    ("hiring", "Recruiting & staffing"),
    ("established", "Supplies & services for established businesses"),
    ("new", "Services for new businesses"),
    ("any", "Something else (don't sort)"),
]
SELL_KEYS = {k for k, _ in SELLS}

# online booking tools: a link to one of these means the business already takes bookings online
BOOKING_HOSTS = ("fresha.com", "gettimely.com", "timely.com", "setmore.com", "booksy.com", "vagaro.com", "mindbodyonline.com",
                 "calendly.com", "acuityscheduling.com", "squareup.com/appointments", "square.site", "simplybook", "hotdoc.com.au",
                 "healthengine.com.au", "cliniko.com", "nookal.com", "halaxy.com", "zocdoc.com", "opentable.", "resdiary.com",
                 "sevenrooms.com", "quandoo.", "bookwell", "phorest.com", "shortcuts.net.au", "kitomba.com", "zenoti.com",
                 "booker.com", "schedulicity.com", "styleseat.com", "treatwell.", "appointy.com", "youcanbook.me", "tidycal.com",
                 "jane.app", "janeapp.com", "practicebetter", "doctolib.", "booking.com", "mingley.com.au", "mase.cloud",
                 "servicem8.com", "tradify", "housecallpro.com", "jobber.com", "getjobber.com", "bookeo.com", "checkfront.com",
                 "rezdy.com", "fareharbor.com", "toasttab.com", "order.online", "mylocalsalon",
                 # dental and medical schedulers
                 "nexhealth.com", "localmed.com", "flexbook.me", "getweave.com", "weave.com", "yapiapp.com", "modento.io",
                 "lighthouse360.com", "solutionreach.com", "carestack.com", "opencare.com", "zocdoc", "patientpop.com",
                 "practo.com", "dentalhub", "doctible.com", "demandforce.com", "rev360", "birdeye.com/schedule",
                 "healthgrades.com", "mytime.com", "booknow", "appointment.", "appointments.", "/book-online", "/booking",
                 "/schedule-appointment", "/request-appointment", "/appointment-request", "/online-booking", "/book-now")
BOOK_TEXT = re.compile(r"\b(book (online|now|an? appointment|your (appointment|visit|table))|book appointment|online booking|make a booking|"
                       r"reserve (online|a table)|schedule (online|now|an? appointment|your (appointment|visit))|schedule appointment|"
                       r"request (an )?appointment|appointment request|make an? appointment|appointments? online)\b", re.I)
HIRING_HREF = re.compile(r"/(careers?|jobs|vacanc(y|ies)|join-?(our|the)-?team|work-?(with|for)-?us|employment|we-?are-?hiring|recruitment)(/|\.|$|\?)", re.I)
HIRING_TEXT = re.compile(r"\b(we'?re hiring|we are hiring|now hiring|join our team|current vacancies|careers at|job openings)\b", re.I)
JOB_BOARDS = ("seek.com.au", "indeed.", "careers.", "jobs.", "workable.com", "bamboohr.com", "lever.co", "greenhouse.io",
              "employmenthero.com", "applynow.", "recruitee.com", "breezy.hr", "jobadder.com")
PARKED = re.compile(r"\b(coming soon|under construction|website (is )?(coming|under)|domain (is )?for sale|buy this domain|"
                    r"this domain (is|may be)|parked (free|domain)|site (is )?(currently )?(down|unavailable|under maintenance)|"
                    r"account (has been )?suspended)\b", re.I)
HREF = re.compile(r"""<a\s[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>(.*?)</a>""", re.I | re.S)
SRC = re.compile(r"""<(?:iframe|script)\s[^>]*src\s*=\s*["']([^"']+)["']""", re.I)
TAGS = re.compile(r"<script.*?</script>|<style.*?</style>|<[^>]+>", re.I | re.S)


def site_signals(page, final_url):
    """What the home page shows. Only facts that matter to someone selling to this business."""
    page = page or ""
    links = HREF.findall(page)
    hrefs = [h.strip() for h, _ in links] + SRC.findall(page)
    low = " ".join(hrefs).lower()
    text = re.sub(r"\s+", " ", TAGS.sub(" ", page)).strip()
    link_text = " ".join(re.sub(r"<[^>]+>", " ", t) for _, t in links)
    booking = next((h for h in BOOKING_HOSTS if h in low), "")
    return {
        "https": (final_url or "").lower().startswith("https://"),
        "mobile": bool(re.search(r"""<meta[^>]+name\s*=\s*["']?viewport""", page, re.I)),
        "parked": bool(PARKED.search(text[:4000])) and len(text) < 2500,
        "booking": (booking.split("/")[0].strip(".") or "yes") if booking else ("yes" if BOOK_TEXT.search(link_text) or BOOK_TEXT.search(text) else ""),
        "hiring": bool(any(HIRING_HREF.search(h) for h in hrefs) or HIRING_TEXT.search(text)
                       or any(b in h.lower() for h in hrefs for b in JOB_BOARDS)),
        # a page built entirely by scripts shows us almost nothing: don't guess what it lacks
        "thin": len(text) < 400,
        "social": bool(re.search(r"(facebook|instagram)\.com/(?!sharer|share|dialog|plugins|tr\b)", low)),
    }


def _int(v):
    try:
        return int(re.sub(r"[^\d]", "", str(v)) or "x")
    except ValueError:
        return None


def _float(v):
    try:
        return float(str(v).replace(",", "."))
    except ValueError:
        return None


def score(r, sell):
    """(heat, reasons) for one business. heat: "hot" | "warm" | "cold" | "" (not scored)."""
    if not sell or sell == "any" or sell not in SELL_KEYS or r.get("status") == "closed":
        return "", []
    reviews = _int(r.get("reviews"))
    rating = _float(r.get("rating"))
    if reviews is None and rating is None:
        reviews = 0              # no stars and no count: no reviews yet
    # stars but no count: Google Maps hid the count (signed out of Google), so it's unknown, not zero
    sig = r.get("signals") or {}
    st = r.get("status")
    checked = bool(sig)               # their website was read
    has_site = bool(r.get("website"))
    now = time.localtime().tm_year
    year = r.get("year")
    hot, warm, cold = [], [], []

    if sell == "web":
        if has_site and st == "error":
            hot.append("Website won't load")
        if sig.get("parked"):
            hot.append("Website just says “coming soon”")
        if r.get("platform_site"):
            hot.append("Only has a booking-site page, no website of their own")
        if st == "social":
            hot.append("Only has a social media page, no website")
        if checked and not sig.get("mobile"):
            hot.append("Website isn't made for phones")
        if year and year <= now - 6:
            hot.append("Website last updated %d" % year)
        elif year and year <= now - 3:
            warm.append("Website from %d" % year)
        if checked and not sig.get("https"):
            warm.append("No padlock (not secure)")
        if not has_site and st != "social":
            (warm if (reviews or 0) >= 20 else cold).append("No website, but busy: %d reviews" % reviews if (reviews or 0) >= 20 else "No website")
        if checked and not (hot or warm):
            cold.append("Website looks up to date")

    elif sell == "marketing":
        if rating is not None and (reviews is None or reviews >= 5) and rating < 4.0:
            hot.append("Low rating: %.1f★" % rating)
        elif rating is not None and (reviews is None or reviews >= 5) and rating < 4.4:
            warm.append("Rating could be better: %.1f★" % rating)
        if reviews is not None and reviews < 20:
            hot.append("Only %d reviews" % reviews if reviews else "No Google reviews yet")
        elif reviews is not None and reviews < 60:
            warm.append("Only %d reviews" % reviews)
        if checked and not sig.get("social") and not sig.get("thin"):
            warm.append("No Facebook or Instagram on their website")
        if not (hot or warm):
            cold.append("Already strong on Google: %s" % ", ".join(x for x in (
                "%d reviews" % reviews if reviews else "", "%.1f★" % rating if rating else "") if x) or "Already strong on Google")

    elif sell == "booking":
        if sig.get("booking") or r.get("platform_site") or r.get("maps_booking"):
            cold.append("Already takes bookings online")
        elif checked and not sig.get("thin"):
            hot.append("No online booking on their website")
        elif not has_site or st == "social":
            warm.append("No website, so no online booking")
        else:
            cold.append("Couldn't read their website")

    elif sell == "hiring":
        if sig.get("hiring"):
            hot.append("Hiring right now")
        if (reviews or 0) >= 150:
            (warm if not hot else hot).append("Big and busy: %d reviews" % reviews)
        if not (hot or warm):
            cold.append("No sign they're hiring")

    elif sell in ("established", "new") and reviews is None:
        return "", ["Sign in to Google so Maps shows how many reviews they have"]

    elif sell == "established":
        if (reviews or 0) >= 100 and (rating or 0) >= 4.0:
            hot.append("Well established: %d reviews, %.1f★" % (reviews, rating))
        elif (reviews or 0) >= 30:
            warm.append("Established: %d reviews" % reviews)
        else:
            cold.append("Small or new: %d reviews" % (reviews or 0))

    elif sell == "new":
        if reviews < 10:
            hot.append("Looks new: %s" % ("%d reviews so far" % reviews if reviews else "no reviews yet"))
        elif reviews < 30:
            warm.append("Fairly new: %d reviews" % reviews)
        else:
            cold.append("Established: %d reviews" % reviews)

    if not (hot or warm or cold):
        cold.append("Nothing stood out")
    if hot:
        return "hot", hot + warm
    if warm:
        return "warm", warm
    return "cold", cold


def apply(results, sell):
    """Mark every result in place, and say how many of each. "hidden_reviews": Google Maps hid the number
    of reviews (it does that when you're signed out of Google), so the review-based picks are weaker."""
    n = {"hot": 0, "warm": 0, "cold": 0}
    rated = hidden = 0
    for r in results or []:
        h, why = score(r, sell)
        r["heat"], r["heat_why"] = h, why
        if h:
            n[h] += 1
        if str(r.get("rating") or "").strip():
            rated += 1
            hidden += not str(r.get("reviews") or "").strip()
    n["hidden_reviews"] = bool(sell in ("marketing", "hiring", "established", "new") and rated >= 3 and hidden >= rated * 0.8)
    return n
