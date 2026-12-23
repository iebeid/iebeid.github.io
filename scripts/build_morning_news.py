#!/usr/bin/env python3
"""
Dr. Islam Akef Ebeid - Consolidated Morning News Backend Pipeline
Loops over enabled rows in `newssources` (RSS, academic API queries, email inbox),
summarizes and categorizes each item using data/interest_profile.json and Gemini
(with deterministic local fallback), extracts detailed administrative action items
into `portal_tasks`, stores results in `news_items`, and syncs private portal bundles.
"""

import argparse
import concurrent.futures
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
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from build_interest_profile import (
    DB_PATH,
    PROFILE_PATH,
    REPO_ROOT,
    call_gemini_json,
    collect_corpus,
    ensure_news_tables,
    generate_interest_profile,
    get_config_value,
    seed_newssources,
)

USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
ACAD_USER_AGENT = "MorningNewsPipeline/1.0 (https://iebeid.github.io; mailto:islam.akef@gmail.com)"
VALID_CATEGORIES = {"global", "local_us", "local_eg", "personal_admin", "science_latest", "science_sota"}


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


def http_get_text(url: str, timeout: int = 18, headers: dict = None) -> str:
    hdrs = {"User-Agent": USER_AGENT}
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, headers=hdrs)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def http_get_json(url: str, timeout: int = 20, retry_429: bool = False, headers: dict = None) -> dict:
    for attempt in range(2 if retry_429 else 1):
        try:
            txt = http_get_text(url, timeout=timeout, headers=headers)
            if not txt or not txt.strip():
                raise RuntimeError("Empty response body")
            return json.loads(txt)
        except urllib.error.HTTPError as e:
            if retry_429 and e.code == 429 and attempt == 0:
                time.sleep(2.5)
                continue
            raise


def parse_rss_or_atom(xml_text: str, source_name: str, scope_hint: str, lang: str, max_items: int) -> list:
    items = []
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return items

    # RSS 2.0 <item>
    rss_items = root.findall(".//item")
    if rss_items:
        for el in rss_items[:max_items]:
            title = strip_tags(el.findtext("title") or "")
            link = (el.findtext("link") or "").strip()
            desc = strip_tags(el.findtext("description") or "")
            pub = (el.findtext("pubDate") or "").strip()
            if not title:
                continue
            # Clean Google News trailing " - Source"
            if lang == "ar" and " - " in title:
                title = title.rsplit(" - ", 1)[0].strip()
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
    for el in entries[:max_items]:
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

    acad_headers = {"User-Agent": ACAD_USER_AGENT}
    items = []
    if "export.arxiv.org/api/query" in url:
        time.sleep(0.5)
        q_url = (
            f"https://export.arxiv.org/api/query?search_query=all:{urllib.parse.quote(kw)}"
            f"&max_results={max_items}&sortBy=submittedDate&sortOrder=descending"
        )
        xml_text = http_get_text(q_url, timeout=16, headers=acad_headers)
        parsed = parse_rss_or_atom(xml_text, "arXiv", "science_latest", "en", max_items)
        for p in parsed:
            p["venue"] = "arXiv"
        return parsed

    if "api.openalex.org/works" in url:
        time.sleep(0.4)
        from_d = from_sota if is_sota else from_latest
        sort = "cited_by_count:desc" if is_sota else "publication_date:desc"
        oa_key = get_config_value("OPENALEX_API_KEY")
        key_param = f"&api_key={urllib.parse.quote(oa_key)}" if oa_key else ""
        fetch_per = 25 if is_sota else max_items
        q_url = (
            f"https://api.openalex.org/works?search={urllib.parse.quote(kw)}"
            f"&filter=from_publication_date:{from_d},to_publication_date:{today},type:article%7Cpreprint%7Creview"
            f"&sort={sort}&per-page={fetch_per}"
            "&select=id,doi,title,publication_date,authorships,primary_location,cited_by_count,abstract_inverted_index"
            f"&mailto=islam.akef%40gmail.com{key_param}"
        )
        data = http_get_json(q_url, timeout=14, retry_429=False, headers=acad_headers)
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
            items.append({
                "title": title[:260],
                "url": link,
                "raw_text": abstract_from_inverted(w.get("abstract_inverted_index"))[:700],
                "published_at": str(w.get("publication_date") or "")[:10],
                "scope_hint": "science_sota" if is_sota else "science_latest",
                "language": "en",
                "source_name": "OpenAlex SOTA" if is_sota else "OpenAlex",
                "authors": authors,
                "venue": src,
                "cited_by_count": int(w.get("cited_by_count") or 0),
            })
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
            items.append({
                "title": title[:260],
                "url": link,
                "raw_text": strip_tags(r.get("abstractText") or "")[:700],
                "published_at": str(r.get("firstPublicationDate") or r.get("pubYear") or "")[:10],
                "scope_hint": "science_latest",
                "language": "en",
                "source_name": "Europe PMC",
                "authors": str(r.get("authorString") or "")[:180],
                "venue": str(r.get("journalTitle") or "Europe PMC"),
                "cited_by_count": int(r.get("citedByCount") or 0),
            })
        return items

    if "api.crossref.org/works" in url:
        q_url = (
            f"https://api.crossref.org/works?query={urllib.parse.quote(kw)}"
            f"&filter=from-pub-date:{from_latest}&sort=published&order=desc&rows={max_items}"
            "&select=DOI,title,published,author,container-title,is-referenced-by-count,abstract"
            "&mailto=islam.akef%40gmail.com"
        )
        time.sleep(0.3)
        data = http_get_json(q_url, timeout=16, headers=acad_headers)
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


def fetch_and_process_email(conn: sqlite3.Connection, api_key: str, edition_date: str) -> tuple:
    """
    Fetches emails via GMAIL_BRIDGE_URL + GMAIL_BRIDGE_TOKEN from env or data/.env.
    Classifies each message into:
      - administrative -> detailed action items into portal_tasks + personal_admin brief
      - news_digest    -> news_items linking straight to Gmail
      - ad_noise       -> dropped completely
    Returns (news_candidates, tasks_added, status_msg).
    """
    bridge_url = get_config_value("GMAIL_BRIDGE_URL")
    bridge_token = get_config_value("GMAIL_BRIDGE_TOKEN")
    if not bridge_url or not bridge_token:
        return [], 0, "Skipped (set GMAIL_BRIDGE_URL and GMAIL_BRIDGE_TOKEN in data/.env to enable email ingestion)"

    sep = "&" if "?" in bridge_url else "?"
    fetch_url = f"{bridge_url}{sep}token={urllib.parse.quote(bridge_token)}&days=2&limit=35&unread=false&primaryOnly=false"
    data = http_get_json(fetch_url, timeout=30)
    if not data.get("ok"):
        raise RuntimeError(f"Gmail bridge error: {data.get('error', 'unknown')}")

    emails = data.get("emails") or data.get("messages") or []
    if not emails:
        return [], 0, "OK (0 recent emails)"

    compact = []
    for idx, em in enumerate(emails[:35]):
        body = strip_tags(em.get("body") or em.get("snippet") or "")[:500]
        compact.append({
            "idx": idx,
            "subject": str(em.get("subject") or "").strip()[:180],
            "sender": str(em.get("from") or em.get("sender") or "").strip()[:120],
            "date": str(em.get("date") or "").strip()[:32],
            "body": body,
        })

    classified = None
    if api_key:
        prompt = f"""Classify each email for Dr. Islam Akef Ebeid into EXACTLY ONE type:
- "administrative": real action required, deadlines, meetings, university/student/grant/committee/HR/personal logistics. Extract detailed, actionable to-do items.
- "news_digest": newsletters, scholarly alerts, news digests, press updates, industry briefings worth reading.
- "ad_noise": marketing promotions, coupons, retail ads, spam, automated receipts with no action. (These will be dropped.)

Return ONLY JSON:
{{
  "items": [
    {{
      "idx": 0,
      "kind": "administrative|news_digest|ad_noise",
      "brief_summary": "1-2 concise factual sentences",
      "category": "personal_admin|global|local_us|local_eg|science_latest",
      "action_items": [
        {{"title": "Specific imperative action including sender/date/context", "priority": "high|milestone|normal"}}
      ]
    }}
  ]
}}

EMAILS:
{json.dumps(compact, ensure_ascii=False)}"""
        try:
            classified = call_gemini_json(api_key, prompt, timeout=45)
        except Exception as e:
            print(f"[WARN] Email Gemini classification fallback: {e}")

    by_idx = {}
    if classified and isinstance(classified.get("items"), list):
        for entry in classified["items"]:
            if isinstance(entry, dict) and "idx" in entry:
                by_idx[int(entry["idx"])] = entry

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

    for idx, em in enumerate(emails[:35]):
        subject = str(em.get("subject") or "(No Subject)").strip()[:220]
        sender = str(em.get("from") or em.get("sender") or "").strip()[:120]
        snippet = strip_tags(em.get("snippet") or em.get("body") or "")[:360]
        thread_id = str(em.get("threadId") or em.get("id") or "").strip()
        permalink = str(em.get("permalink") or (f"https://mail.google.com/mail/u/0/#inbox/{thread_id}" if thread_id else "https://mail.google.com/mail/u/0/#inbox")).strip()
        date_str = str(em.get("date") or edition_date)[:20]

        cls_entry = by_idx.get(idx)
        if cls_entry:
            kind = str(cls_entry.get("kind") or "news_digest").strip()
            brief = str(cls_entry.get("brief_summary") or snippet).strip()
            cat = str(cls_entry.get("category") or "personal_admin").strip()
            actions = cls_entry.get("action_items") if isinstance(cls_entry.get("action_items"), list) else []
        else:
            hay = f"{subject} {sender} {snippet}".lower()
            if re.search(r"\b(unsubscribe|sale|discount|% off|deal|promo|shop now|coupon|clearance|limited time)\b", hay):
                kind = "ad_noise"
            elif re.search(r"\b(action required|deadline|due|please review|submit|rsvp|reminder|meeting|schedule|signature|approve|invoice|confirm)\b", hay):
                kind = "administrative"
            else:
                kind = "news_digest"
            brief = snippet or f"From {sender}"
            cat = "personal_admin"
            actions = [{"title": f"Review email from {sender}: {subject}", "priority": "normal"}] if kind == "administrative" else []

        if kind == "ad_noise":
            dropped_ads += 1
            continue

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
                "language": "en",
                "source_name": f"Email · {sender}" if sender else "Email Inbox",
                "authors": sender,
                "venue": "islam.akef@gmail.com",
                "cited_by_count": 0,
            })
        else:
            news_out.append({
                "title": subject,
                "url": permalink,
                "raw_text": brief,
                "brief_summary": brief,
                "category": cat if cat in VALID_CATEGORIES else "global",
                "published_at": date_str,
                "scope_hint": cat if cat in VALID_CATEGORIES else "auto",
                "language": "ar" if re.search(r"[\u0600-\u06FF]", subject) else "en",
                "source_name": f"Email Digest · {sender}" if sender else "Email Digest",
                "authors": sender,
                "venue": "islam.akef@gmail.com",
                "cited_by_count": 0,
            })

    conn.commit()
    return news_out, tasks_added, f"OK ({len(emails)} scanned, {len(news_out)} kept, {dropped_ads} ads dropped, +{tasks_added} tasks)"


def local_categorize_and_summarize(item: dict, keywords: list, themes: list = None) -> dict:
    hint = item.get("scope_hint") or "auto"
    if hint in VALID_CATEGORIES:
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
    if len(raw) > 520:
        cut = raw[:520]
        last_period = max(cut.rfind(". "), cut.rfind("؟ "), cut.rfind("۔ "), cut.rfind("، "))
        raw = (cut[: last_period + 1] if last_period > 220 else cut.rsplit(" ", 1)[0] + "…").strip()

    hay = f"{item.get('title', '')} {raw}".lower()
    hits = sum(1 for kw in keywords if kw and kw.lower() in hay)
    score = min(98, 28 + hits * 14 + (12 if item.get("cited_by_count", 0) > 10 else 0))

    # Infer a concise topic_tag for diversity ranking
    topic_tag = ""
    for th in themes or []:
        if not isinstance(th, dict):
            continue
        tname = str(th.get("topic") or "").strip()
        qtoks = [w for w in re.split(r"[^a-z0-9]+", str(th.get("search_query") or "").lower()) if len(w) >= 4]
        if tname and qtoks and any(w in hay for w in qtoks):
            topic_tag = tname[:32]
            break
    if not topic_tag:
        fallback_map = {
            "global": "Global Affairs",
            "local_us": "US News",
            "local_eg": "Egypt News",
            "personal_admin": "Personal & Admin",
            "science_latest": "Research",
            "science_sota": "Foundational Science",
        }
        topic_tag = fallback_map.get(cat, "General")
    return {"brief_summary": raw, "category": cat, "relevance_score": score, "topic_tag": topic_tag}


def summarize_and_categorize_batch(items: list, profile: dict, api_key: str) -> list:
    themes = profile.get("core_themes") or []
    keywords = [str(k) for k in (profile.get("news_keywords") or []) + (profile.get("research_keywords") or [])]
    if not api_key or not items:
        return [local_categorize_and_summarize(it, keywords, themes) for it in items]

    out = [None] * len(items)
    batch_size = 20
    summary_ctx = str(profile.get("semantic_summary") or "")[:650]
    theme_names = ", ".join(str(t.get("topic") or "").strip() for t in themes if isinstance(t, dict) and t.get("topic"))[:500]
    bm_domains = ", ".join(str(d) for d in (profile.get("bookmark_domains") or [])[:16])[:400]
    batches = [(start, items[start : start + batch_size]) for start in range(0, len(items), batch_size)]

    def _process_batch(start_and_chunk):
        start, chunk = start_and_chunk
        payload = [
            {
                "i": start + offset,
                "title": it["title"][:180],
                "snippet": (it.get("raw_text") or "")[:750],
                "source": it.get("source_name", ""),
                "hint": it.get("scope_hint", "auto"),
                "lang": it.get("language", "en"),
            }
            for offset, it in enumerate(chunk)
        ]
        prompt = f"""You are a concise, informative executive news editor summarizing and ranking items for Dr. Islam Akef Ebeid.
User profile: {summary_ctx}
Core diverse themes: {theme_names}
Bookmark domains: {bm_domains}

Rules:
- "category" MUST be one of:
  - "global": world news outside the United States and Egypt
  - "local_us": United States news (including Texas, US tech/business, US universities/agencies)
  - "local_eg": Egypt news (KEEP brief_summary in ORIGINAL ARABIC for Arabic items)
  - "personal_admin": personal/administrative email items
  - "science_latest": recent scholarly research papers or preprints
  - "science_sota": highly-cited / state-of-the-art research papers
- "topic_tag": A short 2-4 word theme label (e.g., "Biomedical AI", "Tech & Software", "US Economy", "Texas Local", "Middle East", "Egypt Policy", "Health & Science", "Higher Ed", "Islamic Studies", "Global Affairs") for diversity balancing.
- "brief_summary": Write 3 to 4 COMPLETE, well-formed sentences (45-85 words) giving real context: what happened (or what the paper introduces/finds), the key people/methods/organizations involved, and why it matters. Do NOT repeat the headline verbatim or cut off mid-sentence. Keep Arabic if lang="ar".
- "relevance_score": integer 10-98 using the FULL range across ALL his diverse themes (do NOT restrict 75+ scores only to proteomics/GNNs):
  - 82-98: direct hit on ANY of his core themes, strong bookmark-domain match, direct university/funding/admin relevance, or major breaking world/US/Egypt news
  - 60-81: solid overlap with tech, industry, finance, health, higher ed, science, civic affairs, or humanities
  - 40-59: useful general world, US, or Egypt news
  - 10-39: low-signal filler or off-topic noise (will be filtered out)

Return ONLY JSON: {{"items":[{{"i":0,"brief_summary":"...","category":"global","topic_tag":"Tech & Software","relevance_score":72}}]}}

ITEMS:
{json.dumps(payload, ensure_ascii=False)}"""
        try:
            res = call_gemini_json(api_key, prompt, timeout=45)
            rows = []
            for row in res.get("items") or []:
                idx = int(row.get("i", -1))
                if 0 <= idx < len(items):
                    local_fb = local_categorize_and_summarize(items[idx], keywords, themes)
                    cat = str(row.get("category") or "").strip()
                    if cat not in VALID_CATEGORIES:
                        cat = local_fb["category"]
                    tag = str(row.get("topic_tag") or "").strip()[:36] or local_fb["topic_tag"]
                    rows.append((idx, {
                        "brief_summary": str(row.get("brief_summary") or "").strip()[:900],
                        "category": cat,
                        "topic_tag": tag,
                        "relevance_score": max(0, min(100, int(row.get("relevance_score") or 50))),
                    }))
            return rows
        except Exception as e:
            print(f"[WARN] Gemini batch {start}-{start+len(chunk)} fallback: {e}")
            return []

    # Warm the sticky model with the first batch, then run remaining batches concurrently
    if batches:
        for idx, val in _process_batch(batches[0]):
            out[idx] = val
    if len(batches) > 1:
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as ex:
            for rows in ex.map(_process_batch, batches[1:]):
                for idx, val in rows:
                    out[idx] = val

    for idx, val in enumerate(out):
        if val is None:
            out[idx] = local_categorize_and_summarize(items[idx], keywords, themes)
    return out


CATEGORY_TARGETS = {
    "global": 22,
    "local_us": 18,
    "local_eg": 18,
    "personal_admin": 18,
    "science_latest": 24,
    "science_sota": 24,
}


def _freshness_bonus(published_at: str, edition_date: str) -> float:
    s = str(published_at or "").strip()[:10]
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", s):
        return 0.0
    try:
        pub = datetime.strptime(s, "%Y-%m-%d")
        ed = datetime.strptime(edition_date, "%Y-%m-%d")
        age = max(0, (ed - pub).days)
        if age <= 1:
            return 10.0
        if age <= 3:
            return 6.0
        if age <= 7:
            return 3.0
        return 0.0
    except Exception:
        return 0.0


def rank_edition_with_diversity(conn: sqlite3.Connection, edition_date: str):
    """
    Re-ranks today's edition within each category using:
      1. Composite score = relevance + freshness_bonus + bookmark_origin_bonus (+ citation log boost for SOTA)
      2. Near-duplicate story suppression (title Jaccard >= 0.55 -> rank_position = 9999)
      3. Greedy MMR diversity selection across topic_tag, source_name, and title overlap
         with a soft per-source cap on pass 1 (3 news/RSS, 4 academic APIs).
    """
    cur = conn.cursor()
    src_origins = {
        r[0]: (r[1] or "")
        for r in cur.execute("SELECT id, origin FROM newssources").fetchall()
    }
    rows = cur.execute(
        """
        SELECT id, source_id, source_name, title, category, cited_by_count, published_at, relevance_score, topic_tag
        FROM news_items
        WHERE edition_date = ?
        """,
        (edition_date,),
    ).fetchall()

    by_cat = {}
    for r in rows:
        cat = r[4] or "global"
        by_cat.setdefault(cat, []).append(r)

    updates = []
    for cat, items in by_cat.items():
        is_acad = cat.startswith("science_")
        per_src_cap = 4 if is_acad else 3
        target = CATEGORY_TARGETS.get(cat, 18)

        scored = []
        for r in items:
            iid, sid, sname, title, _, cites, pub, rel, ttag = r
            origin = src_origins.get(sid, "")
            bm_bonus = 6.0 if origin in ("bookmark", "bookmark_discovered") else 0.0
            fresh_bonus = _freshness_bonus(pub, edition_date)
            cite_bonus = min(15.0, math.log10(max(0, int(cites or 0)) + 1) * 5.0) if cat == "science_sota" else 0.0
            comp = float(rel or 50) + fresh_bonus + bm_bonus + cite_bonus
            scored.append({
                "id": iid,
                "source": (sname or "").strip() or "unknown",
                "title": title or "",
                "tokens": title_tokens(title or ""),
                "topic": (ttag or "").strip().lower() or cat,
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

        # Pass 1: respect soft per-source cap with MMR diversity penalty
        while remaining and len(selected) < target:
            eligible = [x for x in remaining if source_counts.get(x["source"], 0) < per_src_cap]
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

        # Pass 2: relax per-source cap if we still have room and remaining unique items
        while remaining and len(selected) < target:
            best = None
            best_mmr = -1e9
            for x in remaining:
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
            xml_text = http_get_text(r["url"], timeout=10)
            items = parse_rss_or_atom(xml_text, r["name"], r["scope_hint"], r["language"], args.max_per_source)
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
        # 2. Fetch academic APIs with per-host circuit breaker (stops hammering 429'd hosts)
        t_api = time.time()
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
                    fetched, added, status = fetch_and_process_email(conn, api_key, edition_date)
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
        t_gem = time.time()
        enriched = summarize_and_categorize_batch(deduped, profile, api_key)
        print(f"[TIME] Gemini summarize/categorize: {time.time() - t_gem:.1f}s (total pipeline: {time.time() - t_start:.1f}s)")

        saved = 0
        filtered_out = 0
        min_rel = args.min_relevance
        for it, meta in zip(deduped, enriched):
            # Interest profile acts as a personalization filter (always keep personal/admin emails)
            if meta["category"] != "personal_admin" and int(meta["relevance_score"]) < min_rel:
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
        rank_edition_with_diversity(conn, edition_date)
        print(f"[OK] Saved {saved} brand-new items into news_items (filtered out {filtered_out} below relevance {min_rel}; +{email_tasks_added} email action items in portal_tasks) and applied diversity ranking.")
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
    parser.add_argument("--skip-email", action="store_true", help="Skip Gmail inbox bridge ingestion")
    parser.add_argument("--skip-sync", action="store_true", help="Skip running sync_content.py after updating DB")
    parser.add_argument("--push", action="store_true", help="Also git commit & push public UI/script changes via sync_content.py")
    parser.add_argument("--max-per-source", type=int, default=12, help="Max items fetched per source (default: 12)")
    parser.add_argument("--min-relevance", type=int, default=40, help="Drop non-admin items scored below this relevance (0-100) by interest_profile.json (default: 40)")
    args = parser.parse_args()
    run_pipeline(args)


if __name__ == "__main__":
    main()
