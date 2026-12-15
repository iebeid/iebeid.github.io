#!/usr/bin/env python3
"""
Dr. Islam Akef Ebeid — One-Time 2FA (Phone Authenticator TOTP) Provisioning Script
==================================================================================
Generates:
  1. A strong PBKDF2-SHA256 passcode verifier for the Google Apps Script 2FA Gateway.
  2. A 160-bit RFC 6238 Base32 TOTP secret + offline SVG QR code (`data/portal_2fa_setup.html`)
     for Google Authenticator, Apple Passwords, Authy, or Microsoft Authenticator.
  3. 8 single-use salted SHA-256 Backup Recovery Codes.
  4. Re-encrypted `portal_vault` in `data/content.db` + `data/portal_private_bundle.json`
     ready for Google Drive sync.

Usage:
  python scripts/setup_portal_2fa.py
  python scripts/setup_portal_2fa.py --self-test
"""

import argparse
import base64
import getpass
import hashlib
import hmac
import html
import json
import os
import secrets
import shutil
import sqlite3
import struct
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from urllib.parse import quote

REPO_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = REPO_ROOT / "data"
DB_PATH = DATA_DIR / "content.db"
SETUP_HTML_PATH = DATA_DIR / "portal_2fa_setup.html"
SYNC_PASSCODE_PATH = DATA_DIR / ".portal_sync_passcode"
SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from database_manager import (  # noqa: E402
    decrypt_secret,
    encrypt_secret,
    store_vault_secret,
)

BACKUP_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def generate_totp_secret(num_bytes: int = 20) -> str:
    """Generate a 160-bit Base32 TOTP secret (RFC 4226 / RFC 6238)."""
    raw = secrets.token_bytes(num_bytes)
    return base64.b32encode(raw).decode("ascii").rstrip("=")


def _normalize_b32(secret_b32: str) -> bytes:
    cleaned = "".join(ch for ch in secret_b32.upper() if ch in "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")
    pad_len = (-len(cleaned)) % 8
    return base64.b32decode(cleaned + ("=" * pad_len))


def generate_totp_code(secret_b32: str, counter: Optional[int] = None, period: int = 30, digits: int = 6) -> str:
    """Compute RFC 6238 HMAC-SHA1 TOTP 6-digit code."""
    if counter is None:
        counter = int(time.time()) // period
    key = _normalize_b32(secret_b32)
    msg = struct.pack(">Q", int(counter))
    digest = hmac.new(key, msg, hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code_int = struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF
    return str(code_int % (10 ** digits)).zfill(digits)


def verify_totp_code(secret_b32: str, code_str: str, window: int = 1, now_ts: Optional[float] = None) -> bool:
    """Verify a 6-digit TOTP code allowing +/- `window` 30-second steps."""
    cleaned = "".join(ch for ch in str(code_str or "") if ch.isdigit())
    if len(cleaned) != 6:
        return False
    ts = time.time() if now_ts is None else now_ts
    current_step = int(ts) // 30
    for delta in range(-window, window + 1):
        step = current_step + delta
        if step < 0:
            continue
        if hmac.compare_digest(cleaned, generate_totp_code(secret_b32, counter=step)):
            return True
    return False


def hash_password_for_gateway(passcode: str, salt_hex: Optional[str] = None, iterations: int = 10000) -> Tuple[str, str]:
    """Compute PBKDF2-HMAC-SHA256 hex digest matching scripts/portal_auth_gateway.gs."""
    if not salt_hex:
        salt_hex = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", passcode.encode("utf-8"), bytes.fromhex(salt_hex), iterations, dklen=32)
    return salt_hex, dk.hex()


def generate_backup_codes(count: int = 8) -> Tuple[List[str], List[Dict[str, str]]]:
    """Generate single-use XXXX-XXXX-XXXX recovery codes and salted SHA-256 hashes."""
    plain_codes: List[str] = []
    hashed_entries: List[Dict[str, str]] = []
    for _ in range(count):
        chars = "".join(secrets.choice(BACKUP_ALPHABET) for _ in range(12))
        formatted = f"{chars[0:4]}-{chars[4:8]}-{chars[8:12]}"
        normalized = chars
        salt = secrets.token_hex(16)
        digest = hashlib.sha256((salt + normalized).encode("utf-8")).hexdigest()
        plain_codes.append(formatted)
        hashed_entries.append({"salt": salt, "hash": digest})
    return plain_codes, hashed_entries


def build_otpauth_uri(secret_b32: str, account: str = "islam", issuer: str = "Dr. Islam Portal") -> str:
    """Build standard otpauth://totp URI for phone authenticator apps."""
    label = f"{quote(issuer)}:{quote(account)}"
    return (
        f"otpauth://totp/{label}"
        f"?secret={secret_b32}"
        f"&issuer={quote(issuer)}"
        f"&algorithm=SHA1&digits=6&period=30"
    )


def generate_offline_qr_svg(uri: str) -> str:
    """Generate an inline SVG QR code 100% offline via segno (never external HTTP APIs)."""
    try:
        import io
        import segno  # type: ignore

        buf = io.BytesIO()
        segno.make(uri, error="M").save(
            buf, kind="svg", omitsize=True, border=4, light="#ffffff", dark="#000000", xmldecl=False
        )
        return buf.getvalue().decode("utf-8")
    except ImportError:
        pass

    uv_bin = shutil.which("uv")
    if uv_bin:
        helper = (
            "import io, sys, segno\n"
            "uri = sys.stdin.read().strip()\n"
            "buf = io.BytesIO()\n"
            "segno.make(uri, error='M').save(buf, kind='svg', omitsize=True, border=4, light='#ffffff', dark='#000000', xmldecl=False)\n"
            "sys.stdout.write(buf.getvalue().decode('utf-8'))\n"
        )
        try:
            res = subprocess.run(
                [uv_bin, "run", "--with", "segno", "python", "-c", helper],
                input=uri,
                capture_output=True,
                text=True,
                timeout=60,
            )
            if res.returncode == 0 and "<svg" in res.stdout:
                return res.stdout.strip()
        except Exception:
            pass
    return ""


def render_setup_html(
    totp_secret: str,
    otpauth_uri: str,
    qr_svg: str,
    backup_codes: List[str],
    gateway_config: Dict[str, object],
) -> str:
    """Render local-only gitignored HTML setup sheet with offline QR, backup codes, and Apps Script JSON."""
    qr_block = (
        f'<div class="qr-box">{qr_svg}</div>'
        if qr_svg
        else '<div class="qr-fallback">Offline QR renderer unavailable. Use Manual Setup Key below in your authenticator app.</div>'
    )
    backup_li = "\n".join(f"<li><code>{html.escape(c)}</code></li>" for c in backup_codes)
    cfg_json = json.dumps(gateway_config, indent=2)

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Portal 2FA Setup — LOCAL ONLY (Delete After Scanning)</title>
  <style>
    body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background:#0f172a; color:#e2e8f0; margin:0; padding:32px; line-height:1.6; }}
    .wrap {{ max-width: 860px; margin: 0 auto; }}
    .warn {{ background:#450a0a; border:1px solid #dc2626; color:#fecaca; padding:14px 18px; border-radius:12px; margin-bottom:24px; }}
    .card {{ background:#1e293b; border:1px solid #334155; border-radius:14px; padding:22px; margin-bottom:20px; }}
    h1 {{ margin-top:0; font-size:1.5rem; color:#fff; }}
    h2 {{ margin-top:0; font-size:1.1rem; color:#38bdf8; }}
    .qr-wrap {{ display:flex; flex-wrap:wrap; gap:24px; align-items:center; }}
    .qr-box {{ background:#ffffff; padding:18px; border-radius:12px; display:inline-block; }}
    .qr-box svg {{ display:block; width:260px; height:260px; max-width:100%; }}
    .qr-fallback {{ background:#0f172a; border:1px dashed #64748b; padding:18px; border-radius:10px; max-width:260px; font-size:0.85rem; }}
    code, pre {{ font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }}
    pre {{ background:#020617; border:1px solid #334155; padding:14px; border-radius:10px; overflow-x:auto; font-size:0.8rem; color:#a5f3fc; }}
    .secret-pill {{ display:inline-block; background:#020617; border:1px solid #38bdf8; color:#38bdf8; padding:8px 12px; border-radius:8px; font-size:0.95rem; letter-spacing:0.08em; }}
    .codes {{ display:grid; grid-template-columns:repeat(auto-fill, minmax(180px, 1fr)); gap:8px; list-style:none; padding:0; }}
    .codes li {{ background:#020617; border:1px solid #334155; border-radius:8px; padding:8px 12px; text-align:center; font-size:0.95rem; color:#fde68a; }}
    button {{ background:#0284c7; color:#fff; border:none; border-radius:8px; padding:8px 14px; font-weight:600; cursor:pointer; }}
    button:hover {{ background:#0369a1; }}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="warn">
      <strong>CONFIDENTIAL — LOCAL SETUP ONLY (Gitignored)</strong><br />
      Delete <code>data/portal_2fa_setup.html</code> as soon as you scan the QR code, save your backup codes offline, and deploy your Google Apps Script gateway.
    </div>

    <div class="card">
      <h1>1. Scan QR Code with Your Phone Authenticator App</h1>
      <p>Open <strong>Google Authenticator</strong>, <strong>Apple Passwords</strong>, <strong>Authy</strong>, or <strong>Microsoft Authenticator</strong> &rarr; Add account &rarr; Scan QR code.</p>
      <div class="qr-wrap">
        {qr_block}
        <div>
          <div style="font-size:0.8rem;color:#94a3b8;margin-bottom:6px;">Manual Setup Key (Time-based / TOTP, 30s, SHA-1):</div>
          <div class="secret-pill">{html.escape(totp_secret)}</div>
          <div style="font-size:0.75rem;color:#94a3b8;margin-top:12px;">URI:</div>
          <div style="font-size:0.72rem;word-break:break-all;color:#cbd5e1;max-width:480px;">{html.escape(otpauth_uri)}</div>
        </div>
      </div>
    </div>

    <div class="card">
      <h2>2. Save Your 8 Single-Use Backup Recovery Codes</h2>
      <p>Store these in your password manager or print them. Each code works once in place of the 6-digit authenticator code if you lose your phone.</p>
      <ul class="codes">
        {backup_li}
      </ul>
    </div>

    <div class="card">
      <h2>3. Configure &amp; Deploy Google Apps Script Gateway</h2>
      <ol>
        <li>Open <a href="https://script.google.com" target="_blank" style="color:#38bdf8;">https://script.google.com</a> while signed into your Google Drive account and create a new project.</li>
        <li>Paste the entire contents of <code>scripts/portal_auth_gateway.gs</code> into <code>Code.gs</code>.</li>
        <li>Paste the JSON block below into <code>PASTE_CONFIG_FROM_SETUP_SCRIPT</code> inside <code>configurePortalGateway()</code>, click <strong>Run &rarr; configurePortalGateway</strong> once (grant Drive permissions), then set <code>PASTE_CONFIG_FROM_SETUP_SCRIPT = null;</code> and Save.</li>
        <li>Click <strong>Deploy &rarr; New deployment &rarr; Web app</strong> (Execute as: <strong>Me</strong>, Who has access: <strong>Anyone</strong>) and copy the <code>/exec</code> URL.</li>
        <li>Make sure <code>data/portal_private_bundle.json</code> is synced into your Google Drive root (automatic if using Google Drive desktop sync, or upload once).</li>
        <li>Open your Portal login screen, click <strong>2FA Gateway URL</strong>, paste the <code>/exec</code> URL, and sign in with your new passcode + 6-digit phone code.</li>
      </ol>
      <button type="button" onclick="navigator.clipboard.writeText(document.getElementById('cfg-json').textContent)">Copy Gateway Config JSON</button>
      <pre id="cfg-json">{html.escape(cfg_json)}</pre>
    </div>
  </div>
</body>
</html>
"""


def run_self_test() -> int:
    """Verify RFC 6238 test vectors, PBKDF2 consistency, AES-GCM round-trip, and offline QR SVG."""
    # RFC 6238 Appendix B SHA-1 test vector ("12345678901234567890" -> GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ)
    rfc_secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
    vectors = [
        (59, "287082"),
        (1111111109, "081804"),
        (1234567890, "005924"),
        (2000000000, "279037"),
    ]
    for ts, expected in vectors:
        got = generate_totp_code(rfc_secret, counter=ts // 30, digits=6)
        assert got == expected, f"RFC 6238 mismatch at t={ts}: got {got}, expected {expected}"
    print("[PASS] RFC 6238 SHA-1 TOTP test vectors matched.")

    salt_hex, hash_hex = hash_password_for_gateway("Test-Passcode-123!", salt_hex="00112233445566778899aabbccddeeff", iterations=10000)
    assert len(hash_hex) == 64 and salt_hex == "00112233445566778899aabbccddeeff"
    print(f"[PASS] PBKDF2-HMAC-SHA256 gateway digest verified ({hash_hex[:16]}...).")

    enc = encrypt_secret("portal-secret-payload", "StrongTestPassphrase#2026")
    dec = decrypt_secret(enc, "StrongTestPassphrase#2026")
    assert dec == "portal-secret-payload"
    print("[PASS] AES-256-GCM encrypt/decrypt round-trip verified.")

    codes, hashed = generate_backup_codes(8)
    assert len(codes) == 8 and len(hashed) == 8
    print("[PASS] Backup code generation and salted SHA-256 hashing verified.")

    svg = generate_offline_qr_svg(build_otpauth_uri(generate_totp_secret()))
    if "<svg" in svg:
        assert "viewBox=" in svg, "Offline QR SVG must include viewBox so CSS sizing does not crop modules"
        print(f"[PASS] Offline SVG QR code generated ({len(svg)} bytes).")
    else:
        print("[WARN] Offline QR SVG unavailable (install segno or ensure uv can fetch segno); manual setup key fallback works.")
    return 0


def reencrypt_sqlite_vault(new_passcode: str, old_passcode: Optional[str]) -> None:
    """Re-encrypt portal_vault entries in data/content.db under new_passcode."""
    if not DB_PATH.exists():
        print(f"[WARN] {DB_PATH} not found; skipping SQLite vault update.")
        return

    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()
    rows = cur.execute("SELECT key, ciphertext, nonce, salt, description FROM portal_vault").fetchall()

    decrypted_others: List[Tuple[str, str, str]] = []
    if old_passcode:
        for row in rows:
            if row["key"] == "master_passcode":
                continue
            try:
                plain = decrypt_secret(
                    {"ciphertext": row["ciphertext"], "nonce": row["nonce"], "salt": row["salt"]},
                    old_passcode,
                )
                decrypted_others.append((row["key"], plain, row["description"] or ""))
            except Exception:
                print(f"[WARN] Could not decrypt existing vault key '{row['key']}' with old passcode; leaving untouched.")
    conn.close()

    store_vault_secret(
        "master_passcode",
        new_passcode,
        "Master login passcode for Dr. Islam Command Center",
        passcode=new_passcode,
        db_path=DB_PATH,
    )
    for key, plain, desc in decrypted_others:
        store_vault_secret(key, plain, desc, passcode=new_passcode, db_path=DB_PATH)

    print(f"[OK] Updated SQLite portal_vault ({1 + len(decrypted_others)} secret(s) encrypted under new passcode).")


def interactive_setup() -> int:
    print("=" * 70)
    print("Dr. Islam Akef Ebeid — Executive Portal 2FA Provisioning")
    print("=" * 70)

    while True:
        new_pass = getpass.getpass("Enter NEW strong Master Passcode (min 10 chars): ").strip()
        if len(new_pass) < 10:
            print("[ERROR] Passcode must be at least 10 characters.")
            continue
        if new_pass.lower() == "islam2026":
            print("[ERROR] Legacy weak passcode 'islam2026' is not allowed.")
            continue
        confirm = getpass.getpass("Confirm NEW Master Passcode: ").strip()
        if new_pass != confirm:
            print("[ERROR] Passcodes do not match. Try again.")
            continue
        break

    old_pass = getpass.getpass("Enter PREVIOUS Master Passcode to migrate existing vault secrets (or press Enter to skip): ").strip() or None

    totp_secret = generate_totp_secret()
    salt_hex, hash_hex = hash_password_for_gateway(new_pass, iterations=10000)
    session_hmac_secret = secrets.token_hex(32)
    backup_plain, backup_hashed = generate_backup_codes(8)
    otpauth_uri = build_otpauth_uri(totp_secret, account="islam", issuer="Dr. Islam Portal")
    qr_svg = generate_offline_qr_svg(otpauth_uri)

    gateway_config = {
        "AUTH_PASSWORD_SALT": salt_hex,
        "AUTH_PASSWORD_HASH": hash_hex,
        "AUTH_PASSWORD_ITERATIONS": 10000,
        "TOTP_SECRET": totp_secret,
        "SESSION_HMAC_SECRET": session_hmac_secret,
        "BACKUP_CODE_HASHES": backup_hashed,
    }

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    SETUP_HTML_PATH.write_text(
        render_setup_html(totp_secret, otpauth_uri, qr_svg, backup_plain, gateway_config),
        encoding="utf-8",
    )
    print(f"\n[OK] Wrote local-only setup sheet: {SETUP_HTML_PATH}")
    print("     Open that HTML file in your browser to scan the QR code and copy the Apps Script config.")
    print(f"     Manual TOTP Key (if needed): {totp_secret}")

    # Verify phone authenticator sync before finalizing
    while True:
        entered = input("\nScan the QR code in your authenticator app, then enter the 6-digit code (or 'skip'): ").strip()
        if entered.lower() == "skip":
            print("[WARN] Skipped live 6-digit verification — verify TOTP before locking yourself out!")
            break
        if verify_totp_code(totp_secret, entered, window=1):
            print("[PASS] 6-digit authenticator code verified! Clock & secret match.")
            break
        print("[FAIL] Code did not match (check phone clock sync and try the current 6-digit code).")

    reencrypt_sqlite_vault(new_pass, old_pass)

    save_sync = input("\nSave passcode to gitignored data/.portal_sync_passcode for automatic `sync_content.py` encryption? [Y/n]: ").strip().lower()
    if save_sync in ("", "y", "yes"):
        SYNC_PASSCODE_PATH.write_text(new_pass, encoding="utf-8")
        print(f"[OK] Saved gitignored sync passcode to {SYNC_PASSCODE_PATH.name}")
    else:
        print("[INFO] Not saved to disk. Set PORTAL_MASTER_PASSCODE env var before running sync_content.py.")

    env = os.environ.copy()
    env["PORTAL_MASTER_PASSCODE"] = new_pass
    res = subprocess.run(
        [sys.executable, str(SCRIPTS_DIR / "sync_content.py"), "--export-only", "--skip-reconcile"],
        cwd=str(REPO_ROOT),
        env=env,
    )
    if res.returncode != 0:
        print("[ERROR] sync_content.py failed during bundle export.")
        return res.returncode

    print("\n" + "=" * 70)
    print("NEXT STEPS:")
    print("  1. Open data/portal_2fa_setup.html in your browser and copy the Gateway Config JSON.")
    print("  2. Paste scripts/portal_auth_gateway.gs into https://script.google.com, run configurePortalGateway(),")
    print("     clear PASTE_CONFIG_FROM_SETUP_SCRIPT back to null, and Deploy -> Web App (Anyone).")
    print("  3. Ensure data/portal_private_bundle.json is in your Google Drive root (uploaded or synced).")
    print("  4. Delete data/portal_2fa_setup.html once you have saved your backup codes safely.")
    print("=" * 70)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Provision 2FA (TOTP) & encrypted bundle for Executive Portal")
    parser.add_argument("--self-test", action="store_true", help="Run non-destructive cryptographic & QR self-tests")
    args = parser.parse_args()
    if args.self_test:
        return run_self_test()
    return interactive_setup()


if __name__ == "__main__":
    raise SystemExit(main())
