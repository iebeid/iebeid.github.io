/**
 * Dr. Islam Akef Ebeid — Executive Portal 2FA Auth & Encrypted Drive Vault Gateway
 * ================================================================================
 * Google Apps Script (V8 Runtime) acting as the server-side authentication gate
 * for the Executive Personal Portal hosted on iebeid.github.io.
 *
 * Security Properties:
 *   1. Server-side PBKDF2-HMAC-SHA256 passcode verification (constant-time).
 *   2. RFC 6238 TOTP (HMAC-SHA1, 6 digits, 30s period, +/-1 step clock skew)
 *      with strict replay protection (LAST_USED_TOTP_STEP).
 *   3. Single-use salted SHA-256 backup recovery codes.
 *   4. Exponential brute-force lockout persisted in ScriptProperties + LockService.
 *   5. HMAC-SHA256 signed session tokens with CacheService revocation on logout.
 *   6. Encrypted private portal bundle stored privately in Google Drive
 *      (`portal_private_bundle.json`) and never committed to GitHub.
 *
 * Deployment Instructions:
 *   1. Open https://script.google.com while signed into your Google Drive account.
 *   2. Create a new project and paste this entire file into Code.gs.
 *   3. Run `python scripts/setup_portal_2fa.py` locally, copy the generated JSON
 *      config into `configurePortalGateway()` below, run `configurePortalGateway`
 *      once in the Apps Script editor, then erase the pasted config before deploying.
 *   4. Deploy -> New deployment -> Web app:
 *        - Execute as: Me
 *        - Who has access: Anyone
 *   5. Copy the Web App URL (ends in /exec) into the Portal Login / Settings UI.
 */

var GATEWAY_VERSION = 3;
var BUNDLE_FILENAME = 'portal_private_bundle.json';
var DROP_MESSAGES_FILENAME = 'portal_drop_messages.json';
var DROP_MAX_FAILS_WINDOW = 8;
var DROP_RATE_WINDOW_SEC = 900;
var DEFAULT_PBKDF2_ITERATIONS = 10000;
var DEFAULT_SESSION_TTL_SEC = 3600;       // 1 hour
var REMEMBER_SESSION_TTL_SEC = 43200;     // 12 hours
var MAX_CACHE_TTL_SEC = 21600;            // Apps Script CacheService max (6 hours)

// ---------------------------------------------------------------------------
// 1. ONE-TIME CONFIGURATION HELPER
// ---------------------------------------------------------------------------
function configurePortalGateway() {
  // Paste the JSON object printed by `python scripts/setup_portal_2fa.py`
  // between the markers below, run `configurePortalGateway()` ONCE, and then
  // clear the object back to `null` before deploying.
  var PASTE_CONFIG_FROM_SETUP_SCRIPT = null;

  if (!PASTE_CONFIG_FROM_SETUP_SCRIPT || typeof PASTE_CONFIG_FROM_SETUP_SCRIPT !== 'object') {
    throw new Error('Paste the config object from setup_portal_2fa.py into PASTE_CONFIG_FROM_SETUP_SCRIPT first.');
  }

  var cfg = PASTE_CONFIG_FROM_SETUP_SCRIPT;
  var required = ['AUTH_PASSWORD_SALT', 'AUTH_PASSWORD_HASH', 'TOTP_SECRET', 'SESSION_HMAC_SECRET', 'BACKUP_CODE_HASHES'];
  for (var i = 0; i < required.length; i++) {
    if (!cfg[required[i]]) {
      throw new Error('Missing required config key: ' + required[i]);
    }
  }

  var props = PropertiesService.getScriptProperties();
  var payload = {
    AUTH_PASSWORD_SALT: String(cfg.AUTH_PASSWORD_SALT),
    AUTH_PASSWORD_HASH: String(cfg.AUTH_PASSWORD_HASH),
    AUTH_PASSWORD_ITERATIONS: String(cfg.AUTH_PASSWORD_ITERATIONS || DEFAULT_PBKDF2_ITERATIONS),
    TOTP_SECRET: String(cfg.TOTP_SECRET).toUpperCase().replace(/[^A-Z2-7]/g, ''),
    SESSION_HMAC_SECRET: String(cfg.SESSION_HMAC_SECRET),
    BACKUP_CODE_HASHES: typeof cfg.BACKUP_CODE_HASHES === 'string'
      ? cfg.BACKUP_CODE_HASHES
      : JSON.stringify(cfg.BACKUP_CODE_HASHES),
    FAILED_ATTEMPTS: '0',
    LOCKOUT_UNTIL_MS: '0',
    LAST_USED_TOTP_STEP: '-1'
  };
  if (cfg.BUNDLE_FILE_ID) {
    payload.BUNDLE_FILE_ID = String(cfg.BUNDLE_FILE_ID);
  }
  props.setProperties(payload, false);

  Logger.log('Portal 2FA Gateway configured successfully. NOW erase PASTE_CONFIG_FROM_SETUP_SCRIPT back to null and deploy as Web App.');
}

function authorizeMailPermissions() {
  // Safe, read-only helper: run this ONCE in the Apps Script editor
  // to authorize MailApp (script.send_mail) without touching 2FA keys.
  var quota = MailApp.getRemainingDailyQuota();
  Logger.log('MailApp is authorized. Remaining daily email quota: ' + quota);
  return { ok: true, mailQuotaRemaining: quota };
}

// ---------------------------------------------------------------------------
// 2. PURE-JS CRYPTOGRAPHIC PRIMITIVES (SHA-1, SHA-256, HMAC, PBKDF2, BASE32)
// ---------------------------------------------------------------------------
function utf8ToBytes(str) {
  var s = String(str || '');
  var out = [];
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < 0x80) {
      out.push(c);
    } else if (c < 0x800) {
      out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      var c2 = s.charCodeAt(++i);
      var cp = 0x10000 + (((c & 0x3ff) << 10) | (c2 & 0x3ff));
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f)
      );
    } else {
      out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
  }
  return out;
}

function bytesToHex(bytes) {
  var hex = '';
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i] & 0xff;
    hex += (b < 16 ? '0' : '') + b.toString(16);
  }
  return hex;
}

function hexToBytes(hexStr) {
  var clean = String(hexStr || '').replace(/[^0-9a-fA-F]/g, '');
  var out = [];
  for (var i = 0; i + 1 < clean.length; i += 2) {
    out.push(parseInt(clean.slice(i, i + 2), 16));
  }
  return out;
}

function bytesToBase64Url(bytes) {
  var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var out = '';
  for (var i = 0; i < bytes.length; i += 3) {
    var b0 = bytes[i] & 0xff;
    var has1 = i + 1 < bytes.length;
    var has2 = i + 2 < bytes.length;
    var b1 = has1 ? (bytes[i + 1] & 0xff) : 0;
    var b2 = has2 ? (bytes[i + 2] & 0xff) : 0;
    var triple = (b0 << 16) | (b1 << 8) | b2;
    out += chars[(triple >> 18) & 63];
    out += chars[(triple >> 12) & 63];
    if (has1) out += chars[(triple >> 6) & 63];
    if (has2) out += chars[triple & 63];
  }
  return out.replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlToUtf8(b64u) {
  var b64 = String(b64u || '').replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) b64 += '=';
  var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var bytes = [];
  for (var i = 0; i < b64.length; i += 4) {
    var c0 = chars.indexOf(b64[i]);
    var c1 = chars.indexOf(b64[i + 1]);
    var c2 = b64[i + 2] === '=' ? -1 : chars.indexOf(b64[i + 2]);
    var c3 = b64[i + 3] === '=' ? -1 : chars.indexOf(b64[i + 3]);
    if (c0 < 0 || c1 < 0) return '';
    bytes.push((c0 << 2) | (c1 >> 4));
    if (c2 >= 0) bytes.push(((c1 & 15) << 4) | (c2 >> 2));
    if (c3 >= 0) bytes.push(((c2 & 3) << 6) | c3);
  }
  var s = '';
  for (var j = 0; j < bytes.length; j++) {
    var v = bytes[j];
    if (v < 0x80) {
      s += String.fromCharCode(v);
    } else if (v < 0xe0 && j + 1 < bytes.length) {
      s += String.fromCharCode(((v & 0x1f) << 6) | (bytes[++j] & 0x3f));
    } else if (v < 0xf0 && j + 2 < bytes.length) {
      s += String.fromCharCode(((v & 0x0f) << 12) | ((bytes[++j] & 0x3f) << 6) | (bytes[++j] & 0x3f));
    } else if (j + 3 < bytes.length) {
      var cp = (((v & 0x07) << 18) | ((bytes[++j] & 0x3f) << 12) | ((bytes[++j] & 0x3f) << 6) | (bytes[++j] & 0x3f)) - 0x10000;
      s += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return s;
}

function constantTimeEqual(a, b) {
  var sa = String(a === null || a === undefined ? '' : a);
  var sb = String(b === null || b === undefined ? '' : b);
  var maxLen = Math.max(sa.length, sb.length);
  var diff = sa.length ^ sb.length;
  for (var i = 0; i < maxLen; i++) {
    var ca = i < sa.length ? sa.charCodeAt(i) : 0;
    var cb = i < sb.length ? sb.charCodeAt(i) : 0;
    diff |= (ca ^ cb);
  }
  return diff === 0;
}

var SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];

function rotr(x, n) {
  return (x >>> n) | (x << (32 - n));
}

function sha256Bytes(inputBytes) {
  var msg = inputBytes.slice();
  var bitLen = msg.length * 8;
  msg.push(0x80);
  while ((msg.length % 64) !== 56) msg.push(0);
  var hi = Math.floor(bitLen / 0x100000000);
  var lo = bitLen >>> 0;
  msg.push((hi >>> 24) & 0xff, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff);
  msg.push((lo >>> 24) & 0xff, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff);

  var H = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ];
  var W = new Array(64);

  for (var offset = 0; offset < msg.length; offset += 64) {
    for (var i = 0; i < 16; i++) {
      var idx = offset + i * 4;
      W[i] = ((msg[idx] << 24) | (msg[idx + 1] << 16) | (msg[idx + 2] << 8) | msg[idx + 3]) >>> 0;
    }
    for (var i = 16; i < 64; i++) {
      var s0 = (rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3)) >>> 0;
      var s1 = (rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10)) >>> 0;
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    var a = H[0], b = H[1], c = H[2], d = H[3];
    var e = H[4], f = H[5], g = H[6], h = H[7];
    for (var i = 0; i < 64; i++) {
      var S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      var ch = ((e & f) ^ ((~e) & g)) >>> 0;
      var temp1 = (h + S1 + ch + SHA256_K[i] + W[i]) >>> 0;
      var S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      var maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      var temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e;
      e = (d + temp1) >>> 0;
      d = c; c = b; b = a;
      a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }

  var out = [];
  for (var j = 0; j < 8; j++) {
    out.push((H[j] >>> 24) & 0xff, (H[j] >>> 16) & 0xff, (H[j] >>> 8) & 0xff, H[j] & 0xff);
  }
  return out;
}

function sha1Bytes(inputBytes) {
  var msg = inputBytes.slice();
  var bitLen = msg.length * 8;
  msg.push(0x80);
  while ((msg.length % 64) !== 56) msg.push(0);
  var hi = Math.floor(bitLen / 0x100000000);
  var lo = bitLen >>> 0;
  msg.push((hi >>> 24) & 0xff, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff);
  msg.push((lo >>> 24) & 0xff, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff);

  var h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  var W = new Array(80);

  for (var offset = 0; offset < msg.length; offset += 64) {
    for (var i = 0; i < 16; i++) {
      var idx = offset + i * 4;
      W[i] = ((msg[idx] << 24) | (msg[idx + 1] << 16) | (msg[idx + 2] << 8) | msg[idx + 3]) >>> 0;
    }
    for (var i = 16; i < 80; i++) {
      var v = W[i - 3] ^ W[i - 8] ^ W[i - 14] ^ W[i - 16];
      W[i] = ((v << 1) | (v >>> 31)) >>> 0;
    }
    var a = h0, b = h1, c = h2, d = h3, e = h4;
    for (var i = 0; i < 80; i++) {
      var f, k;
      if (i < 20) {
        f = ((b & c) | ((~b) & d)) >>> 0;
        k = 0x5a827999;
      } else if (i < 40) {
        f = (b ^ c ^ d) >>> 0;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = ((b & c) | (b & d) | (c & d)) >>> 0;
        k = 0x8f1bbcdc;
      } else {
        f = (b ^ c ^ d) >>> 0;
        k = 0xca62c1d6;
      }
      var temp = (((a << 5) | (a >>> 27)) + f + e + k + W[i]) >>> 0;
      e = d; d = c; c = ((b << 30) | (b >>> 2)) >>> 0; b = a; a = temp;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }

  var hs = [h0, h1, h2, h3, h4];
  var out = [];
  for (var j = 0; j < 5; j++) {
    out.push((hs[j] >>> 24) & 0xff, (hs[j] >>> 16) & 0xff, (hs[j] >>> 8) & 0xff, hs[j] & 0xff);
  }
  return out;
}

function hmacBytes(hashFn, keyBytes, msgBytes) {
  var blockSize = 64;
  var key = keyBytes.length > blockSize ? hashFn(keyBytes) : keyBytes.slice();
  while (key.length < blockSize) key.push(0);
  var ipad = new Array(blockSize);
  var opad = new Array(blockSize);
  for (var i = 0; i < blockSize; i++) {
    ipad[i] = key[i] ^ 0x36;
    opad[i] = key[i] ^ 0x5c;
  }
  var inner = hashFn(ipad.concat(msgBytes));
  return hashFn(opad.concat(inner));
}

function hmacSha256Bytes(keyBytes, msgBytes) {
  return hmacBytes(sha256Bytes, keyBytes, msgBytes);
}

function hmacSha1Bytes(keyBytes, msgBytes) {
  return hmacBytes(sha1Bytes, keyBytes, msgBytes);
}

function pbkdf2Sha256Hex(passwordStr, saltHex, iterations) {
  var passBytes = utf8ToBytes(passwordStr);
  var saltBytes = hexToBytes(saltHex);
  var iters = Math.max(1, parseInt(iterations, 10) || DEFAULT_PBKDF2_ITERATIONS);

  // DK length = 32 bytes (1 SHA-256 block)
  var blockInput = saltBytes.concat([0, 0, 0, 1]);
  var u = hmacSha256Bytes(passBytes, blockInput);
  var t = u.slice();
  for (var i = 1; i < iters; i++) {
    u = hmacSha256Bytes(passBytes, u);
    for (var j = 0; j < 32; j++) {
      t[j] ^= u[j];
    }
  }
  return bytesToHex(t);
}

function base32Decode(str) {
  var alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  var clean = String(str || '').toUpperCase().replace(/=+$/g, '').replace(/[^A-Z2-7]/g, '');
  var bits = 0;
  var value = 0;
  var out = [];
  for (var i = 0; i < clean.length; i++) {
    var idx = alphabet.indexOf(clean.charAt(i));
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 3. RFC 6238 TOTP & BACKUP RECOVERY CODES
// ---------------------------------------------------------------------------
function generateTotp(secretBase32, counter) {
  var keyBytes = base32Decode(secretBase32);
  if (!keyBytes.length) return '';
  var c = Math.floor(Number(counter));
  var hi = Math.floor(c / 0x100000000);
  var lo = c >>> 0;
  var counterBytes = [
    (hi >>> 24) & 0xff, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff,
    (lo >>> 24) & 0xff, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff
  ];
  var digest = hmacSha1Bytes(keyBytes, counterBytes);
  var offset = digest[digest.length - 1] & 0x0f;
  var binCode = (
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff)
  ) >>> 0;
  var otp = String(binCode % 1000000);
  while (otp.length < 6) otp = '0' + otp;
  return otp;
}

function verifyTotpWithWindow(secretBase32, codeStr, nowMs, lastUsedStep) {
  var normalized = String(codeStr || '').replace(/[\s-]/g, '');
  if (!/^\d{6}$/.test(normalized)) {
    return { valid: false, step: -1 };
  }
  var currentStep = Math.floor((nowMs || Date.now()) / 1000 / 30);
  var lastStepNum = parseInt(lastUsedStep, 10);
  if (isNaN(lastStepNum)) lastStepNum = -1;

  // Evaluate all 3 steps without early break to minimize timing differences
  var matchedStep = -1;
  for (var delta = -1; delta <= 1; delta++) {
    var step = currentStep + delta;
    if (step < 0) continue;
    var expected = generateTotp(secretBase32, step);
    if (constantTimeEqual(normalized, expected) && step > lastStepNum) {
      matchedStep = step;
    }
  }
  return { valid: matchedStep >= 0, step: matchedStep };
}

function verifyAndConsumeBackupCode(codeStr, props) {
  var normalized = String(codeStr || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!normalized || normalized.length < 8) {
    return { valid: false, remaining: -1 };
  }
  var rawList = props.getProperty('BACKUP_CODE_HASHES') || '[]';
  var entries = [];
  try {
    entries = JSON.parse(rawList);
    if (!Array.isArray(entries)) entries = [];
  } catch (e) {
    entries = [];
  }
  var matchIdx = -1;
  for (var i = 0; i < entries.length; i++) {
    var entry = entries[i];
    if (!entry || !entry.salt || !entry.hash) continue;
    var computed = bytesToHex(sha256Bytes(utf8ToBytes(String(entry.salt) + normalized)));
    if (constantTimeEqual(computed, String(entry.hash).toLowerCase())) {
      matchIdx = i;
    }
  }
  if (matchIdx >= 0) {
    entries.splice(matchIdx, 1);
    props.setProperty('BACKUP_CODE_HASHES', JSON.stringify(entries));
    return { valid: true, remaining: entries.length };
  }
  return { valid: false, remaining: entries.length };
}

// ---------------------------------------------------------------------------
// 4. HMAC-SHA256 SESSION TOKENS & REVOCATION
// ---------------------------------------------------------------------------
function generateRandomHex(numBytes) {
  var out = '';
  for (var i = 0; i < numBytes; i++) {
    var b = Math.floor(Math.random() * 256);
    if (typeof Utilities !== 'undefined' && Utilities.getUuid) {
      // Mix UUID entropy when running inside Google Apps Script
      var u = Utilities.getUuid().replace(/-/g, '');
      b ^= parseInt(u.slice((i * 2) % 30, ((i * 2) % 30) + 2), 16);
    }
    b &= 0xff;
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

function createSessionToken(secretHex, ttlSeconds, nowMs) {
  var nowSec = Math.floor((nowMs || Date.now()) / 1000);
  var ttl = Math.max(60, parseInt(ttlSeconds, 10) || DEFAULT_SESSION_TTL_SEC);
  var payload = {
    iat: nowSec,
    exp: nowSec + ttl,
    jti: generateRandomHex(16)
  };
  var payloadB64 = bytesToBase64Url(utf8ToBytes(JSON.stringify(payload)));
  var sigHex = bytesToHex(hmacSha256Bytes(hexToBytes(secretHex), utf8ToBytes(payloadB64)));
  return {
    token: payloadB64 + '.' + sigHex,
    expiresAt: payload.exp * 1000,
    payload: payload
  };
}

function verifySessionToken(token, secretHex, nowMs, cacheObj) {
  var raw = String(token || '').trim();
  var dotIdx = raw.indexOf('.');
  if (dotIdx <= 0) return { valid: false, reason: 'malformed' };
  var payloadB64 = raw.slice(0, dotIdx);
  var sigHex = raw.slice(dotIdx + 1);
  if (!payloadB64 || !sigHex) return { valid: false, reason: 'malformed' };

  var expectedSig = bytesToHex(hmacSha256Bytes(hexToBytes(secretHex), utf8ToBytes(payloadB64)));
  if (!constantTimeEqual(sigHex.toLowerCase(), expectedSig.toLowerCase())) {
    return { valid: false, reason: 'signature' };
  }

  var payload;
  try {
    payload = JSON.parse(base64UrlToUtf8(payloadB64));
  } catch (e) {
    return { valid: false, reason: 'payload' };
  }
  if (!payload || !payload.exp || !payload.jti) {
    return { valid: false, reason: 'claims' };
  }

  var nowSec = Math.floor((nowMs || Date.now()) / 1000);
  if (nowSec >= Number(payload.exp)) {
    return { valid: false, reason: 'expired' };
  }

  if (cacheObj && cacheObj.get('revoked_' + payload.jti)) {
    return { valid: false, reason: 'revoked' };
  }
  return { valid: true, payload: payload };
}

// ---------------------------------------------------------------------------
// 5. LOCKOUT POLICY & GOOGLE DRIVE BUNDLE STORAGE
// ---------------------------------------------------------------------------
function computeLockoutDurationMs(failedAttempts) {
  if (failedAttempts >= 15) return 240 * 60 * 1000; // 4 hours
  if (failedAttempts >= 10) return 60 * 60 * 1000;  // 1 hour
  if (failedAttempts >= 5) return 15 * 60 * 1000;   // 15 minutes
  return 0;
}

function getOrFindBundleFile_(props) {
  var fileId = props.getProperty('BUNDLE_FILE_ID') || '';
  if (fileId) {
    try {
      var byId = DriveApp.getFileById(fileId);
      if (byId && !byId.isTrashed()) return byId;
    } catch (e) {
      // Fall through to name lookup
    }
  }
  var iter = DriveApp.getFilesByName(BUNDLE_FILENAME);
  var newest = null;
  while (iter.hasNext()) {
    var f = iter.next();
    if (f.isTrashed()) continue;
    if (!newest || f.getLastUpdated().getTime() > newest.getLastUpdated().getTime()) {
      newest = f;
    }
  }
  if (newest) {
    props.setProperty('BUNDLE_FILE_ID', newest.getId());
  }
  return newest;
}

function readPrivateBundleFromDrive_(props) {
  var file = getOrFindBundleFile_(props);
  if (!file) {
    return { found: false, bundle: null, fileId: '' };
  }
  var raw = file.getBlob().getDataAsString('UTF-8');
  var parsed = JSON.parse(raw);
  return { found: true, bundle: parsed, fileId: file.getId() };
}

function writePrivateBundleToDrive_(props, encryptedBundle) {
  var contentStr = JSON.stringify(encryptedBundle);
  var file = getOrFindBundleFile_(props);
  if (file) {
    file.setContent(contentStr);
    return file.getId();
  }
  var created = DriveApp.createFile(BUNDLE_FILENAME, contentStr, MimeType.PLAIN_TEXT);
  props.setProperty('BUNDLE_FILE_ID', created.getId());
  return created.getId();
}

// ---------------------------------------------------------------------------
// 5B. PRIVATE MESSAGE (DROP) CHANNEL — SERVER-SIDE HASH VERIFICATION & DRIVE
// ---------------------------------------------------------------------------
function normalizeDropAnswer_(val) {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\u0600-\u06FF\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hashDropSecret_(normalizedVal, salt) {
  return bytesToHex(sha256Bytes(utf8ToBytes(String(salt || '') + ':' + String(normalizedVal || ''))));
}

function verifyDropAgainstHashList_(rawInput, salt, hashesJson) {
  var norm = normalizeDropAnswer_(rawInput);
  if (!norm || !salt || !hashesJson) return false;
  var hashes;
  try {
    hashes = JSON.parse(hashesJson);
  } catch (e) {
    return false;
  }
  if (!Array.isArray(hashes) || !hashes.length) return false;
  var computed = hashDropSecret_(norm, salt);
  var matched = false;
  // Compare every entry (no early exit) with constant-time equality
  for (var i = 0; i < hashes.length; i++) {
    if (constantTimeEqual(computed, String(hashes[i] || '').toLowerCase())) {
      matched = true;
    }
  }
  return matched;
}

function getOrFindDropMessagesFile_(props) {
  var cachedId = props.getProperty('DROP_MESSAGES_FILE_ID') || '';
  if (cachedId) {
    try {
      var byId = DriveApp.getFileById(cachedId);
      if (byId && !byId.isTrashed()) {
        return byId;
      }
    } catch (e) {
      // Fall through to name lookup
    }
  }
  var iter = DriveApp.getFilesByName(DROP_MESSAGES_FILENAME);
  if (iter.hasNext()) {
    var f = iter.next();
    props.setProperty('DROP_MESSAGES_FILE_ID', f.getId());
    return f;
  }
  return null;
}

function readDropMessagesFromDrive_(props) {
  var file = getOrFindDropMessagesFile_(props);
  if (!file) return [];
  try {
    var raw = file.getBlob().getDataAsString('UTF-8');
    var parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function writeDropMessagesToDrive_(props, messages) {
  var contentStr = JSON.stringify(Array.isArray(messages) ? messages : []);
  var file = getOrFindDropMessagesFile_(props);
  if (file) {
    file.setContent(contentStr);
    return file.getId();
  }
  var created = DriveApp.createFile(DROP_MESSAGES_FILENAME, contentStr, MimeType.PLAIN_TEXT);
  props.setProperty('DROP_MESSAGES_FILE_ID', created.getId());
  return created.getId();
}

function generateDropSalt_() {
  var seed = (typeof Utilities !== 'undefined' && Utilities.getUuid)
    ? Utilities.getUuid() + ':' + Date.now()
    : String(Math.random()) + ':' + Date.now();
  return bytesToHex(sha256Bytes(utf8ToBytes(seed))).slice(0, 32);
}

function handleDropConfigAction_(props) {
  var question = String(props.getProperty('DROP_QUESTION') || '').trim();
  var ansHashes = props.getProperty('DROP_ANSWER_HASHES') || '';
  var codeHashes = props.getProperty('DROP_INVITE_CODE_HASHES') || '';
  var hasQuestion = Boolean(question && ansHashes && ansHashes !== '[]');
  var hasInviteCodes = Boolean(codeHashes && codeHashes !== '[]');
  return jsonResponse_({
    ok: true,
    enabled: Boolean(hasQuestion || hasInviteCodes),
    question: hasQuestion ? question : '',
    hasQuestion: hasQuestion,
    hasInviteCodes: hasInviteCodes
  });
}

function handleConfigureDropAction_(req, props) {
  var salt = props.getProperty('DROP_VERIFY_SALT') || generateDropSalt_();
  props.setProperty('DROP_VERIFY_SALT', salt);

  if (typeof req.question === 'string') {
    props.setProperty('DROP_QUESTION', req.question.trim().slice(0, 300));
  }
  if (typeof req.destinationEmail === 'string' && req.destinationEmail.trim()) {
    props.setProperty('DROP_NOTIFY_EMAIL', req.destinationEmail.trim().slice(0, 180));
  }

  var answerCount = 0;
  var existingAns = props.getProperty('DROP_ANSWER_HASHES') || '[]';
  if (Array.isArray(req.answers) && req.answers.length > 0) {
    var ansHashes = [];
    for (var i = 0; i < req.answers.length; i++) {
      var na = normalizeDropAnswer_(req.answers[i]);
      if (na) ansHashes.push(hashDropSecret_(na, salt));
    }
    if (ansHashes.length > 0) {
      props.setProperty('DROP_ANSWER_HASHES', JSON.stringify(ansHashes));
      answerCount = ansHashes.length;
    }
  } else {
    try { answerCount = JSON.parse(existingAns).length || 0; } catch (e) { answerCount = 0; }
  }

  var codeCount = 0;
  var existingCodes = props.getProperty('DROP_INVITE_CODE_HASHES') || '[]';
  if (Array.isArray(req.inviteCodes) && req.inviteCodes.length > 0) {
    var codeHashes = [];
    for (var j = 0; j < req.inviteCodes.length; j++) {
      var nc = normalizeDropAnswer_(req.inviteCodes[j]);
      if (nc) codeHashes.push(hashDropSecret_(nc, salt));
    }
    if (codeHashes.length > 0) {
      props.setProperty('DROP_INVITE_CODE_HASHES', JSON.stringify(codeHashes));
      codeCount = codeHashes.length;
    }
  } else {
    try { codeCount = JSON.parse(existingCodes).length || 0; } catch (e) { codeCount = 0; }
  }

  var hasQuestion = Boolean((props.getProperty('DROP_QUESTION') || '').trim() && answerCount > 0);
  return jsonResponse_({
    ok: true,
    hasQuestion: hasQuestion,
    answerCount: answerCount,
    inviteCodeCount: codeCount
  });
}

function handleSubmitDropAction_(req, props, cache, nowMs) {
  // Honeypot trap — reject bots silently with generic error
  if (req && String(req.website || '').trim()) {
    return jsonResponse_({ ok: false, error: 'Unable to submit message.' });
  }

  var failCount = parseInt((cache && cache.get('drop_fail_count')) || '0', 10) || 0;
  if (failCount >= DROP_MAX_FAILS_WINDOW) {
    return jsonResponse_({
      ok: false,
      rateLimited: true,
      error: 'Too many failed verification attempts. Please try again later.'
    });
  }

    var mode = String((req && req.mode) || 'question').trim().toLowerCase();
    if (mode !== 'code' && mode !== 'question') mode = 'question';
    var verification = String((req && req.verification) || '').trim();
    var senderName = String((req && req.senderName) || '').trim().slice(0, 120);
    var senderContact = String((req && req.senderContact) || '').trim().slice(0, 160);
    var subject = String((req && req.subject) || 'Private Message').trim().slice(0, 200);
    var message = String((req && req.message) || '').trim().slice(0, 5000);
    var reqThreadId = String((req && req.threadId) || '').trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
    var volleyNumber = Math.max(1, Math.min(99, parseInt((req && req.volleyNumber) || '1', 10) || 1));
    var volleySlot = String((req && req.volleySlot) || '').trim().replace(/[^a-z0-9_]/gi, '').slice(0, 32);
    var volleyQuestion = String((req && req.volleyQuestion) || '').trim().slice(0, 400);
    var volleyAnswer = String((req && req.volleyAnswer) || '').trim().slice(0, 500);

  if (!senderName || !senderContact || !message || !verification) {
    return jsonResponse_({ ok: false, error: 'Please complete all required fields.' });
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var salt = props.getProperty('DROP_VERIFY_SALT') || '';
    var hashesJson = mode === 'code'
      ? (props.getProperty('DROP_INVITE_CODE_HASHES') || '')
      : (props.getProperty('DROP_ANSWER_HASHES') || '');

    var verified = verifyDropAgainstHashList_(verification, salt, hashesJson);
    if (!verified) {
      if (cache) {
        cache.put('drop_fail_count', String(failCount + 1), DROP_RATE_WINDOW_SEC);
      }
      return jsonResponse_({
        ok: false,
        error: "Verification didn't match. Please double-check your answer or invite code."
      });
    }

    var tsIso = new Date(nowMs).toISOString();
    var refId = 'MSG-' + nowMs.toString(36).toUpperCase();
    var threadId = reqThreadId || refId;
    var dateFmt = (typeof Utilities !== 'undefined' && Utilities.formatDate)
      ? Utilities.formatDate(new Date(nowMs), 'UTC', 'MMM d, yyyy')
      : tsIso.slice(0, 10);
    var fingerprint = 'VERIFIED-' + bytesToHex(sha256Bytes(utf8ToBytes(nowMs + ':' + senderName + ':' + message))).slice(0, 12).toUpperCase();

    var record = {
      id: nowMs,
      referenceId: refId,
      threadId: threadId,
      volleyNumber: volleyNumber,
      volleySlot: volleySlot,
      volleyQuestion: volleyQuestion,
      volleyAnswer: volleyAnswer,
      usedSlots: volleySlot ? [volleySlot] : [],
      sentReplies: [],
      sender: senderName,
      email: senderContact,
      tag: mode === 'code' ? 'Invited Contact' : 'Verified Contact',
      subject: subject,
      body: message,
      date: dateFmt,
      timestamp: tsIso,
      verifiedVia: mode,
      unread: true,
      starred: false,
      fingerprint: fingerprint
    };

    var existing = readDropMessagesFromDrive_(props);
    existing.unshift(record);
    if (existing.length > 250) {
      existing = existing.slice(0, 250);
    }
    writeDropMessagesToDrive_(props, existing);

    var emailed = false;
    var receiptEmailed = false;
    var notifyEmail = String(props.getProperty('DROP_NOTIFY_EMAIL') || '').trim();
    var senderIsEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(senderContact);
    if (notifyEmail && typeof MailApp !== 'undefined' && MailApp.sendEmail) {
      try {
        var notifLines = [
          'New verified private message received via iebeid.github.io',
          '',
          'From: ' + senderName + ' (' + senderContact + ')',
          'Verified via: ' + (mode === 'code' ? 'Invite Code' : 'Personal Question'),
          'Thread: ' + threadId + ' | Volley: ' + volleyNumber,
          'Reference: ' + refId,
          'Time: ' + tsIso,
          '----------------------------------------',
          ''
        ];
        if (volleyAnswer) {
          var prevNum = Math.max(1, volleyNumber - 1);
          notifLines.push('[A' + prevNum + '] ' + volleyAnswer);
          notifLines.push('');
        }
        notifLines.push(message);
        if (volleyQuestion) {
          notifLines.push('');
          notifLines.push('[V' + volleyNumber + '] ' + volleyQuestion + (volleySlot ? ' (slot: ' + volleySlot + ')' : ''));
        }
        var mailOpts = {
          to: notifyEmail,
          subject: '[Private Message] ' + subject + (volleyNumber > 1 ? ' [Volley ' + volleyNumber + ']' : '') + ' — from ' + senderName,
          body: notifLines.join('\n')
        };
        if (senderIsEmail) {
          mailOpts.replyTo = senderContact;
        }
        MailApp.sendEmail(mailOpts);
        emailed = true;
      } catch (mailErr) {
        // Drive copy is already saved; don't fail the visitor response
        emailed = false;
      }
    }

    // Automatic confirmation receipt email to the sender (never repeats private answers or secrets)
    if (senderIsEmail && typeof MailApp !== 'undefined' && MailApp.sendEmail) {
      try {
        var receiptLines = [
          'Hello ' + senderName + ',',
          '',
          'Thank you — your private message has been verified and delivered to Dr. Islam Akef Ebeid.',
          '',
          'Reference: ' + refId,
          'Thread: ' + threadId + ' | Volley: ' + volleyNumber,
          'Sent: ' + tsIso,
          ''
        ];
        if (volleyQuestion) {
          receiptLines.push('Your V' + volleyNumber + ' verification challenge was attached with your message so Dr. Islam can answer it in his reply along with a fresh challenge.');
          receiptLines.push('');
        }
        receiptLines.push('You can reply directly to this thread once Dr. Islam responds.');
        receiptLines.push('');
        receiptLines.push('— iebeid.github.io Private Message');
        var receiptOpts = {
          to: senderContact,
          subject: 'Message received: ' + subject + ' (' + refId + ')',
          body: receiptLines.join('\n')
        };
        if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(notifyEmail)) {
          receiptOpts.replyTo = notifyEmail;
        }
        MailApp.sendEmail(receiptOpts);
        receiptEmailed = true;
      } catch (receiptErr) {
        receiptEmailed = false;
      }
    }

    return jsonResponse_({
      ok: true,
      referenceId: refId,
      threadId: threadId,
      volleyNumber: volleyNumber,
      timestamp: tsIso,
      emailed: emailed,
      receiptEmailed: receiptEmailed
    });
  } finally {
    lock.releaseLock();
  }
}

function handleFetchDropMessagesAction_(props) {
  return jsonResponse_({
    ok: true,
    messages: readDropMessagesFromDrive_(props)
  });
}

function handleSendReplyAction_(req, props) {
  var to = String((req && req.to) || '').trim().slice(0, 180);
  var subject = String((req && req.subject) || 'Re: Private Message').trim().slice(0, 200);
  var body = String((req && req.body) || '').trim().slice(0, 8000);
  var threadId = String((req && req.threadId) || '').trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
  var volleyNumber = parseInt((req && req.volleyNumber) || '0', 10) || 0;
  var volleySlot = String((req && req.volleySlot) || '').trim().replace(/[^a-z0-9_]/gi, '').slice(0, 32);

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    return jsonResponse_({ ok: false, error: 'Please provide a valid recipient email address.' });
  }
  if (!body) {
    return jsonResponse_({ ok: false, error: 'Message body is required.' });
  }
  if (typeof MailApp === 'undefined' || !MailApp.sendEmail) {
    return jsonResponse_({ ok: false, error: 'MailApp is not available in this environment.' });
  }

  try {
    var mailOpts = {
      to: to,
      subject: subject || 'Re: Private Message',
      body: body
    };
    var notifyEmail = String(props.getProperty('DROP_NOTIFY_EMAIL') || '').trim();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(notifyEmail)) {
      mailOpts.replyTo = notifyEmail;
    }
    MailApp.sendEmail(mailOpts);
    var resObj = {
      ok: true,
      sentAt: new Date().toISOString()
    };
    if (threadId) resObj.threadId = threadId;
    if (volleyNumber > 0) resObj.volleyNumber = volleyNumber;
    if (volleySlot) resObj.volleySlot = volleySlot;
    return jsonResponse_(resObj);
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: 'Failed to send email: ' + String(err && err.message ? err.message : err)
    });
  }
}

// ---------------------------------------------------------------------------
// 6. HTTP HANDLERS (doGet / doPost)
// ---------------------------------------------------------------------------
function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  var action = (e && e.parameter && e.parameter.action) ? String(e.parameter.action).trim() : '';
  if (action === 'drop_config') {
    return handleDropConfigAction_(PropertiesService.getScriptProperties());
  }
  return jsonResponse_({
    ok: true,
    service: 'Portal 2FA Gateway',
    version: GATEWAY_VERSION,
    note: 'Send POST requests with text/plain JSON body.'
  });
}

function doPost(e) {
  try {
    var rawBody = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    var req;
    try {
      req = JSON.parse(rawBody);
    } catch (parseErr) {
      return jsonResponse_({ ok: false, error: 'Malformed JSON request body.' });
    }
    var action = String((req && req.action) || '').trim();
    var props = PropertiesService.getScriptProperties();
    var cache = CacheService.getScriptCache();
    var nowMs = Date.now();

    if (action === 'ping') {
      var configured = Boolean(
        props.getProperty('AUTH_PASSWORD_HASH') &&
        props.getProperty('AUTH_PASSWORD_SALT') &&
        props.getProperty('TOTP_SECRET') &&
        props.getProperty('SESSION_HMAC_SECRET')
      );
      var lockoutUntil = parseInt(props.getProperty('LOCKOUT_UNTIL_MS') || '0', 10) || 0;
      var locked = nowMs < lockoutUntil;
      var retryAfterSec = locked ? Math.ceil((lockoutUntil - nowMs) / 1000) : 0;
      var hasBundleFile = false;
      try {
        hasBundleFile = Boolean(getOrFindBundleFile_(props));
      } catch (driveErr) {
        hasBundleFile = false;
      }
      var mailAuthorized = false;
      var mailQuotaRemaining = 0;
      var mailError = '';
      if (typeof MailApp !== 'undefined' && MailApp.getRemainingDailyQuota) {
        try {
          mailQuotaRemaining = MailApp.getRemainingDailyQuota();
          mailAuthorized = true;
        } catch (err) {
          mailAuthorized = false;
          mailQuotaRemaining = 0;
          mailError = String(err && err.message ? err.message : err);
        }
      } else {
        mailError = 'MailApp is not available in this environment.';
      }
      var pingRes = {
        ok: true,
        version: GATEWAY_VERSION,
        configured: configured,
        hasBundleFile: hasBundleFile,
        locked: locked,
        retryAfterSec: retryAfterSec,
        supportsSendReply: true,
        mailAuthorized: mailAuthorized,
        mailQuotaRemaining: mailQuotaRemaining
      };
      if (mailError) {
        pingRes.mailError = mailError;
      }
      return jsonResponse_(pingRes);
    }

    if (action === 'login') {
      return handleLoginAction_(req, props, nowMs);
    }

    if (action === 'drop_config') {
      return handleDropConfigAction_(props);
    }

    if (action === 'submit_drop') {
      return handleSubmitDropAction_(req, props, cache, nowMs);
    }

    var sessionSecret = props.getProperty('SESSION_HMAC_SECRET') || '';
    if (!sessionSecret) {
      return jsonResponse_({ ok: false, error: '2FA Gateway is not configured yet.' });
    }

    if (action === 'logout') {
      var tokenCheck = verifySessionToken(req.sessionToken, sessionSecret, nowMs, cache);
      if (tokenCheck.valid && tokenCheck.payload && tokenCheck.payload.jti) {
        var remainingSec = Math.max(60, Math.min(MAX_CACHE_TTL_SEC, tokenCheck.payload.exp - Math.floor(nowMs / 1000)));
        cache.put('revoked_' + tokenCheck.payload.jti, '1', remainingSec);
      }
      return jsonResponse_({ ok: true });
    }

    var authCheck = verifySessionToken(req.sessionToken, sessionSecret, nowMs, cache);
    if (!authCheck.valid) {
      return jsonResponse_({ ok: false, sessionExpired: true, error: 'Session expired or invalid. Please sign in again.' });
    }

    if (action === 'fetch_bundle') {
      var readRes = readPrivateBundleFromDrive_(props);
      if (!readRes.found || !readRes.bundle) {
        return jsonResponse_({ ok: false, error: 'Encrypted portal bundle not found in Google Drive (' + BUNDLE_FILENAME + ').' });
      }
      return jsonResponse_({
        ok: true,
        expiresAt: Number(authCheck.payload.exp) * 1000,
        bundle: readRes.bundle
      });
    }

    if (action === 'save_bundle') {
      var encBundle = req.encryptedBundle;
      if (!encBundle || encBundle.encrypted !== true || !encBundle.ciphertext || !encBundle.nonce || !encBundle.salt) {
        return jsonResponse_({ ok: false, error: 'Invalid encrypted bundle payload.' });
      }
      var savedFileId = writePrivateBundleToDrive_(props, encBundle);
      return jsonResponse_({
        ok: true,
        savedAt: new Date(nowMs).toISOString(),
        fileId: savedFileId
      });
    }

    if (action === 'configure_drop') {
      return handleConfigureDropAction_(req, props);
    }

    if (action === 'fetch_drop_messages') {
      return handleFetchDropMessagesAction_(props);
    }

    if (action === 'send_reply') {
      return handleSendReplyAction_(req, props);
    }

    return jsonResponse_({ ok: false, error: 'Unknown gateway action.' });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: String(err && err.message ? err.message : err)
    });
  }
}

function handleLoginAction_(req, props, nowMs) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var expectedHash = props.getProperty('AUTH_PASSWORD_HASH') || '';
    var expectedSalt = props.getProperty('AUTH_PASSWORD_SALT') || '';
    var iterations = parseInt(props.getProperty('AUTH_PASSWORD_ITERATIONS') || String(DEFAULT_PBKDF2_ITERATIONS), 10) || DEFAULT_PBKDF2_ITERATIONS;
    var totpSecret = props.getProperty('TOTP_SECRET') || '';
    var sessionSecret = props.getProperty('SESSION_HMAC_SECRET') || '';

    if (!expectedHash || !expectedSalt || !totpSecret || !sessionSecret) {
      return jsonResponse_({ ok: false, error: '2FA Gateway is not configured. Run configurePortalGateway() in Apps Script first.' });
    }

    var lockoutUntil = parseInt(props.getProperty('LOCKOUT_UNTIL_MS') || '0', 10) || 0;
    if (nowMs < lockoutUntil) {
      var retrySec = Math.ceil((lockoutUntil - nowMs) / 1000);
      return jsonResponse_({
        ok: false,
        locked: true,
        retryAfterSec: retrySec,
        error: 'Too many failed attempts. Locked for ' + Math.ceil(retrySec / 60) + ' minute(s).'
      });
    }

    var passcode = String((req && req.passcode) || '');
    var totpInput = String((req && req.totp) || '').trim();

    // Always compute PBKDF2 hash even if TOTP looks malformed to avoid timing/oracle leaks
    var computedHash = pbkdf2Sha256Hex(passcode, expectedSalt, iterations);
    var passwordOk = Boolean(passcode) && constantTimeEqual(computedHash, expectedHash.toLowerCase());

    var lastUsedStep = props.getProperty('LAST_USED_TOTP_STEP') || '-1';
    var totpCheck = verifyTotpWithWindow(totpSecret, totpInput, nowMs, lastUsedStep);
    var usedBackupCode = false;
    var remainingBackupCodes = -1;
    var secondFactorOk = totpCheck.valid;

    // Only attempt single-use backup code consumption when password is verified and TOTP didn't match
    // and input looks like a backup recovery code (contains letters/hyphens or length >= 8)
    var cleanedOtp = totpInput.replace(/[\s-]/g, '');
    var looksLikeBackup = cleanedOtp.length >= 8 || /[a-zA-Z]/.test(cleanedOtp);
    if (!secondFactorOk && passwordOk && looksLikeBackup) {
      var backupRes = verifyAndConsumeBackupCode(totpInput, props);
      if (backupRes.valid) {
        secondFactorOk = true;
        usedBackupCode = true;
        remainingBackupCodes = backupRes.remaining;
      }
    }

    if (!passwordOk || !secondFactorOk) {
      var failed = (parseInt(props.getProperty('FAILED_ATTEMPTS') || '0', 10) || 0) + 1;
      props.setProperty('FAILED_ATTEMPTS', String(failed));
      var lockMs = computeLockoutDurationMs(failed);
      if (lockMs > 0) {
        props.setProperty('LOCKOUT_UNTIL_MS', String(nowMs + lockMs));
        return jsonResponse_({
          ok: false,
          locked: true,
          retryAfterSec: Math.ceil(lockMs / 1000),
          attemptsRemaining: 0,
          error: 'Too many failed attempts. Gateway locked for ' + Math.round(lockMs / 60000) + ' minutes.'
        });
      }
      var remainingTries = Math.max(0, 5 - failed);
      return jsonResponse_({
        ok: false,
        locked: false,
        attemptsRemaining: remainingTries,
        error: 'Invalid passcode or authenticator code. (' + remainingTries + ' attempt(s) before lockout)'
      });
    }

    // Success: reset failure counters and record anti-replay TOTP step
    props.setProperty('FAILED_ATTEMPTS', '0');
    props.setProperty('LOCKOUT_UNTIL_MS', '0');
    if (totpCheck.valid && totpCheck.step >= 0) {
      props.setProperty('LAST_USED_TOTP_STEP', String(totpCheck.step));
    }

    var readRes = readPrivateBundleFromDrive_(props);
    if (!readRes.found || !readRes.bundle) {
      return jsonResponse_({
        ok: false,
        error: 'Authenticated, but ' + BUNDLE_FILENAME + ' was not found in your Google Drive. Sync it from your local repo first.'
      });
    }

    var ttlSec = (req && req.remember === true) ? REMEMBER_SESSION_TTL_SEC : DEFAULT_SESSION_TTL_SEC;
    var session = createSessionToken(sessionSecret, ttlSec, nowMs);

    return jsonResponse_({
      ok: true,
      sessionToken: session.token,
      expiresAt: session.expiresAt,
      usedBackupCode: usedBackupCode,
      remainingBackupCodes: remainingBackupCodes,
      bundle: readRes.bundle
    });
  } finally {
    lock.releaseLock();
  }
}

// Node.js unit-test export (ignored by Google Apps Script runtime)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    utf8ToBytes: utf8ToBytes,
    bytesToHex: bytesToHex,
    hexToBytes: hexToBytes,
    constantTimeEqual: constantTimeEqual,
    sha256Bytes: sha256Bytes,
    sha1Bytes: sha1Bytes,
    hmacSha256Bytes: hmacSha256Bytes,
    hmacSha1Bytes: hmacSha1Bytes,
    pbkdf2Sha256Hex: pbkdf2Sha256Hex,
    base32Decode: base32Decode,
    generateTotp: generateTotp,
    verifyTotpWithWindow: verifyTotpWithWindow,
    verifyAndConsumeBackupCode: verifyAndConsumeBackupCode,
    createSessionToken: createSessionToken,
    verifySessionToken: verifySessionToken,
    computeLockoutDurationMs: computeLockoutDurationMs,
    handleLoginAction_: handleLoginAction_,
    normalizeDropAnswer_: normalizeDropAnswer_,
    hashDropSecret_: hashDropSecret_,
    verifyDropAgainstHashList_: verifyDropAgainstHashList_,
    handleDropConfigAction_: handleDropConfigAction_,
    handleConfigureDropAction_: handleConfigureDropAction_,
    handleSubmitDropAction_: handleSubmitDropAction_,
    handleSendReplyAction_: handleSendReplyAction_,
    authorizeMailPermissions: authorizeMailPermissions
  };
}
