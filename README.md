# iebeid.github.io

I am a Computer, Data, and Information Scientist and Educator, currently serving as an Assistant Professor at Texas Woman's University (TWU) and the Principal Investigator on an active $600K collaborative National Science Foundation (NSF) grant. My academic foundation was built through extensive research at the University of Texas at Austin (UT Austin) and the University of Arkansas at Little Rock (UA Little Rock), where I earned my Ph.D. in Computer and Information Science. My expertise is further anchored by professional positions at global organizations, including Intel and AbbVie.

My vision is to accelerate scientific discovery in the life sciences through the development of human-centered, sustainable, and ethical AI systems. My research group investigates data quality within foundation models, specifically as it applies to proteomics, drug discovery, and biomedical knowledge discovery. Our multimodal neuro-symbolic methodology integrates classical statistical rigor (Bayesian, Markovian) with modern architectures like Graph Neural Networks and Transformers to ensure both performance and interpretability.

My mission is to mentor the next generation of independent researchers through a collaborative, guild-based approach that prioritizes technical excellence and inclusive representation. I am dedicated to empowering underrepresented voices in computational sciences as a core component of my academic leadership.

My career is anchored in service and integrity. Beyond the laboratory, I contribute to community building activities and public discourse on topics related to national, internatoinal and cyber security. In addition I provide technical consulting on end-to-end data science lifecycles. I find balance through civic, social and spiritual engagement; whether through volunteer work, Islamic scholarship, hiking, writing, or visiting museums.

# Automation & Maintenance Toolchain

This directory houses the operational scripts powering the SQLite headless CMS, content hydration, verification, and deployment for `iebeid.github.io`.

## Active Core Tools

| Script | Purpose | Usage |
| :--- | :--- | :--- |
| **`sync_content.py`** | Central serialization & deployment engine. Reads `data/content.db`, synchronizes bookmarks, exports `public_content.json` & `public_content.js`, stages git changes, commits, and pushes. | `python scripts/sync_content.py [--export-only] [--no-push] [--dry-run] [-m "Commit message"]` |
| **`database_manager.py`** | SQLite schema definitions, CRUD helpers, and PBKDF2/AES-256-GCM encrypted vault manager. | `python scripts/database_manager.py` |
| **`query_db.py`** | Quick diagnostic script that displays record counts across all SQLite tables. | `python scripts/query_db.py` |
| **`verify_render.py`** | Full-stack validator ensuring that all body template placeholders match SQLite sections, HTML shells are properly configured, and public JSON artifacts are intact. | `python scripts/verify_render.py` |
| **`test_verify_all.py`** | Fast tag validator checking that exported section markup contains well-formed container tags. | `python scripts/test_verify_all.py` |

## Archived Migration Scripts (`archive/`)

The `archive/` subfolder contains historical, one-off extraction, parsing, and migration scripts (such as `extract_cv.py`, `update_edu.py`, `skeletonize_*.py`) that were executed during the initial migration of unstructured documents and HTML files into the unified SQLite database.

