#!/usr/bin/env python3
"""
Dr. Islam Akef Ebeid - Global Interest Profile & News Sources Seeder
Builds data/interest_profile.json strictly from non-portal website pages
(plus projects, publications, courses) and portal_bookmarks in data/content.db.
Also creates and idempotently seeds the `newssources` and `news_items` tables.
"""

import argparse
import concurrent.futures
import hashlib
import html as html_lib
import json
import os
import re
import sqlite3
import sys
import time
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

UTILITY_NON_NEWS_DOMAINS = {
    "zoom.us", "teams.microsoft.com", "chase.com", "bankofamerica.com",
    "fidelity.com", "paypal.com", "venmo.com", "usps.com", "ups.com",
    "fedex.com", "amazon.com", "walmart.com", "target.com", "instructure.com",
    "slack.com", "discord.com", "whatsapp.com", "dropbox.com", "box.com",
    "icloud.com", "onedrive.live.com", "outlook.live.com", "outlook.office.com",
    "live.com", "apple.com", "netflix.com", "spotify.com", "ebay.com",
    "craigslist.org", "zillow.com", "airbnb.com", "uber.com", "lyft.com",
    "experian.com", "equifax.com", "transunion.com", "turbotax.intuit.com",
    "upstart.com", "capitalone.com", "citi.com", "discover.com", "wellsfargo.com",
    "vanguard.com", "schwab.com", "mint.intuit.com", "irs.gov", "ssa.gov",
    "overleaf.com", "zotero.org", "mendeley.com", "orcid.org", "notion.so",
    "trello.com", "asana.com", "figma.com", "canva.com", "miro.com",
    "calendly.com", "docusign.com", "docusign.net", "adobe.com", "github.com",
    "gitlab.com", "bitbucket.org", "stackoverflow.com", "linkedin.com",
    "facebook.com", "instagram.com", "twitter.com", "x.com", "reddit.com",
    "pinterest.com", "tiktok.com", "chatgpt.com", "claude.ai", "gemini.google.com",
    "colab.research.google.com", "kaggle.com", "huggingface.co",
}

UTILITY_HOST_REGEX = re.compile(
    r"^(accounts|login|signin|auth|sso|mail|webmail|drive|docs|sheets|slides|"
    r"calendar|maps|my|portal|canvas|app|console|admin|billing|pay|checkout|"
    r"support|help|status|id|secure|online)\.",
    re.I,
)

PROBE_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

BOOKMARK_FEED_CATALOG = [
    ("dallasnews.com", "Dallas Morning News", "https://news.google.com/rss/search?q=site:dallasnews.com+when:3d&hl=en-US&gl=US&ceid=US:en", "local_us", "en"),
    ("natmachintell", "Nature Machine Intelligence", "https://news.google.com/rss/search?q=site:nature.com/articles+%22Nature+Machine+Intelligence%22+when:30d&hl=en-US&gl=US&ceid=US:en", "science", "en"),
    ("natcomputsci", "Nature Computational Science", "https://news.google.com/rss/search?q=site:nature.com/articles+%22Nature+Computational+Science%22+when:30d&hl=en-US&gl=US&ceid=US:en", "science", "en"),
    ("nature.com/sdata", "Nature Scientific Data", "https://news.google.com/rss/search?q=site:nature.com/articles+%22Scientific+Data%22+when:30d&hl=en-US&gl=US&ceid=US:en", "science", "en"),
    ("nature.com/srep", "Nature Scientific Reports", "https://news.google.com/rss/search?q=site:nature.com/articles+%22Scientific+Reports%22+when:14d&hl=en-US&gl=US&ceid=US:en", "science", "en"),
    ("biorxiv", "bioRxiv Bioinformatics", "https://connect.biorxiv.org/biorxiv_xml.php?subject=bioinformatics", "science", "en"),
    ("ieee.org", "IEEE Spectrum", "https://spectrum.ieee.org/feeds/feed.rss", "science", "en"),
    ("acm.org", "ACM & CACM News", "https://news.google.com/rss/search?q=(site:acm.org+OR+site:cacm.acm.org)+when:14d&hl=en-US&gl=US&ceid=US:en", "science_events", "en"),
    ("nih.gov", "NIH News & Funding", "https://news.google.com/rss/search?q=site:nih.gov/news-events+when:14d&hl=en-US&gl=US&ceid=US:en", "science", "en"),
    ("rescue.org", "International Rescue Committee", "https://news.google.com/rss/search?q=site:rescue.org+when:14d&hl=en-US&gl=US&ceid=US:en", "global", "en"),
    ("openai.com", "OpenAI News", "https://openai.com/news/rss.xml", "tech", "en"),
    ("nvidia.com", "NVIDIA Blog", "https://blogs.nvidia.com/feed/", "tech", "en"),
    ("cloud.google.com", "Google Cloud Blog", "https://cloudblog.withgoogle.com/rss/", "tech", "en"),
    ("islamweb.net", "إسلام ويب (IslamWeb)", "https://news.google.com/rss/search?q=site:islamweb.net/ar+when:7d&hl=ar&gl=EG&ceid=EG:ar", "local_eg", "ar"),
    ("un.org", "UN News (All)", "https://news.un.org/feed/subscribe/en/news/all/rss.xml", "global", "en"),
]

CORE_SEED_FEEDS = [
    # Global (non-US, non-Egypt)
    ("BBC World News", "https://feeds.bbci.co.uk/news/world/rss.xml", "rss", "global", "en", "seed"),
    ("Reuters World (via Google News)", "https://news.google.com/rss/search?q=when:1d+source:Reuters&hl=en-US&gl=US&ceid=US:en", "rss", "global", "en", "seed"),
    ("Al Jazeera English", "https://news.google.com/rss/search?q=site:aljazeera.com+when:3d&hl=en-US&gl=US&ceid=US:en", "rss", "global", "en", "seed"),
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
    # Core Science RSS (Google News replacements for Fastly 503 Nature.com feeds)
    ("Nature", "https://news.google.com/rss/search?q=site:nature.com/articles+when:7d&hl=en-US&gl=US&ceid=US:en", "rss", "science", "en", "seed"),
    ("Nature Machine Intelligence", "https://news.google.com/rss/search?q=site:nature.com/articles+%22Nature+Machine+Intelligence%22+when:30d&hl=en-US&gl=US&ceid=US:en", "rss", "science", "en", "seed"),
    ("Nature Biotechnology", "https://news.google.com/rss/search?q=site:nature.com/articles+%22Nature+Biotechnology%22+when:30d&hl=en-US&gl=US&ceid=US:en", "rss", "science", "en", "seed"),
    ("ScienceDaily AI", "https://www.sciencedaily.com/rss/computers_math/artificial_intelligence.xml", "rss", "science", "en", "seed"),
    # Health & Wellness Desk
    ("STAT News", "https://www.statnews.com/feed/", "rss", "health", "en", "seed"),
    ("KFF Health News", "https://kffhealthnews.org/feed/", "rss", "health", "en", "seed"),
    ("WHO News", "https://news.google.com/rss/search?q=site:who.int/news+when:14d&hl=en-US&gl=US&ceid=US:en", "rss", "health", "en", "seed"),
    # Local Texas News (DFW, Denton, Austin & State)
    ("DFW & North Texas Local News", "https://news.google.com/rss/search?q=(Denton+OR+Dallas+OR+%22Fort+Worth%22+OR+Plano+OR+Texas)+when:3d&hl=en-US&gl=US&ceid=US:en", "rss", "local_us", "en", "seed"),
    ("The Texas Tribune", "https://news.google.com/rss/search?q=site:texastribune.org+when:7d&hl=en-US&gl=US&ceid=US:en", "rss", "local_us", "en", "seed"),
    ("KXAN Austin", "https://www.kxan.com/feed/", "rss", "local_us", "en", "seed"),
    ("The Daily Texan", "https://news.google.com/rss/search?q=site:thedailytexan.com+when:14d&hl=en-US&gl=US&ceid=US:en", "rss", "local_us", "en", "seed"),
    # Science Conferences, Events & Publishers News
    ("AI & Bioinformatics Conferences (CFP & News)", "https://news.google.com/rss/search?q=(NeurIPS+OR+ICML+OR+ICLR+OR+AAAI+OR+ISMB+OR+RECOMB+OR+MCBIOS+OR+AMIA)+(conference+OR+workshop+OR+%22call+for+papers%22)+when:14d&hl=en-US&gl=US&ceid=US:en", "rss", "science_events", "en", "seed"),
    ("Academic Publishers & Peer Review News", "https://news.google.com/rss/search?q=(%22Springer+Nature%22+OR+Elsevier+OR+%22Nature+Portfolio%22+OR+Wiley+OR+Frontiers)+(publishing+OR+%22peer+review%22+OR+%22open+access%22+OR+journal)+when:14d&hl=en-US&gl=US&ceid=US:en", "rss", "science_events", "en", "seed"),
    ("ACM & CACM News", "https://news.google.com/rss/search?q=(site:acm.org+OR+site:cacm.acm.org)+when:14d&hl=en-US&gl=US&ceid=US:en", "rss", "science_events", "en", "seed"),
    ("IEEE Conferences & Publications", "https://news.google.com/rss/search?q=(site:ieee.org+OR+site:computer.org)+(conference+OR+journal+OR+award+OR+symposium)+when:14d&hl=en-US&gl=US&ceid=US:en", "rss", "science_events", "en", "seed"),
    ("The Scholarly Kitchen (Publishing News)", "https://news.google.com/rss/search?q=site:scholarlykitchen.sspnet.org+when:14d&hl=en-US&gl=US&ceid=US:en", "rss", "science_events", "en", "seed"),
    ("Retraction Watch (Publishing & Integrity)", "https://retractionwatch.com/feed/", "rss", "science_events", "en", "seed"),
    # UTF-8 replacement for legacy windows-1256 IslamWeb RSS stub
    ("إسلام ويب (IslamWeb)", "https://news.google.com/rss/search?q=site:islamweb.net/ar+when:7d&hl=ar&gl=EG&ceid=EG:ar", "rss", "local_eg", "ar", "seed"),
    # Sports Desk RSS Feeds (Soccer, Basketball, American Football, Ping Pong, Karate)
    ("Soccer News & Match Results", "https://news.google.com/rss/search?q=(%22Premier+League%22+OR+%22Champions+League%22+OR+%22Egyptian+Premier+League%22+OR+Al+Ahly+OR+Liverpool+OR+Real+Madrid)+(match+OR+score+OR+wins+OR+beats+OR+result)+when:3d&hl=en-US&gl=US&ceid=US:en", "rss", "sports", "en", "seed"),
    ("Basketball News & NBA Results", "https://news.google.com/rss/search?q=(NBA+OR+EuroLeague+OR+FIBA)+(game+OR+score+OR+wins+OR+beats+OR+result)+when:3d&hl=en-US&gl=US&ceid=US:en", "rss", "sports", "en", "seed"),
    ("American Football News & NFL/NCAAF Results", "https://news.google.com/rss/search?q=(NFL+OR+%22college+football%22+OR+%22Texas+Longhorns%22+OR+%22Dallas+Cowboys%22)+(game+OR+score+OR+wins+OR+beats+OR+result+OR+playoff+OR+bowl)+when:3d&hl=en-US&gl=US&ceid=US:en", "rss", "sports", "en", "seed"),
    ("Ping Pong & Table Tennis (WTT/ITTF)", "https://news.google.com/rss/search?q=(%22World+Table+Tennis%22+OR+WTT+OR+ITTF+OR+%22table+tennis%22)+(final+OR+match+OR+result+OR+title+OR+champion+OR+tournament)+when:14d&hl=en-US&gl=US&ceid=US:en", "rss", "sports", "en", "seed"),
    ("Karate News & Tournament Results (WKF)", "https://news.google.com/rss/search?q=(%22World+Karate+Federation%22+OR+WKF+OR+%22Karate+1%22+OR+%22Karate+Combat%22+OR+karate)+(championship+OR+medal+OR+result+OR+final+OR+tournament)+when:14d&hl=en-US&gl=US&ceid=US:en", "rss", "sports", "en", "seed"),
    # Security, Counter-Terrorism & Official Media Sources
    ("UN Office of Counter-Terrorism (UNOCT)", "https://news.google.com/rss/search?q=(site:un.org/counterterrorism+OR+(site:news.un.org+%22counter-terrorism%22)+OR+(%22UNOCT%22+-careers+-vacancy))+when:30d&hl=en-US&gl=US&ceid=US:en", "rss", "global", "en", "seed"),
    ("الهيئة العامة للاستعلامات (Egypt SIS)", "https://news.google.com/rss/search?q=site:sis.gov.eg+when:3d&hl=ar&gl=EG&ceid=EG:ar", "rss", "local_eg", "ar", "seed"),
    ("ماسبيرو - الهيئة الوطنية للإعلام (Maspero)", "https://news.google.com/rss/search?q=site:maspero.eg+when:3d&hl=ar&gl=EG&ceid=EG:ar", "rss", "local_eg", "ar", "seed"),
    ("BBC News Counter-Terrorism", "https://feeds.bbci.co.uk/news/topics/cvenzmgygl5t/rss.xml", "rss", "global", "en", "seed"),
    ("FBI Counterterrorism & Trafficking News", "https://news.google.com/rss/search?q=site:fbi.gov+(terrorism+OR+counterterrorism+OR+%22human+trafficking%22)+when:30d&hl=en-US&gl=US&ceid=US:en", "rss", "local_us", "en", "seed"),
    ("Counter Terrorism Policing UK", "https://www.counterterrorism.police.uk/feed/", "rss", "global", "en", "seed"),
    ("US Dept. of Homeland Security (DHS News)", "https://news.google.com/rss/search?q=site:dhs.gov/news+when:14d&hl=en-US&gl=US&ceid=US:en", "rss", "local_us", "en", "seed"),
    # Faith & Religion Desk (standalone section outside Global News)
    ("Yaqeen Institute", "https://news.google.com/rss/search?q=site:yaqeeninstitute.org+when:30d&hl=en-US&gl=US&ceid=US:en", "rss", "faith", "en", "seed"),
    ("SeekersGuidance", "https://news.google.com/rss/search?q=site:seekersguidance.org+when:14d&hl=en-US&gl=US&ceid=US:en", "rss", "faith", "en", "seed"),
    ("AboutIslam", "https://aboutislam.net/feed/", "rss", "faith", "en", "seed"),
    ("Religion News Service (RNS)", "https://religionnews.com/feed/", "rss", "faith", "en", "seed"),
    ("Islam21c", "https://www.islam21c.com/feed/", "rss", "faith", "en", "seed"),
    ("Al-Azhar & Dar al-Ifta News", "https://news.google.com/rss/search?q=(%22Al-Azhar%22+OR+%22Dar+al-Ifta%22)+(Islamic+OR+scholar+OR+interfaith)+when:14d&hl=en-US&gl=US&ceid=US:en", "rss", "faith", "en", "seed"),
    ("Pew Research — Religion", "https://news.google.com/rss/search?q=site:pewresearch.org+(religion+OR+faith+OR+muslim)+when:30d&hl=en-US&gl=US&ceid=US:en", "rss", "faith", "en", "seed"),
    # Culture & Poetry Desk (standalone section outside Global News)
    ("Literary Hub (LitHub)", "https://lithub.com/feed/", "rss", "culture", "en", "seed"),
    ("Aeon Essays", "https://aeon.co/feed.rss", "rss", "culture", "en", "seed"),
    ("The Marginalian", "https://www.themarginalian.org/feed/", "rss", "culture", "en", "seed"),
    ("ArabLit & Arabic Literature", "https://arablit.org/feed/", "rss", "culture", "en", "seed"),
    ("Poets.org (Academy of American Poets)", "https://news.google.com/rss/search?q=site:poets.org+when:30d&hl=en-US&gl=US&ceid=US:en", "rss", "culture", "en", "seed"),
    ("The Paris Review", "https://www.theparisreview.org/blog/feed/", "rss", "culture", "en", "seed"),
    ("BBC Culture", "https://news.google.com/rss/search?q=site:bbc.com/culture+when:14d&hl=en-US&gl=US&ceid=US:en", "rss", "culture", "en", "seed"),
    ("Smithsonian Magazine — Arts & Culture", "https://www.smithsonianmag.com/rss/arts-culture/", "rss", "culture", "en", "seed"),
    # Tech, AI & Industry Desk
    ("DeepLearning.AI — The Batch", "https://news.google.com/rss/search?q=site:deeplearning.ai/the-batch+when:30d&hl=en-US&gl=US&ceid=US:en", "rss", "tech", "en", "seed"),
    ("Google Blog", "https://blog.google/rss/", "rss", "tech", "en", "seed"),
    # Hiking, Trails & Outdoor Photography Desk (live Daily Hiking & Photography Feature)
    ("AllTrails (Trails & Guides)", "https://news.google.com/rss/search?q=site:alltrails.com+when:30d&hl=en-US&gl=US&ceid=US:en", "rss", "hiking", "en", "seed"),
    ("AllTrails Hiking News", "https://news.google.com/rss/search?q=%22AllTrails%22+(hike+OR+trail+OR+%22national+park%22)+when:30d&hl=en-US&gl=US&ceid=US:en", "rss", "hiking", "en", "seed"),
    ("Backpacker Magazine", "https://www.backpacker.com/feed/", "rss", "hiking", "en", "seed"),
    ("Outside Online — Hiking", "https://www.outsideonline.com/outdoor-adventure/hiking-and-backpacking/feed/", "rss", "hiking", "en", "seed"),
    ("The Trek (Hiking Trails)", "https://thetrek.co/feed/", "rss", "hiking", "en", "seed"),
    ("National Park Service Trails & Parks", "https://news.google.com/rss/search?q=site:nps.gov+(trail+OR+hike+OR+scenic+OR+overlook)+when:30d&hl=en-US&gl=US&ceid=US:en", "rss", "hiking", "en", "seed"),
    ("Scenic Hiking Trails & National Parks News", "https://news.google.com/rss/search?q=(%22best+hikes%22+OR+%22scenic+trail%22+OR+%22hiking+trail%22+OR+%22national+park+trail%22)+when:14d&hl=en-US&gl=US&ceid=US:en", "rss", "hiking", "en", "seed"),
    ("PetaPixel — Nature & Landscape Photography", "https://petapixel.com/feed/", "rss", "hiking", "en", "seed"),
    ("Wikimedia Commons — Picture of the Day", "https://commons.wikimedia.org/w/api.php?action=featuredfeed&feed=potd&feedformat=atom&language=en", "rss", "hiking", "en", "seed"),
]

PINNED_RESEARCH_KEYWORDS = [
    "graph neural networks",
    "graph theory",
]

PINNED_NEWS_KEYWORDS = [
    "graph neural networks",
    "graph theory",
    "terrorism",
    "human trafficking",
]


def _merge_pinned_keywords(items: list, pinned: list, prepend: bool = True) -> list:
    """Case-insensitively deduplicate and ensure pinned keywords stay present (at front when prepend=True)."""
    base = [str(x).strip() for x in (items or []) if str(x).strip()]
    pins = [str(p).strip() for p in (pinned or []) if str(p).strip()]
    seen = set()
    out = []
    ordered = (pins + base) if prepend else (base + pins)
    for kw in ordered:
        key = kw.lower()
        if key not in seen:
            seen.add(key)
            out.append(kw)
    return out

DEAD_FEED_URLS = {
    "https://islamweb.net/rss.xml",
    "https://news.google.com/rss/search?q=site:islamweb.net+when:7d&hl=ar&gl=EG&ceid=EG:ar",
    "https://dentonrc.com/search/?f=rss&t=article&c=news",
    "https://www.dentonrc.com/search/?f=rss&t=article&c=news&l=50",
    "https://www.nsf.gov/news/news_summ.xml",
    "https://www.dfwworld.org/rss.aspx",
    "https://un.org/rss.xml",
    "https://www.computer.org/cms/Computer.org/Marketing/tkde.rss",
    "https://www.computer.org/cms/Computer.org/Marketing/rss/tkde.xml",
    "https://www.nature.com/natcomputsci.rss",
    "https://www.nature.com/sdata.rss",
    "https://www.nature.com/srep.rss",
    "https://www.nature.com/nature.rss",
    "https://www.nature.com/natmachintell.rss",
    "https://www.nature.com/nbt.rss",
    "https://cacm.acm.org/feed/",
    "https://grants.nih.gov/grants/guide/newsfeed/fundingopps.xml",
    "https://www.rescue.org/rss.xml",
    "https://www.dallasnews.com/arc/outboundfeeds/rss/?outputType=xml",
    "https://www.aljazeera.com/xml/rss/all.xml",
    "https://new.nsf.gov/rss/news.xml",
    "https://www.nih.gov/news-events/news-releases?format=rss",
    "https://technews.acm.org/rss/technews.rss",
    "https://dentonrc.com/search/?f=rss&t=article&l=10&s=start_time&sd=desc",
}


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


_RAW_DISCOVERED_GEMINI_MODELS = None
_STICKY_GEMINI_MODEL_BY_TIER = {}
_LOGGED_TIER_MODELS = set()
_LOGGED_TIER_DISCOVERY = set()
_FAILED_GEMINI_MODELS = set()
_GEMINI_QUOTA_EXHAUSTED = False


def _is_fast_fail_strong_model(name: str) -> bool:
    nl = (name or "").lower()
    return any(tok in nl for tok in ("-pro", "neon"))


def _fetch_raw_gemini_text_models(api_key: str) -> list:
    global _RAW_DISCOVERED_GEMINI_MODELS
    if _RAW_DISCOVERED_GEMINI_MODELS is not None:
        return _RAW_DISCOVERED_GEMINI_MODELS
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
            if re.search(
                r"image|audio|tts|live|embedding|robotics|computer-use|imagen|veo|omni|"
                r"transcribe|lyria|nano-banana|antigravity|gemma|gemini-2\.5-flash|gemini-2\.5-pro",
                name,
                re.I,
            ):
                continue
            if "gemini" in name.lower():
                discovered.append(name)
    except Exception as e:
        print(f"[WARN] Could not list Gemini models ({e}); using fallback list.")
    if not discovered:
        discovered = [
            "gemini-4-helium",
            "gemini-3-flash-preview",
            "gemini-3.5-flash",
            "gemini-flash-latest",
            "gemini-3.5-flash-lite",
            "gemini-flash-lite-latest",
        ]
    _RAW_DISCOVERED_GEMINI_MODELS = discovered
    return discovered


def discover_gemini_models(api_key: str, tier: str = "bulk") -> list:
    """Auto-discover available text generateContent models ranked by tier ('strong' or 'bulk')."""
    raw = _fetch_raw_gemini_text_models(api_key)
    norm_tier = "strong" if str(tier or "").lower() == "strong" else "bulk"

    strong_priority = [
        "gemini-4-neon",
        "gemini-3.1-pro-preview",
        "gemini-pro-latest",
        "gemini-4-helium",
        "gemini-helium",
    ]
    full_flash_priority = [
        "gemini-3-flash-preview",
        "gemini-3.5-flash",
        "gemini-flash-latest",
    ]
    lite_priority = [
        "gemini-3.5-flash-lite",
        "gemini-flash-lite-latest",
        "gemini-3.1-flash-lite",
        "gemini-3.1-flash-lite-preview",
    ]

    def _ver_num(n: str) -> float:
        m = re.search(r"gemini-(\d+(?:\.\d+)?)", n.lower())
        return float(m.group(1)) if m else 0.0

    def _rank(n: str):
        nl = n.lower()
        if norm_tier == "strong":
            if nl in strong_priority:
                return (0, strong_priority.index(nl), 0.0, nl)
            if nl in full_flash_priority:
                return (1, full_flash_priority.index(nl), 0.0, nl)
            if "flash" in nl and "lite" not in nl and "exp" not in nl and "thinking" not in nl:
                return (2, 0, -_ver_num(nl), nl)
            if nl in lite_priority:
                return (3, lite_priority.index(nl), 0.0, nl)
            if "flash" in nl:
                return (4, 0, -_ver_num(nl), nl)
            return (5, 0, -_ver_num(nl), nl)
        else:
            if nl in full_flash_priority:
                return (0, full_flash_priority.index(nl), 0.0, nl)
            if "flash" in nl and "lite" not in nl and "exp" not in nl and "thinking" not in nl:
                return (1, 0, -_ver_num(nl), nl)
            if nl in lite_priority:
                return (2, lite_priority.index(nl), 0.0, nl)
            if "lite" in nl and "flash" in nl:
                return (3, 0, -_ver_num(nl), nl)
            return (4, 0, -_ver_num(nl), nl)

    if norm_tier == "bulk":
        # Keep bulk tier on Flash / Flash-Lite (do not waste Pro/Gemini-4 quota on bulk headline batches)
        pool = [m for m in raw if "flash" in m.lower()] or list(raw)
    else:
        pool = list(raw)

    ordered = sorted(dict.fromkeys(pool), key=_rank)
    if norm_tier not in _LOGGED_TIER_DISCOVERY:
        _LOGGED_TIER_DISCOVERY.add(norm_tier)
        print(f"[AI] Discovered Gemini models ({norm_tier}): {', '.join(ordered[:7])}")
    return ordered


def call_gemini_json(api_key: str, prompt: str, models=None, timeout: int = 25, tier: str = "bulk") -> dict:
    global _GEMINI_QUOTA_EXHAUSTED
    if _GEMINI_QUOTA_EXHAUSTED:
        raise RuntimeError("Gemini quota exhausted for this run (circuit breaker active)")
    norm_tier = "strong" if str(tier or "").lower() == "strong" else "bulk"
    if not models:
        candidates = [m for m in discover_gemini_models(api_key, tier=norm_tier) if m not in _FAILED_GEMINI_MODELS]
        if not candidates:
            _GEMINI_QUOTA_EXHAUSTED = True
            raise RuntimeError("All discovered Gemini models failed/rate-limited in this run")
        sticky = _STICKY_GEMINI_MODEL_BY_TIER.get(norm_tier)
        models = ([sticky] + [m for m in candidates if m != sticky]) if (sticky and sticky not in _FAILED_GEMINI_MODELS) else candidates
    req_timeout = min(timeout, 55) if norm_tier == "strong" else min(timeout, 35)
    last_err = None
    for mdl in models[:14]:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{mdl}:generateContent?key={urllib.parse.quote(api_key)}"
        payload = {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "maxOutputTokens": 8192,
            },
        }
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        for attempt in range(2):
            try:
                with urllib.request.urlopen(req, timeout=req_timeout) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                parts = ((data.get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
                non_thought = [p.get("text", "") for p in parts if isinstance(p, dict) and not p.get("thought") and p.get("text")]
                txt = "\n".join(non_thought).strip() if non_thought else "".join(p.get("text", "") for p in parts if isinstance(p, dict) and p.get("text")).strip()
                if not txt:
                    raise RuntimeError("Empty text in Gemini response parts")
                clean = re.sub(r"^\s*```(?:json)?\s*|\s*```\s*$", "", txt.strip())
                parsed = json.loads(clean)
                _STICKY_GEMINI_MODEL_BY_TIER[norm_tier] = mdl
                if (norm_tier, mdl) not in _LOGGED_TIER_MODELS:
                    _LOGGED_TIER_MODELS.add((norm_tier, mdl))
                    print(f"[AI] Active Gemini model ({norm_tier}): {mdl}")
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
                    raise RuntimeError(f"Gemini API call failed: {last_err}")
                if e.code == 503:
                    # Transient overload: retry same model once, do not permanently mark failed
                    if attempt == 0:
                        time.sleep(2.0)
                        continue
                    break
                if e.code == 429:
                    _FAILED_GEMINI_MODELS.add(mdl)
                    if not _is_fast_fail_strong_model(mdl):
                        time.sleep(2.0)
                    break
                if e.code == 404:
                    _FAILED_GEMINI_MODELS.add(mdl)
                    break
                break
            except Exception as e:
                last_err = RuntimeError(f"{mdl}: {e}")
                _FAILED_GEMINI_MODELS.add(mdl)
                break
    # Only trip the global circuit breaker when NO flash or flash-lite candidates remain
    remaining_bulk = [m for m in discover_gemini_models(api_key, tier="bulk") if m not in _FAILED_GEMINI_MODELS]
    if not remaining_bulk:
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
            topic_tag TEXT NOT NULL DEFAULT '',
            rank_score REAL NOT NULL DEFAULT 0,
            rank_position INTEGER NOT NULL DEFAULT 999,
            edition_date TEXT NOT NULL,
            dedupe_hash TEXT NOT NULL UNIQUE,
            created_at TEXT NOT NULL,
            FOREIGN KEY (source_id) REFERENCES newssources(id)
        )
    """)
    # Idempotent migrations for existing news_items tables
    existing_cols = {r[1] for r in cur.execute("PRAGMA table_info(news_items)").fetchall()}
    if "topic_tag" not in existing_cols:
        cur.execute("ALTER TABLE news_items ADD COLUMN topic_tag TEXT NOT NULL DEFAULT ''")
    if "rank_score" not in existing_cols:
        cur.execute("ALTER TABLE news_items ADD COLUMN rank_score REAL NOT NULL DEFAULT 0")
    if "rank_position" not in existing_cols:
        cur.execute("ALTER TABLE news_items ADD COLUMN rank_position INTEGER NOT NULL DEFAULT 999")
    cur.execute("""
        CREATE TABLE IF NOT EXISTS bookmark_feed_probes (
            domain TEXT PRIMARY KEY,
            sample_url TEXT NOT NULL DEFAULT '',
            sample_title TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'pending',
            feed_url TEXT NOT NULL DEFAULT '',
            feed_name TEXT NOT NULL DEFAULT '',
            scope_hint TEXT NOT NULL DEFAULT 'global',
            language TEXT NOT NULL DEFAULT 'en',
            probed_at TEXT NOT NULL
        )
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS news_main_story (
            edition_date TEXT PRIMARY KEY,
            headline TEXT NOT NULL,
            subheadline TEXT NOT NULL DEFAULT '',
            kicker TEXT NOT NULL DEFAULT 'Main Story',
            primary_category TEXT NOT NULL DEFAULT 'global',
            primary_topic TEXT NOT NULL DEFAULT '',
            lead_item_id INTEGER,
            lead_url TEXT NOT NULL DEFAULT '',
            lead_source TEXT NOT NULL DEFAULT '',
            published_at TEXT NOT NULL DEFAULT '',
            image_url TEXT NOT NULL DEFAULT '',
            image_caption TEXT NOT NULL DEFAULT '',
            image_credit TEXT NOT NULL DEFAULT '',
            long_brief TEXT NOT NULL DEFAULT '',
            why_it_matters TEXT NOT NULL DEFAULT '',
            key_takeaways_json TEXT NOT NULL DEFAULT '[]',
            story_arc_json TEXT NOT NULL DEFAULT '[]',
            related_links_json TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL
        )
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS news_agenda_brief (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            edition_date TEXT NOT NULL,
            subtitle TEXT NOT NULL,
            headline TEXT NOT NULL,
            priority TEXT NOT NULL DEFAULT 'normal',
            deadline TEXT NOT NULL DEFAULT '',
            comprehensive_summary TEXT NOT NULL DEFAULT '',
            action_steps_json TEXT NOT NULL DEFAULT '[]',
            web_context TEXT NOT NULL DEFAULT '',
            reference_links_json TEXT NOT NULL DEFAULT '[]',
            source_task_ids_json TEXT NOT NULL DEFAULT '[]',
            merged_count INTEGER NOT NULL DEFAULT 1,
            rank_position INTEGER NOT NULL DEFAULT 999,
            created_at TEXT NOT NULL
        )
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS news_hiking_feature (
            edition_date TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            location TEXT NOT NULL DEFAULT '',
            region TEXT NOT NULL DEFAULT '',
            trail_name TEXT NOT NULL DEFAULT '',
            summary TEXT NOT NULL DEFAULT '',
            photo_tip TEXT NOT NULL DEFAULT '',
            source_name TEXT NOT NULL DEFAULT '',
            source_url TEXT NOT NULL DEFAULT '',
            published_at TEXT NOT NULL DEFAULT '',
            image_url TEXT NOT NULL DEFAULT '',
            image_caption TEXT NOT NULL DEFAULT '',
            image_credit TEXT NOT NULL DEFAULT '',
            maps_query TEXT NOT NULL DEFAULT '',
            wiki_url TEXT NOT NULL DEFAULT '',
            related_hiking_json TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL
        )
    """)
    cur.execute("CREATE INDEX IF NOT EXISTS idx_news_items_edition_cat ON news_items(edition_date, category)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_news_items_edition_rank ON news_items(edition_date, category, rank_position)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_news_agenda_edition ON news_agenda_brief(edition_date, rank_position)")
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

    # 3. Bookmarks (ALL unique domains stratified for diversity)
    bm_rows = cur.execute(
        "SELECT title, url, subfolder, domain, ai_tags, category FROM portal_bookmarks"
    ).fetchall()
    domain_counts = Counter()
    domain_samples = {}
    bm_blob_parts = []
    for title, url, subfolder, domain, ai_tags, category in bm_rows:
        dom = (domain or "").strip().lower()
        if not dom and url:
            try:
                dom = urllib.parse.urlparse(url).netloc.lower()
            except Exception:
                dom = ""
        if ":" in dom:
            dom = dom.split(":", 1)[0]
        if dom.startswith("www."):
            dom = dom[4:]
        if dom and dom not in IGNORED_DOMAINS:
            domain_counts[dom] += 1
            if dom not in domain_samples and title:
                clean_t = re.sub(r"\s+", " ", str(title)).strip()[:65]
                cat_lbl = (subfolder or category or "").strip()
                domain_samples[dom] = f"{clean_t} ({dom}{' | ' + cat_lbl if cat_lbl and cat_lbl.lower() not in ('bookmarks', 'general', dom) else ''})"
        bm_blob_parts.append(f"{title or ''} {url or ''} {subfolder or ''} {ai_tags or ''}".lower())

    # Stratify: include every unique non-ignored domain (up to 260) ordered by diversity
    all_dom_keys = sorted(domain_samples.keys(), key=lambda d: (-domain_counts[d], d))
    stratified_lines = [domain_samples[d] for d in all_dom_keys[:260]]
    top_domains = [d for d, _ in domain_counts.most_common(60)]
    top_domain_lines = [f"{d} ({c})" for d, c in domain_counts.most_common(60)]

    corpus_text = "\n\n".join(filter(None, [
        "=== WEBSITE PAGES (NON-PORTAL) ===\n" + "\n".join(page_chunks)[:4000],
        "=== PORTFOLIO PROJECTS ===\n" + "\n".join(proj_lines)[:1800],
        "=== PUBLICATIONS ===\n" + "\n".join(pub_lines)[:1200] if pub_lines else "",
        "=== COURSES ===\n" + "\n".join(course_lines)[:800] if course_lines else "",
        "=== ALL TOP BOOKMARK DOMAINS (COUNT) ===\n" + ", ".join(top_domain_lines)[:2200],
        "=== DIVERSE STRATIFIED BOOKMARKS (ONE PER UNIQUE DOMAIN) ===\n" + " | ".join(stratified_lines)[:4800],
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
    def _ensure_pinned_on_profile(prof: dict) -> bool:
        changed = False
        new_rk = _merge_pinned_keywords(prof.get("research_keywords") or [], PINNED_RESEARCH_KEYWORDS, prepend=True)
        if new_rk != (prof.get("research_keywords") or []):
            prof["research_keywords"] = new_rk
            changed = True
        new_nk = _merge_pinned_keywords(prof.get("news_keywords") or [], PINNED_NEWS_KEYWORDS, prepend=True)
        if new_nk != (prof.get("news_keywords") or []):
            prof["news_keywords"] = new_nk
            changed = True
        return changed

    corpus = collect_corpus(conn)
    if not force and PROFILE_PATH.exists():
        try:
            existing = json.loads(PROFILE_PATH.read_text(encoding="utf-8"))
            if existing.get("corpus_hash") == corpus["corpus_hash"] and existing.get("generator") != "local_fallback":
                if _ensure_pinned_on_profile(existing):
                    PROFILE_PATH.write_text(json.dumps(existing, indent=2, ensure_ascii=False), encoding="utf-8")
                    print(f"[OK] Merged pinned keywords into existing {PROFILE_PATH.name}.")
                print(f"[OK] Existing {PROFILE_PATH.name} is up-to-date (hash {corpus['corpus_hash']}).")
                return existing
        except Exception:
            pass

    api_key = get_config_value("GEMINI_API_KEY")
    profile_body = None
    if api_key:
        prompt = f"""Analyze ALL of the following non-portal website pages, projects, publications, courses, and domain-stratified browser bookmarks ({corpus['bookmarks_parsed']} total across {len(corpus['top_domains'])}+ domains) for Dr. Islam Akef Ebeid.
Ensure genuine DIVERSITY: reflect NOT only his academic/CS/biomedical research, but ALSO the broader topics evidenced in his bookmarks (technology, industry, finance/investing, health/wellness, local Texas/Dallas-Denton & Egypt civic/news, higher education, humanitarian/global affairs, ethics, humanities, Islamic studies, culture, and travel).
Do NOT invent mandates or topics not evidenced by the website or bookmarks below.

Return ONLY a JSON object with this exact shape:
{{
  "semantic_summary": "4-5 concise sentences describing his academic, technical, business, civic, cultural, and personal interests across BOTH his website and diverse bookmarks.",
  "core_themes": [
    {{"topic": "Short Theme Name", "focus": "What matters to track", "search_query": "2-5 crisp keywords"}}
  ],
  "companies_and_orgs": ["15-25 real organizations, AI/cloud vendors, universities, publishers, financial/health/civic institutions evidenced in the bookmarks/site"],
  "bookmark_domains": ["10-16 broad industry, news, and life domains inferred across all bookmarks"],
  "research_keywords": ["8-10 academic literature search queries suitable for OpenAlex, Semantic Scholar, Europe PMC, Crossref, and DBLP"],
  "news_keywords": ["20-30 diverse high-signal keywords spanning research, tech, finance, health, higher ed, Texas/US, Egypt/MENA, and civic/cultural topics"],
  "suggested_rss_feeds": [
    {{"name": "Publication Name", "url": "https://...rss-or-atom-url", "scope_hint": "global|local_us|local_eg|science"}}
  ]
}}
REQUIREMENTS: Produce 8 to 12 diverse items in "core_themes" (do not collapse everything into just biomedical AI).

CORPUS:
{corpus['corpus_text']}"""
        try:
            print("[AI] Calling Gemini (strong tier) to generate global interest profile...")
            raw = call_gemini_json(api_key, prompt, timeout=55, tier="strong")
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
                    if _ensure_pinned_on_profile(existing):
                        PROFILE_PATH.write_text(json.dumps(existing, indent=2, ensure_ascii=False), encoding="utf-8")
                        print(f"[OK] Merged pinned keywords into preserved {PROFILE_PATH.name}.")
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
    _ensure_pinned_on_profile(out)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    PROFILE_PATH.write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"[OK] Wrote {PROFILE_PATH} (generator={out['generator']}, {len(out.get('research_keywords', []))} research queries)")
    return out


def _normalize_bookmark_domain(url: str, domain: str = "") -> str:
    dom = (domain or "").strip().lower()
    if not dom and url:
        try:
            dom = urllib.parse.urlparse(url).netloc.lower()
        except Exception:
            dom = ""
    if ":" in dom:
        dom = dom.split(":", 1)[0]
    if dom.startswith("www."):
        dom = dom[4:]
    return dom


def _is_utility_domain(dom: str) -> bool:
    if not dom or "." not in dom:
        return True
    if dom in IGNORED_DOMAINS or dom in UTILITY_NON_NEWS_DOMAINS:
        return True
    if UTILITY_HOST_REGEX.search(dom):
        return True
    for base in UTILITY_NON_NEWS_DOMAINS:
        if dom.endswith("." + base):
            return True
    return False


def _infer_scope_and_lang(dom: str, title: str = "", url: str = "") -> tuple:
    blob = f"{dom} {title} {url}".lower()
    if dom.endswith(".eg") or re.search(r"[\u0600-\u06FF]", title or "") or re.search(r"(ahram|akhbarelyom|youm7|almasry|masrawy|egypt)", dom):
        lang = "ar" if (dom.endswith(".eg") or re.search(r"[\u0600-\u06FF]", title or "")) else "en"
        return "local_eg", lang
    if re.search(r"(nature\.com|science\.org|cell\.com|springer|elsevier|sciencedirect|wiley|acm\.org|ieee\.org|arxiv|biorxiv|medrxiv|nih\.gov|nsf\.gov|ncbi|pubmed|frontiersin|plos|mdpi|taylor|tandfonline|sagepub|oup\.com|cambridge\.org|research|journal|university|\.edu$|amia\.org|aaai\.org|kdd\.org|asist\.org|mcbios|iscb)", dom):
        return "science", "en"
    if re.search(r"(dallas|denton|texas|austin|houston|tx\.gov|us\.gov|\.gov$|npr\.org|nytimes|wsj|washingtonpost|cnbc|bloomberg|techcrunch|theverge|wired|arstechnica|axios|politico|forbes)", dom):
        return "local_us", "en"
    return "global", "en"


def _fetch_head_bytes(url: str, timeout: int = 5, max_bytes: int = 131072) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": PROBE_USER_AGENT, "Accept": "text/html,application/rss+xml,application/atom+xml,application/xml,*/*"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read(max_bytes)
        return raw.decode("utf-8", errors="ignore")


def _looks_like_feed_xml(body: str) -> bool:
    if not body:
        return False
    head = body[:4000].lower()
    return ("<rss" in head or "<feed" in head or "<rdf:rdf" in head) and ("<item" in body.lower() or "<entry" in body.lower())


def _probe_single_bookmark_domain(item: dict) -> dict:
    dom = item["domain"]
    sample_url = item["sample_url"]
    sample_title = item["sample_title"]
    scope_hint, lang = _infer_scope_and_lang(dom, sample_title, sample_url)
    base = f"https://{dom}"
    discovered_feed = ""

    # 1. Inspect homepage (or sample URL) for <link rel="alternate" type="application/(rss|atom)+xml">
    try:
        html_txt = _fetch_head_bytes(base + "/", timeout=5)
        for m in re.finditer(r"<link\b[^>]*>", html_txt[:65536], re.I):
            tag = m.group(0)
            if re.search(r'type=["\']application/(rss|atom)\+xml["\']', tag, re.I):
                hm = re.search(r'href=["\']([^"\']+)["\']', tag, re.I)
                if hm:
                    cand = urllib.parse.urljoin(base + "/", html_lib.unescape(hm.group(1).strip()))
                    if cand.startswith("https://") or cand.startswith("http://"):
                        try:
                            fbody = _fetch_head_bytes(cand, timeout=5)
                            if _looks_like_feed_xml(fbody):
                                discovered_feed = cand
                                break
                        except Exception:
                            pass
    except Exception:
        pass

    # 2. Try common feed endpoints if HTML discovery didn't yield one
    if not discovered_feed:
        for path in ("/feed", "/rss.xml", "/atom.xml"):
            cand = base + path
            try:
                fbody = _fetch_head_bytes(cand, timeout=4)
                if _looks_like_feed_xml(fbody):
                    discovered_feed = cand
                    break
            except Exception:
                continue

    if discovered_feed and discovered_feed.strip() not in DEAD_FEED_URLS:
        clean_name = dom.split(".")[0].capitalize()
        if sample_title and 3 <= len(sample_title) <= 45 and not re.search(r"http|login|sign in", sample_title, re.I):
            clean_name = f"{dom} ({sample_title[:28]})"
        return {
            **item,
            "status": "native_rss",
            "feed_url": discovered_feed,
            "feed_name": clean_name,
            "scope_hint": scope_hint,
            "language": lang,
        }
    return {
        **item,
        "status": "needs_ai",
        "feed_url": "",
        "feed_name": "",
        "scope_hint": scope_hint,
        "language": lang,
    }


def discover_bookmark_news_sources(conn: sqlite3.Connection, api_key: str = "", rescan: bool = False) -> int:
    """
    Checks all unique domains across portal_bookmarks for native RSS/Atom feeds
    or news/publisher eligibility (via Gemini classification -> Google News site: RSS).
    Caches every probe result in bookmark_feed_probes so subsequent runs are instant.
    """
    ensure_news_tables(conn)
    cur = conn.cursor()
    now_iso = datetime.now().isoformat(timespec="seconds")

    bm_rows = cur.execute("SELECT title, url, domain, subfolder, category FROM portal_bookmarks").fetchall()
    by_domain = {}
    for title, url, domain, subfolder, category in bm_rows:
        dom = _normalize_bookmark_domain(url or "", domain or "")
        if not dom:
            continue
        if dom not in by_domain:
            by_domain[dom] = {
                "domain": dom,
                "sample_url": str(url or "").strip(),
                "sample_title": re.sub(r"\s+", " ", str(title or "")).strip()[:100],
            }

    existing_probes = {}
    if not rescan:
        for r in cur.execute("SELECT domain, status, feed_url, feed_name, scope_hint, language FROM bookmark_feed_probes").fetchall():
            existing_probes[r[0]] = r

    to_probe = []
    cached_upserts = []
    for dom, info in sorted(by_domain.items()):
        if not rescan and dom in existing_probes:
            continue
        if _is_utility_domain(dom):
            cached_upserts.append((dom, info["sample_url"], info["sample_title"], "non_news", "", "", "global", "en", now_iso))
            continue
        matched_cat = None
        for match_sub, cname, cfeed, cscope, clang in BOOKMARK_FEED_CATALOG:
            if match_sub in dom or match_sub in info["sample_url"].lower():
                matched_cat = (cname, cfeed, cscope, clang)
                break
        if matched_cat:
            cached_upserts.append((dom, info["sample_url"], info["sample_title"], "native_rss", matched_cat[1], matched_cat[0], matched_cat[2], matched_cat[3], now_iso))
            continue
        to_probe.append(info)

    if to_probe:
        print(f"[INFO] Probing {len(to_probe)} unprobed bookmark domains for RSS/Atom news feeds...")
        probed_results = []
        with concurrent.futures.ThreadPoolExecutor(max_workers=12) as ex:
            for res in ex.map(_probe_single_bookmark_domain, to_probe):
                probed_results.append(res)

        needs_ai = []
        for r in probed_results:
            if r["status"] == "native_rss":
                cached_upserts.append((r["domain"], r["sample_url"], r["sample_title"], "native_rss", r["feed_url"], r["feed_name"], r["scope_hint"], r["language"], now_iso))
            else:
                needs_ai.append(r)

        # Batch-classify remaining domains with Gemini (up to 50 per call)
        ai_verdicts = {}
        if api_key and needs_ai:
            for start in range(0, len(needs_ai), 50):
                chunk = needs_ai[start : start + 50]
                compact = [
                    {"domain": c["domain"], "sample_title": c["sample_title"][:70], "sample_url": c["sample_url"][:90]}
                    for c in chunk
                ]
                prompt = (
                    "Evaluate each bookmarked domain and decide whether it is a news outlet, magazine, "
                    "tech/AI/industry blog, scholarly journal, university news hub, research institute, "
                    "research/funding agency, medical center, think tank, or civic/cultural/faith publisher "
                    "that regularly publishes timely news or articles worth tracking in a personal Morning News briefing.\n"
                    "Exclude login portals, web apps, software tools, shopping sites, personal drives, "
                    "static documentation, package registries, banks, insurance portals, utilities, and personal profile pages.\n"
                    'Return ONLY JSON: {"domains":[{"domain":"...","is_news":true,"name":"Clean Name","scope_hint":"global|regional|local_us|local_eg|tech|health|faith|culture|science","language":"en|ar"}]}\n\n'
                    f"DOMAINS:\n{json.dumps(compact, ensure_ascii=False)}"
                )
                try:
                    resp = call_gemini_json(api_key, prompt, timeout=22)
                    for row in resp.get("domains") or []:
                        if isinstance(row, dict) and row.get("domain"):
                            ai_verdicts[str(row["domain"]).strip().lower()] = row
                except Exception as e:
                    print(f"[WARN] Bookmark domain AI classification skipped/fallback: {e}")
                    break

        for r in needs_ai:
            dom = r["domain"]
            v = ai_verdicts.get(dom)
            if v and v.get("is_news"):
                sc = str(v.get("scope_hint") or r["scope_hint"]).strip()
                if sc not in {"global", "regional", "local_us", "local_eg", "tech", "health", "faith", "culture", "science"}:
                    sc = r["scope_hint"]
                lg = "ar" if (str(v.get("language") or r["language"]).strip().lower() == "ar" or sc == "local_eg") else "en"
                if lg == "ar":
                    gurl = f"https://news.google.com/rss/search?q=site:{urllib.parse.quote(dom)}+when:7d&hl=ar&gl=EG&ceid=EG:ar"
                else:
                    gurl = f"https://news.google.com/rss/search?q=site:{urllib.parse.quote(dom)}+when:7d&hl=en-US&gl=US&ceid=US:en"
                fname = str(v.get("name") or dom).strip()
                cached_upserts.append((dom, r["sample_url"], r["sample_title"], "gnews_site", gurl, fname, sc, lg, now_iso))
            else:
                cached_upserts.append((dom, r["sample_url"], r["sample_title"], "non_news", "", "", r["scope_hint"], r["language"], now_iso))

    if cached_upserts:
        cur.executemany(
            """
            INSERT INTO bookmark_feed_probes
                (domain, sample_url, sample_title, status, feed_url, feed_name, scope_hint, language, probed_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(domain) DO UPDATE SET
                sample_url = excluded.sample_url,
                sample_title = excluded.sample_title,
                status = excluded.status,
                feed_url = excluded.feed_url,
                feed_name = excluded.feed_name,
                scope_hint = excluded.scope_hint,
                language = excluded.language,
                probed_at = excluded.probed_at
            """,
            cached_upserts,
        )
        conn.commit()

    # Sync ALL non-non_news discovered feeds into newssources (insert or re-enable)
    inserted = 0
    discovered = cur.execute(
        "SELECT domain, feed_url, feed_name, scope_hint, language, status FROM bookmark_feed_probes WHERE status != 'non_news' AND feed_url != ''"
    ).fetchall()
    for dom, furl, fname, sc, lg, st in discovered:
        fu = furl.strip()
        if fu in DEAD_FEED_URLS:
            continue
        label = (fname or dom).strip()
        cur.execute(
            """
            INSERT INTO newssources
                (name, url, source_type, scope_hint, query_keywords, language, origin, enabled, created_at)
            VALUES (?, ?, 'rss', ?, '', ?, 'bookmark_discovered', 1, ?)
            ON CONFLICT(url, query_keywords) DO UPDATE SET
                enabled = 1
            """,
            (label, fu, sc or "global", lg or "en", now_iso),
        )
        if cur.rowcount > 0:
            inserted += 1
    conn.commit()
    counts = dict(cur.execute("SELECT status, COUNT(*) FROM bookmark_feed_probes GROUP BY status").fetchall())
    print(f"[OK] Bookmark feed probes: {sum(counts.values())} domains ({counts.get('native_rss', 0)} native RSS, {counts.get('gnews_site', 0)} Google News site feeds, {counts.get('non_news', 0)} non-news; +{inserted} new in newssources)")
    return inserted


def seed_newssources(conn: sqlite3.Connection, profile: dict, bookmarks_blob: str, rescan_bookmarks: bool = False) -> int:
    ensure_news_tables(conn)
    cur = conn.cursor()
    now_iso = datetime.now().isoformat(timespec="seconds")
    inserted = 0

    def add_source(name, url, source_type, scope_hint, query_keywords="", language="en", origin="seed"):
        nonlocal inserted
        if not name or not url:
            return
        if url.strip() in DEAD_FEED_URLS:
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

    # 1. Core world, US, Egypt Arabic, faith, culture, and science RSS feeds
    for name, url, stype, scope, lang, origin in CORE_SEED_FEEDS:
        add_source(name, url, stype, scope, "", lang, origin)

    # Re-scope existing bookmark-discovered faith & culture sources out of global/local_us
    faith_domains = (
        "muslimcentral.com", "isna.net", "icna.org", "unitymuslims.net",
        "mansfieldmasjid.org", "muslimspace.org", "atxmuslims.com", "mcssaustin.org",
    )
    for dom in faith_domains:
        cur.execute("UPDATE newssources SET scope_hint = 'faith' WHERE url LIKE ? AND scope_hint != 'faith'", (f"%{dom}%",))
    culture_domains = (
        "poetryfoundation.org", "thrushpoetryjournal.com", "pushkin.fm",
        "arthousedallas.com", "dma.org",
    )
    for dom in culture_domains:
        cur.execute("UPDATE newssources SET scope_hint = 'culture' WHERE url LIKE ? AND scope_hint != 'culture'", (f"%{dom}%",))

    # Re-scope existing tech, health, regional (US/MENA), and arXiv feeds cleanly
    for dom in ("techcrunch.com", "microsoft.com", "intel.com", "jetbrains.com"):
        cur.execute("UPDATE newssources SET scope_hint = 'tech' WHERE url LIKE ? AND scope_hint != 'tech'", (f"%{dom}%",))
    for dom in ("23andme.com", "methodisthealthsystem"):
        cur.execute("UPDATE newssources SET scope_hint = 'health' WHERE url LIKE ? AND scope_hint != 'health'", (f"%{dom}%",))
    for dom in ("npr.org", "cnbc.com", "fbi.gov", "dhs.gov", "state.gov", "pbs.org"):
        cur.execute("UPDATE newssources SET scope_hint = 'regional' WHERE url LIKE ? AND scope_hint != 'regional'", (f"%{dom}%",))
    cur.execute("UPDATE newssources SET scope_hint = 'science' WHERE url LIKE '%arxiv.org%' AND scope_hint != 'science'")

    # Completely remove known broken/duplicate/superseded feed URLs (preserving historical news_items)
    if DEAD_FEED_URLS:
        placeholders = ",".join("?" for _ in DEAD_FEED_URLS)
        cur.execute(
            f"UPDATE news_items SET source_id = NULL WHERE source_id IN (SELECT id FROM newssources WHERE url IN ({placeholders}))",
            tuple(DEAD_FEED_URLS),
        )
        cur.execute(
            f"DELETE FROM newssources WHERE url IN ({placeholders})",
            tuple(DEAD_FEED_URLS),
        )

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
        if fscope not in {"global", "regional", "local_us", "local_eg", "tech", "health", "faith", "culture", "science"}:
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
    active_kws = [k for k in r_keywords[:6] if k]
    for api_name, api_url, scope in api_specs:
        for kw in active_kws:
            add_source(f"{api_name}: {kw}", api_url, "api_query", scope, kw, "en", "profile_query")

    # Remove stale accumulated api_query rows (preserving historical news_items) so only active 6 keywords x 5 APIs (30) remain
    if active_kws:
        kw_placeholders = ",".join("?" for _ in active_kws)
        active_api_urls = tuple(u for _, u, _ in api_specs)
        url_placeholders = ",".join("?" for _ in active_api_urls)
        cur.execute(
            f"""
            UPDATE news_items SET source_id = NULL
            WHERE source_id IN (
                SELECT id FROM newssources
                WHERE source_type = 'api_query'
                  AND (query_keywords NOT IN ({kw_placeholders}) OR url NOT IN ({url_placeholders}))
            )
            """,
            tuple(active_kws) + active_api_urls,
        )
        cur.execute(
            f"""
            DELETE FROM newssources
            WHERE source_type = 'api_query'
              AND (query_keywords NOT IN ({kw_placeholders}) OR url NOT IN ({url_placeholders}))
            """,
            tuple(active_kws) + active_api_urls,
        )
        cur.execute(
            f"""
            UPDATE newssources
            SET enabled = 1
            WHERE source_type = 'api_query'
              AND query_keywords IN ({kw_placeholders})
              AND url IN ({url_placeholders})
            """,
            tuple(active_kws) + active_api_urls,
        )

    # 5. Probe ALL bookmark domains for native RSS/Atom or publisher news feeds
    api_key = get_config_value("GEMINI_API_KEY")
    inserted += discover_bookmark_news_sources(conn, api_key=api_key, rescan=rescan_bookmarks)

    # 6. Email inbox source
    add_source(
        "Gmail Inbox (islam.akef@gmail.com)",
        "gmail://islam.akef@gmail.com",
        "email_inbox",
        "personal_admin",
        "",
        "en",
        "email",
    )

    # 7. Remove any remaining legacy disabled rows (preserving news_items) and ensure ALL remaining rows are enabled
    cur.execute("UPDATE news_items SET source_id = NULL WHERE source_id IN (SELECT id FROM newssources WHERE enabled = 0)")
    cur.execute("DELETE FROM newssources WHERE enabled = 0")
    cur.execute("UPDATE newssources SET enabled = 1")

    conn.commit()
    total = cur.execute("SELECT COUNT(*) FROM newssources").fetchone()[0]
    print(f"[OK] Seeded newssources (+{inserted} new, {total} total)")
    return inserted


def main():
    parser = argparse.ArgumentParser(description="Build data/interest_profile.json and seed newssources in content.db")
    parser.add_argument("--force", action="store_true", help="Force regenerate interest_profile.json even if corpus hash matches")
    parser.add_argument("--rescan-bookmarks", action="store_true", help="Re-probe all bookmark domains for news/RSS feeds")
    args = parser.parse_args()

    if not DB_PATH.exists():
        print(f"[ERROR] Database not found: {DB_PATH}", file=sys.stderr)
        sys.exit(1)

    conn = sqlite3.connect(str(DB_PATH), timeout=30)
    try:
        ensure_news_tables(conn)
        corpus = collect_corpus(conn)
        profile = generate_interest_profile(conn, force=args.force)
        seed_newssources(conn, profile, corpus["bookmarks_blob"], rescan_bookmarks=args.rescan_bookmarks)
    finally:
        conn.close()


if __name__ == "__main__":
    main()
