#!/usr/bin/env python3
"""
Dr. Islam Akef Ebeid - Global Interest Profile & News Sources Seeder
Builds data/interest_profile.json strictly from non-portal website pages
(plus projects, publications, courses) and portal_bookmarks in data/content.db.
Also creates and idempotently seeds the `newssources` and `news_items` tables.
"""

import argparse
import hashlib
import json
import os
import re
import sqlite3
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from datetime import datetime
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = REPO_ROOT / "data"
DB_PATH = DATA_DIR / "content.db"
ENV_PATH = DATA_DIR / ".env"
PROFILE_PATH = DATA_DIR / "interest_profile.json"

EXCLUDED_PAGES = {"portal", "drop", "index", "talk-notes"}
IGNORED_DOMAINS = {
    "google.com", "www.google.com", "accounts.google.com", "drive.google.com",
    "docs.google.com", "mail.google.com", "calendar.google.com", "maps.google.com",
    "youtube.com", "www.youtube.com", "youtu.be", "wikipedia.org", "en.wikipedia.org",
    "localhost", "127.0.0.1", "chrome", "bit.ly", "t.co",
}

BOOKMARK_FEED_CATALOG = [
    ("dallasnews.com", "Dallas Morning News", "https://www.dallasnews.com/arc/outboundfeeds/rss/?outputType=xml", "local_us", "en"),
    ("natmachintell", "Nature Machine Intelligence", "https://www.nature.com/natmachintell.rss", "science", "en"),
    ("natcomputsci", "Nature Computational Science", "https://www.nature.com/natcomputsci.rss", "science", "en"),
    ("nature.com/sdata", "Nature Scientific Data", "https://www.nature.com/sdata.rss", "science", "en"),
    ("nature.com/srep", "Nature Scientific Reports", "https://www.nature.com/srep.rss", "science", "en"),
    ("biorxiv", "bioRxiv Bioinformatics", "https://connect.biorxiv.org/biorxiv_xml.php?subject=bioinformatics", "science", "en"),
    ("ieee.org", "IEEE Spectrum", "https://spectrum.ieee.org/feeds/feed.rss", "science", "en"),
    ("acm.org", "Communications of the ACM", "https://cacm.acm.org/feed/", "science", "en"),
    ("nih.gov", "NIH Funding Opportunities", "https://grants.nih.gov/grants/guide/newsfeed/fundingopps.xml", "science", "en"),
    ("rescue.org", "International Rescue Committee", "https://www.rescue.org/rss.xml", "global", "en"),
]

CORE_SEED_FEEDS = [
    # Global (non-US, non-Egypt)
    ("BBC World News", "https://feeds.bbci.co.uk/news/world/rss.xml", "rss", "global", "en", "seed"),
    ("Reuters World (via Google News)", "https://news.google.com/rss/search?q=when:1d+source:Reuters&hl=en-US&gl=US&ceid=US:en", "rss", "global", "en", "seed"),
    ("Al Jazeera English", "https://www.aljazeera.com/xml/rss/all.xml", "rss", "global", "en", "seed"),
    ("UN News (All)", "https://news.un.org/feed/subscribe/en/news/all/rss.xml", "rss", "global", "en", "seed"),
    # US Local / National
    ("NPR News", "https://feeds.npr.org/1001/rss.xml", "rss", "local_us", "en", "seed"),
    ("TechCrunch", "https://techcrunch.com/feed/", "rss", "local_us", "en", "seed"),
    ("CNBC Business", "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100003114", "rss", "local_us", "en", "seed"),
    # Egypt Arabic Local News (last 24h)
    ("بوابة الأهرام (Al-Ahram)", "https://news.google.com/rss/search?q=site:gate.ahram.org.eg+when:1d&hl=ar&gl=EG&ceid=EG:ar", "rss", "local_eg", "ar", "seed"),
    ("أخبار اليوم (Akhbar El-Yom)", "https://news.google.com/rss/search?q=site:akhbarelyom.com+when:1d&hl=ar&gl=EG&ceid=EG:ar", "rss", "local_eg", "ar", "seed"),
    ("اليوم السابع والمصري اليوم ومصراوي", "https://news.google.com/rss/search?q=(site:youm7.com+OR+site:almasryalyoum.com+OR+site:masrawy.com)+when:1d&hl=ar&gl=EG&ceid=EG:ar", "rss", "local_eg", "ar", "seed"),
    ("الشروق والبلد وبي بي سي عربي", "https://news.google.com/rss/search?q=(site:shorouknews.com+OR+site:elbalad.news+OR+site:bbc.com/arabic)+when:1d&hl=ar&gl=EG&ceid=EG:ar", "rss", "local_eg", "ar", "seed"),
    ("أخبار مصر (Google News EG)", "https://news.google.com/rss?hl=ar&gl=EG&ceid=EG:ar", "rss", "local_eg", "ar", "seed"),
    # Core Science RSS
    ("Nature", "https://www.nature.com/nature.rss", "rss", "science", "en", "seed"),
    ("ScienceDaily AI", "https://www.sciencedaily.com/rss/computers_math/artificial_intelligence.xml", "rss", "science", "en", "seed"),
]


def load_env_file(env_path: Path = ENV_PATH) -> dict:
    vals = {}
    if not env_path.exists():
        return vals
    for raw_line in env_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip().strip('"').strip("'")
        if k and v:
            vals[k] = v
    return vals


def get_config_value(key: str, default: str = "") -> str:
    val = os.environ.get(key, "").strip()
    if val:
        return val
    return load_env_file().get(key, default).strip()


_DISCOVERED_GEMINI_MODELS = None
_STICKY_GEMINI_MODEL = None
_FAILED_GEMINI_MODELS = set()
_GEMINI_QUOTA_EXHAUSTED = False


def discover_gemini_models(api_key: str) -> list:
    """Auto-discover available generateContent models from the Gemini API key."""
    global _DISCOVERED_GEMINI_MODELS
    if _DISCOVERED_GEMINI_MODELS is not None:
        return _DISCOVERED_GEMINI_MODELS
    discovered = []
    try:
        list_url = f"https://generativelanguage.googleapis.com/v1beta/models?key={urllib.parse.quote(api_key)}"
        req = urllib.request.Request(list_url, headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        for m in data.get("models") or []:
            methods = m.get("supportedGenerationMethods") or []
            if "generateContent" not in methods:
                continue
            name = str(m.get("name") or "").replace("models/", "").strip()
            if not name:
                continue
            if re.search(r"image|audio|tts|live|embedding|robotics|computer-use|imagen|veo|omni|gemini-2\.5-flash", name, re.I):
                continue
            if "flash" in name.lower():
                discovered.append(name)
        # Prefer flash-lite models first (free-tier quota available), newest version first
        def _rank(n: str):
            nl = n.lower()
            is_exp = 1 if ("exp" in nl or "thinking" in nl) else 0
            not_lite = 0 if "lite" in nl else 1
            is_preview = 1 if "preview" in nl else 0
            m = re.search(r"gemini-(\d+(?:\.\d+)?)", nl)
            ver = float(m.group(1)) if m else 0.0
            return (is_exp, not_lite, is_preview, -ver, nl)
        discovered.sort(key=_rank)
    except Exception as e:
        print(f"[WARN] Could not list Gemini models ({e}); using fallback list.")
    if not discovered:
        discovered = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-flash-lite-latest"]
    _DISCOVERED_GEMINI_MODELS = discovered
    print(f"[AI] Discovered Gemini models: {', '.join(discovered[:5])}")
    return discovered


def call_gemini_json(api_key: str, prompt: str, models=None, timeout: int = 20) -> dict:
    global _STICKY_GEMINI_MODEL, _GEMINI_QUOTA_EXHAUSTED
    if _GEMINI_QUOTA_EXHAUSTED:
        raise RuntimeError("Gemini quota exhausted for this run (circuit breaker active)")
    if not models:
        candidates = [m for m in discover_gemini_models(api_key) if m not in _FAILED_GEMINI_MODELS]
        if not candidates:
            _GEMINI_QUOTA_EXHAUSTED = True
            raise RuntimeError("All discovered Gemini models failed/rate-limited in this run")
        models = ([_STICKY_GEMINI_MODEL] + [m for m in candidates if m != _STICKY_GEMINI_MODEL]) if (_STICKY_GEMINI_MODEL and _STICKY_GEMINI_MODEL not in _FAILED_GEMINI_MODELS) else candidates
    last_err = None
    saw_429 = False
    for mdl in models[:5]:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{mdl}:generateContent?key={urllib.parse.quote(api_key)}"
        payload = {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "maxOutputTokens": 4096,
            },
        }
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=min(timeout, 22)) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            txt = data["candidates"][0]["content"]["parts"][0]["text"]
            clean = re.sub(r"^\s*```(?:json)?\s*|\s*```\s*$", "", txt.strip())
            parsed = json.loads(clean)
            _STICKY_GEMINI_MODEL = mdl
            return parsed
        except urllib.error.HTTPError as e:
            body = ""
            try:
                body = e.read().decode("utf-8", errors="ignore")[:240]
            except Exception:
                pass
            last_err = RuntimeError(f"{mdl} HTTP {e.code}: {body or e.reason}")
            if e.code in (401, 403):
                _GEMINI_QUOTA_EXHAUSTED = True
                break
            if e.code in (404, 429):
                _FAILED_GEMINI_MODELS.add(mdl)
                if e.code == 429:
                    saw_429 = True
        except Exception as e:
            last_err = RuntimeError(f"{mdl}: {e}")
            _FAILED_GEMINI_MODELS.add(mdl)
    if saw_429:
        _GEMINI_QUOTA_EXHAUSTED = True
    raise RuntimeError(f"Gemini API call failed: {last_err}")


def ensure_news_tables(conn: sqlite3.Connection):
    cur = conn.cursor()
    cur.execute("""
        CREATE TABLE IF NOT EXISTS newssources (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            url TEXT NOT NULL,
            source_type TEXT NOT NULL DEFAULT 'rss',
            scope_hint TEXT NOT NULL DEFAULT 'auto',
            query_keywords TEXT NOT NULL DEFAULT '',
            language TEXT NOT NULL DEFAULT 'en',
            origin TEXT NOT NULL DEFAULT 'seed',
            enabled INTEGER NOT NULL DEFAULT 1,
            last_fetched_at TEXT,
            last_status TEXT,
            last_error TEXT,
            created_at TEXT NOT NULL,
            UNIQUE(url, query_keywords)
        )
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS news_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_id INTEGER,
            source_name TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL,
            url TEXT NOT NULL DEFAULT '',
            brief_summary TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL DEFAULT 'global',
            language TEXT NOT NULL DEFAULT 'en',
            authors TEXT NOT NULL DEFAULT '',
            venue TEXT NOT NULL DEFAULT '',
            cited_by_count INTEGER NOT NULL DEFAULT 0,
            published_at TEXT,
            relevance_score INTEGER NOT NULL DEFAULT 50,
            edition_date TEXT NOT NULL,
            dedupe_hash TEXT NOT NULL UNIQUE,
            created_at TEXT NOT NULL,
            FOREIGN KEY (source_id) REFERENCES newssources(id)
        )
    """)
    cur.execute("CREATE INDEX IF NOT EXISTS idx_news_items_edition_cat ON news_items(edition_date, category)")
    conn.commit()


def collect_corpus(conn: sqlite3.Connection) -> dict:
    cur = conn.cursor()

    # 1. Non-portal website pages & sections
    pages = cur.execute("SELECT slug, title FROM pages ORDER BY nav_order, slug").fetchall()
    page_chunks = []
    pages_parsed = 0
    for slug, title in pages:
        if slug in EXCLUDED_PAGES:
            continue
        secs = cur.execute(
            "SELECT heading, content_text FROM page_sections WHERE page_slug = ? ORDER BY display_order",
            (slug,),
        ).fetchall()
        sec_lines = []
        for heading, text in secs:
            clean = re.sub(r"\s+", " ", (text or "")).strip()
            if len(clean) < 25:
                continue
            prefix = f"{heading.strip()}: " if heading else ""
            sec_lines.append(f"{prefix}{clean[:340]}")
        if sec_lines:
            pages_parsed += 1
            page_chunks.append(f"[PAGE {slug} | {title or slug}]\n" + " | ".join(sec_lines[:6])[:900])

    # 2. Projects, publications, courses
    proj_rows = cur.execute(
        "SELECT title, category, short_summary FROM projects ORDER BY id LIMIT 60"
    ).fetchall()
    proj_lines = [
        f"{t} ({c or 'project'}): {(s or '')[:120]}" for t, c, s in proj_rows if t
    ]

    pub_rows = cur.execute(
        "SELECT year, title, venue FROM publications ORDER BY year DESC LIMIT 25"
    ).fetchall()
    pub_lines = [f"{y or ''} {t} ({v or ''})".strip() for y, t, v in pub_rows if t]

    course_rows = cur.execute(
        "SELECT code, title FROM courses ORDER BY id LIMIT 25"
    ).fetchall()
    course_lines = [f"{c or ''} {t or ''}".strip() for c, t in course_rows if t or c]

    # 3. Bookmarks (431)
    bm_rows = cur.execute(
        "SELECT title, url, subfolder, domain, ai_tags FROM portal_bookmarks"
    ).fetchall()
    domain_counts = Counter()
    bm_sample_lines = []
    bm_blob_parts = []
    for title, url, subfolder, domain, ai_tags in bm_rows:
        dom = (domain or "").strip().lower()
        if not dom and url:
            try:
                dom = urllib.parse.urlparse(url).netloc.lower()
            except Exception:
                dom = ""
        if dom.startswith("www."):
            dom = dom[4:]
        if dom and dom not in IGNORED_DOMAINS:
            domain_counts[dom] += 1
        if title:
            bm_sample_lines.append(f"{title} ({dom or subfolder or ''})")
        bm_blob_parts.append(f"{title or ''} {url or ''} {subfolder or ''} {ai_tags or ''}".lower())

    top_domains = [d for d, _ in domain_counts.most_common(35)]
    top_domain_lines = [f"{d} ({c})" for d, c in domain_counts.most_common(40)]

    corpus_text = "\n\n".join(filter(None, [
        "=== WEBSITE PAGES (NON-PORTAL) ===\n" + "\n".join(page_chunks)[:5500],
        "=== PORTFOLIO PROJECTS ===\n" + "\n".join(proj_lines)[:2500],
        "=== PUBLICATIONS ===\n" + "\n".join(pub_lines)[:1600] if pub_lines else "",
        "=== COURSES ===\n" + "\n".join(course_lines)[:1000] if course_lines else "",
        "=== TOP BOOKMARK DOMAINS (COUNT) ===\n" + ", ".join(top_domain_lines)[:1800],
        "=== SAMPLE BOOKMARKS ===\n" + " | ".join(bm_sample_lines[:140])[:2600],
    ]))

    return {
        "corpus_text": corpus_text,
        "corpus_hash": hashlib.sha256(corpus_text.encode("utf-8")).hexdigest()[:16],
        "pages_parsed": pages_parsed,
        "projects_parsed": len(proj_rows),
        "publications_parsed": len(pub_rows),
        "courses_parsed": len(course_rows),
        "bookmarks_parsed": len(bm_rows),
        "top_domains": top_domains,
        "bookmarks_blob": " | ".join(bm_blob_parts),
    }


def build_local_fallback_profile(corpus: dict) -> dict:
    companies = []
    for d in corpus["top_domains"]:
        base = d.split(".")[0]
        if len(base) < 2 or base in {"login", "mail", "app", "portal", "my", "web"}:
            continue
        label = base.upper() if len(base) <= 4 else base.capitalize()
        if label not in companies:
            companies.append(label)
        if len(companies) >= 14:
            break

    research_keywords = [
        "cross-linking mass spectrometry",
        "graph neural network biomedical knowledge graph",
        "entity resolution data quality",
        "biomedical foundation model",
        "protein language model",
        "large language model biomedical text mining",
        "AI biosecurity biological risk",
    ]
    core_themes = [
        {
            "topic": "AI for Life Sciences & Proteomics",
            "focus": "Protein language models, cross-linking mass spectrometry, and biomedical foundation models",
            "search_query": "protein language model mass spectrometry",
        },
        {
            "topic": "Graph Neural Networks & Knowledge Graphs",
            "focus": "Neurosymbolic AI, biomedical knowledge graphs, and scientific information retrieval",
            "search_query": "graph neural network biomedical knowledge graph",
        },
        {
            "topic": "Data Quality & Entity Resolution",
            "focus": "Data curation, master data management, record linkage, and enterprise data architecture",
            "search_query": "entity resolution data quality",
        },
        {
            "topic": "Higher Education, CS & Scientific Visualization",
            "focus": "NSF research grants, computing education, VR/WebGL visualization, and HCI",
            "search_query": "computer science AI visualization NSF",
        },
        {
            "topic": "Ethics, Humanities & Public Scholarship",
            "focus": "AI ethics, philosophy of technology, Islamic jurisprudence, psychology, and civic discourse",
            "search_query": "AI ethics humanities public scholarship",
        },
    ]
    return {
        "semantic_summary": (
            f"Profile derived locally from {corpus['pages_parsed']} non-portal website pages, "
            f"{corpus['projects_parsed']} projects, {corpus['publications_parsed']} publications, and "
            f"{corpus['bookmarks_parsed']} bookmarks (no hard-coded news mandates). Focus centers on "
            "AI for life sciences, proteomics, graph neural networks, biomedical knowledge graphs, "
            "entity resolution & data quality, computing education, visualization, and ethical technology."
        ),
        "core_themes": core_themes,
        "companies_and_orgs": companies,
        "bookmark_domains": corpus["top_domains"][:20],
        "research_keywords": research_keywords,
        "news_keywords": [
            "AI life sciences", "proteomics", "bioinformatics", "knowledge graph",
            "data quality", "NSF", "higher education", *companies[:8],
        ],
        "suggested_rss_feeds": [],
        "generator": "local_fallback",
    }


def generate_interest_profile(conn: sqlite3.Connection, force: bool = False) -> dict:
    corpus = collect_corpus(conn)
    if not force and PROFILE_PATH.exists():
        try:
            existing = json.loads(PROFILE_PATH.read_text(encoding="utf-8"))
            if existing.get("corpus_hash") == corpus["corpus_hash"] and existing.get("generator") != "local_fallback":
                print(f"[OK] Existing {PROFILE_PATH.name} is up-to-date (hash {corpus['corpus_hash']}).")
                return existing
        except Exception:
            pass

    api_key = get_config_value("GEMINI_API_KEY")
    profile_body = None
    if api_key:
        prompt = f"""Analyze ALL of the following non-portal website pages, projects, publications, courses, and 431 browser bookmarks for Dr. Islam Akef Ebeid.
Do NOT invent hard-coded mandates or topics that are not evidenced by the website or bookmarks below.

Return ONLY a JSON object with this exact shape:
{{
  "semantic_summary": "3-4 concise sentences describing his academic, technical, business, and personal interests strictly from the corpus.",
  "core_themes": [
    {{"topic": "Short Theme Name", "focus": "What matters to track", "search_query": "2-5 crisp keywords"}}
  ],
  "companies_and_orgs": ["10-15 real organizations, cloud/AI vendors, universities, publishers, or platforms evidenced in the bookmarks/site"],
  "bookmark_domains": ["6-10 broad industry/life domains inferred from the bookmarks"],
  "research_keywords": ["6-8 academic literature search queries suitable for OpenAlex, Semantic Scholar, Europe PMC, Crossref, and DBLP"],
  "news_keywords": ["10-16 high-signal keywords for filtering global and local news"],
  "suggested_rss_feeds": [
    {{"name": "Publication Name", "url": "https://...rss-or-atom-url", "scope_hint": "global|local_us|local_eg|science"}}
  ]
}}

CORPUS:
{corpus['corpus_text']}"""
        try:
            print("[AI] Calling Gemini to generate global interest profile...")
            raw = call_gemini_json(api_key, prompt)
            profile_body = {
                "semantic_summary": str(raw.get("semantic_summary") or "").strip(),
                "core_themes": raw.get("core_themes") if isinstance(raw.get("core_themes"), list) else [],
                "companies_and_orgs": raw.get("companies_and_orgs") if isinstance(raw.get("companies_and_orgs"), list) else [],
                "bookmark_domains": raw.get("bookmark_domains") if isinstance(raw.get("bookmark_domains"), list) else [],
                "research_keywords": raw.get("research_keywords") if isinstance(raw.get("research_keywords"), list) else [],
                "news_keywords": raw.get("news_keywords") if isinstance(raw.get("news_keywords"), list) else [],
                "suggested_rss_feeds": raw.get("suggested_rss_feeds") if isinstance(raw.get("suggested_rss_feeds"), list) else [],
                "generator": "gemini",
            }
        except Exception as e:
            print(f"[WARN] Gemini unavailable ({e}); using local fallback profile.")

    if not profile_body or not profile_body.get("semantic_summary"):
        # Never overwrite an existing Gemini-generated profile with local_fallback
        if PROFILE_PATH.exists():
            try:
                existing = json.loads(PROFILE_PATH.read_text(encoding="utf-8"))
                if existing.get("generator") == "gemini" and existing.get("semantic_summary"):
                    print(f"[INFO] Preserving existing Gemini {PROFILE_PATH.name} (skipping local_fallback overwrite).")
                    return existing
            except Exception:
                pass
        profile_body = build_local_fallback_profile(corpus)

    out = {
        "_schema": "interest_profile_v1",
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "corpus_hash": corpus["corpus_hash"],
        "stats": {
            "pages_parsed": corpus["pages_parsed"],
            "projects_parsed": corpus["projects_parsed"],
            "publications_parsed": corpus["publications_parsed"],
            "courses_parsed": corpus["courses_parsed"],
            "bookmarks_parsed": corpus["bookmarks_parsed"],
        },
        **profile_body,
    }
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    PROFILE_PATH.write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"[OK] Wrote {PROFILE_PATH} (generator={out['generator']}, {len(out.get('research_keywords', []))} research queries)")
    return out


def seed_newssources(conn: sqlite3.Connection, profile: dict, bookmarks_blob: str) -> int:
    ensure_news_tables(conn)
    cur = conn.cursor()
    now_iso = datetime.now().isoformat(timespec="seconds")
    inserted = 0

    def add_source(name, url, source_type, scope_hint, query_keywords="", language="en", origin="seed"):
        nonlocal inserted
        if not name or not url:
            return
        cur.execute(
            """
            INSERT OR IGNORE INTO newssources
                (name, url, source_type, scope_hint, query_keywords, language, origin, enabled, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
            """,
            (name.strip(), url.strip(), source_type, scope_hint, query_keywords.strip(), language, origin, now_iso),
        )
        if cur.rowcount > 0:
            inserted += 1

    # 1. Core world, US, Egypt Arabic, and science RSS feeds
    for name, url, stype, scope, lang, origin in CORE_SEED_FEEDS:
        add_source(name, url, stype, scope, "", lang, origin)

    # 2. Bookmark-matched RSS feeds
    for match_sub, name, url, scope, lang in BOOKMARK_FEED_CATALOG:
        if match_sub in bookmarks_blob:
            add_source(name, url, "rss", scope, "", lang, "bookmark")

    # 3. AI-suggested RSS feeds from interest_profile.json
    for f in profile.get("suggested_rss_feeds") or []:
        if not isinstance(f, dict):
            continue
        furl = str(f.get("url") or "").strip()
        fname = str(f.get("name") or "").strip()
        fscope = str(f.get("scope_hint") or "global").strip()
        if fscope not in {"global", "local_us", "local_eg", "science"}:
            fscope = "global"
        if furl.startswith("https://") and fname:
            add_source(fname, furl, "rss", fscope, "", "ar" if fscope == "local_eg" else "en", "ai_suggested")

    # 4. Academic API query sources driven by research_keywords
    r_keywords = [str(q).strip() for q in (profile.get("research_keywords") or []) if str(q).strip()]
    if not r_keywords:
        r_keywords = [
            "cross-linking mass spectrometry",
            "graph neural network biomedical knowledge graph",
            "entity resolution data quality",
            "biomedical foundation model",
            "protein language model",
        ]
    api_specs = [
        ("OpenAlex (Latest)", "https://api.openalex.org/works", "science"),
        ("OpenAlex (SOTA)", "https://api.openalex.org/works?mode=sota", "science"),
        ("arXiv", "https://export.arxiv.org/api/query", "science"),
        ("Europe PMC", "https://www.ebi.ac.uk/europepmc/webservices/rest/search", "science"),
        ("Crossref", "https://api.crossref.org/works", "science"),
    ]
    for api_name, api_url, scope in api_specs:
        for kw in r_keywords[:7]:
            add_source(f"{api_name}: {kw}", api_url, "api_query", scope, kw, "en", "profile_query")

    # 5. Email inbox source
    add_source(
        "Gmail Inbox (islam.akef@gmail.com)",
        "gmail://islam.akef@gmail.com",
        "email_inbox",
        "personal_admin",
        "",
        "en",
        "email",
    )

    conn.commit()
    total = cur.execute("SELECT COUNT(*) FROM newssources").fetchone()[0]
    print(f"[OK] Seeded newssources (+{inserted} new, {total} total)")
    return inserted


def main():
    parser = argparse.ArgumentParser(description="Build data/interest_profile.json and seed newssources in content.db")
    parser.add_argument("--force", action="store_true", help="Force regenerate interest_profile.json even if corpus hash matches")
    args = parser.parse_args()

    if not DB_PATH.exists():
        print(f"[ERROR] Database not found: {DB_PATH}", file=sys.stderr)
        sys.exit(1)

    conn = sqlite3.connect(str(DB_PATH))
    try:
        ensure_news_tables(conn)
        corpus = collect_corpus(conn)
        profile = generate_interest_profile(conn, force=args.force)
        seed_newssources(conn, profile, corpus["bookmarks_blob"])
    finally:
        conn.close()


if __name__ == "__main__":
    main()
