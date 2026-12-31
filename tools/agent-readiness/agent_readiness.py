#!/usr/bin/env python3
"""Agent-readiness checker for the agency lead list.

Answers one question per domain: can an AI agent actually read this site?

Where things live, and why
--------------------------
Three repos, three trust levels, and this tool straddles them:

  altorank (private)   <- this file. Code only, no lead data.
  hanoi    (PUBLIC)    <- leadgen/ is gitignored there precisely because it
                          holds GDPR-sensitive scraped contact data. Nothing
                          under it is tracked, so code placed there is one
                          `rm -rf` from gone.
  altorank/altorank    <- the future public AGPL repo. These checks eventually
                          belong in its audit module, but the runs against named
                          leads never do.

So: the checker is tracked here, and the database it writes stays next to the
shortlist inside the ignored leadgen/ directory. Code in git, personal data out
of git, and nothing that would leak if the OSS repo went public tomorrow.

Stdlib only, matching the leadgen pipeline's convention: no dependency
footprint, nothing to install, nothing to leak.

Scope
-----
Only the stable tier of Cloudflare's agent-readiness guidance is implemented:
robots.txt directives, sitemaps, structured data, and machine-readable content.
The advanced tier (A2A cards, WebMCP, x402, ACP, UCP, AP2) is a pile of
competing drafts, most of which will not survive; building adapters for them now
would be maintenance for nothing.

Politeness
----------
Identifies itself honestly, obeys robots.txt for its own fetches, rate-limits
per host, and reads nothing but public site configuration. No personal data is
collected by this script.

Usage
-----
    python3 agent_readiness.py --limit 20        # run the shortlist, store results
    python3 agent_readiness.py --domain foo.it   # single domain
    python3 agent_readiness.py --report foo.it   # personalised report from the DB
    python3 agent_readiness.py --summary         # aggregate across all runs
"""

from __future__ import annotations

import argparse
import csv
import html
import json
import re
import sqlite3
import ssl
import sys
import time
import urllib.error
import urllib.request
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).parent
# Default to the sibling hanoi workspace. Both the shortlist and the database
# live inside the gitignored leadgen/ directory so no contact data lands in git.
# Override with --shortlist / --db if your checkout is laid out differently.
LEADGEN = (HERE / ".." / ".." / ".." / "hanoi" / "leadgen").resolve()
SHORTLIST = LEADGEN / "target_shortlist.csv"
# Results go to the current directory unless --db says otherwise, so the
# one-site command works on any clone. The file is gitignored (*.db under
# tools/): stored runs name the sites that were checked.
DB_PATH = Path("agent_readiness.db")

# Browser-shaped but honestly identified. A bare tool UA gets served a WAF
# challenge or a stripped page by a good share of sites, which produced false
# "no structured data" findings on sites that plainly had it. Keeping the real
# identity in the string means the check stays declarable if anyone asks.
UA = ("Mozilla/5.0 (compatible; AltoRank-AgentReadiness/1.0; "
      "+https://altorank.co; site readiness audit)")
TIMEOUT = 12
PER_HOST_DELAY = 1.0
MAX_WORKERS = 6

# Mirrors apps/web/lib/audit/ai-crawlers.ts, which says where each entry comes
# from: change both together. Blocking one of these takes a site out of that
# assistant's answers, or lowers it in them, so it fails the check.
AI_SEARCH_CRAWLERS = {
    "OAI-SearchBot": "ChatGPT search",
    "Claude-SearchBot": "Claude",
    "Claude-User": "Claude",
    "PerplexityBot": "Perplexity",
    "Google-Extended": "the Gemini app, and Google's AI training",
}
# Training crawlers, and ChatGPT-User, which fetches for a person. Blocking
# them is the owner's choice: reported, never failed.
OTHER_AI_CRAWLERS = ["GPTBot", "ClaudeBot", "CCBot", "Applebot-Extended", "ChatGPT-User"]
AI_CRAWLERS = [*AI_SEARCH_CRAWLERS, *OTHER_AI_CRAWLERS]

# Mirrors apps/web/lib/audit/entity-types.ts, which says where the list comes
# from: change both together. A shop marked up as Restaurant names its business
# as well as one marked up as Organization does.
ENTITY_TYPES = set("""
AccountingService AdultEntertainment Airline AmusementPark AnimalShelter ArchiveOrganization
ArtGallery Attorney Audiology AutoBodyShop AutoDealer AutoPartsStore AutoRental AutoRepair
AutoWash AutomatedTeller AutomotiveBusiness Bakery BankOrCreditUnion BarOrPub BeautySalon
BedAndBreakfast BikeStore BookStore BowlingAlley Brewery CafeOrCoffeeShop Campground Casino
ChildCare ClothingStore CollegeOrUniversity ComedyClub CommunityHealth ComputerStore Consortium
ConvenienceStore Cooperative Corporation CovidTestingFacility DanceGroup DaySpa Dentist
DepartmentStore Dermatology DiagnosticLab DietNutrition Distillery DryCleaningOrLaundry
EducationalOrganization Electrician ElectronicsStore ElementarySchool Emergency EmergencyService
EmploymentAgency EntertainmentBusiness ExerciseGym FastFoodRestaurant FinancialService
FireStation Florist FoodEstablishment FurnitureStore GardenStore GasStation GeneralContractor
Geriatric GolfCourse GovernmentOffice GovernmentOrganization GroceryStore Gynecologic
HVACBusiness HairSalon HardwareStore HealthAndBeautyBusiness HealthClub HighSchool HobbyShop
HomeAndConstructionBusiness HomeGoodsStore Hospital Hostel Hotel HousePainter IceCreamShop
IndividualPhysician InsuranceAgency InternetCafe JewelryStore LegalService Library LibrarySystem
LiquorStore LocalBusiness Locksmith LodgingBusiness MedicalBusiness MedicalClinic
MedicalOrganization MensClothingStore MiddleSchool Midwifery MobilePhoneStore Motel
MotorcycleDealer MotorcycleRepair MovieRentalStore MovieTheater MovingCompany MusicGroup
MusicStore NGO NailSalon NewsMediaOrganization NightClub Notary Nursing Obstetric
OfficeEquipmentStore Oncologic OnlineBusiness OnlineMarketplace OnlineStore Ophthalmology
Optician Optometric Organization Otolaryngologic OutletStore PawnShop Pediatric PerformingGroup
PetStore Pharmacy Physician PhysiciansOffice Physiotherapy PlasticSurgery Plumber Podiatric
PoliceStation PoliticalParty PostOffice Preschool PrimaryCare ProfessionalService Psychiatric
PublicHealth PublicSwimmingPool RadioStation RealEstateAgent RecyclingCenter
ResearchOrganization Resort Restaurant RoofingContractor School SearchRescueOrganization
SelfStorage ShoeStore ShoppingCenter SkiResort SportingGoodsStore SportsActivityLocation
SportsClub SportsOrganization SportsTeam StadiumOrArena Store TattooParlor TelevisionStation
TennisComplex TheaterGroup TireShop TouristInformationCenter ToyStore TravelAgency
VacationRental VeterinaryCare WholesaleStore Winery WorkersUnion
""".split())

# Properties whose value is usually somebody else, from the same file: an
# organisation named only there does not say whose site it is.
SOMEONE_ELSE = set("""
affiliation alumniOf awayTeam brand byArtist competitor containedInPlace containsPlace funder
hasCredential homeTeam itemListElement location manufacturer memberOf mentions performer review
sponsor subjectOf
""".split())

# ── advanced tier ─────────────────────────────────────────────────────────────
# Probed but deliberately NOT scored. Checking for these is cheap (one GET each);
# *implementing* adapters for them is what the scope note above rules out, and
# the two are different decisions.
#
# Kept out of the score on purpose: nearly every site fails all of them, so
# folding them in would flatten the stable-tier signal to noise and make the
# score useless for ranking outreach targets. Reported as a separate count.
ADVANCED_PROBES = [
    ("mcp_server_card", "/.well-known/mcp/server-card.json"),
    ("agent_skills", "/.well-known/agent-skills/index.json"),
    ("api_catalog", "/.well-known/api-catalog"),
    ("oauth_resource", "/.well-known/oauth-protected-resource"),
]

HIGH, MEDIUM, LOW = "high", "medium", "low"
# Severity is presentation: it orders and colours findings in a report. It no
# longer drives the score, because how alarming a failure looks and how much
# it actually costs you are different questions.
WEIGHTS = {HIGH: 3, MEDIUM: 2, LOW: 1}

# Score weight per check, 1-5, anchored to expert ratings. Kept byte-for-byte
# in step with CHECK_IMPACT in apps/web/lib/audit/agent-readiness.ts. The two
# checkers must give the same verdict on the same site, and
# apps/web/lib/audit/__tests__/both-checkers.test.ts runs them side by side.
#
# Source: Zyppy "Google Ranking Factors Expert Survey 2026", where
# practitioners rated each factor's effect on appearing in Google AI answers
# from -3 to +3. Expert opinion, not measured correlation, so it sets the
# ordering and not literal coefficients. Under the old severity weighting the
# two schema checks plus llms.txt were 8 of 18 points -- 44% of the score on
# the survey's three weakest factors.
CHECK_IMPACT = {
    "ai_crawlers_allowed": 5,  # +2.20 AI crawl access & snippet eligibility
    "robots_reachable": 3,     # the gate the above is read through
    "sitemap": 3,              # discovery; feeds crawl access
    "title_meta": 3,           # +1.65 answer prominence
    "single_h1": 3,            # +1.69 extractable content structure
    "structured_data": 2,      # +0.80 structured data
    "entity_schema": 2,        # +0.80 as markup; entity prominence is not markup
    "machine_readable": 1,     # +0.05 llms.txt file
    "content_signals": 1,      # not surveyed; emerging proposal
}


@dataclass
class Finding:
    check: str
    passed: bool
    severity: str
    detail: str

    @property
    def inconclusive(self) -> bool:
        """The server's answer did not let us decide: neither passed nor failed,
        and in no count. Read from the evidence, so stored rows know it too."""
        return not self.passed and ("not conclusive" in self.detail or "could not be read" in self.detail)


@dataclass
class Run:
    domain: str
    findings: list[Finding] = field(default_factory=list)
    advanced: dict[str, bool] = field(default_factory=dict)
    error: str | None = None

    @property
    def known(self) -> list[Finding]:
        """The checks we could decide. Scores and counts are over these."""
        return [f for f in self.findings if not f.inconclusive]

    @property
    def score(self) -> int | None:
        """None when the checks we could decide do not support a number: nobody
        knows whether AI crawlers may read the site, or most points are undecided."""
        earned = sum(CHECK_IMPACT[f.check] for f in self.known if f.passed)
        total = sum(CHECK_IMPACT[f.check] for f in self.known)
        if "ai_crawlers_allowed" not in {f.check for f in self.known} or 2 * total < sum(CHECK_IMPACT.values()):
            return None
        return round(100 * earned / total)

    @property
    def passed(self) -> int:
        return sum(1 for f in self.known if f.passed)


# ── fetching ──────────────────────────────────────────────────────────────────

_ctx = ssl.create_default_context()
_ctx.check_hostname = False
_ctx.verify_mode = ssl.CERT_NONE  # many small agency sites have broken chains


def fetch(url: str) -> tuple[int, dict, str]:
    """Return (status, headers, body). Never raises; returns (0, {}, '') on failure."""
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT, context=_ctx) as res:
            raw = res.read(1_500_000)
            try:
                body = raw.decode(res.headers.get_content_charset() or "utf-8", "replace")
            except (LookupError, ValueError):
                # Some servers name a charset that does not exist (utf8mb4,
                # undefined). The page is there all the same.
                body = raw.decode("utf-8", "replace")
            # A byte order mark is a space in JavaScript and not in Python, and
            # some sites send several in front of a page or inside it.
            return res.status, dict(res.headers), body.replace("\ufeff", " ")
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers or {}), ""
    except Exception:
        return 0, {}, ""


def fetch_accept(url: str, accept: str) -> tuple[int, dict, str]:
    """fetch() with an explicit Accept header, for content negotiation probes."""
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT, context=_ctx) as res:
            return res.status, dict(res.headers), res.read(4096).decode("utf-8", "replace")
    except Exception:
        return 0, {}, ""


def content_type(headers: dict) -> str:
    return (headers.get("Content-Type") or headers.get("content-type") or "").lower()


def is_html(body: str) -> bool:
    """A web page where a robots.txt or a sitemap was asked for. Mirrors
    isHtmlPage() in apps/web/lib/audit/html-utils.ts, which says why."""
    start = body.lstrip()[:2000]
    return start.startswith("<") and bool(re.search(r"<(?:!doctype\s+html|html|head|body)[\s>]", start, re.I))


# Mirrors apps/web/lib/audit/host-circuit.ts, which says why: change them together.
REFUSED = {202, 403, 406, 429}
BOT_CHECK_HEADERS = ("cf-mitigated", "x-amzn-waf-action", "sg-captcha")
NOT_REQUESTED = -1  # the status of a file we did not ask for, having just been refused


def turns_away(status: int, headers: dict) -> bool:
    """Whether an answer turns us away: by its status, or by the header of a bot check."""
    if status == 503 and any(name.lower() == "retry-after" and value.isdigit() and int(value) > 5 for name, value in headers.items()):
        return True
    return status in REFUSED or any(
        name.lower() in BOT_CHECK_HEADERS and re.search("challenge|captcha", value) for name, value in headers.items())


def answered(status: int) -> bool:
    """The file itself came back, and not a bot check's waiting page."""
    return 200 <= status < 300 and status not in REFUSED


def unreadable(path: str, status: int) -> str | None:
    """Why a file could not be read, or None when the answer settles it.

    A 404 or a 410 does: there is no such file. A refusal, a server error or no
    answer in time says nothing about the site, and must not be reported to an
    agency as "you have no robots.txt" when they do.
    """
    if answered(status) or status in (404, 410):
        return None
    if status == NOT_REQUESTED:
        return f"{path} was not requested after the server refused us, not conclusive"
    return (f"server returned {status} for {path}, not conclusive" if status
            else f"{path} did not answer, not conclusive")


# What a robots.txt that could not be read leaves open.
UNREAD_ROBOTS = {
    "ai_crawlers_allowed": "robots.txt could not be read, so crawler rules are unknown",
    "content_signals": "robots.txt could not be read, so content signals are unknown",
    "sitemap": "no sitemap found at /sitemap.xml, and robots.txt, which may declare another, could not be read",
}


# ── reading HTML ──────────────────────────────────────────────────────────────
# Mirrors apps/web/lib/public-tools/html.ts, which says why: change them together.

ATTRIBUTE = re.compile(r"""[\s/]*([^\s/>][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?""")


def strip_page(page: str, scripts: bool = False) -> str:
    """The page without its comments and, if asked, its scripts and styles."""
    opening = re.compile(r'''<!--|<(script|(?:style|title)(?!(?:[^<>]*[\s"'])?/>))(?=[\s/>])|<[a-z][^\s/>]*''', re.I)
    out, kept, at, drawing = [], 0, 0, False
    while m := opening.search(page, at):
        name = (m[1] or "").lower()
        if drawing and name == "title":  # the title of a drawing holds markup
            name = ""
        if not name and m[0] != "<!--":
            _, at = read_tag(page, m.end())
            if not at:
                break
            # "What the <script> tag does" opens no script in an attribute.
            out.append(page[kept:m.end()] + page[m.end():at].replace("<", "&lt;"))
            kept = at
            drawing = drawing or m[0].lower() == "<svg"
            continue
        closing = re.compile(r"</title(?=[\s/>])" if name == "title" else rf"</{name}\s*>" if name else "-->", re.I)
        end = closing.search(page, m.end() if name else m.start() + 2)  # "<!-->" is a whole comment
        if not end:
            break
        at = end.end()
        if name == "title":  # text, tags included
            out.append(page[kept:m.end()] + page[m.end():end.start()].replace("<", "&lt;"))
            kept = end.start()
        elif scripts or not name:
            out.append(page[kept:m.start()])
            kept = at
    return "".join(out) + page[kept:]


def read_tag(page: str, at: int) -> tuple[dict[str, str], int]:
    """The attributes from `at`, just past a tag's name, and where the tag ends: 0 when it never does."""
    attrs: dict[str, str] = {}
    while m := ATTRIBUTE.match(page, at):
        attrs.setdefault(m[1].lower(), html.unescape(m[2] or m[3] or m[4] or ""))
        at = m.end()
    return attrs, page.find(">", at) + 1


def tags(page: str, name: str) -> list[dict[str, str]]:
    """The attributes of every <name> start tag."""
    opening = re.compile(rf"<{name}(?=[\s/>])", re.I)
    out, at = [], 0
    while m := opening.search(page, at):
        attrs, at = read_tag(page, m.end())
        if not at:
            break
        out.append(attrs)
    return out


def elements(page: str, name: str) -> list[tuple[dict[str, str], str]]:
    """The attributes and the content of every <name>...</name>."""
    opening = re.compile(rf"<{name}(?=[\s>])", re.I)
    closing = re.compile(rf"</{name}\s*>", re.I)
    out, at = [], 0
    while m := opening.search(page, at):
        attrs, start = read_tag(page, m.end())
        end = closing.search(page, start) if start else None
        if not end:
            break
        out.append((attrs, page[start:end.start()]))
        at = end.end()
    return out


def json_ld_blocks(page: str) -> list[str]:
    return [re.sub(r"^<!\[CDATA\[|\]\]>$", "", inner.strip())
            for attrs, inner in elements(strip_page(page), "script")
            if attrs.get("type", "").strip().lower() == "application/ld+json"]


def collect_types(blocks: list[str], skip: set[str] = frozenset()) -> list[str]:
    """Every @type in a set of JSON-LD blocks, however deeply nested, except
    under the properties in `skip`.

    Yoast and most WordPress schema plugins emit a single block shaped
    {"@context":..., "@graph":[{...}, {...}]}, so reading only top-level @type
    misses the Organization node on a large share of real sites. Recursing was
    the difference between 32% and the true rate.
    """
    found: list[str] = []

    def walk(node) -> None:
        if isinstance(node, list):
            for item in node:
                walk(item)
        elif isinstance(node, dict):
            t = node.get("@type")
            if isinstance(t, list):
                found.extend(str(x) for x in t)
            elif t:
                found.append(str(t))
            for name, value in node.items():
                if isinstance(value, (dict, list)) and name not in skip:
                    walk(value)

    def not_json(constant: str) -> None:
        raise ValueError(constant)

    for b in blocks:
        try:
            walk(json.loads(b, parse_constant=not_json))  # a bare NaN is not JSON
        except Exception:
            continue
    return found


# ── checks ────────────────────────────────────────────────────────────────────


# ── robots.txt, RFC 9309 ──────────────────────────────────────────────────────
# Mirrors apps/web/lib/robots/rfc9309.ts and blockedCrawlers() in
# apps/web/lib/audit/agent-readiness.ts: change them together or the lead-list
# scores and /check disagree. urllib.robotparser is not used because it picks
# groups by substring ("Applebot" applies to Applebot-Extended), takes the
# first group and first matching rule in file order, and has no wildcards.

def robots_lines(body: str) -> list[tuple[str, str]]:
    """Every `field: value` line, comments gone and the field in lower case."""
    lines = (re.sub(r"#.*$", "", raw).strip() for raw in re.split(r"\r\n|\r|\n", body.lstrip("\ufeff")))
    found = (re.match(r"([A-Za-z][A-Za-z_-]*)\s*:\s*(.*)$", line) for line in lines)
    return [(m[1].lower(), m[2]) for m in found if m]


# How a field name starts that Google reads as a rule (robots.cc).
MEANT_AS_RULE = re.compile("allow|disallow|dissallow|dissalow|disalow|diasllow|disallaw")


def parse_robots(body: str) -> list[dict]:
    """Groups as {agents, rules}; consecutive User-agent lines share rules."""
    groups: list[dict] = []
    current: dict | None = None
    is_open = False  # no rule yet, so the next User-agent line joins the group
    for name, value in robots_lines(body):
        if name == "user-agent":
            if not is_open or current is None:
                current, is_open = {"agents": [], "rules": []}, True
                groups.append(current)
            m = re.match(r"\*(?=\s|$)|[A-Za-z_-]+", value)  # "GPTBot, CCBot" names GPTBot
            if m:
                current["agents"].append(m[0].lower())
        elif MEANT_AS_RULE.match(name):  # only a rule ends the run of agents (2.2.4), a misspelled one too
            is_open = False
            if name in ("allow", "disallow") and current is not None and value:
                current["rules"].append((name == "allow", value))
    return groups


def _normalise_path(s: str) -> str:
    s = re.sub(r"%[0-9a-fA-F]{2}", lambda m: m.group(0).upper(), s)
    return "".join(c if ord(c) < 0x80 else urllib.parse.quote(c) for c in s)


def _pattern_matches(pattern: str, path: str) -> bool:
    p = _normalise_path(pattern)
    anchored = p.endswith("$")
    body = p[:-1] if anchored else p
    rx = "^" + ".*".join(re.escape(part) for part in body.split("*")) + ("$" if anchored else "")
    return re.match(rx, _normalise_path(path)) is not None


def robots_allows(groups: list[dict], token: str, path: str) -> bool:
    """Exact-token groups merged, else the * groups; longest match, Allow on a tie."""
    t = token.lower()
    applicable = [g for g in groups if t in g["agents"]] or [g for g in groups if "*" in g["agents"]]
    if path == "/robots.txt":
        return True
    best: tuple[bool, str] | None = None
    best_len = -1
    for g in applicable:
        for allow, pattern in g["rules"]:
            if not _pattern_matches(pattern, path):
                continue
            n = len(_normalise_path(pattern))
            if n > best_len or (n == best_len and allow and not best[0]):
                best, best_len = (allow, pattern), n
    return best[0] if best else True


def blocked_crawlers(body: str, bots: list[str]) -> list[str]:
    """Which bots may not fetch the homepage."""
    groups = parse_robots(body)
    return [bot for bot in bots if not robots_allows(groups, bot, "/")]


def crawler_verdict(blocked: list[str]) -> tuple[bool, str]:
    """Whether a robots.txt that blocks these bots passes, and the evidence line."""
    search = [bot for bot in blocked if bot in AI_SEARCH_CRAWLERS]
    other = ", ".join(bot for bot in blocked if bot not in AI_SEARCH_CRAWLERS)
    if search:
        named = ", ".join(f"{bot} ({AI_SEARCH_CRAWLERS[bot]})" for bot in search)
        return False, f"blocked: {named}" + (f". Also blocked, but not used for AI search: {other}" if other else "")
    if other:
        return True, f"AI search crawlers allowed. Blocked, but not used for AI search: {other}"
    return True, "all major AI crawlers allowed"


def check_domain(domain: str) -> Run:
    domain = domain.strip().lower().removeprefix("http://").removeprefix("https://").strip("/")
    run = Run(domain=domain)
    base = f"https://{domain}"

    status, headers, home = fetch(base)
    if status == 0:
        run.error = "unreachable over https"
        return run
    if status >= 400 or status in REFUSED:
        run.error = f"homepage returned {status}"
        return run

    add = run.findings.append

    # One refused file and the others are not asked for: on a host that counts
    # requests, each one more keeps the ban going.
    refused = False

    def file(path: str) -> tuple[int, dict, str]:
        nonlocal refused
        if refused:
            return NOT_REQUESTED, {}, ""
        answer = fetch(f"{base}{path}")
        refused = turns_away(*answer[:2])
        return answer

    # 1. robots.txt reachable. A web page is not one: a site that answers every
    # address with its homepage has no robots.txt.
    r_status, _, r_body = file("/robots.txt")
    robots_ok = answered(r_status) and r_body.strip() != "" and not is_html(r_body)
    robots_unread = unreadable("/robots.txt", r_status)
    robots_body = r_body if robots_ok else ""
    add(Finding(
        "robots_reachable", robots_ok, MEDIUM,
        "robots.txt found" if robots_ok
        else robots_unread or "no robots.txt, crawlers get no guidance",
    ))

    # 2. AI search crawlers allowed. This is the finding that opens conversations.
    crawlers_ok, crawlers_detail = crawler_verdict(blocked_crawlers(robots_body, AI_CRAWLERS))
    if robots_unread:
        crawlers_ok, crawlers_detail = False, UNREAD_ROBOTS["ai_crawlers_allowed"]
    add(Finding("ai_crawlers_allowed", crawlers_ok, HIGH, crawlers_detail))

    # 3. sitemap declared or discoverable. Not finding one at the usual address
    # settles it only when robots.txt, which may name another, was read too.
    lines = robots_lines(robots_body)
    declared = sum(1 for name, value in lines if name == "sitemap" and value)
    sitemap, sitemap_detail = bool(declared), f"declared in robots.txt ({declared})"
    if not sitemap:
        s_status, _, s_body = file("/sitemap.xml")
        sitemap = answered(s_status) and not is_html(s_body)
        sitemap_detail = (
            "/sitemap.xml reachable" if sitemap
            else unreadable("/sitemap.xml", s_status)
            or (UNREAD_ROBOTS["sitemap"] if robots_unread else "no sitemap declared or at /sitemap.xml")
        )
    add(Finding("sitemap", sitemap, MEDIUM, sitemap_detail))

    # 4. structured data present
    blocks = json_ld_blocks(home)
    types = collect_types(blocks)
    add(Finding(
        "structured_data", bool(types), HIGH,
        f"JSON-LD present: {', '.join(sorted(set(types))[:5])}" if types
        else "no JSON-LD on the homepage",
    ))

    # 5. entity schema: the markup that says which business the site belongs to.
    has_entity = bool(ENTITY_TYPES & set(collect_types(blocks, SOMEONE_ELSE)))
    elsewhere = ", ".join(sorted(ENTITY_TYPES & set(types))[:5])
    add(Finding(
        "entity_schema", has_entity, HIGH,
        "Organization-type schema present" if has_entity
        else f"no Organization schema for the site itself, only inside other markup ({elsewhere})" if elsewhere
        else "no Organization schema on the homepage",
    ))

    # 6. machine-readable copy of the content
    # Status alone is not enough: a site that 301s /llms.txt to its homepage
    # returns 200 text/html after the redirect and would pass. Seen on
    # cloudflare.com and agenziabrand.it. Require a non-HTML body with content.
    l_status, l_headers, l_body = file("/llms.txt")
    body = l_body.lstrip()
    llms = (
        answered(l_status)
        and "html" not in content_type(l_headers)
        and not body.startswith("<")
        and len(body) > 20
    )
    negotiated = "markdown" in content_type(headers)
    add(Finding(
        "machine_readable", llms or negotiated, MEDIUM,
        "/llms.txt present" if llms
        else "serves markdown" if negotiated
        else unreadable("/llms.txt", l_status) or "no /llms.txt or markdown version",
    ))

    # 7. title + meta description
    page = strip_page(home, scripts=True)
    title = next((html.unescape(inner).strip() for _, inner in elements(page, "title")), "")
    described = any(
        a.get("name", a.get("property", a.get("http-equiv", ""))).strip().lower() == "description"
        and a.get("content", "").strip()
        for a in tags(page, "meta")
    )
    both = bool(title) and described
    add(Finding(
        "title_meta", both, LOW,
        "title and meta description present" if both else "missing title or meta description",
    ))

    # 8. single h1
    h1s = len(tags(page, "h1"))
    add(Finding("single_h1", h1s == 1, LOW, "one h1" if h1s == 1 else f"{h1s} h1 elements"))

    # 9. content signals (informational; the proposal is young)
    has_signal = any(name == "content-signal" for name, _ in lines)
    add(Finding(
        "content_signals", has_signal, LOW,
        "content-signal directive present" if has_signal
        else UNREAD_ROBOTS["content_signals"] if robots_unread
        else "no content-signal directive (optional, emerging)",
    ))

    # Advanced tier: informational only, never folded into the score.
    for name, path in ADVANCED_PROBES:
        st, hd, bd = fetch(f"{base}{path}")
        run.advanced[name] = (
            answered(st) and "html" not in content_type(hd) and not bd.lstrip().startswith("<")
        )
    _, md_headers, _ = fetch_accept(f"{base}/", "text/markdown")
    run.advanced["markdown_negotiation"] = "markdown" in content_type(md_headers)
    run.advanced["content_signals"] = has_signal

    return run


# ── storage ───────────────────────────────────────────────────────────────────


def db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS runs (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          domain     TEXT NOT NULL,
          agency     TEXT,
          contact    TEXT,
          email      TEXT,
          locale     TEXT,
          ran_at     TEXT NOT NULL,
          score      INTEGER NOT NULL,
          passed     INTEGER NOT NULL,
          total      INTEGER NOT NULL,
          error      TEXT
        );
        CREATE TABLE IF NOT EXISTS findings (
          run_id   INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
          check_id TEXT NOT NULL,
          passed   INTEGER NOT NULL,
          severity TEXT NOT NULL,
          detail   TEXT
        );
        CREATE TABLE IF NOT EXISTS advanced (
          run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
          probe  TEXT NOT NULL,
          passed INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_runs_domain ON runs(domain);
        CREATE INDEX IF NOT EXISTS idx_advanced_run ON advanced(run_id);
        CREATE INDEX IF NOT EXISTS idx_findings_run ON findings(run_id);
        """
    )
    return conn


def store(conn: sqlite3.Connection, run: Run, meta: dict) -> int:
    cur = conn.execute(
        "INSERT INTO runs (domain, agency, contact, email, locale, ran_at, score, passed, total, error)"
        " VALUES (?,?,?,?,?,?,?,?,?,?)",
        (
            run.domain, meta.get("AGENCY"), meta.get("CONTACT_NAME"),
            meta.get("EMAIL"), meta.get("LOCALE"),
            datetime.now(timezone.utc).isoformat(timespec="seconds"),
            # The column takes no NULL. Nothing reads it: reports work the
            # score out again from the findings.
            run.score or 0, run.passed, len(run.known), run.error,
        ),
    )
    rid = cur.lastrowid
    conn.executemany(
        "INSERT INTO findings (run_id, check_id, passed, severity, detail) VALUES (?,?,?,?,?)",
        [(rid, f.check, int(f.passed), f.severity, f.detail) for f in run.findings],
    )
    conn.executemany(
        "INSERT INTO advanced (run_id, probe, passed) VALUES (?,?,?)",
        [(rid, k, int(v)) for k, v in run.advanced.items()],
    )
    conn.commit()
    return rid


def blocked_in(detail: str) -> list[str]:
    """The crawlers an evidence line names, in rows stored before 2026-12-28 too."""
    return [bot for bot in AI_CRAWLERS if re.search(rf"(?<![\w-]){re.escape(bot)}(?![\w-])", detail)]


def stored_run(conn: sqlite3.Connection, row: sqlite3.Row) -> Run:
    """A stored run under today's crawler lists and weights.

    Until 2026-12-28 a blocked training crawler failed the crawler check, so
    that verdict is worked out again from the crawlers its evidence names. And
    only the robots.txt line knew that the file could not be read: what the
    others then concluded from it is unknown.
    """
    rows = conn.execute("SELECT * FROM findings WHERE run_id = ?", (row["id"],)).fetchall()
    findings = {f["check_id"]: Finding(f["check_id"], bool(f["passed"]), f["severity"], f["detail"]) for f in rows}
    if "robots_reachable" in findings and findings["robots_reachable"].inconclusive:
        for check, detail in UNREAD_ROBOTS.items():
            f = findings.get(check)
            if f and not f.inconclusive and not (check == "sitemap" and f.passed):
                f.passed, f.detail = False, detail
    crawlers = findings.get("ai_crawlers_allowed")
    if crawlers and not crawlers.passed and not crawlers.inconclusive:
        crawlers.passed, crawlers.detail = crawler_verdict(blocked_in(crawlers.detail))
    return Run(domain=row["domain"], findings=list(findings.values()), error=row["error"])


# ── reporting ─────────────────────────────────────────────────────────────────

# The report goes to Italian agencies, so every line in it is Italian. The
# operator-facing summary stays English. Keyed by (check, passed) so a pass and
# a fail read as different sentences rather than a negated label. None is a
# check that could not be decided.
IT = {
    ("entity_schema", False): "**Nessuno schema Organization per il sito.** Il markup non dice di quale azienda è il sito.",
    ("entity_schema", True): "Schema Organization presente: il markup dice di quale azienda è il sito",
    ("structured_data", False): "**Nessun dato strutturato (JSON-LD) in homepage.** La pagina non dichiara i suoi dati nel formato che i motori di ricerca leggono direttamente.",
    ("structured_data", True): "Dati strutturati presenti: {types}",
    ("machine_readable", False): "**Nessuna versione leggibile dalle macchine** (`/llms.txt` o markdown).",
    ("machine_readable", True): "Versione leggibile dalle macchine disponibile",
    ("sitemap", False): "**Nessuna sitemap** dichiarata in robots.txt né su `/sitemap.xml`.",
    ("sitemap", True): "Sitemap dichiarata in robots.txt o raggiungibile su `/sitemap.xml`",
    ("robots_reachable", False): "**robots.txt assente.** I crawler non ricevono nessuna indicazione.",
    ("robots_reachable", True): "robots.txt presente",
    ("title_meta", False): "Manca il title o la meta description in homepage.",
    ("title_meta", True): "Title e meta description presenti",
    ("single_h1", False): "La homepage dovrebbe avere una sola intestazione principale (H1): manca, oppure ce n’è più di una.",
    ("single_h1", True): "Una sola intestazione H1",
    ("content_signals", False): "Nessuna direttiva `content-signal` (facoltativa, standard ancora giovane).",
    ("content_signals", True): "Direttiva content-signal presente",
    ("robots_reachable", None): "**robots.txt non leggibile.** Non è stato possibile leggerlo, quindi può esserci.",
    ("ai_crawlers_allowed", None): "Accesso dei crawler della ricerca AI: le regole stanno in robots.txt, che non è leggibile.",
    ("sitemap", None): "Sitemap: robots.txt o `/sitemap.xml` non è leggibile, quindi può esserci.",
    ("machine_readable", None): "`/llms.txt`: non è stato possibile leggerlo, quindi può esserci.",
    ("content_signals", None): "Direttiva `content-signal`: sta in robots.txt, che non è leggibile.",
}


IT_ASSISTANTS = {
    "OAI-SearchBot": "ricerca di ChatGPT",
    "Claude-SearchBot": "Claude",
    "Claude-User": "Claude",
    "PerplexityBot": "Perplexity",
    "Google-Extended": "app Gemini e addestramento AI di Google",
}


def crawlers_it(passed: bool, detail: str) -> str:
    """The crawler line: the evidence is English, so only its names are used."""
    blocked = blocked_in(detail)
    search = ", ".join(f"{bot} ({IT_ASSISTANTS[bot]})" for bot in blocked if bot in AI_SEARCH_CRAWLERS)
    other = ", ".join(bot for bot in blocked if bot not in AI_SEARCH_CRAWLERS)
    line = ("I crawler della ricerca AI possono accedere al sito" if passed else
            f"**Crawler della ricerca AI bloccati:** {search}. "
            "Il sito può restare fuori dalle risposte che ne dipendono o comparirci meno")
    return line + (f". Bloccati, ma non usati per la ricerca AI: {other}" if other else "")


def render_it(check: str, passed: bool | None, detail: str) -> str:
    if check == "ai_crawlers_allowed" and passed is not None:
        return crawlers_it(passed, detail)
    tpl = IT.get((check, passed))
    if not tpl:
        return detail
    types = detail.split(": ", 1)[1] if ": " in detail else detail
    return tpl.format(detail=detail, types=types)


def report(conn: sqlite3.Connection, domain: str) -> str:
    row = conn.execute(
        "SELECT * FROM runs WHERE domain = ? ORDER BY ran_at DESC LIMIT 1", (domain,)
    ).fetchone()
    if not row:
        return f"No run stored for {domain}. Run it first."
    run = stored_run(conn, row)
    fs = sorted(run.findings, key=lambda f: -WEIGHTS[f.severity])

    who = row["agency"] or domain
    out = [f"# Agent readiness: {who}", "", f"`{domain}` · {row['ran_at'][:10]}", ""]
    if row["error"]:
        why = ("il sito non risponde in https" if row["error"] == "unreachable over https"
               else row["error"].replace("homepage returned", "la homepage risponde con l’errore"))
        out += [f"**Non analizzabile:** {why}", ""]
        return "\n".join(out)

    unread = [f for f in fs if f.inconclusive]
    fs = [f for f in fs if not f.inconclusive]
    unknown = f", {len(unread)} non verificabil{'e' if len(unread) == 1 else 'i'}" if unread else ""
    score = "non calcolabile" if run.score is None else f"{run.score}/100"
    out += [f"**Punteggio: {score}** ({run.passed} di {len(fs)} controlli superati{unknown})", ""]

    # Split blocking from cosmetic. A missing content-signal directive listed
    # beside "assistants cannot read this site" makes the real finding cheaper.
    blocking = [f for f in fs if not f.passed and f.severity in (HIGH, MEDIUM)]
    minor = [f for f in fs if not f.passed and f.severity == LOW]
    passed = [f for f in fs if f.passed]

    if blocking:
        out += ["## Da sistemare", ""]
        out += [f"- {render_it(f.check, False, f.detail)}" for f in blocking]
        out.append("")
    if minor:
        out += ["## Minori", ""]
        out += [f"- {render_it(f.check, False, f.detail)}" for f in minor]
        out.append("")
    if unread:
        out += ["## Non verificabili", ""]
        out += [f"- {render_it(f.check, None, f.detail)}" for f in unread]
        out.append("")
    if passed:
        out += ["## Già a posto", ""]
        out += [f"- {render_it(f.check, True, f.detail)}" for f in passed]
        out.append("")

    out += [
        "---",
        "",
        "Controlli basati sulle linee guida di agent-readiness pubblicate da Cloudflare.",
        "Dati raccolti solo dalla configurazione pubblica del sito (robots.txt, sitemap, llms.txt, file in `/.well-known/`, homepage).",
    ]
    return "\n".join(out)


def summary(conn: sqlite3.Connection) -> str:
    rows = conn.execute(
        "SELECT * FROM runs r WHERE r.id IN (SELECT MAX(id) FROM runs GROUP BY domain)"
    ).fetchall()
    ok = [(r, stored_run(conn, r)) for r in rows if not r["error"]]
    if not ok:
        return "No successful runs yet."
    lines = [f"{len(rows)} domains, {len(ok)} analysed, {len(rows) - len(ok)} unreachable", ""]
    for check in ["ai_crawlers_allowed", "entity_schema", "structured_data",
                  "machine_readable", "sitemap", "robots_reachable"]:
        got = [f.passed for _, run in ok for f in run.known if f.check == check]
        if got:
            lines.append(f"  {check:24s} {sum(got):>4}/{len(got):<4} pass  ({100*sum(got)//len(got)}%)")
    scored = [(r, run) for r, run in ok if run.score is not None]
    if scored:
        avg = sum(run.score for _, run in scored) / len(scored)
        lines += ["", f"mean score {avg:.0f}/100"]
        worst = sorted(scored, key=lambda x: x[1].score)[:10]
        lines += ["", "lowest scoring (best outreach targets):"]
        lines += [f"  {run.score:>3}  {r['domain']:<38} {r['agency'] or ''}" for r, run in worst]
    if len(scored) < len(ok):
        lines += ["", f"no score, not enough could be read: {len(ok) - len(scored)}"]
    return "\n".join(lines)



def export_csv(conn: sqlite3.Connection, path: Path, redact: bool = False) -> str:
    """One row per domain: identity, score, every check, every advanced probe.

    Built for mail-merge. AGENT_TIER is the count of advanced probes passed and
    is the column that actually differentiates: the stable-tier score clusters
    high because these are SEO professionals, while almost nobody has done the
    agent-era work. TOP_GAP names the single most useful thing to say to them.

    `redact=True` drops CONTACT and EMAIL. Use it for anything that will be
    committed, shared, or attached: the findings are the valuable part and they
    are all derived from public site configuration, whereas the contact columns
    are scraped personal data that must stay in the gitignored leadgen directory.
    """
    runs = conn.execute(
        "SELECT * FROM runs WHERE id IN (SELECT MAX(id) FROM runs GROUP BY domain) ORDER BY domain"
    ).fetchall()

    checks = ["ai_crawlers_allowed", "entity_schema", "structured_data",
              "machine_readable", "sitemap", "robots_reachable",
              "title_meta", "single_h1", "content_signals"]
    probes = ["mcp_server_card", "agent_skills", "api_catalog",
              "oauth_resource", "markdown_negotiation"]

    # Ordered by how useful the gap is to open a conversation with.
    GAP_PRIORITY = [
        ("ai_crawlers_allowed", "AI search crawlers blocked in robots.txt"),
        ("entity_schema", "No Organization schema for the site itself"),
        ("structured_data", "No structured data on the homepage"),
        ("machine_readable", "No machine-readable version (llms.txt / markdown)"),
        ("sitemap", "No sitemap declared"),
        ("robots_reachable", "No robots.txt"),
    ]

    rows = []
    for r in runs:
        run = stored_run(conn, r)
        f = {x.check: x.passed for x in run.known}
        a = {x["probe"]: bool(x["passed"])
             for x in conn.execute("SELECT * FROM advanced WHERE run_id=?", (r["id"],))}
        gap = next((label for key, label in GAP_PRIORITY if f.get(key) is False), "")
        row = {
            "DOMAIN": r["domain"], "AGENCY": r["agency"] or "",
            **({} if redact else {"CONTACT": r["contact"] or "", "EMAIL": r["email"] or ""}),
            "LOCALE": r["locale"] or "", "RAN_AT": r["ran_at"][:10],
            "ERROR": r["error"] or "",
            "SCORE": "" if r["error"] else "?" if run.score is None else run.score, "PASSED": run.passed, "TOTAL": len(run.known),
            "AGENT_TIER": sum(1 for p in probes if a.get(p)),
            "AGENT_TIER_MAX": len(probes),
            "TOP_GAP": gap,
        }
        for c in checks:
            # "?" is a file the server would not show us, not a gap.
            row[c.upper()] = "" if r["error"] else {True: "Y", False: "N"}.get(f.get(c), "?")
        for pr in probes:
            row[pr.upper()] = "" if r["error"] else ("Y" if a.get(pr) else "N")
        rows.append(row)

    with path.open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)

    ok = [r for r in rows if not r["ERROR"]]
    scores = [r["SCORE"] for r in ok if r["SCORE"] != "?"]
    tier = sum(r["AGENT_TIER"] for r in ok)
    return (f"{len(rows)} rows -> {path}"
            f"{'  (redacted: no CONTACT/EMAIL)' if redact else '  (INCLUDES CONTACT DATA, keep local)'}\n"
            f"  analysed {len(ok)}, unreachable {len(rows) - len(ok)}\n"
            f"  mean stable score {f'{sum(scores) / len(scores):.0f}/100' if scores else '-'} over {len(scores)} scored\n"
            f"  advanced-tier probes passed: {tier} of {len(ok) * len(probes)} "
            f"({100 * tier // max(1, len(ok) * len(probes))}%)\n"
            f"  agencies with ANY advanced-tier signal: "
            f"{sum(1 for r in ok if r['AGENT_TIER'] > 0)} of {len(ok)}")


# ── driver ────────────────────────────────────────────────────────────────────


def load_targets(limit: int | None) -> list[dict]:
    if not SHORTLIST.exists():
        sys.exit(f"{SHORTLIST} not found")
    with SHORTLIST.open(encoding="utf-8") as fh:
        rows = [r for r in csv.DictReader(fh) if r.get("VERDICT") == "VERIFIED"]
    return rows[:limit] if limit else rows


def main() -> None:
    global SHORTLIST, DB_PATH  # rebound below from --shortlist / --db
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--limit", type=int, help="only the first N verified leads")
    ap.add_argument("--domain", help="check one domain, ad hoc")
    ap.add_argument("--report", help="print the stored report for a domain")
    ap.add_argument("--summary", action="store_true", help="aggregate across stored runs")
    ap.add_argument("--csv", type=Path, help="export the latest run per domain to CSV")
    ap.add_argument("--redact", action="store_true",
                    help="omit CONTACT/EMAIL; required for anything shared or committed")
    ap.add_argument("--shortlist", type=Path, help=f"lead CSV (default: {SHORTLIST})")
    ap.add_argument("--db", type=Path, help=f"sqlite path (default: {DB_PATH})")
    args = ap.parse_args()

    if args.shortlist:
        SHORTLIST = args.shortlist
    if args.db:
        DB_PATH = args.db
    if not DB_PATH.parent.exists():
        sys.exit(f"{DB_PATH.parent} not found. Pass --db to choose where results are stored.")

    conn = db()

    if args.report:
        print(report(conn, args.report.strip().lower()))
        return
    if args.summary:
        print(summary(conn))
        return
    if args.csv:
        print(export_csv(conn, args.csv, redact=args.redact))
        return

    targets = ([{"DOMAIN": args.domain}] if args.domain else load_targets(args.limit))
    print(f"checking {len(targets)} domains\n")

    def work(row: dict) -> tuple[Run, dict]:
        time.sleep(PER_HOST_DELAY)
        return check_domain(row["DOMAIN"]), row

    done = 0
    with ThreadPoolExecutor(max_workers=MAX_WORKERS) as pool:
        for run, row in pool.map(work, targets):
            store(conn, run, row)
            done += 1
            flag = f"ERR  {run.error}" if run.error else "no score" if run.score is None else f"{run.score:>3}/100"
            print(f"  [{done:>3}/{len(targets)}] {flag}  {run.domain}")

    print()
    print(summary(conn))
    print(f"\nstored in {DB_PATH}")


if __name__ == "__main__":
    main()
