#!/usr/bin/env python3
"""
Dr. Islam Akef Ebeid - Consolidated Morning News Backend Pipeline
Loops over enabled rows in `newssources` (RSS, academic API queries, email inbox),
summarizes and categorizes each item using data/interest_profile.json and Gemini
(with deterministic local fallback), extracts detailed administrative action items
into `portal_tasks`, stores results in `news_items`, and syncs private portal bundles.
"""

import argparse
import codecs
import concurrent.futures
import gzip
import hashlib
import html as html_lib
import json
import math
import re
import sqlite3
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta
from email.utils import parsedate_to_datetime
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from build_interest_profile import (
    DB_PATH,
    IGNORED_DOMAINS,
    PROFILE_PATH,
    REPO_ROOT,
    UTILITY_NON_NEWS_DOMAINS,
    call_gemini_json,
    collect_corpus,
    ensure_news_tables,
    generate_interest_profile,
    get_config_value,
    seed_newssources,
)

USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
ACAD_USER_AGENT = "MorningNewsPipeline/1.0 (https://iebeid.github.io; mailto:islam.akef@gmail.com)"
VALID_CATEGORIES = {"global", "regional", "local_us", "local_eg", "tech", "health", "faith", "culture", "personal_admin", "science_latest", "science_sota", "sports", "hiking"}

EVENTS_TOPIC = "Conferences, Events & Publishers News"
GNN_TOPIC = "Graph Neural Networks"

SECTION_TOPICS = {
    "global": [
        "Geopolitics & Diplomacy",
        "Global Economy & Markets",
        "International Security & Counter-Terrorism",
        "Humanitarian & UN Affairs",
    ],
    "regional": [
        "US Politics & Policy",
        "US Economy & Finance",
        "Middle East & North Africa (MENA)",
    ],
    "local_us": [
        "Dallas, Denton, Austin & Houston",
        "Texas State, Economy & Civic",
        "Texas Community & Culture",
    ],
    "local_eg": [
        "الاقتصاد والأسواق",
        "السياسة والحكومة",
        "التعليم والجامعات",
        "التكنولوجيا والعلوم",
        "الصحة والمجتمع",
        "الثقافة والفن والتراث",
        "الشأن العربي والدولي",
        "الشأن الديني والفكر",
    ],
    "tech": [
        "AI, LLMs & Platforms",
        "Software, Cloud & Cybersecurity",
        "Semiconductors, Hardware & Enterprise",
        "Startups, Industry & Digital Economy",
    ],
    "health": [
        "Medicine, Clinical Care & Public Health",
        "Mental Health, Fitness & Society",
        "Biotech, Genetics & Nutrition",
    ],
    "faith": [
        "Quran, Hadith & Spirituality",
        "Islamic Scholarship & Ethics",
        "Muslim Community & Institutions",
        "Interfaith, Theology & World Religions",
    ],
    "culture": [
        "Poetry & Verse",
        "Literature, Books & Essays",
        "Visual Arts, Museums & Heritage",
        "Music, Film & Cultural Criticism",
    ],
    "personal_admin": [
        "Action Required & Deadlines",
        "University & Teaching",
        "Research & Grants",
        "Finance & Accounts",
        "Newsletters & Digests",
        "Personal & Logistics",
    ],
    "science": [
        "Biomedical AI & Bioinformatics",
        GNN_TOPIC,
        "AI, LLMs & Machine Learning",
        "Data Engineering, Graphs & Systems",
        "Natural, Climate & Behavioral Sciences",
        "Higher Ed & Research Policy",
        EVENTS_TOPIC,
    ],
    "sports": [
        "Soccer",
        "Basketball",
        "Ping Pong",
        "Karate",
    ],
    "hiking": [
        "Trails & Routes",
        "National Parks & Destinations",
        "Outdoor Photography & Gear",
    ],
}

_SCIENCE_PAPER_HOSTS_RE = re.compile(
    r"(arxiv|openalex|europe pmc|pubmed|biorxiv|medrxiv|\bfrontiers\b|semanticscholar|semantic scholar|crossref|"
    r"nature\.com|\bnature\s+(?:machine|computational|scientific|biotechnology|medicine|communications|methods|reviews|portfolio)\b|"
    r"science\.org|google scholar|american psychological association)",
    re.I,
)
_SCIENCE_EVENTS_RE = re.compile(
    r"\b(conference|symposium|workshop|call for papers|cfp|annual meeting|annual conference|conference program|"
    r"volume \d+.*issue \d+|special issue|magazine|awards?|honored with|peer review|publisher|publishing|"
    r"retraction|retracted|sham journals?|springer nature|elsevier|scholarone|scholarly kitchen|postdoctoral|"
    r"faculty position|tenure|rail license|proceedings|registration open|keynote|submission deadline|"
    r"abet|ischools|webinar|summit|colloquium|open access)\b",
    re.I,
)
_SCIENCE_EVENTS_SOURCES_RE = re.compile(
    r"(retraction watch|scholarly kitchen|academic publishers|ai & bioinformatics conferences|scholarone|abet|ischools)",
    re.I,
)
_GNN_RE = re.compile(
    r"\b(graph neural networks?|gnns?|graph convolutional|gcn\b|graph attention|gat\b|message[- ]passing neural|"
    r"graph transformer|graph representation learning|graph autoencoder|graph diffusion|equivariant graph|"
    r"heterogeneous graph|dynamic graph neural|spatio[- ]temporal graph|graph foundation model|graphsage|mpnn)\b",
    re.I,
)
_BIO_RE = re.compile(
    r"\b(protein|proteom|genom|bioinform|biomed|medic|clinic|health|cancer|tumor|cell|cellular|drug|"
    r"molecul|patient|neuro|brain|disease|mass spec|metabol|pharma|hospital|oncolog|patholog|dna|rna|"
    r"gene|alzheimer|cardio|immun|viral|microb|ecmo|epigen|transcriptom|membrane|histolog|radiolog)\b",
    re.I,
)


def strip_tags(s: str) -> str:
    txt = html_lib.unescape(str(s or ""))
    txt = re.sub(r"<[^>]+>", " ", txt)
    return re.sub(r"\s+", " ", txt).strip()


def make_dedupe_hash(title: str, url: str = "") -> str:
    norm_t = re.sub(r"[^a-z0-9\u0600-\u06FF]+", "", (title or "").lower())[:120]
    norm_u = (url or "").strip().lower().split("?")[0]
    raw = f"{norm_u}|{norm_t}" if norm_u else norm_t
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:24]


def norm_title_key(title: str) -> str:
    return re.sub(r"[^a-z0-9\u0600-\u06FF]+", "", (title or "").lower())[:70]


_STOP_TOKENS = {
    "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
    "has", "have", "had", "not", "but", "into", "over", "after", "about", "your",
    "our", "new", "via", "more", "than", "also", "its", "their", "his", "her",
    "review", "email", "dec", "jan", "feb", "mar", "apr", "may", "jun", "jul",
    "aug", "sep", "oct", "nov", "today", "tomorrow",
}


def title_tokens(text: str) -> set:
    clean = re.sub(r"\[Inbox:[^\]]*\]", " ", str(text or ""), flags=re.I)
    toks = re.findall(r"[a-z0-9\u0600-\u06FF]{3,}", clean.lower())
    return {t for t in toks if t not in _STOP_TOKENS}


def jaccard_sim(a: set, b: set) -> float:
    if not a or not b:
        return 0.0
    inter = len(a & b)
    if inter == 0:
        return 0.0
    return inter / float(len(a | b))


def has_garbled_text(s: str) -> bool:
    txt = str(s or "")
    if not txt:
        return False
    if "\ufffd" in txt:
        return True
    if re.search(r"(?:Ø[\x80-\xbf]|Ù[\x80-\xbf]){3,}", txt):
        return True
    if re.search(r"Ã[\x80-\xbf]{1,2}Ã", txt):
        return True
    return False


def is_natively_arabic(text: str) -> bool:
    txt = str(text or "")
    ar_chars = len(re.findall(r"[\u0600-\u06FF]", txt))
    lat_chars = len(re.findall(r"[A-Za-z]", txt))
    return ar_chars >= 4 and ar_chars > lat_chars


def is_language_mismatch(title: str, brief: str) -> bool:
    b = str(brief or "").strip()
    if len(b) < 12:
        return False
    t_ar = len(re.findall(r"[\u0600-\u06FF]", str(title or "")))
    t_lat = len(re.findall(r"[A-Za-z]", str(title or "")))
    b_ar = len(re.findall(r"[\u0600-\u06FF]", b))
    b_lat = len(re.findall(r"[A-Za-z]", b))
    if is_natively_arabic(title):
        return b_lat > 35 and b_ar < 10
    if t_lat >= 6 and t_ar < 4:
        return b_ar >= 15 and b_ar > b_lat
    return False


def is_junk_title(title: str, source_name: str = "") -> bool:
    t = str(title or "").strip()
    if len(t) < 8:
        return True
    tl = t.lower()
    if tl.startswith("http://") or tl.startswith("https://"):
        return True
    if t.startswith("- ") or t.startswith("— "):
        return True
    if re.search(r"(free download and install|icalendar for google|link\.springernature\.com|microsoft store$)", tl):
        return True
    if re.search(r"\b(a-z index|site ?map)\b|^(contact us|privacy policy|terms of (use|service)|cookie policy)\b|\bcontact us\s+github\b", tl):
        return True
    if re.search(r"^search\s*[-–:]\s*nsf\b", tl):
        return True
    if re.search(r"^about\s+nsf\s+tip\b", tl):
        return True
    if re.search(r"^[A-Z]{3,5}\s+(?!20\d{2}\b|19\d{2}\b)\d{4}\s*[-–:]", t):
        return True
    if re.search(r"^google alert\s*[-–:]", tl):
        return True
    if re.search(r"^(back\s*&\s*spine|adventure trips|rome,\s*italy)\b", tl):
        return True
    if re.search(r"^frontiers in [a-z\s]+(\s*[-–|]\s*frontiers)?$", tl):
        return True
    if re.search(r"^lesson\s+\d+\s*[-–:]\s*quiz\b", tl):
        return True
    if re.search(r"^(?:[\W_]*)(best wishes from|merry christmas from|happy holidays from|season'?s greetings|meow-y christmas)\b", tl):
        return True
    norm_t = re.sub(r"[^a-z0-9\u0600-\u06FF]+", "", tl)
    if not norm_t or len(norm_t) < 6:
        return True
    if re.match(r"^(français|francais|english|deutsch|español|espanol|português|islamweb\.net.*)$", tl):
        return True
    if source_name:
        src_clean = re.sub(r"\([^)]*\)", "", str(source_name))
        norm_s = re.sub(r"[^a-z0-9\u0600-\u06FF]+", "", src_clean.lower())
        if norm_s and len(norm_s) >= 4:
            if norm_t in (norm_s, "the" + norm_s, norm_s + norm_s, "the" + norm_s + norm_s):
                return True
    return False


def _is_stale_rss_date(pub_str: str, max_age_days: int = 90) -> bool:
    s = str(pub_str or "").strip()
    if not s:
        return False
    dt = None
    try:
        dt = parsedate_to_datetime(s)
        if dt and dt.tzinfo is not None:
            dt = dt.replace(tzinfo=None)
    except Exception:
        dt = None
    if dt is None:
        m = re.match(r"^(\d{4}-\d{2}-\d{2})", s)
        if m:
            try:
                dt = datetime.strptime(m.group(1), "%Y-%m-%d")
            except Exception:
                dt = None
    if dt is None:
        return False
    return (datetime.now() - dt).days > max_age_days


def _decode_http_bytes(raw: bytes, content_type_charset: str = "", lang: str = "en") -> str:
    candidates = []
    m = re.search(rb'encoding\s*=\s*["\']([A-Za-z0-9._-]+)["\']', raw[:512], re.I)
    if m:
        candidates.append(m.group(1).decode("ascii", errors="ignore").strip())
    if content_type_charset:
        candidates.append(content_type_charset.strip())
    candidates.append("utf-8")
    if lang == "ar":
        candidates.extend(["windows-1256", "iso-8859-6"])
    candidates.append("cp1252")

    seen = set()
    decoded = None
    for enc in candidates:
        el = (enc or "").lower()
        if not el or el in seen:
            continue
        seen.add(el)
        try:
            codecs.lookup(el)
        except LookupError:
            continue
        try:
            decoded = raw.decode(el)
            break
        except UnicodeDecodeError:
            continue

    if decoded is None:
        decoded = raw.decode("utf-8", errors="replace")

    # Strip non-UTF-8 encoding declaration from leading XML prolog so ElementTree parses cleanly
    decoded = re.sub(
        r'(<\?xml\b[^>]*?)\s+encoding\s*=\s*["\'][^"\']+["\']',
        r"\1",
        decoded,
        count=1,
        flags=re.I,
    )
    return decoded


def http_get_text(url: str, timeout: int = 18, headers: dict = None, lang: str = "en") -> str:
    hdrs = {"User-Agent": USER_AGENT}
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, headers=hdrs)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        if raw[:2] == b"\x1f\x8b" or "gzip" in (resp.headers.get("Content-Encoding") or "").lower():
            try:
                raw = gzip.decompress(raw)
            except Exception:
                pass
        http_enc = ""
        try:
            http_enc = resp.headers.get_content_charset() or ""
        except Exception:
            http_enc = ""
        return _decode_http_bytes(raw, content_type_charset=http_enc, lang=lang)


def http_get_json(url: str, timeout: int = 20, retry_429: bool = False, headers: dict = None) -> dict:
    attempts = 3 if retry_429 else 1
    for attempt in range(attempts):
        try:
            txt = http_get_text(url, timeout=timeout, headers=headers)
            if not txt or not txt.strip():
                raise RuntimeError("Empty response body")
            return json.loads(txt)
        except urllib.error.HTTPError as e:
            if retry_429 and e.code == 429 and attempt < attempts - 1:
                wait_s = 5.0
                try:
                    ra = e.headers.get("Retry-After") if e.headers else None
                    if ra:
                        wait_s = float(str(ra).strip())
                    else:
                        body = e.read().decode("utf-8", errors="ignore")[:400]
                        parsed = json.loads(body) if body.strip().startswith("{") else {}
                        if parsed.get("retryAfter") is not None:
                            wait_s = float(parsed["retryAfter"])
                except Exception:
                    wait_s = 5.0
                time.sleep(min(20.0, max(3.0, wait_s + 1.0)))
                continue
            raise


def parse_rss_or_atom(xml_text: str, source_name: str, scope_hint: str, lang: str, max_items: int, max_age_days: int = 90) -> list:
    items = []
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return items

    if source_name == "arXiv":
        effective_max_age = 365
    elif str(scope_hint or "").lower() in ("science", "science_latest", "science_sota", "science_events", "science_gnn", "faith", "culture", "hiking"):
        effective_max_age = min(max_age_days, 45)
    else:
        effective_max_age = min(max_age_days, 14)

    # RSS 2.0 <item>
    rss_items = root.findall(".//item")
    if rss_items:
        for el in rss_items:
            if len(items) >= max_items:
                break
            title = strip_tags(el.findtext("title") or "")
            link = (el.findtext("link") or "").strip()
            desc = strip_tags(el.findtext("description") or "")
            pub = (el.findtext("pubDate") or "").strip()
            if not title:
                continue
            # Clean Google News trailing " - Source"
            if lang == "ar" and " - " in title:
                title = title.rsplit(" - ", 1)[0].strip()
            if has_garbled_text(title) or is_junk_title(title, source_name):
                continue
            if _is_stale_rss_date(pub, max_age_days=effective_max_age):
                continue
            if has_garbled_text(desc):
                desc = ""
            items.append({
                "title": title[:260],
                "url": link,
                "raw_text": desc[:1400],
                "published_at": pub[:40],
                "scope_hint": scope_hint,
                "language": lang,
                "source_name": source_name,
                "authors": "",
                "venue": source_name,
                "cited_by_count": 0,
            })
        return items

    # RSS 1.0 / RDF <rdf:RDF><item> (e.g., Nature feeds)
    rdf_ns = {"r": "http://purl.org/rss/1.0/", "dc": "http://purl.org/dc/elements/1.1/"}
    rdf_items = root.findall(".//r:item", rdf_ns)
    if rdf_items:
        for el in rdf_items:
            if len(items) >= max_items:
                break
            title = strip_tags(el.findtext("r:title", default="", namespaces=rdf_ns) or "")
            link = (el.findtext("r:link", default="", namespaces=rdf_ns) or "").strip()
            desc = strip_tags(el.findtext("r:description", default="", namespaces=rdf_ns) or "")
            pub = (el.findtext("dc:date", default="", namespaces=rdf_ns) or "").strip()
            if not title:
                continue
            if has_garbled_text(title) or is_junk_title(title, source_name):
                continue
            if _is_stale_rss_date(pub, max_age_days=effective_max_age):
                continue
            if has_garbled_text(desc):
                desc = ""
            items.append({
                "title": title[:260],
                "url": link,
                "raw_text": desc[:1400],
                "published_at": pub[:40],
                "scope_hint": scope_hint,
                "language": lang,
                "source_name": source_name,
                "authors": "",
                "venue": source_name,
                "cited_by_count": 0,
            })
        return items

    # Atom <entry>
    ns = {"a": "http://www.w3.org/2005/Atom"}
    entries = root.findall(".//a:entry", ns) or root.findall(".//entry")
    for el in entries:
        if len(items) >= max_items:
            break
        title = strip_tags(el.findtext("a:title", default="", namespaces=ns) or el.findtext("title") or "")
        link_el = el.find("a:link", ns)
        if link_el is None:
            link_el = el.find("link")
        link = link_el.attrib.get("href", "").strip() if link_el is not None else ""
        desc = strip_tags(
            el.findtext("a:summary", default="", namespaces=ns)
            or el.findtext("a:content", default="", namespaces=ns)
            or el.findtext("summary")
            or ""
        )
        pub = (el.findtext("a:published", default="", namespaces=ns) or el.findtext("a:updated", default="", namespaces=ns) or "").strip()
        if not title:
            continue
        if has_garbled_text(title) or is_junk_title(title, source_name):
            continue
        if _is_stale_rss_date(pub, max_age_days=effective_max_age):
            continue
        if has_garbled_text(desc):
            desc = ""
        items.append({
            "title": title[:260],
            "url": link,
            "raw_text": desc[:1400],
            "published_at": pub[:40],
            "scope_hint": scope_hint,
            "language": lang,
            "source_name": source_name,
            "authors": "",
            "venue": source_name,
            "cited_by_count": 0,
        })
    return items


def abstract_from_inverted(inv) -> str:
    if not isinstance(inv, dict):
        return ""
    pos_map = {}
    for word, positions in inv.items():
        if isinstance(positions, list):
            for p in positions:
                if isinstance(p, int):
                    pos_map[p] = word
    return " ".join(pos_map[k] for k in sorted(pos_map.keys()))


def fetch_api_query(row: dict, max_items: int, skip_hashes: set = None) -> list:
    url = row["url"]
    kw = (row["query_keywords"] or "").strip()
    if not kw:
        return []
    skip_hashes = skip_hashes or set()
    today = datetime.now().strftime("%Y-%m-%d")
    days_latest = 45
    days_sota = 365
    from_latest = (datetime.now() - timedelta(days=days_latest)).strftime("%Y-%m-%d")
    from_sota = (datetime.now() - timedelta(days=days_sota)).strftime("%Y-%m-%d")
    is_sota = "mode=sota" in url
    is_gnn_exact = kw.lower() == "graph neural networks"

    acad_headers = {"User-Agent": ACAD_USER_AGENT}
    items = []
    if "export.arxiv.org/api/query" in url:
        time.sleep(1.2)
        arxiv_q = 'all:"graph neural networks"' if is_gnn_exact else f"all:{kw}"
        q_url = (
            f"https://export.arxiv.org/api/query?search_query={urllib.parse.quote(arxiv_q)}"
            f"&max_results={max_items}&sortBy=submittedDate&sortOrder=descending"
        )
        xml_text = None
        for attempt in range(2):
            try:
                xml_text = http_get_text(q_url, timeout=22, headers=acad_headers)
                break
            except Exception as e:
                if attempt == 0 and "timed out" in str(e).lower():
                    time.sleep(2.0)
                    continue
                raise
        parsed = parse_rss_or_atom(xml_text or "", "arXiv", "science_gnn" if is_gnn_exact else "science_latest", "en", max_items)
        for p in parsed:
            p["venue"] = "arXiv"
            if is_gnn_exact:
                p["topic_tag"] = GNN_TOPIC
                p["_is_gnn"] = True
        return parsed

    if "api.openalex.org/works" in url:
        oa_key = get_config_value("OPENALEX_API_KEY")
        time.sleep(0.3 if oa_key else 1.2)
        from_d = from_sota if is_sota else from_latest
        sort = "cited_by_count:desc" if is_sota else "publication_date:desc"
        key_param = f"&api_key={urllib.parse.quote(oa_key)}" if oa_key else ""
        fetch_per = 25 if is_sota else max_items
        oa_q = '"graph neural networks"' if is_gnn_exact else kw
        q_url = (
            f"https://api.openalex.org/works?search={urllib.parse.quote(oa_q)}"
            f"&filter=from_publication_date:{from_d},to_publication_date:{today},type:article%7Cpreprint%7Creview"
            f"&sort={sort}&per-page={fetch_per}"
            "&select=id,doi,title,publication_date,authorships,primary_location,cited_by_count,abstract_inverted_index"
            f"&mailto=islam.akef%40gmail.com{key_param}"
        )
        data = http_get_json(q_url, timeout=18, retry_429=True, headers=acad_headers)
        for w in data.get("results") or []:
            title = strip_tags(w.get("title") or "")
            if not title:
                continue
            doi = str(w.get("doi") or "").strip()
            loc = w.get("primary_location") or {}
            src = (loc.get("source") or {}).get("display_name") or "OpenAlex"
            link = doi if doi.startswith("http") else (f"https://doi.org/{doi}" if doi else (loc.get("landing_page_url") or w.get("id") or ""))
            if is_sota and make_dedupe_hash(title, link) in skip_hashes:
                continue
            authors = ", ".join(
                a.get("author", {}).get("display_name", "")
                for a in (w.get("authorships") or [])[:4]
                if isinstance(a, dict)
            )
            it_obj = {
                "title": title[:260],
                "url": link,
                "raw_text": abstract_from_inverted(w.get("abstract_inverted_index"))[:700],
                "published_at": str(w.get("publication_date") or "")[:10],
                "scope_hint": "science_sota" if is_sota else ("science_gnn" if is_gnn_exact else "science_latest"),
                "language": "en",
                "source_name": "OpenAlex SOTA" if is_sota else "OpenAlex",
                "authors": authors,
                "venue": src,
                "cited_by_count": int(w.get("cited_by_count") or 0),
            }
            if is_gnn_exact:
                it_obj["topic_tag"] = GNN_TOPIC
                it_obj["_is_gnn"] = True
            items.append(it_obj)
            if len(items) >= max_items:
                break
        return items

    if "api.semanticscholar.org" in url:
        s2_key = get_config_value("SEMANTIC_SCHOLAR_API_KEY")
        s2_headers = {**acad_headers, **({"x-api-key": s2_key} if s2_key else {})}
        time.sleep(1.0)
        q_url = (
            f"https://api.semanticscholar.org/graph/v1/paper/search?query={urllib.parse.quote(kw)}"
            f"&publicationDateOrYear={from_latest}:{today}"
            "&fields=title,url,externalIds,publicationDate,authors,venue,abstract,citationCount"
            f"&limit={max_items}"
        )
        data = http_get_json(q_url, timeout=14, retry_429=False, headers=s2_headers)
        for p in data.get("data") or []:
            title = strip_tags(p.get("title") or "")
            if not title:
                continue
            ext = p.get("externalIds") or {}
            doi = ext.get("DOI") or ""
            link = f"https://doi.org/{doi}" if doi else (p.get("url") or "")
            authors = ", ".join(a.get("name", "") for a in (p.get("authors") or [])[:4] if isinstance(a, dict))
            items.append({
                "title": title[:260],
                "url": link,
                "raw_text": strip_tags(p.get("abstract") or "")[:700],
                "published_at": str(p.get("publicationDate") or "")[:10],
                "scope_hint": "science_latest",
                "language": "en",
                "source_name": "Semantic Scholar",
                "authors": authors,
                "venue": str(p.get("venue") or "Semantic Scholar"),
                "cited_by_count": int(p.get("citationCount") or 0),
            })
        return items

    if "europepmc.org" in url:
        if is_gnn_exact:
            term_q = 'TITLE_ABS:"graph neural network"'
        else:
            toks = [w for w in re.split(r"[^a-zA-Z0-9]+", kw.lower()) if len(w) >= 3][:4]
            term_q = " AND ".join(f'TITLE_ABS:"{t}"' for t in toks) or kw
        query = f"({term_q}) AND (FIRST_PDATE:[{from_latest} TO {today}])"
        q_url = (
            f"https://www.ebi.ac.uk/europepmc/webservices/rest/search?query={urllib.parse.quote(query)}"
            f"&format=json&pageSize={max_items}&sort=P_PDATE_D%20desc&resultType=core"
        )
        data = http_get_json(q_url, timeout=25, headers=acad_headers)
        for r in (data.get("resultList") or {}).get("result") or []:
            title = strip_tags(r.get("title") or "")
            if not title:
                continue
            doi = str(r.get("doi") or "").strip()
            link = f"https://doi.org/{doi}" if doi else f"https://europepmc.org/article/{r.get('source')}/{r.get('id')}"
            it_obj = {
                "title": title[:260],
                "url": link,
                "raw_text": strip_tags(r.get("abstractText") or "")[:700],
                "published_at": str(r.get("firstPublicationDate") or r.get("pubYear") or "")[:10],
                "scope_hint": "science_gnn" if is_gnn_exact else "science_latest",
                "language": "en",
                "source_name": "Europe PMC",
                "authors": str(r.get("authorString") or "")[:180],
                "venue": str(r.get("journalTitle") or "Europe PMC"),
                "cited_by_count": int(r.get("citedByCount") or 0),
            }
            if is_gnn_exact:
                it_obj["topic_tag"] = GNN_TOPIC
                it_obj["_is_gnn"] = True
            items.append(it_obj)
        return items

    if "api.crossref.org/works" in url:
        cr_param = f'query.bibliographic={urllib.parse.quote("\"graph neural networks\"")}' if is_gnn_exact else f"query={urllib.parse.quote(kw)}"
        q_url = (
            f"https://api.crossref.org/works?{cr_param}"
            f"&filter=from-pub-date:{from_latest}&sort=published&order=desc&rows={max_items}"
            "&select=DOI,title,published,author,container-title,is-referenced-by-count,abstract"
            "&mailto=islam.akef%40gmail.com"
        )
        time.sleep(0.6)
        data = http_get_json(q_url, timeout=22, headers=acad_headers)
        for w in (data.get("message") or {}).get("items") or []:
            raw_t = w.get("title") or [""]
            title = strip_tags(raw_t[0] if isinstance(raw_t, list) and raw_t else str(raw_t))
            if not title:
                continue
            doi = str(w.get("DOI") or "").strip()
            date_parts = (w.get("published") or {}).get("date-parts") or []
            dp = date_parts[0] if (isinstance(date_parts, list) and date_parts and isinstance(date_parts[0], list)) else []
            y = dp[0] if len(dp) > 0 else None
            m = dp[1] if len(dp) > 1 else 1
            d = dp[2] if len(dp) > 2 else 1
            pub = f"{y}-{int(m or 1):02d}-{int(d or 1):02d}" if y else ""
            if pub and pub > today:
                continue
            ct = w.get("container-title") or []
            venue = ct[0] if (isinstance(ct, list) and ct) else (str(ct) if ct else "")
            authors = ", ".join(
                " ".join(filter(None, [a.get("given"), a.get("family")]))
                for a in (w.get("author") or [])[:4]
                if isinstance(a, dict)
            )
            items.append({
                "title": title[:260],
                "url": f"https://doi.org/{doi}" if doi else "",
                "raw_text": strip_tags(w.get("abstract") or "")[:700],
                "published_at": pub,
                "scope_hint": "science_latest",
                "language": "en",
                "source_name": "Crossref",
                "authors": authors,
                "venue": str(venue or "Crossref"),
                "cited_by_count": int(w.get("is-referenced-by-count") or 0),
            })
        return items

    if "dblp.org/search/publ/api" in url:
        time.sleep(0.8)
        min_year = int(from_sota[:4])
        q_url = f"https://dblp.org/search/publ/api?q={urllib.parse.quote(kw)}&format=json&h={max_items}"
        data = http_get_json(q_url, timeout=22, retry_429=True)
        hits = ((data.get("result") or {}).get("hits") or {}).get("hit") or []
        for hit in hits:
            info = hit.get("info") or {}
            yr = int(str(info.get("year") or "0") or 0)
            if yr < min_year:
                continue
            title = strip_tags(info.get("title") or "")
            if not title:
                continue
            doi = str(info.get("doi") or "").strip()
            link = f"https://doi.org/{doi}" if doi else str(info.get("ee") or info.get("url") or "")
            raw_a = (info.get("authors") or {}).get("author")
            if isinstance(raw_a, list):
                authors = ", ".join((a if isinstance(a, str) else a.get("text", "")) for a in raw_a[:4])
            elif isinstance(raw_a, dict):
                authors = raw_a.get("text", "")
            else:
                authors = str(raw_a or "")
            items.append({
                "title": title[:260],
                "url": link,
                "raw_text": f"Published in {info.get('venue', 'DBLP')} ({yr}).",
                "published_at": f"{yr}-01-01" if yr else "",
                "scope_hint": "science_latest",
                "language": "en",
                "source_name": "DBLP",
                "authors": authors,
                "venue": str(info.get("venue") or "DBLP"),
                "cited_by_count": 0,
            })
        return items

    return items


def fetch_and_process_email(conn: sqlite3.Connection, api_key: str, edition_date: str, profile: dict = None) -> tuple:
    """
    Fetches emails via GMAIL_BRIDGE_URL + GMAIL_BRIDGE_TOKEN from env or data/.env.
    Classifies each message into:
      - administrative -> detailed action items into portal_tasks + personal_admin brief
      - news_digest    -> 1..5 unpacked stories routed to their true topic desks (linking to Gmail)
      - ad_noise       -> dropped completely
    Returns (news_candidates, tasks_added, status_msg).
    """
    bridge_url = get_config_value("GMAIL_BRIDGE_URL")
    bridge_token = get_config_value("GMAIL_BRIDGE_TOKEN")
    if not bridge_url or not bridge_token:
        return [], 0, "Skipped (set GMAIL_BRIDGE_URL and GMAIL_BRIDGE_TOKEN in data/.env to enable email ingestion)"

    if profile is None and PROFILE_PATH.exists():
        try:
            profile = json.loads(PROFILE_PATH.read_text(encoding="utf-8"))
        except Exception:
            profile = {}
    matcher = build_profile_matcher(profile or {}, conn)
    profile_ctx = format_profile_context(profile or {}, matcher)

    sep = "&" if "?" in bridge_url else "?"
    fetch_url = f"{bridge_url}{sep}token={urllib.parse.quote(bridge_token)}&days=3&limit=80&unread=false&primaryOnly=false"
    data = None
    last_err = None
    for attempt in range(2):
        try:
            data = http_get_json(fetch_url, timeout=50)
            break
        except Exception as e:
            last_err = e
            if attempt == 0:
                time.sleep(2.0)
                continue
    if data is None:
        raise RuntimeError(f"Gmail bridge request failed: {last_err}")
    if not data.get("ok"):
        raise RuntimeError(f"Gmail bridge error: {data.get('error', 'unknown')}")

    emails = (data.get("emails") or data.get("messages") or [])[:80]
    if not emails:
        return [], 0, "OK (0 recent emails)"

    compact = []
    for idx, em in enumerate(emails):
        raw_body = em.get("bodyExcerpt") or em.get("body") or em.get("snippet") or ""
        body = re.sub(r"\[image:[^\]]*\]", " ", str(raw_body))
        body = re.sub(r"<?\s*\(?\[link\]\)?>?", " ", body)
        body = strip_tags(body)[:2000]
        compact.append({
            "idx": idx,
            "subject": str(em.get("subject") or "").strip()[:180],
            "sender": str(em.get("from") or em.get("sender") or "").strip()[:120],
            "date": str(em.get("date") or "").strip()[:32],
            "body": body,
        })

    by_idx = {}
    if api_key:
        batch_size = 12
        quota_stopped = False
        for start in range(0, len(compact), batch_size):
            if start > 0 and not quota_stopped:
                time.sleep(1.2)
            chunk = compact[start : start + batch_size]
            prompt = f"""Classify each email for Dr. Islam Akef Ebeid into EXACTLY ONE type:
- "administrative": real action required, deadlines, meetings, university/student/grant/committee/HR/personal logistics, job alerts, bank/account alerts, meetup event invites. Extract detailed, actionable to-do items.
- "news_digest": newsletters, scholarly alerts, news digests, press updates, industry briefings, daily roundups, essays, religious/cultural reflections worth reading.
- "ad_noise": marketing promotions, coupons, retail ads, spam, automated receipts with no action, pure sponsor blurbs, or empty holiday greetings with no real news. (These will be dropped.)

INTEREST PROFILE (use this to prioritize which stories to unpack from multi-article digests and judge relevance):
{profile_ctx}

Taxonomy categories for news stories:
- "global": world news OUTSIDE the US and MENA (Europe, Asia, Latin America, Sub-Saharan Africa, UN & humanitarian affairs, international counter-terrorism)
- "regional": United States (national politics/policy/economy/finance) AND Middle East & North Africa (MENA) news
- "local_us": Local TEXAS news ONLY (Dallas, Denton, Austin, Houston, Fort Worth, DFW, Plano, Texas community/civic)
- "local_eg": Egypt & NATIVELY ARABIC news ONLY (never non-Arabic titles)
- "tech": Tech, AI & Industry (AI platforms, LLMs, software, cloud, cybersecurity, semiconductors, startups, UX, digital economy)
- "health": Health & Wellness (medicine, clinical care, public health, mental health, fitness, biotech, genetics, nutrition)
- "faith": Islamic scholarship, Quran/Hadith reflections, ethics, Muslim community life, interfaith & world religion news
- "culture": poetry, verse, literature, book reviews, essays, museums, visual arts, music, film, TV & cultural criticism
- "science_latest": scholarly research papers, preprints, math/science discoveries, climate/natural sciences, higher ed policy, conferences, events, academic publishing
- "sports": soccer, basketball, ping pong, karate
- "personal_admin": ONLY for "administrative" emails

Unpacking rules for "news_digest" emails:
- Return a "stories" array of 1 to 5 distinct substantive stories unpacked from the email body.
- Single-topic newsletter -> 1 story in "stories".
- Multi-story digest/roundup (e.g., Medium Daily Digest, NYT Briefing, Denton Record-Chronicle, The Batch) -> unpack up to 5 distinct substantive stories into separate "stories" entries with their actual article titles (NOT the generic newsletter subject), prioritizing stories that align with Dr. Ebeid's core themes, tracked organizations, and keywords above.
- Skip sponsor ads, promotional blurbs, crosswords/puzzles, subscription nags, and empty holiday greetings; if an email contains ONLY ads or a holiday greeting with no real news, classify the email as "ad_noise".
- CRITICAL LANGUAGE RULE: Strictly preserve native language per story. Arabic headline -> Arabic brief_summary and category "local_eg". English headline -> English brief_summary. NEVER translate between Arabic and English.

Return ONLY JSON:
{{
  "items": [
    {{
      "idx": 0,
      "kind": "administrative|news_digest|ad_noise",
      "brief_summary": "1-2 concise factual sentences (used for administrative emails)",
      "category": "personal_admin",
      "action_items": [
        {{"title": "Specific imperative action including sender/date/context", "priority": "high|milestone|normal"}}
      ],
      "stories": [
        {{
          "title": "Actual article or story headline",
          "brief_summary": "2-4 complete factual sentences in the exact same language as the title",
          "category": "global|regional|local_us|local_eg|tech|health|faith|culture|science_latest|sports",
          "topic_tag": "optional canonical topic"
        }}
      ]
    }}
  ]
}}

EMAILS:
{json.dumps(chunk, ensure_ascii=False)}"""
            try:
                classified = call_gemini_json(api_key, prompt, timeout=55, tier="strong")
                raw_items = classified.get("items") if isinstance(classified, dict) else (classified if isinstance(classified, list) else [])
                for entry in raw_items or []:
                    if isinstance(entry, dict) and "idx" in entry:
                        by_idx[int(entry["idx"])] = entry
            except Exception as e:
                emsg = str(e)
                if "circuit breaker active" in emsg.lower() or "quota exhausted" in emsg.lower():
                    print(f"[INFO] Email Gemini quota exhausted — using local fallback from email {start} onward.")
                    quota_stopped = True
                    break
                print(f"[WARN] Email Gemini batch {start}-{start + len(chunk)} fallback: {emsg}")

    cur = conn.cursor()
    raw_existing_tasks = [r[0] or "" for r in cur.execute("SELECT title FROM portal_tasks").fetchall()]
    existing_titles = {
        re.sub(r"[^a-z0-9]+", "", re.sub(r"\[Inbox:[^\]]*\]", "", t, flags=re.I).lower())
        for t in raw_existing_tasks
    }
    existing_token_sets = [title_tokens(t) for t in raw_existing_tasks]
    news_out = []
    tasks_added = 0
    dropped_ads = 0
    kept_emails = 0
    digest_story_count = 0

    for idx, em in enumerate(emails):
        subject = str(em.get("subject") or "(No Subject)").strip()[:220]
        sender = str(em.get("from") or em.get("sender") or "").strip()[:120]
        snippet = strip_tags(em.get("snippet") or em.get("bodyExcerpt") or em.get("body") or "")[:360]
        thread_id = str(em.get("threadId") or em.get("id") or "").strip()
        permalink = str(em.get("permalink") or (f"https://mail.google.com/mail/u/0/#inbox/{thread_id}" if thread_id else "https://mail.google.com/mail/u/0/#inbox")).strip()
        date_str = str(em.get("date") or edition_date)[:20]

        cls_entry = by_idx.get(idx)
        if cls_entry:
            kind = str(cls_entry.get("kind") or "news_digest").strip()
            brief = str(cls_entry.get("brief_summary") or snippet).strip()
            cat = str(cls_entry.get("category") or "global").strip()
            actions = cls_entry.get("action_items") if isinstance(cls_entry.get("action_items"), list) else []
            stories = cls_entry.get("stories") if isinstance(cls_entry.get("stories"), list) else []
        else:
            hay = f"{subject} {sender} {snippet}".lower()
            if re.search(r"\b(unsubscribe|sale|discount|% off|deal|promo|shop now|coupon|clearance|limited time)\b", hay):
                kind = "ad_noise"
            elif re.search(r"\b(action required|deadline|due|please review|submit|rsvp|reminder|meeting|schedule|signature|approve|invoice|confirm)\b", hay):
                kind = "administrative"
            else:
                kind = "news_digest"
            brief = snippet or f"From {sender}"
            cat = "personal_admin" if kind == "administrative" else "global"
            actions = [{"title": f"Review email from {sender}: {subject}", "priority": "normal"}] if kind == "administrative" else []
            stories = []

        is_job_sender = bool(re.search(r"(linkedin job|jobs-noreply@linkedin|glassdoor|indeed\.com|idealist\.org|jobnotification)", sender.lower()))
        if is_job_sender:
            kind = "administrative"
            cat = "personal_admin"
        if kind == "ad_noise":
            dropped_ads += 1
            continue

        kept_emails += 1
        if kind == "administrative":
            for a in actions:
                atitle = str((a or {}).get("title") or "").strip()[:240]
                if len(atitle) < 5:
                    continue
                norm_a = re.sub(r"[^a-z0-9]+", "", atitle.lower())
                if norm_a in existing_titles:
                    continue
                atoks = title_tokens(atitle)
                if atoks and any(jaccard_sim(atoks, et) >= 0.65 for et in existing_token_sets):
                    continue
                existing_titles.add(norm_a)
                if atoks:
                    existing_token_sets.append(atoks)
                prio = str((a or {}).get("priority") or "normal").lower()
                if prio not in {"high", "milestone", "normal"}:
                    prio = "normal"
                task_id = "email-" + hashlib.sha256(atitle.encode("utf-8")).hexdigest()[:12]
                cur.execute(
                    "INSERT OR IGNORE INTO portal_tasks (task_id, title, priority, status, created_at) VALUES (?, ?, ?, 'active', ?)",
                    (task_id, f"{atitle} [Inbox: {permalink}]", prio, datetime.now().isoformat(timespec="seconds")),
                )
                if cur.rowcount > 0:
                    tasks_added += 1
            news_out.append({
                "title": subject,
                "url": permalink,
                "raw_text": brief,
                "brief_summary": brief,
                "category": "personal_admin",
                "published_at": date_str,
                "scope_hint": "personal_admin",
                "language": "ar" if is_natively_arabic(subject) else "en",
                "source_name": f"Email · {sender}" if sender else "Email Inbox",
                "authors": sender,
                "venue": "islam.akef@gmail.com",
                "cited_by_count": 0,
            })
        else:
            raw_stories = [s for s in stories if isinstance(s, dict) and str(s.get("title") or "").strip()][:5]
            if not raw_stories:
                raw_stories = [{
                    "title": subject,
                    "brief_summary": brief,
                    "category": cat if (cat in VALID_CATEGORIES and cat != "personal_admin") else "global",
                    "topic_tag": "",
                }]
            seen_story_keys = set()
            for st in raw_stories:
                st_title = strip_tags(str(st.get("title") or ""))[:220]
                if not st_title or is_junk_title(st_title):
                    continue
                sk = norm_title_key(st_title)
                if sk and sk in seen_story_keys:
                    continue
                if sk:
                    seen_story_keys.add(sk)
                st_lang = "ar" if is_natively_arabic(st_title) else "en"
                st_brief = strip_tags(str(st.get("brief_summary") or brief or snippet))[:900]
                if has_garbled_text(st_brief) or is_language_mismatch(st_title, st_brief):
                    st_brief = "" if is_language_mismatch(st_title, snippet) else snippet
                st_cat = str(st.get("category") or cat or "global").strip()
                if st_lang == "ar":
                    st_cat = "local_eg"
                elif st_cat not in VALID_CATEGORIES or st_cat == "personal_admin":
                    st_cat = "global"
                st_tag = str(st.get("topic_tag") or "").strip()
                st_src = f"Email Digest · {sender}" if sender else "Email Digest"
                st_cat, st_tag = enforce_category_and_topic(
                    {
                        "title": st_title,
                        "brief_summary": st_brief,
                        "source_name": st_src,
                        "venue": "islam.akef@gmail.com",
                        "language": st_lang,
                        "scope_hint": st_cat,
                    },
                    st_cat,
                    st_tag,
                )
                news_out.append({
                    "title": st_title,
                    "url": permalink,
                    "raw_text": st_brief,
                    "brief_summary": st_brief,
                    "category": st_cat,
                    "topic_tag": st_tag,
                    "published_at": date_str,
                    "scope_hint": st_cat,
                    "language": st_lang,
                    "source_name": st_src,
                    "authors": sender,
                    "venue": "islam.akef@gmail.com",
                    "cited_by_count": 0,
                })
                digest_story_count += 1

    conn.commit()
    return news_out, tasks_added, f"OK ({len(emails)} scanned, {kept_emails} kept -> {len(news_out)} items [{digest_story_count} digest stories], {dropped_ads} ads dropped, +{tasks_added} tasks)"


def enforce_category_and_topic(item: dict, category: str, topic_tag: str) -> tuple:
    """
    Deterministic section & canonical topic guardrails.
    Ensures every item sits in the right section and uses a clean canonical
    topic_tag from SECTION_TOPICS.
    """
    title = str(item.get("title") or "")
    raw = str(item.get("brief_summary") or item.get("raw_text") or "")
    src = str(item.get("source_name") or "")
    venue = str(item.get("venue") or "")
    scope_hint = str(item.get("scope_hint") or "").strip().lower()
    lang = str(item.get("language") or "en").strip().lower()

    title_l = title.lower()
    src_l = src.lower()
    src_venue_l = f"{src} {venue}".lower()
    hay = f"{title} {raw} {src} {venue}".lower()
    title_is_ar = is_natively_arabic(title)

    cat = str(category or "global").strip()
    if cat not in VALID_CATEGORIES:
        cat = "global"
    tag = str(topic_tag or "").strip()

    # Step A — Strict Section Guardrails
    is_email_digest = src_l.startswith("email digest")
    is_job_alert_email = bool(re.search(r"(linkedin job|jobs-noreply@linkedin|glassdoor jobs|indeed|idealist|jobnotification)", src_l))
    if is_job_alert_email:
        cat = "personal_admin"
    elif is_email_digest and (cat == "personal_admin" or scope_hint == "personal_admin"):
        cat = "global"
        scope_hint = "auto"

    if cat == "personal_admin" or scope_hint == "personal_admin":
        cat = "personal_admin"
    elif cat == "sports" or scope_hint == "sports":
        cat = "sports"
        if re.search(r"\b(table tennis|ping pong|wtt|ittf)\b", hay):
            return "sports", "Ping Pong"
        if re.search(r"\b(karate|wkf|kata|kumite)\b", hay):
            return "sports", "Karate"
        if re.search(r"\b(nba|basketball|euroleague|fiba|dunk|lakers|celtics|warriors|mavericks|nuggets|bucks|knicks)\b", hay):
            return "sports", "Basketball"
        return "sports", "Soccer"
    elif cat == "hiking" or scope_hint == "hiking":
        cat = "hiking"
        if re.search(r"(petapixel|wikimedia|picture of the day|\bcamera\b|\blens\b|photograph|photography|landscape photo|raw photo|shutter|tripod)", hay):
            return "hiking", "Outdoor Photography & Gear"
        if re.search(r"(national park|nps\.gov|state park|scenic overlook|glacier|canyon|yosemite|zion|acadia|banff|patagonia|alps|dolomites|wilderness)", hay):
            return "hiking", "National Parks & Destinations"
        return "hiking", "Trails & Routes"
    elif title_is_ar:
        # local_eg strictly contains natively Arabic items ONLY
        cat = "local_eg"
    else:
        # Non-Arabic titles must NEVER stay in local_eg
        if cat == "local_eg":
            cat = "regional"

        is_acad_source = bool(
            _SCIENCE_PAPER_HOSTS_RE.search(src_venue_l)
            or src_l.strip() == "nature"
            or re.search(
                r"(neurips|icml|iclr|ijcai|kdd|vldb|aaai|\bacm\b|\bieee\b|asist|ischools|\babet\b|"
                r"springer nature|taylor & francis|scholarone|retraction watch|scholarly kitchen|"
                r"\bjmlr\b|\btmlr\b|sciencedaily|common crawl|national science foundation|\bnasa\b|aaas|"
                r"nature conservancy)",
                src_venue_l,
            )
        )
        security_crime = bool(re.search(
            r"\b(counterterrorism|counter-terrorism|police|crown court|plead guilty|arson|terrorist|attack|arrest|charged|sentenced|unoct|fbi|homeland security|dhs|\bice\b|border patrol|deport)\b",
            hay,
        ))
        faith_source = bool(re.search(
            r"(muslim central|yaqeen|seekersguidance|aboutislam|religion news|islam21c|\bisna\b|\bicna\b|islamic society|muslim american society|mas dallas|unity muslims|mansfield islamic|muslim space|austin muslim|al-azhar & dar al-ifta|pew research — religion|mcssaustin|gainpeace)",
            src_l,
        ))
        culture_source = bool(re.search(
            r"(poetry foundation|poets\.org|thrush poetry|literary hub|lithub|\baeon\b|marginalian|arablit|paris review|bbc culture|smithsonian|pushkin|art house dallas|dallas museum of art|coldtowne)",
            src_l,
        ))
        health_source = bool(re.search(
            r"(stat news|kff health|who news|23andme|methodisthealthsystem|health\.harvard)",
            src_l,
        ))
        tech_source = bool(re.search(
            r"(techcrunch|microsoft news|intel developer|jetbrains|cloudflare|wired|theverge|deeplearning\.ai|the batch|google blog|ux planet|neural notions|chatgpt|openai|anthropic)",
            src_l,
        ))
        tx_source = bool(re.search(
            r"(denton record-chronicle|texas tribune|dfw & north texas|dallas makerspace|dallas morning news|kera news|best of denton|texas aft)",
            src_l,
        ))
        us_nat_source = bool(re.search(
            r"(^fbi\b|homeland security|\bdhs\b|u\.s\. department of state|state\.gov|\bcnbc\b|\bnpr\b|\bpbs\b|\bwgbh\b|empower-retirement|empower\.com)",
            src_l,
        ))
        faith_text = bool(re.search(
            r"\b(quran|qur’ānic|hadith|bukhari|fiqh|sunnah|ramadan|rajab|shaykh|nouman ali khan|fatwa|islamic ethics|theology|interfaith|sermon|worship|al-adab al-mufrad|prophet muhammad|dua|tafsir|christian folk|world religions?|pope leo|islamophobia)\b",
            hay,
        ))
        culture_text = bool(re.search(
            r"\b(poetry|poem|poet|literary|graphic novel|debut novel|book review|museum|exhibition|cinema|film review|music review|eulogy|verse|heated rivalry|memoir|playwright|novelist|tv shows?|shows? to watch|watch on tv|television|movies?|comedy|sketch|theater|theatre|good advice)\b",
            title_l,
        ))
        health_text = bool(
            re.search(r"\bWHO\b", title)
            or re.search(
                r"(\b(health|medical|hospital|patient|kidney|cancer|diabetes|vaccine|mental health|anxiety|therapy|depression|clinic|doctor|wellness|fitness|nutrition|disease|epidemic|world health organization|medicare|medicaid|healthcare|surgery|ecmo|mortality|alzheimer|autism|adhd|neurodivers|diagnosed|organ donor|polio|ebola|outbreak)\b|^well:\s)",
                title_l,
            )
        )
        tech_text = bool(re.search(
            r"\b(ai\b|artificial intelligence|llm|openai|anthropic|chatgpt|copilot|microsoft|apple|google|meta|nvidia|intel|amd|tesla|cybercab|roblox|software|cloud|cybersecurity|ransomware|phishing|hacking|semiconductor|chip law|chips|quantum|post-quantum|startup|silicon valley|ux design|5g|vran|saas|dbdiagram|system architecture|superintelligence)\b",
            title_l,
        ))
        climate_sci_text = bool(re.search(
            r"\b(climate|emissions|carbon|wildfire|ocean|glacier|biodiversity|conservation|ecosystem|astronomy|telescope|spacecraft|spacewalk|international space station|mars rover|exoplanet|black hole|asteroid|physics|chemistry|quantum mechanics|biology|ecology|mathematical mystery|theorem|formal foundation|distributed coordination|difference equations?|matrix dynamics|higher ed|higher education|research funding|nsf grant|nih grant|tenure|faculty position|open rank professor|peer review|call for papers|workshop|conference)\b",
            title_l,
        ))
        tx_text = bool(re.search(
            r"\b(texas|dallas|denton|fort worth|dfw|plano|sanger|frisco|arlington|richardson|austin|houston|san antonio|ut austin|forty acres|twu|unt|utd|uta|smu)\b",
            title_l,
        ))
        mena_text = bool(re.search(
            r"\b(gaza|palestin|israel|israeli|west bank|jerusalem|ramallah|nablus|tel aviv|hebron|egypt|cairo|sinai|alexandria|jordan|lebanon|syria|iran|iraq|yemen|saudi|uae|qatar|kuwait|oman|bahrain|morocco|algeria|tunisia|libya|sudan|middle east|north africa|mena|arab|hamas|hezbollah|houthi|idf|unrwa|baitulmaal)\b",
            title_l,
        ))
        humanitarian_un = bool(
            re.search(r"(un news|unhcr|unrwa|international rescue|rescue\.org|world central kitchen|amnesty|baitulmaal|basmah)", src_l)
            or re.search(r"\b(united nations|\bun\b|unhcr|unrwa|unicef|humanitarian|refugees?|famine|displaced|crisis relief|relief aid)\b", title_l)
        )
        us_pol_econ_text = bool(re.search(
            r"\b(congress|senate|white house|trump|biden|federal reserve|supreme court|state department|immigration|deport|roth ira|401\(k\)|fsa funds|financial advisor|tax refund|mortgage|inflation|tariff|treasury|wall street|stock market|s&p|nasdaq|bitcoin|crypto|coinbase|irs|social security|us\b|u\.s\.)\b",
            title_l,
        ))

        edu_inst_source = bool(re.search(
            r"(university of texas at austin|texas woman's university|university of north texas|university of texas at arlington|utdallas|southern methodist university|united nations university|national science foundation|\bnsf\b|american association of university professors|\baaup\b|\babet\b|\bischools\b|world education services|\bwes\.org\b|texas medical center|\btmc\b|american association for the advancement of science|\baaas\b)",
            src_l,
        ))
        if scope_hint == "science_events" or is_acad_source or edu_inst_source:
            cat = "science_latest" if cat != "science_sota" else "science_sota"
        elif re.search(
            r"\b(coinbase|bitcoin|crypto|ethereum|roth ira|401\(k\)|fsa funds|tax refund|coupon|mortgage|financial advisor)\b",
            hay,
        ):
            cat = "regional"
        elif security_crime:
            if re.search(r"\b(fbi|homeland security|dhs|\bice\b|seattle|texas|u\.s\.|united states|american)\b", hay) or us_nat_source:
                cat = "regional"
            elif mena_text:
                cat = "regional"
            else:
                cat = "global"
        elif (faith_source and not (re.search(r"pew research", src_l) and tech_text and not faith_text)) or (faith_text and not is_acad_source):
            cat = "faith"
        elif culture_source:
            cat = "culture"
        elif scope_hint == "health" or health_source or (health_text and not cat.startswith("science")):
            cat = "health"
        elif culture_text and not tech_text and not tx_source and not is_acad_source:
            cat = "culture"
        elif (tx_source or tx_text) and not (tech_text and "roblox" in title_l):
            # Local Texas campus/community news stays in local_us unless it's pure research funding -> science
            if re.search(r"\b(research grant|nsf grant|nih grant|open rank professor|call for papers|tenure-track)\b", hay):
                cat = "science_latest"
            else:
                cat = "local_us"
        elif scope_hint == "tech" or tech_source or (tech_text and not re.search(r"\b(congress|trump|biden|senate|white house|brooks and capehart|chip law)\b", title_l)):
            cat = "tech"
        elif humanitarian_un and not security_crime:
            cat = "global"
        elif climate_sci_text and not mena_text and not us_pol_econ_text:
            cat = "science_latest"
        elif scope_hint == "regional" or us_nat_source or mena_text or us_pol_econ_text:
            cat = "regional"
        elif cat == "local_us":
            # Non-Texas US items belong in Regional News
            cat = "regional"
        elif cat.startswith("science"):
            cat = cat
        else:
            cat = "global"

    # Step B — Canonical topic_tag per section group
    if scope_hint == "science_gnn" or item.get("_is_gnn"):
        cat = "science_sota" if cat == "science_sota" else "science_latest"
        return cat, GNN_TOPIC

    if cat.startswith("science"):
        is_strict_events_src = bool(_SCIENCE_EVENTS_SOURCES_RE.search(src_venue_l))
        title_has_event = bool(_SCIENCE_EVENTS_RE.search(title_l))
        hay_has_event = bool(_SCIENCE_EVENTS_RE.search(hay))
        if is_strict_events_src or title_has_event or (scope_hint == "science_events" and hay_has_event):
            return cat, EVENTS_TOPIC
        if _GNN_RE.search(f"{title} {raw}"):
            return cat, GNN_TOPIC

        has_bio = bool(_BIO_RE.search(hay))
        if tag == "Biomedical AI & Bioinformatics" and not has_bio:
            tag = ""
        if tag in SECTION_TOPICS["science"] and tag != EVENTS_TOPIC:
            return cat, tag
        if tag == "Natural & Behavioral Sciences":
            return cat, "Natural, Climate & Behavioral Sciences"
        if has_bio:
            return cat, "Biomedical AI & Bioinformatics"
        if re.search(r"\b(pedagog|student|teaching|curriculum|university|higher ed|faculty|nsf|nih|funding|grant|policy|educat|efl|classroom|library|ala|aasl)\b", hay):
            return cat, "Higher Ed & Research Policy"
        if re.search(r"\b(llm|language model|transformer|diffusion|multimodal|reinforcement learning|deep learning|neural|hallucination|chain-of-thought|reasoning|agent|agents|nlp|natural language|computer vision|low-rank|lora|sparsity|machine learning|generative ai|genai|ai safety|coding agent|benchmark|attention)\b", hay):
            return cat, "AI, LLMs & Machine Learning"
        if re.search(r"\b(graph|database|entity resolution|crawl|web graph|data center|microfluidic|hardware|memory|semiconductor|cooling|hci|human-computer|interface|distributed|cloud|compiler|network|software|cyber|systems|vldb|sigchi)\b", hay):
            return cat, "Data Engineering, Graphs & Systems"
        return cat, "Natural, Climate & Behavioral Sciences"

    if cat == "local_eg":
        ar_title = title
        ar_hay = f"{title} {raw}"
        ar_rules = [
            (r"(?:ال)?ذكاء (?:ال)?اصطناعي|(تكنولوجيا|اتصالات|إنترنت|الإنترنت|رقمي|رقمية|سيبراني|بيانات|جينوم|برمجة|تطبيق|شركة ناشئة)", "التكنولوجيا والعلوم"),
            (r"(أغنية|أغاني|غناء|مطرب|منير|أصالة|اصالة|جنات|سينما|فيلم|مسلسل|دراما|آثار(?!\s*رقمية)|أثري|سقارة|متحف|مهرجان|معرض كتاب|كرة القدم|الأهلي|الزمالك|رياضة|مباراة|منتخب|ثقافة|تراث|شعر)", "الثقافة والفن والتراث"),
            (r"(فتوى|فقه|قرآن|حديث نبوي|شرع|شريعة|مسجد|صلاة|صيام|رمضان|رجب|إسلام|زكاة|حج|عمرة|حلال|حرام|ميراث|يحق للأب|دار الإفتاء)", "الشأن الديني والفكر"),
            (r"(جامعة|جامعات|كلية|الأزهر|عين شمس|القاهرة|طلاب|امتحانات|ثانوية|مراكز بحثية|المراكز والمعاهد|تعليم|منح دراسية|منحة دراسية|بحث علمي|ندوة علمية|ورشة عمل)", "التعليم والجامعات"),
            (r"(أجور|الحد الأدنى|جنيه|تضخم|فقر|اقتصاد|استثمار|بورصة|بنك|دولار|أسعار|قوة شرائية|تمويل|ضرائب|تجارة|صادرات|صندوق مصر السيادي)", "الاقتصاد والأسواق"),
            (r"(صحة|مستشفى|علاج|طبي|تلوث|أمراض|دواء|تغذية|وزن|نفسية|أرصاد|طقس|أمطار|بيئة|دوار|تنفسية)", "الصحة والمجتمع"),
            (r"(غزة|فلسطين|إسرائيل|سوريا|لبنان|السودان|ليبيا|أوروبا|أمريكا|ترامب|إيران|روسيا|أوكرانيا|دولي|إغاثة)", "الشأن العربي والدولي"),
            (r"(مدبولي|السيسي|الحكومة|الوزراء|مجلس النواب|برلمان|وزارة|العاصمة الجديدة|قانون|مشروع قومي|محافظة|قرار جمهوري|إرهاب|مكافحة الإرهاب|أمن قومي|الاتجار بالبشر)", "السياسة والحكومة"),
        ]
        for pat, label in ar_rules:
            if re.search(pat, ar_title):
                return cat, label
        for pat, label in ar_rules:
            if re.search(pat, ar_hay):
                return cat, label
        if tag in SECTION_TOPICS["local_eg"]:
            return cat, tag
        return cat, "السياسة والحكومة"

    if cat == "local_us":
        if tag in SECTION_TOPICS["local_us"]:
            return cat, tag
        if re.search(r"\b(denton|dallas|fort worth|dfw|plano|sanger|frisco|arlington|richardson|austin|houston|ut austin|forty acres|makerspace|north texas|twu|unt|utd|uta|smu)\b", hay):
            return cat, "Dallas, Denton, Austin & Houston"
        if re.search(r"\b(art|museum|festival|concert|theatre|theater|park|trail|adventure|community|library|culture|music|sports)\b", hay):
            return cat, "Texas Community & Culture"
        return cat, "Texas State, Economy & Civic"

    if cat == "regional":
        us_domestic_in_title = bool(re.search(r"\b(texas|fbi|dhs|ice|u\.s\.|trump|biden|congress|senate|mass\.|boston)\b", title_l))
        mena_pat = r"\b(gaza|palestin|israel|israeli|west bank|jerusalem|ramallah|nablus|tel aviv|hebron|egypt|cairo|sinai|jordan|lebanon|syria|iran|iraq|yemen|saudi|uae|qatar|kuwait|oman|bahrain|morocco|algeria|tunisia|libya|sudan|middle east|north africa|mena|arab|hamas|hezbollah|houthi|idf)\b"
        mena_in_title = bool(re.search(mena_pat, title_l))
        if mena_in_title and not (us_domestic_in_title and not re.search(r"\b(gaza|palestin|israel|israeli|west bank|jerusalem|iran|iraq|yemen|syria|lebanon|egypt|saudi|jordan|houthi|hamas|hezbollah|mena)\b", title_l)):
            return cat, "Middle East & North Africa (MENA)"
        if us_domestic_in_title and not mena_in_title and tag == "Middle East & North Africa (MENA)":
            tag = ""
        if tag in SECTION_TOPICS["regional"]:
            return cat, tag
        if re.search(mena_pat, hay) and not (us_domestic_in_title and not mena_in_title):
            return cat, "Middle East & North Africa (MENA)"
        if re.search(r"\b(roth ira|401\(k\)|fsa|econom|market|invest|inflation|bank|financ|jobs|tariff|crypto|coinbase|bitcoin|stock|capital goods|dollar|treasury|budget|revenue|mortgage|advisor|tax|cnbc|empower)\b", hay):
            return cat, "US Economy & Finance"
        return cat, "US Politics & Policy"

    if cat == "tech":
        if tag in SECTION_TOPICS["tech"]:
            return cat, tag
        if re.search(r"\b(semiconductor|chip|intel|nvidia|amd|hardware|gpu|data center|server|laptop|device|enterprise|tesla|cybercab|autonomous|robot)\b", hay):
            return cat, "Semiconductors, Hardware & Enterprise"
        if re.search(r"\b(cloud|cyber|hack|breach|security|phishing|malware|software|developer|coding|jetbrains|webstorm|devops|linux|windows|teams|ux design|crypto|post-quantum)\b", hay):
            return cat, "Software, Cloud & Cybersecurity"
        if re.search(r"\b(startup|funding|venture|ipo|acquisition|revenue|layoff|market|industry|business|roblox|steam|game|creator|pace-quitting)\b", hay):
            return cat, "Startups, Industry & Digital Economy"
        return cat, "AI, LLMs & Platforms"

    if cat == "health":
        if tag in SECTION_TOPICS["health"]:
            return cat, tag
        if re.search(r"\b(mental health|anxiety|depression|stress|psychology|therapy|wellness|fitness|exercise|sleep|loneliness|happiness|abuse|self-blame)\b", hay):
            return cat, "Mental Health, Fitness & Society"
        if re.search(r"\b(biotech|genetic|dna|23andme|genomic|pharma|drug|fda|vaccine|nutrition|diet|longevity|microbiome)\b", hay):
            return cat, "Biotech, Genetics & Nutrition"
        return cat, "Medicine, Clinical Care & Public Health"

    if cat == "personal_admin":
        if tag in SECTION_TOPICS["personal_admin"]:
            return cat, tag
        if re.search(r"\b(deadline|due|action required|urgent|rsvp|approve|signature|submit|reminder)\b", hay):
            return cat, "Action Required & Deadlines"
        if re.search(r"\b(student|course|canvas|syllabus|twu|department|faculty|committee|class|grade|office hours|university)\b", hay):
            return cat, "University & Teaching"
        if re.search(r"\b(grant|nsf|nih|paper|manuscript|review|conference|arxiv|journal|research|cfp)\b", hay):
            return cat, "Research & Grants"
        if re.search(r"\b(invoice|bill|payment|statement|bank|tax|receipt|fidelity|chase|coinbase|payroll|salary|balance)\b", hay):
            return cat, "Finance & Accounts"
        if re.search(r"\b(digest|newsletter|briefing|roundup|weekly|daily|subscri|bulletin|bytes)\b", hay):
            return cat, "Newsletters & Digests"
        return cat, "Personal & Logistics"

    if cat == "faith":
        if tag in SECTION_TOPICS["faith"]:
            return cat, tag
        if re.search(r"\b(quran|qur’ānic|hadith|bukhari|tafsir|dua|prayer|rajab|ramadan|prophet|seerah|sunnah|heart|soul|spirit|emotionally|healing|reflection)\b", hay):
            return cat, "Quran, Hadith & Spirituality"
        if re.search(r"\b(interfaith|christian|jewish|hindu|buddhist|catholic|church|pope|pew|world religion|religion news|theology|secular|worship music)\b", hay):
            return cat, "Interfaith, Theology & World Religions"
        if re.search(r"\b(mosque|masjid|community|isna|icna|charity|relief|youth|council|center|austin|dallas|volunteer|family|event|summit|conference)\b", hay):
            return cat, "Muslim Community & Institutions"
        return cat, "Islamic Scholarship & Ethics"

    if cat == "culture":
        if tag in SECTION_TOPICS["culture"]:
            return cat, tag
        if re.search(r"\b(poetry|poem|poet|verse|stanza|sonnet|eulogy|thrush|poets\.org|lyric)\b", hay):
            return cat, "Poetry & Verse"
        if re.search(r"\b(museum|gallery|exhibition|sculpture|painting|architect|heritage|archaeolog|artifact|visual art|smithsonian|dma)\b", hay):
            return cat, "Visual Arts, Museums & Heritage"
        if re.search(r"\b(music|song|album|film|movie|cinema|streamer|theater|theatre|podcast|tv|television|show|critic|comedy)\b", hay):
            return cat, "Music, Film & Cultural Criticism"
        return cat, "Literature, Books & Essays"

    # global (outside US & MENA, plus Humanitarian & UN Affairs)
    if re.search(r"\b(weapon|missile|drone strike|counterterrorism|counter-terrorism|terrorism)\b", title_l):
        return cat, "International Security & Counter-Terrorism"
    if tag in SECTION_TOPICS["global"]:
        return cat, tag
    if re.search(r"\b(counterterrorism|counter-terrorism|terrorism|unoct|police|crown court|arrest|attack|extremism|cbrn|security|nato|defense|ukraine|russia|weapon|missile|drone strike|war|military|strikes?)\b", hay):
        return cat, "International Security & Counter-Terrorism"
    if re.search(r"(un news|unhcr|unrwa|international rescue|world central kitchen|amnesty|baitulmaal|basmah)", src_l) or re.search(r"\b(united nations|\bun\b|unhcr|unrwa|unicef|humanitarian|refugees?|famine|displaced|crisis relief|relief aid)\b", hay):
        return cat, "Humanitarian & UN Affairs"
    if re.search(r"\b(market|econom|trade|bank|oil|energy|tariff|gdp|imf|world bank|financ|invest|currency|stocks?|sanction)\b", hay):
        return cat, "Global Economy & Markets"
    return cat, "Geopolitics & Diplomacy"


_GENERIC_CLICKED_DOMAINS = {
    "watchit.com", "yahoo.com", "proton.me", "amazon.eg", "alahlynet.com.eg",
    "orange.eg", "postscanmail.com", "app.postscanmail.com", "grammarly.com",
    "filerev.com", "my.filerev.com", "one.google.com", "search.google.com",
    "aistudio.google.com", "cloud.google.com", "utexas.edu",
}


def build_profile_matcher(profile: dict, conn: sqlite3.Connection = None) -> dict:
    """
    Compiles data/interest_profile.json (keywords, core_themes focus/search_query,
    companies_and_orgs) plus non-utility clicked/pinned portal_bookmarks into a
    reusable, tokenized affinity scorer.
    """
    prof = profile or {}
    org_patterns = []
    seen_orgs = set()
    for org in (prof.get("companies_and_orgs") or []):
        o = str(org or "").strip()
        if len(o) < 3 or o.lower() in seen_orgs:
            continue
        seen_orgs.add(o.lower())
        org_patterns.append((o, re.compile(rf"\b{re.escape(o)}\b", re.I)))

    raw_phrases = []
    for kw in (prof.get("news_keywords") or []) + (prof.get("research_keywords") or []):
        s = str(kw or "").strip()
        if s:
            raw_phrases.append(s)
    for t in (prof.get("core_themes") or []):
        if isinstance(t, dict):
            for field in ("topic", "search_query", "focus"):
                s = str(t.get(field) or "").strip()
                if s:
                    raw_phrases.append(s)

    phrases = []
    seen_phrases = set()
    for s in raw_phrases:
        sl = s.lower()
        if sl in seen_phrases:
            continue
        seen_phrases.add(sl)
        toks = title_tokens(s)
        if toks:
            phrases.append((sl, toks))

    clicked_domains = {}
    clicked_tokens = set()
    clicked_labels = []
    if conn is not None:
        try:
            bm_rows = conn.execute(
                """
                SELECT title, domain, url, pinned, click_count
                FROM portal_bookmarks
                WHERE click_count > 0 OR pinned = 1
                ORDER BY click_count DESC, pinned DESC
                LIMIT 80
                """
            ).fetchall()
            excluded = {d.lower() for d in (UTILITY_NON_NEWS_DOMAINS | IGNORED_DOMAINS | _GENERIC_CLICKED_DOMAINS)}
            for btitle, bdom, burl, bpinned, bclicks in bm_rows:
                dom = str(bdom or "").strip().lower().removeprefix("www.")
                if not dom and burl:
                    dom = urllib.parse.urlparse(str(burl)).netloc.lower().removeprefix("www.")
                if not dom or dom in excluded or re.match(r"^\d{1,3}(\.\d{1,3}){3}$", dom) or any(dom.endswith("." + ex) for ex in ("google.com", "live.com", "yahoo.com", "proton.me", "amazon.eg")):
                    continue
                if re.search(r"(@|mail|inbox|account|bank|login)", str(btitle or ""), re.I):
                    continue
                clicks = max(0, int(bclicks or 0))
                pinned = bool(bpinned)
                weight = min(10.0, math.log1p(clicks) * 2.5 + (3.0 if pinned else 0.0))
                if weight <= 0:
                    continue
                clicked_domains[dom] = max(clicked_domains.get(dom, 0.0), round(weight, 2))
                for tok in title_tokens(str(btitle or "")):
                    if len(tok) >= 4:
                        clicked_tokens.add(tok)
                lbl = str(btitle or "").strip()
                if lbl and lbl not in clicked_labels and len(clicked_labels) < 10:
                    clicked_labels.append(lbl)
        except Exception:
            pass

    return {
        "org_patterns": org_patterns,
        "phrases": phrases,
        "clicked_domains": clicked_domains,
        "clicked_tokens": clicked_tokens,
        "clicked_labels": clicked_labels,
    }


def score_profile_affinity(title: str, text: str, url: str, source_name: str, matcher: dict) -> dict:
    """
    Scores an item against the compiled profile matcher using tokenized phrase matching,
    tracked organizations (companies_and_orgs), and non-utility clicked/pinned bookmarks.
    """
    if not matcher:
        return {"phrase_score": 0.0, "org_score": 0.0, "click_score": 0.0, "preselect_score": 0.0, "rank_boost": 0.0}
    hay_l = f"{title} {text}".lower()
    hay_tokens = title_tokens(f"{title} {text}")

    phrase_score = 0.0
    for pl, ptoks in (matcher.get("phrases") or []):
        if len(ptoks) == 1:
            if ptoks & hay_tokens:
                phrase_score += 4.0
        else:
            if len(pl) <= 60 and pl in hay_l:
                phrase_score += 8.0
            else:
                ov = len(ptoks & hay_tokens)
                if ov >= 2 and (ov / float(len(ptoks))) >= 0.5:
                    phrase_score += 5.0 * (ov / float(len(ptoks)))
        if phrase_score >= 28.0:
            phrase_score = 28.0
            break

    org_score = 0.0
    for _oname, oreg in (matcher.get("org_patterns") or []):
        if oreg.search(hay_l):
            org_score += 10.0
            if org_score >= 20.0:
                org_score = 20.0
                break

    click_score = 0.0
    dom = ""
    if url:
        dom = urllib.parse.urlparse(str(url)).netloc.lower().removeprefix("www.")
    src_l = str(source_name or "").lower()
    for cdom, cw in (matcher.get("clicked_domains") or {}).items():
        if (dom and (dom == cdom or dom.endswith("." + cdom))) or (len(cdom) >= 5 and cdom.split(".")[0] in src_l and cdom in src_l):
            click_score += cw
            break
    if matcher.get("clicked_tokens") and len(hay_tokens & matcher["clicked_tokens"]) >= 2:
        click_score += 4.0
    click_score = min(12.0, click_score)

    preselect_score = min(60.0, phrase_score + org_score + click_score)
    rank_boost = min(14.0, phrase_score * 0.32 + org_score * 0.5 + click_score * 0.6)
    return {
        "phrase_score": round(phrase_score, 2),
        "org_score": round(org_score, 2),
        "click_score": round(click_score, 2),
        "preselect_score": round(preselect_score, 2),
        "rank_boost": round(rank_boost, 2),
    }


def format_profile_context(profile: dict, matcher: dict = None) -> str:
    """Formats a compact, high-signal profile block including theme focus, orgs, and clicked bookmarks."""
    prof = profile or {}
    summary = str(prof.get("semantic_summary") or "").strip()[:650]
    theme_lines = []
    for t in (prof.get("core_themes") or [])[:12]:
        if isinstance(t, dict) and t.get("topic"):
            focus = str(t.get("focus") or "").strip()
            theme_lines.append(f"{str(t['topic']).strip()}: {focus}" if focus else str(t["topic"]).strip())
    themes_str = "; ".join(theme_lines)[:900]
    orgs_str = ", ".join(str(o).strip() for o in (prof.get("companies_and_orgs") or [])[:25] if str(o).strip())[:450]
    bm_domains = ", ".join(str(d).strip() for d in (prof.get("bookmark_domains") or [])[:16] if str(d).strip())[:380]
    priority_kws = ", ".join(dict.fromkeys(
        [str(k).strip() for k in (prof.get("news_keywords") or []) + (prof.get("research_keywords") or []) if str(k).strip()]
    ))[:700]
    parts = [
        f"Summary: {summary}" if summary else "",
        f"Core themes & focus: {themes_str}" if themes_str else "",
        f"Tracked organizations: {orgs_str}" if orgs_str else "",
        f"Bookmark domains: {bm_domains}" if bm_domains else "",
        f"Priority keywords: {priority_kws}" if priority_kws else "",
    ]
    if matcher and matcher.get("clicked_labels"):
        parts.append("High-affinity bookmarks (clicked/pinned): " + ", ".join(matcher["clicked_labels"][:10]))
    return "\n".join(p for p in parts if p)


def local_categorize_and_summarize(item: dict, keywords: list, themes: list = None, matcher: dict = None) -> dict:
    hint = item.get("scope_hint") or "auto"
    if hint == "science_events":
        cat = "science_latest"
    elif hint in VALID_CATEGORIES:
        cat = hint
    elif hint == "science":
        cat = "science_latest"
    else:
        hay = f"{item.get('title', '')} {item.get('raw_text', '')}".lower()
        if item.get("language") == "ar" or re.search(r"\b(egypt|cairo|alexandria|suez)\b", hay):
            cat = "local_eg"
        elif re.search(r"\b(u\.s\.|united states|texas|dallas|denton|austin|washington|congress|white house|nsf|nih)\b", hay):
            cat = "local_us"
        else:
            cat = "global"

    raw = (item.get("brief_summary") or item.get("raw_text") or "").strip()
    if has_garbled_text(raw):
        raw = ""
    if len(raw) > 520:
        cut = raw[:520]
        last_period = max(cut.rfind(". "), cut.rfind("؟ "), cut.rfind("۔ "), cut.rfind("، "))
        raw = (cut[: last_period + 1] if last_period > 220 else cut.rsplit(" ", 1)[0] + "…").strip()

    eff_matcher = matcher or build_profile_matcher({"news_keywords": keywords, "core_themes": themes or []})
    aff = score_profile_affinity(item.get("title", ""), raw, item.get("url", ""), item.get("source_name", ""), eff_matcher)
    score = min(98, int(round(26 + aff["preselect_score"] + (12 if item.get("cited_by_count", 0) > 10 else 0))))

    cat, topic_tag = enforce_category_and_topic({**item, "brief_summary": raw}, cat, "")
    return {"brief_summary": raw, "category": cat, "relevance_score": score, "topic_tag": topic_tag}


PRESELECT_CAPS = {
    "global": 45,
    "regional": 48,
    "local_us": 36,
    "local_eg": 35,
    "tech": 36,
    "health": 32,
    "faith": 30,
    "culture": 30,
    "personal_admin": 25,
    "science": 60,
    "sports": 28,
    "hiking": 24,
}


def preselect_candidates_for_gemini(items: list, profile: dict, conn: sqlite3.Connection = None) -> list:
    """
    Cheaply scores and trims large brand-new candidate pools down to ~200 items max
    before calling Gemini, using tokenized profile/org/bookmark-click matching.
    """
    if len(items) <= 200:
        return items
    themes = profile.get("core_themes") or []
    keywords = [str(k) for k in (profile.get("news_keywords") or []) + (profile.get("research_keywords") or [])]
    matcher = build_profile_matcher(profile, conn)
    today_ed = datetime.now().strftime("%Y-%m-%d")

    buckets = {}
    for it in items:
        est = local_categorize_and_summarize(it, keywords, themes, matcher=matcher)
        cat = est["category"]
        bucket = "science" if cat.startswith("science") else cat
        fresh = _freshness_bonus(it.get("published_at", ""), today_ed, is_science=(bucket == "science"))
        cites = min(12.0, math.log10(max(0, int(it.get("cited_by_count") or 0)) + 1) * 4.0)
        score = float(est["relevance_score"]) + fresh + cites
        buckets.setdefault(bucket, []).append((score, it.get("source_name") or "unknown", it))

    kept = []
    for bucket, entries in buckets.items():
        cap = PRESELECT_CAPS.get(bucket, 35)
        entries.sort(key=lambda x: -x[0])
        src_counts = {}
        selected = []
        overflow = []
        # Pass 1: soft per-source cap of 4
        for sc, src, it in entries:
            if len(selected) >= cap:
                break
            if src_counts.get(src, 0) < 4:
                selected.append(it)
                src_counts[src] = src_counts.get(src, 0) + 1
            else:
                overflow.append(it)
        # Pass 2: fill remaining room if bucket still under cap
        for it in overflow:
            if len(selected) >= cap:
                break
            selected.append(it)
        kept.extend(selected)

    print(f"[INFO] Pre-selected {len(kept)} of {len(items)} brand-new candidates for Gemini (saves API quota)...")
    return kept


def summarize_and_categorize_batch(items: list, profile: dict, api_key: str, conn: sqlite3.Connection = None) -> list:
    themes = profile.get("core_themes") or []
    keywords = [str(k) for k in (profile.get("news_keywords") or []) + (profile.get("research_keywords") or [])]
    matcher = build_profile_matcher(profile, conn)
    if not api_key or not items:
        return [local_categorize_and_summarize(it, keywords, themes, matcher=matcher) for it in items]

    out = [None] * len(items)
    batch_size = 30
    profile_ctx = format_profile_context(profile, matcher)
    # Separate items by native headline language so Gemini NEVER mixes/translates AR <-> EN in one batch
    ar_indices = [i for i, it in enumerate(items) if is_natively_arabic(it.get("title", ""))]
    en_indices = [i for i, it in enumerate(items) if not is_natively_arabic(it.get("title", ""))]
    batches = []
    for lang_code, idx_list in (("en", en_indices), ("ar", ar_indices)):
        for start in range(0, len(idx_list), batch_size):
            batches.append((lang_code, idx_list[start : start + batch_size]))

    def _process_batch(lang_and_indices):
        batch_lang, batch_indices = lang_and_indices
        is_ar_batch = batch_lang == "ar"
        lang_rule = (
            "CRITICAL LANGUAGE RULE: Every item below is natively ARABIC. Write every brief_summary strictly in MODERN STANDARD ARABIC. NEVER translate into English."
            if is_ar_batch
            else "CRITICAL LANGUAGE RULE: Every item below is natively ENGLISH. Write every brief_summary strictly in ENGLISH. NEVER translate into Arabic."
        )
        payload = [
            {
                "i": orig_idx,
                "title": items[orig_idx]["title"][:180],
                "snippet": (items[orig_idx].get("raw_text") or "")[:750],
                "source": items[orig_idx].get("source_name", ""),
                "hint": items[orig_idx].get("scope_hint", "auto"),
                "lang": batch_lang,
            }
            for orig_idx in batch_indices
        ]
        prompt = f"""You are a concise, informative executive news editor summarizing and ranking items for Dr. Islam Akef Ebeid.
{profile_ctx}

{lang_rule}

Rules:
- "category" MUST be one of:
  - "global": world news OUTSIDE the United States and MENA (Europe, Asia, Latin America, Sub-Saharan Africa, UN & humanitarian affairs, international counter-terrorism)
  - "regional": United States (national politics/policy/economy/finance) AND Middle East & North Africa (MENA) news
  - "local_us": Local TEXAS news ONLY (Dallas, Denton, Austin, Houston, Fort Worth, DFW, Plano, Texas Legislature/community)
  - "local_eg": Egypt & NATIVELY ARABIC news ONLY (never non-Arabic titles)
  - "tech": Tech, AI & Industry news (AI platforms, software, cloud, cybersecurity, semiconductors, startups, digital economy)
  - "health": Health & Wellness (medicine, clinical care, public health, mental health, fitness, biotech, genetics, nutrition)
  - "faith": Islamic scholarship, Quran/Hadith reflections, ethics, Muslim community life, interfaith & world religion news
  - "culture": poetry, verse, literature, book reviews, essays, museums, visual arts, music, film & cultural criticism
  - "personal_admin": personal/administrative email items
  - "science_latest": scholarly research papers, preprints, climate/natural sciences, conferences, events, and academic publisher news
  - "science_sota": highly-cited / state-of-the-art research papers
- "topic_tag": MUST be chosen verbatim from the exact allowlist for the chosen category:
  - global: {", ".join(SECTION_TOPICS["global"])}
  - regional: {", ".join(SECTION_TOPICS["regional"])}
  - local_us: {", ".join(SECTION_TOPICS["local_us"])}
  - local_eg: {", ".join(SECTION_TOPICS["local_eg"])}
  - tech: {", ".join(SECTION_TOPICS["tech"])}
  - health: {", ".join(SECTION_TOPICS["health"])}
  - faith: {", ".join(SECTION_TOPICS["faith"])}
  - culture: {", ".join(SECTION_TOPICS["culture"])}
  - personal_admin: {", ".join(SECTION_TOPICS["personal_admin"])}
  - science_latest / science_sota: {", ".join(SECTION_TOPICS["science"])}
- Anti-misclassification rules:
  - Do NOT label non-biomedical AI/CS/publishing papers as "Biomedical AI & Bioinformatics".
  - Route Graph Neural Networks / GNN / GCN / GAT / Graph Transformer papers into "Graph Neural Networks".
  - Route conferences, workshops, CFPs, annual meetings, awards, journal issues, peer-review/publisher news, retractions, faculty/postdoc postings into "Conferences, Events & Publishers News".
  - In Arabic (local_eg), put music/cinema/heritage/sports in "الثقافة والفن والتراث" (never "الشأن الديني والفكر"), and put Egyptian economy/wages/inflation/poverty in "الاقتصاد والأسواق".
  - Do NOT put crypto/finance newsletters or US retirement/tax articles in science.
- "brief_summary": Write 3 to 4 COMPLETE, well-formed sentences (45-85 words) giving real context in the EXACT SAME LANGUAGE as the headline ({'ARABIC' if is_ar_batch else 'ENGLISH'}). Do NOT repeat the headline verbatim or cut off mid-sentence.
- "relevance_score": integer 10-98 using the FULL range across ALL his diverse themes:
  - 82-98: direct hit on ANY of his core themes, strong bookmark-domain match, direct university/funding/admin relevance, or major breaking news
  - 60-81: solid overlap with tech, health, industry, finance, higher ed, science, civic affairs, or humanities
  - 40-59: useful general world, regional, or local news
  - 10-39: low-signal filler or off-topic noise (will be filtered out)

Return ONLY JSON: {{"items":[{{"i":0,"brief_summary":"...","category":"global","topic_tag":"Geopolitics & Diplomacy","relevance_score":72}}]}}

ITEMS:
{json.dumps(payload, ensure_ascii=False)}"""
        try:
            res = call_gemini_json(api_key, prompt, timeout=45, tier="bulk")
            raw_rows = res if isinstance(res, list) else (res.get("items") if isinstance(res, dict) else [])
            rows = []
            for row in raw_rows or []:
                if not isinstance(row, dict):
                    continue
                idx = int(row.get("i", -1))
                if 0 <= idx < len(items):
                    local_fb = local_categorize_and_summarize(items[idx], keywords, themes, matcher=matcher)
                    cat = str(row.get("category") or "").strip()
                    if cat not in VALID_CATEGORIES:
                        cat = local_fb["category"]
                    tag = str(row.get("topic_tag") or "").strip()[:60] or local_fb["topic_tag"]
                    brief = str(row.get("brief_summary") or "").strip()[:900]
                    if has_garbled_text(brief) or is_language_mismatch(items[idx]["title"], brief):
                        fb_brief = local_fb["brief_summary"]
                        brief = "" if is_language_mismatch(items[idx]["title"], fb_brief) else fb_brief
                    cat, tag = enforce_category_and_topic({**items[idx], "brief_summary": brief}, cat, tag)
                    rows.append((idx, {
                        "brief_summary": brief,
                        "category": cat,
                        "topic_tag": tag,
                        "relevance_score": max(0, min(100, int(row.get("relevance_score") or 50))),
                    }))
            return rows, None
        except Exception as e:
            return [], str(e)

    # Paced sequential execution avoids bursting free-tier RPM limits
    quota_notice_printed = False
    for b_idx, batch in enumerate(batches):
        if b_idx > 0 and not quota_notice_printed:
            time.sleep(1.5)
        rows, err_msg = _process_batch(batch)
        if err_msg:
            if "circuit breaker active" in err_msg.lower() or "quota exhausted" in err_msg.lower():
                if not quota_notice_printed:
                    remaining_batches = len(batches) - b_idx
                    print(f"[INFO] Gemini quota exhausted — using local fallback for remaining {remaining_batches} batch(es).")
                    quota_notice_printed = True
                break
            blang, bidxs = batch
            print(f"[WARN] Gemini batch ({blang}, {len(bidxs)} items) fallback: {err_msg}")
        else:
            for idx, val in rows:
                out[idx] = val

    for idx, val in enumerate(out):
        if val is None:
            out[idx] = local_categorize_and_summarize(items[idx], keywords, themes, matcher=matcher)
    return out


CATEGORY_TARGETS = {
    "global": 56,
    "regional": 60,
    "local_us": 48,
    "local_eg": 60,
    "tech": 48,
    "health": 40,
    "faith": 40,
    "culture": 40,
    "personal_admin": 28,
    "science": 112,
    "sports": 28,
    "hiking": 24,
}


def _parse_published_age_days(published_at: str, edition_date: str):
    """Returns age in days relative to edition_date, supporting ISO 8601, RFC 2822, and month-name dates."""
    s = str(published_at or "").strip()
    if not s:
        return None
    try:
        ed = datetime.strptime(str(edition_date or "")[:10], "%Y-%m-%d").date()
    except Exception:
        return None
    pub = None
    m = re.match(r"^(\d{4}-\d{2}-\d{2})", s)
    if m:
        try:
            pub = datetime.strptime(m.group(1), "%Y-%m-%d").date()
        except Exception:
            pub = None
    if pub is None:
        try:
            dt = parsedate_to_datetime(s)
            if dt is not None:
                pub = dt.date()
        except Exception:
            pub = None
    if pub is None:
        for fmt in ("%b %d, %Y", "%B %d, %Y", "%d %b %Y"):
            try:
                pub = datetime.strptime(s[:20].strip(), fmt).date()
                break
            except Exception:
                continue
    if pub is None:
        return None
    return max(0, (ed - pub).days)


def _freshness_bonus(published_at: str, edition_date: str, is_science: bool = False, is_sota: bool = False) -> float:
    """
    Date-first scoring tiers strictly larger than the relevance/profile spread so
    today's date ALWAYS precedes the interest profile, while profile & relevance
    rank stories within each freshness tier.
    """
    age = _parse_published_age_days(published_at, edition_date)
    if age is None:
        return 0.0
    if is_science and is_sota:
        if age <= 7:
            return 140.0
        if age <= 30:
            return 90.0
        if age <= 90:
            return 50.0
        if age <= 365:
            return 20.0
        return -40.0
    if is_science:
        if age == 0:
            return 260.0
        if age == 1:
            return 200.0
        if age <= 3:
            return 140.0
        if age <= 7:
            return 90.0
        if age <= 14:
            return 40.0
        if age <= 30:
            return 0.0
        return -60.0
    if age == 0:
        return 400.0
    if age == 1:
        return 280.0
    if age <= 3:
        return 160.0
    if age <= 7:
        return 60.0
    if age <= 14:
        return -40.0
    if age <= 30:
        return -120.0
    return -220.0


def rank_edition_with_diversity(conn: sqlite3.Connection, edition_date: str, profile: dict = None):
    """
    Re-ranks today's edition within each category using:
      1. Composite score = (relevance * 1.35) + profile_click_affinity + freshness_bonus + bookmark_origin_bonus (+ citation log boost for SOTA)
      2. Near-duplicate story suppression (title Jaccard >= 0.55 -> rank_position = 9999)
      3. Greedy MMR diversity selection across topic_tag, source_name, and title overlap
         with a soft per-source cap on pass 1 (3 news/RSS, 4 academic APIs).
    """
    if profile is None and PROFILE_PATH.exists():
        try:
            profile = json.loads(PROFILE_PATH.read_text(encoding="utf-8"))
        except Exception:
            profile = {}
    matcher = build_profile_matcher(profile or {}, conn)
    cur = conn.cursor()
    src_origins = {
        r[0]: (r[1] or "")
        for r in cur.execute("SELECT id, origin FROM newssources").fetchall()
    }
    rows = cur.execute(
        """
        SELECT id, source_id, source_name, title, category, cited_by_count, published_at, relevance_score, topic_tag, url, brief_summary
        FROM news_items
        WHERE edition_date = ?
        """,
        (edition_date,),
    ).fetchall()

    by_cat = {}
    for r in rows:
        raw_cat = r[4] or "global"
        bucket = "science" if raw_cat.startswith("science") else raw_cat
        by_cat.setdefault(bucket, []).append(r)

    updates = []
    for cat, items in by_cat.items():
        is_acad = cat == "science"
        per_src_cap = 6 if is_acad else (4 if cat in ("sports", "hiking") else 3)
        max_src_hard = 8 if is_acad else (5 if cat in ("personal_admin", "sports", "hiking") else 4)
        target = CATEGORY_TARGETS.get(cat, 28)

        scored = []
        for r in items:
            iid, sid, sname, title, raw_cat, cites, pub, rel, ttag, url, brief = r
            origin = src_origins.get(sid, "")
            bm_bonus = 6.0 if origin in ("bookmark", "bookmark_discovered") else 0.0
            fresh_bonus = _freshness_bonus(pub, edition_date, is_science=is_acad, is_sota=(raw_cat == "science_sota"))
            cite_bonus = min(15.0, math.log10(max(0, int(cites or 0)) + 1) * 5.0) if (raw_cat == "science_sota" or int(cites or 0) > 0) else 0.0
            sota_bonus = 4.0 if raw_cat == "science_sota" else 0.0
            event_bonus = 3.0 if (ttag or "").strip() == EVENTS_TOPIC else 0.0
            aff = score_profile_affinity(title or "", brief or "", url or "", sname or "", matcher)
            comp = (float(rel or 50) * 1.35) + aff["rank_boost"] + fresh_bonus + bm_bonus + cite_bonus + sota_bonus + event_bonus
            scored.append({
                "id": iid,
                "source": (sname or "").strip() or "unknown",
                "title": title or "",
                "tokens": title_tokens(title or ""),
                "topic": (ttag or "").strip().lower() or cat,
                "is_event": (ttag or "").strip() == EVENTS_TOPIC,
                "composite": round(comp, 2),
            })

        # Sort best-first for near-duplicate suppression
        scored.sort(key=lambda x: (-x["composite"], -x["id"]))
        unique_pool = []
        for cand in scored:
            if cand["tokens"] and any(jaccard_sim(cand["tokens"], k["tokens"]) >= 0.55 for k in unique_pool):
                updates.append((cand["composite"], 9999, cand["id"]))
                continue
            unique_pool.append(cand)

        selected = []
        topic_counts = {}
        source_counts = {}
        remaining = list(unique_pool)

        # Reserve up to 12 Conferences, Events & Publishers News slots and up to 10 Higher Ed & Research Policy slots in Science Desk
        if cat == "science":
            event_cands = [x for x in remaining if x["is_event"]]
            ev_cap = min(12, len(event_cands))
            while event_cands and sum(1 for s in selected if s["is_event"]) < ev_cap:
                best_ev = None
                best_ev_score = -1e9
                for x in event_cands:
                    sc = x["composite"] - 8.0 * source_counts.get(x["source"], 0)
                    if sc > best_ev_score:
                        best_ev_score = sc
                        best_ev = x
                if best_ev is None:
                    break
                selected.append(best_ev)
                remaining.remove(best_ev)
                event_cands.remove(best_ev)
                topic_counts[best_ev["topic"]] = topic_counts.get(best_ev["topic"], 0) + 1
                source_counts[best_ev["source"]] = source_counts.get(best_ev["source"], 0) + 1

            he_key = "higher ed & research policy"
            he_cands = [x for x in remaining if x["topic"] == he_key]
            he_cap = min(10, len(he_cands))
            while he_cands and sum(1 for s in selected if s["topic"] == he_key) < he_cap:
                best_he = None
                best_he_score = -1e9
                for x in he_cands:
                    sc = x["composite"] - 8.0 * source_counts.get(x["source"], 0)
                    if sc > best_he_score:
                        best_he_score = sc
                        best_he = x
                if best_he is None:
                    break
                selected.append(best_he)
                remaining.remove(best_he)
                he_cands.remove(best_he)
                topic_counts[best_he["topic"]] = topic_counts.get(best_he["topic"], 0) + 1
                source_counts[best_he["source"]] = source_counts.get(best_he["source"], 0) + 1

            gnn_key = GNN_TOPIC.lower()
            gnn_cands = [x for x in remaining if x["topic"] == gnn_key]
            gnn_cap = min(14, len(gnn_cands))
            while gnn_cands and sum(1 for s in selected if s["topic"] == gnn_key) < gnn_cap:
                best_g = None
                best_g_score = -1e9
                for x in gnn_cands:
                    sc = x["composite"] - 6.0 * source_counts.get(x["source"], 0)
                    if sc > best_g_score:
                        best_g_score = sc
                        best_g = x
                if best_g is None:
                    break
                selected.append(best_g)
                remaining.remove(best_g)
                gnn_cands.remove(best_g)
                topic_counts[best_g["topic"]] = topic_counts.get(best_g["topic"], 0) + 1
                source_counts[best_g["source"]] = source_counts.get(best_g["source"], 0) + 1

        # Pass 1: respect soft per-source cap with MMR diversity penalty
        # Softly cap Conferences, Events & Publishers News in Science Desk so research papers stay rich
        ev_max_total = 18
        while remaining and len(selected) < target:
            ev_selected = sum(1 for s in selected if s["is_event"])
            eligible = [
                x for x in remaining
                if source_counts.get(x["source"], 0) < per_src_cap
                and (not (cat == "science" and x["is_event"] and ev_selected >= ev_max_total))
            ]
            if not eligible:
                break
            best = None
            best_mmr = -1e9
            for x in eligible:
                max_ov = max((jaccard_sim(x["tokens"], s["tokens"]) for s in selected), default=0.0)
                mmr = (
                    x["composite"]
                    - 12.0 * topic_counts.get(x["topic"], 0)
                    - 10.0 * source_counts.get(x["source"], 0)
                    - 25.0 * max_ov
                )
                if mmr > best_mmr:
                    best_mmr = mmr
                    best = x
            selected.append(best)
            remaining.remove(best)
            topic_counts[best["topic"]] = topic_counts.get(best["topic"], 0) + 1
            source_counts[best["source"]] = source_counts.get(best["source"], 0) + 1

        # Pass 2: relax soft per-source cap up to hard ceiling so no single outlet floods a section
        while remaining and len(selected) < target:
            eligible2 = [x for x in remaining if source_counts.get(x["source"], 0) < max_src_hard]
            if not eligible2:
                break
            best = None
            best_mmr = -1e9
            for x in eligible2:
                max_ov = max((jaccard_sim(x["tokens"], s["tokens"]) for s in selected), default=0.0)
                mmr = (
                    x["composite"]
                    - 10.0 * topic_counts.get(x["topic"], 0)
                    - 6.0 * source_counts.get(x["source"], 0)
                    - 25.0 * max_ov
                )
                if mmr > best_mmr:
                    best_mmr = mmr
                    best = x
            selected.append(best)
            remaining.remove(best)
            topic_counts[best["topic"]] = topic_counts.get(best["topic"], 0) + 1
            source_counts[best["source"]] = source_counts.get(best["source"], 0) + 1

        for pos, x in enumerate(selected, start=1):
            updates.append((x["composite"], pos, x["id"]))
        for extra_idx, x in enumerate(remaining, start=len(selected) + 1):
            updates.append((x["composite"], extra_idx, x["id"]))

    if updates:
        cur.executemany(
            "UPDATE news_items SET rank_score = ?, rank_position = ? WHERE id = ?",
            updates,
        )
        conn.commit()


def reclassify_and_clean_existing(conn: sqlite3.Connection) -> tuple:
    """
    Deletes garbled/junk rows from news_items and re-runs deterministic section &
    canonical topic classification on the last 4 days of editions.
    """
    cur = conn.cursor()
    all_rows = cur.execute(
        "SELECT id, source_name, title, brief_summary, category, language, venue, edition_date FROM news_items"
    ).fetchall()
    delete_ids = []
    for iid, sname, title, brief, cat, lang, venue, ed in all_rows:
        if has_garbled_text(title) or is_junk_title(title, sname) or ("\ufffd" in str(brief or "")):
            delete_ids.append((iid,))
    if delete_ids:
        cur.executemany("DELETE FROM news_items WHERE id = ?", delete_ids)
        conn.commit()

    latest_ed = cur.execute("SELECT MAX(edition_date) FROM news_items").fetchone()[0]
    reclassified = 0
    if latest_ed:
        src_scopes = {
            r[0]: (r[1] or "")
            for r in cur.execute("SELECT id, scope_hint FROM newssources").fetchall()
        }
        recent_rows = cur.execute(
            """
            SELECT id, source_id, source_name, title, brief_summary, category, language, venue, topic_tag, edition_date
            FROM news_items
            WHERE edition_date >= date(?, '-4 days')
            """,
            (latest_ed,),
        ).fetchall()
        updates = []
        editions_touched = set()
        for iid, sid, sname, title, brief, cat, lang, venue, ttag, ed in recent_rows:
            title_s = title or ""
            brief_s = brief or ""
            clean_lang = "ar" if is_natively_arabic(title_s) else "en"
            clean_brief = "" if is_language_mismatch(title_s, brief_s) else brief_s
            sname_l = (sname or "").strip().lower()
            is_job_alert_email = bool(re.search(r"(linkedin job|jobs-noreply@linkedin|glassdoor jobs|indeed|idealist|jobnotification)", sname_l))
            is_email_digest = sname_l.startswith("email digest")
            if is_job_alert_email:
                eff_scope = "personal_admin"
                eff_cat = "personal_admin"
                eff_tag = ""
            else:
                eff_scope = "auto" if is_email_digest else src_scopes.get(sid, "")
                eff_cat = "global" if (is_email_digest and (cat or "") == "personal_admin") else (cat or "global")
                eff_tag = "" if (is_email_digest and (cat or "") == "personal_admin") else (ttag or "")
            item_dict = {
                "title": title_s,
                "brief_summary": clean_brief,
                "source_name": sname or "",
                "venue": venue or "",
                "language": clean_lang,
                "scope_hint": eff_scope,
            }
            new_cat, new_tag = enforce_category_and_topic(item_dict, eff_cat, eff_tag)
            if (
                new_cat != (cat or "")
                or new_tag != (ttag or "")
                or clean_lang != (lang or "")
                or clean_brief != brief_s
            ):
                updates.append((new_cat, new_tag, clean_lang, clean_brief, iid))
                editions_touched.add(ed)
        if updates:
            cur.executemany(
                "UPDATE news_items SET category = ?, topic_tag = ?, language = ?, brief_summary = ? WHERE id = ?",
                updates,
            )
            conn.commit()
            reclassified = len(updates)
        for ed in sorted(editions_touched | {latest_ed}):
            if ed:
                rank_edition_with_diversity(conn, ed)
        deduplicate_edition_globally(conn, latest_ed)
        verify_no_duplicates_in_db(conn, latest_ed)
    return len(delete_ids), reclassified


def _canonical_url_key(url: str, title: str = "") -> str:
    u = str(url or "").strip().lower()
    if not u or u == "#" or u.startswith("gmail://"):
        return ""
    if "mail.google.com/" in u and "#" in u:
        base = u.split("?", 1)[0].rstrip("/")
        if title:
            nt = norm_title_key(title)
            return f"{base}|{nt}" if nt else base
        return base
    return u.split("#", 1)[0].split("?", 1)[0].rstrip("/")


def deduplicate_edition_globally(conn: sqlite3.Connection, edition_date: str) -> int:
    """
    Suppresses (rank_position = 9999) any active row across ALL categories/topics in
    the last 4 days whose canonical URL, normalized title, or title-token Jaccard (>= 0.62)
    already appeared in an earlier/higher-ranked row.
    """
    cur = conn.cursor()
    rows = cur.execute(
        """
        SELECT id, edition_date, category, topic_tag, url, title, rank_position, relevance_score
        FROM news_items
        WHERE edition_date >= date(?, '-4 days') AND rank_position < 9999
        ORDER BY
            CASE WHEN edition_date = ? THEN 0 ELSE 1 END ASC,
            edition_date DESC,
            rank_position ASC,
            relevance_score DESC,
            id DESC
        """,
        (edition_date, edition_date),
    ).fetchall()
    seen_urls = set()
    seen_titles = set()
    kept_tokens = []
    suppress_ids = []
    for iid, ed, cat, ttag, url, title, rpos, rel in rows:
        uk = _canonical_url_key(url, title)
        tk = norm_title_key(title or "")
        toks = title_tokens(title or "")
        is_dup = False
        if uk and uk in seen_urls:
            is_dup = True
        elif tk and tk in seen_titles:
            is_dup = True
        elif toks and len(toks) >= 4 and any(jaccard_sim(toks, kt) >= 0.62 for kt in kept_tokens):
            is_dup = True
        if is_dup:
            suppress_ids.append((iid,))
        else:
            if uk:
                seen_urls.add(uk)
            if tk:
                seen_titles.add(tk)
            if toks and len(toks) >= 4:
                kept_tokens.append(toks)
    if suppress_ids:
        cur.executemany("UPDATE news_items SET rank_position = 9999 WHERE id = ?", suppress_ids)
        conn.commit()
    return len(suppress_ids)


def verify_no_duplicates_in_db(conn: sqlite3.Connection, edition_date: str) -> dict:
    """Verifies zero duplicate URLs, normalized titles, or cross-topic overlaps in active rows of edition_date."""
    cur = conn.cursor()
    rows = cur.execute(
        """
        SELECT id, category, topic_tag, url, title
        FROM news_items
        WHERE edition_date = ? AND rank_position < 9999
        """,
        (edition_date,),
    ).fetchall()
    seen_urls = {}
    seen_titles = {}
    dup_urls = []
    dup_titles = []
    for iid, cat, ttag, url, title in rows:
        uk = _canonical_url_key(url, title)
        tk = norm_title_key(title or "")
        if uk:
            if uk in seen_urls:
                dup_urls.append((uk, seen_urls[uk], (iid, cat, ttag)))
            else:
                seen_urls[uk] = (iid, cat, ttag)
        if tk:
            if tk in seen_titles:
                dup_titles.append((tk, seen_titles[tk], (iid, cat, ttag)))
            else:
                seen_titles[tk] = (iid, cat, ttag)
    if dup_urls or dup_titles:
        print(f"[VERIFY WARN] Edition {edition_date}: {len(dup_urls)} dup URL(s), {len(dup_titles)} dup title(s).")
    else:
        print(f"[VERIFY OK] DB uniqueness check passed (0 duplicates, 0 cross-topic overlaps across {len(rows)} active rows in {edition_date}).")
    return {"active_rows": len(rows), "dup_urls": len(dup_urls), "dup_titles": len(dup_titles)}


def _is_valid_hero_image(img_url: str) -> bool:
    u = str(img_url or "").strip()
    if not u.startswith(("https://", "http://")):
        return False
    ul = u.lower()
    if any(bad in ul for bad in (".svg", "favicon", "logo", "sprite", "placeholder", "lh3.googleusercontent.com/j6_cofb", "news.google.com")):
        return False
    try:
        req = urllib.request.Request(u, headers={"User-Agent": USER_AGENT}, method="HEAD")
        with urllib.request.urlopen(req, timeout=8) as r:
            ct = (r.headers.get("Content-Type") or "").lower()
            return r.status == 200 and ct.startswith("image/")
    except Exception:
        try:
            req = urllib.request.Request(u, headers={"User-Agent": USER_AGENT, "Range": "bytes=0-1024"})
            with urllib.request.urlopen(req, timeout=8) as r:
                ct = (r.headers.get("Content-Type") or "").lower()
                return r.status in (200, 206) and ct.startswith("image/")
        except Exception:
            return False


def _wiki_search_hero_image(query: str) -> tuple:
    q = str(query or "").strip()
    if not q:
        return "", "", ""
    try:
        s_url = (
            "https://en.wikipedia.org/w/api.php?action=query&list=search"
            f"&srsearch={urllib.parse.quote(q)}&srlimit=4&format=json"
        )
        data = http_get_json(s_url, timeout=10, headers={"User-Agent": ACAD_USER_AGENT})
        hits = ((data.get("query") or {}).get("search") or [])
        for h in hits:
            title = str(h.get("title") or "").strip()
            if not title:
                continue
            enc = urllib.parse.quote(title.replace(" ", "_"), safe="")
            sum_url = f"https://en.wikipedia.org/api/rest_v1/page/summary/{enc}"
            try:
                sdata = http_get_json(sum_url, timeout=10, headers={"User-Agent": ACAD_USER_AGENT})
                img = ((sdata.get("originalimage") or {}).get("source") or (sdata.get("thumbnail") or {}).get("source") or "")
                if img and _is_valid_hero_image(img):
                    cap = str(sdata.get("description") or sdata.get("title") or title).strip()
                    return img, cap, f"Wikimedia Commons / Wikipedia ({title})"
            except Exception:
                continue
    except Exception:
        pass
    return "", "", ""


def fetch_main_story_image(lead_url: str, image_query: str, fallback_query: str = "") -> tuple:
    # 1. Try og:image / twitter:image when lead_url is a direct publisher page (not Google News redirect)
    u = str(lead_url or "").strip()
    if u.startswith(("https://", "http://")) and "news.google.com" not in u.lower():
        try:
            page_html = http_get_text(u, timeout=8)
            for pat in (
                r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)["\']',
                r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']og:image["\']',
                r'<meta[^>]+name=["\']twitter:image["\'][^>]+content=["\']([^"\']+)["\']',
            ):
                m = re.search(pat, page_html[:120000], re.I)
                if m:
                    cand = urllib.parse.urljoin(u, html_lib.unescape(m.group(1).strip()))
                    if _is_valid_hero_image(cand):
                        host = urllib.parse.urlparse(u).netloc.replace("www.", "")
                        return cand, "", host
        except Exception:
            pass
    # 2. Fall back to Wikipedia MediaWiki search -> REST summary photo
    for q in (image_query, fallback_query, "United Nations General Assembly", "Earth from space"):
        if q:
            img, cap, cred = _wiki_search_hero_image(q)
            if img:
                return img, cap, cred
    return "", "", ""


def build_main_story(conn: sqlite3.Connection, edition_date: str, profile: dict, api_key: str) -> dict:
    """
    Synthesizes the single most important English Main Story / Major Headline for
    edition_date with a longer multi-paragraph brief, key takeaways, story arc,
    why it matters, single hero photograph, and related source links.
    """
    cur = conn.cursor()
    rows = cur.execute(
        """
        SELECT id, source_name, title, url, brief_summary, category, topic_tag, published_at, relevance_score, rank_position, edition_date
        FROM news_items
        WHERE edition_date = ? AND rank_position < 9999
          AND language = 'en'
          AND category IN ('global', 'regional', 'tech', 'health', 'science_latest', 'science_sota', 'local_us')
        ORDER BY rank_position ASC, relevance_score DESC, id DESC
        LIMIT 60
        """,
        (edition_date,),
    ).fetchall()
    if len(rows) < 10:
        rows = cur.execute(
            """
            SELECT id, source_name, title, url, brief_summary, category, topic_tag, published_at, relevance_score, rank_position, edition_date
            FROM news_items
            WHERE edition_date >= date(?, '-2 days') AND rank_position < 9999
              AND language = 'en'
              AND category IN ('global', 'regional', 'tech', 'health', 'science_latest', 'science_sota', 'local_us')
            ORDER BY edition_date DESC, rank_position ASC, relevance_score DESC, id DESC
            LIMIT 60
            """,
            (edition_date,),
        ).fetchall()
    if not rows:
        return {}

    # Score candidates with relevance weighting, profile/org/click affinity, and multi-source cluster boost
    matcher = build_profile_matcher(profile or {}, conn)
    profile_ctx = format_profile_context(profile or {}, matcher)
    tok_list = [title_tokens(r[2] or "") for r in rows]
    scored = []
    for idx, r in enumerate(rows):
        rel = float(r[8] or 50)
        cat = r[5] or "global"
        cat_bonus = {"global": 10.0, "regional": 8.0, "tech": 6.0, "health": 6.0, "science_latest": 5.0, "science_sota": 6.0, "local_us": 3.0}.get(cat, 0.0)
        cluster_sz = sum(1 for j, t in enumerate(tok_list) if j != idx and tok_list[idx] and jaccard_sim(tok_list[idx], t) >= 0.28)
        fresh = _freshness_bonus(r[7] or "", edition_date, is_science=cat.startswith("science"), is_sota=(cat == "science_sota"))
        aff = score_profile_affinity(r[2] or "", r[4] or "", r[3] or "", r[1] or "", matcher)
        scored.append(((rel * 1.25) + aff["rank_boost"] + cat_bonus + fresh + min(12.0, cluster_sz * 4.0), idx, r))
    scored.sort(key=lambda x: -x[0])
    top_cands = scored[:20]

    chosen = None
    if api_key:
        cand_payload = [
            {
                "i": k,
                "id": c[2][0],
                "source": c[2][1],
                "category": c[2][5],
                "topic": c[2][6],
                "title": c[2][2],
                "summary": (c[2][4] or "")[:450],
                "published_at": c[2][7] or "",
            }
            for k, c in enumerate(top_cands)
        ]
        prompt = f"""You are the Editor-in-Chief of Dr. Islam Akef Ebeid's Morning News broadsheet.
READER INTEREST PROFILE:
{profile_ctx}

Pick the SINGLE most important, high-impact story of the day from the candidates below to lead the entire front page as the "Main Story".
DATE PRIORITY: Strongly prioritize stories published TODAY ({edition_date}) or yesterday over older stories; only pick an older story if no major breaking story exists from the last 48 hours.
Balance major global, geopolitical, security, economic, AI/technology, health, or landmark scientific significance WITH relevance to Dr. Ebeid's core themes, tracked organizations, and research/civic focus above. Avoid minor local items or job postings.
Include any genuinely related candidates as `related_indices` (0 to 4 indices).
Tailor `why_it_matters` specifically to how this story affects Dr. Ebeid's research, academic, industry, or civic perspective.

CRITICAL: Write strictly in polished ENGLISH (never Arabic).
Return ONLY JSON with this exact shape:
{{
  "lead_index": 0,
  "related_indices": [1, 2],
  "kicker": "Short 2-4 word label (e.g. Global Security · Lead Report)",
  "headline": "Crisp, authoritative front-page headline",
  "subheadline": "One tight analytical sentence summarizing the stakes",
  "long_brief": "Three rich paragraphs separated by \\n\\n (180-250 words total) explaining what happened, the key actors/evidence, and broader implications.",
  "why_it_matters": "Two sharp sentences explaining why this development matters for global policy, industry, or research.",
  "key_takeaways": ["4 concise bullet takeaways"],
  "story_arc": [
    {{"phase": "Background", "detail": "How we got here in 1-2 sentences."}},
    {{"phase": "Turning Point", "detail": "The key catalyst or escalation leading into today."}},
    {{"phase": "Today's Development", "detail": "What happened now in 1-2 sentences."}},
    {{"phase": "What to Watch Next", "detail": "The concrete next milestone or risk to monitor."}}
  ],
  "image_search_query": "2-4 word iconic real-world Wikipedia subject (e.g. 'United Nations headquarters', 'Microsoft headquarters', 'Semiconductor wafer', 'European Parliament')"
}}

CANDIDATES:
{json.dumps(cand_payload, ensure_ascii=False)}"""
        try:
            res = call_gemini_json(api_key, prompt, timeout=55, tier="strong")
            if isinstance(res, dict) and res.get("headline") and res.get("long_brief"):
                lead_i = int(res.get("lead_index") or 0)
                if not (0 <= lead_i < len(top_cands)):
                    lead_i = 0
                lead_row = top_cands[lead_i][2]
                rel_idxs = [int(x) for x in (res.get("related_indices") or []) if isinstance(x, (int, float, str)) and str(x).isdigit() and 0 <= int(x) < len(top_cands) and int(x) != lead_i][:4]
                related_links = [
                    {
                        "id": top_cands[ri][2][0],
                        "title": top_cands[ri][2][2],
                        "source_name": top_cands[ri][2][1],
                        "url": top_cands[ri][2][3],
                        "published_at": top_cands[ri][2][7] or "",
                    }
                    for ri in rel_idxs
                ]
                img_q = str(res.get("image_search_query") or "").strip()
                img_url, img_cap, img_cred = fetch_main_story_image(lead_row[3], img_q, lead_row[6] or lead_row[5])
                chosen = {
                    "edition_date": edition_date,
                    "headline": str(res.get("headline") or lead_row[2]).strip()[:220],
                    "subheadline": str(res.get("subheadline") or "").strip()[:320],
                    "kicker": str(res.get("kicker") or "Main Story").strip()[:80],
                    "primary_category": str(lead_row[5] or "global"),
                    "primary_topic": str(lead_row[6] or ""),
                    "lead_item_id": int(lead_row[0]),
                    "lead_url": str(lead_row[3] or ""),
                    "lead_source": str(lead_row[1] or ""),
                    "published_at": str(lead_row[7] or ""),
                    "image_url": img_url,
                    "image_caption": img_cap,
                    "image_credit": img_cred,
                    "long_brief": str(res.get("long_brief") or lead_row[4] or "").strip(),
                    "why_it_matters": str(res.get("why_it_matters") or "").strip(),
                    "key_takeaways": [str(x).strip() for x in (res.get("key_takeaways") or []) if str(x).strip()][:5],
                    "story_arc": [x for x in (res.get("story_arc") or []) if isinstance(x, dict) and x.get("phase") and x.get("detail")][:5],
                    "related_links": related_links,
                }
        except Exception as e:
            print(f"[WARN] Main Story Gemini synthesis fallback: {e}")

    if not chosen:
        lead_row = top_cands[0][2]
        rel_rows = [c[2] for c in top_cands[1:4]]
        img_url, img_cap, img_cred = fetch_main_story_image(lead_row[3], " ".join(lead_row[2].split()[:4]), lead_row[6] or "World map")
        chosen = {
            "edition_date": edition_date,
            "headline": str(lead_row[2] or "").strip(),
            "subheadline": str(lead_row[6] or lead_row[5]).strip(),
            "kicker": f"Main Story · {lead_row[6] or lead_row[5]}",
            "primary_category": str(lead_row[5] or "global"),
            "primary_topic": str(lead_row[6] or ""),
            "lead_item_id": int(lead_row[0]),
            "lead_url": str(lead_row[3] or ""),
            "lead_source": str(lead_row[1] or ""),
            "published_at": str(lead_row[7] or ""),
            "image_url": img_url,
            "image_caption": img_cap,
            "image_credit": img_cred,
            "long_brief": str(lead_row[4] or "").strip(),
            "why_it_matters": f"Top-ranked story across today's {lead_row[5]} coverage based on your interest profile.",
            "key_takeaways": [f"Reported by {lead_row[1]} under {lead_row[6] or lead_row[5]}."],
            "story_arc": [
                {"phase": "Today's Development", "detail": str(lead_row[4] or lead_row[2])},
                {"phase": "What to Watch Next", "detail": "Follow further reporting from linked sources below."},
            ],
            "related_links": [
                {"id": rr[0], "title": rr[2], "source_name": rr[1], "url": rr[3], "published_at": rr[7] or ""}
                for rr in rel_rows
            ],
        }

    now_iso = datetime.now().isoformat(timespec="seconds")
    cur.execute(
        """
        INSERT OR REPLACE INTO news_main_story (
            edition_date, headline, subheadline, kicker, primary_category, primary_topic,
            lead_item_id, lead_url, lead_source, published_at,
            image_url, image_caption, image_credit, long_brief, why_it_matters,
            key_takeaways_json, story_arc_json, related_links_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            chosen["edition_date"], chosen["headline"], chosen["subheadline"], chosen["kicker"],
            chosen["primary_category"], chosen["primary_topic"], chosen["lead_item_id"],
            chosen["lead_url"], chosen["lead_source"], chosen["published_at"],
            chosen["image_url"], chosen["image_caption"], chosen["image_credit"],
            chosen["long_brief"], chosen["why_it_matters"],
            json.dumps(chosen["key_takeaways"], ensure_ascii=False),
            json.dumps(chosen["story_arc"], ensure_ascii=False),
            json.dumps(chosen["related_links"], ensure_ascii=False),
            now_iso,
        ),
    )
    conn.commit()
    print(f"[OK] Built Main Story for {edition_date}: {chosen['headline'][:80]!r} (image={'OK' if chosen['image_url'] else 'NONE'}, {len(chosen['story_arc'])} arc steps)")
    return chosen


def _extract_wikimedia_potd_image(url: str, fallback_date: str = "") -> tuple:
    """Attempts to resolve an image URL and credit from a Wikimedia Commons POTD feed/page URL."""
    u = str(url or "").strip()
    if not u:
        return "", "", ""
    headers = {"User-Agent": ACAD_USER_AGENT}
    try:
        if "commons.wikimedia.org" in u.lower() or "wikipedia.org" in u.lower():
            m = re.search(r"(\d{4})[-/](\d{2})[-/](\d{2})", u) or re.search(r"(\d{4})[-/](\d{2})[-/](\d{2})", fallback_date or "")
            if m:
                yr, mo, dy = m.group(1), m.group(2), m.group(3)
                feat_url = f"https://en.wikipedia.org/api/rest_v1/feed/featured/{yr}/{mo}/{dy}"
                fdata = http_get_json(feat_url, timeout=10, headers=headers)
                img_obj = (fdata or {}).get("image") or {}
                src = (img_obj.get("image") or {}).get("source") or (img_obj.get("thumbnail") or {}).get("source") or ""
                if src and _is_valid_hero_image(src):
                    cap = strip_tags(((img_obj.get("description") or {}).get("text")) or img_obj.get("title") or "")[:240]
                    cred = strip_tags(((img_obj.get("artist") or {}).get("text")) or "Wikimedia Commons POTD")[:120]
                    return src, cap, cred
            page_html = http_get_text(u, timeout=10, headers=headers)
            for pat in (
                r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)["\']',
                r'<img[^>]+src=["\'](https://upload\.wikimedia\.org/wikipedia/commons/thumb/[^"\']+)["\']',
                r'<img[^>]+src=["\'](//upload\.wikimedia\.org/wikipedia/commons/[^"\']+)["\']',
            ):
                m_img = re.search(pat, page_html[:120000], re.I)
                if m_img:
                    cand = html_lib.unescape(m_img.group(1).strip())
                    if cand.startswith("//"):
                        cand = "https:" + cand
                    if _is_valid_hero_image(cand):
                        return cand, "", "Wikimedia Commons"
    except Exception:
        pass
    return "", "", ""


def build_hiking_feature(conn: sqlite3.Connection, edition_date: str, api_key: str) -> dict:
    """
    Selects ONE fresh Daily Hiking & Photography Feature live from active
    `category = 'hiking'` rows in `news_items` (AllTrails, Backpacker, Outside,
    The Trek, NPS, PetaPixel, Wikimedia Commons POTD, etc.) and stores it in
    `news_hiking_feature`. Replaces the old static 36-spot pool.
    """
    cur = conn.cursor()
    prior_urls = set()
    try:
        for pr in cur.execute(
            "SELECT source_url FROM news_hiking_feature WHERE edition_date <> ? AND source_url <> ''",
            (edition_date,),
        ).fetchall():
            if pr[0]:
                prior_urls.add(str(pr[0]).strip())
    except Exception:
        pass

    rows = cur.execute(
        """
        SELECT id, source_name, title, url, brief_summary, topic_tag, published_at, relevance_score, edition_date
        FROM news_items
        WHERE category = 'hiking'
          AND edition_date >= date(?, '-14 days')
          AND rank_position < 9999
        ORDER BY edition_date DESC, relevance_score DESC, id DESC
        LIMIT 80
        """,
        (edition_date,),
    ).fetchall()
    if not rows:
        print(f"[INFO] No active hiking items found for {edition_date}; skipping hiking feature.")
        return {}

    def _age_sort(r):
        age = _parse_published_age_days(r[6] or "", edition_date)
        return (age if age is not None else 999, -(float(r[7] or 50)), -int(r[0] or 0))

    fresh_unseen = [r for r in rows if str(r[3] or "").strip() not in prior_urls]
    pool = fresh_unseen if len(fresh_unseen) >= 3 else list(rows)
    pool.sort(key=_age_sort)
    top_cands = pool[:15]

    chosen = None
    if api_key:
        cand_payload = [
            {
                "i": k,
                "source": c[1],
                "topic": c[5],
                "title": c[2],
                "summary": (c[4] or "")[:400],
                "url": c[3],
                "published_at": c[6] or "",
            }
            for k, c in enumerate(top_cands)
        ]
        prompt = f"""You are the Field Dispatch editor selecting ONE daily hiking & outdoor photography feature for Dr. Islam Akef Ebeid's Morning News edition ({edition_date}).

Pick the single MOST visually compelling, scenic, and inspiring hiking trail, national park, wilderness destination, or landscape photography story from the candidates below.
Prefer trails/parks/destinations (e.g., AllTrails, NPS, Backpacker, Outside, The Trek, Wikimedia POTD) over pure camera-gear rumors or sales deals.
Include up to 5 related candidate indices as `related_indices`.

Return ONLY valid JSON with this exact shape:
{{
  "lead_index": 0,
  "related_indices": [1, 2, 3],
  "title": "Concise, vivid feature title (destination or trail name)",
  "location": "Park, state, or country",
  "region": "Short geographic region (e.g. Utah, USA or Patagonia, Argentina or Worldwide)",
  "trail_name": "Specific trail, overlook, or subject name if mentioned (else '')",
  "summary": "2-3 engaging sentences (45-80 words) grounded strictly in the chosen story/destination.",
  "photo_tip": "1-2 practical landscape/hiking photography tips matched to this terrain/subject (lighting, focal length, timing).",
  "image_search_query": "2-4 word real-world Wikipedia subject for hero photo fallback (e.g. 'Zion Canyon', 'Mount Rainier', 'Grand Canyon South Rim')",
  "maps_query": "Best Google Maps search query for this trail/park (empty string if purely conceptual/photo story)"
}}

CANDIDATES:
{json.dumps(cand_payload, ensure_ascii=False)}"""
        try:
            res = call_gemini_json(api_key, prompt, timeout=45, tier="strong")
            if isinstance(res, dict) and res.get("title"):
                lead_i = int(res.get("lead_index") or 0)
                if not (0 <= lead_i < len(top_cands)):
                    lead_i = 0
                lead = top_cands[lead_i]
                rel_idxs = [
                    int(x) for x in (res.get("related_indices") or [])
                    if isinstance(x, (int, float, str)) and str(x).isdigit() and 0 <= int(x) < len(top_cands) and int(x) != lead_i
                ][:5]
                related_hiking = [
                    {
                        "id": top_cands[ri][0],
                        "title": top_cands[ri][2],
                        "source_name": top_cands[ri][1],
                        "url": top_cands[ri][3],
                        "topic_tag": top_cands[ri][5] or "",
                        "published_at": top_cands[ri][6] or "",
                    }
                    for ri in rel_idxs
                ]
                img_q = str(res.get("image_search_query") or "").strip()
                img_url, img_cap, img_cred = "", "", ""
                if "wikimedia.org" in str(lead[3] or "").lower() or "wikipedia.org" in str(lead[3] or "").lower():
                    img_url, img_cap, img_cred = _extract_wikimedia_potd_image(lead[3], lead[6] or edition_date)
                if not img_url:
                    img_url, img_cap, img_cred = fetch_main_story_image(
                        lead[3],
                        img_q,
                        str(res.get("location") or "National Park landscape"),
                    )
                if not img_url:
                    for fq in ("National Park landscape", "Mountain hiking trail"):
                        img_url, img_cap, img_cred = _wiki_search_hero_image(fq)
                        if img_url:
                            break
                wiki_url = f"https://en.wikipedia.org/wiki/{urllib.parse.quote(img_q.replace(' ', '_'))}" if img_q else ""
                if "wikipedia.org" in str(lead[3] or "").lower() or "wikimedia.org" in str(lead[3] or "").lower():
                    wiki_url = str(lead[3])
                chosen = {
                    "edition_date": edition_date,
                    "title": str(res.get("title") or lead[2]).strip()[:200],
                    "location": str(res.get("location") or "").strip()[:140],
                    "region": str(res.get("region") or "").strip()[:100],
                    "trail_name": str(res.get("trail_name") or "").strip()[:140],
                    "summary": str(res.get("summary") or lead[4] or "").strip(),
                    "photo_tip": str(res.get("photo_tip") or "").strip(),
                    "source_name": str(lead[1] or "").strip(),
                    "source_url": str(lead[3] or "").strip(),
                    "published_at": str(lead[6] or "").strip(),
                    "image_url": img_url,
                    "image_caption": img_cap,
                    "image_credit": img_cred or str(lead[1] or ""),
                    "maps_query": str(res.get("maps_query") or "").strip()[:140],
                    "wiki_url": wiki_url,
                    "related_hiking": related_hiking,
                }
        except Exception as e:
            print(f"[WARN] Hiking feature Gemini fallback: {e}")

    if not chosen:
        lead = next(
            (r for r in top_cands if re.search(r"(alltrails|nps\.gov|national park|trail|hike|wikimedia|backpacker|the trek|outside)", f"{r[1]} {r[2]}", re.I)),
            top_cands[0],
        )
        img_url, img_cap, img_cred = "", "", ""
        if "wikimedia.org" in str(lead[3] or "").lower() or "wikipedia.org" in str(lead[3] or "").lower():
            img_url, img_cap, img_cred = _extract_wikimedia_potd_image(lead[3], lead[6] or edition_date)
        if not img_url:
            img_url, img_cap, img_cred = fetch_main_story_image(
                lead[3],
                " ".join(re.findall(r"[A-Za-z]+", lead[2] or "")[:4]),
                "Mountain hiking trail",
            )
        if not img_url:
            img_url, img_cap, img_cred = _wiki_search_hero_image("National Park landscape")
        related_hiking = [
            {
                "id": r[0],
                "title": r[2],
                "source_name": r[1],
                "url": r[3],
                "topic_tag": r[5] or "",
                "published_at": r[6] or "",
            }
            for r in top_cands if r[0] != lead[0]
        ][:5]
        chosen = {
            "edition_date": edition_date,
            "title": str(lead[2] or "").strip()[:200],
            "location": str(lead[5] or "Outdoor Dispatch"),
            "region": "Field Dispatch",
            "trail_name": "",
            "summary": str(lead[4] or "").strip(),
            "photo_tip": "Arrive 30–45 minutes before sunrise or sunset for warm directional light across terrain features; shoot at f/8–f/11 for deep front-to-back sharpness.",
            "source_name": str(lead[1] or "").strip(),
            "source_url": str(lead[3] or "").strip(),
            "published_at": str(lead[6] or "").strip(),
            "image_url": img_url,
            "image_caption": img_cap,
            "image_credit": img_cred or str(lead[1] or ""),
            "maps_query": "",
            "wiki_url": str(lead[3]) if "wikipedia" in str(lead[3] or "").lower() else "",
            "related_hiking": related_hiking,
        }

    now_iso = datetime.now().isoformat(timespec="seconds")
    cur.execute(
        """
        INSERT OR REPLACE INTO news_hiking_feature (
            edition_date, title, location, region, trail_name, summary,
            photo_tip, source_name, source_url, published_at, image_url,
            image_caption, image_credit, maps_query, wiki_url,
            related_hiking_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            chosen["edition_date"], chosen["title"], chosen["location"], chosen["region"],
            chosen["trail_name"], chosen["summary"], chosen["photo_tip"],
            chosen["source_name"], chosen["source_url"], chosen["published_at"],
            chosen["image_url"], chosen["image_caption"], chosen["image_credit"],
            chosen["maps_query"], chosen["wiki_url"],
            json.dumps(chosen["related_hiking"], ensure_ascii=False),
            now_iso,
        ),
    )
    conn.commit()
    print(f"[OK] Built Hiking Feature for {edition_date}: {chosen['title'][:80]!r} (source={chosen['source_name']}, image={'OK' if chosen['image_url'] else 'NONE'})")
    return chosen


AGENDA_SUBTITLES = [
    "Urgent Financial & Credit Actions",
    "Academic, Teaching & Research Collaborations",
    "Career & Faculty / Research Opportunities",
    "Account Security, Benefits & Legal Claims",
    "Community, Outdoors & Local Events",
    "Civic Advocacy & Personal Logistics",
]

_AGENDA_ENTITY_RULES = [
    ("upstart", r"\bupstart\b"),
    ("experian", r"\bexperian\b"),
    ("capital_one_176", r"\bcapital one\b"),
    ("gmail_script_sec", r"gmail website script"),
    ("floyd_chatbot", r"\b(floyd|han-hung|hhuang3)\b"),
    ("flex_rent", r"\bflex\b.*\brent\b|\bsplit january rent\b"),
    ("language_tech_journal", r"language technology"),
    ("washu_hpc", r"(washu|washington university).*(hpc|facilitator)|(hpc research facilitator)"),
    ("fogo_dinner", r"fogo de chao|north dallas coffee.*dinner"),
    ("pwc_ds", r"\bpwc\b.*data scientist"),
    ("paddle_ntx", r"day after christmas paddle"),
    ("weeknight_workshop", r"weeknight workshop"),
    ("realpage_claim", r"\brealpage\b"),
    ("shakiba_ed", r"\bshakiba\b"),
    ("joshua_hale", r"\bjoshua hale\b"),
    ("angela_cagle_orp", r"angela cagle|fidelity.*orp|twu.*orp"),
    ("indeed_profile", r"indeed profile|employment history"),
    ("baylor_sw_ri", r"baylor scott.*white.*research investigator"),
    ("techcon_sw", r"techcon southwest"),
]


def _extract_task_inbox_urls(text: str) -> tuple:
    urls = re.findall(r"\[Inbox:\s*(https?://[^\s\]]+)\]", str(text or ""), flags=re.I)
    clean = re.sub(r"\s*\[Inbox:\s*[^\]]*\]", "", str(text or ""), flags=re.I).strip()
    clean = re.sub(r"\s+", " ", clean).strip()
    return clean, list(dict.fromkeys(urls))


def _extract_money_and_acct(text: str) -> tuple:
    amts = set(re.findall(r"\$\s?(\d[\d,]*(?:\.\d{2})?)", str(text or "")))
    norm_amts = {a.replace(",", "") for a in amts}
    accts = set(re.findall(r"(?:ending in|\.{2,}|\bcard\s*\(\.+)\s*(\d{3,4})\b", str(text or ""), flags=re.I))
    return norm_amts, accts


def _task_entity_sig(text: str) -> str:
    tl = text.lower()
    for name, pat in _AGENDA_ENTITY_RULES:
        if re.search(pat, tl):
            return name
    return ""


def _precluster_active_tasks(raw_tasks: list) -> list:
    """
    Deterministically deduplicates exact task titles and merges strictly similar
    active tasks while NEVER combining distinct bank accounts or dollar amounts.
    """
    prio_rank = {"high": 0, "milestone": 1, "normal": 2}
    items = []
    for row in raw_tasks:
        num_id, tid, prio, created_at, raw_title = row
        clean, inbox_urls = _extract_task_inbox_urls(raw_title or "")
        if not clean:
            continue
        amts, accts = _extract_money_and_acct(clean)
        items.append({
            "num_id": str(num_id),
            "task_id": str(tid or num_id),
            "priority": (prio or "normal").lower() if (prio or "").lower() in prio_rank else "normal",
            "created_at": str(created_at or ""),
            "clean_title": clean,
            "norm_key": re.sub(r"[^a-z0-9\u0600-\u06FF]+", "", clean.lower()),
            "tokens": title_tokens(clean),
            "amounts": amts,
            "accounts": accts,
            "sig": _task_entity_sig(clean),
            "inbox_urls": inbox_urls,
        })

    clusters = []
    for it in items:
        matched_cluster = None
        for cl in clusters:
            # Never merge conflicting dollar amounts or account suffixes
            if it["amounts"] and cl["amounts"] and it["amounts"].isdisjoint(cl["amounts"]):
                continue
            if it["accounts"] and cl["accounts"] and it["accounts"].isdisjoint(cl["accounts"]):
                continue

            is_exact = it["norm_key"] and it["norm_key"] in cl["norm_keys"]
            is_sig_match = bool(it["sig"] and it["sig"] == cl["sig"])
            is_tok_match = bool(it["tokens"] and max((jaccard_sim(it["tokens"], ct) for ct in cl["token_sets"]), default=0.0) >= 0.45)
            if is_exact or is_sig_match or is_tok_match:
                matched_cluster = cl
                break

        if matched_cluster is None:
            clusters.append({
                "priority": it["priority"],
                "latest_at": it["created_at"],
                "titles": [it["clean_title"]],
                "norm_keys": {it["norm_key"]} if it["norm_key"] else set(),
                "token_sets": [it["tokens"]] if it["tokens"] else [],
                "amounts": set(it["amounts"]),
                "accounts": set(it["accounts"]),
                "sig": it["sig"],
                "source_task_ids": [it["task_id"]],
                "source_num_ids": [it["num_id"]],
                "inbox_urls": list(it["inbox_urls"]),
                "merged_count": 1,
            })
        else:
            if prio_rank.get(it["priority"], 2) < prio_rank.get(matched_cluster["priority"], 2):
                matched_cluster["priority"] = it["priority"]
            if it["created_at"] > matched_cluster["latest_at"]:
                matched_cluster["latest_at"] = it["created_at"]
            if it["norm_key"] and it["norm_key"] not in matched_cluster["norm_keys"]:
                matched_cluster["titles"].append(it["clean_title"])
                matched_cluster["norm_keys"].add(it["norm_key"])
            if it["tokens"]:
                matched_cluster["token_sets"].append(it["tokens"])
            matched_cluster["amounts"].update(it["amounts"])
            matched_cluster["accounts"].update(it["accounts"])
            if not matched_cluster["sig"] and it["sig"]:
                matched_cluster["sig"] = it["sig"]
            if it["task_id"] not in matched_cluster["source_task_ids"]:
                matched_cluster["source_task_ids"].append(it["task_id"])
            if it["num_id"] not in matched_cluster["source_num_ids"]:
                matched_cluster["source_num_ids"].append(it["num_id"])
            for u in it["inbox_urls"]:
                if u not in matched_cluster["inbox_urls"]:
                    matched_cluster["inbox_urls"].append(u)
            matched_cluster["merged_count"] += 1

    clusters.sort(key=lambda c: (prio_rank.get(c["priority"], 2), -c["merged_count"], c["latest_at"] and "" or "z"))
    return clusters


def _build_web_query_for_task(clean_title: str) -> str:
    t = str(clean_title or "").strip()
    tl = t.lower()
    # Skip purely private/internal tasks where public web search leaks names or adds noise
    if re.search(r"\b(gmail website script|shakiba|joshua hale|your password|login link|verification code|otp|bank statement|savings account statement|review email from)\b", tl):
        return ""
    if re.search(r"\b(account reminder|transaction alert|withdrawal check|security alert)\b", tl) and not re.search(r"\b(twu|orp|fidelity|experian|upstart|realpage)\b", tl):
        return ""
    mapped = [
        (r"\brealpage\b", "RealPage Antitrust Litigation settlement claim deadline"),
        (r"\bupstart\b", "Upstart Loan Assistance Program hardship options"),
        (r"\bexperian\b", "Experian negative credit alert dispute process"),
        (r"\bfidelity\b.*\b(orp|twu)\b|\btw[u\s]+orp\b|angela cagle", "Texas Woman's University Fidelity ORP withdrawal rules"),
        (r"language technology.*journal|effy xia", "Language Technology journal manuscript submission"),
        (r"techcon southwest", "TechCon SouthWest 2027"),
        (r"washu|hpc research facilitator", "Washington University St Louis HPC Research Facilitator III"),
        (r"baylor scott", "Baylor Scott White Research Investigator"),
        (r"arbor hills", "Arbor Hills Nature Preserve Plano TX"),
        (r"fogo de chao", "Fogo de Chao North Dallas"),
        (r"preston keller", "Preston Keller Office Center Dallas"),
        (r"\braices\b", "RAICES Texas immigration advocacy"),
        (r"sandy hook promise", "Sandy Hook Promise"),
        (r"\bflex\b.*\brent\b|split january rent", "Flex rent split app fees"),
        (r"mas dallas", "MAS Dallas Muslim American Society"),
        (r"white rock lake", "White Rock Lake trail Dallas TX"),
        (r"tyler state park", "Tyler State Park hiking TX"),
        (r"pwc.*data scientist", "PwC Data Scientist Director healthcare"),
        (r"texas a&m.*postdoctoral|postdoctoral.*texas a&m", "Texas A&M postdoctoral research associate"),
        (r"ut austin.*postdoctoral|postdoctoral.*ut austin", "UT Austin postdoctoral fellow"),
        (r"google play points", "Google Play Points weekly prize"),
        (r"capital one.*payment plan|moneymanagement", "Capital One debt management plan payment"),
        (r"bank of america.*credit card", "Bank of America credit card minimum payment grace period"),
        (r"chase.*credit card", "Chase credit card minimum payment due date"),
        (r"city of richardson.*storm", "City of Richardson TX storm notification"),
    ]
    for pat, q in mapped:
        if re.search(pat, tl):
            return q
    # Generic fallback only for public-looking opportunities/events/orgs
    if re.search(r"\b(journal|conference|fellowship|settlement|workshop|symposium|meetup|park|trail|festival|summit|position|role|hiring)\b", tl):
        cleaned = re.sub(r"\$\d[\d,.]*|\b\d{4}-\d{2}-\d{2}\b|\bdec\s+\d+\b|\bjan\s+\d+\b", " ", t, flags=re.I)
        words = [w for w in re.findall(r"[A-Za-z0-9&'-]+", cleaned) if w.lower() not in _STOP_TOKENS and len(w) > 2][:7]
        return " ".join(words)
    return ""


def _web_research_task_query(query: str) -> dict:
    q = str(query or "").strip()
    if not q:
        return {"query": "", "snippets": [], "links": []}
    snippets = []
    links = []
    seen_urls = set()

    # 1. DuckDuckGo HTML (free, fast, returns real URLs + factual snippets)
    try:
        ddg_url = f"https://html.duckduckgo.com/html/?q={urllib.parse.quote(q)}"
        body = http_get_text(ddg_url, timeout=8)
        blocks = re.findall(r'class="result__a"[^>]*href="([^"]+)"[^>]*>(.*?)</a>.*?class="result__snippet"[^>]*>(.*?)</', body, flags=re.S | re.I)
        for raw_href, raw_title, raw_snip in blocks[:3]:
            href = html_lib.unescape(raw_href)
            if "uddg=" in href:
                parsed = urllib.parse.parse_qs(urllib.parse.urlparse(href).query)
                if parsed.get("uddg"):
                    href = parsed["uddg"][0]
            if href.startswith("//"):
                href = "https:" + href
            if not href.startswith(("http://", "https://")) or href in seen_urls:
                continue
            title = strip_tags(raw_title)[:95]
            snip = strip_tags(raw_snip)[:220]
            if snip:
                snippets.append(f"{title}: {snip}")
                links.append({"label": title or urllib.parse.urlparse(href).netloc, "url": href})
                seen_urls.add(href)
    except Exception:
        pass

    # 2. Fallback: Google News RSS
    if not snippets:
        try:
            g_url = f"https://news.google.com/rss/search?q={urllib.parse.quote(q)}&hl=en-US&gl=US&ceid=US:en"
            xml_txt = http_get_text(g_url, timeout=8)
            for it in parse_rss_or_atom(xml_txt, "Web Search", "global", "en", 2):
                u = str(it.get("url") or "").strip()
                t = str(it.get("title") or "").strip()[:95]
                s = strip_tags(it.get("raw_text") or "")[:180]
                if u.startswith(("http://", "https://")) and u not in seen_urls and t:
                    snippets.append(f"{t}" + (f": {s}" if s else ""))
                    links.append({"label": t, "url": u})
                    seen_urls.add(u)
        except Exception:
            pass

    return {"query": q, "snippets": snippets[:3], "links": links[:2]}


def build_agenda_brief(conn: sqlite3.Connection, edition_date: str, profile: dict, api_key: str) -> list:
    """
    Reads active portal_tasks, deduplicates exact matches, consolidates strictly similar
    items under newspaper subtitles, enriches with live web research & Dr. Ebeid's
    interest profile, and writes structured executive brief cards to `news_agenda_brief`.
    """
    cur = conn.cursor()
    raw_tasks = cur.execute(
        """
        SELECT id, task_id, priority, created_at, title
        FROM portal_tasks
        WHERE status = 'active'
        ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'milestone' THEN 1 ELSE 2 END, created_at DESC, id DESC
        """
    ).fetchall()
    if not raw_tasks:
        cur.execute("DELETE FROM news_agenda_brief WHERE edition_date = ?", (edition_date,))
        conn.commit()
        return []

    clusters = _precluster_active_tasks(raw_tasks)
    print(f"[INFO] Agenda Brief: {len(raw_tasks)} active tasks -> {len(clusters)} pre-clustered groups.")

    # Concurrent free web research on up to 28 distinct public queries
    q_by_idx = {}
    unique_queries = []
    seen_q = set()
    for idx, cl in enumerate(clusters):
        q = _build_web_query_for_task(cl["titles"][0])
        if q:
            q_by_idx[idx] = q
            if q.lower() not in seen_q and len(unique_queries) < 28:
                seen_q.add(q.lower())
                unique_queries.append(q)

    web_cache = {}
    if unique_queries:
        t_web = time.time()
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
            fmap = {ex.submit(_web_research_task_query, q): q for q in unique_queries}
            for fut in concurrent.futures.as_completed(fmap):
                q = fmap[fut]
                try:
                    web_cache[q.lower()] = fut.result()
                except Exception:
                    web_cache[q.lower()] = {"query": q, "snippets": [], "links": []}
        hits = sum(1 for v in web_cache.values() if v.get("snippets"))
        print(f"[TIME] Agenda web research ({hits}/{len(unique_queries)} queries with results): {time.time() - t_web:.1f}s")

    matcher = build_profile_matcher(profile or {}, conn)
    profile_ctx = format_profile_context(profile or {}, matcher)

    sub_order = {s: i for i, s in enumerate(AGENDA_SUBTITLES)}
    prio_order = {"high": 0, "milestone": 1, "normal": 2}
    brief_items = []

    def _fallback_entry(cl_list):
        primary = cl_list[0]
        q = _build_web_query_for_task(primary["titles"][0])
        w = web_cache.get(q.lower(), {}) if q else {}
        tl = primary["titles"][0].lower()
        if re.search(r"\b(upstart|capital one|chase|bank of america|experian|credit|loan|payment|debt|rent|flex|tax|fidelity|withdrawal|irs)\b", tl):
            sub = "Urgent Financial & Credit Actions" if primary["priority"] == "high" else "Account Security, Benefits & Legal Claims"
        elif re.search(r"\b(twu|student|shakiba|joshua|floyd|chatbot|journal|manuscript|grant|nsf|nih|research|teaching|course|msds|workshop)\b", tl):
            sub = "Academic, Teaching & Research Collaborations"
        elif re.search(r"\b(hiring|job|role|position|postdoc|director|facilitator|investigator|indeed|pwc|baylor|washu|optimhire)\b", tl):
            sub = "Career & Faculty / Research Opportunities"
        elif re.search(r"\b(security|password|permission|gmail website script|realpage|settlement|claim|orp|google play)\b", tl):
            sub = "Account Security, Benefits & Legal Claims"
        elif re.search(r"\b(hike|walk|paddle|volleyball|soccer|meetup|dinner|fogo|mas dallas|camp|festival|techcon)\b", tl):
            sub = "Community, Outdoors & Local Events"
        else:
            sub = "Civic Advocacy & Personal Logistics"
        src_ids = []
        inbox_refs = []
        merged_n = 0
        for c in cl_list:
            merged_n += c["merged_count"]
            for x in c["source_task_ids"]:
                if x not in src_ids:
                    src_ids.append(x)
            for u in c["inbox_urls"]:
                if u not in inbox_refs:
                    inbox_refs.append(u)
        refs = [{"label": "Gmail Thread", "url": u, "kind": "inbox"} for u in inbox_refs[:3]]
        for lk in (w.get("links") or [])[:2]:
            refs.append({"label": lk.get("label") or "Web Reference", "url": lk.get("url"), "kind": "web"})
        return {
            "subtitle": sub,
            "headline": primary["titles"][0][:110],
            "priority": primary["priority"],
            "deadline": "",
            "comprehensive_summary": primary["titles"][0] + (f" Additional context: {w['snippets'][0]}" if w.get("snippets") else ""),
            "action_steps": ["Open the linked email thread to verify exact details and deadlines.", "Complete or schedule this action item."],
            "web_context": (w["snippets"][0][:260] if w.get("snippets") else ""),
            "reference_links": refs,
            "source_task_ids": src_ids,
            "merged_count": merged_n,
            "sig": primary.get("sig") or _task_entity_sig(primary["titles"][0]),
        }

    if api_key:
        chunk_size = 16
        quota_stopped = False
        for start in range(0, len(clusters), chunk_size):
            chunk = clusters[start : start + chunk_size]
            if quota_stopped:
                for cl in chunk:
                    brief_items.append(_fallback_entry([cl]))
                continue
            if start > 0:
                time.sleep(1.0)
            payload = []
            allowed_links_by_idx = {}
            for local_i, cl in enumerate(chunk):
                global_i = start + local_i
                q = q_by_idx.get(global_i, "")
                w = web_cache.get(q.lower(), {}) if q else {}
                allowed_links_by_idx[local_i] = {lk["url"]: lk["label"] for lk in (w.get("links") or []) if lk.get("url")}
                payload.append({
                    "idx": local_i,
                    "priority": cl["priority"],
                    "merged_count": cl["merged_count"],
                    "titles": cl["titles"][:4],
                    "inbox_count": len(cl["inbox_urls"]),
                    "web_research": (w.get("snippets") or [])[:3],
                    "web_urls": [{"label": lk["label"], "url": lk["url"]} for lk in (w.get("links") or [])[:2]],
                })
            prompt = f"""You are the Chief of Staff & Executive Editor compiling "Today's Agenda" for Dr. Islam Akef Ebeid's Morning News broadsheet.

READER PROFILE:
{profile_ctx}

INSTRUCTIONS:
1. Review each pre-clustered to-do item below (each may already represent multiple duplicate emails).
2. If two items in this batch are STRICTLY the same underlying task (same organization, same action, same bill/account/event), merge them into ONE entry and include all their indices in `source_indices`. NEVER merge distinct credit cards, distinct dollar amounts, or unrelated events!
3. Assign every entry a `subtitle` chosen VERBATIM from:
   {", ".join(f'"{s}"' for s in AGENDA_SUBTITLES)}
4. Reflect on Dr. Ebeid's profile (TWU CS Assistant Professor, NSF PI, biomedical AI/GNN researcher, Denton/Dallas resident, finances, civic life) and use the provided `web_research` snippets to expand EVERY item into a well-formed, newspaper-quality executive brief:
   - `headline`: Crisp imperative broadsheet headline (<= 105 chars)
   - `priority`: "high", "milestone", or "normal"
   - `deadline`: Concrete deadline string if mentioned (e.g. "Jan 3, 2027"), else ""
   - `comprehensive_summary`: 3 to 4 COMPLETE, specific sentences explaining what needs to be done, relevant background/policies/rules, why it matters to Dr. Ebeid specifically, and any deadline/risk/trade-off. Never fabricate facts.
   - `action_steps`: 2 to 4 concrete, actionable next steps.
   - `web_context`: 1 concise sentence summarizing helpful public context from `web_research` (empty string "" if no web snippets provided).
   - `web_urls`: array of 0 to 2 URLs copied VERBATIM from that item's provided `web_urls` (NEVER invent URLs).

Return ONLY JSON:
{{
  "items": [
    {{
      "source_indices": [0],
      "subtitle": "Urgent Financial & Credit Actions",
      "headline": "...",
      "priority": "high",
      "deadline": "Jan 3, 2027",
      "comprehensive_summary": "...",
      "action_steps": ["...", "..."],
      "web_context": "...",
      "web_urls": ["https://..."]
    }}
  ]
}}

TASK CLUSTERS:
{json.dumps(payload, ensure_ascii=False)}"""
            try:
                res = call_gemini_json(api_key, prompt, timeout=55, tier="strong")
                raw_out = res.get("items") if isinstance(res, dict) else (res if isinstance(res, list) else [])
                covered = set()
                for entry in raw_out or []:
                    if not isinstance(entry, dict):
                        continue
                    s_idxs = [int(x) for x in (entry.get("source_indices") or []) if isinstance(x, (int, float, str)) and str(x).isdigit() and 0 <= int(x) < len(chunk)]
                    if not s_idxs:
                        continue
                    cl_group = [chunk[i] for i in s_idxs if i not in covered]
                    if not cl_group:
                        continue
                    for i in s_idxs:
                        covered.add(i)
                    sub = str(entry.get("subtitle") or "").strip()
                    if sub not in sub_order:
                        sub = _fallback_entry(cl_group)["subtitle"]
                    hl = str(entry.get("headline") or cl_group[0]["titles"][0]).strip()[:140]
                    prio = str(entry.get("priority") or cl_group[0]["priority"]).lower()
                    if prio not in prio_order:
                        prio = cl_group[0]["priority"]
                    best_cl_prio = min((c["priority"] for c in cl_group), key=lambda p: prio_order.get(p, 2))
                    if prio_order.get(best_cl_prio, 2) < prio_order.get(prio, 2):
                        prio = best_cl_prio
                    src_ids = []
                    inbox_refs = []
                    merged_n = 0
                    allowed_web = {}
                    for i in s_idxs:
                        allowed_web.update(allowed_links_by_idx.get(i, {}))
                    for c in cl_group:
                        merged_n += c["merged_count"]
                        for x in c["source_task_ids"]:
                            if x not in src_ids:
                                src_ids.append(x)
                        for u in c["inbox_urls"]:
                            if u not in inbox_refs:
                                inbox_refs.append(u)
                    refs = [{"label": f"Email Thread {k+1}" if len(inbox_refs) > 1 else "Gmail Thread", "url": u, "kind": "inbox"} for k, u in enumerate(inbox_refs[:4])]
                    for wu in (entry.get("web_urls") or [])[:2]:
                        wus = str(wu or "").strip()
                        if wus in allowed_web:
                            refs.append({"label": allowed_web[wus][:65], "url": wus, "kind": "web"})
                    steps = [str(s).strip() for s in (entry.get("action_steps") or []) if str(s).strip()][:5]
                    brief_items.append({
                        "subtitle": sub,
                        "headline": hl,
                        "priority": prio,
                        "deadline": str(entry.get("deadline") or "").strip()[:60],
                        "comprehensive_summary": str(entry.get("comprehensive_summary") or "").strip(),
                        "action_steps": steps or ["Open the linked email thread and complete the required action."],
                        "web_context": str(entry.get("web_context") or "").strip()[:450],
                        "reference_links": refs,
                        "source_task_ids": src_ids,
                        "merged_count": merged_n,
                        "sig": cl_group[0].get("sig") or _task_entity_sig(hl),
                    })
                for local_i, cl in enumerate(chunk):
                    if local_i not in covered:
                        brief_items.append(_fallback_entry([cl]))
            except Exception as e:
                emsg = str(e)
                if "circuit breaker active" in emsg.lower() or "quota exhausted" in emsg.lower():
                    print(f"[INFO] Agenda Gemini quota exhausted — using local fallback from cluster {start} onward.")
                    quota_stopped = True
                else:
                    print(f"[WARN] Agenda Gemini batch {start}-{start + len(chunk)} fallback: {emsg}")
                for cl in chunk:
                    brief_items.append(_fallback_entry([cl]))
    else:
        for cl in clusters:
            brief_items.append(_fallback_entry([cl]))

    # Cross-batch strict dedupe pass (merge overlapping task IDs or near-identical headlines w/ compatible amounts)
    deduped_brief = []
    for item in brief_items:
        itoks = title_tokens(item["headline"])
        iamts, iaccts = _extract_money_and_acct(item["headline"] + " " + item["comprehensive_summary"])
        it_ids = set(item["source_task_ids"])
        merged_into = None
        for prev in deduped_brief:
            pamts, paccts = _extract_money_and_acct(prev["headline"] + " " + prev["comprehensive_summary"])
            if iamts and pamts and iamts.isdisjoint(pamts):
                continue
            if iaccts and paccts and iaccts.isdisjoint(paccts):
                continue
            ptoks = title_tokens(prev["headline"])
            same_sig = bool(item.get("sig") and item.get("sig") == prev.get("sig"))
            if (it_ids and it_ids & set(prev["source_task_ids"])) or same_sig or (itoks and ptoks and jaccard_sim(itoks, ptoks) >= 0.62):
                merged_into = prev
                break
        if merged_into is None:
            deduped_brief.append(item)
        else:
            if prio_order.get(item["priority"], 2) < prio_order.get(merged_into["priority"], 2):
                merged_into["priority"] = item["priority"]
            if not merged_into["deadline"] and item["deadline"]:
                merged_into["deadline"] = item["deadline"]
            if len(item["comprehensive_summary"]) > len(merged_into["comprehensive_summary"]):
                merged_into["comprehensive_summary"] = item["comprehensive_summary"]
            if not merged_into["web_context"] and item["web_context"]:
                merged_into["web_context"] = item["web_context"]
            seen_ids = set(merged_into["source_task_ids"])
            for x in item["source_task_ids"]:
                if x not in seen_ids:
                    merged_into["source_task_ids"].append(x)
                    seen_ids.add(x)
            seen_ref_urls = {r["url"] for r in merged_into["reference_links"]}
            for r in item["reference_links"]:
                if r["url"] not in seen_ref_urls and len(merged_into["reference_links"]) < 6:
                    merged_into["reference_links"].append(r)
                    seen_ref_urls.add(r["url"])
            merged_into["merged_count"] += item["merged_count"]

    deduped_brief.sort(key=lambda x: (sub_order.get(x["subtitle"], 99), prio_order.get(x["priority"], 2), -x["merged_count"], x["headline"].lower()))

    now_iso = datetime.now().isoformat(timespec="seconds")
    cur.execute("DELETE FROM news_agenda_brief WHERE edition_date = ?", (edition_date,))
    for rpos, it in enumerate(deduped_brief, start=1):
        cur.execute(
            """
            INSERT INTO news_agenda_brief (
                edition_date, subtitle, headline, priority, deadline,
                comprehensive_summary, action_steps_json, web_context,
                reference_links_json, source_task_ids_json, merged_count,
                rank_position, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                edition_date, it["subtitle"], it["headline"], it["priority"], it["deadline"],
                it["comprehensive_summary"],
                json.dumps(it["action_steps"], ensure_ascii=False),
                it["web_context"],
                json.dumps(it["reference_links"], ensure_ascii=False),
                json.dumps(it["source_task_ids"], ensure_ascii=False),
                int(it["merged_count"]),
                rpos,
                now_iso,
            ),
        )
    conn.commit()
    print(f"[OK] Built Agenda Brief for {edition_date}: {len(raw_tasks)} active tasks -> {len(deduped_brief)} consolidated cards across {len({x['subtitle'] for x in deduped_brief})} subtitles.")
    return deduped_brief


def run_pipeline(args):
    if not DB_PATH.exists():
        print(f"[ERROR] Database not found at {DB_PATH}", file=sys.stderr)
        sys.exit(1)

    conn = sqlite3.connect(str(DB_PATH), timeout=30)
    conn.row_factory = sqlite3.Row
    try:
        ensure_news_tables(conn)
        if args.rebuild_profile or args.rescan_bookmarks or not PROFILE_PATH.exists():
            corpus = collect_corpus(conn)
            profile = generate_interest_profile(conn, force=args.rebuild_profile)
            seed_newssources(conn, profile, corpus["bookmarks_blob"], rescan_bookmarks=args.rescan_bookmarks)
        else:
            profile = json.loads(PROFILE_PATH.read_text(encoding="utf-8"))

        if args.seed_only:
            print("[OK] Seed-only mode complete.")
            return

        api_key = get_config_value("GEMINI_API_KEY")
        edition_date = datetime.now().strftime("%Y-%m-%d")
        now_iso = datetime.now().isoformat(timespec="seconds")

        if args.build_main_story_only:
            rank_edition_with_diversity(conn, edition_date, profile)
            deduplicate_edition_globally(conn, edition_date)
            build_main_story(conn, edition_date, profile, api_key)
            has_hk = conn.execute("SELECT 1 FROM news_hiking_feature WHERE edition_date = ?", (edition_date,)).fetchone()
            if not has_hk:
                build_hiking_feature(conn, edition_date, api_key)
            verify_no_duplicates_in_db(conn, edition_date)
            conn.close()
            if not args.skip_sync:
                sync_cmd = [sys.executable, str(SCRIPT_DIR / "sync_content.py"), "--skip-reconcile", "--export-only"]
                print("[INFO] Exporting private portal bundle via sync_content.py (--export-only)...")
                subprocess.run(sync_cmd, cwd=str(REPO_ROOT), check=True)
            return

        if args.build_agenda_only:
            build_agenda_brief(conn, edition_date, profile, api_key)
            conn.close()
            if not args.skip_sync:
                sync_cmd = [sys.executable, str(SCRIPT_DIR / "sync_content.py"), "--skip-reconcile", "--export-only"]
                print("[INFO] Exporting private portal bundle via sync_content.py (--export-only)...")
                subprocess.run(sync_cmd, cwd=str(REPO_ROOT), check=True)
            return

        if args.reclassify_existing and not args.fetch_events_only and not args.fetch_sports_only and not args.fetch_email_only and not args.fetch_gnn_only and not args.fetch_hiking_only:
            deleted, changed = reclassify_and_clean_existing(conn)
            print(f"[OK] Cleaned {deleted} garbled/junk row(s) and reclassified {changed} recent row(s) into canonical topics.")
            # Skip full fetch when only reclassifying existing items
            if not args.force_fetch:
                return

        # Load prior-edition & same-day seen items BEFORE fetching/summarizing to prevent repeats
        prior_hashes = set()
        prior_norm_titles = set()
        today_hashes = set()
        for r in conn.execute("SELECT dedupe_hash, title, edition_date FROM news_items").fetchall():
            dh, t, ed = r[0], r[1] or "", r[2] or ""
            if ed == edition_date:
                today_hashes.add(dh)
            elif ed < edition_date:
                prior_hashes.add(dh)
                nt = norm_title_key(t)
                if nt:
                    prior_norm_titles.add(nt)
        all_known_hashes = prior_hashes | today_hashes

        if args.fetch_hiking_only:
            sources = conn.execute(
                """
                SELECT * FROM newssources
                WHERE enabled = 1 AND scope_hint = 'hiking'
                ORDER BY id
                """
            ).fetchall()
        elif args.fetch_sports_only:
            sources = conn.execute(
                """
                SELECT * FROM newssources
                WHERE enabled = 1 AND scope_hint = 'sports'
                ORDER BY id
                """
            ).fetchall()
        elif args.fetch_new_desks_only:
            sources = conn.execute(
                """
                SELECT * FROM newssources
                WHERE enabled = 1 AND (
                    scope_hint = 'health'
                    OR name IN ('Nature', 'Nature Machine Intelligence', 'Nature Biotechnology', 'DFW & North Texas Local News', 'The Texas Tribune')
                )
                ORDER BY id
                """
            ).fetchall()
        elif args.fetch_faith_culture_only:
            sources = conn.execute(
                """
                SELECT * FROM newssources
                WHERE enabled = 1 AND scope_hint IN ('faith', 'culture')
                ORDER BY id
                """
            ).fetchall()
        elif args.fetch_email_only:
            sources = conn.execute(
                """
                SELECT * FROM newssources
                WHERE enabled = 1 AND source_type = 'email_inbox'
                ORDER BY id
                """
            ).fetchall()
        elif args.fetch_gnn_only:
            sources = conn.execute(
                """
                SELECT * FROM newssources
                WHERE enabled = 1 AND source_type = 'api_query'
                  AND lower(trim(query_keywords)) = 'graph neural networks'
                ORDER BY id
                """
            ).fetchall()
        elif args.fetch_events_only:
            sources = conn.execute(
                """
                SELECT * FROM newssources
                WHERE enabled = 1 AND (scope_hint = 'science_events' OR url LIKE '%site:islamweb.net%')
                ORDER BY id
                """
            ).fetchall()
        else:
            sources = conn.execute("SELECT * FROM newssources WHERE enabled = 1 ORDER BY id").fetchall()
        print(f"[INFO] Running Morning News pipeline for {len(sources)} enabled sources (edition {edition_date})...")

        all_candidates = []
        email_tasks_added = 0
        rss_rows = [r for r in sources if r["source_type"] == "rss"]
        api_rows = [r for r in sources if r["source_type"] == "api_query"]
        email_rows = [r for r in sources if r["source_type"] == "email_inbox"]

        # 1. Fetch RSS feeds concurrently (fast 10s timeout)
        t_start = time.time()
        t_rss = time.time()
        def _run_rss(r):
            lang = r["language"] or "en"
            url_l = str(r["url"] or "").lower()
            hdrs = {"User-Agent": ACAD_USER_AGENT} if ("wikimedia.org" in url_l or "wikipedia.org" in url_l) else None
            xml_text = ""
            for attempt in range(2):
                try:
                    xml_text = http_get_text(r["url"], timeout=10, lang=lang, headers=hdrs)
                    break
                except urllib.error.HTTPError as e:
                    if e.code in (502, 503, 504) and attempt == 0:
                        time.sleep(1.5)
                        continue
                    raise
            items = parse_rss_or_atom(xml_text, r["name"], r["scope_hint"], lang, args.max_per_source)
            for f in items:
                f["source_id"] = r["id"]
            return items

        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
            future_map = {ex.submit(_run_rss, r): r for r in rss_rows}
            for fut in concurrent.futures.as_completed(future_map):
                r = future_map[fut]
                try:
                    fetched = fut.result()
                    all_candidates.extend(fetched)
                    conn.execute(
                        "UPDATE newssources SET last_fetched_at=?, last_status=?, last_error='' WHERE id=?",
                        (now_iso, f"OK ({len(fetched)} items)", r["id"]),
                    )
                except Exception as e:
                    conn.execute(
                        "UPDATE newssources SET last_fetched_at=?, last_status='ERROR', last_error=? WHERE id=?",
                        (now_iso, str(e)[:300], r["id"]),
                    )
                    print(f"[WARN] {r['name']}: {e}")

        print(f"[TIME] RSS ({len(rss_rows)} feeds): {time.time() - t_rss:.1f}s")
        # 2. Fetch academic APIs round-robin by host with per-host circuit breaker
        t_api = time.time()
        by_host = {}
        for r in api_rows:
            h = urllib.parse.urlparse(r["url"]).netloc.lower()
            by_host.setdefault(h, []).append(r)
        interleaved_api_rows = []
        if by_host:
            max_len = max(len(v) for v in by_host.values())
            for i in range(max_len):
                for h_rows in by_host.values():
                    if i < len(h_rows):
                        interleaved_api_rows.append(h_rows[i])
        api_rows = interleaved_api_rows
        tripped_hosts = {}
        host_failures = {}
        skipped_counts = {}
        for row in api_rows:
            sid = row["id"]
            sname = row["name"]
            host = urllib.parse.urlparse(row["url"]).netloc.lower()
            if host in tripped_hosts:
                skipped_counts[host] = skipped_counts.get(host, 0) + 1
                conn.execute(
                    "UPDATE newssources SET last_fetched_at=?, last_status=?, last_error=? WHERE id=?",
                    (now_iso, "SKIPPED", f"Circuit breaker ({tripped_hosts[host]})", sid),
                )
                continue
            try:
                fetched = fetch_api_query(dict(row), max_items=min(10, args.max_per_source), skip_hashes=all_known_hashes)
                for f in fetched:
                    f["source_id"] = sid
                all_candidates.extend(fetched)
                conn.execute(
                    "UPDATE newssources SET last_fetched_at=?, last_status=?, last_error='' WHERE id=?",
                    (now_iso, f"OK ({len(fetched)} papers)", sid),
                )
            except Exception as e:
                err_str = str(e)
                conn.execute(
                    "UPDATE newssources SET last_fetched_at=?, last_status='ERROR', last_error=? WHERE id=?",
                    (now_iso, err_str[:300], sid),
                )
                host_failures[host] = host_failures.get(host, 0) + 1
                if "429" in err_str or host_failures[host] >= 2:
                    tripped_hosts[host] = "HTTP 429" if "429" in err_str else err_str[:60]
                else:
                    print(f"[WARN] {sname}: {err_str}")

        for host, reason in tripped_hosts.items():
            sk = skipped_counts.get(host, 0)
            print(f"[INFO] Paused {host} for this run ({reason}; skipped {sk} remaining queries).")

        print(f"[TIME] Academic APIs ({len(api_rows)} queries): {time.time() - t_api:.1f}s")
        # 3. Fetch & process email inbox
        t_email = time.time()
        for row in email_rows:
            sid = row["id"]
            sname = row["name"]
            try:
                if args.skip_email:
                    status = "Skipped (--skip-email)"
                else:
                    fetched, added, status = fetch_and_process_email(conn, api_key, edition_date, profile=profile)
                    email_tasks_added += added
                    for f in fetched:
                        f["source_id"] = sid
                    all_candidates.extend(fetched)
                conn.execute(
                    "UPDATE newssources SET last_fetched_at=?, last_status=?, last_error='' WHERE id=?",
                    (now_iso, status, sid),
                )
            except Exception as e:
                conn.execute(
                    "UPDATE newssources SET last_fetched_at=?, last_status='ERROR', last_error=? WHERE id=?",
                    (now_iso, str(e)[:300], sid),
                )
                print(f"[WARN] {sname}: {e}")
        conn.commit()
        print(f"[TIME] Email inbox: {time.time() - t_email:.1f}s")

        # Deduplicate & suppress repeats from prior editions BEFORE AI summarization
        deduped = []
        seen_hashes = set()
        skipped_prior = 0
        skipped_today = 0
        for it in all_candidates:
            dh = make_dedupe_hash(it["title"], it.get("url", ""))
            nt = norm_title_key(it["title"])
            if dh in seen_hashes:
                continue
            seen_hashes.add(dh)
            if dh in prior_hashes or (nt and nt in prior_norm_titles):
                skipped_prior += 1
                continue
            if dh in today_hashes:
                skipped_today += 1
                continue
            it["dedupe_hash"] = dh
            deduped.append(it)

        print(
            f"[INFO] Fetched {len(all_candidates)} raw items -> {len(deduped)} brand-new items "
            f"(skipped {skipped_prior} prior-edition repeats, {skipped_today} already saved today). Summarizing & categorizing..."
        )
        if not args.fetch_events_only and not args.fetch_sports_only and not args.fetch_faith_culture_only and not args.fetch_new_desks_only and not args.fetch_email_only and not args.fetch_gnn_only and not args.fetch_hiking_only:
            deduped = preselect_candidates_for_gemini(deduped, profile, conn)
        t_gem = time.time()
        enriched = summarize_and_categorize_batch(deduped, profile, api_key, conn)
        print(f"[TIME] Gemini summarize/categorize: {time.time() - t_gem:.1f}s (total pipeline: {time.time() - t_start:.1f}s)")

        saved = 0
        filtered_out = 0
        min_rel = args.min_relevance
        for it, meta in zip(deduped, enriched):
            # Interest profile acts as a personalization filter (always keep personal/admin & explicitly requested sports)
            if meta["category"] not in ("personal_admin", "sports", "hiking") and int(meta["relevance_score"]) < min_rel:
                filtered_out += 1
                continue
            cur = conn.execute(
                """
                INSERT OR IGNORE INTO news_items (
                    source_id, source_name, title, url, brief_summary, category, language,
                    authors, venue, cited_by_count, published_at, relevance_score,
                    topic_tag, rank_score, rank_position, edition_date, dedupe_hash, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 999, ?, ?, ?)
                """,
                (
                    it.get("source_id"),
                    it.get("source_name", ""),
                    it["title"],
                    it.get("url", ""),
                    meta["brief_summary"] or it.get("raw_text", "")[:260],
                    meta["category"],
                    it.get("language", "en"),
                    it.get("authors", ""),
                    it.get("venue", ""),
                    int(it.get("cited_by_count") or 0),
                    it.get("published_at", ""),
                    int(meta["relevance_score"]),
                    meta.get("topic_tag", ""),
                    edition_date,
                    it["dedupe_hash"],
                    now_iso,
                ),
            )
            if cur.rowcount > 0:
                saved += 1
        conn.commit()
        if args.reclassify_existing:
            deleted, changed = reclassify_and_clean_existing(conn)
            print(f"[OK] Cleaned {deleted} garbled/junk row(s) and reclassified {changed} recent row(s) into canonical topics.")
        rank_edition_with_diversity(conn, edition_date, profile)
        deduped_cnt = deduplicate_edition_globally(conn, edition_date)
        if args.fetch_hiking_only:
            build_hiking_feature(conn, edition_date, api_key)
        else:
            build_main_story(conn, edition_date, profile, api_key)
            build_hiking_feature(conn, edition_date, api_key)
            if not args.fetch_gnn_only:
                build_agenda_brief(conn, edition_date, profile, api_key)
        verify_no_duplicates_in_db(conn, edition_date)
        print(f"[OK] Saved {saved} brand-new items into news_items (filtered out {filtered_out} below relevance {min_rel}; suppressed {deduped_cnt} cross-topic dupes; +{email_tasks_added} email action items in portal_tasks) and applied diversity ranking.")
    finally:
        conn.close()

    if not args.skip_sync:
        sync_cmd = [sys.executable, str(SCRIPT_DIR / "sync_content.py"), "--skip-reconcile"]
        if not args.push:
            sync_cmd.append("--export-only")
            print("[INFO] Exporting private portal bundle via sync_content.py (--export-only)...")
        else:
            sync_cmd.extend(["-m", f"Update Morning News edition ({edition_date})"])
            print("[INFO] Exporting & pushing site updates via sync_content.py...")
        subprocess.run(sync_cmd, cwd=str(REPO_ROOT), check=True)

        bundle_path = REPO_ROOT / "data" / "portal_private_bundle.json"
        if bundle_path.exists():
            gw_url = get_config_value("PORTAL_GATEWAY_URL")
            gw_token = get_config_value("PORTAL_GATEWAY_SESSION_TOKEN")
            if gw_url and gw_token:
                try:
                    enc_bundle = json.loads(bundle_path.read_text(encoding="utf-8"))
                    payload = json.dumps({
                        "action": "save_bundle",
                        "sessionToken": gw_token,
                        "encryptedBundle": enc_bundle,
                    }).encode("utf-8")
                    req = urllib.request.Request(
                        gw_url,
                        data=payload,
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(req, timeout=25) as resp:
                        res = json.loads(resp.read().decode("utf-8"))
                    if res.get("ok"):
                        print(f"[OK] Uploaded encrypted bundle to Drive gateway (fileId={res.get('fileId', '')}).")
                    else:
                        print(f"[WARN] Drive gateway upload returned: {res.get('error', res)}")
                except Exception as e:
                    print(f"[WARN] Drive gateway upload skipped/failed: {e}")
            else:
                print(f"[OK] Encrypted bundle updated at {bundle_path} (synced to Google Drive via Drive for Desktop).")


def main():
    parser = argparse.ArgumentParser(description="Build the consolidated Morning News edition from newssources in content.db")
    parser.add_argument("--seed-only", action="store_true", help="Ensure profile & newssources exist without fetching")
    parser.add_argument("--rebuild-profile", action="store_true", help="Force regenerate data/interest_profile.json")
    parser.add_argument("--rescan-bookmarks", action="store_true", help="Re-probe all bookmark domains for news/RSS feeds")
    parser.add_argument("--reclassify-existing", action="store_true", help="Clean garbled/junk items and reclassify recent editions into canonical topics")
    parser.add_argument("--fetch-email-only", action="store_true", help="Fetch and process only the Gmail inbox source")
    parser.add_argument("--fetch-gnn-only", action="store_true", help="Fetch only exact-keyword Graph Neural Networks research sources")
    parser.add_argument("--fetch-events-only", action="store_true", help="Fetch only science_events and UTF-8 IslamWeb feeds")
    parser.add_argument("--fetch-sports-only", action="store_true", help="Fetch only sports feeds (Soccer, Basketball, Ping Pong, Karate)")
    parser.add_argument("--fetch-hiking-only", action="store_true", help="Fetch only hiking/trail/outdoor photography feeds and rebuild today's Hiking Feature")
    parser.add_argument("--fetch-faith-culture-only", action="store_true", help="Fetch only Faith & Religion and Culture & Poetry feeds")
    parser.add_argument("--fetch-new-desks-only", action="store_true", help="Fetch newly added Health, Nature, and Local Texas feeds")
    parser.add_argument("--build-main-story-only", action="store_true", help="Synthesize today's Main Story and run global uniqueness verification without re-fetching feeds")
    parser.add_argument("--build-agenda-only", action="store_true", help="Deduplicate, consolidate, web-research, and build Today's Agenda Brief from active portal_tasks")
    parser.add_argument("--force-fetch", action="store_true", help="Continue fetching even when --reclassify-existing is set")
    parser.add_argument("--skip-email", action="store_true", help="Skip Gmail inbox bridge ingestion")
    parser.add_argument("--skip-sync", action="store_true", help="Skip running sync_content.py after updating DB")
    parser.add_argument("--push", action="store_true", help="Also git commit & push public UI/script changes via sync_content.py")
    parser.add_argument("--max-per-source", type=int, default=12, help="Max items fetched per source (default: 12)")
    parser.add_argument("--min-relevance", type=int, default=40, help="Drop non-admin items scored below this relevance (0-100) by interest_profile.json (default: 40)")
    args = parser.parse_args()
    run_pipeline(args)


if __name__ == "__main__":
    main()
