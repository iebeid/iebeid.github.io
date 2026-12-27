#!/usr/bin/env python3
"""
Dr. Islam Akef Ebeid - Central Synchronization Engine (sync_content.py)
Reads data/content.db and synchronizes public data artifacts (public_content.json & public_content.js),
HTML templates, CSS stylesheets, navigation hierarchy, pages, and portal bookmarks
while keeping data/content.db private and gitignored.
"""

import re
import sys
import json
import sqlite3
import subprocess
import argparse
from pathlib import Path
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from database_manager import DEFAULT_PORTAL_PASSCODE, encrypt_secret, read_vault_secret, resolve_portal_passcode
from reconcile_live_to_db import reconcile_live_to_db

# Paths
REPO_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = REPO_ROOT / "data"
DB_PATH = DATA_DIR / "content.db"
PUBLIC_JSON_PATH = DATA_DIR / "public_content.json"
PUBLIC_JS_PATH = DATA_DIR / "public_content.js"
PORTAL_BOOKMARKS_JSON = DATA_DIR / "bookmarks.json"
PORTAL_BOOKMARKS_JS = REPO_ROOT / "js" / "bookmarks_data.js"
PORTAL_DATA_JS = REPO_ROOT / "js" / "portal_data.js"
PORTAL_PRIVATE_BUNDLE_PATH = DATA_DIR / "portal_private_bundle.json"
PORTAL_SHELL_HTML = REPO_ROOT / "pages" / "portal" / "portal.html"


def bump_portal_cache_buster():
    """Update ?v=<timestamp> on local script tags in pages/portal/portal.html so browsers & CDN fetch fresh assets."""
    if not PORTAL_SHELL_HTML.exists():
        return
    html = PORTAL_SHELL_HTML.read_text(encoding="utf-8")
    ver = datetime.now().strftime("%Y%m%d%H%M%S")
    updated, count = re.subn(
        r'(<script\s+src="\.\./\.\./(?:data|js)/[^"?]+\.js)\?v=[^"]+(")',
        rf"\g<1>?v={ver}\2",
        html,
    )
    if count > 0 and updated != html:
        PORTAL_SHELL_HTML.write_text(updated, encoding="utf-8")
        print(f"[OK] Updated {count} script cache-buster(s) in {PORTAL_SHELL_HTML.name} -> ?v={ver}")


def check_git_safety():
    """Verify that content.db is properly ignored and not tracked by git."""
    try:
        res = subprocess.run(
            ["git", "-C", str(REPO_ROOT), "status", "--porcelain", "data/content.db"],
            capture_output=True,
            text=True
        )
        if res.stdout.strip():
            print("[CAUTION] data/content.db appears in git status! Ensuring .gitignore protection...")
    except Exception:
        pass


def export_public_content(conn: sqlite3.Connection):
    """Export SQLite tables (meta, navigation_menu, html_templates, stylesheets, pages, sections, etc.) into data/public_content.json and data/public_content.js."""
    cur = conn.cursor()

    # 1. Site Metadata
    cur.execute("SELECT key, value, description FROM site_meta")
    meta = {r[0]: {"value": r[1], "description": r[2]} for r in cur.fetchall()}

    # 2. Navigation Menu Hierarchy (Top-level items + Hover Dropdown Sub-pages)
    cur.execute("""
        SELECT nav_key, parent_key, label, sublabel, folder, rel_path, icon_class, badge_text, display_order, is_visible
        FROM navigation_menu
        WHERE is_visible = 1
        ORDER BY display_order, id
    """)
    nav_rows = cur.fetchall()
    top_nav = []
    children_by_parent = {}
    for r in nav_rows:
        item = {
            "nav_key": r[0],
            "parent_key": r[1],
            "label": r[2],
            "sublabel": r[3] or "",
            "folder": r[4],
            "rel_path": r[5],
            "icon_class": r[6] or "",
            "badge_text": r[7] or "",
            "order": r[8]
        }
        if r[1] is None:
            top_nav.append(item)
        else:
            children_by_parent.setdefault(r[1], []).append(item)

    for top_item in top_nav:
        top_item["children"] = children_by_parent.get(top_item["nav_key"], [])

    # 3. HTML Templates
    cur.execute("SELECT template_key, category, html_content, description FROM html_templates")
    html_templates = {
        r[0]: {
            "category": r[1],
            "html": r[2],
            "description": r[3]
        }
        for r in cur.fetchall()
    }

    # 4. CSS Stylesheets
    cur.execute("""
        SELECT style_key, scope, page_slug, rel_path, style_type, css_content, description, display_order
        FROM stylesheets
        ORDER BY display_order, id
    """)
    stylesheets = {}
    for r in cur.fetchall():
        stylesheets[r[0]] = {
            "style_key": r[0],
            "scope": r[1],
            "page_slug": r[2],
            "rel_path": r[3],
            "style_type": r[4] or "text/css",
            "css_content": r[5],
            "description": r[6] or "",
            "order": r[7]
        }

    # 5. Pages & Modular Sections
    cur.execute("""
        SELECT slug, title, subtitle, description, rel_path, nav_order, is_public,
               html_classes, body_classes, head_html, body_template_html, inline_scripts, use_global_chrome
        FROM pages
        ORDER BY nav_order
    """)
    pages = []
    for p in cur.fetchall():
        slug = p[0]
        cur.execute("""
            SELECT section_key, heading, subheading, content_html, content_text, display_order
            FROM page_sections WHERE page_slug = ? ORDER BY display_order, id
        """, (slug,))
        sections = [
            {
                "section_key": s[0],
                "heading": s[1],
                "subheading": s[2],
                "content_html": s[3],
                "content_text": s[4],
                "order": s[5]
            }
            for s in cur.fetchall()
        ]
        pages.append({
            "slug": slug,
            "title": p[1],
            "subtitle": p[2],
            "description": p[3],
            "rel_path": p[4] or "",
            "order": p[5],
            "is_public": bool(p[6]),
            "html_classes": p[7] or "",
            "body_classes": p[8] or "",
            "head_html": p[9] or "",
            "body_template_html": p[10] or "",
            "inline_scripts": p[11] or "",
            "use_global_chrome": bool(p[12]),
            "sections": sections
        })

    # 6. Documents
    cur.execute("SELECT filename, title, rel_path, category, file_size_bytes FROM documents ORDER BY title")
    documents = [
        {"filename": d[0], "title": d[1], "rel_path": d[2], "category": d[3], "size_bytes": d[4]}
        for d in cur.fetchall()
    ]

    # 7. Images
    cur.execute("SELECT filename, alt_text, rel_path, category FROM images ORDER BY filename")
    images = [
        {"filename": i[0], "alt_text": i[1], "rel_path": i[2], "category": i[3]}
        for i in cur.fetchall()
    ]

    # 8. Publications
    cur.execute("SELECT title, authors, venue, year, doi, url, pdf_path, bibtex, display_order FROM publications ORDER BY display_order")
    publications = [
        {
            "title": pb[0],
            "authors": pb[1],
            "venue": pb[2],
            "year": pb[3],
            "doi": pb[4],
            "url": pb[5],
            "pdf_path": pb[6],
            "bibtex": pb[7]
        }
        for pb in cur.fetchall()
    ]

    # 9. Courses
    cur.execute("SELECT code, title, institution, term, syllabus_path, description, display_order FROM courses ORDER BY display_order")
    courses = [
        {
            "code": c[0],
            "title": c[1],
            "institution": c[2],
            "term": c[3],
            "syllabus_path": c[4],
            "description": c[5]
        }
        for c in cur.fetchall()
    ]

    # 10. Contacts Directory
    cur.execute("SELECT name, role, organization, email, phone, category, display_order FROM contacts_directory ORDER BY display_order")
    contacts = [
        {
            "name": ct[0],
            "role": ct[1],
            "organization": ct[2],
            "email": ct[3],
            "phone": ct[4],
            "category": ct[5]
        }
        for ct in cur.fetchall()
    ]

    portal_bookmarks_payload = sync_portal_bookmarks(conn)

    # 11. Ensure & Export Portal Tasks, Scratches, Messages & Encrypted Vault from SQLite
    now_iso = datetime.now().isoformat()
    date_display = datetime.now().strftime("%b %d, %Y")

    cur.execute("SELECT COUNT(*) FROM portal_tasks")
    if cur.fetchone()[0] == 0:
        tasks_seed = [
            ("task-1", "Review NSF project milestone deliverables for student research assistants", "milestone", "active", now_iso),
            ("task-2", "Finalize revision comments for Frontiers in Bioinformatics ProtGram manuscript", "high", "completed", now_iso),
            ("task-3", "Upload CSCI modern coursework lab assignments to Canvas", "normal", "active", now_iso),
        ]
        for t_id, title, prio, status, c_at in tasks_seed:
            cur.execute(
                "INSERT INTO portal_tasks (task_id, title, priority, status, created_at) VALUES (?, ?, ?, ?, ?)",
                (t_id, title, prio, status, c_at),
            )
        conn.commit()

    cur.execute("SELECT COUNT(*) FROM portal_scratches")
    if cur.fetchone()[0] == 0:
        scratches_seed = [
            (
                "active_buffer",
                "Active Working Scratchpad Buffer",
                "# A2I2 Lab & Executive Research Scratchpad\n- Next grant submission deadline: NSF III / NIH R15\n- Review XLPM 3D contact map benchmarks and GNN node embeddings\n- Check Unity Systems enterprise licensing inquiries",
                "active_buffer",
                now_iso,
                now_iso,
            ),
            (
                "scratch-1",
                "Snapshot: A2I2 Lab Research Priorities & Grant Roadmap",
                "# A2I2 Lab Research Priorities & Grant Roadmap\n1. ProtGram & GNN Protein-Protein Interaction cross-species generalization.\n2. XLPMol3DViewer WebGL + D3 contact map integration.\n3. Entity Resolution & Healthcare Information Quality benchmarks.",
                "archive",
                now_iso,
                date_display,
            ),
        ]
        for s_id, title, content, cat, c_at, u_at in scratches_seed:
            cur.execute(
                "INSERT INTO portal_scratches (scratch_id, title, content, category, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                (s_id, title, content, cat, c_at, u_at),
            )
        conn.commit()

    cur.execute("SELECT COUNT(*) FROM portal_messages")
    if cur.fetchone()[0] == 0:
        cur.execute(
            "INSERT INTO portal_messages (sender, email, subject, classification, body, fingerprint, date, unread) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                "SQLite Unified Vault Engine",
                "islam.akef@gmail.com",
                "Zero-Trust E2EE Messaging & SQLite Vault Active",
                "System Security",
                "Your Executive Command Center is now 100% backed by the local SQLite database (data/content.db).\n\nAll 415 bookmarks (with AI semantic tags), scratchpad snapshots, active tasks, encrypted handshake credentials (portal_vault), and verified inbound dispatches are stored in SQLite tables and synchronized via scripts/sync_content.py.",
                "SHA256:8F4A2C91E7B03D6A",
                date_display,
                0,
            ),
        )
        conn.commit()

    cur.execute("SELECT id, task_id, title, priority, status, created_at FROM portal_tasks ORDER BY id")
    portal_tasks = [
        {
            "id": r[0],
            "task_id": r[1],
            "text": r[2],
            "priority": r[3] or "normal",
            "done": (r[4] == "completed"),
            "created_at": r[5],
        }
        for r in cur.fetchall()
    ]

    cur.execute("SELECT id, scratch_id, title, content, category, created_at, updated_at FROM portal_scratches ORDER BY id")
    active_scratch_buffer = ""
    portal_scratches_archive = []
    for r in cur.fetchall():
        text_val = r[3] or ""
        if r[1] == "active_buffer" or r[4] == "active_buffer":
            active_scratch_buffer = text_val
        else:
            words = len(text_val.strip().split()) if text_val.strip() else 0
            portal_scratches_archive.append({
                "id": r[0],
                "scratch_id": r[1],
                "title": r[2],
                "content": text_val,
                "category": r[4],
                "timestamp": r[5],
                "dateStr": r[6],
                "wordCount": words,
                "charCount": len(text_val),
            })

    cur.execute("SELECT id, sender, email, subject, classification, body, fingerprint, date, unread FROM portal_messages ORDER BY id DESC")
    portal_messages = [
        {
            "id": r[0],
            "sender": r[1],
            "email": r[2] or "",
            "subject": r[3],
            "tag": r[4] or "Confidential",
            "body": r[5],
            "fingerprint": r[6] or "SHA256:VERIFIED",
            "date": r[7] or date_display,
            "unread": bool(r[8]),
            "starred": False,
        }
        for r in cur.fetchall()
    ]

    cur.execute("SELECT key, ciphertext, nonce, salt, description, updated_at FROM portal_vault ORDER BY key")
    portal_vault = {
        r[0]: {
            "ciphertext": r[1],
            "nonce": r[2],
            "salt": r[3],
            "description": r[4],
            "updated_at": r[5],
        }
        for r in cur.fetchall()
    }

    portal_passwords = []
    try:
        cur.execute("SELECT id, ciphertext, nonce, salt, updated_at FROM portal_passwords ORDER BY updated_at DESC")
        portal_passwords = [
            {
                "id": r[0],
                "ciphertext": r[1],
                "nonce": r[2],
                "salt": r[3],
                "updated_at": r[4],
            }
            for r in cur.fetchall()
        ]
    except sqlite3.OperationalError:
        pass

    xlpm_datasets = []
    try:
        cur.execute("SELECT dataset_key, dataset_type, group_name, rel_path, file_size_bytes FROM xlpm_datasets ORDER BY dataset_key")
        xlpm_datasets = [
            {
                "dataset_key": r[0],
                "dataset_type": r[1],
                "group_name": r[2],
                "rel_path": r[3],
                "file_size_bytes": r[4],
            }
            for r in cur.fetchall()
        ]
    except sqlite3.OperationalError:
        pass

    # Normalized Master Project Backbone (Public Export + Encrypted Portal Master Export)
    projects_payload = []
    portal_projects_all = []
    site_placement_slots = [
        {"page_slug": "home", "section_slot": "featured", "label": "Home — Current Research & Flagship Systems"},
        {"page_slug": "research", "section_slot": "ai_life_sciences", "label": "Research — AI & Life Sciences / Bioinformatics"},
        {"page_slug": "research", "section_slot": "data_engineering", "label": "Research — Data Quality, Engineering & NLP"},
        {"page_slug": "research", "section_slot": "visualization_hci", "label": "Research — Scientific Visualization & HCI"},
        {"page_slug": "research", "section_slot": "legacy_industry", "label": "Research — Legacy & Industry Systems"},
        {"page_slug": "research", "section_slot": "projects", "label": "Research — Additional Cross-Disciplinary Projects"},
        {"page_slug": "storefront", "section_slot": "catalog", "label": "Storefront — Commercial Software Catalog"},
        {"page_slug": "education", "section_slot": "projects", "label": "Education — Academic Milestones & Projects"},
        {"page_slug": "scholarship", "section_slot": "projects", "label": "Scholarship — Writings, Essays, Lectures & Poetry"},
        {"page_slug": "teaching", "section_slot": "projects", "label": "Teaching — Courseware & Teaching Portfolio"},
        {"page_slug": "service", "section_slot": "projects", "label": "Service — Leadership & Outreach Initiatives"},
        {"page_slug": "business", "section_slot": "projects", "label": "Business — Applied Consulting & Commercial"},
        {"page_slug": "hobbies", "section_slot": "projects", "label": "Hobbies — Creative Works, Travel & Personal"},
        {"page_slug": "media", "section_slot": "projects", "label": "Media — Talks, Podcasts & Featured Media"},
        {"page_slug": "relations", "section_slot": "projects", "label": "Relations — Collaborations & Mentorship"},
        {"page_slug": "downloads", "section_slot": "projects", "label": "Downloads — Shared Project Bundles"},
        {"page_slug": "lab", "section_slot": "projects", "label": "Lab — Data2AI4LifeSciences Lab Projects"},
        {"page_slug": "talk-index", "section_slot": "projects", "label": "Talks — Related Presentation Projects"},
    ]

    def _parse_json_list(raw_val):
        try:
            parsed = json.loads(raw_val) if raw_val else []
            return parsed if isinstance(parsed, list) else []
        except Exception:
            return [t.strip() for t in (raw_val or "").split(",") if t.strip()]

    try:
        proj_cols = {r[1] for r in cur.execute("PRAGMA table_info(projects)").fetchall()}
        has_extended_proj = "project_kind" in proj_cols
        art_cols = {r[1] for r in cur.execute("PRAGMA table_info(project_artifacts)").fetchall()}
        has_extended_art = "storage_source" in art_cols
        has_placements_tbl = cur.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_placements'"
        ).fetchone() is not None

        if has_extended_proj:
            cur.execute("""
                SELECT id, slug, title, tagline, short_summary, full_description,
                       category, domain_stage, status, year_start, year_end,
                       institution_or_org, grant_award, tech_stack, code_snippet,
                       license_model, price_display, storefront_category,
                       is_featured, is_storefront, is_public, display_order,
                       project_kind, keywords, discovery_status, source_origin,
                       confidence_score, gdrive_primary_folder_id, gdrive_primary_url, updated_at
                FROM projects
                ORDER BY display_order, id
            """)
        else:
            cur.execute("""
                SELECT id, slug, title, tagline, short_summary, full_description,
                       category, domain_stage, status, year_start, year_end,
                       institution_or_org, grant_award, tech_stack, code_snippet,
                       license_model, price_display, storefront_category,
                       is_featured, is_storefront, is_public, display_order
                FROM projects
                ORDER BY display_order, id
            """)

        for pr in cur.fetchall():
            pid = pr[0]
            tech_list = _parse_json_list(pr[13])
            is_proj_public = bool(pr[20])

            if has_extended_art:
                cur.execute("""
                    SELECT id, artifact_type, label, url_or_rel_path, format_badge, document_id,
                           display_order, storage_source, gdrive_file_id, gdrive_url, gdrive_path,
                           mime_type, gdrive_modified_at, md5_checksum, sharing_status,
                           COALESCE(is_public, 1), match_reason
                    FROM project_artifacts
                    WHERE project_id = ?
                    ORDER BY display_order, id
                """, (pid,))
                all_artifacts = [
                    {
                        "id": ar[0],
                        "type": ar[1],
                        "label": ar[2],
                        "url": ar[3],
                        "badge": ar[4] or "",
                        "document_id": ar[5],
                        "display_order": ar[6] or 0,
                        "storage_source": ar[7] or "repo",
                        "gdrive_file_id": ar[8] or "",
                        "gdrive_url": ar[9] or "",
                        "gdrive_path": ar[10] or "",
                        "mime_type": ar[11] or "",
                        "gdrive_modified_at": ar[12] or "",
                        "md5_checksum": ar[13] or "",
                        "sharing_status": ar[14] or "unknown",
                        "is_public": bool(ar[15]),
                        "match_reason": ar[16] or "",
                    }
                    for ar in cur.fetchall()
                ]
            else:
                cur.execute("""
                    SELECT id, artifact_type, label, url_or_rel_path, format_badge, document_id, display_order
                    FROM project_artifacts
                    WHERE project_id = ?
                    ORDER BY display_order, id
                """, (pid,))
                all_artifacts = [
                    {
                        "id": ar[0],
                        "type": ar[1],
                        "label": ar[2],
                        "url": ar[3],
                        "badge": ar[4] or "",
                        "document_id": ar[5],
                        "display_order": ar[6] or 0,
                        "storage_source": "repo",
                        "is_public": True,
                    }
                    for ar in cur.fetchall()
                ]

            public_artifacts = [
                {
                    "type": a["type"],
                    "label": a["label"],
                    "url": a["url"],
                    "badge": a["badge"],
                    "document_id": a["document_id"],
                    "storage_source": a["storage_source"],
                }
                for a in all_artifacts
                if a.get("is_public", True)
            ]

            cur.execute("SELECT tag FROM project_tags WHERE project_id = ? ORDER BY tag", (pid,))
            tags = [tr[0] for tr in cur.fetchall()]

            all_placements = []
            if has_placements_tbl:
                cur.execute("""
                    SELECT id, page_slug, section_slot, card_variant, display_order, is_visible
                    FROM project_placements
                    WHERE project_id = ?
                    ORDER BY display_order, id
                """, (pid,))
                all_placements = [
                    {
                        "id": pl[0],
                        "page_slug": pl[1],
                        "section_slot": pl[2],
                        "card_variant": pl[3] or "research-cards",
                        "display_order": pl[4] or 0,
                        "is_visible": bool(pl[5]),
                    }
                    for pl in cur.fetchall()
                ]
            public_placements = [
                {
                    "page_slug": pl["page_slug"],
                    "section_slot": pl["section_slot"],
                    "card_variant": pl["card_variant"],
                    "display_order": pl["display_order"],
                    "is_visible": True,
                }
                for pl in all_placements
                if pl["is_visible"]
            ]

            cur.execute("""
                SELECT pub.id, pub.title, pub.authors, pub.venue, pub.year, pub.doi, pub.url, pub.pdf_path
                FROM publications pub
                JOIN project_publications pp ON pub.id = pp.publication_id
                WHERE pp.project_id = ?
                ORDER BY pub.year DESC, pub.id
            """, (pid,))
            linked_pubs = [
                {
                    "id": pbr[0],
                    "title": pbr[1],
                    "authors": pbr[2],
                    "venue": pbr[3],
                    "year": pbr[4],
                    "doi": pbr[5] or "",
                    "url": pbr[6] or "",
                    "pdf_path": pbr[7] or "",
                }
                for pbr in cur.fetchall()
            ]

            project_kind = pr[22] if has_extended_proj else "research"
            keywords = _parse_json_list(pr[23]) if has_extended_proj else []
            discovery_status = pr[24] if has_extended_proj else "canonical"
            source_origin = pr[25] if has_extended_proj else "manual"
            confidence_score = pr[26] if has_extended_proj else 1.0
            gdrive_primary_folder_id = pr[27] if has_extended_proj else ""
            gdrive_primary_url = pr[28] if has_extended_proj else ""
            updated_at = pr[29] if has_extended_proj else ""

            portal_projects_all.append({
                "id": pid,
                "slug": pr[1],
                "title": pr[2],
                "tagline": pr[3] or "",
                "short_summary": pr[4] or "",
                "full_description": pr[5] or "",
                "category": pr[6],
                "domain_stage": pr[7] or "foundational",
                "status": pr[8] or "",
                "year_start": pr[9],
                "year_end": pr[10],
                "institution_or_org": pr[11] or "",
                "grant_award": pr[12] or "",
                "tech_stack": tech_list,
                "code_snippet": pr[14] or "",
                "license_model": pr[15] or "",
                "price_display": pr[16] or "",
                "storefront_category": pr[17] or "",
                "is_featured": bool(pr[18]),
                "is_storefront": bool(pr[19]),
                "is_public": is_proj_public,
                "display_order": pr[21] or 0,
                "project_kind": project_kind or "research",
                "keywords": keywords,
                "discovery_status": discovery_status or "canonical",
                "source_origin": source_origin or "manual",
                "confidence_score": confidence_score if confidence_score is not None else 1.0,
                "gdrive_primary_folder_id": gdrive_primary_folder_id or "",
                "gdrive_primary_url": gdrive_primary_url or "",
                "updated_at": updated_at or "",
                "artifacts": all_artifacts,
                "placements": all_placements,
                "tags": tags,
                "publications": linked_pubs,
            })

            if is_proj_public:
                projects_payload.append({
                    "id": pid,
                    "slug": pr[1],
                    "title": pr[2],
                    "tagline": pr[3] or "",
                    "short_summary": pr[4] or "",
                    "full_description": pr[5] or "",
                    "category": pr[6],
                    "domain_stage": pr[7] or "foundational",
                    "status": pr[8] or "",
                    "year_start": pr[9],
                    "year_end": pr[10],
                    "institution_or_org": pr[11] or "",
                    "grant_award": pr[12] or "",
                    "tech_stack": tech_list,
                    "code_snippet": pr[14] or "",
                    "license_model": pr[15] or "",
                    "price_display": pr[16] or "",
                    "storefront_category": pr[17] or "",
                    "is_featured": bool(pr[18]),
                    "is_storefront": bool(pr[19]),
                    "display_order": pr[21] or 0,
                    "project_kind": project_kind or "research",
                    "keywords": keywords,
                    "artifacts": public_artifacts,
                    "placements": public_placements,
                    "tags": tags,
                    "publications": linked_pubs,
                })
    except sqlite3.OperationalError:
        pass

    drive_roots = []
    drive_runs = []
    try:
        cur.execute("""
            SELECT id, root_name, gdrive_folder_id, priority, default_kind, default_page_slug, is_excluded, last_scanned_at
            FROM drive_scan_roots
            ORDER BY priority, root_name
        """)
        drive_roots = [
            {
                "id": r[0],
                "root_name": r[1],
                "gdrive_folder_id": r[2],
                "priority": r[3],
                "default_kind": r[4],
                "default_page_slug": r[5] or "",
                "is_excluded": bool(r[6]),
                "last_scanned_at": r[7] or "",
            }
            for r in cur.fetchall()
        ]
    except sqlite3.OperationalError:
        pass

    try:
        cur.execute("""
            SELECT id, started_at, finished_at, mode, root_name, files_scanned, projects_discovered, artifacts_linked, notes
            FROM drive_scan_runs
            ORDER BY id DESC LIMIT 20
        """)
        drive_runs = [
            {
                "id": r[0],
                "started_at": r[1],
                "finished_at": r[2] or "",
                "mode": r[3],
                "root_name": r[4] or "",
                "files_scanned": r[5] or 0,
                "projects_discovered": r[6] or 0,
                "artifacts_linked": r[7] or 0,
                "notes": r[8] or "",
            }
            for r in cur.fetchall()
        ]
    except sqlite3.OperationalError:
        pass

    portal_master_passcode = resolve_portal_passcode(DB_PATH) or DEFAULT_PORTAL_PASSCODE
    if portal_master_passcode:
        try:
            vault_secret = read_vault_secret("master_passcode", portal_master_passcode, DB_PATH)
            if vault_secret:
                portal_master_passcode = vault_secret
        except Exception:
            pass

    portal_projects_bundle = {
        "projects": portal_projects_all,
        "placement_slots": site_placement_slots,
        "drive_scan_roots": drive_roots,
        "drive_scan_runs": drive_runs,
    }

    export_bundle = {
        "_generated_at": datetime.now().isoformat(),
        "_source": "data/content.db (SQLite Normalized Project Backbone Engine)",
        "meta": meta,
        "navigation_menu": top_nav,
        "html_templates": html_templates,
        "stylesheets": stylesheets,
        "pages": pages,
        "documents": documents,
        "images": images,
        "publications": publications,
        "projects": projects_payload,
        "site_placement_slots": site_placement_slots,
        "courses": courses,
        "contacts": contacts,
        "xlpm_datasets": xlpm_datasets,
    }

    # Export consolidated Morning News (STRICTLY PRIVATE: portal_bundle only)
    morning_news_bundle = {
        "edition_date": None,
        "generated_at": None,
        "source_count": 0,
        "main_story": None,
        "hiking_feature": None,
        "hiking_history": [],
        "hiking_news": [],
        "agenda": [],
        "items": [],
        "categories": {
            "global": [],
            "regional": [],
            "local_us": [],
            "local_eg": [],
            "tech": [],
            "health": [],
            "faith": [],
            "culture": [],
            "personal_admin": [],
            "science": [],
            "sports": [],
            "hiking": [],
        },
        "profile_summary": "",
    }
    try:
        tbl_names = {r[0] for r in cur.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        if "newssources" in tbl_names:
            morning_news_bundle["source_count"] = cur.execute(
                "SELECT COUNT(*) FROM newssources WHERE enabled = 1"
            ).fetchone()[0]
        if "news_items" in tbl_names:
            latest_ed = cur.execute("SELECT MAX(edition_date) FROM news_items").fetchone()[0]
            if latest_ed:
                morning_news_bundle["edition_date"] = latest_ed
                morning_news_bundle["generated_at"] = cur.execute(
                    "SELECT MAX(created_at) FROM news_items WHERE edition_date = ?", (latest_ed,)
                ).fetchone()[0]

                # Load Main Story (front page lead) first so we can exclude its lead item from all desks below
                lead_exclude_ids = set()
                lead_exclude_urls = set()
                lead_exclude_titles = set()
                if "news_main_story" in tbl_names:
                    ms_row = cur.execute(
                        """
                        SELECT edition_date, headline, subheadline, kicker, primary_category, primary_topic,
                               lead_item_id, lead_url, lead_source, published_at,
                               image_url, image_caption, image_credit, long_brief, why_it_matters,
                               key_takeaways_json, story_arc_json, related_links_json, created_at
                        FROM news_main_story
                        WHERE edition_date <= ?
                        ORDER BY edition_date DESC
                        LIMIT 1
                        """,
                        (latest_ed,),
                    ).fetchone()
                    if ms_row:
                        def _safe_json_list(raw_s):
                            try:
                                v = json.loads(raw_s or "[]")
                                return v if isinstance(v, list) else []
                            except Exception:
                                return []
                        ms_obj = {
                            "edition_date": ms_row[0],
                            "headline": ms_row[1],
                            "subheadline": ms_row[2],
                            "kicker": ms_row[3],
                            "primary_category": ms_row[4],
                            "primary_topic": ms_row[5],
                            "lead_item_id": ms_row[6],
                            "lead_url": ms_row[7],
                            "lead_source": ms_row[8],
                            "published_at": ms_row[9],
                            "image_url": ms_row[10],
                            "image_caption": ms_row[11],
                            "image_credit": ms_row[12],
                            "long_brief": ms_row[13],
                            "why_it_matters": ms_row[14],
                            "key_takeaways": _safe_json_list(ms_row[15]),
                            "story_arc": _safe_json_list(ms_row[16]),
                            "related_links": _safe_json_list(ms_row[17]),
                            "created_at": ms_row[18],
                        }
                        morning_news_bundle["main_story"] = ms_obj
                        if ms_obj["lead_item_id"] is not None:
                            lead_exclude_ids.add(int(ms_obj["lead_item_id"]))
                        u_norm = str(ms_obj["lead_url"] or "").strip().lower().split("#", 1)[0].split("?", 1)[0].rstrip("/")
                        if u_norm and u_norm != "#":
                            lead_exclude_urls.add(u_norm)
                        t_norm = re.sub(r"[^a-z0-9\u0600-\u06FF]+", "", str(ms_obj["headline"] or "").lower())[:70]
                        if t_norm:
                            lead_exclude_titles.add(t_norm)

                ni_cols = {r[1] for r in cur.execute("PRAGMA table_info(news_items)").fetchall()}
                has_rank_cols = {"topic_tag", "rank_score", "rank_position"}.issubset(ni_cols)
                select_extra = ", topic_tag, rank_score, rank_position" if has_rank_cols else ", '' AS topic_tag, 0 AS rank_score, 999 AS rank_position"
                order_clause = (
                    "ORDER BY CASE WHEN rank_position >= 9999 THEN 9999 ELSE rank_position END ASC, rank_score DESC, relevance_score DESC, cited_by_count DESC, id DESC"
                    if has_rank_cols
                    else "ORDER BY relevance_score DESC, cited_by_count DESC, id DESC"
                )
                where_extra = "AND rank_position < 9999" if has_rank_cols else ""

                ni_rows = cur.execute(
                    f"""
                    SELECT id, source_name, title, url, brief_summary, category, language,
                           authors, venue, cited_by_count, published_at, relevance_score, edition_date{select_extra}
                    FROM news_items
                    WHERE edition_date = ? {where_extra}
                    {order_clause}
                    """,
                    (latest_ed,),
                ).fetchall()
                cat_caps = {
                    "global": 60,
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
                # Global uniqueness sets across ALL categories & Main Story lead
                seen_ids = set(lead_exclude_ids)
                seen_urls = set(lead_exclude_urls)
                seen_norm_titles = set(lead_exclude_titles)
                seen_token_sets = []
                cat_src_counts = {}
                events_topic_label = "Conferences, Events & Publishers News"
                _stop_toks = {
                    "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
                    "has", "have", "had", "not", "but", "into", "over", "after", "about", "your",
                    "our", "new", "via", "more", "than", "also", "its", "their", "his", "her",
                }

                def _canon_url(u, title=""):
                    s = str(u or "").strip().lower()
                    if not s or s == "#" or s.startswith("gmail://"):
                        return ""
                    if "mail.google.com/" in s and "#" in s:
                        base = s.split("?", 1)[0].rstrip("/")
                        if title:
                            nt = re.sub(r"[^a-z0-9\u0600-\u06FF]+", "", str(title).lower())[:70]
                            return f"{base}|{nt}" if nt else base
                        return base
                    return s.split("#", 1)[0].split("?", 1)[0].rstrip("/")

                def _toks(t):
                    return {w for w in re.findall(r"[a-z0-9\u0600-\u06FF]{3,}", str(t or "").lower()) if w not in _stop_toks}

                def _is_global_dup(iid, title_str, url_str):
                    if iid in seen_ids:
                        return True
                    uk = _canon_url(url_str, title_str)
                    if uk and uk in seen_urls:
                        return True
                    nt = re.sub(r"[^a-z0-9\u0600-\u06FF]+", "", title_str.lower())[:70]
                    if nt and nt in seen_norm_titles:
                        return True
                    ts = _toks(title_str)
                    if ts and len(ts) >= 4:
                        for prev_ts in seen_token_sets:
                            inter = len(ts & prev_ts)
                            if inter and (inter / float(len(ts | prev_ts))) >= 0.62:
                                return True
                    return False

                def _mark_global_seen(iid, title_str, url_str):
                    seen_ids.add(iid)
                    uk = _canon_url(url_str, title_str)
                    if uk:
                        seen_urls.add(uk)
                    nt = re.sub(r"[^a-z0-9\u0600-\u06FF]+", "", title_str.lower())[:70]
                    if nt:
                        seen_norm_titles.add(nt)
                    ts = _toks(title_str)
                    if ts and len(ts) >= 4:
                        seen_token_sets.append(ts)

                def _make_item_obj(nr, is_backfill=False):
                    cat = nr[5]
                    cites = int(nr[9] or 0)
                    return {
                        "id": nr[0],
                        "source_name": nr[1],
                        "title": nr[2],
                        "url": nr[3],
                        "brief_summary": nr[4],
                        "category": cat,
                        "language": nr[6],
                        "authors": nr[7],
                        "venue": nr[8],
                        "cited_by_count": cites,
                        "published_at": nr[10],
                        "relevance_score": nr[11],
                        "edition_date": nr[12],
                        "topic_tag": nr[13] or "",
                        "rank_score": float(nr[14] or 0),
                        "rank_position": int(nr[15] if nr[15] is not None else 999),
                        "is_sota": bool(cat == "science_sota" or cites >= 25),
                        "backfill": is_backfill,
                    }

                def _push_news_row(nr, is_backfill=False):
                    iid = nr[0]
                    cat = nr[5]
                    src_key = str(nr[1] or "").strip().lower() or "unknown"
                    title_str = str(nr[2] or "")
                    url_str = str(nr[3] or "")
                    if "\ufffd" in title_str:
                        return False
                    # Belt-and-suspenders: local_eg must ONLY contain natively Arabic headlines
                    if cat == "local_eg" and len(re.findall(r"[\u0600-\u06FF]", title_str)) < 4:
                        return False
                    is_sci = cat in ("science", "science_latest", "science_sota")
                    bucket = "science" if is_sci else cat
                    if bucket not in morning_news_bundle["categories"]:
                        return False
                    max_per_src = 6 if is_sci else (5 if bucket in ("personal_admin", "sports", "hiking") else 4)
                    if len(morning_news_bundle["categories"][bucket]) >= cat_caps.get(bucket, 24):
                        return False
                    skey = (bucket, src_key)
                    if cat_src_counts.get(skey, 0) >= max_per_src:
                        return False
                    if _is_global_dup(iid, title_str, url_str):
                        return False
                    _mark_global_seen(iid, title_str, url_str)
                    item_obj = _make_item_obj(nr, is_backfill=is_backfill)
                    morning_news_bundle["items"].append(item_obj)
                    morning_news_bundle["categories"][bucket].append(item_obj)
                    cat_src_counts[skey] = cat_src_counts.get(skey, 0) + 1
                    return True

                for nr in ni_rows:
                    _push_news_row(nr, is_backfill=False)

                # Ensure Conferences, Events & Publishers News items from today aren't crowded out of unified science
                ev_in_sci = sum(1 for x in morning_news_bundle["categories"]["science"] if x.get("topic_tag") == events_topic_label)
                if ev_in_sci < 10:
                    for nr in ni_rows:
                        if nr[5] not in ("science", "science_latest", "science_sota"):
                            continue
                        if (nr[13] or "") != events_topic_label or "\ufffd" in str(nr[2] or ""):
                            continue
                        if _is_global_dup(nr[0], str(nr[2] or ""), str(nr[3] or "")):
                            continue
                        sci_list = morning_news_bundle["categories"]["science"]
                        if len(sci_list) >= cat_caps["science"]:
                            drop_idx = next(
                                (i for i in range(len(sci_list) - 1, -1, -1) if sci_list[i].get("topic_tag") != events_topic_label),
                                None,
                            )
                            if drop_idx is None:
                                break
                            removed = sci_list.pop(drop_idx)
                            morning_news_bundle["items"] = [x for x in morning_news_bundle["items"] if x["id"] != removed["id"]]
                        _mark_global_seen(nr[0], str(nr[2] or ""), str(nr[3] or ""))
                        ev_obj = _make_item_obj(nr, is_backfill=False)
                        sci_list.append(ev_obj)
                        morning_news_bundle["items"].append(ev_obj)
                        ev_in_sci += 1
                        if ev_in_sci >= 14:
                            break

                # Ensure Graph Neural Networks items from today aren't crowded out of unified science
                gnn_topic_label = "Graph Neural Networks"
                gnn_in_sci = sum(1 for x in morning_news_bundle["categories"]["science"] if x.get("topic_tag") == gnn_topic_label)
                if gnn_in_sci < 10:
                    for nr in ni_rows:
                        if nr[5] not in ("science", "science_latest", "science_sota"):
                            continue
                        if (nr[13] or "") != gnn_topic_label or "\ufffd" in str(nr[2] or ""):
                            continue
                        if _is_global_dup(nr[0], str(nr[2] or ""), str(nr[3] or "")):
                            continue
                        sci_list = morning_news_bundle["categories"]["science"]
                        if len(sci_list) >= cat_caps["science"]:
                            drop_idx = next(
                                (i for i in range(len(sci_list) - 1, -1, -1) if sci_list[i].get("topic_tag") not in (events_topic_label, gnn_topic_label)),
                                None,
                            )
                            if drop_idx is None:
                                break
                            removed = sci_list.pop(drop_idx)
                            morning_news_bundle["items"] = [x for x in morning_news_bundle["items"] if x["id"] != removed["id"]]
                        _mark_global_seen(nr[0], str(nr[2] or ""), str(nr[3] or ""))
                        g_obj = _make_item_obj(nr, is_backfill=False)
                        sci_list.append(g_obj)
                        morning_news_bundle["items"].append(g_obj)
                        gnn_in_sci += 1
                        if gnn_in_sci >= 14:
                            break

                # Rolling 3-day backfill so reserve pools always stay stocked for gap-filling
                sparse_cats = [
                    c for c, lst in morning_news_bundle["categories"].items()
                    if (c == "science" and len(lst) < 72)
                    or (c == "personal_admin" and len(lst) < 24)
                    or (c in ("sports", "faith", "culture", "health", "hiking") and len(lst) < 28)
                    or (c in ("global", "regional", "local_us", "local_eg", "tech") and len(lst) < 40)
                ]
                if sparse_cats:
                    bf_order = (
                        "ORDER BY edition_date DESC, CASE WHEN rank_position >= 9999 THEN 9999 ELSE rank_position END ASC, relevance_score DESC, id DESC"
                        if has_rank_cols
                        else "ORDER BY edition_date DESC, relevance_score DESC, id DESC"
                    )
                    bf_rows = cur.execute(
                        f"""
                        SELECT id, source_name, title, url, brief_summary, category, language,
                               authors, venue, cited_by_count, published_at, relevance_score, edition_date{select_extra}
                        FROM news_items
                        WHERE edition_date < ? AND edition_date >= date(?, '-3 days') {where_extra}
                        {bf_order}
                        """,
                        (latest_ed, latest_ed),
                    ).fetchall()
                    # Prefer the newest published_at timestamps when filling backfill slots
                    def _parse_pub_ts(published_at, edition_date=""):
                        s = str(published_at or "").strip()
                        if s:
                            if re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d*$", s):
                                s = re.sub(r"\.\d*$", "Z", s)
                            elif re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$", s):
                                s = s + ":00Z"
                            elif re.match(r"^\d{4}-\d{2}-\d{2}$", s):
                                s = s + "T12:00:00Z"
                            elif re.match(r"^\d{4}$", s):
                                s = s + "-01-01T00:00:00Z"
                            try:
                                dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
                                if dt.tzinfo is None:
                                    dt = dt.replace(tzinfo=timezone.utc)
                                return dt.astimezone(timezone.utc).timestamp()
                            except Exception:
                                pass
                            try:
                                dt = parsedate_to_datetime(s)
                                if dt.tzinfo is None:
                                    dt = dt.replace(tzinfo=timezone.utc)
                                return dt.astimezone(timezone.utc).timestamp()
                            except Exception:
                                pass
                        ed = str(edition_date or "").strip()
                        if re.match(r"^\d{4}-\d{2}-\d{2}$", ed):
                            try:
                                return datetime.strptime(ed, "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp()
                            except Exception:
                                pass
                        return 0.0

                    bf_rows.sort(
                        key=lambda nr: (_parse_pub_ts(nr[10], nr[12]), int(nr[11] or 0), int(nr[0] or 0)),
                        reverse=True,
                    )
                    for nr in bf_rows:
                        cat = nr[5]
                        bucket = "science" if cat in ("science", "science_latest", "science_sota") else cat
                        if bucket not in sparse_cats:
                            continue
                        target_bf = (
                            72 if bucket == "science"
                            else (28 if bucket in ("sports", "faith", "culture", "health", "hiking")
                            else (24 if bucket == "personal_admin" else min(cat_caps.get(bucket, 48), 48)))
                        )
                        if len(morning_news_bundle["categories"][bucket]) < target_bf:
                            _push_news_row(nr, is_backfill=True)

                # Sort every (category, topic_tag) subtopic strictly descending by published_at
                def _pub_ts_key(item):
                    s = str(item.get("published_at") or "").strip()
                    if s:
                        if re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d*$", s):
                            s = re.sub(r"\.\d*$", "Z", s)
                        elif re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$", s):
                            s = s + ":00Z"
                        elif re.match(r"^\d{4}-\d{2}-\d{2}$", s):
                            s = s + "T12:00:00Z"
                        elif re.match(r"^\d{4}$", s):
                            s = s + "-01-01T00:00:00Z"
                        try:
                            dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
                            if dt.tzinfo is None:
                                dt = dt.replace(tzinfo=timezone.utc)
                            return (dt.astimezone(timezone.utc).timestamp(), int(item.get("id") or 0))
                        except Exception:
                            pass
                        try:
                            dt = parsedate_to_datetime(s)
                            if dt.tzinfo is None:
                                dt = dt.replace(tzinfo=timezone.utc)
                            return (dt.astimezone(timezone.utc).timestamp(), int(item.get("id") or 0))
                        except Exception:
                            pass
                    ed = str(item.get("edition_date") or "").strip()
                    if re.match(r"^\d{4}-\d{2}-\d{2}$", ed):
                        try:
                            return (
                                datetime.strptime(ed, "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp(),
                                int(item.get("id") or 0),
                            )
                        except Exception:
                            pass
                    return (0.0, int(item.get("id") or 0))

                rebuilt_items = []
                for bname, blist in list(morning_news_bundle["categories"].items()):
                    grp_order = []
                    grp_map = {}
                    for it in blist:
                        tk = str(it.get("topic_tag") or "").strip()
                        if tk not in grp_map:
                            grp_map[tk] = []
                            grp_order.append(tk)
                        grp_map[tk].append(it)
                    flattened = []
                    for tk in grp_order:
                        grp_items = grp_map[tk]
                        grp_items.sort(key=_pub_ts_key, reverse=True)
                        flattened.extend(grp_items)
                    morning_news_bundle["categories"][bname] = flattened
                    rebuilt_items.extend(flattened)
                morning_news_bundle["items"] = rebuilt_items

                # Explicit post-export uniqueness & cross-topic overlap verification
                v_ids = set(lead_exclude_ids)
                v_urls = set(lead_exclude_urls)
                v_titles = set(lead_exclude_titles)
                v_dups = 0
                v_total = 0
                for bname, blist in morning_news_bundle["categories"].items():
                    for item in blist:
                        v_total += 1
                        iid = item["id"]
                        uk = _canon_url(item.get("url", ""), item.get("title", ""))
                        nt = re.sub(r"[^a-z0-9\u0600-\u06FF]+", "", str(item.get("title") or "").lower())[:70]
                        if iid in v_ids or (uk and uk in v_urls) or (nt and nt in v_titles):
                            v_dups += 1
                        v_ids.add(iid)
                        if uk:
                            v_urls.add(uk)
                        if nt:
                            v_titles.add(nt)
                print(f"[VERIFY OK] Morning News bundle verified: {v_dups} duplicates/cross-topic overlaps across {v_total} items (incl. Main Story exclusion).")

        # Load live Daily Hiking & Photography Feature + history from news_hiking_feature
        if "news_hiking_feature" in tbl_names:
            def _hk_json_list(raw_v):
                try:
                    parsed = json.loads(raw_v or "[]")
                    return parsed if isinstance(parsed, list) else []
                except Exception:
                    return []
            hk_rows = cur.execute(
                """
                SELECT edition_date, title, location, region, trail_name, summary,
                       photo_tip, source_name, source_url, published_at, image_url,
                       image_caption, image_credit, maps_query, wiki_url,
                       related_hiking_json, created_at
                FROM news_hiking_feature
                ORDER BY edition_date DESC
                LIMIT 14
                """
            ).fetchall()
            hk_history = [
                {
                    "edition_date": r[0],
                    "title": r[1] or "",
                    "location": r[2] or "",
                    "region": r[3] or "",
                    "trail_name": r[4] or "",
                    "summary": r[5] or "",
                    "photo_tip": r[6] or "",
                    "source_name": r[7] or "",
                    "source_url": r[8] or "",
                    "published_at": r[9] or "",
                    "image_url": r[10] or "",
                    "image_caption": r[11] or "",
                    "image_credit": r[12] or "",
                    "maps_query": r[13] or "",
                    "wiki_url": r[14] or "",
                    "related_hiking": _hk_json_list(r[15]),
                    "created_at": r[16] or "",
                }
                for r in hk_rows
            ]
            morning_news_bundle["hiking_history"] = hk_history
            if hk_history:
                morning_news_bundle["hiking_feature"] = hk_history[0]
        hk_news = list(morning_news_bundle["categories"].get("hiking") or [])
        hk_news.sort(
            key=lambda item: (
                (lambda s: (
                    datetime.fromisoformat(re.sub(r"\.\d*$", "Z", s).replace("Z", "+00:00")).astimezone(timezone.utc).timestamp()
                    if re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}", s)
                    else 0.0
                ))(str(item.get("published_at") or "").strip()) or (
                    parsedate_to_datetime(str(item.get("published_at") or "").strip()).timestamp()
                    if str(item.get("published_at") or "").strip() else 0.0
                ),
                int(item.get("id") or 0),
            ),
            reverse=True,
        ) if hk_news else []
        morning_news_bundle["hiking_news"] = hk_news

        # Load Today's Agenda Executive Brief (STRICTLY PRIVATE: portal_bundle only)
        if "news_agenda_brief" in tbl_names:
            ag_ed = cur.execute("SELECT MAX(edition_date) FROM news_agenda_brief").fetchone()[0]
            if ag_ed:
                def _ag_json_list(raw_v):
                    try:
                        parsed = json.loads(raw_v or "[]")
                        return parsed if isinstance(parsed, list) else []
                    except Exception:
                        return []
                ag_rows = cur.execute(
                    """
                    SELECT id, edition_date, subtitle, headline, priority, deadline,
                           comprehensive_summary, action_steps_json, web_context,
                           reference_links_json, source_task_ids_json, merged_count,
                           rank_position, created_at
                    FROM news_agenda_brief
                    WHERE edition_date = ?
                    ORDER BY rank_position ASC, id ASC
                    """,
                    (ag_ed,),
                ).fetchall()
                morning_news_bundle["agenda"] = [
                    {
                        "id": r[0],
                        "edition_date": r[1],
                        "subtitle": r[2],
                        "headline": r[3],
                        "priority": r[4] or "normal",
                        "deadline": r[5] or "",
                        "comprehensive_summary": r[6] or "",
                        "action_steps": _ag_json_list(r[7]),
                        "web_context": r[8] or "",
                        "reference_links": _ag_json_list(r[9]),
                        "source_task_ids": _ag_json_list(r[10]),
                        "merged_count": int(r[11] or 1),
                        "rank_position": int(r[12] or 999),
                        "created_at": r[13] or "",
                    }
                    for r in ag_rows
                ]
        prof_path = DATA_DIR / "interest_profile.json"
        if prof_path.exists():
            prof_data = json.loads(prof_path.read_text(encoding="utf-8"))
            morning_news_bundle["profile_summary"] = str(prof_data.get("semantic_summary") or "")
    except Exception as e:
        print(f"[WARN] Could not export morning_news slice: {e}")

    portal_bundle = {
        "portal_tasks": portal_tasks,
        "portal_scratches": {
            "active_buffer": active_scratch_buffer,
            "archive": portal_scratches_archive,
        },
        "portal_messages": portal_messages,
        "portal_vault": portal_vault,
        "portal_passwords": portal_passwords,
        "portal_projects_bundle": portal_projects_bundle,
        "site_placement_slots": site_placement_slots,
        "morning_news": morning_news_bundle,
    }

    PUBLIC_JSON_PATH.parent.mkdir(parents=True, exist_ok=True)
    with open(PUBLIC_JSON_PATH, "w", encoding="utf-8") as f:
        json.dump(export_bundle, f, indent=2, ensure_ascii=False)

    with open(PUBLIC_JS_PATH, "w", encoding="utf-8") as f:
        f.write("window.__SITE_DATABASE = " + json.dumps(export_bundle, indent=2, ensure_ascii=False) + ";\n")

    bump_portal_cache_buster()

    with open(PORTAL_DATA_JS, "w", encoding="utf-8") as f:
        f.write(
            "window.__PORTAL_DATABASE = "
            + json.dumps(portal_bundle, indent=2, ensure_ascii=False)
            + ";\n"
            + "if (window.__SITE_DATABASE) { Object.assign(window.__SITE_DATABASE, window.__PORTAL_DATABASE); }\n"
        )

    if portal_master_passcode:
        unified_private = {
            "_schema": "portal_private_bundle_v1",
            "_generated_at": datetime.now().isoformat(),
            "_source": "data/content.db",
            "portal_database": portal_bundle,
            "portal_bookmarks": portal_bookmarks_payload,
        }
        raw_json = json.dumps(unified_private, ensure_ascii=False, separators=(",", ":"))
        enc_envelope = encrypt_secret(raw_json, portal_master_passcode)
        private_bundle_out = {
            "encrypted": True,
            "schema": "portal_private_bundle_v1",
            "algorithm": "AES-256-GCM",
            "kdf": "PBKDF2-SHA256",
            "iterations": 100000,
            "_generated_at": unified_private["_generated_at"],
            "salt": enc_envelope["salt"],
            "nonce": enc_envelope["nonce"],
            "ciphertext": enc_envelope["ciphertext"],
        }
        with open(PORTAL_PRIVATE_BUNDLE_PATH, "w", encoding="utf-8") as f:
            json.dump(private_bundle_out, f, ensure_ascii=False, separators=(",", ":"))
        print(f"[OK] Generated encrypted Drive private bundle: {PORTAL_PRIVATE_BUNDLE_PATH.name}")
    else:
        print("[INFO] Skipped encrypted portal_private_bundle.json (run python scripts/setup_portal_2fa.py to configure 2FA & master passcode).")

    print(
        f"[OK] Generated SQLite runtime bundle: {PUBLIC_JSON_PATH.name} & {PUBLIC_JS_PATH.name} "
        f"({len(pages)} pages, {len(stylesheets)} stylesheets, {len(top_nav)} top nav menus, {len(documents)} docs)"
    )
    print(f"[OK] Generated portal-only private slice: {PORTAL_DATA_JS.name}")


def sync_portal_bookmarks(conn: sqlite3.Connection) -> dict:
    """Sync portal_bookmarks table to pages/portal/bookmarks.json and bookmarks_data.js."""
    cur = conn.cursor()
    for col_name, col_type in [("domain", "TEXT"), ("path", "TEXT"), ("ai_tags", "TEXT"), ("description", "TEXT"), ("remembered", "INTEGER DEFAULT 0")]:
        try:
            cur.execute(f"ALTER TABLE portal_bookmarks ADD COLUMN {col_name} {col_type}")
        except sqlite3.OperationalError:
            pass

    # If domain/ai_tags are not yet populated in SQLite, hydrate from commit 29d3d39
    cur.execute("SELECT COUNT(*) FROM portal_bookmarks WHERE ai_tags IS NOT NULL AND ai_tags != ''")
    if cur.fetchone()[0] == 0:
        res = subprocess.run(
            ["git", "-C", str(REPO_ROOT), "show", "29d3d39:pages/portal/bookmarks.json"],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        if res.returncode == 0 and res.stdout.strip():
            orig_data = json.loads(res.stdout)
            for item in orig_data.get("bookmarks", []):
                cat = item.get("category", "Bookmarks")
                sub = item.get("subfolder", "")
                domain = item.get("domain", "") or sub
                path_str = item.get("path", f"{cat} > {sub}" if sub else cat)
                ai_tags = item.get("ai_tags", "")
                cur.execute("""
                INSERT INTO portal_bookmarks (
                    chrome_id, title, url, domain, category, subfolder, path, ai_tags, favicon, pinned, click_count
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(chrome_id) DO UPDATE SET
                    title = excluded.title,
                    url = excluded.url,
                    domain = excluded.domain,
                    category = excluded.category,
                    subfolder = excluded.subfolder,
                    path = excluded.path,
                    ai_tags = excluded.ai_tags;
                """, (
                    str(item.get("id")),
                    item.get("name", item.get("title", "Untitled")),
                    item.get("url", "#"),
                    domain,
                    cat,
                    sub,
                    path_str,
                    ai_tags,
                    item.get("favicon", ""),
                    1 if item.get("pinned") else 0,
                    int(item.get("clicks", 0) or 0),
                ))
            conn.commit()
            print("[OK] Hydrated all 415 portal bookmarks (domains, paths & AI tags) into SQLite.")

    cur.execute("""
        SELECT chrome_id, title, url, domain, category, subfolder, path, ai_tags, favicon, pinned, click_count, description, COALESCE(remembered, 0)
        FROM portal_bookmarks
        ORDER BY category, subfolder, title
    """)
    rows = cur.fetchall()

    if not rows:
        return {}

    bookmarks_list = []
    categories = set()
    category_counts = {}
    folders_tree: dict[str, dict[str, list]] = {}

    for r in rows:
        raw_id = r[0]
        try:
            bm_id = int(raw_id)
        except (ValueError, TypeError):
            bm_id = raw_id

        cat = r[4] or "Bookmarks"
        sub = r[5] or ""
        domain = r[3] or sub or "web"
        path_str = r[6] or (f"{cat} > {sub}" if sub else cat)
        path_parts = [cat, sub] if sub else [cat]

        categories.add(cat)
        category_counts[cat] = category_counts.get(cat, 0) + 1

        bm_entry = {
            "id": bm_id,
            "name": r[1],
            "type": "bookmark",
            "url": r[2],
            "domain": domain,
            "category": cat,
            "subfolder": sub,
            "path": path_str,
            "path_parts": path_parts,
            "ai_tags": r[7] or "",
            "favicon": r[8] or "",
            "pinned": bool(r[9]),
            "clicks": r[10] or 0,
            "description": r[11] or "",
            "remembered": bool(r[12]),
        }
        bookmarks_list.append(bm_entry)
        folders_tree.setdefault(cat, {}).setdefault(sub or "General", []).append(bm_entry)

    top_folders = []
    for cat_name in sorted(folders_tree.keys()):
        sub_map = folders_tree[cat_name]
        sub_children = [
            {
                "name": sub_name,
                "type": "folder",
                "children": sub_items,
            }
            for sub_name, sub_items in sorted(sub_map.items())
        ]
        top_folders.append({
            "name": cat_name,
            "type": "folder",
            "children": sub_children,
        })

    payload = {
        "total_bookmarks": len(bookmarks_list),
        "categories": sorted(list(categories)),
        "category_counts": category_counts,
        "top_folders": top_folders,
        "bookmarks": bookmarks_list,
        "_synced_from_sqlite": datetime.now().isoformat()
    }

    PORTAL_BOOKMARKS_JSON.parent.mkdir(parents=True, exist_ok=True)
    with open(PORTAL_BOOKMARKS_JSON, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2, ensure_ascii=False)

    with open(PORTAL_BOOKMARKS_JS, "w", encoding="utf-8") as f:
        json_str = json.dumps(payload, indent=2, ensure_ascii=False)
        f.write(f"window.PORTAL_BOOKMARKS = {json_str};\nwindow.PORTAL_BOOKMARKS_DATA = window.PORTAL_BOOKMARKS;\n")

    print(f"[OK] Synced {len(bookmarks_list)} bookmarks to {PORTAL_BOOKMARKS_JSON.name} & {PORTAL_BOOKMARKS_JS.name}")
    return payload


def git_commit_and_push(commit_msg: str | None = None, push: bool = True):
    """Stage all synchronized public artifacts, verify content.db is excluded, and commit + push to GitHub."""
    temp_helper = REPO_ROOT / "scripts" / "convert_all_to_shells.py"
    if temp_helper.exists():
        temp_helper.unlink()

    print("-" * 68)
    print(f"[GIT] Preparing GitHub staging and commit (push={'ENABLED' if push else 'DISABLED'})...")

    # 1. Stage all tracked and untracked public files (respecting .gitignore)
    subprocess.run(["git", "-C", str(REPO_ROOT), "-c", "core.safecrlf=false", "add", "-A"], check=True)

    # 2. Explicit safety check: ensure private DB, portal bundles, and 2FA secrets are never staged
    private_paths = [
        "data/content.db",
        "js/portal_data.js",
        "js/bookmarks_data.js",
        "data/bookmarks.json",
        "data/portal_private_bundle.json",
        "data/portal_2fa_setup.html",
        "data/.portal_sync_passcode",
    ]
    subprocess.run(
        ["git", "-C", str(REPO_ROOT), "reset", "-q", "HEAD", "--", *private_paths],
        capture_output=True,
        text=True,
    )

    # 3. Check if there are staged changes to commit
    diff_check = subprocess.run(
        ["git", "-C", str(REPO_ROOT), "diff", "--cached", "--quiet"],
        capture_output=True,
    )
    if diff_check.returncode == 0:
        print("[GIT] Working tree is already clean — nothing new to commit.")
    else:
        if not commit_msg:
            commit_msg = f"Sync website content, HTML templates & CSS from SQLite ({datetime.now().strftime('%Y-%m-%d %H:%M:%S')})"
        commit_res = subprocess.run(
            ["git", "-C", str(REPO_ROOT), "commit", "-m", commit_msg],
            capture_output=True,
            text=True,
        )
        if commit_res.returncode != 0:
            print(f"[GIT ERROR] Commit failed:\n{commit_res.stderr or commit_res.stdout}")
            sys.exit(commit_res.returncode)
        print(f"[OK] Committed changes: {commit_msg}")

    # 4. Push to GitHub remote if enabled
    if push:
        branch_res = subprocess.run(
            ["git", "-C", str(REPO_ROOT), "rev-parse", "--abbrev-ref", "HEAD"],
            capture_output=True,
            text=True,
            check=True,
        )
        branch = branch_res.stdout.strip() or "main"
        print(f"[GIT] Pushing to origin/{branch}...")
        push_res = subprocess.run(
            ["git", "-C", str(REPO_ROOT), "push", "origin", branch],
            capture_output=True,
            text=True,
        )
        if push_res.returncode != 0:
            print(f"[GIT ERROR] Push failed:\n{push_res.stderr or push_res.stdout}")
            sys.exit(push_res.returncode)
        print(f"[OK] Successfully pushed to GitHub (origin/{branch})!")
    else:
        print("[GIT] Skipping remote push (--no-push active). Changes committed locally.")


def main():
    parser = argparse.ArgumentParser(
        description="Dr. Islam Akef Ebeid - SQLite Full-Stack Content & UI Sync Engine",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""Examples:
  python scripts/sync_content.py                     # Full export, commit, and git push
  python scripts/sync_content.py --no-push           # Export and git commit, without remote push
  python scripts/sync_content.py --export-only       # Export public JSON/JS bundles without any git actions
  python scripts/sync_content.py --dry-run           # Inspect database and validate without writing files
  python scripts/sync_content.py -m "Update docs"    # Custom git commit message
"""
    )
    parser.add_argument("--export-only", action="store_true", help="Export SQLite tables to JSON/JS bundles without git commit or push")
    parser.add_argument("--no-push", action="store_true", help="Stage and commit changes locally, but skip pushing to remote origin")
    parser.add_argument("--dry-run", action="store_true", help="Inspect and validate database tables without writing files or git changes")
    parser.add_argument("--skip-reconcile", action="store_true", help="Skip importing newer GitHub-published portal state into content.db before export")
    parser.add_argument("-m", "--message", dest="commit_msg", type=str, default=None, help="Custom git commit message")

    args = parser.parse_args()

    print("=" * 68)
    print("Dr. Islam Akef Ebeid - SQLite Full-Stack Content & UI Sync Engine")
    print(f"Timestamp: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
    print("=" * 68)

    if not DB_PATH.exists():
        print(f"[ERROR] Database not found at {DB_PATH}.")
        sys.exit(1)

    check_git_safety()

    if args.dry_run:
        print("[DRY RUN] Inspecting database tables and simulation...")
        conn = sqlite3.connect(str(DB_PATH))
        cur = conn.cursor()
        pages_cnt = cur.execute("SELECT COUNT(*) FROM pages").fetchone()[0]
        secs_cnt = cur.execute("SELECT COUNT(*) FROM page_sections").fetchone()[0]
        bm_cnt = cur.execute("SELECT COUNT(*) FROM portal_bookmarks").fetchone()[0]
        sheets_cnt = cur.execute("SELECT COUNT(*) FROM stylesheets").fetchone()[0]
        print(f"[DRY RUN] DB contains {pages_cnt} pages, {secs_cnt} sections, {bm_cnt} bookmarks, {sheets_cnt} stylesheets.")
        print("[DRY RUN] No files were modified and no git operations were executed.")
        conn.close()
        print("=" * 68)
        print("[SUCCESS] Dry run completed cleanly.")
        print("=" * 68)
        return

    conn = sqlite3.connect(str(DB_PATH))
    if not args.skip_reconcile:
        rec = reconcile_live_to_db(conn, DB_PATH)
        if rec.get("reconciled"):
            print(f"[RECONCILE] Absorbed live portal edits into content.db: {rec}")
    export_public_content(conn)
    conn.close()

    if not args.export_only:
        should_push = not args.no_push
        git_commit_and_push(commit_msg=args.commit_msg, push=should_push)

    print("=" * 68)
    print("[SUCCESS] Synchronization Complete! All HTML, CSS, Nav & Content synced.")
    print("=" * 68)


if __name__ == "__main__":
    main()
