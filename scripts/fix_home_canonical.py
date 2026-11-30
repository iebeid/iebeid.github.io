#!/usr/bin/env python3
"""
Align SQLite `data/content.db` with the canonical root homepage (`https://iebeid.github.io/`):
  1. Updates `navigation_menu` (`nav_key = 'home'`) `rel_path` -> '' (root `/`).
  2. Removes duplicate `<link rel="canonical">` tags from `pages.head_html` on `home` and `index`,
     and fixes the UTF-8 Arabic alternateName in `home`'s ProfilePage JSON-LD.
  3. Updates legacy internal links to `home/home.html` across `page_sections` to point to root `/`.
"""

import re
import sqlite3
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = REPO_ROOT / "data" / "content.db"


def main():
    if not DB_PATH.exists():
        raise SystemExit(f"[ERROR] SQLite DB not found: {DB_PATH}")

    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()

    # 1. Update Home nav item to point to root (`/`) instead of `pages/home/home.html`
    cur.execute("UPDATE navigation_menu SET rel_path = '' WHERE nav_key = 'home'")
    print(f"[OK] Updated navigation_menu home rel_path (rows={cur.rowcount})")

    # 2. Clean duplicate <link rel="canonical"> in `pages.head_html` for `home` and `index`,
    #    and fix mojibake Arabic alternateName in `home` JSON-LD.
    canonical_re = re.compile(r'<link\s+rel=["\']canonical["\'][^>]*>\s*', re.I)
    for slug in ("home", "index"):
        row = cur.execute("SELECT head_html FROM pages WHERE slug = ?", (slug,)).fetchone()
        if not row:
            continue
        head_html = row[0]
        cleaned = canonical_re.sub("", head_html or "").strip()
        cleaned = cleaned.replace("Ø¥Ø³Ù„Ø§Ù… Ø¹Ø§Ø·Ù  Ø¹Ø¨ÙŠØ¯", "إسلام عاطف عبيد")
        cleaned = cleaned.replace("Ø¥Ø³Ù„Ø§Ù… Ø¹Ø§Ø·Ù\x81 Ø¹Ø¨ÙŠØ¯", "إسلام عاطف عبيد")
        cur.execute("UPDATE pages SET head_html = ? WHERE slug = ?", (cleaned, slug))
        print(f"[OK] Cleaned head_html for page '{slug}'")

    # 3. Point internal links from `pages/*/home.html` to root (`../../` or `../../../`)
    replacements = [
        ('href="../../home/home.html"', 'href="../../../"'),
        ('href="../home/home.html"', 'href="../../"'),
        ("href='../../home/home.html'", "href='../../../'"),
        ("href='../home/home.html'", "href='../../'"),
        ('href="pages/home/home.html"', 'href="./"'),
    ]
    rows = cur.execute("SELECT id, page_slug, section_key, content_html FROM page_sections WHERE content_html LIKE '%home.html%'").fetchall()
    updated_sections = 0
    for sid, pslug, skey, html in rows:
        new_html = html
        for old, new in replacements:
            new_html = new_html.replace(old, new)
        if new_html != html:
            cur.execute("UPDATE page_sections SET content_html = ? WHERE id = ?", (new_html, sid))
            updated_sections += 1
            print(f"[OK] Updated home link in {pslug}.{skey}")

    conn.commit()
    conn.close()
    print(f"[SUCCESS] Canonical root homepage alignment complete ({updated_sections} sections updated).")


if __name__ == "__main__":
    main()
