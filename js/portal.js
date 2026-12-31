/**
 * Dr. Islam Akef Ebeid - Personal Command Center & Portal Script
 * Aligned precisely with Chrome Bookmarks hierarchy:
 * 1. Work (185)
 * 2. Life (138)
 * 3. Tools (37)
 * 4. Dashboard (55) -> Houses "Daily Drivers & Quick Access"
 * 
 * Features:
 * - Dynamic addition & deletion of bookmarks with localStorage persistence
 * - Smart frequency & usage tracking (promotes most-used links into Quick Access)
 * - Pinned favorites, search highlighting, messaging hub, scratchpad, tasks
 * - Similarity & Relevance ranking search engine
 * - Top 20 Favorites live-updating section
 */

(function () {
    // Hydrate private portal slices if loaded separately via js/portal_data.js
    if (window.__PORTAL_DATABASE && typeof window.__PORTAL_DATABASE === 'object') {
        window.__SITE_DATABASE = Object.assign(window.__SITE_DATABASE || {}, window.__PORTAL_DATABASE);
    }

    // -------------------------------------------------------------------------
    // 1. STATE & CONSTANTS
    // -------------------------------------------------------------------------
    const PASSCODE_STORAGE_KEY = 'portal_master_passcode'; // legacy key cleared on upgrade
    const PASSCODE_VERIFIER_KEY = 'portal_master_verifier_v2';
    const PORTAL_LOCAL_REENC_PROJ_KEY = 'portal_reencrypted_projects_v1';
    const AUTH_SESSION_KEY = 'portal_auth_token';
    const SESSION_PASS_KEY = 'portal_session_pass_v1'; // Tab-scoped volatile sessionStorage only
    const DEFAULT_AUTH_GATEWAY_URL = '';
    const AUTH_GATEWAY_URL_KEY = 'portal_auth_gateway_url_v1';
    const SESSION_TOKEN_KEY = 'portal_2fa_session_token_v1';
    const SESSION_EXP_KEY = 'portal_2fa_session_exp_v1';
    const PINNED_STORAGE_KEY = 'portal_pinned_bookmarks';
    const SCRATCHPAD_KEY = 'portal_scratchpad_content';
    const BULLETIN_NOTES_KEY = 'portal_bulletin_notes_v1';
    const SCRATCHES_DB_KEY = 'portal_scratches_database';
    const YELLOW_PAGES_KEY = 'portal_yellow_pages_v1';
    const TASKS_KEY = 'portal_tasks_list';
    const DELETED_TASKS_KEY = 'portal_deleted_task_ids_v1';
    const MESSAGES_KEY = 'portal_messages_list';
    const CUSTOM_BM_KEY = 'portal_custom_bookmarks';
    const DELETED_BM_KEY = 'portal_deleted_bookmarks';
    const USAGE_STATS_KEY = 'portal_usage_stats';
    const REMEMBER_STORAGE_KEY = 'portal_remember_bookmarks';
    const HANDSHAKE_CONFIG_KEY = 'portal_handshake_config';

    const DEFAULT_HANDSHAKE_CONFIG = {
        passcode: '',
        question: "What is Dr. Islam's primary research lab / institution?",
        answers: ["TWU", "Texas Woman's University", "Data2AI4LifeSciences", "Data2AI4LifeSciences Lab"],
        destinationEmail: 'islam.akef@gmail.com'
    };

    let activeCategory = 'all';
    let activeSubfolder = null;
    let activeDashFilter = 'all';
    let searchQuery = '';
    let tabBookmarksSearchQuery = '';
    let aiSearchMode = false;
    let aiSearchTarget = 'dashboard';
    let aiMatchedIds = [];
    let selectedMessageId = null;
    let activeTaskFilter = 'all';
    let activeYpTypeFilter = 'all';
    let activeYpCategoryFilter = 'all';

    // -------------------------------------------------------------------------
    // 2. AUTHENTICATION & SECURITY (SQLite AES-256-GCM Vault + Local Override)
    // -------------------------------------------------------------------------
    let unlockedVaultSecrets = {};
    let portalServerCsrfToken = '';
    let localDevOfflineMode = false;
    let localDevScriptsLoaded = false;
    let portalSessionPasscode = (() => {
        try { return sessionStorage.getItem(SESSION_PASS_KEY) || null; } catch (e) { return null; }
    })();

    function isLocalhostRuntime() {
        const host = window.location.hostname;
        return host === '127.0.0.1' || host === 'localhost';
    }

    function getAuthGatewayUrl() {
        try {
            return (localStorage.getItem(AUTH_GATEWAY_URL_KEY) || DEFAULT_AUTH_GATEWAY_URL || '').trim();
        } catch (e) {
            return (DEFAULT_AUTH_GATEWAY_URL || '').trim();
        }
    }

    function setAuthGatewayUrl(url) {
        const clean = String(url || '').trim();
        if (!clean) {
            localStorage.removeItem(AUTH_GATEWAY_URL_KEY);
            return '';
        }
        const isValid = clean.startsWith('https://') || (isLocalhostRuntime() && clean.startsWith('http://'));
        if (!isValid) {
            throw new Error('Gateway URL must start with https://');
        }
        localStorage.setItem(AUTH_GATEWAY_URL_KEY, clean);
        return clean;
    }

    function getStoredSessionToken() {
        try {
            const tok = sessionStorage.getItem(SESSION_TOKEN_KEY) || '';
            const exp = Number(sessionStorage.getItem(SESSION_EXP_KEY) || '0');
            if (!tok || !exp || Date.now() >= (exp - 5000)) {
                return '';
            }
            return tok;
        } catch (e) {
            return '';
        }
    }

    function setStoredSessionToken(token, expiresAtMs) {
        try {
            if (token && expiresAtMs) {
                sessionStorage.setItem(SESSION_TOKEN_KEY, String(token));
                sessionStorage.setItem(SESSION_EXP_KEY, String(expiresAtMs));
            }
        } catch (e) { }
    }

    function clearStoredSessionToken() {
        try {
            sessionStorage.removeItem(SESSION_TOKEN_KEY);
            sessionStorage.removeItem(SESSION_EXP_KEY);
        } catch (e) { }
    }

    async function gatewayPost(payload) {
        const url = getAuthGatewayUrl();
        if (!url) {
            throw new Error('2FA Gateway URL is not configured.');
        }
        // Use text/plain so Google Apps Script Web Apps do not fail CORS preflight (OPTIONS)
        let resp;
        try {
            resp = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: JSON.stringify(payload || {}),
                redirect: 'follow',
            });
        } catch (err) {
            const rawMsg = (err && err.message) ? err.message : String(err);
            if (/failed to fetch|networkerror|load failed/i.test(rawMsg)) {
                const isDevUrl = /\/dev(\?|$)/i.test(url);
                const hint = isDevUrl
                    ? 'Your URL ends in /dev (test URL). Use the deployed /exec URL instead.'
                    : 'Check that: (1) Apps Script is deployed as a Web App ending in /exec with "Who has access: Anyone", (2) no ad-blocker/Brave Shields is blocking script.google.com, and (3) your browser is online.';
                throw new Error(`${rawMsg}. ${hint}`);
            }
            throw err;
        }
        const raw = await resp.text();
        let data;
        try {
            data = JSON.parse(raw);
        } catch (e) {
            throw new Error(`Gateway returned non-JSON response (HTTP ${resp.status}). Verify Apps Script is deployed with access "Anyone".`);
        }
        return data;
    }

    async function decryptPrivateBundleEnvelope(envelope, passcode) {
        if (!envelope || !passcode) return null;
        if (!envelope.encrypted && envelope.portal_database) {
            return envelope;
        }
        if (!envelope.ciphertext || !envelope.nonce || !envelope.salt) return null;
        if (!window.crypto || !window.crypto.subtle) return null;
        try {
            const enc = new TextEncoder();
            const salt = base64ToUint8Array(envelope.salt);
            const nonce = base64ToUint8Array(envelope.nonce);
            const ciphertext = base64ToUint8Array(envelope.ciphertext);
            const iterations = parseInt(envelope.iterations, 10) || 100000;
            const keyMaterial = await window.crypto.subtle.importKey(
                'raw', enc.encode(passcode), { name: 'PBKDF2' }, false, ['deriveKey']
            );
            const aesKey = await window.crypto.subtle.deriveKey(
                { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
                keyMaterial,
                { name: 'AES-GCM', length: 256 },
                false,
                ['decrypt']
            );
            const decrypted = await window.crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: nonce },
                aesKey,
                ciphertext
            );
            return JSON.parse(new TextDecoder().decode(decrypted));
        } catch (err) {
            return null;
        }
    }

    async function encryptPrivateBundleEnvelope(plainObj, passcode) {
        const enc = await encryptSqliteVaultEntry(JSON.stringify(plainObj), passcode);
        return {
            encrypted: true,
            schema: 'portal_private_bundle_v1',
            algorithm: 'AES-256-GCM',
            kdf: 'PBKDF2-SHA256',
            iterations: 100000,
            _generated_at: new Date().toISOString(),
            salt: enc.salt,
            nonce: enc.nonce,
            ciphertext: enc.ciphertext,
        };
    }

    function hydrateDecryptedPortalBundle(decryptedPayload) {
        if (!decryptedPayload || typeof decryptedPayload !== 'object') return false;
        const dbSlice = decryptedPayload.portal_database || decryptedPayload;
        if (dbSlice && typeof dbSlice === 'object') {
            window.__PORTAL_DATABASE = dbSlice;
            window.__SITE_DATABASE = Object.assign(window.__SITE_DATABASE || {}, dbSlice);
        }
        const bmSlice = decryptedPayload.portal_bookmarks;
        if (bmSlice && typeof bmSlice === 'object') {
            window.PORTAL_BOOKMARKS = bmSlice;
            window.PORTAL_BOOKMARKS_DATA = bmSlice;
        }
        try {
            if (typeof mergeBackendTasksIntoLocal === 'function') {
                mergeBackendTasksIntoLocal(true);
            }
        } catch (e) { }
        return true;
    }

    function loadScriptSequential(src) {
        return new Promise((resolve) => {
            const s = document.createElement('script');
            s.src = src;
            s.async = false;
            s.onload = () => resolve(true);
            s.onerror = () => resolve(false);
            document.head.appendChild(s);
        });
    }

    async function loadLocalDevDataScripts() {
        if (!isLocalhostRuntime()) return false;
        if (localDevScriptsLoaded && window.__PORTAL_DATABASE && window.PORTAL_BOOKMARKS) return true;
        const v = Date.now();
        const ok1 = window.PORTAL_BOOKMARKS ? true : await loadScriptSequential(`../../js/bookmarks_data.js?v=${v}`);
        const ok2 = window.__PORTAL_DATABASE ? true : await loadScriptSequential(`../../js/portal_data.js?v=${v}`);
        if (window.__PORTAL_DATABASE && typeof window.__PORTAL_DATABASE === 'object') {
            window.__SITE_DATABASE = Object.assign(window.__SITE_DATABASE || {}, window.__PORTAL_DATABASE);
        }
        localDevScriptsLoaded = Boolean(ok1 || ok2);
        return localDevScriptsLoaded;
    }

    async function ensurePortalCsrfToken() {
        if (portalServerCsrfToken) return portalServerCsrfToken;
        const host = window.location.hostname;
        if (host !== '127.0.0.1' && host !== 'localhost') return '';
        try {
            const resp = await fetch('/api/health', { cache: 'no-store' });
            if (resp.ok) {
                const data = await resp.json();
                if (data && data.csrf_token) {
                    portalServerCsrfToken = data.csrf_token;
                }
            }
        } catch (e) { }
        return portalServerCsrfToken;
    }

    async function portalServerPost(path, bodyObj) {
        const token = await ensurePortalCsrfToken();
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers['X-Portal-CSRF'] = token;
        return fetch(path, {
            method: 'POST',
            headers,
            body: JSON.stringify(bodyObj || {}),
        });
    }

    function getPlaintextProjectsBundle() {
        const b = (window.__PORTAL_DATABASE && window.__PORTAL_DATABASE.portal_projects_bundle)
            || (window.__SITE_DATABASE && window.__SITE_DATABASE.portal_projects_bundle)
            || null;
        return (b && Array.isArray(b.projects)) ? b : null;
    }

    function getCanonicalEncryptedProjectsBlob() {
        return (window.__PORTAL_DATABASE && window.__PORTAL_DATABASE.portal_projects_encrypted)
            || (window.__SITE_DATABASE && window.__SITE_DATABASE.portal_projects_encrypted)
            || null;
    }

    function getEncryptedProjectsBlob() {
        try {
            const localOverride = localStorage.getItem(PORTAL_LOCAL_REENC_PROJ_KEY);
            if (localOverride) {
                const parsed = JSON.parse(localOverride);
                if (parsed && parsed.ciphertext && parsed.nonce && parsed.salt) return parsed;
            }
        } catch (e) { }
        return getCanonicalEncryptedProjectsBlob();
    }

    async function decryptMasterProjectsWithCandidates(extraPasscodes = []) {
        const storedSessionPass = (() => {
            try { return sessionStorage.getItem(SESSION_PASS_KEY) || ''; } catch (e) { return ''; }
        })();
        const passCandidates = Array.from(new Set([
            ...extraPasscodes,
            portalSessionPasscode,
            storedSessionPass,
            unlockedVaultSecrets && unlockedVaultSecrets.master_passcode,
            typeof vaultMasterPassword !== 'undefined' ? vaultMasterPassword : null,
        ].map(p => (typeof p === 'string' ? p.trim() : '')).filter(Boolean)));

        if (!passCandidates.length) return null;

        let localBlob = null;
        try {
            const raw = localStorage.getItem(PORTAL_LOCAL_REENC_PROJ_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && parsed.ciphertext && parsed.nonce && parsed.salt) localBlob = parsed;
            }
        } catch (e) { }
        const canonicalBlob = getCanonicalEncryptedProjectsBlob();

        const blobs = [];
        if (localBlob) blobs.push({ blob: localBlob, isLocal: true });
        if (canonicalBlob && canonicalBlob !== localBlob) blobs.push({ blob: canonicalBlob, isLocal: false });

        for (const pass of passCandidates) {
            for (const entry of blobs) {
                const plain = await decryptSqliteVaultEntry(entry.blob, pass);
                if (plain) {
                    try {
                        const bundle = JSON.parse(plain);
                        // If a stale local re-encrypted blob failed but canonical succeeded, purge stale local override
                        if (!entry.isLocal && localBlob) {
                            try { localStorage.removeItem(PORTAL_LOCAL_REENC_PROJ_KEY); } catch (e) { }
                        }
                        return { bundle, passcode: pass };
                    } catch (e) { }
                }
            }
        }
        return null;
    }

    function base64ToUint8Array(b64) {
        const bin = atob(b64);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        return arr;
    }

    async function decryptSqliteVaultEntry(entry, passcode) {
        if (!entry || !entry.ciphertext || !entry.nonce || !entry.salt) return null;
        if (!window.crypto || !window.crypto.subtle) return null;
        try {
            const enc = new TextEncoder();
            const salt = base64ToUint8Array(entry.salt);
            const nonce = base64ToUint8Array(entry.nonce);
            const ciphertext = base64ToUint8Array(entry.ciphertext);
            const keyMaterial = await window.crypto.subtle.importKey(
                'raw', enc.encode(passcode), { name: 'PBKDF2' }, false, ['deriveKey']
            );
            const aesKey = await window.crypto.subtle.deriveKey(
                { name: 'PBKDF2', salt: salt, iterations: 100000, hash: 'SHA-256' },
                keyMaterial,
                { name: 'AES-GCM', length: 256 },
                false,
                ['decrypt']
            );
            const decrypted = await window.crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: nonce },
                aesKey,
                ciphertext
            );
            return new TextDecoder().decode(decrypted);
        } catch (err) {
            return null;
        }
    }

    async function unlockSqliteVault(passcode) {
        const vault = window.__SITE_DATABASE && window.__SITE_DATABASE.portal_vault;
        if (!vault || typeof vault !== 'object') return false;
        const masterEntry = vault.master_passcode;
        if (!masterEntry) return false;
        const plainMaster = await decryptSqliteVaultEntry(masterEntry, passcode);
        if (plainMaster === null) return false;

        unlockedVaultSecrets.master_passcode = plainMaster;
        for (const [k, v] of Object.entries(vault)) {
            if (k === 'master_passcode') continue;
            const dec = await decryptSqliteVaultEntry(v, passcode);
            if (dec !== null) unlockedVaultSecrets[k] = dec;
        }
        if (unlockedVaultSecrets.handshake_token || unlockedVaultSecrets.handshake_question) {
            const hydratedConfig = {
                passcode: unlockedVaultSecrets.handshake_token || DEFAULT_HANDSHAKE_CONFIG.passcode,
                question: unlockedVaultSecrets.handshake_question || DEFAULT_HANDSHAKE_CONFIG.question,
                answers: unlockedVaultSecrets.handshake_answers
                    ? unlockedVaultSecrets.handshake_answers.split(',').map(s => s.trim()).filter(Boolean)
                    : DEFAULT_HANDSHAKE_CONFIG.answers,
                destinationEmail: unlockedVaultSecrets.destination_email || DEFAULT_HANDSHAKE_CONFIG.destinationEmail
            };
            if (!localStorage.getItem(HANDSHAKE_CONFIG_KEY)) {
                localStorage.setItem(HANDSHAKE_CONFIG_KEY, JSON.stringify(hydratedConfig));
            }
        }
        return true;
    }

    async function createLocalPasscodeVerifier(passcode) {
        const payload = { verified: true, createdAt: Date.now() };
        const enc = new TextEncoder();
        const salt = window.crypto.getRandomValues(new Uint8Array(16));
        const iv = window.crypto.getRandomValues(new Uint8Array(12));
        const keyMaterial = await window.crypto.subtle.importKey(
            'raw', enc.encode(passcode), { name: 'PBKDF2' }, false, ['deriveKey']
        );
        const aesKey = await window.crypto.subtle.deriveKey(
            { name: 'PBKDF2', salt: salt, iterations: 100000, hash: 'SHA-256' },
            keyMaterial,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt']
        );
        const encrypted = await window.crypto.subtle.encrypt(
            { name: 'AES-GCM', iv: iv },
            aesKey,
            enc.encode(JSON.stringify(payload))
        );
        const toB64 = (arr) => btoa(String.fromCharCode(...arr));
        return {
            ciphertext: toB64(new Uint8Array(encrypted)),
            nonce: toB64(iv),
            salt: toB64(salt)
        };
    }

    function isAuthenticated() {
        if (!isLocalhostRuntime()) {
            try { localStorage.removeItem(AUTH_SESSION_KEY); } catch (e) { }
            return Boolean(window.__PORTAL_DATABASE && portalSessionPasscode && getStoredSessionToken());
        }
        const gwUrl = getAuthGatewayUrl();
        if (gwUrl && !localDevOfflineMode) {
            return Boolean(window.__PORTAL_DATABASE && portalSessionPasscode && getStoredSessionToken());
        }
        const hasSession = sessionStorage.getItem(AUTH_SESSION_KEY) === 'authenticated';
        if (!hasSession || !window.__PORTAL_DATABASE) return false;
        if (!getPlaintextProjectsBundle() && getEncryptedProjectsBlob() && !portalSessionPasscode) {
            return false;
        }
        return true;
    }

    async function authenticate(passcode, remember, totpCode) {
        if (!passcode) return { ok: false, error: 'Enter your Master Passcode.' };

        const gwUrl = getAuthGatewayUrl();
        if (!isLocalhostRuntime() && !gwUrl) {
            return { ok: false, error: 'Configure your 2FA Gateway URL below before unlocking the live portal.' };
        }

        // Primary 2FA Gateway Flow (required on live site; default on localhost if Gateway URL configured)
        if (gwUrl && !localDevOfflineMode) {
            const cleanOtp = String(totpCode || '').trim();
            if (!cleanOtp) {
                return { ok: false, error: 'Enter the 6-digit code from your phone authenticator app (or a backup recovery code).' };
            }
            let gwRes;
            try {
                gwRes = await gatewayPost({
                    action: 'login',
                    passcode: passcode,
                    totp: cleanOtp,
                    remember: Boolean(remember),
                });
            } catch (netErr) {
                const gwPanel = document.getElementById('gateway-config-panel');
                if (gwPanel) gwPanel.classList.remove('hidden');
                return { ok: false, error: `Could not reach 2FA Gateway: ${netErr.message}` };
            }
            if (!gwRes || !gwRes.ok) {
                return { ok: false, error: (gwRes && gwRes.error) || 'Invalid passcode or authenticator code.' };
            }
            const decrypted = await decryptPrivateBundleEnvelope(gwRes.bundle, passcode);
            if (!decrypted) {
                return { ok: false, error: 'Gateway verified 2FA, but failed to decrypt private Drive bundle with this passcode.' };
            }
            hydrateDecryptedPortalBundle(decrypted);
            portalSessionPasscode = passcode;
            try { sessionStorage.setItem(SESSION_PASS_KEY, passcode); } catch (e) { }
            setStoredSessionToken(gwRes.sessionToken, gwRes.expiresAt);
            await unlockSqliteVault(passcode);
            if (typeof window.__initPortalProjectsHub === 'function') {
                await window.__initPortalProjectsHub();
            }
            return {
                ok: true,
                usedBackupCode: Boolean(gwRes.usedBackupCode),
                remainingBackupCodes: gwRes.remainingBackupCodes,
            };
        }

        // Localhost-only offline dev fallback (never reachable on GitHub Pages)
        if (!isLocalhostRuntime()) {
            return { ok: false, error: '2FA Gateway is required on live deployments.' };
        }
        await loadLocalDevDataScripts();

        let verified = false;
        const legacyOverride = localStorage.getItem(PASSCODE_STORAGE_KEY);
        if (legacyOverride) {
            if (passcode === legacyOverride) {
                const verifier = await createLocalPasscodeVerifier(passcode);
                localStorage.setItem(PASSCODE_VERIFIER_KEY, JSON.stringify(verifier));
                verified = true;
            }
            localStorage.removeItem(PASSCODE_STORAGE_KEY);
        }

        if (!verified) {
            const verifierRaw = localStorage.getItem(PASSCODE_VERIFIER_KEY);
            if (verifierRaw) {
                try {
                    const verifierEntry = JSON.parse(verifierRaw);
                    const dec = await decryptSqliteVaultEntry(verifierEntry, passcode);
                    verified = (dec !== null);
                } catch (e) {
                    verified = false;
                }
            } else {
                verified = await unlockSqliteVault(passcode);
            }
        }

        if (verified) {
            portalSessionPasscode = passcode;
            try { sessionStorage.setItem(SESSION_PASS_KEY, passcode); } catch (e) { }
            if (!unlockedVaultSecrets.master_passcode) {
                await unlockSqliteVault(passcode);
            }
            try { sessionStorage.setItem(AUTH_SESSION_KEY, 'authenticated'); } catch (e) { }
            if (typeof window.__initPortalProjectsHub === 'function') {
                await window.__initPortalProjectsHub();
            }
            return { ok: true };
        }
        return { ok: false, error: 'Incorrect passcode for local dev unlock.' };
    }

    function logout() {
        const activeToken = getStoredSessionToken();
        if (activeToken && getAuthGatewayUrl()) {
            gatewayPost({ action: 'logout', sessionToken: activeToken }).catch(() => { });
        }
        clearStoredSessionToken();
        portalSessionPasscode = null;
        localDevOfflineMode = false;
        unlockedVaultSecrets = {};
        if (typeof vaultMasterPassword !== 'undefined') {
            vaultMasterPassword = null;
        }
        try { sessionStorage.removeItem(SESSION_PASS_KEY); } catch (e) { }
        try { sessionStorage.removeItem(AUTH_SESSION_KEY); } catch (e) { }
        try { localStorage.removeItem(AUTH_SESSION_KEY); } catch (e) { }
        try {
            delete window.__PORTAL_DATABASE;
            delete window.PORTAL_BOOKMARKS;
            delete window.PORTAL_BOOKMARKS_DATA;
            if (window.__SITE_DATABASE) {
                delete window.__SITE_DATABASE.portal_tasks;
                delete window.__SITE_DATABASE.portal_scratches;
                delete window.__SITE_DATABASE.portal_yellow_pages;
                delete window.__SITE_DATABASE.portal_messages;
                delete window.__SITE_DATABASE.portal_vault;
                delete window.__SITE_DATABASE.portal_passwords;
                delete window.__SITE_DATABASE.portal_projects_bundle;
                delete window.__SITE_DATABASE.portal_projects_encrypted;
            }
        } catch (e) { }
        if (typeof portalProjectsState !== 'undefined') {
            portalProjectsState.unlocked = false;
            portalProjectsState.projects = [];
            portalProjectsState.backendChecked = false;
            portalProjectsState.liveMode = false;
            portalProjectsState._initPromise = null;
        }
        const portalApp = document.getElementById('portal-app');
        const loginScreen = document.getElementById('login-screen');
        const passEl = document.getElementById('passcode-input');
        const totpEl = document.getElementById('totp-input');
        const errEl = document.getElementById('login-error');
        const statusEl = document.getElementById('login-status');
        if (portalApp) portalApp.classList.add('hidden');
        if (loginScreen) loginScreen.classList.remove('hidden');
        if (passEl) passEl.value = '';
        if (totpEl) totpEl.value = '';
        if (errEl) errEl.classList.add('hidden');
        if (statusEl) statusEl.classList.add('hidden');
    }

    function showLoginError(msg) {
        const loginError = document.getElementById('login-error');
        const errText = document.getElementById('login-error-text');
        if (errText) errText.textContent = msg || 'Incorrect passcode or authenticator code.';
        if (loginError) loginError.classList.remove('hidden');
    }

    function revealPortalWorkspace() {
        const loginScreen = document.getElementById('login-screen');
        const portalApp = document.getElementById('portal-app');
        const loginError = document.getElementById('login-error');
        if (loginError) loginError.classList.add('hidden');
        if (loginScreen) {
            loginScreen.classList.add('opacity-0');
            setTimeout(() => {
                loginScreen.classList.add('hidden');
                loginScreen.classList.remove('opacity-0');
                if (portalApp) portalApp.classList.remove('hidden');
                renderAll();
            }, 200);
        } else if (portalApp) {
            portalApp.classList.remove('hidden');
            renderAll();
        }
    }

    function initAuth() {
        const loginScreen = document.getElementById('login-screen');
        const portalApp = document.getElementById('portal-app');
        const loginForm = document.getElementById('login-form');
        const passInput = document.getElementById('passcode-input');
        const totpInput = document.getElementById('totp-input');
        const loginError = document.getElementById('login-error');
        const loginStatus = document.getElementById('login-status');
        const loginStatusText = document.getElementById('login-status-text');
        const loginSubmitBtn = document.getElementById('login-submit-btn');
        const rememberMe = document.getElementById('remember-me');
        const togglePassBtn = document.getElementById('toggle-password-btn');
        const eyeIcon = document.getElementById('eye-icon');
        const logoutBtn = document.getElementById('logout-btn');

        const gwToggle = document.getElementById('gateway-config-toggle');
        const gwPanel = document.getElementById('gateway-config-panel');
        const gwInput = document.getElementById('login-gateway-url-input');
        const gwSaveBtn = document.getElementById('login-gateway-save-btn');
        const gwTestBtn = document.getElementById('login-gateway-test-btn');
        const gwStatus = document.getElementById('login-gateway-status');
        const localhostBtn = document.getElementById('localhost-offline-btn');

        if (!isLocalhostRuntime()) {
            try { localStorage.removeItem(AUTH_SESSION_KEY); } catch (e) { }
        }

        if (isAuthenticated()) {
            if (loginScreen) loginScreen.classList.add('hidden');
            if (portalApp) portalApp.classList.remove('hidden');
        } else {
            if (loginScreen) loginScreen.classList.remove('hidden');
            if (portalApp) portalApp.classList.add('hidden');
        }

        if (gwInput) {
            gwInput.value = getAuthGatewayUrl();
        }
        if (gwPanel && !getAuthGatewayUrl() && !isLocalhostRuntime()) {
            gwPanel.classList.remove('hidden');
        }
        if (gwToggle && gwPanel) {
            gwToggle.addEventListener('click', () => {
                gwPanel.classList.toggle('hidden');
            });
        }
        if (gwSaveBtn && gwInput) {
            gwSaveBtn.addEventListener('click', () => {
                try {
                    const saved = setAuthGatewayUrl(gwInput.value);
                    if (gwStatus) {
                        gwStatus.className = 'text-[11px] text-emerald-400 block';
                        gwStatus.textContent = saved ? '2FA Gateway URL saved in browser.' : 'Gateway URL cleared.';
                    }
                } catch (err) {
                    if (gwStatus) {
                        gwStatus.className = 'text-[11px] text-rose-400 block';
                        gwStatus.textContent = err.message;
                    }
                }
            });
        }
        if (gwTestBtn && gwInput) {
            gwTestBtn.addEventListener('click', async () => {
                try {
                    const saved = setAuthGatewayUrl(gwInput.value);
                    if (!saved) {
                        if (gwStatus) { gwStatus.className = 'text-[11px] text-amber-400 block'; gwStatus.textContent = 'Paste your Apps Script /exec URL first.'; }
                        return;
                    }
                    if (gwStatus) { gwStatus.className = 'text-[11px] text-sky-400 block'; gwStatus.textContent = 'Pinging 2FA Gateway...'; }
                    const ping = await gatewayPost({ action: 'ping' });
                    if (gwStatus) {
                        if (ping && ping.ok && ping.configured && ping.hasBundleFile) {
                            gwStatus.className = 'text-[11px] text-emerald-400 block';
                            gwStatus.textContent = 'Gateway connected, 2FA configured, and encrypted Drive bundle found ✓';
                        } else if (ping && ping.ok) {
                            gwStatus.className = 'text-[11px] text-amber-400 block';
                            gwStatus.textContent = `Gateway reachable (configured=${Boolean(ping.configured)}, bundleFile=${Boolean(ping.hasBundleFile)}).`;
                        } else {
                            gwStatus.className = 'text-[11px] text-rose-400 block';
                            gwStatus.textContent = (ping && ping.error) || 'Gateway test failed.';
                        }
                    }
                } catch (err) {
                    if (gwStatus) {
                        gwStatus.className = 'text-[11px] text-rose-400 block';
                        gwStatus.textContent = err.message;
                    }
                }
            });
        }

        if (localhostBtn && isLocalhostRuntime()) {
            localhostBtn.classList.remove('hidden');
            localhostBtn.addEventListener('click', async () => {
                const entered = (passInput && passInput.value.trim()) || '';
                if (!entered) {
                    showLoginError('Enter your Master Passcode first to unlock local dev mode.');
                    if (passInput) passInput.focus();
                    return;
                }
                localDevOfflineMode = true;
                if (loginError) loginError.classList.add('hidden');
                if (loginStatus) loginStatus.classList.remove('hidden');
                if (loginStatusText) loginStatusText.textContent = 'Unlocking local dev portal...';
                try {
                    const res = await authenticate(entered, false, '');
                    if (res && res.ok) {
                        revealPortalWorkspace();
                    } else {
                        localDevOfflineMode = false;
                        showLoginError((res && res.error) || 'Local dev unlock failed.');
                    }
                } finally {
                    if (loginStatus) loginStatus.classList.add('hidden');
                }
            });
        }

        if (togglePassBtn && passInput && eyeIcon) {
            togglePassBtn.addEventListener('click', () => {
                if (passInput.type === 'password') {
                    passInput.type = 'text';
                    eyeIcon.classList.replace('fa-eye', 'fa-eye-slash');
                } else {
                    passInput.type = 'password';
                    eyeIcon.classList.replace('fa-eye-slash', 'fa-eye');
                }
            });
        }

        if (loginForm) {
            loginForm.addEventListener('submit', async (e) => {
                e.preventDefault();
                const entered = (passInput && passInput.value.trim()) || '';
                const enteredTotp = (totpInput && totpInput.value.trim()) || '';
                if (loginError) loginError.classList.add('hidden');
                if (loginStatus) loginStatus.classList.remove('hidden');
                if (loginStatusText) {
                    loginStatusText.textContent = (getAuthGatewayUrl() && !localDevOfflineMode)
                        ? 'Verifying passcode & 2FA code with Gateway...'
                        : 'Unlocking local portal...';
                }
                if (loginSubmitBtn) loginSubmitBtn.disabled = true;

                try {
                    const res = await authenticate(entered, Boolean(rememberMe && rememberMe.checked), enteredTotp);
                    if (res && res.ok) {
                        revealPortalWorkspace();
                        if (res.usedBackupCode) {
                            setTimeout(() => {
                                showPortalToast(`Signed in using a single-use backup code (${res.remainingBackupCodes} remaining).`, 'warn');
                            }, 350);
                        }
                    } else {
                        showLoginError((res && res.error) || 'Incorrect passcode or authenticator code.');
                        if (totpInput && entered) totpInput.select();
                        else if (passInput) passInput.select();
                    }
                } finally {
                    if (loginStatus) loginStatus.classList.add('hidden');
                    if (loginSubmitBtn) loginSubmitBtn.disabled = false;
                }
            });
        }

        if (logoutBtn) {
            logoutBtn.addEventListener('click', logout);
        }

        // Change Passcode Form
        const changePassForm = document.getElementById('change-passcode-form');
        const newPass = document.getElementById('new-passcode');
        const confirmPass = document.getElementById('confirm-passcode');
        const changeMsg = document.getElementById('passcode-change-msg');

        if (changePassForm) {
            changePassForm.addEventListener('submit', async (e) => {
                e.preventDefault();
                const nextPass = newPass.value;
                if (nextPass !== confirmPass.value) {
                    changeMsg.className = 'text-xs text-rose-400 block';
                    changeMsg.textContent = 'Passcodes do not match.';
                    return;
                }
                if (nextPass.length < 6) {
                    changeMsg.className = 'text-xs text-rose-400 block';
                    changeMsg.textContent = 'Passcode must be at least 6 characters.';
                    return;
                }

                const prevPass = portalSessionPasscode || unlockedVaultSecrets.master_passcode || '';
                let rotatedSqlite = false;

                // 1. If connected to localhost portal_server.py, rotate SQLite portal_vault & portal_data.js atomically
                if (prevPass && (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost')) {
                    try {
                        const resp = await portalServerPost('/api/vault/rotate-passcode', {
                            current_passcode: prevPass,
                            new_passcode: nextPass,
                        });
                        if (resp.ok) {
                            const resData = await resp.json();
                            rotatedSqlite = Boolean(resData && resData.ok);
                        }
                    } catch (err) { /* fallback to browser re-encryption */ }
                }

                // 2. Re-encrypt private projects bundle & in-memory vault entries under the new passcode
                try {
                    let bundleObj = null;
                    if (typeof portalProjectsState !== 'undefined' && portalProjectsState.unlocked && Array.isArray(portalProjectsState.projects) && portalProjectsState.projects.length > 0) {
                        bundleObj = {
                            projects: portalProjectsState.projects,
                            placement_slots: portalProjectsState.placementSlots || [],
                            drive_scan_roots: portalProjectsState.driveRoots || [],
                            drive_scan_runs: portalProjectsState.driveRuns || [],
                        };
                    } else if (prevPass && getEncryptedProjectsBlob()) {
                        const plainProj = await decryptSqliteVaultEntry(getEncryptedProjectsBlob(), prevPass);
                        if (plainProj) bundleObj = JSON.parse(plainProj);
                    }
                    if (bundleObj && typeof encryptSqliteVaultEntry === 'function') {
                        const reencBlob = await encryptSqliteVaultEntry(JSON.stringify(bundleObj), nextPass);
                        if (window.__SITE_DATABASE) window.__SITE_DATABASE.portal_projects_encrypted = reencBlob;
                        if (window.__PORTAL_DATABASE) window.__PORTAL_DATABASE.portal_projects_encrypted = reencBlob;
                        if (!rotatedSqlite) {
                            localStorage.setItem(PORTAL_LOCAL_REENC_PROJ_KEY, JSON.stringify(reencBlob));
                        } else {
                            localStorage.removeItem(PORTAL_LOCAL_REENC_PROJ_KEY);
                        }
                    }

                    if (typeof encryptSqliteVaultEntry === 'function' && window.__SITE_DATABASE && window.__SITE_DATABASE.portal_vault) {
                        unlockedVaultSecrets.master_passcode = nextPass;
                        const nowIso = new Date().toISOString();
                        for (const [vk, plainVal] of Object.entries(unlockedVaultSecrets)) {
                            if (typeof plainVal !== 'string') continue;
                            const encEntry = await encryptSqliteVaultEntry(plainVal, nextPass);
                            const existingMeta = window.__SITE_DATABASE.portal_vault[vk] || {};
                            window.__SITE_DATABASE.portal_vault[vk] = {
                                ...encEntry,
                                description: existingMeta.description || '',
                                updated_at: nowIso,
                            };
                        }
                    }
                } catch (reencErr) {
                    console.warn('[Portal] Re-encryption warning during passcode change:', reencErr);
                }

                const verifier = await createLocalPasscodeVerifier(nextPass);
                localStorage.setItem(PASSCODE_VERIFIER_KEY, JSON.stringify(verifier));
                localStorage.removeItem(PASSCODE_STORAGE_KEY);
                portalSessionPasscode = nextPass;
                try { sessionStorage.setItem(SESSION_PASS_KEY, nextPass); } catch (err) { }

                changeMsg.className = 'text-xs text-emerald-400 block';
                changeMsg.textContent = rotatedSqlite
                    ? 'Master passcode rotated across SQLite content.db, portal_data.js, and active session!'
                    : 'Master passcode & encrypted project bundle updated locally! Publish to GitHub to sync live.';
                newPass.value = '';
                confirmPass.value = '';
            });
        }
    }

    // -------------------------------------------------------------------------
    // 3. LIVE CLOCK
    // -------------------------------------------------------------------------
    function startClock() {
        const clockEl = document.getElementById('live-clock');
        function update() {
            if (!clockEl) return;
            const now = new Date();
            const dateStr = now.toLocaleDateString('en-US', {
                weekday: 'short', month: 'short', day: 'numeric', year: 'numeric'
            });
            const timeStr = now.toLocaleTimeString('en-US', {
                hour: '2-digit', minute: '2-digit', second: '2-digit'
            });
            clockEl.textContent = `${dateStr} \u2022 ${timeStr}`;
        }
        update();
        setInterval(update, 1000);
    }

    // -------------------------------------------------------------------------
    // 4. TAB NAVIGATION
    // -------------------------------------------------------------------------
    let activeSecuritySubtab = 'settings';

    window.switchSecuritySubtab = function (sub) {
        const target = (sub === 'vault') ? 'vault' : 'settings';
        activeSecuritySubtab = target;
        document.querySelectorAll('#tab-security .sec-subtab').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-sec-subtab') === target);
        });
        const settingsPane = document.getElementById('sec-pane-settings');
        const vaultPane = document.getElementById('sec-pane-vault');
        if (settingsPane) settingsPane.classList.toggle('hidden', target !== 'settings');
        if (vaultPane) vaultPane.classList.toggle('hidden', target !== 'vault');
    };

    let activeBcSubtab = 'bookmarks';

    window.switchBookmarksContactsSubtab = function (sub) {
        const target = (sub === 'contacts') ? 'contacts' : 'bookmarks';
        activeBcSubtab = target;
        document.querySelectorAll('#tab-bookmarks-contacts .bc-subtab').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-bc-subtab') === target);
        });
        const bmPane = document.getElementById('bc-pane-bookmarks');
        const ctPane = document.getElementById('bc-pane-contacts');
        if (bmPane) bmPane.classList.toggle('hidden', target !== 'bookmarks');
        if (ctPane) ctPane.classList.toggle('hidden', target !== 'contacts');
        if (target === 'contacts' && typeof renderYellowPages === 'function') {
            renderYellowPages();
        }
    };

    let activeWorkSubtab = 'projects';

    window.switchWorkSubtab = function (sub) {
        const target = (sub === 'scratchpad') ? 'scratchpad' : 'projects';
        activeWorkSubtab = target;
        document.querySelectorAll('#tab-work .work-subtab').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-work-subtab') === target);
        });
        const projPane = document.getElementById('work-pane-projects');
        const scrPane = document.getElementById('work-pane-scratchpad');
        if (projPane) projPane.classList.toggle('hidden', target !== 'projects');
        if (scrPane) scrPane.classList.toggle('hidden', target !== 'scratchpad');
        if (target === 'projects' && typeof window.__initPortalProjectsHub === 'function') {
            if (!portalProjectsState.unlocked || !portalProjectsState.projects.length) {
                window.__initPortalProjectsHub();
            }
        }
    };

    window.switchTab = function (tabId) {
        if (tabId === 'tab-settings') {
            tabId = 'tab-security';
            window.switchSecuritySubtab('settings');
        } else if (tabId === 'tab-vault') {
            tabId = 'tab-security';
            window.switchSecuritySubtab('vault');
        } else if (tabId === 'tab-accounts') {
            tabId = 'tab-finance';
            if (typeof window.finSwitchSubtab === 'function') window.finSwitchSubtab('entities');
        } else if (tabId === 'tab-networth') {
            tabId = 'tab-finance';
            if (typeof window.finSwitchSubtab === 'function') window.finSwitchSubtab('networth');
        } else if (tabId === 'tab-bookmarks') {
            tabId = 'tab-bookmarks-contacts';
            window.switchBookmarksContactsSubtab('bookmarks');
        } else if (tabId === 'tab-yellowpages') {
            tabId = 'tab-bookmarks-contacts';
            window.switchBookmarksContactsSubtab('contacts');
        } else if (tabId === 'tab-projects') {
            tabId = 'tab-work';
            window.switchWorkSubtab('projects');
        } else if (tabId === 'tab-scratchpad') {
            tabId = 'tab-work';
            window.switchWorkSubtab('scratchpad');
        }
        document.querySelectorAll('.tab-btn').forEach(btn => {
            if (btn.getAttribute('data-tab') === tabId) {
                btn.classList.add('active');
            } else {
                btn.classList.remove('active');
            }
        });
        document.querySelectorAll('.tab-content').forEach(content => {
            if (content.id === tabId) {
                content.classList.remove('hidden');
            } else {
                content.classList.add('hidden');
            }
        });
        if (tabId === 'tab-security') {
            window.switchSecuritySubtab(activeSecuritySubtab);
        }
        if (tabId === 'tab-bookmarks-contacts') {
            window.switchBookmarksContactsSubtab(activeBcSubtab);
        }
        if (tabId === 'tab-work') {
            window.switchWorkSubtab(activeWorkSubtab);
        }
        if (tabId === 'tab-projects' && typeof window.__initPortalProjectsHub === 'function') {
            if (!portalProjectsState.unlocked || !portalProjectsState.projects.length) {
                window.__initPortalProjectsHub();
            }
        }
        if (tabId === 'tab-news' && typeof window.__onMorningNewsShown === 'function') {
            window.__onMorningNewsShown();
        }
        if (tabId === 'tab-yellowpages' && typeof renderYellowPages === 'function') {
            renderYellowPages();
        }
        if (tabId === 'tab-finance' && typeof window.__onFinanceTabShown === 'function') {
            window.__onFinanceTabShown();
        }
        if (tabId === 'tab-accounts' && typeof window.__onAccountsTabShown === 'function') {
            window.__onAccountsTabShown();
        }
        if (tabId === 'tab-networth' && typeof window.__onNetWorthTabShown === 'function') {
            window.__onNetWorthTabShown();
        }
        if (tabId === 'tab-health' && typeof window.__onHealthTabShown === 'function') {
            window.__onHealthTabShown();
        }
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    function initTabs() {
        document.querySelectorAll('.tab-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const tabId = btn.getAttribute('data-tab');
                if (tabId) switchTab(tabId);
            });
        });
    }

    // -------------------------------------------------------------------------
    // 5. BOOKMARKS STORAGE & RESOLUTION (CRUD + STATS)
    // -------------------------------------------------------------------------
    function getCustomBookmarks() {
        try {
            return JSON.parse(localStorage.getItem(CUSTOM_BM_KEY) || '[]');
        } catch (e) {
            return [];
        }
    }

    function saveCustomBookmarks(bms) {
        localStorage.setItem(CUSTOM_BM_KEY, JSON.stringify(bms));
    }

    function getDeletedBookmarkIds() {
        try {
            return JSON.parse(localStorage.getItem(DELETED_BM_KEY) || '[]');
        } catch (e) {
            return [];
        }
    }

    function saveDeletedBookmarkIds(ids) {
        localStorage.setItem(DELETED_BM_KEY, JSON.stringify(ids));
    }

    function getUsageStats() {
        const stored = localStorage.getItem(USAGE_STATS_KEY);
        if (stored) {
            try { return JSON.parse(stored); } catch (e) { }
        }
        // Hydrate baseline click counts from SQLite bookmarks_data.js if localStorage is empty
        const base = (window.PORTAL_BOOKMARKS && window.PORTAL_BOOKMARKS.bookmarks) || [];
        const seeded = {};
        base.forEach(b => {
            if (b.clicks && Number(b.clicks) > 0) {
                seeded[String(b.id)] = { count: Number(b.clicks), lastUsed: 0 };
            }
        });
        return seeded;
    }

    function saveUsageStats(stats) {
        localStorage.setItem(USAGE_STATS_KEY, JSON.stringify(stats));
    }

    function getBookmarkUsageCount(bmId) {
        const stats = getUsageStats();
        const item = stats[String(bmId)];
        return (item && item.count) ? item.count : 0;
    }

    // -------------------------------------------------------------------------
    // REMEMBER / SAVE FOR LATER ENGINE
    // -------------------------------------------------------------------------
    function getRememberedIds() {
        const stored = localStorage.getItem(REMEMBER_STORAGE_KEY);
        if (stored) {
            try { return JSON.parse(stored); } catch (e) { }
        }
        const base = (window.PORTAL_BOOKMARKS && window.PORTAL_BOOKMARKS.bookmarks) || [];
        return base.filter(b => b.remembered).map(b => b.id);
    }

    function saveRememberedIds(ids) {
        localStorage.setItem(REMEMBER_STORAGE_KEY, JSON.stringify(ids));
    }

    function toggleRemember(bmId) {
        let ids = getRememberedIds();
        const numId = Number(bmId);
        const exists = ids.includes(numId);
        if (exists) {
            ids = ids.filter(id => id !== numId);
        } else {
            ids.unshift(numId);
        }
        saveRememberedIds(ids);
        renderDashboardRemember();

        // Update all visible button icons
        document.querySelectorAll(`[data-remember-btn="${numId}"]`).forEach(btn => {
            const icon = btn.querySelector('i');
            if (icon) {
                if (!exists) {
                    icon.className = 'fas fa-bookmark text-emerald-400';
                    btn.title = 'Remove from Save for Later';
                } else {
                    icon.className = 'far fa-bookmark text-slate-400';
                    btn.title = 'Save for Later';
                }
            }
        });
    }
    window.toggleRemember = toggleRemember;

    function clearAllRemembered() {
        if (confirm("Clear all bookmarks from your 'Save for Later' list?")) {
            saveRememberedIds([]);
            renderDashboardRemember();
            renderAll();
        }
    }
    window.clearAllRemembered = clearAllRemembered;

    // -------------------------------------------------------------------------
    // FLOATING TOAST NOTIFICATION UTILITY
    // -------------------------------------------------------------------------
    function showPortalToast(message, type = 'success') {
        let toast = document.getElementById('portal-floating-toast');
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'portal-floating-toast';
            document.body.appendChild(toast);
        }

        const iconClass = type === 'success' 
            ? 'fas fa-check-circle text-emerald-400' 
            : (type === 'info' ? 'fas fa-info-circle text-sky-400' : 'fas fa-exclamation-circle text-amber-400');
        const borderClass = type === 'success'
            ? 'border-emerald-500/80 shadow-emerald-950/50 text-emerald-200'
            : (type === 'info' ? 'border-sky-500/80 shadow-sky-950/50 text-sky-200' : 'border-amber-500/80 text-amber-200');

        toast.className = `fixed bottom-6 right-6 z-[99999] px-4 py-3 rounded-xl shadow-2xl flex items-center gap-2.5 text-xs font-semibold bg-slate-900 border transition-all duration-300 transform translate-y-0 opacity-100 pointer-events-auto ${borderClass}`;
        toast.innerHTML = `<i class="${iconClass} text-sm"></i> <span>${escapeHtml(message)}</span>`;

        clearTimeout(toast._timeout);
        toast._timeout = setTimeout(() => {
            if (toast) {
                toast.className = toast.className.replace('translate-y-0 opacity-100', 'translate-y-12 opacity-0 pointer-events-none');
            }
        }, 3400);
    }
    window.showPortalToast = showPortalToast;

    // -------------------------------------------------------------------------
    // DRAG AND DROP HANDLERS FOR CHROME BOOKMARKS & PORTAL CARDS
    // -------------------------------------------------------------------------
    function handlePortalBookmarkDragStart(e, bmId) {
        if (!e || !e.dataTransfer) return;
        const allBms = getAllBookmarks();
        const bm = allBms.find(b => b.id === Number(bmId));
        e.dataTransfer.setData('text/x-portal-bookmark-id', String(bmId));
        if (bm) {
            e.dataTransfer.setData('text/plain', bm.url);
            e.dataTransfer.setData('text/uri-list', bm.url);
            e.dataTransfer.setData('text/html', `<a href="${escapeHtml(bm.url)}">${escapeHtml(bm.name)}</a>`);
        }
        e.dataTransfer.effectAllowed = 'copyMove';
    }
    window.handlePortalBookmarkDragStart = handlePortalBookmarkDragStart;

    function parseDroppedBookmarkData(e) {
        if (!e || !e.dataTransfer) return null;

        // 1. Internal bookmark card drag
        const internalId = e.dataTransfer.getData('text/x-portal-bookmark-id');
        if (internalId) {
            return { isInternal: true, id: Number(internalId) };
        }

        let url = '';
        let title = '';

        // 2. Chrome Bookmark Bar drag provides rich HTML anchor: <a href="...">Title</a>
        const htmlData = e.dataTransfer.getData('text/html');
        if (htmlData) {
            try {
                const parser = new DOMParser();
                const doc = parser.parseFromString(htmlData, 'text/html');
                const aTag = doc.querySelector('a');
                if (aTag) {
                    url = (aTag.getAttribute('href') || aTag.href || '').trim();
                    title = aTag.textContent ? aTag.textContent.trim() : '';
                }
            } catch (err) {
                console.warn('Error parsing drop HTML:', err);
            }
        }

        // 3. Fallback: text/uri-list (standard URI list format)
        if (!url) {
            const uriList = e.dataTransfer.getData('text/uri-list');
            if (uriList) {
                const lines = uriList.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
                if (lines.length > 0) {
                    url = lines[0];
                }
            }
        }

        // 4. Fallback: text/plain
        const plainText = (e.dataTransfer.getData('text/plain') || '').trim();
        if (!url && plainText && (plainText.startsWith('http://') || plainText.startsWith('https://') || plainText.includes('.'))) {
            url = plainText;
        }

        // 5. Fallback: URL data type
        if (!url) {
            url = (e.dataTransfer.getData('URL') || '').trim();
        }

        if (!url) return null;

        if (!url.startsWith('http://') && !url.startsWith('https://')) {
            url = 'https://' + url;
        }

        let domain = 'web';
        try {
            domain = new URL(url).hostname.replace(/^www\./, '');
        } catch (err) {
            domain = url.split('/')[2] || 'web';
        }

        if (!title && plainText && plainText !== url && !plainText.startsWith('http')) {
            title = plainText;
        }

        if (!title) {
            try {
                const u = new URL(url);
                const pathSeg = u.pathname.split('/').filter(Boolean).pop();
                if (pathSeg && pathSeg.length > 2 && !pathSeg.includes('.')) {
                    title = decodeURIComponent(pathSeg).replace(/[-_]/g, ' ');
                    title = title.charAt(0).toUpperCase() + title.slice(1);
                } else {
                    title = domain;
                }
            } catch (err) {
                title = domain;
            }
        }

        return {
            isInternal: false,
            url: url,
            title: title,
            domain: domain
        };
    }

    function handleRememberDrop(e) {
        e.preventDefault();
        e.stopPropagation();

        const data = parseDroppedBookmarkData(e);
        if (!data) {
            showPortalToast('No valid link detected in dropped item.', 'warn');
            return;
        }

        // Case A: Dragged from internal portal card
        if (data.isInternal) {
            const numId = Number(data.id);
            const allBms = getAllBookmarks();
            const bm = allBms.find(b => b.id === numId);
            if (bm) {
                let ids = getRememberedIds();
                if (!ids.includes(numId)) {
                    ids.unshift(numId);
                    saveRememberedIds(ids);
                    showPortalToast(`Saved "${bm.name}" to Remember & Save for Later!`, 'success');
                } else {
                    showPortalToast(`"${bm.name}" is already in Remember & Save for Later.`, 'info');
                }
                renderDashboardRemember();
                renderAll();
            }
            return;
        }

        // Case B: Dragged from Chrome's Bookmark Bar or external browser tab
        const allBms = getAllBookmarks();
        const norm = (u) => (u || '').toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '');
        const targetNorm = norm(data.url);
        const matched = allBms.find(b => norm(b.url) === targetNorm);

        if (matched) {
            // Already known in directory: pin it to Remember list
            let ids = getRememberedIds();
            if (!ids.includes(matched.id)) {
                ids.unshift(matched.id);
                saveRememberedIds(ids);
                showPortalToast(`Saved "${matched.name}" to Remember & Save for Later!`, 'success');
            } else {
                showPortalToast(`"${matched.name}" is already in Remember & Save for Later.`, 'info');
            }
            renderDashboardRemember();
            renderAll();
            return;
        }

        // New Bookmark dropped from Chrome: persist into custom bookmarks & remember list
        const newId = Date.now();
        const category = 'Bookmarks';
        const subfolder = 'Chrome Drops';
        const aiTags = generateSemanticTags(data.title, data.domain, subfolder, category);

        const desc = generateBookmarkDescription(data.title, data.domain, subfolder, category, data.url);
        const newBm = {
            id: newId,
            name: data.title,
            url: data.url,
            category: category,
            subfolder: subfolder,
            path: `${category} / ${subfolder}`,
            path_parts: [category, subfolder],
            domain: data.domain,
            ai_tags: aiTags,
            description: desc,
            isCustom: true
        };

        const custom = getCustomBookmarks();
        custom.unshift(newBm);
        saveCustomBookmarks(custom);

        const dynamicTags = JSON.parse(localStorage.getItem('portal_ai_tags_cache') || '{}');
        dynamicTags[newId] = aiTags;
        localStorage.setItem('portal_ai_tags_cache', JSON.stringify(dynamicTags));

        let ids = getRememberedIds();
        ids.unshift(newId);
        saveRememberedIds(ids);

        const stats = getUsageStats();
        stats[String(newId)] = { count: 1, lastUsed: Date.now() };
        saveUsageStats(stats);

        renderDashboardRemember();
        renderAll();
        showPortalToast(`Added "${newBm.name}" to Bookmarks & Saved for Later!`, 'success');
    }

    function initRememberDragAndDrop() {
        const section = document.getElementById('dashboard-remember-section');
        const overlay = document.getElementById('remember-drop-overlay');
        if (!section) return;

        let dragCounter = 0;

        section.addEventListener('dragenter', (e) => {
            e.preventDefault();
            dragCounter++;
            section.classList.add('ring-2', 'ring-emerald-500', 'border-emerald-500/80', 'bg-slate-900/95');
            if (overlay) overlay.classList.remove('hidden');
        });

        section.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
        });

        section.addEventListener('dragleave', (e) => {
            dragCounter--;
            if (dragCounter <= 0) {
                dragCounter = 0;
                section.classList.remove('ring-2', 'ring-emerald-500', 'border-emerald-500/80', 'bg-slate-900/95');
                if (overlay) overlay.classList.add('hidden');
            }
        });

        section.addEventListener('drop', (e) => {
            dragCounter = 0;
            section.classList.remove('ring-2', 'ring-emerald-500', 'border-emerald-500/80', 'bg-slate-900/95');
            if (overlay) overlay.classList.add('hidden');
            handleRememberDrop(e);
        });
    }
    window.initRememberDragAndDrop = initRememberDragAndDrop;

    function renderDashboardRemember() {
        const grid = document.getElementById('dashboard-remember-grid');
        const empty = document.getElementById('dashboard-remember-empty');
        const badge = document.getElementById('remember-count-badge');
        const clearBtn = document.getElementById('clear-remember-btn');
        if (!grid) return;

        const remIds = getRememberedIds();
        const allBms = getAllBookmarks();
        const bms = remIds.map(id => allBms.find(b => b.id === id)).filter(Boolean);

        if (badge) {
            badge.textContent = `${bms.length} Saved`;
        }

        if (bms.length === 0) {
            grid.innerHTML = '';
            grid.classList.add('hidden');
            if (empty) empty.classList.remove('hidden');
            if (clearBtn) clearBtn.classList.add('hidden');
            return;
        }

        if (empty) empty.classList.add('hidden');
        grid.classList.remove('hidden');
        if (clearBtn) clearBtn.classList.remove('hidden');

        const currentTasks = typeof getStoredTasks === 'function' ? getStoredTasks() : [];

        grid.innerHTML = bms.map(bm => {
            const domain = bm.domain || 'web';
            const faviconUrl = `https://www.google.com/s2/favicons?domain=${domain}&sz=64`;
            const alreadyInTodos = currentTasks.some(t => !t.done && (
                (t.source === 'remember' && String(t.remember_id) === String(bm.id)) ||
                (t.permalink && bm.url && t.permalink === bm.url)
            ));
            const todoBtnHtml = alreadyInTodos
                ? `<span class="text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded font-semibold flex items-center gap-1 text-[10px]"><i class="fas fa-check text-[9px]"></i> In To-Dos</span>`
                : `<button type="button" onclick="addSingleRememberToTodo(${bm.id})" class="text-sky-700 bg-sky-50 hover:bg-sky-600 hover:text-white border border-sky-200 px-2 py-0.5 rounded font-semibold flex items-center gap-1 text-[10px] transition" title="Add this link to your To-Do List"><i class="fas fa-plus text-[8px]"></i> To-Do</button>`;
            return `
            <div draggable="true" ondragstart="handlePortalBookmarkDragStart(event, ${bm.id})" class="group relative bg-slate-800/80 hover:bg-slate-800 border border-slate-700/80 hover:border-emerald-500/50 rounded-xl p-3 flex flex-col justify-between transition-all duration-200 shadow-sm cursor-grab active:cursor-grabbing">
                <div>
                    <div class="flex items-center justify-between gap-2 mb-2">
                        <div class="flex items-center gap-2 min-w-0">
                            <div class="w-6 h-6 rounded-lg bg-slate-900 border border-slate-700/80 flex items-center justify-center flex-shrink-0 p-1">
                                <img src="${faviconUrl}" alt="" class="w-4 h-4 object-contain rounded" onerror="this.onerror=null;this.src='../../images/favicon.png'"/>
                            </div>
                            <span class="text-[10px] font-mono font-medium text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded truncate max-w-[120px]">${escapeHtml(domain)}</span>
                        </div>
                        <button onclick="toggleRemember(${bm.id})" class="text-slate-500 hover:text-rose-400 text-xs transition p-1" title="Remove from Save for Later">
                            <i class="fas fa-times"></i>
                        </button>
                    </div>
                    <h4 class="text-xs font-semibold text-slate-200 group-hover:text-emerald-300 transition line-clamp-2 cursor-pointer leading-snug"
                        onclick="trackLaunch(${bm.id}, '${escapeHtml(bm.url)}')"
                        title="${escapeHtml(bm.name)}">
                        ${escapeHtml(bm.name)}
                    </h4>
                </div>
                <div class="flex items-center justify-between mt-3 pt-2 border-t border-slate-700/50 text-[11px] gap-1.5">
                    ${todoBtnHtml}
                    <a href="${escapeHtml(bm.url)}" target="_blank" rel="noopener noreferrer" onclick="trackLaunch(${bm.id}, '${escapeHtml(bm.url)}')"
                       class="text-emerald-400 hover:text-emerald-300 font-semibold flex items-center gap-1 transition">
                        <span>Open</span> <i class="fas fa-external-link-alt text-[9px]"></i>
                    </a>
                </div>
            </div>`;
        }).join('');
    }

    window.addSingleRememberToTodo = function (bmId) {
        const bm = getAllBookmarks().find(b => b.id === bmId);
        if (!bm) return;
        const tasks = getStoredTasks().slice();
        const title = `Visit & review: ${bm.name}`;
        const exists = tasks.find(t =>
            (t.source === 'remember' && String(t.remember_id) === String(bmId)) ||
            (t.permalink && bm.url && t.permalink === bm.url)
        );
        if (exists) {
            if (exists.done) { exists.done = false; saveTasks(tasks); }
            renderDashboardRemember();
            showPortalToast(`"${bm.name}" is in your To-Do List`, 'info');
            return;
        }
        forgetDismissedInboxTask(title);
        const id = Date.now();
        tasks.unshift({
            id,
            task_id: `rem-task-${id}`,
            text: title,
            priority: 'normal',
            done: false,
            source: 'remember',
            remember_id: bmId,
            permalink: bm.url || '',
            context: bm.domain || bm.subfolder || 'Save for Later',
            created_at: new Date().toISOString(),
        });
        saveTasks(tasks);
        renderDashboardRemember();
        showPortalToast(`Added "${bm.name}" to your To-Do List`);
    };

    function generateBookmarkDescription(name, domain, subfolder, category, url) {
        const t = (name || '').trim();
        const u = (url || '').trim();
        const d = (domain || '').toLowerCase().replace(/^www\./, '');
        const sub = (subfolder || '').trim();
        const cat = (category || '').trim();
        const tl = t.toLowerCase();
        const ul = u.toLowerCase();

        // 1. Financial / Banking / Investment / Retirement
        if (['chase.com', 'capitalone.com', 'bankofamerica.com', 'alahlynet.com.eg', 'fidelity.com', 'robinhood.com', 'tiaa.org', 'upstart.com', 'earnin.com', 'moneymanagement.org', 'myretirementmanager.com', 'empower-retirement.com'].some(k => d.includes(k)) ||
            d.includes('taxact') || d.includes('link.com') || d.includes('paymentworks') || (d === 'texas.gov' && ul.includes('trs')) || (tl.includes('citi') && !d.includes('citiprogram'))) {
            if (d.includes('chase')) {
                return "Chase Online Banking and financial services portal. Access checking, savings, credit cards, mortgages, auto loans, commercial banking, account balances, monthly statements, wire transfers, bill pay, and personal wealth management.";
            }
            if (d.includes('capitalone') || tl.includes('capitol one')) {
                return "Capital One financial institution and online banking platform. Manage credit cards, rewards, checking and high-yield savings accounts, auto loans, credit monitoring, financial statements, and payments.";
            }
            if (d.includes('bankofamerica')) {
                return "Bank of America online and mobile banking portal. Secure access to personal and commercial bank accounts, credit cards, debit transactions, mortgage loans, investing via Merrill, balance inquiries, and financial planning.";
            }
            if (d.includes('alahlynet') || tl.includes('national bank of egypt')) {
                return "National Bank of Egypt (Al Ahly Net / NBE) official online banking service. Manage Egyptian Pound and foreign currency accounts, certificates of deposit (CDs), investment funds, wire transfers, currency exchange rates, and international remittances.";
            }
            if (d.includes('earnin')) {
                return "Earnin financial wellness app and cash advance service. Access earned wages prior to payday, track hours worked, manage daily cash flow, balance protection alerts, and avoid overdraft bank fees.";
            }
            if (d.includes('moneymanagement') || tl.includes('mmi')) {
                return "Money Management International (MMI) non-profit financial counseling, debt management plans (DMP), budget guidance, credit score education, student loan counseling, and mortgage relief.";
            }
            if (d.includes('upstart')) {
                return "Upstart artificial intelligence lending platform. Personal loans, debt consolidation, refinancing, credit evaluations, loan repayment schedules, and automated financial risk assessments.";
            }
            if (d.includes('tiaa.org')) {
                return "TIAA (Teachers Insurance and Annuity Association) retirement, financial planning, and investment services. Manage 403(b) retirement funds, mutual funds, annuities, retirement accounts, portfolio asset allocation, and university pension benefits.";
            }
            if (d.includes('texas.gov') && ul.includes('trs')) {
                return "Teacher Retirement System of Texas (TRS) member self-service portal. Manage Texas public educator pension plans, financial retirement eligibility calculators, survivor benefits, healthcare coverage, and service credit statements.";
            }
            if (d.includes('myretirementmanager')) {
                return "Retirement Manager (Corebridge / VALIC) participant portal. Financial planning and plan administration, retirement contributions, account balance monitoring, investment elections, and pension distributions.";
            }
            if (d.includes('fidelity')) {
                return "Fidelity Investments brokerage and financial services portal. Trade stocks, ETFs, mutual funds, manage 401(k) and IRA retirement plans, financial advisory, market research, and wealth asset management.";
            }
            if (d.includes('empower-retirement') || tl.includes('texa$aver')) {
                return "Texa$aver 401(k) and 457 retirement savings program administered by Empower Retirement. Manage Texas state employee deferred compensation, voluntary payroll deductions, financial portfolio growth, and retirement distribution options.";
            }
            if (d.includes('robinhood')) {
                return "Robinhood financial trading application. Commission-free stock trading, exchange-traded funds (ETFs), options, cryptocurrencies, high-yield cash sweep interest, and mobile portfolio management.";
            }
            if (d.includes('taxact')) {
                return "TaxAct online income tax preparation and e-filing software. Financial deductions, prepare federal and state tax returns, tax credits, W-2 and 1099 filing, and IRS tax refunds.";
            }
            if (d.includes('paymentworks')) {
                return "PaymentWorks automated digital supplier onboarding and vendor management network. Vendor identity verification, secure ACH bank routing details, invoice processing, and business compliance.";
            }
            if (d.includes('link.com')) {
                return "Link by Stripe one-click checkout and payment wallet. Saved credit card details, financial transactions, billing addresses, purchase transaction history, and digital receipts.";
            }
        }

        // 2. Email & Communications
        if (tl.includes('@') || ['mail.google', 'outlook.live', 'outlook.office', 'mail.yahoo', 'mail.proton'].some(k => d.includes(k))) {
            return `Personal and professional email communications inbox for ${t}. Read, compose, and manage messages, calendar invites, attachments, threads, mail filters, and directory correspondence on ${d}.`;
        }

        // 3. Code, Software & Development
        if (d.includes('github.com')) {
            return `GitHub software development platform repository for ${t}. Version control, git commits, source code branches, issues, pull requests, automated CI/CD workflows, open-source libraries, and collaborative programming.`;
        }
        if (d.includes('gitlab.com') || d.includes('bitbucket.org')) {
            return `Source code version control repository and DevOps pipeline on ${d} for ${t}. Git hosting, continuous integration, and deployments.`;
        }
        if (d.includes('stackoverflow.com')) {
            return `Stack Overflow programming and developer knowledge base. Technical Q&A, debugging solutions, software algorithms, and language syntax.`;
        }

        // 4. Academic Grants & Government Funding
        if (['research.gov', 'grants.gov', 'era.nih.gov', 'fastlane.nsf.gov', 'nsf.gov'].some(k => d.includes(k))) {
            return `Federal research grant administration and scientific funding portal on ${d} for '${t}'. Manage project proposals, peer review scoring, budget allocations, principal investigator (PI) compliance, award notices, and progress reporting.`;
        }

        // 5. Scientific Literature, Journals & Preprints
        if (['arxiv.org', 'biorxiv.org', 'medrxiv.org', 'ncbi.nlm.nih.gov', 'pubmed', 'nature.com', 'science.org', 'cell.com', 'sciencedirect.com', 'ieeexplore.ieee.org', 'frontiersin.org', 'springer.com', 'wiley.com'].some(k => d.includes(k))) {
            return `Peer-reviewed scientific literature and academic research publications on ${d} covering '${t}'. Full-text research papers, methodologies, empirical findings, preprints, citations, abstracts, and scholarly peer reviews.`;
        }

        // 6. AI, Machine Learning & Data Science
        if (['huggingface.co', 'kaggle.com', 'wandb.ai', 'openai.com', 'anthropic.com', 'deepmind.google', 'caiml.utdallas.edu'].some(k => d.includes(k))) {
            return `Artificial intelligence and machine learning platform on ${d} for ${t}. Pretrained neural models, deep learning datasets, benchmarks, generative AI, LLM prompting, computational experiments, and fine-tuning pipelines.`;
        }

        // 7. Higher Education & University Administration
        if (d.includes('twu.edu')) {
            return `Texas Woman's University (TWU) official academic portal for ${t}. Faculty administration, student records, department of computer science, university intranet, academic schedule, and campus resources.`;
        }
        if (d.includes('instructure.com') || d.includes('canvas')) {
            return `Canvas Learning Management System (LMS) for course administration: ${t}. Syllabi, lecture modules, student grading, assignment submissions, announcements, and educational discussions.`;
        }

        // 8. Cloud & Compute
        if (d.includes('cloudbank.org')) {
            return `CloudBank NSF-funded multicloud access portal for academic research. Manage cloud computing credits across AWS, Google Cloud, and Microsoft Azure for high-performance computing.`;
        }
        if (d.includes('access-ci.org')) {
            return `ACCESS CI (Advanced Cyberinfrastructure Coordination Ecosystem) portal. National high-performance computing allocations, supercomputer resources, and cyberinfrastructure research.`;
        }

        // 9. Google Workspace
        if (d.includes('drive.google.com')) {
            return `Google Drive cloud storage and document repository: ${t}. Shared files, spreadsheets, presentations, collaborative folders, and cloud backups.`;
        }
        if (d.includes('calendar.google.com')) {
            return `Google Calendar scheduling and time management tool: ${t}. Manage meetings, appointments, tasks, deadlines, notifications, and agenda tracking.`;
        }

        // Default Fallback
        const subText = (sub && sub !== d && sub !== 'General') ? ` in ${sub}` : '';
        return `Verified web application and executive bookmark for '${t}' hosted on ${d}${subText}. Provides direct navigation, authenticated access, digital documentation, and operational tooling.`;
    }

    function generateSemanticTags(name, domain, subfolder, category) {
        const tokens = new Set();
        const stopwords = new Set([
            'the', 'and', 'for', 'with', 'from', 'this', 'that', 'your', 'you', 'are', 'was',
            'were', 'will', 'login', 'portal', 'home', 'page', 'site', 'official', 'online',
            'welcome', 'untitled', 'web', 'com', 'org', 'edu', 'gov', 'net', 'io', 'html', 'php'
        ]);

        const rawName = (name || '').toLowerCase();
        const d = (domain || '').toLowerCase().replace(/^www\./, '');

        // Detect Email Accounts
        if (rawName.includes('@') || d.includes('mail.') || d.includes('outlook') || d.includes('proton') || d.includes('inbox')) {
            ['email', 'mail', 'inbox', 'webmail', 'messages', 'communication', 'account', 'email-account'].forEach(t => tokens.add(t));
        }
        if (d) {
            tokens.add(d);
            const domainParts = d.split('.').filter(p => !stopwords.has(p) && p.length > 2);
            domainParts.forEach(p => tokens.add(p));

            if (d.includes('github')) {
                ['git', 'code', 'repository', 'developer', 'open-source', 'software'].forEach(t => tokens.add(t));
            } else if (d.includes('twu.edu')) {
                ['twu', 'texas-womans-university', 'faculty', 'courses', 'education', 'academic', 'university'].forEach(t => tokens.add(t));
            } else if (d.includes('canvas') || d.includes('instructure')) {
                ['canvas', 'lms', 'courses', 'teaching', 'assignments', 'grades', 'education'].forEach(t => tokens.add(t));
            } else if (d.includes('nih.gov') || d.includes('ncbi') || d.includes('pubmed')) {
                ['nih', 'ncbi', 'pubmed', 'research', 'biology', 'bioinformatics', 'papers', 'medicine', 'grant'].forEach(t => tokens.add(t));
            } else if (d.includes('nsf.gov') || d.includes('research.gov') || d.includes('fastlane')) {
                ['nsf', 'grants', 'funding', 'proposal', 'research', 'government', 'fastlane'].forEach(t => tokens.add(t));
            } else if (d.includes('overleaf')) {
                ['overleaf', 'latex', 'paper', 'writing', 'manuscript', 'publishing', 'academic'].forEach(t => tokens.add(t));
            } else if (d.includes('arxiv')) {
                ['arxiv', 'preprint', 'research', 'ai', 'machine-learning', 'papers'].forEach(t => tokens.add(t));
            } else if (d.includes('drive.google')) {
                ['drive', 'google-drive', 'docs', 'cloud-storage', 'files'].forEach(t => tokens.add(t));
            } else if (d.includes('mail.google') || d.includes('gmail')) {
                ['gmail', 'email', 'inbox', 'communication', 'mail'].forEach(t => tokens.add(t));
            } else if (d.includes('scholar.google')) {
                ['google-scholar', 'scholar', 'citations', 'papers', 'academic', 'publications'].forEach(t => tokens.add(t));
            } else if (d.includes('zoom')) {
                ['zoom', 'meeting', 'video-call', 'conference'].forEach(t => tokens.add(t));
            } else if (d.includes('youtube')) {
                ['youtube', 'video', 'streaming', 'talks', 'media'].forEach(t => tokens.add(t));
            } else if (d.includes('kaggle')) {
                ['kaggle', 'data-science', 'datasets', 'machine-learning', 'python'].forEach(t => tokens.add(t));
            } else if (d.includes('huggingface')) {
                ['huggingface', 'models', 'transformers', 'nlp', 'ai', 'deep-learning'].forEach(t => tokens.add(t));
            } else if (d.includes('openai') || d.includes('chatgpt')) {
                ['chatgpt', 'openai', 'llm', 'generative-ai', 'ai'].forEach(t => tokens.add(t));
            } else if (d.includes('anthropic') || d.includes('claude')) {
                ['claude', 'anthropic', 'ai-assistant', 'llm'].forEach(t => tokens.add(t));
            } else if (d.includes('gemini')) {
                ['gemini', 'google-ai', 'llm', 'deepmind', 'ai'].forEach(t => tokens.add(t));
            } else if (d.includes('nature') || d.includes('science.org') || d.includes('cell.com')) {
                ['journal', 'peer-review', 'scientific-papers', 'publishing'].forEach(t => tokens.add(t));
            } else if (d.includes('biorxiv') || d.includes('medrxiv')) {
                ['biorxiv', 'medrxiv', 'preprint', 'biology', 'bioinformatics'].forEach(t => tokens.add(t));
            } else if (d.includes('amazon') || d.includes('aws')) {
                ['aws', 'amazon', 'cloud', 'compute'].forEach(t => tokens.add(t));
            } else if (d.includes('microsoft') || d.includes('azure')) {
                ['azure', 'microsoft', 'cloud', 'enterprise'].forEach(t => tokens.add(t));
            } else if (d.includes('stackoverflow')) {
                ['stack-overflow', 'programming', 'code', 'debugging'].forEach(t => tokens.add(t));
            } else if (d.includes('linkedin')) {
                ['linkedin', 'career', 'networking', 'professional'].forEach(t => tokens.add(t));
            } else if (['chase', 'capitalone', 'bankofamerica', 'alahlynet', 'fidelity', 'robinhood', 'tiaa', 'upstart', 'earnin', 'moneymanagement', 'myretirementmanager', 'empower-retirement'].some(k => d.includes(k))) {
                ['finance', 'financial', 'bank', 'banking', 'money', 'accounts', 'statements', 'funds', 'investment'].forEach(t => tokens.add(t));
            }
        }

        if (['bank', 'chase', 'capital one', 'fidelity', 'robinhood', 'earnin', 'upstart', 'retirement', 'tiaa', 'trs', 'tax'].some(k => rawName.includes(k))) {
            ['finance', 'financial', 'bank', 'banking', 'money', 'accounts', 'statements', 'funds', 'investment'].forEach(t => tokens.add(t));
        }

        if (subfolder && subfolder !== 'General' && subfolder !== d) {
            subfolder.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).forEach(t => {
                if (t.length > 2 && !stopwords.has(t)) tokens.add(t);
            });
        }

        if (category && category.toLowerCase() !== 'bookmarks') {
            tokens.add(category.toLowerCase());
        }

        const cleanedName = (name || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ');
        cleanedName.split(/\s+/).forEach(w => {
            if (w.length > 2 && !stopwords.has(w) && isNaN(w)) {
                tokens.add(w);
            }
        });

        return Array.from(tokens).join(', ');
    }

    function getAllBookmarks() {
        let baseList = [];
        const bmSource = window.PORTAL_BOOKMARKS || window.PORTAL_BOOKMARKS_DATA || (window.__SITE_DATABASE && window.__SITE_DATABASE.portal_bookmarks);
        if (bmSource && Array.isArray(bmSource.bookmarks)) {
            baseList = bmSource.bookmarks;
        }
        const custom = getCustomBookmarks();
        const deletedSet = new Set(getDeletedBookmarkIds().map(String));
        
        const seenIds = new Set();
        let combined = [];
        [...custom, ...baseList].forEach(bm => {
            if (!bm) return;
            const idKey = String(bm.id);
            if (deletedSet.has(idKey) || seenIds.has(idKey)) return;
            seenIds.add(idKey);
            combined.push({ ...bm });
        });
        
        const dynamicTags = JSON.parse(localStorage.getItem('portal_ai_tags_cache') || '{}');
        combined = combined.map(bm => {
            if (dynamicTags[bm.id]) {
                bm.ai_tags = dynamicTags[bm.id];
            } else if (!bm.ai_tags) {
                bm.ai_tags = generateSemanticTags(bm.name, bm.domain, bm.subfolder, bm.category);
            }
            if (!bm.description) {
                bm.description = generateBookmarkDescription(bm.name, bm.domain, bm.subfolder, bm.category, bm.url);
            }
            return bm;
        });
        
        return combined;
    }

    function getPinnedIds() {
        const stored = localStorage.getItem(PINNED_STORAGE_KEY);
        if (stored) {
            try { return JSON.parse(stored); } catch (e) { }
        }
        const allBms = getAllBookmarks();
        const dbPinned = allBms.filter(b => b.pinned).map(b => b.id);
        if (dbPinned.length > 0) {
            localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify(dbPinned));
            return dbPinned;
        }
        // Default: first 8 bookmarks from Dashboard folder
        const dashBms = allBms.filter(b => b.category === 'Dashboard').slice(0, 8);
        const initial = dashBms.map(b => b.id);
        localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify(initial));
        return initial;
    }

    function togglePin(bmId) {
        let pinned = getPinnedIds();
        const idNum = parseInt(bmId, 10);
        if (pinned.includes(idNum)) {
            pinned = pinned.filter(id => id !== idNum);
        } else {
            pinned.push(idNum);
        }
        localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify(pinned));
        renderDashboardFavorites();
        renderBookmarks();
        updateStats();
    }
    window.togglePin = togglePin;

    // Smart Launch Tracker: records click frequency and updates Favorites & Rankings immediately
    function trackLaunch(bmId, url) {
        const stats = getUsageStats();
        const idStr = String(bmId);
        if (!stats[idStr]) {
            stats[idStr] = { count: 0, lastUsed: Date.now() };
        }
        stats[idStr].count += 1;
        stats[idStr].lastUsed = Date.now();
        saveUsageStats(stats);

        window.open(url, '_blank', 'noopener,noreferrer');

        // Immediately update favorites small section, search ranking results, bookmarks directory, and stats
        renderDashboardFavorites();
        if (typeof renderDashboardSearchResults === 'function') {
            renderDashboardSearchResults();
        }
        renderBookmarks();
        updateStats();
    }
    window.trackLaunch = trackLaunch;

    window.editBookmark = function(bmId) {
        const allBms = getAllBookmarks();
        const bm = allBms.find(b => b.id === bmId);
        if (!bm) return;

        // Prefer the inline Bookmarks Directory editor (no popup)
        const inlineEditor = document.getElementById('inline-bookmark-editor');
        if (inlineEditor) {
            if (typeof window.switchTab === 'function') window.switchTab('tab-bookmarks');
            window.toggleInlineBookmarkEditor(true, bm);
            return;
        }

        const modal = document.getElementById('add-bookmark-modal');
        if (!modal) return;

        const titleEl = document.getElementById('add-modal-title');
        if (titleEl) {
            titleEl.innerHTML = '<i class="fas fa-bookmark text-sky-400"></i> Edit Bookmark';
        }

        const editId = document.getElementById('bm-edit-id');
        if (editId) editId.value = bmId;

        const nameEl = document.getElementById('bm-new-name');
        if (nameEl) nameEl.value = bm.name || '';

        const urlEl = document.getElementById('bm-new-url');
        if (urlEl) urlEl.value = bm.url || '';

        const catSelect = document.getElementById('bm-new-cat');
        if (catSelect) {
            catSelect.value = bm.category || 'Bookmarks';
        }

        const subEl = document.getElementById('bm-new-sub');
        if (subEl) subEl.value = bm.subfolder || '';

        const tagsEl = document.getElementById('bm-new-tags');
        if (tagsEl) tagsEl.value = bm.ai_tags || '';

        const pinEl = document.getElementById('bm-new-pin');
        if (pinEl) pinEl.checked = getPinnedIds().includes(bmId);

        modal.classList.remove('hidden');
        modal.classList.add('flex');
        if (nameEl) nameEl.focus();
    };

    // Delete Bookmark with confirmation
    function deleteBookmark(bmId) {
        const allBms = getAllBookmarks();
        const bm = allBms.find(b => b.id === bmId);
        const title = bm ? bm.name : 'this bookmark';
        
        if (!confirm(`Are you sure you want to remove "${title}"?`)) {
            return;
        }

        // Add to deleted IDs
        const deleted = getDeletedBookmarkIds();
        if (!deleted.includes(bmId)) {
            deleted.push(bmId);
            saveDeletedBookmarkIds(deleted);
        }

        // Remove from custom list if it was a user-added one
        const custom = getCustomBookmarks().filter(b => b.id !== bmId);
        saveCustomBookmarks(custom);

        // Remove from pinned
        const pinned = getPinnedIds().filter(id => id !== bmId);
        localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify(pinned));

        // Clean stats
        const stats = getUsageStats();
        delete stats[String(bmId)];
        saveUsageStats(stats);

        renderAll();
    }
    window.deleteBookmark = deleteBookmark;

    // Copy to clipboard helper
    function copyToClipboard(text, btnElement) {
        navigator.clipboard.writeText(text).then(() => {
            const originalHTML = btnElement.innerHTML;
            btnElement.innerHTML = '<i class="fas fa-check text-emerald-400"></i>';
            setTimeout(() => {
                btnElement.innerHTML = originalHTML;
            }, 1500);
        });
    }
    window.copyToClipboard = copyToClipboard;

    // -------------------------------------------------------------------------
    // 5B. IDENTICAL & NEAR-IDENTICAL BOOKMARK MERGER (+ AI REVIEW)
    // -------------------------------------------------------------------------
    let _pendingMergeGroups = [];

    const MULTI_TENANT_PLATFORMS = new Set([
        'github.com', 'gitlab.com', 'bitbucket.org',
        'mail.google.com', 'drive.google.com', 'docs.google.com', 'calendar.google.com',
        'youtube.com', 'youtu.be', 'linkedin.com', 'x.com', 'twitter.com', 'reddit.com',
        'medium.com', 'substack.com', 'arxiv.org', 'nature.com', 'springer.com',
        'link.springer.com', 'dl.acm.org', 'ieeexplore.ieee.org', 'sciencedirect.com',
        'computer.org', 'grants.nih.gov', 'nsf.gov', 'amazon.com', 'en.wikipedia.org',
    ]);

    function normalizeBookmarkDomainKey(rawUrl) {
        const s = String(rawUrl || '').trim();
        if (!s) return '';
        try {
            const parsed = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
            const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
            return host || s.toLowerCase();
        } catch (e) {
            return s.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0].split(':')[0];
        }
    }

    function normalizeExactUrlKey(rawUrl) {
        const s = String(rawUrl || '').trim();
        if (!s) return '';
        try {
            const parsed = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
            const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
            const path = (parsed.pathname || '/').replace(/\/(index\.(html?|php|aspx?))$/i, '').replace(/\/+$/, '') || '/';
            const keptParams = [];
            parsed.searchParams.forEach((v, k) => {
                const kl = k.toLowerCase();
                if (/^(utm_|fbclid|gclid|mc_cid|mc_eid|ref|source|si|ved|usg|skipsyncredirect|hl|_ga)/.test(kl)) return;
                keptParams.push(`${kl}=${v}`);
            });
            keptParams.sort();
            const qs = keptParams.length ? `?${keptParams.join('&')}` : '';
            return `${host}${path}${qs}`;
        } catch (e) {
            return s.toLowerCase().replace(/\/+$/, '');
        }
    }

    function normalizeBookmarkPathOnly(rawUrl) {
        const s = String(rawUrl || '').trim();
        if (!s) return '/';
        try {
            const parsed = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
            return (parsed.pathname || '/').replace(/\/(index\.(html?|php|aspx?))$/i, '').replace(/\/+$/, '') || '/';
        } catch (e) {
            return '/';
        }
    }

    function titleSimilarityScore(t1, t2) {
        const tokenize = (str) => new Set(
            String(str || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w.length >= 3)
        );
        const a = tokenize(t1);
        const b = tokenize(t2);
        if (!a.size || !b.size) return 0;
        let inter = 0;
        a.forEach(w => { if (b.has(w)) inter++; });
        const union = a.size + b.size - inter;
        return union > 0 ? inter / union : 0;
    }

    function classifyPairRelation(a, b, domainKey) {
        const exactA = normalizeExactUrlKey(a.url);
        const exactB = normalizeExactUrlKey(b.url);
        if (exactA && exactA === exactB) return 'Exact URL Duplicate';

        const pathA = normalizeBookmarkPathOnly(a.url);
        const pathB = normalizeBookmarkPathOnly(b.url);
        if (pathA === pathB) return 'Near-Identical URL';

        const sim = titleSimilarityScore(a.name, b.name);
        if (sim >= 0.72) return 'Near-Identical Title';

        const isRootA = pathA === '/' || /^\/(en-us|home|login|signin|portal|account)$/i.test(pathA);
        const isRootB = pathB === '/' || /^\/(en-us|home|login|signin|portal|account)$/i.test(pathB);
        if (!MULTI_TENANT_PLATFORMS.has(domainKey)) {
            if (isRootA || isRootB) return 'Root + Subpage';
            if (pathA.startsWith(pathB + '/') || pathB.startsWith(pathA + '/')) {
                return 'Near-Identical Path';
            }
        }
        return null;
    }

    function pickPrimaryBookmarkIndex(items, usageStats, pinnedSet) {
        let bestIdx = 0;
        let bestScore = -Infinity;
        items.forEach((bm, idx) => {
            const urlStr = String(bm.url || '').trim();
            let pathLen = 999;
            let isRoot = false;
            let hasQuery = false;
            try {
                const u = new URL(/^https?:\/\//i.test(urlStr) ? urlStr : `https://${urlStr}`);
                const cleanPath = (u.pathname || '/').replace(/\/+$/, '');
                isRoot = cleanPath === '';
                pathLen = cleanPath.length;
                hasQuery = Boolean(u.search || u.hash);
            } catch (e) { }
            const clicks = (usageStats[String(bm.id)] && usageStats[String(bm.id)].count)
                ? Number(usageStats[String(bm.id)].count)
                : Number(bm.clicks || 0);
            const isPinned = pinnedSet.has(String(bm.id)) || Boolean(bm.pinned);
            const score = (isRoot ? 1000 : 0) + (!hasQuery ? 200 : 0) + (isPinned ? 150 : 0) + (clicks * 10) - (pathLen * 2) - urlStr.length;
            if (score > bestScore) {
                bestScore = score;
                bestIdx = idx;
            }
        });
        return bestIdx;
    }

    function findDuplicateBookmarkGroups(mode = 'near') {
        const allBms = getAllBookmarks();
        const usageStats = getUsageStats();
        const pinnedSet = new Set(getPinnedIds().map(String));
        const byDomain = new Map();

        allBms.forEach(bm => {
            const domainKey = normalizeBookmarkDomainKey(bm.url) || normalizeExactUrlKey(bm.url);
            if (!domainKey) return;
            if (!byDomain.has(domainKey)) byDomain.set(domainKey, []);
            byDomain.get(domainKey).push(bm);
        });

        const groups = [];
        byDomain.forEach((items, domainKey) => {
            if (items.length < 2) return;

            if (mode === 'domain') {
                const primaryIdx = pickPrimaryBookmarkIndex(items, usageStats, pinnedSet);
                const hasNearPair = items.some((a, i) => items.slice(i + 1).some(b => classifyPairRelation(a, b, domainKey) !== null));
                groups.push({
                    domainKey,
                    kind: hasNearPair ? 'Near-Identical / Same Domain' : 'Same Domain',
                    items,
                    primaryId: items[primaryIdx].id,
                    selected: hasNearPair,
                    aiReviewed: false,
                    aiReason: '',
                });
                return;
            }

            // mode === 'near': cluster connected components of identical & near-identical pairs
            const n = items.length;
            const visited = new Array(n).fill(false);
            for (let i = 0; i < n; i++) {
                if (visited[i]) continue;
                const compIndices = [i];
                const relKinds = new Set();
                visited[i] = true;
                const queue = [i];
                while (queue.length) {
                    const cur = queue.shift();
                    for (let j = 0; j < n; j++) {
                        if (visited[j]) continue;
                        const rel = classifyPairRelation(items[cur], items[j], domainKey);
                        if (rel) {
                            visited[j] = true;
                            compIndices.push(j);
                            relKinds.add(rel);
                            queue.push(j);
                        }
                    }
                }
                if (compIndices.length > 1) {
                    const compItems = compIndices.map(idx => items[idx]);
                    const primaryIdx = pickPrimaryBookmarkIndex(compItems, usageStats, pinnedSet);
                    const kindLabel = relKinds.has('Exact URL Duplicate') && relKinds.size === 1
                        ? 'Exact URL Duplicate'
                        : Array.from(relKinds)[0] || 'Near-Identical';
                    groups.push({
                        domainKey,
                        kind: kindLabel,
                        items: compItems,
                        primaryId: compItems[primaryIdx].id,
                        selected: true,
                        aiReviewed: false,
                        aiReason: '',
                    });
                }
            }
        });

        groups.sort((a, b) => (b.items.length - a.items.length) || a.domainKey.localeCompare(b.domainKey));
        return groups;
    }

    function renderBookmarkMergeGroups() {
        const listEl = document.getElementById('bm-merge-groups-list');
        const summaryEl = document.getElementById('bm-merge-summary');
        const confirmBtn = document.getElementById('bm-merge-confirm-btn');
        if (!listEl) return;

        const selectedGroups = _pendingMergeGroups.filter(g => g.selected);
        const totalToAbsorb = selectedGroups.reduce((sum, g) => sum + (g.items.length - 1), 0);
        if (summaryEl) {
            summaryEl.textContent = `${_pendingMergeGroups.length} group${_pendingMergeGroups.length === 1 ? '' : 's'} • ${totalToAbsorb} to merge`;
        }
        if (confirmBtn) {
            confirmBtn.disabled = selectedGroups.length === 0;
            confirmBtn.classList.toggle('opacity-50', selectedGroups.length === 0);
        }

        if (_pendingMergeGroups.length === 0) {
            const mode = document.getElementById('bm-merge-mode-select')?.value || 'near';
            listEl.innerHTML = `
                <div class="py-10 px-4 text-center rounded-xl border border-dashed border-slate-700 bg-slate-800/40 space-y-2">
                    <div class="w-10 h-10 rounded-full bg-emerald-500/15 text-emerald-400 mx-auto flex items-center justify-center text-base">
                        <i class="fas fa-check-circle"></i>
                    </div>
                    <p class="text-sm font-semibold text-white">${mode === 'near' ? 'No identical or near-identical bookmarks found' : 'No same-domain bookmark groups found'}</p>
                    <p class="text-xs text-slate-400">${mode === 'near' ? 'Switch the dropdown above to "All Same-Domain Groups" + click AI Review if you want Gemini to inspect related links.' : 'Every bookmark in your directory already points to a unique domain.'}</p>
                </div>
            `;
            return;
        }

        const usageStats = getUsageStats();
        const pinnedSet = new Set(getPinnedIds().map(String));

        listEl.innerHTML = _pendingMergeGroups.map((group, gIdx) => {
            const badgeCls = group.kind.includes('Exact')
                ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                : 'bg-amber-500/15 text-amber-300 border-amber-500/30';

            const rowsHtml = group.items.map(bm => {
                const isPrimary = String(bm.id) === String(group.primaryId);
                const clicks = (usageStats[String(bm.id)] && usageStats[String(bm.id)].count)
                    ? Number(usageStats[String(bm.id)].count)
                    : Number(bm.clicks || 0);
                const isPinned = pinnedSet.has(String(bm.id)) || Boolean(bm.pinned);
                return `
                    <label class="flex items-start gap-2.5 p-2 rounded-lg border cursor-pointer transition ${isPrimary ? 'bg-amber-500/10 border-amber-500/40' : 'bg-slate-900/60 border-slate-800 hover:border-slate-700'}">
                        <input type="radio" name="merge-primary-${gIdx}" ${isPrimary ? 'checked' : ''} onchange="setMergeGroupPrimary(${gIdx}, ${Number.isFinite(Number(bm.id)) ? bm.id : `'${escapeHtml(String(bm.id))}'`})" class="mt-1 text-amber-500 focus:ring-amber-500 bg-slate-800 border-slate-600" />
                        <div class="flex-1 min-w-0">
                            <div class="flex flex-wrap items-center gap-1.5">
                                <span class="text-xs font-semibold text-white truncate">${escapeHtml(bm.name || 'Untitled')}</span>
                                ${isPrimary ? '<span class="text-[10px] px-1.5 py-0.2 rounded bg-amber-500 text-slate-950 font-bold">Primary (Keep)</span>' : '<span class="text-[10px] px-1.5 py-0.2 rounded bg-slate-800 text-slate-400">Merge &amp; Absorb</span>'}
                                ${isPinned ? '<i class="fas fa-star text-amber-400 text-[10px]" title="Pinned"></i>' : ''}
                                <span class="text-[10px] font-mono text-slate-400">${escapeHtml(bm.category || 'Bookmarks')} &bull; ${clicks} clicks</span>
                            </div>
                            <div class="text-[11px] font-mono text-sky-400 truncate mt-0.5">${escapeHtml(bm.url || '')}</div>
                        </div>
                    </label>
                `;
            }).join('');

            return `
                <div class="p-3.5 rounded-xl bg-slate-800/70 border ${group.aiReviewed ? (group.selected ? 'border-teal-500/40' : 'border-slate-700/60 opacity-75') : 'border-slate-700/80'} space-y-2.5">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <label class="inline-flex flex-wrap items-center gap-2 cursor-pointer select-none">
                            <input type="checkbox" ${group.selected ? 'checked' : ''} onchange="toggleSingleMergeGroup(${gIdx}, this.checked)" class="rounded border-slate-600 bg-slate-900 text-amber-500 focus:ring-amber-500" />
                            <span class="text-xs font-bold text-white font-mono">${escapeHtml(group.domainKey)}</span>
                            <span class="text-[10px] px-2 py-0.5 rounded-full border ${badgeCls} font-semibold">${escapeHtml(group.kind)}</span>
                            ${group.aiReviewed ? `<span class="text-[10px] px-2 py-0.5 rounded-full border ${group.selected ? 'bg-teal-500/15 text-teal-300 border-teal-500/30' : 'bg-slate-700/60 text-slate-300 border-slate-600'} font-semibold"><i class="fas fa-wand-magic-sparkles mr-1"></i>${group.selected ? 'AI: Merge' : 'AI: Keep Separate'}</span>` : ''}
                        </label>
                        <span class="text-[11px] font-mono text-slate-400">${group.items.length} &rarr; 1</span>
                    </div>
                    ${group.aiReason ? `<p class="text-[11px] text-teal-300/90 bg-teal-500/10 border border-teal-500/20 rounded-lg px-2.5 py-1.5"><i class="fas fa-robot mr-1.5"></i>${escapeHtml(group.aiReason)}</p>` : ''}
                    <div class="space-y-1.5">${rowsHtml}</div>
                </div>
            `;
        }).join('');
    }

    window.refreshBookmarkMergeGroups = function () {
        const mode = document.getElementById('bm-merge-mode-select')?.value || 'near';
        _pendingMergeGroups = findDuplicateBookmarkGroups(mode);
        renderBookmarkMergeGroups();
    };

    window.openBookmarkMergeModal = function () {
        if (typeof window.switchTab === 'function') window.switchTab('tab-bookmarks');
        refreshBookmarkMergeGroups();
        const panel = document.getElementById('bm-merge-panel');
        if (panel) {
            panel.classList.remove('hidden');
            panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    };

    window.aiReviewDuplicateBookmarks = async function () {
        const apiKey = (localStorage.getItem('gemini_api_key') || '').trim();
        if (!apiKey || typeof callGeminiJson !== 'function') {
            showPortalToast('Configure your Gemini API Key in Settings & Security to run AI Review.', 'warn');
            return;
        }
        if (!_pendingMergeGroups.length) {
            showPortalToast('No candidate groups to review.', 'info');
            return;
        }

        const btn = document.getElementById('bm-merge-ai-btn');
        const origHtml = btn ? btn.innerHTML : '';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> <span>AI Reviewing...</span>';
        }

        try {
            const compactGroups = _pendingMergeGroups.slice(0, 40).map((g, idx) => ({
                group_index: idx,
                domain: g.domainKey,
                heuristic: g.kind,
                bookmarks: g.items.map(b => ({
                    id: String(b.id),
                    name: b.name || '',
                    url: b.url || '',
                    category: b.category || '',
                })),
            }));

            const prompt = `You are curating a personal bookmark directory. For each candidate group of bookmarks sharing a host, decide whether they are identical/near-identical/redundant (should_merge: true) OR genuinely distinct destinations that should stay separate (should_merge: false).
Guidelines:
- MERGE (true): identical URLs, tracking-param variants, root landing page + login/documents/subpage of the SAME single service (e.g. fidelity.com + fidelity.com/documents), duplicate news articles, or duplicate personal profile links.
- KEEP SEPARATE (false): distinct email accounts (different u/0, u/3 Gmail inboxes), distinct GitHub repositories, distinct journals/articles/grants on a shared platform.
For each group, return primary_id (the cleanest/root/best bookmark id to keep if merged) and a concise reason (max 12 words).
Return ONLY JSON: {"decisions":[{"group_index":0,"should_merge":true,"primary_id":"...","reason":"..."}]}

GROUPS:
${JSON.stringify(compactGroups)}`;

            const res = await callGeminiJson(apiKey, prompt, _stickyWorkingFlashModel || 'gemini-3.8-flash', null, { timeoutMs: 30000, maxOutputTokens: 4096 });
            const decisions = Array.isArray(res?.decisions) ? res.decisions : [];
            let applied = 0;
            decisions.forEach(d => {
                const g = _pendingMergeGroups[Number(d.group_index)];
                if (!g) return;
                g.selected = Boolean(d.should_merge);
                g.aiReviewed = true;
                g.aiReason = String(d.reason || '').trim();
                const matchedPrimary = g.items.find(b => String(b.id) === String(d.primary_id));
                if (matchedPrimary) g.primaryId = matchedPrimary.id;
                applied++;
            });
            renderBookmarkMergeGroups();
            const mergeCount = _pendingMergeGroups.filter(g => g.selected).length;
            showPortalToast(`AI reviewed ${applied} group${applied === 1 ? '' : 's'}: recommended merging ${mergeCount}.`);
        } catch (err) {
            showPortalToast(`AI Review failed: ${err.message || err}`, 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = origHtml;
            }
        }
    };

    window.closeBookmarkMergePanel = function () {
        const panel = document.getElementById('bm-merge-panel');
        if (panel) panel.classList.add('hidden');
    };

    window.toggleSingleMergeGroup = function (gIdx, checked) {
        if (_pendingMergeGroups[gIdx]) {
            _pendingMergeGroups[gIdx].selected = Boolean(checked);
            renderBookmarkMergeGroups();
        }
    };

    window.toggleAllMergeGroups = function (checked) {
        _pendingMergeGroups.forEach(g => { g.selected = Boolean(checked); });
        renderBookmarkMergeGroups();
    };

    window.setMergeGroupPrimary = function (gIdx, bmId) {
        if (_pendingMergeGroups[gIdx]) {
            _pendingMergeGroups[gIdx].primaryId = bmId;
            renderBookmarkMergeGroups();
        }
    };

    window.mergeSelectedBookmarkGroups = function () {
        const selected = _pendingMergeGroups.filter(g => g.selected && g.items.length > 1);
        if (!selected.length) {
            showPortalToast('Select at least one duplicate or same-domain group to merge.', 'warn');
            return;
        }

        let custom = getCustomBookmarks().slice();
        const deleted = getDeletedBookmarkIds().slice();
        const deletedStrSet = new Set(deleted.map(String));
        let pinned = getPinnedIds().slice();
        let remembered = getRememberedIds().slice();
        const usageStats = getUsageStats();
        let dynamicTags = {};
        try { dynamicTags = JSON.parse(localStorage.getItem('portal_ai_tags_cache') || '{}'); } catch (e) { }

        let mergedGroupCount = 0;
        let absorbedCount = 0;

        selected.forEach(group => {
            const primary = group.items.find(b => String(b.id) === String(group.primaryId)) || group.items[0];
            const absorbed = group.items.filter(b => String(b.id) !== String(primary.id));
            if (!primary || !absorbed.length) return;

            let totalClicks = 0;
            let maxLastUsed = 0;
            let anyPinned = false;
            let anyRemembered = false;
            const tagSet = new Set();
            const mergedLinksNotes = [];

            group.items.forEach(bm => {
                const idStr = String(bm.id);
                const st = usageStats[idStr];
                const bmClicks = st && st.count ? Number(st.count) : Number(bm.clicks || 0);
                totalClicks += bmClicks;
                if (st && st.lastUsed && st.lastUsed > maxLastUsed) maxLastUsed = st.lastUsed;
                if (pinned.some(pid => String(pid) === idStr) || bm.pinned) anyPinned = true;
                if (remembered.some(rid => String(rid) === idStr) || bm.remembered) anyRemembered = true;
                String(bm.ai_tags || '').split(',').map(t => t.trim()).filter(Boolean).forEach(t => tagSet.add(t));
            });

            absorbed.forEach(bm => {
                const u = String(bm.url || '').trim();
                if (u && normalizeExactUrlKey(u) !== normalizeExactUrlKey(primary.url)) {
                    mergedLinksNotes.push(`• ${bm.name || 'Link'}: ${u}`);
                }
            });

            let baseDesc = String(primary.description || '').trim();
            const extraNotes = mergedLinksNotes.filter(line => !baseDesc.includes(line)).join('\n');
            if (extraNotes) {
                baseDesc = baseDesc
                    ? `${baseDesc}\n\nMerged near-identical links:\n${extraNotes}`
                    : `Merged near-identical links:\n${extraNotes}`;
            }

            const mergedTags = Array.from(tagSet).join(', ');
            const mergedPrimary = {
                ...primary,
                domain: group.domainKey || primary.domain || 'web',
                clicks: totalClicks,
                pinned: anyPinned,
                remembered: anyRemembered,
                ai_tags: mergedTags || primary.ai_tags || '',
                description: baseDesc,
                isCustom: true,
            };

            const existingCustomIdx = custom.findIndex(c => String(c.id) === String(primary.id));
            if (existingCustomIdx !== -1) {
                custom[existingCustomIdx] = { ...custom[existingCustomIdx], ...mergedPrimary };
            } else {
                custom.unshift(mergedPrimary);
            }

            usageStats[String(primary.id)] = {
                count: totalClicks,
                lastUsed: maxLastUsed || Date.now(),
            };
            dynamicTags[primary.id] = mergedPrimary.ai_tags;

            const absorbedStrIds = new Set(absorbed.map(a => String(a.id)));
            custom = custom.filter(c => !absorbedStrIds.has(String(c.id)));
            pinned = pinned.filter(pid => !absorbedStrIds.has(String(pid)));
            remembered = remembered.filter(rid => !absorbedStrIds.has(String(rid)));
            if (anyPinned && !pinned.some(pid => String(pid) === String(primary.id))) {
                pinned.push(primary.id);
            }
            if (anyRemembered && !remembered.some(rid => String(rid) === String(primary.id))) {
                remembered.push(primary.id);
            }
            absorbed.forEach(a => {
                const idStr = String(a.id);
                if (!deletedStrSet.has(idStr)) {
                    deleted.push(a.id);
                    deletedStrSet.add(idStr);
                }
                delete usageStats[idStr];
                delete dynamicTags[a.id];
            });

            mergedGroupCount++;
            absorbedCount += absorbed.length;
        });

        saveCustomBookmarks(custom);
        saveDeletedBookmarkIds(deleted);
        localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify(pinned));
        saveRememberedIds(remembered);
        saveUsageStats(usageStats);
        try {
            localStorage.setItem('portal_ai_tags_cache', JSON.stringify(dynamicTags));
            localStorage.removeItem('portal_ai_topics_cache_v1');
        } catch (e) { }

        renderAll();
        refreshBookmarkMergeGroups();
        showPortalToast(`Merged ${absorbedCount} bookmark${absorbedCount === 1 ? '' : 's'} across ${mergedGroupCount} group${mergedGroupCount === 1 ? '' : 's'}! Sync to Drive to persist to cloud.`);
    };

    // -------------------------------------------------------------------------
    // 6. ADD & EDIT BOOKMARK MODAL, FORM & REFRESH TAGS
    // -------------------------------------------------------------------------
    window.openAddBookmarkModal = function (defaultCat) {
        const modal = document.getElementById('add-bookmark-modal');
        if (!modal) return;

        const titleEl = document.getElementById('add-modal-title');
        if (titleEl) {
            titleEl.innerHTML = '<i class="fas fa-plus-circle text-sky-400"></i> Add New Bookmark';
        }

        const editId = document.getElementById('bm-edit-id');
        if (editId) editId.value = '';

        const catSelect = document.getElementById('bm-new-cat');
        if (catSelect) {
            if (defaultCat && Array.from(catSelect.options).some(o => o.value === defaultCat)) {
                catSelect.value = defaultCat;
            } else {
                catSelect.value = 'Bookmarks';
            }
        }

        const nameEl = document.getElementById('bm-new-name');
        if (nameEl) nameEl.value = '';

        const urlEl = document.getElementById('bm-new-url');
        if (urlEl) urlEl.value = '';

        const subEl = document.getElementById('bm-new-sub');
        if (subEl) subEl.value = '';

        const tagsEl = document.getElementById('bm-new-tags');
        if (tagsEl) tagsEl.value = '';

        const pinEl = document.getElementById('bm-new-pin');
        if (pinEl) pinEl.checked = (defaultCat === 'Dashboard');

        modal.classList.remove('hidden');
        modal.classList.add('flex');
        if (nameEl) nameEl.focus();
    };

    window.closeAddBookmarkModal = function () {
        const modal = document.getElementById('add-bookmark-modal');
        if (!modal) return;
        modal.classList.add('hidden');
        modal.classList.remove('flex');
    };

    window.refreshPortal = async function() {
        const btn = document.getElementById('portal-refresh-btn') || document.getElementById('ai-refresh-btn');
        const originalHTML = btn ? btn.innerHTML : '';
        if (btn) {
            btn.innerHTML = '<i class="fas fa-spinner fa-spin text-sky-400"></i> Refreshing...';
            btn.disabled = true;
        }

        try {
            const allBms = getAllBookmarks();
            const dynamicTags = JSON.parse(localStorage.getItem('portal_ai_tags_cache') || '{}');
            let refreshedCount = 0;

            for (const bm of allBms) {
                const tags = generateSemanticTags(bm.name, bm.domain, bm.subfolder, bm.category);
                dynamicTags[bm.id] = tags;
                bm.ai_tags = tags;
                if (!bm.description) {
                    bm.description = generateBookmarkDescription(bm.name, bm.domain, bm.subfolder, bm.category, bm.url);
                }
                refreshedCount++;
            }

            localStorage.setItem('portal_ai_tags_cache', JSON.stringify(dynamicTags));

            const custom = getCustomBookmarks();
            let customUpdated = false;
            custom.forEach(b => {
                if (dynamicTags[b.id]) {
                    b.ai_tags = dynamicTags[b.id];
                    customUpdated = true;
                }
                if (!b.description) {
                    b.description = generateBookmarkDescription(b.name, b.domain, b.subfolder, b.category, b.url);
                    customUpdated = true;
                }
            });
            if (customUpdated) {
                saveCustomBookmarks(custom);
            }

            // Full UI re-render: Rankings, Favorites, Save for Later, Directory, Stats & Search
            renderAll();
            if (searchQuery && searchQuery.trim()) {
                renderDashboardSearchResults();
            }

            showPortalToast(`Refreshed ${refreshedCount} bookmarks & workspace index`);

            if (btn) {
                btn.innerHTML = '<i class="fas fa-check text-emerald-400"></i> Refreshed!';
                setTimeout(() => {
                    btn.innerHTML = originalHTML;
                    btn.disabled = false;
                }, 2000);
            }

        } catch (err) {
            console.error("Failed to refresh portal:", err);
            if (btn) {
                btn.innerHTML = '<i class="fas fa-exclamation-circle text-rose-400"></i> Refresh Failed';
                setTimeout(() => {
                    btn.innerHTML = originalHTML;
                    btn.disabled = false;
                }, 2000);
            }
        }
    };
    // Backwards compatibility alias
    window.refreshAITags = window.refreshPortal;

    // -------------------------------------------------------------------------
    // 6B. INLINE ELABORATE BOOKMARK CREATOR & EDITOR (No Popup)
    // -------------------------------------------------------------------------
    function populateInlineBookmarkDatalist() {
        const dl = document.getElementById('inline-bm-sub-datalist');
        const catSel = document.getElementById('inline-bm-cat');
        const allBms = getAllBookmarks();
        if (dl) {
            const subs = Array.from(new Set(allBms.map(b => b.subfolder).filter(Boolean))).sort();
            dl.innerHTML = subs.map(s => `<option value="${escapeHtml(s)}">`).join('');
        }
        if (catSel) {
            const existingVals = new Set(Array.from(catSel.options).map(o => o.value));
            Array.from(new Set(allBms.map(b => b.category).filter(Boolean))).forEach(c => {
                if (!existingVals.has(c)) {
                    const opt = document.createElement('option');
                    opt.value = c;
                    opt.textContent = c;
                    catSel.appendChild(opt);
                }
            });
        }
    }

    window.toggleInlineBookmarkEditor = function (forceOpen, bmToEdit = null) {
        const panel = document.getElementById('inline-bookmark-editor');
        if (!panel) return;
        const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : panel.classList.contains('hidden');
        if (!shouldOpen) {
            panel.classList.add('hidden');
            return;
        }
        populateInlineBookmarkDatalist();

        const titleEl = document.getElementById('inline-bm-form-title');
        const editIdEl = document.getElementById('inline-bm-edit-id');
        const nameEl = document.getElementById('inline-bm-name');
        const urlEl = document.getElementById('inline-bm-url');
        const catEl = document.getElementById('inline-bm-cat');
        const subEl = document.getElementById('inline-bm-sub');
        const tagsEl = document.getElementById('inline-bm-tags');
        const descEl = document.getElementById('inline-bm-desc');
        const pinEl = document.getElementById('inline-bm-pin');
        const remEl = document.getElementById('inline-bm-remember');
        const submitBtn = document.getElementById('inline-bm-submit-btn');

        if (bmToEdit) {
            if (titleEl) titleEl.innerHTML = '<i class="fas fa-pen text-sky-400"></i> Edit Bookmark';
            if (editIdEl) editIdEl.value = String(bmToEdit.id);
            if (nameEl) nameEl.value = bmToEdit.name || '';
            if (urlEl) urlEl.value = bmToEdit.url || '';
            if (catEl) catEl.value = bmToEdit.category || 'Bookmarks';
            if (subEl) subEl.value = bmToEdit.subfolder || '';
            if (tagsEl) tagsEl.value = bmToEdit.ai_tags || '';
            if (descEl) descEl.value = bmToEdit.description || '';
            if (pinEl) pinEl.checked = getPinnedIds().includes(bmToEdit.id);
            if (remEl) remEl.checked = getRememberedIds().includes(bmToEdit.id);
            if (submitBtn) submitBtn.innerHTML = '<i class="fas fa-save"></i> <span>Update Bookmark</span>';
        } else {
            if (titleEl) titleEl.innerHTML = '<i class="fas fa-plus-circle text-sky-400"></i> Add New Bookmark';
            if (editIdEl) editIdEl.value = '';
            if (nameEl) nameEl.value = '';
            if (urlEl) urlEl.value = '';
            if (catEl) catEl.value = (activeCategory !== 'all' && activeCategory !== 'pinned') ? activeCategory : 'Bookmarks';
            if (subEl) subEl.value = activeSubfolder || '';
            if (tagsEl) tagsEl.value = '';
            if (descEl) descEl.value = '';
            if (pinEl) pinEl.checked = false;
            if (remEl) remEl.checked = false;
            if (submitBtn) submitBtn.innerHTML = '<i class="fas fa-check"></i> <span>Save Bookmark</span>';
        }

        panel.classList.remove('hidden');
        panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        if (nameEl) setTimeout(() => nameEl.focus(), 120);
    };

    window.closeInlineBookmarkEditor = function () {
        const panel = document.getElementById('inline-bookmark-editor');
        if (panel) panel.classList.add('hidden');
    };

    window.autoFillInlineBookmarkTags = function () {
        const name = document.getElementById('inline-bm-name')?.value.trim() || '';
        const url = document.getElementById('inline-bm-url')?.value.trim() || '';
        const cat = document.getElementById('inline-bm-cat')?.value || 'Bookmarks';
        const sub = document.getElementById('inline-bm-sub')?.value.trim() || 'General';
        let domain = 'web';
        try { domain = new URL(url.startsWith('http') ? url : `https://${url}`).hostname.replace(/^www\./, ''); } catch (e) { }
        const tagsEl = document.getElementById('inline-bm-tags');
        if (tagsEl) tagsEl.value = generateSemanticTags(name || domain, domain, sub, cat);
    };

    window.submitInlineBookmarkForm = function (event) {
        if (event) event.preventDefault();
        const editIdVal = document.getElementById('inline-bm-edit-id')?.value;
        const name = document.getElementById('inline-bm-name')?.value.trim() || '';
        let url = document.getElementById('inline-bm-url')?.value.trim() || '';
        const category = document.getElementById('inline-bm-cat')?.value || 'Bookmarks';
        const subfolder = document.getElementById('inline-bm-sub')?.value.trim() || 'General';
        const customTags = document.getElementById('inline-bm-tags')?.value.trim() || '';
        const customDesc = document.getElementById('inline-bm-desc')?.value.trim() || '';
        const isPin = Boolean(document.getElementById('inline-bm-pin')?.checked);
        const isRemember = Boolean(document.getElementById('inline-bm-remember')?.checked);

        if (!name || !url) return;
        if (!/^https?:\/\//i.test(url)) url = 'https://' + url;

        let domain = 'web';
        try { domain = new URL(url).hostname.replace(/^www\./, ''); } catch (err) { domain = url.split('/')[2] || 'web'; }

        const finalTags = customTags || generateSemanticTags(name, domain, subfolder, category);
        const finalDesc = customDesc || generateBookmarkDescription(name, domain, subfolder, category, url);

        let targetId;
        if (editIdVal) {
            targetId = isNaN(Number(editIdVal)) ? editIdVal : Number(editIdVal);
            const custom = getCustomBookmarks();
            const idx = custom.findIndex(b => b.id === targetId);
            const updatedObj = {
                id: targetId,
                name,
                url,
                category,
                subfolder,
                path: `${category} / ${subfolder}`,
                path_parts: [category, subfolder],
                domain,
                ai_tags: finalTags,
                description: finalDesc,
                isCustom: true,
            };
            if (idx !== -1) custom[idx] = { ...custom[idx], ...updatedObj };
            else custom.unshift(updatedObj);
            saveCustomBookmarks(custom);
        } else {
            targetId = Date.now();
            const newBm = {
                id: targetId,
                name,
                url,
                category,
                subfolder,
                path: `${category} / ${subfolder}`,
                path_parts: [category, subfolder],
                domain,
                ai_tags: finalTags,
                description: finalDesc,
                isCustom: true,
            };
            const custom = getCustomBookmarks();
            custom.unshift(newBm);
            saveCustomBookmarks(custom);

            const stats = getUsageStats();
            stats[String(targetId)] = { count: 1, lastUsed: Date.now() };
            saveUsageStats(stats);
        }

        try {
            const dynamicTags = JSON.parse(localStorage.getItem('portal_ai_tags_cache') || '{}');
            dynamicTags[targetId] = finalTags;
            localStorage.setItem('portal_ai_tags_cache', JSON.stringify(dynamicTags));
        } catch (e) { }

        let pinned = getPinnedIds().filter(id => id !== targetId);
        if (isPin) pinned.unshift(targetId);
        localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify(pinned));

        let remembered = getRememberedIds().filter(id => id !== targetId);
        if (isRemember) remembered.unshift(targetId);
        saveRememberedIds(remembered);

        closeInlineBookmarkEditor();
        renderAll();
        if (searchQuery && searchQuery.trim()) renderDashboardSearchResults();
        showPortalToast(editIdVal ? `Updated "${name}"` : `Added "${name}" to ${category}`);
    };

    function initAddBookmarkForm() {
        const form = document.getElementById('add-bookmark-form');
        if (!form) return;

        form.addEventListener('submit', (e) => {
            e.preventDefault();
            const editIdVal = document.getElementById('bm-edit-id')?.value;
            const name = document.getElementById('bm-new-name')?.value.trim() || '';
            let url = document.getElementById('bm-new-url')?.value.trim() || '';
            const category = document.getElementById('bm-new-cat')?.value || 'Bookmarks';
            let subfolder = document.getElementById('bm-new-sub')?.value.trim() || 'General';
            const customTags = document.getElementById('bm-new-tags')?.value.trim() || '';
            const pinEl = document.getElementById('bm-new-pin');
            const isPin = pinEl ? pinEl.checked : false;

            if (!name || !url) return;
            if (!url.startsWith('http://') && !url.startsWith('https://')) {
                url = 'https://' + url;
            }

            let domain = 'web';
            try {
                domain = new URL(url).hostname.replace(/^www\./, '');
            } catch (err) {
                domain = url.split('/')[2] || 'web';
            }

            const finalTags = customTags || generateSemanticTags(name, domain, subfolder, category);

            if (editIdVal) {
                // EDIT EXISTING BOOKMARK
                const bmId = isNaN(Number(editIdVal)) ? editIdVal : Number(editIdVal);
                const custom = getCustomBookmarks();
                const existingIdx = custom.findIndex(b => b.id === bmId);

                if (existingIdx !== -1) {
                    custom[existingIdx].name = name;
                    custom[existingIdx].url = url;
                    custom[existingIdx].category = category;
                    custom[existingIdx].subfolder = subfolder;
                    custom[existingIdx].path = `${category} / ${subfolder}`;
                    custom[existingIdx].path_parts = [category, subfolder];
                    custom[existingIdx].domain = domain;
                    custom[existingIdx].ai_tags = finalTags;
                    custom[existingIdx].description = generateBookmarkDescription(name, domain, subfolder, category, url);
                    saveCustomBookmarks(custom);
                } else {
                    const overrideBm = {
                        id: bmId,
                        name: name,
                        url: url,
                        category: category,
                        subfolder: subfolder,
                        path: `${category} / ${subfolder}`,
                        path_parts: [category, subfolder],
                        domain: domain,
                        ai_tags: finalTags,
                        isCustom: true
                    };
                    custom.unshift(overrideBm);
                    saveCustomBookmarks(custom);
                }

                const dynamicTags = JSON.parse(localStorage.getItem('portal_ai_tags_cache') || '{}');
                dynamicTags[bmId] = finalTags;
                localStorage.setItem('portal_ai_tags_cache', JSON.stringify(dynamicTags));

                let pinned = getPinnedIds().filter(id => id !== bmId);
                if (isPin) {
                    pinned.unshift(bmId);
                }
                localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify(pinned));

            } else {
                // ADD NEW BOOKMARK
                const newId = Date.now();
                const desc = generateBookmarkDescription(name, domain, subfolder, category, url);
                const newBm = {
                    id: newId,
                    name: name,
                    url: url,
                    category: category,
                    subfolder: subfolder,
                    path: `${category} / ${subfolder}`,
                    path_parts: [category, subfolder],
                    domain: domain,
                    ai_tags: finalTags,
                    description: desc,
                    isCustom: true
                };

                const custom = getCustomBookmarks();
                custom.unshift(newBm);
                saveCustomBookmarks(custom);

                const dynamicTags = JSON.parse(localStorage.getItem('portal_ai_tags_cache') || '{}');
                dynamicTags[newId] = finalTags;
                localStorage.setItem('portal_ai_tags_cache', JSON.stringify(dynamicTags));

                if (isPin) {
                    const pinned = getPinnedIds();
                    if (!pinned.includes(newId)) {
                        pinned.unshift(newId);
                        localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify(pinned));
                    }
                }

                const stats = getUsageStats();
                stats[String(newId)] = { count: 1, lastUsed: Date.now() };
                saveUsageStats(stats);
            }

            closeAddBookmarkModal();
            renderAll();
            if (searchQuery && searchQuery.trim()) {
                renderDashboardSearchResults();
            }
        });
    }

    // -------------------------------------------------------------------------
    // 7. FAVORITES (TOP 20 MOST CLICKED) & SIMILARITY / RELEVANCE RANKING ENGINE
    // -------------------------------------------------------------------------
    function compareBookmarksByFavoritesRank(a, b, stats, pinnedSet) {
        const countA = (stats[String(a.id)] && stats[String(a.id)].count) || 0;
        const countB = (stats[String(b.id)] && stats[String(b.id)].count) || 0;
        if (countB !== countA) return countB - countA;

        const timeA = (stats[String(a.id)] && stats[String(a.id)].lastUsed) || 0;
        const timeB = (stats[String(b.id)] && stats[String(b.id)].lastUsed) || 0;
        if (timeB !== timeA) return timeB - timeA;

        const pinA = pinnedSet.has(a.id) ? 1 : 0;
        const pinB = pinnedSet.has(b.id) ? 1 : 0;
        if (pinB !== pinA) return pinB - pinA;

        return String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
    }

    function renderDashboardFavorites() {
        const grid = document.getElementById('dashboard-favorites-grid');
        if (!grid) return;

        const allBms = getAllBookmarks();
        const pinnedSet = new Set(getPinnedIds());
        const stats = getUsageStats();

        const sorted = [...allBms].sort((a, b) => compareBookmarksByFavoritesRank(a, b, stats, pinnedSet));

        const top20 = sorted.slice(0, 20);

        grid.innerHTML = top20.map((bm, index) => {
            const rank = index + 1;
            const domain = bm.domain || 'web';
            const faviconUrl = `https://www.google.com/s2/favicons?domain=${domain}&sz=64`;
            const count = (stats[String(bm.id)] && stats[String(bm.id)].count) || 0;

            let rankBadgeClass = 'bg-slate-800 text-slate-400 border-slate-700';
            if (rank === 1) rankBadgeClass = 'bg-amber-500/20 text-amber-300 border-amber-500/40 font-bold';
            else if (rank === 2) rankBadgeClass = 'bg-slate-300/20 text-slate-200 border-slate-400/40 font-bold';
            else if (rank === 3) rankBadgeClass = 'bg-amber-700/20 text-amber-400 border-amber-600/40 font-bold';

            return `
                <div draggable="true" ondragstart="handlePortalBookmarkDragStart(event, ${bm.id})" onclick="trackLaunch(${bm.id}, '${escapeHtml(bm.url)}')"
                    class="group relative bg-slate-900/90 hover:bg-slate-800/90 border border-slate-800 hover:border-sky-500/50 rounded-xl p-3 cursor-pointer transition shadow-sm hover:shadow-md flex flex-col justify-between"
                    title="${escapeHtml(bm.name)} (${count} launches) - Click to launch">
                    <div>
                        <div class="flex items-center justify-between gap-1.5 mb-2">
                            <span class="text-[10px] font-mono px-1.5 py-0.5 rounded border ${rankBadgeClass}">
                                #${rank}
                            </span>
                            <div class="flex items-center gap-1">
                                <button onclick="event.stopPropagation(); toggleRemember(${bm.id});" data-remember-btn="${bm.id}"
                                    class="w-5 h-5 rounded hover:bg-slate-700/60 text-slate-400 hover:text-emerald-400 flex items-center justify-center transition text-[10px]"
                                    title="${getRememberedIds().includes(bm.id) ? 'Remove from Save for Later' : 'Save for Later'}">
                                    <i class="${getRememberedIds().includes(bm.id) ? 'fas text-emerald-400' : 'far'} fa-bookmark"></i>
                                </button>
                                <span class="text-[9px] font-mono font-bold text-amber-400 bg-amber-500/10 border border-amber-500/30 px-1.5 py-0.5 rounded-full flex items-center gap-0.5">
                                    <i class="fas fa-fire text-amber-400 text-[8px]"></i> ${count}
                                </span>
                            </div>
                        </div>
                        <div class="flex items-center gap-2 mb-1.5">
                            <img src="${faviconUrl}" alt="" onerror="this.onerror=null;this.src='../../images/favicon.png'" class="w-4 h-4 object-contain flex-shrink-0 rounded-sm">
                            <span class="text-[10px] font-mono text-slate-400 truncate flex-1" title="${escapeHtml(domain)}">
                                ${escapeHtml(domain)}
                            </span>
                        </div>
                        <h4 class="text-xs font-semibold text-slate-200 group-hover:text-sky-300 transition line-clamp-1 leading-snug">
                            ${escapeHtml(bm.name)}
                        </h4>
                    </div>
                    <div class="mt-2 pt-1.5 border-t border-slate-800/60 flex items-center justify-between text-[10px] text-slate-500">
                        <span class="truncate">${escapeHtml(bm.subfolder || bm.category || 'Link')}</span>
                        <i class="fas fa-external-link-alt text-[8px] text-slate-400 group-hover:text-sky-400 group-hover:translate-x-0.5 transition-transform"></i>
                    </div>
                </div>
            `;
        }).join('');
        if (typeof renderDashboardTopicCards === 'function') {
            renderDashboardTopicCards();
        }
    }
    window.renderDashboardFavorites = renderDashboardFavorites;

    function renderDashboardDailyDrivers() {
        renderDashboardFavorites();
    }

    // -------------------------------------------------------------------------
    // 7B. AI BOOKMARK TOPICS (5-6 AI TOPICS, TOP 5 LINKS PER TOPIC BY CLICKS)
    // -------------------------------------------------------------------------
    const AI_BOOKMARK_TOPICS_CACHE_KEY = 'portal_ai_bookmark_topics_v1';
    let _aiTopicsClassifying = false;
    let _aiTopicsAutoTriggered = false;
    const _expandedAiTopicIds = new Set();

    const AI_TOPIC_ACCENTS = {
        sky:     { border: 'border-sky-500/35',     iconBg: 'bg-sky-500/15 text-sky-400',         badge: 'bg-sky-500/15 text-sky-300 border-sky-500/30',         hover: 'hover:border-sky-500/50' },
        emerald: { border: 'border-emerald-500/35', iconBg: 'bg-emerald-500/15 text-emerald-400', badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30', hover: 'hover:border-emerald-500/50' },
        amber:   { border: 'border-amber-500/35',   iconBg: 'bg-amber-500/15 text-amber-400',     badge: 'bg-amber-500/15 text-amber-300 border-amber-500/30',     hover: 'hover:border-amber-500/50' },
        violet:  { border: 'border-violet-500/35',  iconBg: 'bg-violet-500/15 text-violet-400',   badge: 'bg-violet-500/15 text-violet-300 border-violet-500/30',   hover: 'hover:border-violet-500/50' },
        rose:    { border: 'border-rose-500/35',    iconBg: 'bg-rose-500/15 text-rose-400',       badge: 'bg-rose-500/15 text-rose-300 border-rose-500/30',       hover: 'hover:border-rose-500/50' },
        teal:    { border: 'border-teal-500/35',    iconBg: 'bg-teal-500/15 text-teal-400',       badge: 'bg-teal-500/15 text-teal-300 border-teal-500/30',       hover: 'hover:border-teal-500/50' },
        cyan:    { border: 'border-cyan-500/35',    iconBg: 'bg-cyan-500/15 text-cyan-400',       badge: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',       hover: 'hover:border-cyan-500/50' },
        indigo:  { border: 'border-indigo-500/35',  iconBg: 'bg-indigo-500/15 text-indigo-400',   badge: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',   hover: 'hover:border-indigo-500/50' },
    };

    const HEURISTIC_TOPIC_DEFS = [
        {
            id: 'ai-research',
            name: 'AI, Research & Academia',
            icon: 'fa-flask',
            accent: 'sky',
            description: 'AI labs, academic portals, grants, publications, and university workflows.',
            rx: /\b(arxiv|pubmed|biorxiv|scholar|orcid|openalex|nsf|nih|twu|utexas|ualr|university|canvas|blackboard|research|paper|journal|bioinformatics|protein|pdb|uniprot|huggingface|openai|anthropic|gemini|claude|llm|kaggle|neurips|icml|ieee|acm|nature|science|springer|elsevier|overleaf|zotero|mendeley)\b/i,
        },
        {
            id: 'communication',
            name: 'Communication & Productivity',
            icon: 'fa-comments',
            accent: 'cyan',
            description: 'Email, messaging, calendars, cloud drives, and daily collaboration tools.',
            rx: /\b(gmail|mail|outlook|yahoo|proton|slack|discord|teams|zoom|meet|webex|whatsapp|telegram|calendar|drive\.google|docs\.google|sheets|notion|trello|asana|todoist|dropbox|onedrive|icloud|linkedin|twitter|x\.com|reddit|facebook|instagram|messaging)\b/i,
        },
        {
            id: 'financial',
            name: 'Financial & Accounts',
            icon: 'fa-landmark',
            accent: 'emerald',
            description: 'Banking, credit cards, taxes, payroll, investments, and billing portals.',
            rx: /\b(bank|chase|citi|amex|americanexpress|wellsfargo|bofa|bankofamerica|capitalone|discover|paypal|venmo|zelle|stripe|fidelity|vanguard|schwab|robinhood|coinbase|irs|tax|turbotax|mint|credit|loan|mortgage|payroll|trs|retirement|401k|insurance|billing|finance|invest|accounts)\b/i,
        },
        {
            id: 'health-life',
            name: 'Health, Family & Life',
            icon: 'fa-heart-pulse',
            accent: 'rose',
            description: 'Healthcare portals, wellness, travel, government services, and personal life.',
            rx: /\b(health|medical|clinic|hospital|mychart|doctor|dental|vision|pharmacy|cvs|walgreens|fitness|gym|nutrition|travel|airline|flight|hotel|airbnb|expedia|booking|dmv|passport|usps|fedex|ups|govt|gov|islamic|quran|masjid|charity|donate|family|home|real\s*estate|zillow)\b/i,
        },
        {
            id: 'dev-tools',
            name: 'Dev, Cloud & Tools',
            icon: 'fa-code',
            accent: 'violet',
            description: 'Code hosting, cloud consoles, databases, APIs, Linux, and developer utilities.',
            rx: /\b(github|gitlab|bitbucket|stackoverflow|npmjs|pypi|docker|kubernetes|aws|azure|console\.cloud|gcp|cloudflare|vercel|netlify|heroku|supabase|firebase|postgres|mysql|sqlite|python|pytorch|vscode|terminal|linux|ssh|api|dev|json|regex|colab|jupyter|tacc)\b/i,
        },
        {
            id: 'media-shopping',
            name: 'News, Media & Shopping',
            icon: 'fa-newspaper',
            accent: 'amber',
            description: 'News outlets, streaming, podcasts, books, retail, and everyday shopping.',
            rx: /\b(news|nytimes|bbc|cnn|reuters|aljazeera|npr|youtube|spotify|netflix|prime|hulu|podcast|audible|kindle|goodreads|amazon|walmart|target|bestbuy|costco|ebay|etsy|ikea|shopping|store|food|recipe|restaurant)\b/i,
        },
    ];

    function buildHeuristicBookmarkTopics(allBms) {
        const buckets = HEURISTIC_TOPIC_DEFS.map(def => ({
            id: def.id,
            name: def.name,
            icon: def.icon,
            accent: def.accent,
            description: def.description,
            bookmarkIds: [],
        }));
        const byId = Object.fromEntries(buckets.map(b => [b.id, b]));

        (allBms || []).forEach(bm => {
            const hay = `${bm.name || ''} ${bm.domain || ''} ${bm.url || ''} ${bm.category || ''} ${bm.subfolder || ''} ${bm.ai_tags || ''}`;
            let placed = false;
            for (const def of HEURISTIC_TOPIC_DEFS) {
                if (def.rx.test(hay)) {
                    byId[def.id].bookmarkIds.push(bm.id);
                    placed = true;
                    break;
                }
            }
            if (!placed) {
                const cat = String(bm.category || '').toLowerCase();
                if (cat === 'work') byId['ai-research'].bookmarkIds.push(bm.id);
                else if (cat === 'tools') byId['dev-tools'].bookmarkIds.push(bm.id);
                else if (cat === 'dashboard') byId['communication'].bookmarkIds.push(bm.id);
                else byId['health-life'].bookmarkIds.push(bm.id);
            }
        });

        return {
            source: 'heuristic',
            updatedAt: new Date().toISOString(),
            bookmarkCount: (allBms || []).length,
            topics: buckets.filter(t => t.bookmarkIds.length > 0),
        };
    }

    function tokenizeTopicText(str) {
        return new Set(
            String(str || '')
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, ' ')
                .split(/\s+/)
                .filter(w => w.length >= 3)
        );
    }

    function assignBookmarkToBestTopic(bm, topics) {
        if (!topics || !topics.length) return;
        const bmTokens = tokenizeTopicText(`${bm.name || ''} ${bm.domain || ''} ${bm.category || ''} ${bm.subfolder || ''} ${bm.ai_tags || ''}`);
        let bestTopic = topics[0];
        let bestScore = -1;
        for (const t of topics) {
            const tTokens = tokenizeTopicText(`${t.name || ''} ${t.description || ''}`);
            let overlap = 0;
            bmTokens.forEach(tok => { if (tTokens.has(tok)) overlap += 1; });
            if (overlap > bestScore) {
                bestScore = overlap;
                bestTopic = t;
            }
        }
        if (bestScore <= 0) {
            // Fall back to the largest topic bucket so misc links don't distort small focused topics
            bestTopic = topics.reduce((a, b) => ((b.bookmarkIds.length > a.bookmarkIds.length) ? b : a), topics[0]);
        }
        bestTopic.bookmarkIds.push(bm.id);
    }

    function normalizeAiTopicsResult(rawObj, allBms) {
        const rawTopics = Array.isArray(rawObj && rawObj.topics) ? rawObj.topics : (Array.isArray(rawObj) ? rawObj : []);
        const bmMap = new Map(allBms.map(b => [String(b.id), b]));
        const seenIds = new Set();
        const accentCycle = Object.keys(AI_TOPIC_ACCENTS);

        let topics = rawTopics
            .map((t, idx) => {
                const name = String((t && t.name) || `Topic ${idx + 1}`).trim().slice(0, 48);
                const rawIcon = String((t && t.icon) || '').trim();
                const icon = /^fa-[a-z0-9-]+$/i.test(rawIcon) ? rawIcon : 'fa-folder-open';
                const rawAccent = String((t && t.accent) || '').trim().toLowerCase();
                const accent = AI_TOPIC_ACCENTS[rawAccent] ? rawAccent : accentCycle[idx % accentCycle.length];
                const description = String((t && t.description) || '').trim().slice(0, 140);
                const ids = [];
                const rawIds = Array.isArray(t && t.bookmarkIds) ? t.bookmarkIds : (Array.isArray(t && t.ids) ? t.ids : []);
                for (const rawId of rawIds) {
                    const key = String(rawId);
                    const bm = bmMap.get(key);
                    if (bm && !seenIds.has(key)) {
                        seenIds.add(key);
                        ids.push(bm.id);
                    }
                }
                return {
                    id: `ai-topic-${idx + 1}`,
                    name,
                    icon,
                    accent,
                    description,
                    bookmarkIds: ids,
                };
            })
            .filter(t => t.name && t.bookmarkIds.length > 0);

        if (!topics.length) {
            return buildHeuristicBookmarkTopics(allBms);
        }

        // Clamp to 4–8 topics by folding smallest spillover topics if Gemini returned > 8
        if (topics.length > 8) {
            topics.sort((a, b) => b.bookmarkIds.length - a.bookmarkIds.length);
            const kept = topics.slice(0, 6);
            const overflow = topics.slice(6);
            for (const extra of overflow) {
                for (const id of extra.bookmarkIds) {
                    const bm = bmMap.get(String(id));
                    if (bm) assignBookmarkToBestTopic(bm, kept);
                }
            }
            topics = kept;
        }

        // Assign any bookmark IDs missed by Gemini so 100% of current bookmarks are represented
        for (const bm of allBms) {
            if (!seenIds.has(String(bm.id))) {
                seenIds.add(String(bm.id));
                assignBookmarkToBestTopic(bm, topics);
            }
        }

        return {
            source: 'gemini',
            updatedAt: new Date().toISOString(),
            bookmarkCount: allBms.length,
            topics: topics.filter(t => t.bookmarkIds.length > 0),
        };
    }

    function readCachedAiTopics() {
        try {
            const raw = localStorage.getItem(AI_BOOKMARK_TOPICS_CACHE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (parsed && Array.isArray(parsed.topics) && parsed.topics.length) return parsed;
        } catch (e) { }
        return null;
    }

    window.toggleAiTopicExpand = function (topicId) {
        if (_expandedAiTopicIds.has(topicId)) _expandedAiTopicIds.delete(topicId);
        else _expandedAiTopicIds.add(topicId);
        renderDashboardTopicCards();
    };

    window.classifyBookmarksIntoTopics = async function (force = false) {
        if (_aiTopicsClassifying) return;
        const allBms = getAllBookmarks();
        if (!allBms.length) return;

        const statusEl = document.getElementById('ai-topics-status');
        const btnEl = document.getElementById('ai-topics-refresh-btn');
        const apiKey = (localStorage.getItem('gemini_api_key') || '').trim();

        if (!apiKey) {
            const heuristic = buildHeuristicBookmarkTopics(allBms);
            try { localStorage.setItem(AI_BOOKMARK_TOPICS_CACHE_KEY, JSON.stringify(heuristic)); } catch (e) { }
            renderDashboardTopicCards();
            if (force) {
                showPortalToast('Add a Gemini API Key in Settings & Security for AI topic discovery. Showing smart local topics.', 'warn');
            }
            return;
        }

        _aiTopicsClassifying = true;
        _aiTopicsAutoTriggered = true;
        if (btnEl) {
            btnEl.disabled = true;
            btnEl.innerHTML = '<i class="fas fa-spinner fa-spin"></i> <span>Classifying...</span>';
        }
        if (statusEl) statusEl.textContent = 'AI classifying...';

        try {
            const manifest = allBms.map(bm =>
                `${bm.id}|${String(bm.name || '').replace(/\|/g, ' ').slice(0, 48)}|${bm.domain || ''}|${bm.category || ''}/${bm.subfolder || ''}|${String(bm.ai_tags || '').replace(/\|/g, ' ').slice(0, 40)}`
            ).join('\n');

            const prompt = `Classify ALL ${allBms.length} personal bookmarks below into 5 or 6 broad, clear topics (minimum 4, maximum 7 topics — e.g., Health, Financial, Communication, AI & Research, Dev & Tools, Media & Life, adapted to what actually appears in the bookmarks).
Every bookmark ID MUST appear in exactly one topic.

Return STRICT JSON matching:
{
  "topics": [
    {
      "name": "Short Topic Title (2-4 words)",
      "icon": "fa-heart-pulse|fa-landmark|fa-comments|fa-flask|fa-code|fa-newspaper|fa-briefcase|fa-graduation-cap",
      "accent": "sky|emerald|amber|violet|rose|teal|cyan|indigo",
      "description": "Concise 8-14 word summary of this topic.",
      "bookmarkIds": [1, 2, 3]
    }
  ]
}

Bookmarks (id|name|domain|folder|tags):
${manifest}`;

            const aiResult = await callGeminiJson(
                apiKey,
                prompt,
                'gemini-3.8-flash',
                (st) => { if (statusEl) statusEl.textContent = st; },
                { timeoutMs: 35000, maxOutputTokens: 8192 }
            );
            const normalized = normalizeAiTopicsResult(aiResult, allBms);
            try { localStorage.setItem(AI_BOOKMARK_TOPICS_CACHE_KEY, JSON.stringify(normalized)); } catch (e) { }
            renderDashboardTopicCards();
            if (force) {
                showPortalToast(`AI classified ${allBms.length} bookmarks into ${normalized.topics.length} topics.`);
            }
        } catch (err) {
            console.warn('[AI Bookmark Topics]', err);
            if (!readCachedAiTopics()) {
                const heuristic = buildHeuristicBookmarkTopics(allBms);
                try { localStorage.setItem(AI_BOOKMARK_TOPICS_CACHE_KEY, JSON.stringify(heuristic)); } catch (e) { }
                renderDashboardTopicCards();
            }
            if (statusEl) statusEl.textContent = 'Local fallback';
            if (force) {
                showPortalToast(`AI classification failed (${err.message}). Using smart local topics.`, 'warn');
            }
        } finally {
            _aiTopicsClassifying = false;
            if (btnEl) {
                btnEl.disabled = false;
                btnEl.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> <span>AI Classify</span>';
            }
        }
    };

    function renderDashboardTopicCards() {
        const grid = document.getElementById('dashboard-ai-topics-grid');
        if (!grid) return;

        const allBms = getAllBookmarks();
        if (!allBms.length) {
            grid.innerHTML = '<div class="col-span-full text-center text-xs text-slate-400 py-8">No bookmarks available yet.</div>';
            return;
        }

        const bmMap = new Map(allBms.map(b => [String(b.id), b]));
        const stats = getUsageStats();
        const pinnedSet = new Set(getPinnedIds());

        let cached = readCachedAiTopics();
        if (!cached) {
            cached = buildHeuristicBookmarkTopics(allBms);
            try { localStorage.setItem(AI_BOOKMARK_TOPICS_CACHE_KEY, JSON.stringify(cached)); } catch (e) { }
        }

        // Auto-upgrade heuristic cache to Gemini AI once in background if Gemini API key is configured
        const apiKey = (localStorage.getItem('gemini_api_key') || '').trim();
        if (apiKey && cached.source !== 'gemini' && !_aiTopicsAutoTriggered && !_aiTopicsClassifying) {
            _aiTopicsAutoTriggered = true;
            setTimeout(() => { classifyBookmarksIntoTopics(false); }, 350);
        }

        // Clone topic buckets and reconcile any newly added / deleted bookmarks without dropping live changes
        const assignedIds = new Set();
        const topics = cached.topics
            .map(t => {
                const validIds = [];
                for (const id of (t.bookmarkIds || [])) {
                    const key = String(id);
                    const bm = bmMap.get(key);
                    if (bm && !assignedIds.has(key)) {
                        assignedIds.add(key);
                        validIds.push(bm.id);
                    }
                }
                return { ...t, bookmarkIds: validIds };
            })
            .filter(t => t.bookmarkIds.length > 0);

        for (const bm of allBms) {
            if (!assignedIds.has(String(bm.id))) {
                assignedIds.add(String(bm.id));
                assignBookmarkToBestTopic(bm, topics);
            }
        }

        // Order topic cards by total clicks across their bookmarks (ties broken by bookmark count)
        const rankedTopics = topics
            .map(t => {
                const members = t.bookmarkIds
                    .map(id => bmMap.get(String(id)))
                    .filter(Boolean)
                    .sort((a, b) => compareBookmarksByFavoritesRank(a, b, stats, pinnedSet));
                const totalClicks = members.reduce((sum, bm) => sum + ((stats[String(bm.id)] && stats[String(bm.id)].count) || 0), 0);
                return { ...t, members, totalClicks };
            })
            .filter(t => t.members.length > 0)
            .sort((a, b) => (b.totalClicks - a.totalClicks) || (b.members.length - a.members.length));

        const metaBadge = document.getElementById('ai-topics-meta-badge');
        const statusEl = document.getElementById('ai-topics-status');
        if (metaBadge) {
            metaBadge.textContent = `${rankedTopics.length} Topics • ${allBms.length} Links • Top 5/Topic`;
        }
        if (statusEl && !_aiTopicsClassifying) {
            statusEl.textContent = cached.source === 'gemini' ? 'Gemini AI' : 'Smart Local';
        }

        grid.innerHTML = rankedTopics.map((topic, tIdx) => {
            const theme = AI_TOPIC_ACCENTS[topic.accent] || AI_TOPIC_ACCENTS.sky;
            const iconCls = /^fa-[a-z0-9-]+$/i.test(topic.icon || '') ? topic.icon : 'fa-folder-open';
            const isExpanded = _expandedAiTopicIds.has(topic.id);
            const limit = isExpanded ? 15 : 5;
            const visibleLinks = topic.members.slice(0, limit);
            const hasMore = topic.members.length > 5;

            const rowsHtml = visibleLinks.map((bm, idx) => {
                const domain = bm.domain || 'web';
                const faviconUrl = `https://www.google.com/s2/favicons?domain=${domain}&sz=64`;
                const clicks = (stats[String(bm.id)] && stats[String(bm.id)].count) || 0;
                const rank = idx + 1;
                const rankCls = rank === 1 ? 'text-amber-300 font-bold' : 'text-slate-400';

                return `
                    <div onclick="trackLaunch(${bm.id}, '${escapeHtml(bm.url)}')"
                        class="group flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-slate-900/70 hover:bg-slate-700/70 border border-slate-800/80 ${theme.hover} cursor-pointer transition"
                        title="${escapeHtml(bm.name)} (${clicks} clicks) — Click to launch">
                        <div class="flex items-center gap-2 min-w-0 flex-1">
                            <span class="text-[10px] font-mono w-4 flex-shrink-0 ${rankCls}">#${rank}</span>
                            <img src="${faviconUrl}" alt="" onerror="this.onerror=null;this.src='../../images/favicon.png'" class="w-4 h-4 object-contain flex-shrink-0 rounded-sm">
                            <div class="min-w-0 flex-1">
                                <div class="text-xs font-medium text-slate-200 group-hover:text-white truncate leading-tight">${escapeHtml(bm.name)}</div>
                                <div class="text-[10px] font-mono text-slate-400 truncate">${escapeHtml(domain)}</div>
                            </div>
                        </div>
                        <span class="text-[10px] font-mono font-bold text-amber-400 bg-amber-500/10 border border-amber-500/30 px-1.5 py-0.5 rounded-full flex items-center gap-0.5 flex-shrink-0">
                            <i class="fas fa-fire text-[8px]"></i> ${clicks}
                        </span>
                    </div>
                `;
            }).join('');

            return `
                <article class="bg-slate-800/60 border ${theme.border} rounded-xl p-4 flex flex-col justify-between gap-3">
                    <div>
                        <div class="flex items-start justify-between gap-2 mb-2">
                            <div class="flex items-center gap-2.5 min-w-0">
                                <div class="w-8 h-8 rounded-lg ${theme.iconBg} flex items-center justify-center text-sm flex-shrink-0">
                                    <i class="fas ${escapeHtml(iconCls)}"></i>
                                </div>
                                <div class="min-w-0">
                                    <h3 class="text-sm font-bold text-white truncate">${escapeHtml(topic.name)}</h3>
                                    <p class="text-[11px] text-slate-400 line-clamp-1">${escapeHtml(topic.description || '')}</p>
                                </div>
                            </div>
                            <span class="text-[10px] font-mono px-2 py-0.5 rounded-full border ${theme.badge} flex-shrink-0">
                                ${topic.members.length} links
                            </span>
                        </div>
                        <div class="space-y-1.5 mt-3">
                            ${rowsHtml}
                        </div>
                    </div>
                    <div class="pt-2 border-t border-slate-700/60 flex items-center justify-between text-[10px] text-slate-400 font-mono">
                        <span><i class="fas fa-mouse-pointer text-[9px] mr-1"></i>${topic.totalClicks} topic clicks</span>
                        ${hasMore ? `<button type="button" onclick="toggleAiTopicExpand('${escapeHtml(topic.id)}')" class="text-sky-400 hover:text-sky-300 font-semibold transition">${isExpanded ? 'Show Top 5' : `Show Top ${Math.min(15, topic.members.length)}`}</button>` : '<span>Top 5 shown</span>'}
                    </div>
                </article>
            `;
        }).join('');
    }
    window.renderDashboardTopicCards = renderDashboardTopicCards;

    // N-gram / Trigram Similarity for Typo-Tolerant Soft Matching
    function getTrigrams(str) {
        const s = `  ${str.toLowerCase()} `;
        const trigrams = new Set();
        for (let i = 0; i < s.length - 2; i++) {
            trigrams.add(s.substring(i, i + 3));
        }
        return trigrams;
    }

    function calculateTrigramSimilarity(strA, strB) {
        if (!strA || !strB) return 0;
        const triA = getTrigrams(strA);
        const triB = getTrigrams(strB);
        let intersection = 0;
        for (let t of triA) {
            if (triB.has(t)) intersection++;
        }
        const total = triA.size + triB.size;
        return total > 0 ? (2 * intersection) / total : 0;
    }

    function escapeRegExp(string) {
        return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    // Similarity & Relevance Ranking Engine
    function calculateSimilarityAndRelevance(bm, query, usageCount, isPinned) {
        if (!query) return { score: 0, reason: '', matchPct: 0 };

        const q = query.toLowerCase().trim();
        const tokens = q.split(/\s+/).filter(Boolean);
        const name = (bm.name || '').toLowerCase();
        const domain = (bm.domain || '').toLowerCase();
        const tags = (bm.ai_tags || '').toLowerCase();
        const path = (bm.path || '').toLowerCase();
        const url = (bm.url || '').toLowerCase();
        const cleanUrl = url.split('?')[0].split('#')[0];
        const desc = (bm.description || '').toLowerCase();

        let score = 0;
        let reasons = [];

        // 0. High-Priority Semantic Intent Handling (e.g. "email" -> user's email accounts)
        const isEmailAccount = name.includes('@') ||
            cleanUrl.includes('mail.google.com') ||
            cleanUrl.includes('outlook.live.com') ||
            cleanUrl.includes('outlook.office.com') ||
            cleanUrl.includes('mail.proton.me') ||
            cleanUrl.includes('mail.yahoo.com') ||
            tags.includes('email-account');

        const isEmailQuery = (q === 'email' || q === 'emails' || q === 'mail' || q === 'inbox' || q === 'webmail');

        if (isEmailQuery && isEmailAccount) {
            score += 2500;
            reasons.unshift("Primary Email Account");
        }

        // Expanded Intent Synonym Mapping
        const INTENT_MAP = {
            'email': ['email', 'mail', 'inbox', 'webmail', 'gmail', 'outlook', 'hotmail', 'proton', 'yahoo', 'messages', 'communication'],
            'emails': ['email', 'mail', 'inbox', 'webmail', 'gmail', 'outlook', 'hotmail', 'proton', 'yahoo', 'messages'],
            'mail': ['email', 'mail', 'inbox', 'webmail', 'gmail', 'outlook', 'hotmail', 'proton', 'yahoo'],
            'inbox': ['inbox', 'email', 'mail', 'gmail', 'outlook', 'webmail'],
            'ai': ['ai', 'artificial-intelligence', 'machine-learning', 'ml', 'gnn', 'neural', 'deep-learning', 'transformers', 'nlp'],
            'grant': ['grant', 'grants', 'nsf', 'nih', 'funding', 'proposal', 'awards', 'fastlane', 'research.gov'],
            'grants': ['grant', 'grants', 'nsf', 'nih', 'funding', 'proposal', 'awards', 'fastlane', 'research.gov'],
            'paper': ['paper', 'papers', 'publication', 'publications', 'manuscript', 'journal', 'arxiv', 'pubmed', 'ieee'],
            'papers': ['paper', 'papers', 'publication', 'publications', 'manuscript', 'journal', 'arxiv', 'pubmed', 'ieee'],
            'course': ['course', 'courses', 'teaching', 'class', 'classes', 'syllabus', 'canvas', 'lms', 'student', 'students', 'twu'],
            'courses': ['course', 'courses', 'teaching', 'class', 'classes', 'syllabus', 'canvas', 'lms', 'student', 'students', 'twu'],
            'teaching': ['teaching', 'course', 'courses', 'class', 'syllabus', 'canvas', 'lms', 'student', 'students', 'twu'],
            'code': ['code', 'github', 'git', 'repo', 'repository', 'software', 'programming', 'python'],
            'financial': ['financial', 'finance', 'bank', 'banking', 'money', 'accounts', 'statements', 'funds', 'investment', 'retirement', 'taxes', 'credit'],
            'finance': ['financial', 'finance', 'bank', 'banking', 'money', 'accounts', 'statements', 'funds', 'investment', 'retirement', 'taxes', 'credit'],
            'finances': ['financial', 'finance', 'bank', 'banking', 'money', 'accounts', 'statements', 'funds', 'investment', 'retirement', 'taxes', 'credit'],
            'bank': ['bank', 'banking', 'checking', 'savings', 'accounts', 'statements', 'chase', 'capitalone', 'bankofamerica', 'national bank of egypt', 'financial', 'finance', 'money'],
            'banking': ['bank', 'banking', 'checking', 'savings', 'accounts', 'statements', 'chase', 'capitalone', 'bankofamerica', 'financial', 'finance', 'money'],
            'money': ['money', 'finance', 'financial', 'bank', 'banking', 'accounts', 'earnin', 'upstart', 'investment', 'funds'],
            'investment': ['investment', 'investing', 'stocks', 'portfolio', 'fidelity', 'robinhood', 'tiaa', 'retirement', 'etfs', 'financial', 'funds'],
            'investments': ['investment', 'investing', 'stocks', 'portfolio', 'fidelity', 'robinhood', 'tiaa', 'retirement', 'etfs', 'financial', 'funds'],
            'retirement': ['retirement', 'pension', '401k', '403b', 'tiaa', 'trs', 'fidelity', 'texasaver', 'valic', 'corebridge', 'financial', 'investing'],
            'tax': ['tax', 'taxes', 'taxact', 'irs', 'refund', 'deductions', 'financial', '1099', 'w2'],
            'taxes': ['tax', 'taxes', 'taxact', 'irs', 'refund', 'deductions', 'financial', '1099', 'w2']
        };

        if (INTENT_MAP[q]) {
            INTENT_MAP[q].forEach(syn => {
                if (tags.includes(syn) || cleanUrl.includes(syn) || name.includes(syn)) {
                    score += 350;
                    if (!reasons.some(r => r.includes("Semantic Match") || r.includes("Email Account"))) {
                        reasons.push(`Semantic Match: ${syn}`);
                    }
                }
            });
        }

        // 1. Exact Title Matches
        if (name === q) {
            score += 1200;
            reasons.push("Exact Title Match");
        } else if (name.startsWith(q)) {
            score += 650;
            reasons.push("Title Prefix");
        } else if (new RegExp(`\\b${escapeRegExp(q)}\\b`, 'i').test(name)) {
            score += 450;
            reasons.push("Word Boundary Match");
        } else if (name.includes(q)) {
            score += 250;
            reasons.push("Title Match");
        }

        // 2. Domain Matches
        if (domain === q) {
            score += 600;
            reasons.push(`Exact Domain (${domain})`);
        } else if (domain.startsWith(q)) {
            score += 350;
            reasons.push(`Domain Prefix (${domain})`);
        } else if (domain.includes(q)) {
            score += 180;
            reasons.push(`Domain Match (${domain})`);
        }

        // 3. AI Tags Semantic Keyword Matches
        if (tags) {
            const tagList = tags.split(',').map(t => t.trim().toLowerCase());
            const exactTag = tagList.find(t => t === q);
            if (exactTag) {
                score += 400;
                if (!reasons.some(r => r.includes("AI Tag") || r.includes("Email Account"))) {
                    reasons.push(`AI Tag: ${exactTag}`);
                }
            } else {
                const subTag = tagList.find(t => t.includes(q));
                if (subTag) {
                    score += 180;
                    if (!reasons.some(r => r.includes("AI Tag") || r.includes("Email Account"))) {
                        reasons.push(`AI Tag: ${subTag}`);
                    }
                }
            }
        }

        // 3.5 Full Semantic Paragraph Description Search
        if (desc) {
            if (new RegExp(`\\b${escapeRegExp(q)}\\b`, 'i').test(desc)) {
                score += 380;
                if (!reasons.some(r => r.includes("Description") || r.includes("Email Account"))) {
                    reasons.push(`Semantic Description Match`);
                }
            } else if (desc.includes(q)) {
                score += 220;
                if (!reasons.some(r => r.includes("Description") || r.includes("Email Account"))) {
                    reasons.push(`Description Match`);
                }
            }
        }

        // 4. Folder / Path / Category
        if (path.includes(q)) {
            score += 120;
            reasons.push(`Folder: ${bm.subfolder || bm.category}`);
        }

        // 5. Clean URL Path vs Query String
        // Isolate query strings so telemetry like ?utm_medium=email or ?email_id= does not hijack search results
        if (cleanUrl.includes(q)) {
            score += 100;
            if (reasons.length === 0) reasons.push("URL Match");
        } else if (url.includes(q)) {
            score += 5; // Minimal weight for query string matches
        }

        // 6. Multi-term Token Coverage
        if (tokens.length > 1) {
            let matchedTokenCount = 0;
            tokens.forEach(term => {
                let termMatched = false;
                if (name.includes(term)) { score += 70; termMatched = true; }
                if (domain.includes(term)) { score += 40; termMatched = true; }
                if (tags.includes(term)) { score += 40; termMatched = true; }
                if (desc.includes(term)) { score += 45; termMatched = true; }
                if (path.includes(term)) { score += 20; termMatched = true; }
                if (termMatched) matchedTokenCount++;
            });

            // All-token coverage bonus (1.5x)
            if (matchedTokenCount === tokens.length) {
                score = Math.round(score * 1.5) + 150;
                reasons.push("100% Keywords Matched");
            } else if (matchedTokenCount > 0) {
                score += (matchedTokenCount * 30);
            }
        }

        // 7. Fuzzy Trigram Similarity on Title
        const triSim = calculateTrigramSimilarity(q, name);
        if (triSim > 0.3) {
            const fuzzyScore = Math.round(triSim * 180);
            score += fuzzyScore;
            if (reasons.length === 0 && triSim > 0.45) {
                reasons.push(`Fuzzy Title (${Math.round(triSim * 100)}%)`);
            }
        }

        // If no match at all, score is 0
        if (score === 0) {
            return { score: 0, reason: '', matchPct: 0 };
        }

        // 8. Usage Relevance & Priority Tie-breaker
        if (usageCount > 0) {
            score += Math.min(usageCount * 6, 80);
        }
        if (isPinned) {
            score += 30;
        }

        // Compute Normalized Match % (e.g., 99% down to 50%)
        let matchPct = 50;
        if (score >= 1000) {
            matchPct = Math.min(99, 95 + Math.round((score - 1000) / 100));
        } else if (score >= 400) {
            matchPct = 82 + Math.round(((score - 400) / 600) * 12);
        } else if (score >= 150) {
            matchPct = 68 + Math.round(((score - 150) / 250) * 13);
        } else {
            matchPct = 50 + Math.round((score / 150) * 17);
        }

        const primaryReason = reasons[0] || 'Relevant Match';

        return { score, reason: primaryReason, matchPct };
    }

    function highlightTokens(text, query) {
        if (!text || !query) return text;
        const tokens = query.trim().split(/\s+/).filter(Boolean);
        if (tokens.length === 0) return text;
        const pattern = tokens.map(escapeRegExp).join('|');
        const re = new RegExp(`(${pattern})`, 'gi');
        return text.replace(re, '<mark class="bg-sky-500/30 text-sky-200 px-0.5 rounded">$1</mark>');
    }

    // -------------------------------------------------------------------------
    // 8. RENDER BOOKMARKS EXPLORER & SEARCH RESULTS
    // -------------------------------------------------------------------------
    function renderSubfolderChips() {
        const container = document.getElementById('subfolder-chips-container');
        if (!container) return;

        if (activeCategory === 'pinned') {
            container.innerHTML = '';
            return;
        }

        const allBms = getAllBookmarks();
        const subfolders = new Set();
        for (let bm of allBms) {
            if (activeCategory === 'all' || bm.category === activeCategory) {
                if (bm.subfolder && bm.subfolder !== 'General') {
                    subfolders.add(bm.subfolder);
                }
            }
        }

        const sortedSubs = Array.from(subfolders).sort();

        if (sortedSubs.length === 0) {
            container.innerHTML = '';
            return;
        }

        let html = `
            <button data-sub="" class="sub-chip ${activeSubfolder === null ? 'bg-sky-500/20 text-sky-300 border-sky-500/40' : 'bg-slate-800 text-slate-400 border-slate-700'} px-2.5 py-1 rounded text-[11px] font-medium border transition">
                All ${activeCategory === 'all' ? 'Subfolders' : activeCategory}
            </button>
        `;

        for (let s of sortedSubs) {
            const isActive = activeSubfolder === s;
            const count = allBms.filter(b => (activeCategory === 'all' || b.category === activeCategory) && b.subfolder === s).length;
            html += `
                <button data-sub="${escapeHtml(s)}" class="sub-chip ${isActive ? 'bg-sky-500/20 text-sky-300 border-sky-500/40' : 'bg-slate-800/80 hover:bg-slate-800 text-slate-400 hover:text-slate-200 border-slate-700/60'} px-2.5 py-1 rounded text-[11px] font-medium border transition">
                    ${escapeHtml(s)} (${count})
                </button>
            `;
        }

        container.innerHTML = html;

        container.querySelectorAll('.sub-chip').forEach(btn => {
            btn.addEventListener('click', () => {
                const val = btn.getAttribute('data-sub');
                activeSubfolder = val ? val : null;
                renderSubfolderChips();
                renderBookmarks();
            });
        });
    }

    let globalSearchScope = 'all';

    window.setGlobalSearchScope = function (scope) {
        globalSearchScope = scope || 'all';
        document.querySelectorAll('#global-search-scope-pills .global-scope-pill').forEach(btn => {
            const active = btn.getAttribute('data-search-scope') === globalSearchScope;
            btn.className = active
                ? 'global-scope-pill px-3 py-1 rounded-full text-[11px] font-semibold bg-sky-600 text-white transition'
                : 'global-scope-pill px-3 py-1 rounded-full text-[11px] font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700 border border-slate-700 transition';
        });
        renderDashboardSearchResults();
    };

    function stripHtmlQuick(html) {
        return String(html || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    }

    function scoreGlobalTextMatch(hay, title, qLower, qTerms) {
        if (!hay) return 0;
        const h = hay.toLowerCase();
        if (!qTerms.every(t => h.includes(t))) return 0;
        let score = 45;
        const t = String(title || '').toLowerCase();
        if (t === qLower) score += 60;
        else if (t.includes(qLower)) score += 35;
        else if (h.includes(qLower)) score += 18;
        qTerms.forEach(term => { if (t.includes(term)) score += 10; });
        return score;
    }

    function buildGlobalNonBookmarkResults(query, scope) {
        const qLower = query.toLowerCase();
        const qTerms = qLower.split(/\s+/).filter(Boolean);
        if (!qTerms.length) return [];

        const db = window.__SITE_DATABASE || {};
        const out = [];
        const include = (group) => scope === 'all' || scope === group;

        if (include('projects')) {
            const projs = (typeof portalProjectsState !== 'undefined' && Array.isArray(portalProjectsState.projects) && portalProjectsState.projects.length)
                ? portalProjectsState.projects
                : (Array.isArray(db.projects) ? db.projects : []);
            projs.forEach(p => {
                const hay = `${p.title || ''} ${p.tagline || ''} ${p.short_summary || ''} ${p.category || ''} ${p.keywords || ''} ${p.tech_stack || ''} ${p.grant_award || ''} ${p.slug || ''}`;
                const sc = scoreGlobalTextMatch(hay, p.title, qLower, qTerms);
                if (sc > 0) {
                    out.push({
                        kind: 'project',
                        badge: 'Project',
                        badgeCls: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
                        icon: 'fa-project-diagram',
                        title: p.title || p.slug,
                        subtitle: [p.category, p.status, p.year_start].filter(Boolean).join(' • '),
                        snippet: p.tagline || p.short_summary || '',
                        score: sc + 5,
                        actionType: 'tab',
                        tabId: 'tab-projects',
                        actionLabel: 'Open in Projects Hub',
                    });
                }
            });
        }

        if (include('website')) {
            (Array.isArray(db.pages) ? db.pages : []).forEach(pg => {
                const secText = Array.isArray(pg.sections) ? pg.sections.map(s => stripHtmlQuick(s.content_html)).join(' ').slice(0, 4000) : '';
                const hay = `${pg.title || ''} ${pg.subtitle || ''} ${pg.description || ''} ${pg.slug || ''} ${secText}`;
                const sc = scoreGlobalTextMatch(hay, pg.title, qLower, qTerms);
                if (sc > 0) {
                    const href = pg.rel_path ? `../../${pg.rel_path.replace(/^\/+/, '')}` : `../../`;
                    out.push({
                        kind: 'website',
                        badge: 'Website Page',
                        badgeCls: 'bg-teal-500/15 text-teal-300 border-teal-500/30',
                        icon: 'fa-globe',
                        title: pg.title || pg.slug,
                        subtitle: pg.rel_path || pg.slug,
                        snippet: pg.description || pg.subtitle || secText.slice(0, 160),
                        score: sc + 4,
                        actionType: 'url',
                        url: href,
                        actionLabel: 'Open Page',
                    });
                }
            });

            (Array.isArray(db.publications) ? db.publications : []).forEach(pub => {
                const hay = `${pub.title || ''} ${pub.authors || ''} ${pub.venue || ''} ${pub.year || ''} ${pub.doi || ''}`;
                const sc = scoreGlobalTextMatch(hay, pub.title, qLower, qTerms);
                if (sc > 0) {
                    const href = pub.url || (pub.doi ? `https://doi.org/${pub.doi}` : (pub.pdf_path ? `../../${pub.pdf_path}` : '../../pages/scholarship/scholarship.html'));
                    out.push({
                        kind: 'publication',
                        badge: 'Publication',
                        badgeCls: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
                        icon: 'fa-book-open',
                        title: pub.title,
                        subtitle: [pub.venue, pub.year].filter(Boolean).join(' • '),
                        snippet: pub.authors || '',
                        score: sc + 6,
                        actionType: 'url',
                        url: href,
                        actionLabel: 'Open Paper',
                    });
                }
            });

            (Array.isArray(db.courses) ? db.courses : []).forEach(c => {
                const hay = `${c.code || ''} ${c.title || ''} ${c.institution || ''} ${c.term || ''} ${c.description || ''}`;
                const sc = scoreGlobalTextMatch(hay, `${c.code} ${c.title}`, qLower, qTerms);
                if (sc > 0) {
                    out.push({
                        kind: 'course',
                        badge: 'Course',
                        badgeCls: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
                        icon: 'fa-graduation-cap',
                        title: `${c.code ? c.code + ': ' : ''}${c.title}`,
                        subtitle: [c.institution, c.term].filter(Boolean).join(' • '),
                        snippet: c.description || '',
                        score: sc,
                        actionType: 'url',
                        url: '../../pages/teaching/teaching.html',
                        actionLabel: 'Open Teaching',
                    });
                }
            });

            (Array.isArray(db.documents) ? db.documents : []).forEach(doc => {
                const hay = `${doc.title || ''} ${doc.filename || ''} ${doc.category || ''} ${doc.rel_path || ''}`;
                const sc = scoreGlobalTextMatch(hay, doc.title || doc.filename, qLower, qTerms);
                if (sc > 0) {
                    out.push({
                        kind: 'document',
                        badge: 'Document',
                        badgeCls: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
                        icon: 'fa-file-alt',
                        title: doc.title || doc.filename,
                        subtitle: doc.category || doc.rel_path,
                        snippet: doc.rel_path || '',
                        score: sc,
                        actionType: 'url',
                        url: `../../${String(doc.rel_path || '').replace(/^\/+/, '')}`,
                        actionLabel: 'Open File',
                    });
                }
            });

            (Array.isArray(db.contacts) ? db.contacts : []).forEach(ct => {
                const hay = `${ct.name || ''} ${ct.role || ''} ${ct.organization || ''} ${ct.email || ''} ${ct.category || ''}`;
                const sc = scoreGlobalTextMatch(hay, ct.name, qLower, qTerms);
                if (sc > 0) {
                    out.push({
                        kind: 'contact',
                        badge: 'Contact',
                        badgeCls: 'bg-slate-700 text-slate-200 border-slate-600',
                        icon: 'fa-address-card',
                        title: ct.name,
                        subtitle: [ct.role, ct.organization].filter(Boolean).join(' • '),
                        snippet: ct.email || ct.phone || '',
                        score: sc,
                        actionType: 'url',
                        url: ct.email ? `mailto:${ct.email}` : '../../pages/relations/relations.html',
                        actionLabel: ct.email ? 'Email' : 'View',
                    });
                }
            });
        }

        if (include('workspace')) {
            (typeof getStoredTasks === 'function' ? getStoredTasks() : []).forEach(t => {
                const hay = `${t.text || t.title || ''} ${t.context || ''} ${t.sender || ''} ${t.source || ''}`;
                const sc = scoreGlobalTextMatch(hay, t.text || t.title, qLower, qTerms);
                if (sc > 0) {
                    out.push({
                        kind: 'task',
                        badge: t.done ? 'Done Task' : 'To-Do Task',
                        badgeCls: t.done ? 'bg-slate-800 text-slate-400 border-slate-700' : 'bg-amber-500/15 text-amber-300 border-amber-500/30',
                        icon: 'fa-tasks',
                        title: t.text || t.title,
                        subtitle: [t.source ? `Source: ${t.source}` : 'Manual', t.due ? `Due ${t.due}` : ''].filter(Boolean).join(' • '),
                        snippet: t.email_subject || t.context || '',
                        score: sc + 4,
                        actionType: 'tab',
                        tabId: 'tab-scratchpad',
                        actionLabel: 'Open Tasks',
                    });
                }
            });

            const activeScratch = (localStorage.getItem(SCRATCHPAD_KEY) || '').trim();
            if (activeScratch && scoreGlobalTextMatch(activeScratch, 'Active Scratchpad', qLower, qTerms) > 0) {
                out.push({
                    kind: 'scratch',
                    badge: 'Active Scratchpad',
                    badgeCls: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
                    icon: 'fa-pen-fancy',
                    title: 'Active Working Scratchpad Buffer',
                    subtitle: 'Live synced notepad',
                    snippet: activeScratch.slice(0, 180),
                    score: 65,
                    actionType: 'tab',
                    tabId: 'tab-scratchpad',
                    actionLabel: 'Open Scratchpad',
                });
            }

            (typeof getScratchesDb === 'function' ? getScratchesDb() : []).forEach(scEntry => {
                const hay = `${scEntry.title || ''} ${scEntry.content || ''}`;
                const sc = scoreGlobalTextMatch(hay, scEntry.title, qLower, qTerms);
                if (sc > 0) {
                    out.push({
                        kind: 'scratch',
                        badge: 'Saved Note',
                        badgeCls: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
                        icon: 'fa-sticky-note',
                        title: scEntry.title || 'Saved Scratch',
                        subtitle: scEntry.dateStr || '',
                        snippet: String(scEntry.content || '').slice(0, 160),
                        score: sc,
                        actionType: 'tab',
                        tabId: 'tab-scratchpad',
                        actionLabel: 'Open Scratchpad',
                    });
                }
            });

            (typeof getYellowPages === 'function' ? getYellowPages() : []).forEach(yp => {
                const hay = `${yp.name || ''} ${yp.role || ''} ${yp.company || ''} ${yp.category || ''} ${yp.phone || ''} ${yp.email || ''} ${yp.address || ''} ${yp.website || ''} ${yp.tags || ''} ${yp.notes || ''}`;
                const sc = scoreGlobalTextMatch(hay, yp.name, qLower, qTerms);
                if (sc > 0) {
                    out.push({
                        kind: 'yellowpage',
                        badge: yp.type === 'person' ? 'Contact Card' : 'Yellow Pages',
                        badgeCls: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
                        icon: 'fa-address-book',
                        title: yp.name || 'Directory Entry',
                        subtitle: [yp.role, yp.company, yp.category].filter(Boolean).join(' \u2022 '),
                        snippet: [yp.phone, yp.email, yp.address].filter(Boolean).join(' \u2022 ') || String(yp.notes || '').slice(0, 160),
                        score: sc + 3,
                        actionType: 'tab',
                        tabId: 'tab-yellowpages',
                        actionLabel: 'Open Yellow Pages',
                    });
                }
            });

            try {
                const vaultItems = (db && Array.isArray(db.portal_passwords)) ? db.portal_passwords : [];
                vaultItems.forEach(v => {
                    const hay = `${v.title || v.service || ''} ${v.url || v.domain || ''} ${v.category || ''}`;
                    const sc = scoreGlobalTextMatch(hay, v.title || v.service, qLower, qTerms);
                    if (sc > 0) {
                        out.push({
                            kind: 'vault',
                            badge: 'Password Vault',
                            badgeCls: 'bg-emerald-500/15 text-emerald-700 border-emerald-500/30',
                            icon: 'fa-key',
                            title: v.title || v.service || 'Vault Entry',
                            subtitle: v.category || v.domain || 'Encrypted Credential',
                            snippet: v.url || '',
                            score: sc,
                            actionType: 'tab',
                            tabId: 'tab-vault',
                            actionLabel: 'Open Vault',
                        });
                    }
                });
            } catch (e) { }

            try {
                const msgs = typeof getStoredMessages === 'function' ? getStoredMessages() : [];
                msgs.forEach(m => {
                    const hay = `${m.subject || ''} ${m.sender || m.from || ''} ${m.category || ''}`;
                    const sc = scoreGlobalTextMatch(hay, m.subject, qLower, qTerms);
                    if (sc > 0) {
                        out.push({
                            kind: 'message',
                            badge: 'Secret Dispatch',
                            badgeCls: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
                            icon: 'fa-user-secret',
                            title: m.subject || 'Dispatch',
                            subtitle: m.sender || m.from || '',
                            snippet: m.timestamp || '',
                            score: sc,
                            actionType: 'tab',
                            tabId: 'tab-inbox',
                            actionLabel: 'Open Hub',
                        });
                    }
                });
            } catch (e) { }

            try {
                const resCache = JSON.parse(localStorage.getItem('portal_research_desk_cache_v2') || localStorage.getItem('portal_research_desk_cache_v1') || '{}');
                const items = Object.values(resCache).flatMap(e => (e && Array.isArray(e.items)) ? e.items : []);
                const seenTi = new Set();
                items.forEach(p => {
                    if (!p || !p.title || seenTi.has(p.title)) return;
                    const hay = `${p.title} ${p.venue || ''} ${p.abstract || ''} ${(p.authors || []).join(' ')}`;
                    const sc = scoreGlobalTextMatch(hay, p.title, qLower, qTerms);
                    if (sc > 0) {
                        seenTi.add(p.title);
                        out.push({
                            kind: 'news',
                            badge: 'Science Desk',
                            badgeCls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
                            icon: 'fa-microscope',
                            title: p.title,
                            subtitle: [p.venue, p.date].filter(Boolean).join(' • '),
                            snippet: String(p.abstract || '').slice(0, 160),
                            score: sc,
                            actionType: 'url',
                            url: p.url || '#',
                            actionLabel: 'Read Paper',
                        });
                    }
                });
            } catch (e) { }
        }

        return out;
    }

    function renderGlobalSearchCard(item, query) {
        const actionBtn = item.actionType === 'tab'
            ? `<button onclick="switchTab('${escapeHtml(item.tabId)}')" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-sky-600 text-sky-300 hover:text-white text-xs font-semibold transition">${escapeHtml(item.actionLabel)} <i class="fas fa-arrow-right text-[9px]"></i></button>`
            : `<a href="${escapeHtml(item.url || '#')}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold transition">${escapeHtml(item.actionLabel)} <i class="fas fa-external-link-alt text-[9px]"></i></a>`;
        return `
            <div class="bg-slate-900 border border-slate-800 hover:border-sky-500/50 rounded-xl p-4 flex flex-col justify-between shadow-sm hover:shadow-md transition">
                <div>
                    <div class="flex items-center justify-between gap-2 mb-2">
                        <span class="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded border ${item.badgeCls}">
                            <i class="fas ${item.icon} text-[9px]"></i> ${escapeHtml(item.badge)}
                        </span>
                        <span class="text-[10px] font-mono text-slate-500 truncate max-w-[160px]">${escapeHtml(item.subtitle || '')}</span>
                    </div>
                    <h3 class="text-sm font-bold text-slate-100 leading-snug line-clamp-2 mb-1.5">${highlightTokens(escapeHtml(item.title || ''), query)}</h3>
                    ${item.snippet ? `<p class="text-[11px] text-slate-400 leading-relaxed line-clamp-2">${highlightTokens(escapeHtml(item.snippet), query)}</p>` : ''}
                </div>
                <div class="flex items-center justify-end mt-4 pt-3 border-t border-slate-800/60">
                    ${actionBtn}
                </div>
            </div>`;
    }

    function renderDashboardSearchResults() {
        const grid = document.getElementById('dashboard-bookmarks-grid');
        const statusLabel = document.getElementById('dashboard-results-status');
        const noResults = document.getElementById('dashboard-no-results-msg');
        const emptyMsg = document.getElementById('dashboard-empty-search-msg');

        if (!grid) return;

        const allBms = getAllBookmarks();
        const pinnedIds = getPinnedIds();
        const query = searchQuery.trim();

        if (!query && !aiSearchMode) {
            grid.innerHTML = '';
            statusLabel.classList.add('hidden');
            noResults.classList.add('hidden');
            emptyMsg.classList.remove('hidden');
            return;
        }

        emptyMsg.classList.add('hidden');

        let bmRanked = [];
        if (aiSearchMode) {
            bmRanked = allBms
                .filter(bm => aiMatchedIds.includes(bm.id))
                .map((bm, idx) => ({
                    kind: 'bookmark',
                    bm,
                    score: 1000 - idx,
                    reason: 'AI Semantic Match',
                    matchPct: Math.max(70, 98 - (idx * 2)),
                }));
        } else if (globalSearchScope === 'all' || globalSearchScope === 'bookmarks') {
            bmRanked = allBms.map(bm => {
                const count = getBookmarkUsageCount(bm.id);
                const isPinned = pinnedIds.includes(bm.id);
                const { score, reason, matchPct } = calculateSimilarityAndRelevance(bm, query, count, isPinned);
                return { kind: 'bookmark', bm, score, reason, matchPct };
            }).filter(item => item.score > 0);
        }

        const otherRanked = buildGlobalNonBookmarkResults(query, globalSearchScope);
        const combined = [...bmRanked, ...otherRanked].sort((a, b) => b.score - a.score).slice(0, 60);

        const bmCount = combined.filter(x => x.kind === 'bookmark').length;
        const otherCount = combined.length - bmCount;
        statusLabel.textContent = aiSearchMode
            ? `Found ${combined.length} AI semantic bookmark match${combined.length === 1 ? '' : 'es'}`
            : `Found ${combined.length} match${combined.length === 1 ? '' : 'es'} across portal & website (${bmCount} bookmarks, ${otherCount} portal/site items)`;
        statusLabel.classList.remove('hidden');

        if (combined.length === 0) {
            grid.innerHTML = '';
            noResults.classList.remove('hidden');
            return;
        }

        noResults.classList.add('hidden');

        grid.innerHTML = combined.map((item, index) => {
            if (item.kind !== 'bookmark') return renderGlobalSearchCard(item, query);

            const rank = index + 1;
            const bm = item.bm;
            const isPinned = pinnedIds.includes(bm.id);
            const domain = bm.domain || 'web';
            const faviconUrl = `https://www.google.com/s2/favicons?domain=${domain}&sz=64`;
            const count = getBookmarkUsageCount(bm.id);

            let matchBadgeColor = 'bg-slate-800 text-slate-300 border-slate-700';
            if (item.matchPct >= 90) matchBadgeColor = 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30';
            else if (item.matchPct >= 75) matchBadgeColor = 'bg-sky-500/10 text-sky-300 border-sky-500/30';
            else if (item.matchPct >= 60) matchBadgeColor = 'bg-amber-500/10 text-amber-300 border-amber-500/30';

            return `
                <div class="bg-slate-900 border border-slate-800 hover:border-sky-500/50 rounded-xl p-4 flex flex-col justify-between shadow-sm hover:shadow-md transition group">
                    <div>
                        <!-- Header with Rank, Domain, Badges -->
                        <div class="flex items-start justify-between gap-2 mb-2.5">
                            <div class="flex items-center gap-2 overflow-hidden">
                                <span class="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                                    #${rank}
                                </span>
                                <img src="${faviconUrl}" alt="" onerror="this.onerror=null;this.src='../../images/favicon.png'" class="w-4 h-4 object-contain flex-shrink-0 rounded-sm">
                                <span class="text-[11px] font-mono text-slate-400 truncate" title="${escapeHtml(domain)}">
                                    ${escapeHtml(domain)}
                                </span>
                            </div>
                            <div class="flex items-center gap-1.5 flex-shrink-0">
                                <span class="text-[9px] font-bold px-1.5 py-0.5 rounded border ${matchBadgeColor}">
                                    ${item.matchPct}% Match
                                </span>
                                ${count > 0 ? `
                                <span title="Launched ${count} times" class="text-[9px] font-mono font-bold text-amber-400 bg-amber-500/10 border border-amber-500/30 px-1.5 py-0.5 rounded-full flex items-center gap-0.5">
                                    <i class="fas fa-fire text-amber-400"></i> ${count}
                                </span>
                                ` : ''}
                            </div>
                        </div>

                        <!-- Matched Reason Tag -->
                        ${item.reason ? `
                        <div class="mb-2">
                            <span class="inline-flex items-center gap-1 text-[9px] font-mono text-sky-400 bg-sky-500/10 px-1.5 py-0.5 rounded border border-sky-500/20 truncate max-w-full">
                                <i class="fas fa-bullseye text-[8px]"></i> ${escapeHtml(item.reason)}
                            </span>
                        </div>
                        ` : ''}

                        <!-- Bookmark Title with highlighted search tokens -->
                        <h3 class="text-sm font-bold text-slate-200 leading-snug line-clamp-2 mb-1.5 cursor-pointer hover:text-sky-300 transition" 
                            onclick="trackLaunch(${bm.id}, '${escapeHtml(bm.url)}')"
                            title="${escapeHtml(bm.name)}">
                            ${highlightTokens(escapeHtml(bm.name), query)}
                        </h3>

                        ${bm.description ? `
                        <p class="text-[11px] text-slate-400 leading-relaxed line-clamp-2 my-1.5" title="${escapeHtml(bm.description)}">
                            ${highlightTokens(escapeHtml(bm.description), query)}
                        </p>` : ''}
                        ${bm.path && bm.path !== 'General' ? `<p class="text-[10px] text-slate-500 font-mono truncate"><i class="fas fa-folder-open mr-1"></i>${escapeHtml(bm.path)}</p>` : ''}
                        ${bm.ai_tags ? `<p class="text-[10px] text-slate-500 font-mono truncate mt-0.5" title="Tags: ${escapeHtml(bm.ai_tags)}"><i class="fas fa-tags mr-1 text-slate-600"></i>${escapeHtml(bm.ai_tags.split(',').slice(0, 5).join(', '))}</p>` : ''}
                    </div>

                    <!-- Footer Action Bar -->
                    <div class="flex items-center justify-between mt-4 pt-3 border-t border-slate-800/60">
                        <div class="flex items-center gap-2">
                            <button onclick="togglePin(${bm.id})" class="text-xs ${isPinned ? 'text-amber-400 hover:text-amber-300' : 'text-slate-500 hover:text-slate-300'} transition" title="${isPinned ? 'Unpin' : 'Pin to top'}">
                                <i class="fas fa-star"></i>
                            </button>
                            <button onclick="toggleRemember(${bm.id})" data-remember-btn="${bm.id}" class="text-xs ${getRememberedIds().includes(bm.id) ? 'text-emerald-400 hover:text-emerald-300' : 'text-slate-500 hover:text-emerald-400'} transition" title="${getRememberedIds().includes(bm.id) ? 'Remove from Save for Later' : 'Save for Later'}">
                                <i class="${getRememberedIds().includes(bm.id) ? 'fas' : 'far'} fa-bookmark"></i>
                            </button>
                            <button onclick="copyToClipboard('${escapeHtml(bm.url)}', this)" class="text-xs text-slate-500 hover:text-slate-300 transition" title="Copy URL">
                                <i class="far fa-copy"></i>
                            </button>
                        </div>
                        <div class="flex items-center gap-2">
                            <button onclick="editBookmark(${bm.id})" class="w-7 h-7 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center transition" title="Edit">
                                <i class="fas fa-pen text-[10px]"></i>
                            </button>
                            <button onclick="deleteBookmark(${bm.id})" class="w-7 h-7 rounded-lg bg-rose-500/10 hover:bg-rose-500 text-rose-400 hover:text-white flex items-center justify-center transition" title="Delete">
                                <i class="fas fa-trash-alt text-[10px]"></i>
                            </button>
                            <button onclick="trackLaunch(${bm.id}, '${escapeHtml(bm.url)}')" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white shadow shadow-sky-500/20 text-xs font-semibold transition" title="Launch">
                                <span>Open</span> <i class="fas fa-external-link-alt text-[9px]"></i>
                            </button>
                        </div>
                    </div>
                </div>
            `;
        }).join('');
    }

    function renderCategoryPills() {
        const container = document.getElementById('category-pills');
        if (!container) return;

        const allBms = getAllBookmarks();
        const pinnedIds = getPinnedIds();
        const catCounts = new Map();
        allBms.forEach(bm => {
            const cat = bm.category || 'Bookmarks';
            catCounts.set(cat, (catCounts.get(cat) || 0) + 1);
        });

        const pills = [
            { key: 'all', label: `All Bookmarks (${allBms.length})`, icon: 'fas fa-layer-group' },
            { key: 'pinned', label: `Pinned (${pinnedIds.length})`, icon: 'fas fa-star text-amber-400' },
        ];
        Array.from(catCounts.entries())
            .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
            .forEach(([cat, cnt]) => {
                pills.push({ key: cat, label: `${cat} (${cnt})`, icon: 'fas fa-folder' });
            });

        if (activeCategory !== 'all' && activeCategory !== 'pinned' && !catCounts.has(activeCategory)) {
            activeCategory = 'all';
        }

        container.innerHTML = pills.map(p => {
            const isActive = activeCategory === p.key;
            const cls = isActive
                ? 'cat-pill active px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-sky-600 text-white shadow-sm transition inline-flex items-center gap-1.5'
                : 'cat-pill px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 transition inline-flex items-center gap-1.5';
            return `<button type="button" data-cat="${escapeHtml(p.key)}" class="${cls}"><i class="${p.icon} text-[10px]"></i><span>${escapeHtml(p.label)}</span></button>`;
        }).join('');

        container.querySelectorAll('.cat-pill').forEach(btn => {
            btn.addEventListener('click', () => {
                activeCategory = btn.getAttribute('data-cat') || 'all';
                activeSubfolder = null;
                renderCategoryPills();
                renderSubfolderChips();
                renderBookmarks();
            });
        });
    }

    function renderBookmarks() {
        // Targets Tab 2 bookmarks directory
        const grid = document.getElementById('bookmarks-grid');
        const countLabel = document.getElementById('results-count-label');
        const noResults = document.getElementById('no-results-msg') || document.getElementById('bookmarks-empty');
        if (!grid) return;

        renderCategoryPills();
        const allBms = getAllBookmarks();
        const pinnedIds = getPinnedIds();
        const rawDirQuery = (tabBookmarksSearchQuery || '').trim().toLowerCase();

        // Filter by category, subfolder, and Tab 2 search / AI search
        let filtered = allBms.filter(bm => {
            if (activeCategory === 'pinned') {
                if (!pinnedIds.includes(bm.id)) return false;
            } else if (activeCategory !== 'all') {
                if (bm.category !== activeCategory) return false;
            }
            if (activeSubfolder) {
                if (bm.subfolder !== activeSubfolder) return false;
            }
            if (aiSearchMode && aiSearchTarget === 'bookmarks') {
                return aiMatchedIds.includes(Number(bm.id));
            }
            if (rawDirQuery) {
                const hay = `${bm.name || ''} ${bm.domain || ''} ${bm.url || ''} ${bm.subfolder || ''} ${bm.category || ''} ${bm.ai_tags || ''} ${bm.description || ''}`.toLowerCase();
                const qTerms = rawDirQuery.split(/\s+/).filter(Boolean);
                return qTerms.every(t => hay.includes(t));
            }
            return true;
        });

        if (rawDirQuery && !(aiSearchMode && aiSearchTarget === 'bookmarks')) {
            filtered = filtered
                .map(bm => {
                    const usageCnt = getBookmarkUsageCount(bm.id);
                    const isPin = pinnedIds.includes(bm.id);
                    const sim = calculateSimilarityAndRelevance(bm, rawDirQuery, usageCnt, isPin);
                    return { bm, score: sim ? sim.score : 1 };
                })
                .sort((a, b) => b.score - a.score)
                .map(x => x.bm);
        }

        if (countLabel) {
            const suffix = (aiSearchMode && aiSearchTarget === 'bookmarks') ? ' (AI Semantic Match)' : (rawDirQuery ? ` matching "${tabBookmarksSearchQuery.trim()}"` : '');
            countLabel.textContent = `Showing ${filtered.length} of ${allBms.length} bookmarks${suffix}`;
        }

        if (filtered.length === 0) {
            grid.innerHTML = '';
            if (noResults) noResults.classList.remove('hidden');
            return;
        }

        if (noResults) noResults.classList.add('hidden');

        grid.innerHTML = filtered.map(bm => {
            const isPinned = pinnedIds.includes(bm.id);
            const domain = bm.domain || 'web';
            const faviconUrl = `https://www.google.com/s2/favicons?domain=${domain}&sz=64`;
            const count = getBookmarkUsageCount(bm.id);

            let badgeColor = 'bg-sky-500/10 text-sky-400 border-sky-500/20';
            if (bm.category === 'Bookmarks') badgeColor = 'bg-slate-700/50 text-sky-400 border-slate-700';
            else if (bm.category === 'Dashboard') badgeColor = 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25';

            return `
                <div class="bg-slate-900 border border-slate-800 hover:border-slate-700 rounded-xl p-4 flex flex-col justify-between shadow-sm hover:shadow-md transition group">
                    <div>
                        <!-- Header with domain, badges & actions -->
                        <div class="flex items-start justify-between gap-2 mb-2">
                            <div class="flex items-center gap-2 overflow-hidden">
                                <img src="${faviconUrl}" alt="" onerror="this.onerror=null;this.src='../../images/favicon.png'" class="w-4 h-4 object-contain flex-shrink-0 rounded-sm">
                                <span class="text-[11px] font-mono text-slate-400 truncate" title="${escapeHtml(domain)}">
                                    ${escapeHtml(domain)}
                                </span>
                            </div>
                            <div class="flex items-center gap-1.5 flex-shrink-0">
                                ${count > 0 ? `
                                    <span title="Launched ${count} times" class="text-[9px] font-mono font-bold text-amber-400 bg-amber-500/10 border border-amber-500/30 px-1.5 py-0.5 rounded-full flex items-center gap-0.5">
                                        <i class="fas fa-fire text-amber-400"></i> ${count}
                                    </span>
                                ` : ''}
                                <span class="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border ${badgeColor}">
                                    ${escapeHtml(bm.category)}
                                </span>
                                <button onclick="togglePin(${bm.id})" title="${isPinned ? 'Unpin' : 'Pin to Launchpad'}"
                                    class="text-xs transition ml-1 ${isPinned ? 'text-amber-400' : 'text-slate-500 hover:text-amber-400'}">
                                    <i class="${isPinned ? 'fas' : 'far'} fa-star"></i>
                                </button>
                                <button onclick="toggleRemember(${bm.id})" title="${getRememberedIds().includes(bm.id) ? 'Remove from Save for Later' : 'Save for Later'}"
                                    data-remember-btn="${bm.id}"
                                    class="text-xs transition ml-1 ${getRememberedIds().includes(bm.id) ? 'text-emerald-400' : 'text-slate-500 hover:text-emerald-400'}">
                                    <i class="${getRememberedIds().includes(bm.id) ? 'fas' : 'far'} fa-bookmark"></i>
                                </button>
                                <button onclick="deleteBookmark(${bm.id})" title="Delete Bookmark"
                                    class="text-slate-500 hover:text-rose-400 text-xs transition opacity-0 group-hover:opacity-100 ml-0.5">
                                    <i class="fas fa-trash-alt"></i>
                                </button>
                            </div>
                        </div>

                        <!-- Bookmark Title -->
                        <div onclick="trackLaunch(${bm.id}, '${escapeHtml(bm.url)}')"
                            class="font-semibold text-sm text-slate-200 group-hover:text-sky-300 transition line-clamp-2 leading-snug cursor-pointer" 
                            title="${escapeHtml(bm.name)}">
                            ${rawDirQuery ? highlightTokens(escapeHtml(bm.name), rawDirQuery) : escapeHtml(bm.name)}
                        </div>
                        ${bm.description ? `<p class="text-[11px] text-slate-400 line-clamp-2 mt-1">${rawDirQuery ? highlightTokens(escapeHtml(bm.description), rawDirQuery) : escapeHtml(bm.description)}</p>` : ''}

                        <!-- Path Breadcrumbs -->
                        <div class="mt-2 text-[10px] text-slate-400 truncate" title="${escapeHtml(bm.path || '')}">
                            <i class="fas fa-folder-open text-[9px] text-slate-500 mr-1"></i> ${escapeHtml(bm.path || bm.category)}
                        </div>
                    </div>

                    <!-- Footer Action Bar -->
                    <div class="mt-3 pt-2.5 border-t border-slate-800/80 flex items-center justify-between text-xs gap-2">
                        <div class="flex items-center gap-2">
                            <button onclick="copyToClipboard('${escapeHtml(bm.url)}', this)" title="Copy URL" 
                                class="text-slate-400 hover:text-slate-200 transition text-[11px] flex items-center gap-1">
                                <i class="far fa-copy"></i> <span>Copy</span>
                            </button>
                            <button onclick="editBookmark(${bm.id})" title="Edit Bookmark"
                                class="text-slate-400 hover:text-sky-300 transition text-[11px] flex items-center gap-1">
                                <i class="fas fa-pen text-[10px]"></i> <span>Edit</span>
                            </button>
                            <button onclick="deleteBookmark(${bm.id})" title="Delete Bookmark"
                                class="text-slate-400 hover:text-rose-400 transition text-[11px] flex items-center gap-1">
                                <i class="fas fa-trash-alt text-[10px]"></i> <span>Delete</span>
                            </button>
                        </div>

                        <button onclick="trackLaunch(${bm.id}, '${escapeHtml(bm.url)}')"
                            class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-slate-800 hover:bg-sky-600 text-sky-400 hover:text-white text-[11px] font-semibold transition">
                            <span>Open</span> <i class="fas fa-external-link-alt text-[9px]"></i>
                        </button>
                    </div>
                </div>
            `;
        }).join('');
    }

    function initCategoryPills() {
        renderCategoryPills();
    }

    window.filterCategoryAndOpen = function (categoryName) {
        switchTab('tab-bookmarks');
        activeCategory = categoryName;
        activeSubfolder = null;
        renderCategoryPills();
        renderSubfolderChips();
        renderBookmarks();
    };

    // -------------------------------------------------------------------------
    // 9. SEARCH FUNCTIONALITY
    // -------------------------------------------------------------------------
    function initSearch() {
        const bmSearch = document.getElementById('bm-search-input');
        const clearBm = document.getElementById('bm-clear-btn');
        const tabBmSearch = document.getElementById('tab-bm-search-input');
        const clearTabBm = document.getElementById('tab-bm-clear-btn');

        function onSearchInput(val) {
            searchQuery = val;
            if (aiSearchTarget === 'dashboard') {
                aiSearchMode = false;
                aiMatchedIds = [];
            }
            if (bmSearch && bmSearch.value !== val) bmSearch.value = val;
            if (clearBm) clearBm.classList.toggle('hidden', !val);
            renderDashboardSearchResults();
        }

        function onTabBookmarksSearchInput(val) {
            tabBookmarksSearchQuery = val;
            if (aiSearchTarget === 'bookmarks') {
                aiSearchMode = false;
                aiMatchedIds = [];
            }
            if (tabBmSearch && tabBmSearch.value !== val) tabBmSearch.value = val;
            if (clearTabBm) clearTabBm.classList.toggle('hidden', !val);
            renderBookmarks();
        }

        if (bmSearch) {
            bmSearch.addEventListener('input', (e) => onSearchInput(e.target.value));
        }

        if (clearBm) {
            clearBm.addEventListener('click', () => {
                onSearchInput('');
                if (bmSearch) bmSearch.focus();
            });
        }

        if (tabBmSearch) {
            tabBmSearch.addEventListener('input', (e) => onTabBookmarksSearchInput(e.target.value));
        }

        if (clearTabBm) {
            clearTabBm.addEventListener('click', () => {
                onTabBookmarksSearchInput('');
                if (tabBmSearch) tabBmSearch.focus();
            });
        }

        document.addEventListener('keydown', (e) => {
            if ((e.ctrlKey && e.key === 'k') || (e.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA')) {
                e.preventDefault();
                const bcTabPane = document.getElementById('tab-bookmarks-contacts');
                const bcBmPane = document.getElementById('bc-pane-bookmarks');
                const bmVisible = bcTabPane && !bcTabPane.classList.contains('hidden') && bcBmPane && !bcBmPane.classList.contains('hidden');
                if (bmVisible && tabBmSearch) {
                    tabBmSearch.focus();
                    tabBmSearch.select();
                } else if (bmSearch) {
                    bmSearch.focus();
                    bmSearch.select();
                }
            }
        });
    }

    // -------------------------------------------------------------------------
    // 10. SECRET MESSAGE HUB & INBOUND DISPATCH PROTOCOL
    // -------------------------------------------------------------------------
    const SEED_DUMMY_IDS = [1, 2, 3, 4];
    const SEED_DUMMY_EMAILS = ["slin@mit.edu", "amorales@twu.edu", "cise-program@nsf.gov", "tmansour@cairo.edu.eg"];

    // Automatically purge legacy dummy messages and hydrate from SQLite portal_messages
    function getSqliteMessages() {
        const dbMsgs = window.__SITE_DATABASE && window.__SITE_DATABASE.portal_messages;
        return Array.isArray(dbMsgs) ? dbMsgs : [];
    }

    function purgeLegacyDummyMessages() {
        const stored = localStorage.getItem(MESSAGES_KEY);
        const sqliteMsgs = getSqliteMessages();
        if (!stored) {
            localStorage.setItem(MESSAGES_KEY, JSON.stringify(sqliteMsgs));
            return;
        }
        try {
            const parsed = JSON.parse(stored);
            if (Array.isArray(parsed)) {
                let cleaned = parsed.filter(m => 
                    m && !SEED_DUMMY_IDS.includes(m.id) &&
                    !SEED_DUMMY_EMAILS.includes(m.email) &&
                    Boolean(m.fingerprint)
                );
                if (cleaned.length === 0 && sqliteMsgs.length > 0) {
                    cleaned = sqliteMsgs;
                }
                localStorage.setItem(MESSAGES_KEY, JSON.stringify(cleaned));
            } else {
                localStorage.setItem(MESSAGES_KEY, JSON.stringify(sqliteMsgs));
            }
        } catch (e) {
            localStorage.setItem(MESSAGES_KEY, JSON.stringify(sqliteMsgs));
        }
    }
    purgeLegacyDummyMessages();

    function getStoredMessages() {
        const stored = localStorage.getItem(MESSAGES_KEY);
        if (stored) {
            try {
                const parsed = JSON.parse(stored);
                if (Array.isArray(parsed)) {
                    const cleaned = parsed.filter(m => 
                        m && !SEED_DUMMY_IDS.includes(m.id) &&
                        !SEED_DUMMY_EMAILS.includes(m.email) &&
                        Boolean(m.fingerprint)
                    );
                    if (cleaned.length !== parsed.length) {
                        localStorage.setItem(MESSAGES_KEY, JSON.stringify(cleaned));
                    }
                    if (cleaned.length > 0) return cleaned;
                }
            } catch (e) { }
        }
        const sqliteMsgs = getSqliteMessages();
        if (sqliteMsgs.length > 0) {
            localStorage.setItem(MESSAGES_KEY, JSON.stringify(sqliteMsgs));
        }
        return sqliteMsgs;
    }

    function saveMessages(msgs) {
        localStorage.setItem(MESSAGES_KEY, JSON.stringify(msgs));
        renderInbox();
        updateStats();
    }

    window.clearAllMessages = function () {
        if (confirm('Permanently purge and shred all messages in your secret messaging vault?')) {
            saveMessages([]);
            selectedMessageId = null;
            renderInbox();
            renderMessageDetail(null);
        }
    };

    function getHandshakeConfig() {
        const stored = localStorage.getItem(HANDSHAKE_CONFIG_KEY);
        if (stored) {
            try { return JSON.parse(stored); } catch (e) { }
        }
        return DEFAULT_HANDSHAKE_CONFIG;
    }

    function saveHandshakeConfigObj(config) {
        localStorage.setItem(HANDSHAKE_CONFIG_KEY, JSON.stringify(config));
    }

    function initHandshakeSettings() {
        const config = getHandshakeConfig();
        const passInput = document.getElementById('handshake-passcode-input');
        const questionInput = document.getElementById('handshake-question-input');
        const answerInput = document.getElementById('handshake-answer-input');
        const emailInput = document.getElementById('handshake-email-input');
        const form = document.getElementById('handshake-config-form');
        const msg = document.getElementById('handshake-save-msg');

        if (passInput) passInput.value = config.passcode || DEFAULT_HANDSHAKE_CONFIG.passcode;
        if (questionInput) questionInput.value = config.question || '';
        if (answerInput) answerInput.value = Array.isArray(config.answers) ? config.answers.join(', ') : '';
        if (emailInput) emailInput.value = config.destinationEmail || DEFAULT_HANDSHAKE_CONFIG.destinationEmail;

        if (form && !form.dataset.initialized) {
            form.dataset.initialized = 'true';
            form.addEventListener('submit', async (e) => {
                e.preventDefault();
                const rawCodes = (passInput ? passInput.value : '').trim();
                const newQuestion = (questionInput ? questionInput.value : '').trim();
                const rawAnswers = (answerInput ? answerInput.value : '').trim();
                const destEmail = (emailInput ? emailInput.value : '').trim();

                const inviteCodesArr = rawCodes.split(',').map(s => s.trim()).filter(Boolean);
                const answersArr = rawAnswers.split(',').map(s => s.trim()).filter(Boolean);

                if ((!newQuestion || answersArr.length === 0) && inviteCodesArr.length === 0) {
                    if (msg) {
                        msg.className = 'text-xs text-rose-400 block';
                        msg.textContent = 'Provide either a personal question + answer(s) or at least one invite code.';
                    }
                    return;
                }

                const updatedConfig = {
                    passcode: rawCodes,
                    question: newQuestion,
                    answers: answersArr,
                    destinationEmail: destEmail || DEFAULT_HANDSHAKE_CONFIG.destinationEmail
                };
                saveHandshakeConfigObj(updatedConfig);

                const gwUrl = getAuthGatewayUrl();
                const token = getStoredSessionToken();
                if (gwUrl && token) {
                    if (msg) {
                        msg.className = 'text-xs text-sky-400 block';
                        msg.textContent = 'Hashing & syncing settings to live Private Message Gateway...';
                    }
                    try {
                        const res = await gatewayPost({
                            action: 'configure_drop',
                            sessionToken: token,
                            question: newQuestion,
                            answers: answersArr,
                            inviteCodes: inviteCodesArr,
                            destinationEmail: updatedConfig.destinationEmail
                        });
                        if (res && res.ok) {
                            if (msg) {
                                msg.className = 'text-xs text-emerald-400 block';
                                msg.textContent = `Saved & synced to live Gateway (${res.answerCount || 0} answer(s), ${res.inviteCodeCount || 0} invite code(s)) ✓`;
                            }
                            showPortalToast('Private Message settings synced to live Gateway!');
                        } else {
                            throw new Error((res && res.error) || 'Gateway returned an error.');
                        }
                    } catch (err) {
                        if (msg) {
                            msg.className = 'text-xs text-amber-400 block';
                            msg.textContent = `Saved locally, but Gateway push failed: ${err.message || err}`;
                        }
                    }
                } else {
                    if (msg) {
                        msg.className = 'text-xs text-amber-400 block';
                        msg.textContent = 'Saved locally. Sign in via the 2FA Gateway to push these settings live.';
                    }
                }
            });
        }
    }

    window.copyPrivateMessageInviteLink = function () {
        const passVal = (document.getElementById('handshake-passcode-input')?.value || getHandshakeConfig().passcode || '').trim();
        const firstCode = passVal.split(',').map(s => s.trim()).filter(Boolean)[0] || '';
        if (!firstCode) {
            showPortalToast('Enter at least one invite code first, save, then copy the invite link.', 'warn');
            return;
        }
        const link = `https://iebeid.github.io/pages/relations/drop.html?code=${encodeURIComponent(firstCode)}`;
        navigator.clipboard.writeText(link).then(() => {
            showPortalToast('Copied shareable Private Message invite link!');
        }).catch(() => {
            prompt('Copy Private Message invite link:', link);
        });
    };

    let _dropMsgsAutoSynced = false;
    window.syncPrivateDropMessages = async function (silent = false) {
        const gwUrl = getAuthGatewayUrl();
        const token = getStoredSessionToken();
        if (!gwUrl || !token) {
            if (!silent) showPortalToast('Sign in with the 2FA Gateway to sync private messages from Google Drive.', 'warn');
            return 0;
        }
        const btn = document.getElementById('sync-drop-messages-btn');
        const origHtml = btn ? btn.innerHTML : '';
        if (btn && !silent) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> <span class="hidden sm:inline">Syncing...</span>';
        }
        try {
            const res = await gatewayPost({ action: 'fetch_drop_messages', sessionToken: token });
            if (!res || !res.ok || !Array.isArray(res.messages)) {
                throw new Error((res && res.error) || 'Failed to fetch private messages.');
            }
            const local = getStoredMessages().slice();
            const seen = new Set();
            local.forEach(m => {
                if (m.referenceId) seen.add(String(m.referenceId));
                if (m.fingerprint) seen.add(String(m.fingerprint));
                if (m.id !== undefined) seen.add(String(m.id));
            });
            let added = 0;
            const incoming = res.messages;
            for (let i = incoming.length - 1; i >= 0; i--) {
                const m = incoming[i];
                if (!m) continue;
                const keys = [m.referenceId, m.fingerprint, m.id].filter(v => v !== undefined && v !== null && v !== '').map(String);
                if (keys.some(k => seen.has(k))) continue;
                local.unshift(m);
                keys.forEach(k => seen.add(k));
                added++;
            }
            if (added > 0) {
                saveMessages(local);
            }
            if (!silent) {
                showPortalToast(added ? `Synced ${added} new private message${added === 1 ? '' : 's'}!` : 'Private messages are already up to date.', added ? 'success' : 'info');
            }
            return added;
        } catch (err) {
            if (!silent) showPortalToast(`Sync failed: ${err.message || err}`, 'error');
            return 0;
        } finally {
            if (btn && !silent) {
                btn.disabled = false;
                btn.innerHTML = origHtml;
            }
        }
    };

    window.openHandshakeSettings = function () {
        switchTab('tab-settings');
        setTimeout(() => {
            const el = document.getElementById('handshake-passcode-input');
            if (el) {
                el.focus();
                el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        }, 150);
    };

    window.openSecretDispatchModal = function () {
        const config = getHandshakeConfig();
        const questionLabel = document.getElementById('dispatch-challenge-question-label');
        if (questionLabel) {
            questionLabel.textContent = config.question || DEFAULT_HANDSHAKE_CONFIG.question;
        }
        const errorEl = document.getElementById('dispatch-error-msg');
        if (errorEl) {
            errorEl.classList.add('hidden');
            errorEl.textContent = '';
        }
        const form = document.getElementById('secret-dispatch-form');
        if (form) form.reset();

        const modal = document.getElementById('secret-dispatch-modal');
        if (modal) {
            modal.classList.remove('hidden');
            modal.classList.add('flex');
        }
    };

    window.closeSecretDispatchModal = function () {
        const modal = document.getElementById('secret-dispatch-modal');
        if (modal) {
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        }
    };

    function initSecretDispatchForm() {
        const form = document.getElementById('secret-dispatch-form');
        if (!form || form.dataset.initialized) return;
        form.dataset.initialized = 'true';

        form.addEventListener('submit', (e) => {
            e.preventDefault();
            const config = getHandshakeConfig();
            const enteredPasscode = (document.getElementById('dispatch-passcode')?.value || '').trim();
            const enteredAnswer = (document.getElementById('dispatch-challenge-answer')?.value || '').trim().toLowerCase();
            const sender = (document.getElementById('dispatch-sender')?.value || '').trim();
            const email = (document.getElementById('dispatch-email')?.value || '').trim();
            const tag = document.getElementById('dispatch-tag')?.value || 'Confidential Collab';
            const subject = (document.getElementById('dispatch-subject')?.value || '').trim();
            const body = (document.getElementById('dispatch-body')?.value || '').trim();
            const errorEl = document.getElementById('dispatch-error-msg');

            // 1. Verify Passcode
            if (enteredPasscode !== config.passcode) {
                if (errorEl) {
                    errorEl.textContent = 'Authentication Failed: Handshake passcode token is invalid.';
                    errorEl.classList.remove('hidden');
                }
                return;
            }

            // 2. Verify Challenge Answer
            const validAnswers = (config.answers || []).map(a => a.toLowerCase().trim());
            const isAnswerMatch = validAnswers.some(a => a === enteredAnswer || enteredAnswer.includes(a) || a.includes(enteredAnswer));

            if (!isAnswerMatch) {
                if (errorEl) {
                    errorEl.textContent = 'Challenge Failed: Secret answer does not match the shared protocol.';
                    errorEl.classList.remove('hidden');
                }
                return;
            }

            // Generate verified dispatch payload with cryptographic audit fingerprint
            const rawHash = Array.from(crypto.getRandomValues(new Uint8Array(8)))
                .map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
            const fingerprint = `SHA256:${rawHash}`;

            const newMsg = {
                id: Date.now(),
                sender: sender,
                email: email,
                tag: tag,
                subject: subject,
                body: body,
                date: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
                unread: true,
                starred: false,
                fingerprint: fingerprint
            };

            const msgs = getStoredMessages();
            msgs.unshift(newMsg);
            saveMessages(msgs);

            closeSecretDispatchModal();
            selectedMessageId = newMsg.id;
            switchTab('tab-inbox');
            renderInbox();
            renderMessageDetail(newMsg.id);

            // Optional direct Gmail dispatch via authenticated Apps Script gateway
            const relayToEmail = document.getElementById('dispatch-relay-email')?.checked;
            const destEmail = config.destinationEmail || DEFAULT_HANDSHAKE_CONFIG.destinationEmail;
            const gwUrl = getAuthGatewayUrl();
            const sessionTok = getStoredSessionToken();

            if (relayToEmail && destEmail && gwUrl && sessionTok) {
                gatewayPost({
                    action: 'send_reply',
                    sessionToken: sessionTok,
                    to: destEmail,
                    subject: `[Private Message] ${subject}`,
                    body: `From: ${sender} (${email})\nCategory: ${tag}\nFingerprint: ${fingerprint}\nDate: ${new Date().toISOString()}\n\n${body}`
                }).then((res) => {
                    if (res && res.ok) {
                        alert("Message saved to vault AND sent directly to Dr. Islam's Gmail via the Apps Script gateway.");
                    } else {
                        alert(`Message saved to vault. Email relay returned: ${(res && res.error) || 'unknown error'}`);
                    }
                }).catch(() => {
                    alert('Message saved to your Message Hub (email relay unreachable).');
                });
            } else {
                alert('Message saved to your Message Hub.');
            }
        });
    }

    function renderInbox() {
        const msgs = getStoredMessages();
        const listEl = document.getElementById('messages-list');
        const searchInput = document.getElementById('msg-search-input');
        const query = searchInput ? searchInput.value.toLowerCase().trim() : '';

        if (!listEl) return;

        const filtered = msgs.filter(m => {
            if (!query) return true;
            return m.sender.toLowerCase().includes(query) ||
                   m.subject.toLowerCase().includes(query) ||
                   m.email.toLowerCase().includes(query) ||
                   m.body.toLowerCase().includes(query) ||
                   (m.tag && m.tag.toLowerCase().includes(query));
        });

        if (filtered.length === 0) {
            listEl.innerHTML = `
                <div class="p-8 text-center text-xs text-slate-500 space-y-2">
                    <div class="w-10 h-10 rounded-full bg-slate-800 text-rose-400 flex items-center justify-center mx-auto mb-2 text-sm border border-slate-700">
                        <i class="fas fa-user-shield"></i>
                    </div>
                    <p class="font-semibold text-slate-300">Secret Messaging Vault Empty</p>
                    <p class="text-[11px] text-slate-500">Zero dummy messages. All dispatches require authorized handshake passcode and shared secret challenge response.</p>
                </div>
            `;
            if (selectedMessageId) {
                renderMessageDetail(null);
            }
            return;
        }

        listEl.innerHTML = filtered.map(m => {
            const isSelected = m.id === selectedMessageId;
            const initials = m.sender.split(' ').map(n => n[0]).join('').slice(0, 2);

            return `
                <div onclick="selectMessage(${m.id})" class="p-3.5 cursor-pointer transition flex items-start gap-3 ${isSelected ? 'bg-slate-800' : 'hover:bg-slate-800/50'} ${m.unread ? 'border-l-2 border-rose-500' : 'border-l-2 border-transparent'}">
                    <div class="w-8 h-8 rounded-full ${m.unread ? 'bg-rose-500 text-white' : 'bg-slate-700 text-slate-300'} flex items-center justify-center font-bold text-xs flex-shrink-0">
                        ${initials}
                    </div>
                    <div class="flex-1 min-w-0">
                        <div class="flex items-center justify-between gap-1 mb-0.5">
                            <span class="text-xs font-bold truncate ${m.unread ? 'text-white' : 'text-slate-300'}">${escapeHtml(m.sender)}</span>
                            <span class="text-[10px] text-slate-500 flex-shrink-0">${m.date}</span>
                        </div>
                        <div class="text-xs font-medium text-slate-200 truncate ${m.unread ? 'font-bold text-white' : ''}">
                            ${escapeHtml(m.subject)}
                        </div>
                        <div class="text-[11px] text-slate-400 truncate mt-0.5">
                            ${escapeHtml(m.body.slice(0, 60))}...
                        </div>
                    </div>
                </div>
            `;
        }).join('');

        if (selectedMessageId) {
            renderMessageDetail(selectedMessageId);
        }
    }

    window.selectMessage = function (msgId) {
        selectedMessageId = msgId;
        const msgs = getStoredMessages();
        const msg = msgs.find(m => m.id === msgId);
        if (msg && msg.unread) {
            msg.unread = false;
            saveMessages(msgs);
        } else {
            renderInbox();
        }
        renderMessageDetail(msgId);
    };

    function renderMessageDetail(msgId) {
        const msgs = getStoredMessages();
        const msg = msgs.find(m => m.id === msgId);
        const placeholder = document.getElementById('msg-placeholder');
        const container = document.getElementById('msg-content-container');

        if (!msg) {
            if (placeholder) placeholder.classList.remove('hidden');
            if (container) container.classList.add('hidden');
            return;
        }

        if (placeholder) placeholder.classList.add('hidden');
        if (container) {
            container.classList.remove('hidden');
            container.classList.add('flex');
        }

        const subjectEl = document.getElementById('msg-subject');
        const senderEl = document.getElementById('msg-sender');
        const emailEl = document.getElementById('msg-email');
        const dateEl = document.getElementById('msg-date');
        const tagEl = document.getElementById('msg-tag');
        const bodyEl = document.getElementById('msg-body');
        const avatarEl = document.getElementById('msg-avatar');
        const fingerprintEl = document.getElementById('msg-fingerprint');

        if (subjectEl) subjectEl.textContent = msg.subject;
        if (senderEl) senderEl.textContent = msg.sender;
        if (emailEl) emailEl.textContent = msg.email;
        if (dateEl) dateEl.textContent = msg.date;
        if (tagEl) tagEl.textContent = msg.tag || 'Encrypted Dispatch';
        if (bodyEl) bodyEl.textContent = msg.body;
        if (avatarEl) avatarEl.textContent = msg.sender.split(' ').map(n => n[0]).join('').slice(0, 2);
        if (fingerprintEl) fingerprintEl.textContent = msg.fingerprint || 'AUTHENTICATED-SHA256';

        const replyLink = document.getElementById('msg-reply-link');
        if (replyLink) {
            const cleanSu = msg.subject.startsWith('Re:') ? msg.subject : `Re: ${msg.subject}`;
            replyLink.href = `mailto:${msg.email}?subject=${encodeURIComponent(cleanSu)}`;
        }

        // Populate Mutual Challenge-Response Volley Panel
        const vPanel = document.getElementById('msg-volley-panel');
        if (vPanel) {
            const inVolley = Number(msg.volleyNumber || 1);
            const tId = msg.threadId || msg.referenceId || '';
            const hasVolley = Boolean(
                msg.volleyQuestion ||
                msg.volleyAnswer ||
                inVolley > 1 ||
                (Array.isArray(msg.sentReplies) && msg.sentReplies.length)
            );
            vPanel.classList.toggle('hidden', !hasVolley);
            if (hasVolley) {
                const badgeEl = document.getElementById('msg-volley-badge');
                if (badgeEl) badgeEl.textContent = `${tId ? tId + ' · ' : ''}Volley ${inVolley}`;

                const prevBox = document.getElementById('msg-volley-prev-answer-box');
                const prevEl = document.getElementById('msg-volley-prev-answer');
                if (prevBox && prevEl) {
                    const showPrev = Boolean(msg.volleyAnswer);
                    prevBox.classList.toggle('hidden', !showPrev);
                    if (showPrev) prevEl.textContent = `[A${Math.max(1, inVolley - 1)}] ${msg.volleyAnswer}`;
                }

                const chBox = document.getElementById('msg-volley-challenge-box');
                const chEl = document.getElementById('msg-volley-challenge');
                if (chBox && chEl) {
                    const showCh = Boolean(msg.volleyQuestion);
                    chBox.classList.toggle('hidden', !showCh);
                    if (showCh) chEl.textContent = `[V${inVolley}] ${msg.volleyQuestion}`;
                }

                const usedEl = document.getElementById('msg-volley-slots-used');
                if (usedEl) {
                    const used = Array.from(getThreadUsedSlots(msg));
                    const labelMap = Object.fromEntries(VOLLEY_SLOTS.map(s => [s.key, s.label]));
                    const names = used.map(k => labelMap[k] || k);
                    usedEl.textContent = names.length
                        ? `Burned slots in this thread (${names.length}/5): ${names.join(' · ')}`
                        : 'No sensory slots burned yet in this thread.';
                }
            }
        }

        const starBtn = document.getElementById('msg-star-btn');
        if (starBtn) {
            starBtn.innerHTML = `<i class="${msg.starred ? 'fas' : 'far'} fa-star"></i>`;
            starBtn.onclick = () => {
                msg.starred = !msg.starred;
                saveMessages(msgs);
                renderMessageDetail(msg.id);
            };
        }

        const deleteBtn = document.getElementById('msg-delete-btn');
        if (deleteBtn) {
            deleteBtn.onclick = () => {
                if (confirm('Shred and permanently delete this confidential message?')) {
                    const updated = msgs.filter(m => m.id !== msg.id);
                    selectedMessageId = null;
                    saveMessages(updated);
                    renderMessageDetail(null);
                }
            };
        }
    }

    window.copyCurrentMessageBody = function () {
        if (!selectedMessageId) return;
        const msgs = getStoredMessages();
        const msg = msgs.find(m => m.id === selectedMessageId);
        if (!msg) return;
        navigator.clipboard.writeText(msg.body).then(() => {
            alert('Message body copied to clipboard.');
        }).catch(() => {
            prompt('Copy message body:', msg.body);
        });
    };

    window.refreshInbox = function () {
        renderInbox();
        const btn = document.querySelector('[title="Refresh Inbox"] i');
        if (btn) {
            btn.classList.add('fa-spin');
            setTimeout(() => btn.classList.remove('fa-spin'), 600);
        }
    };

    // -------------------------------------------------------------------------
    // CLEAN EMAIL REPLY & MUTUAL CHALLENGE-RESPONSE VOLLEY BUILDER
    // -------------------------------------------------------------------------
    const VOLLEY_SLOTS = [
        {
            key: 'env_flaw',
            label: 'Physical environment flaw',
            template: 'Last time we stood in the same room, what minor thing was broken, flickering, or out of place near the door?'
        },
        {
            key: 'object_handoff',
            label: 'Object handoff',
            template: 'What mundane object did one of us hand to the other (or set down between us) the last time we spoke face to face?'
        },
        {
            key: 'false_premise',
            label: 'False-premise check',
            template: 'When we last crossed paths in person, I was wearing [wrong color or item]—correct what I actually had on.'
        },
        {
            key: 'interrupted_moment',
            label: 'Interrupted moment',
            template: 'What noise, person, or minor delay cut into the middle of our last in-person conversation?'
        },
        {
            key: 'spatial_orientation',
            label: 'Spatial orientation',
            template: 'The last time we sat or stood talking, which side of me were you on (left, right, or across), and what was directly behind my shoulder?'
        }
    ];
    const VOLLEY_FALLBACK_RULE = "Since fresh in-person memories are running low, let's switch to a deterministic check: name the 3rd word on the page/sign/label we both saw last time, and shift +1 position each future volley.";
    const DROP_PUBLIC_URL = 'https://iebeid.github.io/pages/relations/drop.html';
    let _replySelectedSlot = '';

    function getThreadUsedSlots(msg) {
        const used = new Set();
        if (!msg) return used;
        const targetThread = String(msg.threadId || msg.referenceId || '').trim();
        const msgs = getStoredMessages();
        msgs.forEach(m => {
            if (!m) return;
            const mThread = String(m.threadId || m.referenceId || '').trim();
            const sameThread = (targetThread && mThread === targetThread) || m.id === msg.id;
            if (!sameThread) return;
            if (m.volleySlot) used.add(String(m.volleySlot));
            if (Array.isArray(m.usedSlots)) m.usedSlots.forEach(s => { if (s) used.add(String(s)); });
            if (Array.isArray(m.sentReplies)) {
                m.sentReplies.forEach(r => { if (r && r.slot) used.add(String(r.slot)); });
            }
        });
        return used;
    }

    function renderReplyVolleySlotChips(usedSet) {
        const wrap = document.getElementById('reply-volley-slot-chips');
        if (!wrap) return;
        const suggestedSlot = (VOLLEY_SLOTS.find(s => !usedSet.has(s.key)) || {}).key || '';
        wrap.innerHTML = VOLLEY_SLOTS.map(s => {
            const isUsed = usedSet.has(s.key);
            const isSelected = _replySelectedSlot === s.key;
            const isSuggested = !isUsed && s.key === suggestedSlot;
            let cls = 'px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition flex items-center gap-1.5 ';
            if (isSelected) {
                cls += 'border-sky-400 bg-sky-600/30 text-white';
            } else if (isUsed) {
                cls += 'border-slate-700 bg-slate-900/60 text-slate-500 opacity-60 hover:opacity-90';
            } else if (isSuggested) {
                cls += 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25';
            } else {
                cls += 'border-slate-700 bg-slate-900 text-slate-300 hover:border-sky-500/50 hover:text-white';
            }
            const badge = isUsed
                ? '<span class="text-[9px] uppercase px-1 rounded bg-slate-800 text-slate-400">Used</span>'
                : (isSuggested ? '<span class="text-[9px] uppercase px-1 rounded bg-emerald-500/20 text-emerald-300">Suggested</span>' : '');
            return `<button type="button" class="${cls}" onclick="selectReplyVolleySlot('${s.key}')"><span>${escapeHtml(s.label)}</span>${badge}</button>`;
        }).join('');
    }

    window.selectReplyVolleySlot = function (slotKey) {
        const slot = VOLLEY_SLOTS.find(s => s.key === slotKey);
        if (!slot) return;
        _replySelectedSlot = slot.key;
        const nextInp = document.getElementById('reply-volley-next-question');
        if (nextInp) {
            nextInp.value = slot.template;
            nextInp.focus();
        }
        const msg = getStoredMessages().find(m => m.id === selectedMessageId);
        renderReplyVolleySlotChips(getThreadUsedSlots(msg));
    };

    window.insertVolleyFallbackRule = function () {
        _replySelectedSlot = 'fallback_deterministic';
        const nextInp = document.getElementById('reply-volley-next-question');
        if (nextInp) {
            nextInp.value = VOLLEY_FALLBACK_RULE;
            nextInp.focus();
        }
        const msg = getStoredMessages().find(m => m.id === selectedMessageId);
        renderReplyVolleySlotChips(getThreadUsedSlots(msg));
    };

    function getActiveReplyVolleyMeta() {
        const msg = getStoredMessages().find(m => m.id === selectedMessageId) || null;
        const inVolley = Number((msg && msg.volleyNumber) || 1);
        const replyVolley = inVolley + 1;
        const threadId = (msg && (msg.threadId || msg.referenceId)) || '';
        return { msg, inVolley, replyVolley, threadId };
    }

    function buildCleanReplyEmailBody() {
        const { inVolley, replyVolley, threadId } = getActiveReplyVolleyMeta();
        const rawBody = (document.getElementById('reply-body')?.value || '').trim();
        const ans = (document.getElementById('reply-volley-answer')?.value || '').trim();
        const nextQ = (document.getElementById('reply-volley-next-question')?.value || '').trim();
        const includeLink = Boolean(document.getElementById('reply-include-continue-link')?.checked);

        const parts = [];
        if (ans) {
            parts.push(`[A${inVolley}] ${ans}`);
        }
        if (rawBody) {
            parts.push(rawBody);
        }
        if (nextQ) {
            parts.push(`[V${replyVolley}] ${nextQ}`);
        }
        let full = parts.join('\n\n');
        const usedVolley = Boolean(ans || nextQ);
        if (usedVolley && includeLink && threadId) {
            const nextSenderVolley = replyVolley + 1;
            const contUrl = `${DROP_PUBLIC_URL}?thread=${encodeURIComponent(threadId)}&volley=${nextSenderVolley}`;
            full += `\n\n---\nThread: ${threadId} | Volley ${replyVolley} (Reply directly to this email with A${replyVolley}, your message, and V${nextSenderVolley} — or continue at ${contUrl})`;
        }
        return {
            body: full,
            usedVolley,
            ans,
            nextQ,
            threadId,
            replyVolley,
            slot: nextQ ? _replySelectedSlot : ''
        };
    }

    function recordSentVolleyReply(msgId, slotKey, nextQuestion, replyVolley) {
        if (!msgId || (!slotKey && !nextQuestion)) return;
        const msgs = getStoredMessages();
        const target = msgs.find(m => m.id === msgId);
        if (!target) return;
        if (!Array.isArray(target.sentReplies)) target.sentReplies = [];
        if (!Array.isArray(target.usedSlots)) target.usedSlots = target.volleySlot ? [target.volleySlot] : [];
        target.sentReplies.push({
            volleyNumber: replyVolley,
            slot: slotKey || '',
            question: nextQuestion || '',
            sentAt: new Date().toISOString()
        });
        if (slotKey && slotKey !== 'fallback_deterministic' && !target.usedSlots.includes(slotKey)) {
            target.usedSlots.push(slotKey);
        }
        saveMessages(msgs);
        renderMessageDetail(msgId);
    }

    window.openSecureReplyModal = function () {
        if (!selectedMessageId) return alert('Please select a message first to reply.');
        const msgs = getStoredMessages();
        const msg = msgs.find(m => m.id === selectedMessageId);
        if (!msg) return;

        _replySelectedSlot = '';
        const recipientInput = document.getElementById('reply-recipient-email');
        const subjectInput = document.getElementById('reply-subject');
        const fpInput = document.getElementById('reply-fingerprint');
        const bodyInput = document.getElementById('reply-body');
        const statusMsg = document.getElementById('reply-status-msg');
        const ansInput = document.getElementById('reply-volley-answer');
        const nextQInput = document.getElementById('reply-volley-next-question');
        const incBox = document.getElementById('reply-incoming-challenge-box');
        const incLabel = document.getElementById('reply-incoming-challenge-label');
        const incText = document.getElementById('reply-incoming-challenge-text');
        const nextLbl = document.getElementById('reply-next-volley-label');
        const contChk = document.getElementById('reply-include-continue-link');

        const inVolley = Number(msg.volleyNumber || 1);
        const replyVolley = inVolley + 1;

        if (recipientInput) recipientInput.value = msg.email || '';
        if (subjectInput) subjectInput.value = msg.subject.startsWith('Re:') ? msg.subject : `Re: ${msg.subject}`;
        if (fpInput) fpInput.value = msg.fingerprint || '';
        if (bodyInput) bodyInput.value = `Hi ${msg.sender},\n\n`;
        if (ansInput) ansInput.value = '';
        if (nextQInput) nextQInput.value = '';
        if (contChk) contChk.checked = true;

        if (incBox && incLabel && incText) {
            const hasIncomingQ = Boolean(msg.volleyQuestion);
            incBox.classList.toggle('hidden', !hasIncomingQ);
            if (hasIncomingQ) {
                incLabel.textContent = `Incoming Challenge (V${inVolley}) — Answer as A${inVolley}`;
                incText.textContent = msg.volleyQuestion;
            }
        }
        if (nextLbl) nextLbl.textContent = `Attach Next Challenge (V${replyVolley} — Optional)`;
        renderReplyVolleySlotChips(getThreadUsedSlots(msg));

        if (statusMsg) {
            statusMsg.className = 'hidden text-xs font-semibold p-2.5 rounded-lg';
            statusMsg.textContent = '';
        }

        const modal = document.getElementById('secure-reply-modal');
        if (modal) {
            modal.classList.remove('hidden');
            modal.classList.add('flex');
        }
    };

    window.closeSecureReplyModal = function () {
        const modal = document.getElementById('secure-reply-modal');
        if (modal) {
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        }
    };

    window.sendReplyViaGmail = function () {
        const to = (document.getElementById('reply-recipient-email')?.value || '').trim();
        const su = (document.getElementById('reply-subject')?.value || '').trim();
        const built = buildCleanReplyEmailBody();
        if (!to || !built.body) return alert('Recipient email and message body are required.');
        if (built.usedVolley) recordSentVolleyReply(selectedMessageId, built.slot, built.nextQ, built.replyVolley);

        const url = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(to)}&su=${encodeURIComponent(su)}&body=${encodeURIComponent(built.body)}`;
        window.open(url, '_blank');
    };

    window.sendReplyViaOutlook = function () {
        const to = (document.getElementById('reply-recipient-email')?.value || '').trim();
        const su = (document.getElementById('reply-subject')?.value || '').trim();
        const built = buildCleanReplyEmailBody();
        if (!to || !built.body) return alert('Recipient email and message body are required.');
        if (built.usedVolley) recordSentVolleyReply(selectedMessageId, built.slot, built.nextQ, built.replyVolley);

        const url = `https://outlook.office.com/mail/deeplink/compose?to=${encodeURIComponent(to)}&subject=${encodeURIComponent(su)}&body=${encodeURIComponent(built.body)}`;
        window.open(url, '_blank');
    };

    window.sendReplyViaRelay = async function () {
        const to = (document.getElementById('reply-recipient-email')?.value || '').trim();
        const su = (document.getElementById('reply-subject')?.value || '').trim();
        const built = buildCleanReplyEmailBody();
        const statusMsg = document.getElementById('reply-status-msg');
        const btn = document.getElementById('btn-reply-relay');

        if (!to || !built.body) {
            if (statusMsg) {
                statusMsg.className = 'text-xs text-rose-400 p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/20 block';
                statusMsg.textContent = 'Recipient email and message body are required.';
            }
            return;
        }

        const gwUrl = getAuthGatewayUrl();
        const sessionTok = getStoredSessionToken();
        if (!gwUrl || !sessionTok) {
            if (statusMsg) {
                statusMsg.className = 'text-xs text-amber-400 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 block';
                statusMsg.textContent = 'Sign in with the 2FA Gateway to send replies directly from Gmail, or click "Open in Gmail Web" / "Open in Outlook Web" above.';
            }
            return;
        }

        if (btn) btn.disabled = true;
        if (statusMsg) {
            statusMsg.className = 'text-xs text-sky-400 p-2.5 rounded-lg bg-sky-500/10 border border-sky-500/20 block animate-pulse';
            statusMsg.textContent = 'Sending reply directly from your Gmail via Apps Script gateway...';
        }

        try {
            const res = await gatewayPost({
                action: 'send_reply',
                sessionToken: sessionTok,
                to: to,
                subject: su || 'Re: Private Message',
                body: built.body,
                threadId: built.threadId,
                volleyNumber: built.usedVolley ? built.replyVolley : 0,
                volleySlot: built.slot
            });

            if (res && res.ok) {
                if (built.usedVolley) {
                    recordSentVolleyReply(selectedMessageId, built.slot, built.nextQ, built.replyVolley);
                }
                if (statusMsg) {
                    statusMsg.className = 'text-xs text-emerald-400 p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 block font-semibold';
                    statusMsg.textContent = built.usedVolley
                        ? `✓ Reply sent (Volley ${built.replyVolley} logged & slot burned)!`
                        : '✓ Reply sent directly from your Gmail inbox!';
                }
            } else {
                throw new Error((res && res.error) || 'Gateway returned an error.');
            }
        } catch (err) {
            if (statusMsg) {
                statusMsg.className = 'text-xs text-amber-400 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 block';
                statusMsg.textContent = `Could not send via gateway (${err.message || err}). Click "Open in Gmail Web" or "Open in Outlook Web" above to send instantly!`;
            }
        } finally {
            if (btn) btn.disabled = false;
        }
    };

    window.copyReplyPayload = function () {
        const to = (document.getElementById('reply-recipient-email')?.value || '').trim();
        const su = (document.getElementById('reply-subject')?.value || '').trim();
        const built = buildCleanReplyEmailBody();
        const payload = `To: ${to}\nSubject: ${su}\n\n${built.body}`;

        navigator.clipboard.writeText(payload).then(() => {
            alert('Reply copied to clipboard.');
        }).catch(() => {
            prompt('Copy reply:', payload);
        });
    };

    // -------------------------------------------------------------------------
    // 11. SCRATCHPAD STUDIO, DATABASE & TASKS
    // -------------------------------------------------------------------------
    function updateScratchCounters(val) {
        const text = val || '';
        const words = text.trim() ? text.trim().split(/\s+/).length : 0;
        const chars = text.length;

        const dashCounter = document.getElementById('scratch-word-count');
        if (dashCounter) dashCounter.textContent = `${words} words`;

        const fullStats = document.getElementById('full-scratch-stats');
        if (fullStats) fullStats.textContent = `${words} words \u2022 ${chars} chars`;
    }

    const BULLETIN_COLORS = ['yellow', 'mint', 'sky', 'rose', 'lavender'];

    function parseTextIntoBulletinNotes(text) {
        const clean = String(text || '').replace(/\r/g, '').trim();
        if (!clean) return [];

        let chunks = clean.split(/\n{2,}---+\n{2,}/).map(s => s.trim()).filter(Boolean);
        if (chunks.length <= 1) {
            const headingSplit = clean.split(/\n(?=#{1,2}\s+)/).map(s => s.trim()).filter(Boolean);
            if (headingSplit.length > 1) chunks = headingSplit;
        }

        const nowBase = Date.now();
        return chunks.map((chunk, idx) => {
            const lines = chunk.split('\n');
            let title = '';
            let body = chunk;
            if (lines.length > 0 && /^#{1,3}\s+/.test(lines[0])) {
                title = lines[0].replace(/^#{1,3}\s+/, '').trim().slice(0, 60);
                body = lines.slice(1).join('\n').trim();
            } else if (lines.length > 1 && lines[0].length <= 55) {
                title = lines[0].replace(/^[-*]\s+/, '').trim();
                body = lines.slice(1).join('\n').trim();
            } else {
                title = `Note ${idx + 1}`;
            }
            return {
                id: nowBase + idx,
                title,
                body,
                color: BULLETIN_COLORS[idx % BULLETIN_COLORS.length],
                pinned: false,
                updatedAt: new Date().toISOString(),
            };
        });
    }

    function serializeBulletinNotesToText(notes) {
        if (!Array.isArray(notes) || notes.length === 0) return '';
        return notes.map(n => {
            const t = String(n.title || '').trim();
            const b = String(n.body || '').trim();
            if (t && b) return `## ${t}\n${b}`;
            if (t) return `## ${t}`;
            return b;
        }).filter(Boolean).join('\n\n---\n\n');
    }

    function syncActiveScratchStorageAndMirror(val) {
        const strVal = String(val || '');
        localStorage.setItem(SCRATCHPAD_KEY, strVal);
        if (window.__SITE_DATABASE && window.__SITE_DATABASE.portal_scratches) {
            window.__SITE_DATABASE.portal_scratches.active_buffer = strVal;
        }
        if (window.__PORTAL_DATABASE && window.__PORTAL_DATABASE.portal_scratches) {
            window.__PORTAL_DATABASE.portal_scratches.active_buffer = strVal;
        }
        const dashScratch = document.getElementById('dashboard-scratchpad');
        const fullScratch = document.getElementById('full-scratchpad');
        if (dashScratch && dashScratch.value !== strVal) dashScratch.value = strVal;
        if (fullScratch && document.activeElement !== fullScratch && fullScratch.value !== strVal) {
            fullScratch.value = strVal;
        }
        updateScratchCounters(strVal);
    }

    function getBulletinNotes() {
        const raw = localStorage.getItem(BULLETIN_NOTES_KEY);
        if (raw !== null) {
            try {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) return parsed;
            } catch (e) { }
        }
        const storedText = localStorage.getItem(SCRATCHPAD_KEY);
        const initialText = storedText !== null
            ? storedText
            : ((window.__SITE_DATABASE && window.__SITE_DATABASE.portal_scratches && window.__SITE_DATABASE.portal_scratches.active_buffer) || '');
        const migrated = parseTextIntoBulletinNotes(initialText);
        localStorage.setItem(BULLETIN_NOTES_KEY, JSON.stringify(migrated));
        return migrated;
    }

    function saveBulletinNotes(notes, skipRender = false) {
        const cleanNotes = Array.isArray(notes) ? notes : [];
        localStorage.setItem(BULLETIN_NOTES_KEY, JSON.stringify(cleanNotes));
        const serialized = serializeBulletinNotesToText(cleanNotes);
        syncActiveScratchStorageAndMirror(serialized);

        const dashStatus = document.getElementById('scratch-save-status');
        const fullStatus = document.getElementById('full-scratch-status');
        if (dashStatus) dashStatus.innerHTML = '<i class="fas fa-check text-[9px]"></i> Saved just now';
        if (fullStatus) fullStatus.textContent = 'Live Synced';
        clearTimeout(initScratchpad.statusTimer);
        initScratchpad.statusTimer = setTimeout(() => {
            if (dashStatus) dashStatus.innerHTML = '<i class="fas fa-sync-alt text-[9px]"></i> Live Synced';
        }, 1600);

        if (!skipRender) {
            renderBulletinBoard();
        } else {
            const countPill = document.getElementById('bulletin-note-count');
            if (countPill) countPill.textContent = `${cleanNotes.length} Note${cleanNotes.length === 1 ? '' : 's'}`;
        }
    }

    function renderBulletinBoard() {
        const grid = document.getElementById('bulletin-notes-grid');
        if (!grid) return;
        const notes = getBulletinNotes().slice().sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
        const countPill = document.getElementById('bulletin-note-count');
        if (countPill) countPill.textContent = `${notes.length} Note${notes.length === 1 ? '' : 's'}`;

        if (notes.length === 0) {
            grid.innerHTML = `
                <div class="col-span-full py-10 px-4 text-center rounded-xl border border-dashed border-slate-700/70 bg-slate-900/40 space-y-2.5">
                    <div class="w-10 h-10 rounded-full bg-amber-500/15 text-amber-400 mx-auto flex items-center justify-center text-base">
                        <i class="fas fa-thumbtack"></i>
                    </div>
                    <p class="text-xs font-semibold text-slate-300">Your Post-it Bulletin Board is clear</p>
                    <p class="text-[11px] text-slate-400">Click <strong>New Note</strong> or any colored pin above to stick a fresh note onto the board.</p>
                </div>
            `;
            return;
        }

        const dotClasses = {
            yellow: 'bg-yellow-400 border-yellow-700',
            mint: 'bg-emerald-400 border-emerald-700',
            sky: 'bg-sky-400 border-sky-700',
            rose: 'bg-rose-400 border-rose-700',
            lavender: 'bg-purple-400 border-purple-700',
        };

        grid.innerHTML = notes.map(note => {
            const color = BULLETIN_COLORS.includes(note.color) ? note.color : 'yellow';
            const updatedLabel = note.updatedAt
                ? new Date(note.updatedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
                : 'Today';
            const colorDots = BULLETIN_COLORS.map(c => `
                <button type="button" onclick="setBulletinNoteColor(${note.id}, '${c}')"
                    class="w-3 h-3 rounded-full border ${dotClasses[c]} ${c === color ? 'ring-2 ring-slate-900/70 scale-110' : 'opacity-60 hover:opacity-100'} transition"
                    title="Switch to ${c} paper"></button>
            `).join('');

            return `
                <div class="bulletin-sticky-note sticky-${color}" data-note-id="${note.id}">
                    <span class="bulletin-pin" aria-hidden="true"></span>
                    <div>
                        <div class="flex items-center justify-between gap-1.5 mb-1.5">
                            <input type="text" value="${escapeHtml(note.title || '')}"
                                oninput="updateBulletinNoteField(${note.id}, 'title', this.value)"
                                placeholder="Note title..."
                                class="flex-1 min-w-0 text-xs font-extrabold px-1.5 py-0.5 rounded outline-none" />
                            <div class="flex items-center gap-1 flex-shrink-0">
                                <button type="button" onclick="toggleBulletinNotePin(${note.id})"
                                    class="w-5 h-5 rounded flex items-center justify-center transition ${note.pinned ? 'bg-slate-900/20 opacity-100' : 'opacity-50 hover:opacity-100'}"
                                    title="${note.pinned ? 'Unpin note' : 'Pin to top'}">
                                    <i class="fas fa-thumbtack text-[10px]"></i>
                                </button>
                                <button type="button" onclick="saveSingleBulletinNoteToDb(${note.id})"
                                    class="w-5 h-5 rounded flex items-center justify-center opacity-55 hover:opacity-100 transition"
                                    title="Save this Post-it to Persistent Bulletin Board">
                                    <i class="fas fa-database text-[10px]"></i>
                                </button>
                                <button type="button" onclick="deleteBulletinNote(${note.id})"
                                    class="w-5 h-5 rounded flex items-center justify-center opacity-55 hover:opacity-100 hover:text-rose-700 transition"
                                    title="Remove note">
                                    <i class="fas fa-times text-[11px]"></i>
                                </button>
                            </div>
                        </div>
                        <textarea rows="5"
                            oninput="updateBulletinNoteField(${note.id}, 'body', this.value)"
                            placeholder="Write quick thoughts, tasks, or reminders..."
                            class="w-full text-xs leading-relaxed px-1.5 py-1 rounded outline-none resize-y font-sans">${escapeHtml(note.body || '')}</textarea>
                    </div>
                    <div class="mt-2 pt-1.5 border-t border-black/10 flex items-center justify-between gap-2">
                        <div class="flex items-center gap-1">${colorDots}</div>
                        <span class="text-[10px] font-mono opacity-65">${escapeHtml(updatedLabel)}</span>
                    </div>
                </div>
            `;
        }).join('');
    }
    window.renderBulletinBoard = renderBulletinBoard;

    window.addBulletinNote = function (color = 'yellow') {
        const chosen = BULLETIN_COLORS.includes(color) ? color : 'yellow';
        const notes = getBulletinNotes().slice();
        const newNote = {
            id: Date.now() + Math.floor(Math.random() * 100),
            title: '',
            body: '',
            color: chosen,
            pinned: false,
            updatedAt: new Date().toISOString(),
        };
        notes.unshift(newNote);
        saveBulletinNotes(notes, false);
        const card = document.querySelector(`.bulletin-sticky-note[data-note-id="${newNote.id}"] textarea`);
        if (card) card.focus();
    };

    window.updateBulletinNoteField = function (noteId, field, value) {
        if (field !== 'title' && field !== 'body') return;
        const notes = getBulletinNotes().slice();
        const idx = notes.findIndex(n => n.id === noteId);
        if (idx === -1) return;
        notes[idx] = { ...notes[idx], [field]: String(value || ''), updatedAt: new Date().toISOString() };
        saveBulletinNotes(notes, true);
    };

    window.setBulletinNoteColor = function (noteId, color) {
        if (!BULLETIN_COLORS.includes(color)) return;
        const notes = getBulletinNotes().slice();
        const idx = notes.findIndex(n => n.id === noteId);
        if (idx === -1) return;
        notes[idx] = { ...notes[idx], color, updatedAt: new Date().toISOString() };
        saveBulletinNotes(notes, false);
    };

    window.toggleBulletinNotePin = function (noteId) {
        const notes = getBulletinNotes().slice();
        const idx = notes.findIndex(n => n.id === noteId);
        if (idx === -1) return;
        notes[idx] = { ...notes[idx], pinned: !notes[idx].pinned, updatedAt: new Date().toISOString() };
        saveBulletinNotes(notes, false);
    };

    window.deleteBulletinNote = function (noteId) {
        const notes = getBulletinNotes().filter(n => n.id !== noteId);
        saveBulletinNotes(notes, false);
    };

    window.saveSingleBulletinNoteToDb = function (noteId) {
        const note = getBulletinNotes().find(n => n.id === noteId);
        if (!note) return;
        const title = (note.title || '').trim();
        const body = (note.body || '').trim();
        if (!title && !body) {
            showPortalToast('Write something on this Post-it before saving to the Persistent Bulletin Board.', 'warn');
            return;
        }
        const finalTitle = title || `Post-it: ${body.split('\n')[0].slice(0, 36)}`;
        const color = BULLETIN_COLORS.includes(note.color) ? note.color : 'yellow';
        const words = body ? body.split(/\s+/).filter(Boolean).length : 0;
        const nowIso = new Date().toISOString();
        const db = getScratchesDb().slice();
        db.unshift({
            id: Date.now() + Math.floor(Math.random() * 100),
            title: finalTitle,
            content: body,
            color,
            pinned: Boolean(note.pinned),
            timestamp: nowIso,
            dateStr: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
            wordCount: words,
            charCount: body.length,
        });
        saveScratchesDb(db);
        showPortalToast(`Saved Post-it "${finalTitle}" to Persistent Bulletin Board!`);
    };

    function initScratchpad() {
        const dashScratch = document.getElementById('dashboard-scratchpad');
        const fullScratch = document.getElementById('full-scratchpad');
        const sqliteBuffer = (window.__SITE_DATABASE && window.__SITE_DATABASE.portal_scratches && window.__SITE_DATABASE.portal_scratches.active_buffer) || '';
        let saved = localStorage.getItem(SCRATCHPAD_KEY);
        // Respect explicit empty string "" when user cleared the board; only seed from SQLite when key is null
        if (saved === null) {
            saved = sqliteBuffer;
            localStorage.setItem(SCRATCHPAD_KEY, saved);
        }

        if (dashScratch && document.activeElement !== dashScratch) dashScratch.value = saved;
        if (fullScratch && document.activeElement !== fullScratch) fullScratch.value = saved;
        updateScratchCounters(saved);
        renderBulletinBoard();

        if (initScratchpad.initialized) return;
        initScratchpad.initialized = true;

        if (dashScratch) dashScratch.setAttribute('autocomplete', 'off');
        if (fullScratch) fullScratch.setAttribute('autocomplete', 'off');

        function syncAndSave(val, source) {
            syncActiveScratchStorageAndMirror(val);
            if (source === 'full') {
                const rebuilt = parseTextIntoBulletinNotes(val);
                localStorage.setItem(BULLETIN_NOTES_KEY, JSON.stringify(rebuilt));
                renderBulletinBoard();
            }

            const dashStatus = document.getElementById('scratch-save-status');
            const fullStatus = document.getElementById('full-scratch-status');
            if (dashStatus) dashStatus.innerHTML = '<i class="fas fa-check text-[9px]"></i> Saved just now';
            if (fullStatus) fullStatus.textContent = 'Live Synced';

            clearTimeout(initScratchpad.statusTimer);
            initScratchpad.statusTimer = setTimeout(() => {
                if (dashStatus) dashStatus.innerHTML = '<i class="fas fa-sync-alt text-[9px]"></i> Live Synced';
                if (fullStatus) fullStatus.textContent = 'Live Synced';
            }, 1800);
        }

        if (dashScratch) {
            ['input', 'keyup', 'paste', 'change'].forEach(evt => {
                dashScratch.addEventListener(evt, (e) => {
                    syncAndSave(e.target.value, 'dash');
                });
            });
        }

        if (fullScratch) {
            ['input', 'keyup', 'paste', 'change'].forEach(evt => {
                fullScratch.addEventListener(evt, (e) => {
                    syncAndSave(e.target.value, 'full');
                });
            });
        }

        const dbSearchInput = document.getElementById('scratch-db-search');
        if (dbSearchInput) {
            dbSearchInput.addEventListener('input', () => {
                renderScratchesDb();
            });
        }
    }

    function getScratchesDb() {
        const stored = localStorage.getItem(SCRATCHES_DB_KEY);
        if (stored !== null) {
            try {
                const parsed = JSON.parse(stored);
                if (Array.isArray(parsed)) return parsed;
            } catch (e) { }
        }
        const sqliteArchive = (window.__SITE_DATABASE && window.__SITE_DATABASE.portal_scratches && Array.isArray(window.__SITE_DATABASE.portal_scratches.archive))
            ? window.__SITE_DATABASE.portal_scratches.archive
            : [];
        if (sqliteArchive.length > 0) {
            localStorage.setItem(SCRATCHES_DB_KEY, JSON.stringify(sqliteArchive));
        }
        return sqliteArchive;
    }

    function saveScratchesDb(entries, skipRender = false) {
        const cleanEntries = Array.isArray(entries) ? entries : [];
        localStorage.setItem(SCRATCHES_DB_KEY, JSON.stringify(cleanEntries));
        if (window.__SITE_DATABASE && window.__SITE_DATABASE.portal_scratches) {
            window.__SITE_DATABASE.portal_scratches.archive = cleanEntries;
        }
        if (window.__PORTAL_DATABASE && window.__PORTAL_DATABASE.portal_scratches) {
            window.__PORTAL_DATABASE.portal_scratches.archive = cleanEntries;
        }
        if (!skipRender) {
            renderScratchesDb();
        } else {
            const countBadge = document.getElementById('scratches-db-count');
            if (countBadge) countBadge.textContent = `${cleanEntries.length} Note${cleanEntries.length === 1 ? '' : 's'}`;
        }
    }

    window.commitScratchToDb = function () {
        const buffer = localStorage.getItem(SCRATCHPAD_KEY) || '';
        if (!buffer.trim()) {
            showPortalToast('Your Home Post-it Board is empty. Jot some notes before saving to the Persistent Bulletin Board.', 'warn');
            return;
        }

        const firstLine = buffer.trim().split('\n')[0].replace(/^#+\s*/, '').slice(0, 40);
        const defaultTitle = firstLine ? `Snapshot: ${firstLine}` : `Scratch Archive ${new Date().toLocaleDateString()}`;
        const titlePrompt = prompt('Enter a label / title for this sticky note snapshot:', defaultTitle);
        if (titlePrompt === null) return;

        const title = titlePrompt.trim() || defaultTitle;
        const words = buffer.trim().split(/\s+/).length;
        const chars = buffer.length;
        const firstNote = getBulletinNotes()[0];
        const color = (firstNote && BULLETIN_COLORS.includes(firstNote.color)) ? firstNote.color : 'yellow';

        const newEntry = {
            id: Date.now() + Math.floor(Math.random() * 100),
            title: title,
            content: buffer,
            color,
            pinned: false,
            timestamp: new Date().toISOString(),
            dateStr: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
            wordCount: words,
            charCount: chars
        };

        const db = getScratchesDb().slice();
        db.unshift(newEntry);
        saveScratchesDb(db);

        const dashStatus = document.getElementById('scratch-save-status');
        const fullStatus = document.getElementById('full-scratch-status');
        if (dashStatus) dashStatus.textContent = 'Saved to Persistent Board!';
        if (fullStatus) fullStatus.textContent = 'Archived to Database!';

        showPortalToast(`Saved "${title}" to Persistent Bulletin Board!`);
    };

    window.loadScratchIntoBuffer = function (entryId) {
        const db = getScratchesDb();
        const entry = db.find(e => e.id === entryId);
        if (!entry) return;

        if (confirm(`Load "${entry.title}" onto your Home Quick Post-it Board?`)) {
            const contentStr = String(entry.content || '');
            let loadedNotes;
            if (/\n{2,}---+\n{2,}/.test(contentStr)) {
                loadedNotes = parseTextIntoBulletinNotes(contentStr);
                syncActiveScratchStorageAndMirror(contentStr);
            } else {
                const chosenColor = BULLETIN_COLORS.includes(entry.color) ? entry.color : 'yellow';
                loadedNotes = [{
                    id: Date.now() + Math.floor(Math.random() * 100),
                    title: entry.title || '',
                    body: contentStr,
                    color: chosenColor,
                    pinned: false,
                    updatedAt: new Date().toISOString(),
                }];
                syncActiveScratchStorageAndMirror(serializeBulletinNotesToText(loadedNotes));
            }
            localStorage.setItem(BULLETIN_NOTES_KEY, JSON.stringify(loadedNotes));
            renderBulletinBoard();
            showPortalToast(`Loaded "${entry.title || 'Sticky Note'}" onto your Home Quick Post-it Board.`);
        }
    };

    window.deleteScratchEntry = function (entryId) {
        if (confirm('Permanently delete this persistent sticky note from the database?')) {
            const db = getScratchesDb().filter(e => e.id !== entryId);
            saveScratchesDb(db);
            showPortalToast('Deleted persistent sticky note.', 'info');
        }
    };

    window.copyScratchEntry = function (entryId) {
        const db = getScratchesDb();
        const entry = db.find(e => e.id === entryId);
        if (!entry) return;
        const textToCopy = [entry.title ? `# ${entry.title}` : '', entry.content || ''].filter(Boolean).join('\n');
        navigator.clipboard.writeText(textToCopy).then(() => {
            showPortalToast(`Copied "${entry.title || 'sticky note'}" to clipboard.`);
        }).catch(() => {
            prompt('Copy content:', textToCopy);
        });
    };

    window.copyScratchBuffer = function () {
        const buffer = localStorage.getItem(SCRATCHPAD_KEY) || '';
        if (!buffer) return alert('Scratchpad buffer is empty.');
        navigator.clipboard.writeText(buffer).then(() => {
            alert('Working scratchpad buffer copied to clipboard.');
        }).catch(() => {
            prompt('Copy buffer:', buffer);
        });
    };

    window.exportScratchesDbJSON = function () {
        const db = getScratchesDb();
        if (db.length === 0) return alert('Persistent sticky notes board is empty. No records to export.');
        const exportData = {
            total_scratches: db.length,
            exported_at: new Date().toISOString(),
            scratches: db
        };
        const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `islam_ebeid_scratches_db_${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
    };

    window.exportPortalTasksJSON = function () {
        const tasks = typeof getStoredTasks === 'function' ? getStoredTasks() : [];
        if (!tasks.length) {
            alert('Your live to-do list is currently empty. No records to export.');
            return;
        }
        const activeCount = tasks.filter(t => !t.done).length;
        const completedCount = tasks.length - activeCount;
        const exportData = {
            exported_at: new Date().toISOString(),
            total_tasks: tasks.length,
            active_count: activeCount,
            completed_count: completedCount,
            tasks: tasks
        };
        const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `islam_ebeid_todos_${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
    };

    window.addPersistentScratchNote = function (color = 'yellow') {
        const chosen = BULLETIN_COLORS.includes(color) ? color : 'yellow';
        const searchInput = document.getElementById('scratch-db-search');
        if (searchInput && searchInput.value) {
            searchInput.value = '';
        }
        const nowIso = new Date().toISOString();
        const newNote = {
            id: Date.now() + Math.floor(Math.random() * 100),
            title: '',
            content: '',
            color: chosen,
            pinned: false,
            timestamp: nowIso,
            dateStr: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
            wordCount: 0,
            charCount: 0,
        };
        const db = getScratchesDb().slice();
        db.unshift(newNote);
        saveScratchesDb(db, false);
        const container = document.getElementById('scratches-db-container');
        if (container) container.scrollTop = 0;
        const cardTextarea = document.querySelector(`.bulletin-sticky-note[data-db-note-id="${newNote.id}"] textarea`);
        if (cardTextarea) cardTextarea.focus();
    };

    window.updatePersistentScratchField = function (entryId, field, value) {
        if (field !== 'title' && field !== 'content') return;
        const db = getScratchesDb().slice();
        const idx = db.findIndex(e => e.id === entryId);
        if (idx === -1) return;
        const strVal = String(value || '');
        const updated = {
            ...db[idx],
            [field]: strVal,
            timestamp: new Date().toISOString(),
            dateStr: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
        };
        const bodyText = String(updated.content || '');
        updated.wordCount = bodyText.trim() ? bodyText.trim().split(/\s+/).length : 0;
        updated.charCount = bodyText.length;
        db[idx] = updated;
        saveScratchesDb(db, true);
    };

    window.setPersistentScratchColor = function (entryId, color) {
        if (!BULLETIN_COLORS.includes(color)) return;
        const db = getScratchesDb().slice();
        const idx = db.findIndex(e => e.id === entryId);
        if (idx === -1) return;
        db[idx] = { ...db[idx], color, timestamp: new Date().toISOString() };
        saveScratchesDb(db, false);
    };

    window.togglePersistentScratchPin = function (entryId) {
        const db = getScratchesDb().slice();
        const idx = db.findIndex(e => e.id === entryId);
        if (idx === -1) return;
        db[idx] = { ...db[idx], pinned: !db[idx].pinned, timestamp: new Date().toISOString() };
        saveScratchesDb(db, false);
    };

    function renderScratchesDb() {
        const container = document.getElementById('scratches-db-container');
        const countBadge = document.getElementById('scratches-db-count');
        if (!container) return;

        const db = getScratchesDb();
        if (countBadge) countBadge.textContent = `${db.length} Note${db.length === 1 ? '' : 's'}`;

        const query = (document.getElementById('scratch-db-search')?.value || '').toLowerCase().trim();
        const filtered = db.filter(e => {
            if (!query) return true;
            return (e.title || '').toLowerCase().includes(query) || (e.content || '').toLowerCase().includes(query);
        }).slice().sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));

        if (filtered.length === 0) {
            container.innerHTML = `
                <div class="col-span-full py-12 px-4 text-center rounded-xl border border-dashed border-slate-700/70 bg-slate-900/40 space-y-2.5">
                    <div class="w-10 h-10 rounded-full bg-sky-500/15 text-sky-400 mx-auto flex items-center justify-center text-base">
                        <i class="fas fa-thumbtack"></i>
                    </div>
                    <p class="text-xs font-semibold text-slate-300">${query ? 'No persistent sticky notes match your search' : 'No persistent sticky notes yet'}</p>
                    <p class="text-[11px] text-slate-400">Save individual Post-it notes from Home (database icon) or click <strong>New Note</strong> above to pin persistent notes here.</p>
                </div>
            `;
            return;
        }

        const dotClasses = {
            yellow: 'bg-yellow-400 border-yellow-700',
            mint: 'bg-emerald-400 border-emerald-700',
            sky: 'bg-sky-400 border-sky-700',
            rose: 'bg-rose-400 border-rose-700',
            lavender: 'bg-purple-400 border-purple-700',
        };

        container.innerHTML = filtered.map((item, idx) => {
            const color = BULLETIN_COLORS.includes(item.color)
                ? item.color
                : BULLETIN_COLORS[Math.abs(Number(item.id) || idx) % BULLETIN_COLORS.length];
            const dateLabel = item.dateStr || (item.timestamp
                ? new Date(item.timestamp).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                : 'Saved');
            const colorDots = BULLETIN_COLORS.map(c => `
                <button type="button" onclick="setPersistentScratchColor(${item.id}, '${c}')"
                    class="w-3 h-3 rounded-full border ${dotClasses[c]} ${c === color ? 'ring-2 ring-slate-900/70 scale-110' : 'opacity-60 hover:opacity-100'} transition"
                    title="Switch to ${c} paper"></button>
            `).join('');

            return `
                <div class="bulletin-sticky-note sticky-${color}" data-db-note-id="${item.id}">
                    <span class="bulletin-pin" aria-hidden="true"></span>
                    <div>
                        <div class="flex items-center justify-between gap-1 mb-1.5">
                            <input type="text" value="${escapeHtml(item.title || '')}"
                                oninput="updatePersistentScratchField(${item.id}, 'title', this.value)"
                                placeholder="Sticky note title..."
                                class="flex-1 min-w-0 text-xs font-extrabold px-1.5 py-0.5 rounded outline-none" />
                            <div class="flex items-center gap-0.5 flex-shrink-0">
                                <button type="button" onclick="togglePersistentScratchPin(${item.id})"
                                    class="w-5 h-5 rounded flex items-center justify-center transition ${item.pinned ? 'bg-slate-900/20 opacity-100' : 'opacity-50 hover:opacity-100'}"
                                    title="${item.pinned ? 'Unpin note' : 'Pin to top'}">
                                    <i class="fas fa-thumbtack text-[10px]"></i>
                                </button>
                                <button type="button" onclick="extractScratchpadToTodos(true, ${item.id})"
                                    class="w-5 h-5 rounded flex items-center justify-center opacity-60 hover:opacity-100 transition"
                                    title="Extract to-dos from this sticky note">
                                    <i class="fas fa-tasks text-[10px]"></i>
                                </button>
                                <button type="button" onclick="loadScratchIntoBuffer(${item.id})"
                                    class="w-5 h-5 rounded flex items-center justify-center opacity-55 hover:opacity-100 transition"
                                    title="Send to Home Quick Board">
                                    <i class="fas fa-upload text-[10px]"></i>
                                </button>
                                <button type="button" onclick="copyScratchEntry(${item.id})"
                                    class="w-5 h-5 rounded flex items-center justify-center opacity-55 hover:opacity-100 transition"
                                    title="Copy note text">
                                    <i class="far fa-copy text-[10px]"></i>
                                </button>
                                <button type="button" onclick="deleteScratchEntry(${item.id})"
                                    class="w-5 h-5 rounded flex items-center justify-center opacity-55 hover:opacity-100 hover:text-rose-700 transition"
                                    title="Delete persistent note">
                                    <i class="fas fa-times text-[11px]"></i>
                                </button>
                            </div>
                        </div>
                        <textarea rows="6"
                            oninput="updatePersistentScratchField(${item.id}, 'content', this.value)"
                            placeholder="Write persistent notes, outlines, or action items..."
                            class="w-full text-xs leading-relaxed px-1.5 py-1 rounded outline-none resize-y font-sans">${escapeHtml(item.content || '')}</textarea>
                    </div>
                    <div class="mt-2 pt-1.5 border-t border-black/10 flex items-center justify-between gap-2">
                        <div class="flex items-center gap-1">${colorDots}</div>
                        <span class="text-[10px] font-mono opacity-65 truncate">${escapeHtml(dateLabel)}</span>
                    </div>
                </div>
            `;
        }).join('');
    }

    window.downloadScratchpad = function() {
        const content = localStorage.getItem(SCRATCHPAD_KEY) || '';
        if (!content) return alert("Scratchpad is empty.");
        
        const blob = new Blob([content], { type: "text/plain" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `scratchpad_backup_${new Date().toISOString().split('T')[0]}.txt`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    };

    window.clearScratchpad = function () {
        if (confirm('Are you sure you want to clear your Post-it Bulletin Board and active scratchpad buffer? (Your saved database snapshots will remain safe)')) {
            localStorage.setItem(BULLETIN_NOTES_KEY, '[]');
            syncActiveScratchStorageAndMirror('');
            const dashScratch = document.getElementById('dashboard-scratchpad');
            const fullScratch = document.getElementById('full-scratchpad');
            if (dashScratch) dashScratch.value = '';
            if (fullScratch) fullScratch.value = '';
            renderBulletinBoard();
            const dashStatus = document.getElementById('scratch-save-status');
            if (dashStatus) dashStatus.innerHTML = '<i class="fas fa-check text-[9px]"></i> Cleared &amp; saved';
        }
    };

    // Task List Logic (Live-merged from SQLite portal_tasks + localStorage)
    let _lastMergedTasksSig = '';

    function getDeletedTaskIds() {
        try {
            const parsed = JSON.parse(localStorage.getItem(DELETED_TASKS_KEY) || '[]');
            return Array.isArray(parsed) ? parsed.map(String) : [];
        } catch (e) {
            return [];
        }
    }

    function recordDeletedTasks(list) {
        if (!Array.isArray(list) || !list.length) return;
        const set = new Set(getDeletedTaskIds());
        list.forEach(t => {
            if (!t) return;
            if (t.task_id) set.add(String(t.task_id));
            if (t.id !== undefined && t.id !== null) set.add(String(t.id));
        });
        localStorage.setItem(DELETED_TASKS_KEY, JSON.stringify(Array.from(set).slice(-500)));
    }

    function normalizeTaskTextForMerge(text) {
        return String(text || '')
            .replace(/\[Inbox:[^\]]*\]/gi, '')
            .replace(/[^a-z0-9\u0600-\u06FF]+/gi, '')
            .toLowerCase()
            .slice(0, 100);
    }

    function normalizeBackendTask(t) {
        const rawText = String((t && (t.text || t.title)) || '').trim();
        const inboxMatch = rawText.match(/\[Inbox:\s*(https?:\/\/[^\]]+)\]/i);
        const cleanText = inboxMatch ? rawText.replace(inboxMatch[0], '').trim() : rawText;
        const tid = t && t.task_id ? String(t.task_id) : '';
        const isInbox = Boolean(inboxMatch) || tid.startsWith('email-') || t.source === 'inbox';
        return {
            ...t,
            text: cleanText || rawText,
            permalink: (t && t.permalink) || (inboxMatch ? inboxMatch[1].trim() : ''),
            source: (t && t.source) || (isInbox ? 'inbox' : 'manual'),
            priority: (t && t.priority) || 'normal',
            done: Boolean(t && t.done),
        };
    }

    function mergeBackendTasksIntoLocal(force = false) {
        const backendList = (window.__PORTAL_DATABASE && Array.isArray(window.__PORTAL_DATABASE.portal_tasks))
            ? window.__PORTAL_DATABASE.portal_tasks
            : ((window.__SITE_DATABASE && Array.isArray(window.__SITE_DATABASE.portal_tasks))
                ? window.__SITE_DATABASE.portal_tasks
                : []);
        if (!backendList.length) return 0;

        const sig = `${backendList.length}:${backendList[backendList.length - 1]?.task_id || backendList[backendList.length - 1]?.id || ''}`;
        if (!force && sig === _lastMergedTasksSig) return 0;
        _lastMergedTasksSig = sig;

        let localTasks = [];
        const stored = localStorage.getItem(TASKS_KEY);
        if (stored !== null) {
            try {
                const parsed = JSON.parse(stored);
                if (Array.isArray(parsed)) localTasks = parsed;
            } catch (e) { }
        }

        const deletedSet = new Set(getDeletedTaskIds());
        const existingIds = new Set();
        const existingNorms = new Set();
        localTasks.forEach(lt => {
            if (!lt) return;
            if (lt.task_id) existingIds.add(String(lt.task_id));
            if (lt.id !== undefined && lt.id !== null) existingIds.add(String(lt.id));
            const n = normalizeTaskTextForMerge(lt.text || lt.title);
            if (n) existingNorms.add(n);
        });

        let added = 0;
        const toPrepend = [];
        for (let i = backendList.length - 1; i >= 0; i--) {
            const rawBt = backendList[i];
            if (!rawBt) continue;
            const bt = normalizeBackendTask(rawBt);
            const tid = bt.task_id ? String(bt.task_id) : '';
            const bid = (bt.id !== undefined && bt.id !== null) ? String(bt.id) : '';
            const norm = normalizeTaskTextForMerge(bt.text);
            if ((tid && deletedSet.has(tid)) || (bid && deletedSet.has(bid))) continue;
            if (typeof isInboxTaskDismissed === 'function' && isInboxTaskDismissed(bt.text)) continue;
            if ((tid && existingIds.has(tid)) || (bid && existingIds.has(bid)) || (norm && existingNorms.has(norm))) continue;
            toPrepend.push(bt);
            if (tid) existingIds.add(tid);
            if (bid) existingIds.add(bid);
            if (norm) existingNorms.add(norm);
            added++;
        }

        if (added > 0 || stored === null) {
            const merged = [...toPrepend, ...localTasks];
            localStorage.setItem(TASKS_KEY, JSON.stringify(merged));
        }
        return added;
    }

    function getStoredTasks() {
        mergeBackendTasksIntoLocal(false);
        const stored = localStorage.getItem(TASKS_KEY);
        if (stored !== null) {
            try {
                const parsed = JSON.parse(stored);
                if (Array.isArray(parsed)) return parsed;
            } catch (e) { }
        }
        const sqliteTasks = (window.__PORTAL_DATABASE && Array.isArray(window.__PORTAL_DATABASE.portal_tasks))
            ? window.__PORTAL_DATABASE.portal_tasks
            : ((window.__SITE_DATABASE && Array.isArray(window.__SITE_DATABASE.portal_tasks))
                ? window.__SITE_DATABASE.portal_tasks
                : []);
        if (sqliteTasks.length > 0) {
            const norm = sqliteTasks.map(normalizeBackendTask);
            localStorage.setItem(TASKS_KEY, JSON.stringify(norm));
            return norm;
        }
        return [];
    }

    function saveTasks(tasks) {
        localStorage.setItem(TASKS_KEY, JSON.stringify(tasks));
        renderTasks();
        try {
            if (_inboxNewsFilter === 'actions' && typeof getCachedInboxBundle === 'function' && typeof renderDashboardInboxNews === 'function') {
                const cachedInbox = getCachedInboxBundle();
                if (cachedInbox) renderDashboardInboxNews(cachedInbox);
            }
        } catch (e) { }
    }

    window.setTaskFilter = function (filter) {
        activeTaskFilter = filter;
        document.querySelectorAll('.task-filter-pill').forEach(btn => {
            if (btn.getAttribute('data-filter') === filter) {
                btn.className = 'task-filter-pill active px-3 py-1 rounded-lg text-xs font-semibold bg-emerald-600 text-white transition';
            } else {
                btn.className = 'task-filter-pill px-3 py-1 rounded-lg text-xs font-semibold bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700 transition';
            }
        });
        renderTasks();
    };

    function renderTasks() {
        const list = document.getElementById('task-list');
        const statsLabel = document.getElementById('task-stats-label');
        try { renderNewsAgenda(getStoredTasks()); } catch (e) { }
        if (!list) return;
        const tasks = getStoredTasks();

        const activeCount = tasks.filter(t => !t.done).length;
        const inboxActive = tasks.filter(t => !t.done && t.source === 'inbox').length;
        if (statsLabel) {
            statsLabel.textContent = `${activeCount} active of ${tasks.length} total tasks${inboxActive ? ` \u2022 ${inboxActive} from inbox` : ''}`;
        }

        const sortedBundle = getSortedTasksByLifeImportance(tasks);
        const orderedTasks = [...sortedBundle.active, ...sortedBundle.done];
        const filtered = orderedTasks.filter(t => {
            if (activeTaskFilter === 'active') return !t.done;
            if (activeTaskFilter === 'completed') return t.done;
            if (activeTaskFilter === 'inbox') return t.source === 'inbox' || (Array.isArray(t.merged_sources) && t.merged_sources.includes('inbox'));
            if (activeTaskFilter === 'remember') return t.source === 'remember' || (Array.isArray(t.merged_sources) && t.merged_sources.includes('remember'));
            if (activeTaskFilter === 'scratchpad') return t.source === 'scratchpad' || (Array.isArray(t.merged_sources) && t.merged_sources.includes('scratchpad'));
            return true;
        });

        if (filtered.length === 0) {
            list.innerHTML = `<li class="p-6 text-center text-xs text-slate-500 rounded-lg bg-slate-800/30">No tasks in this view.</li>`;
            return;
        }

        list.innerHTML = filtered.map(t => {
            let priorityBadge = '';
            if (t.priority === 'milestone') {
                priorityBadge = '<span class="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/30 flex-shrink-0">Milestone 🎯</span>';
            } else if (t.priority === 'high') {
                priorityBadge = '<span class="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-300 border border-rose-500/30 flex-shrink-0">High 🔥</span>';
            }

            const isInbox = t.source === 'inbox';
            const isRemember = t.source === 'remember';
            const isScratch = t.source === 'scratchpad';
            const inboxTitle = isInbox ? `From ${t.sender || t.inbox || 'email'}${t.email_subject ? ` \u2014 ${t.email_subject}` : ''}` : (t.context || '');
            let srcChip = '';
            if (isInbox) {
                srcChip = t.permalink
                    ? `<a href="${escapeHtml(t.permalink)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(inboxTitle)}" class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-sky-500/10 text-sky-300 border border-sky-500/30 hover:bg-sky-500/25 flex-shrink-0 flex items-center gap-1"><i class="fas fa-envelope text-[9px]"></i>Inbox</a>`
                    : `<span title="${escapeHtml(inboxTitle)}" class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-sky-500/10 text-sky-300 border border-sky-500/30 flex-shrink-0 flex items-center gap-1"><i class="fas fa-envelope text-[9px]"></i>Inbox</span>`;
            } else if (isRemember) {
                srcChip = t.permalink
                    ? `<a href="${escapeHtml(t.permalink)}" target="_blank" rel="noopener noreferrer" title="Open saved link" class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/25 flex-shrink-0 flex items-center gap-1"><i class="fas fa-bookmark text-[9px]"></i>Remember</a>`
                    : `<span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/30 flex-shrink-0">Remember</span>`;
            } else if (isScratch) {
                srcChip = `<span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/30 flex-shrink-0 flex items-center gap-1"><i class="fas fa-pen-fancy text-[9px]"></i>Scratchpad</span>`;
            }
            const pillarChip = !t.done && t._lifePillar ? `<span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-slate-900 text-slate-400 border border-slate-700/70 flex-shrink-0" title="Life importance score: ${t._lifeScore}/100">${escapeHtml(t._lifePillar)} · ${t._lifeScore}</span>` : '';
            const inboxChip = pillarChip + srcChip;
            const dueChip = t.done ? '' : renderTaskDueChip(t.due);

            const safeTaskId = escapeHtml(String(t.id));
            const isMergeSel = _taskMergeMode && !t.done && _taskMergeSelectedIds.has(String(t.id));
            const mergeToggle = (_taskMergeMode && !t.done)
                ? `<button type="button" onclick="toggleTaskForMerge('${safeTaskId}')" class="px-1.5 py-0.5 rounded text-[10px] font-bold border transition flex-shrink-0 ${isMergeSel ? 'bg-amber-500 text-slate-950 border-amber-400' : 'bg-slate-900 text-slate-300 border-slate-600 hover:border-amber-400'}">${isMergeSel ? 'Selected' : 'Select'}</button>`
                : '';
            return `
                <li class="flex items-center justify-between p-2.5 rounded-lg ${isMergeSel ? 'bg-amber-500/15 border border-amber-400/60' : 'bg-slate-800/80 border border-slate-700/60'} gap-3 group">
                    ${mergeToggle}
                    <label class="flex items-center gap-2.5 cursor-pointer flex-1 min-w-0" title="${escapeHtml(isInbox ? `${t.text}\n${inboxTitle}` : (t.text || ''))}">
                        <input type="checkbox" ${t.done ? 'checked' : ''} onchange="toggleTask('${safeTaskId}')" 
                            class="rounded border-slate-700 bg-slate-900 text-emerald-600 focus:ring-emerald-500 h-4 w-4">
                        <span class="text-xs text-slate-200 truncate ${t.done ? 'line-through text-slate-500' : ''}">
                            ${escapeHtml(t.text)}
                        </span>
                    </label>
                    <div class="flex items-center gap-2">
                        ${dueChip}
                        ${inboxChip}
                        ${priorityBadge}
                        <button onclick="deleteTask('${safeTaskId}')" class="opacity-0 group-hover:opacity-100 text-slate-500 hover:text-rose-400 text-xs transition">
                            <i class="fas fa-times"></i>
                        </button>
                    </div>
                </li>
            `;
        }).join('');
    }

    window.addTask = function () {
        const input = document.getElementById('new-task-input');
        const prioritySelect = document.getElementById('new-task-priority');
        if (!input || !input.value.trim()) return;
        const tasks = getStoredTasks();
        tasks.push({
            id: Date.now(),
            text: input.value.trim(),
            priority: (prioritySelect ? prioritySelect.value : 'normal'),
            done: false
        });
        saveTasks(tasks);
        input.value = '';
    };

    window.toggleTask = function (id) {
        const tasks = getStoredTasks();
        const task = tasks.find(t => String(t.id) === String(id));
        if (task) {
            task.done = !task.done;
            saveTasks(tasks);
        }
    };

    window.deleteTask = function (id) {
        const all = getStoredTasks();
        const removed = all.filter(t => String(t.id) === String(id));
        // Remember dismissed inbox & backend task IDs so syncs don't resurrect them
        rememberDismissedInboxTasks(removed);
        recordDeletedTasks(removed);
        const tasks = all.filter(t => String(t.id) !== String(id));
        saveTasks(tasks);
    };

    window.clearCompletedTasks = function () {
        const all = getStoredTasks();
        const removed = all.filter(t => t.done);
        rememberDismissedInboxTasks(removed);
        recordDeletedTasks(removed);
        const tasks = all.filter(t => !t.done);
        saveTasks(tasks);
    };

    function renderTaskDueChip(due) {
        if (!due || !/^\d{4}-\d{2}-\d{2}$/.test(String(due))) return '';
        const d = new Date(due + 'T00:00:00');
        if (Number.isNaN(d.getTime())) return '';
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const days = Math.round((d - today) / 86400000);
        const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        let cls = 'bg-slate-700/60 text-slate-300 border border-slate-600/60';
        let text = `Due ${label}`;
        if (days < 0) {
            cls = 'bg-rose-500/15 text-rose-300 border border-rose-500/40';
            text = `Overdue \u00b7 ${label}`;
        } else if (days === 0) {
            cls = 'bg-rose-500/15 text-rose-300 border border-rose-500/40';
            text = 'Due today';
        } else if (days <= 2) {
            cls = 'bg-amber-500/15 text-amber-300 border border-amber-500/40';
            text = days === 1 ? 'Due tomorrow' : `Due ${label}`;
        }
        return `<span class="text-[10px] font-mono px-1.5 py-0.5 rounded flex-shrink-0 ${cls}"><i class="far fa-clock mr-1 text-[9px]"></i>${text}</span>`;
    }

    // -------------------------------------------------------------------------
    // 12. EXPORT & RESET DATA
    // -------------------------------------------------------------------------
    window.downloadBookmarksJSON = function () {
        const allBms = getAllBookmarks();
        const exportData = {
            total_bookmarks: allBms.length,
            exported_at: new Date().toISOString(),
            bookmarks: allBms
        };
        const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `islam_ebeid_bookmarks_portal_${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
    };

    window.exportFullPortalState = function () {
        const allBms = getAllBookmarks();
        const state = {
            _format: 'portal_full_state_v1',
            exported_at: new Date().toISOString(),
            origin: window.location.origin,
            total_bookmarks: allBms.length,
            all_bookmarks: allBms,
            custom_bookmarks: getCustomBookmarks(),
            deleted_ids: getDeletedBookmarkIds(),
            pinned_ids: getPinnedIds(),
            remembered_ids: getRememberedIds(),
            usage_stats: getUsageStats(),
            tasks: JSON.parse(localStorage.getItem(TASKS_KEY) || '[]'),
            scratches: JSON.parse(localStorage.getItem(SCRATCHES_DB_KEY) || '[]'),
            active_scratch: localStorage.getItem(SCRATCHPAD_KEY) || '',
            yellow_pages: typeof getYellowPages === 'function' ? getYellowPages() : [],
            finance_state: typeof window.__getPortalFinanceState === 'function' ? window.__getPortalFinanceState() : null,
            health_state: typeof window.__getPortalHealthState === 'function' ? window.__getPortalHealthState() : null,
        };
        const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `portal_full_state_${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showPortalToast(`Exported Full Portal State (${allBms.length} bookmarks, ${state.pinned_ids.length} pinned, ${state.remembered_ids.length} remembered)`);
    };

    window.triggerImportPortalState = function () {
        const input = document.getElementById('portal-state-import-file');
        if (input) {
            input.value = '';
            input.click();
        }
    };

    window.handleImportPortalStateFile = async function (event) {
        const file = event.target.files?.[0];
        if (!file) return;
        try {
            const payload = JSON.parse(await file.text());

            // 1. Restore browser localStorage state on the current origin
            const baseUrls = new Set(((window.PORTAL_BOOKMARKS && window.PORTAL_BOOKMARKS.bookmarks) || []).map(b => String(b.url || '').trim()));
            const baseIds = new Set(((window.PORTAL_BOOKMARKS && window.PORTAL_BOOKMARKS.bookmarks) || []).map(b => String(b.id)));
            const incomingAll = Array.isArray(payload.all_bookmarks) ? payload.all_bookmarks : (Array.isArray(payload.bookmarks) ? payload.bookmarks : []);
            const incomingCustom = Array.isArray(payload.custom_bookmarks)
                ? payload.custom_bookmarks
                : incomingAll.filter(b => !baseIds.has(String(b.id)) && !baseUrls.has(String(b.url || '').trim()));

            if (incomingCustom.length > 0) saveCustomBookmarks(incomingCustom);
            if (Array.isArray(payload.deleted_ids || payload.deleted)) saveDeletedBookmarkIds(payload.deleted_ids || payload.deleted);
            if (Array.isArray(payload.pinned_ids || payload.pinned)) localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify(payload.pinned_ids || payload.pinned));
            if (Array.isArray(payload.remembered_ids || payload.remember)) saveRememberedIds(payload.remembered_ids || payload.remember);
            if (payload.usage_stats || payload.usage) saveUsageStats(payload.usage_stats || payload.usage);
            if (Array.isArray(payload.tasks)) localStorage.setItem(TASKS_KEY, JSON.stringify(payload.tasks));
            if (Array.isArray(payload.scratches)) localStorage.setItem(SCRATCHES_DB_KEY, JSON.stringify(payload.scratches));
            if (Array.isArray(payload.yellow_pages)) localStorage.setItem(YELLOW_PAGES_KEY, JSON.stringify(payload.yellow_pages));
            if (payload.finance_state && typeof window.__setPortalFinanceState === 'function') {
                window.__setPortalFinanceState(payload.finance_state);
            }
            if (payload.health_state && typeof window.__setPortalHealthState === 'function') {
                window.__setPortalHealthState(payload.health_state);
            }
            if (typeof payload.active_scratch === 'string') {
                localStorage.setItem(SCRATCHPAD_KEY, payload.active_scratch);
                localStorage.setItem(BULLETIN_NOTES_KEY, JSON.stringify(parseTextIntoBulletinNotes(payload.active_scratch)));
            }

            // 2. If running via local portal_server.py, also persist permanently into content.db
            let dbNote = 'browser localStorage restored';
            try {
                const token = await ensurePortalCsrfToken();
                if (token) {
                    const resp = await portalServerPost('/api/portal-state/import', payload);
                    const resData = await resp.json();
                    if (resData.ok && resData.stats) {
                        dbNote = `saved ${resData.stats.total_bookmarks} bookmarks to content.db`;
                    }
                }
            } catch (e) { /* static mode */ }

            renderAll();
            showPortalToast(`Imported Portal State (${dbNote})!`);
        } catch (err) {
            showPortalToast(`Import failed: ${err.message || err}`, 'error');
        }
    };

    window.resetPortalData = function () {
        if (confirm('Warning: This will clear your custom passcode, GitHub PAT, encrypted password vault, custom bookmarks, pinned favorites, tasks, scratches database, secret messages, and logout. Reset now?')) {
            const explicitKeys = [
                PASSCODE_STORAGE_KEY, PASSCODE_VERIFIER_KEY, PORTAL_LOCAL_REENC_PROJ_KEY,
                PINNED_STORAGE_KEY, REMEMBER_STORAGE_KEY, SCRATCHPAD_KEY, BULLETIN_NOTES_KEY, SCRATCHES_DB_KEY, YELLOW_PAGES_KEY,
                TASKS_KEY, MESSAGES_KEY, CUSTOM_BM_KEY, DELETED_BM_KEY, USAGE_STATS_KEY,
                HANDSHAKE_CONFIG_KEY, 'gemini_api_key', 'portal_ai_tags_cache'
            ];
            explicitKeys.forEach(k => localStorage.removeItem(k));
            Object.keys(localStorage).forEach(k => {
                if (k.startsWith('portal_') || k.startsWith('dr_islam_portal_')) {
                    localStorage.removeItem(k);
                }
            });
            logout();
        }
    };

    // -------------------------------------------------------------------------
    // 13. STATS & UPDATE HELPERS
    // -------------------------------------------------------------------------
    function updateStats() {
        const allBms = getAllBookmarks();
        const msgs = getStoredMessages();
        const unreadCount = msgs.filter(m => m.unread).length;
        const stats = getUsageStats();
        const totalClicks = Object.values(stats).reduce((acc, s) => acc + ((s && s.count) || 0), 0);

        const totalBmEl = document.getElementById('stat-total-bookmarks');
        const totalClicksEl = document.getElementById('stat-total-clicks');
        const topFavEl = document.getElementById('stat-top-favorites');
        const unreadEl = document.getElementById('stat-unread-messages');
        const unreadBadge = document.getElementById('unread-badge');
        const navBmCount = document.getElementById('nav-bm-count');

        if (totalBmEl) totalBmEl.textContent = allBms.length;
        if (totalClicksEl) totalClicksEl.textContent = totalClicks;
        if (topFavEl) topFavEl.textContent = '20';
        if (unreadEl) unreadEl.textContent = `${unreadCount} New`;
        if (unreadBadge) {
            unreadBadge.textContent = unreadCount;
            unreadBadge.classList.toggle('hidden', unreadCount === 0);
        }
        if (navBmCount) navBmCount.textContent = allBms.length;
        const bcBmSubCount = document.getElementById('bc-subtab-bm-count');
        if (bcBmSubCount) bcBmSubCount.textContent = allBms.length;
    }

    function escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    // -------------------------------------------------------------------------
    // 13B. MY YELLOW PAGES / PERSONAL BUSINESS CARDS & ADDRESS BOOK
    // -------------------------------------------------------------------------
    const YP_ACCENTS = ['amber', 'sky', 'emerald', 'rose', 'violet', 'slate'];

    function normalizeYpUrl(rawUrl) {
        const val = String(rawUrl || '').trim();
        if (!val) return '';
        if (/^(javascript|data|vbscript):/i.test(val)) return '';
        if (/^https?:\/\//i.test(val)) return val;
        return `https://${val}`;
    }

    function getYellowPages() {
        const raw = localStorage.getItem(YELLOW_PAGES_KEY);
        if (raw !== null) {
            try {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) return parsed;
            } catch (e) { }
        }
        const hydrated = (window.__PORTAL_DATABASE && Array.isArray(window.__PORTAL_DATABASE.portal_yellow_pages))
            ? window.__PORTAL_DATABASE.portal_yellow_pages
            : ((window.__SITE_DATABASE && Array.isArray(window.__SITE_DATABASE.portal_yellow_pages))
                ? window.__SITE_DATABASE.portal_yellow_pages
                : []);
        if (hydrated.length > 0) {
            localStorage.setItem(YELLOW_PAGES_KEY, JSON.stringify(hydrated));
        }
        return hydrated;
    }

    function saveYellowPages(entries) {
        const clean = Array.isArray(entries) ? entries : [];
        localStorage.setItem(YELLOW_PAGES_KEY, JSON.stringify(clean));
        if (window.__SITE_DATABASE) window.__SITE_DATABASE.portal_yellow_pages = clean;
        if (window.__PORTAL_DATABASE) window.__PORTAL_DATABASE.portal_yellow_pages = clean;
        renderYellowPages();
    }

    function initYellowPages() {
        const searchEl = document.getElementById('yp-search-input');
        const sortEl = document.getElementById('yp-sort-select');
        if (!initYellowPages.initialized) {
            initYellowPages.initialized = true;
            if (searchEl) {
                searchEl.addEventListener('input', () => renderYellowPages());
            }
            if (sortEl) {
                sortEl.addEventListener('change', () => renderYellowPages());
            }
        }
        renderYellowPages();
    }

    function updateYellowPagesFilterButtons() {
        document.querySelectorAll('#yp-type-pills .yp-type-pill').forEach(btn => {
            const active = btn.getAttribute('data-yp-type') === activeYpTypeFilter;
            btn.className = active
                ? 'yp-type-pill px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-500 text-slate-950 transition'
                : 'yp-type-pill px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700 transition';
        });
    }

    function renderYellowPagesCategoryPills(allEntries) {
        const container = document.getElementById('yp-category-pills');
        if (!container) return;
        const counts = new Map();
        allEntries.forEach(item => {
            const cat = (item.category || 'Other').trim() || 'Other';
            counts.set(cat, (counts.get(cat) || 0) + 1);
        });
        const sortedCats = Array.from(counts.keys()).sort((a, b) => a.localeCompare(b));
        if (activeYpCategoryFilter !== 'all' && !counts.has(activeYpCategoryFilter)) {
            activeYpCategoryFilter = 'all';
        }
        const pills = [
            `<button type="button" onclick="setYellowPageCategoryFilter('all')" class="px-2.5 py-1 rounded-full text-[11px] font-semibold transition ${activeYpCategoryFilter === 'all' ? 'bg-sky-600 text-white' : 'bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700'}">All Categories (${allEntries.length})</button>`
        ];
        sortedCats.forEach(cat => {
            const active = activeYpCategoryFilter === cat;
            pills.push(
                `<button type="button" data-yp-cat="${escapeHtml(cat)}" onclick="setYellowPageCategoryFilter(this.getAttribute('data-yp-cat'))" class="px-2.5 py-1 rounded-full text-[11px] font-semibold transition ${active ? 'bg-sky-600 text-white' : 'bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700'}">${escapeHtml(cat)} <span class="opacity-70">(${counts.get(cat)})</span></button>`
            );
        });
        container.innerHTML = pills.join('');
    }

    function renderYellowPages() {
        const allEntries = getYellowPages();
        const navBadge = document.getElementById('nav-yp-count');
        const totalBadge = document.getElementById('yp-total-badge');
        if (navBadge) navBadge.textContent = String(allEntries.length);
        if (totalBadge) totalBadge.textContent = `${allEntries.length} Card${allEntries.length === 1 ? '' : 's'}`;

        updateYellowPagesFilterButtons();
        renderYellowPagesCategoryPills(allEntries);

        const grid = document.getElementById('yp-cards-grid');
        if (!grid) return;

        const query = (document.getElementById('yp-search-input')?.value || '').toLowerCase().trim();
        const sortBy = document.getElementById('yp-sort-select')?.value || 'favorites';

        const filtered = allEntries.filter(item => {
            if (activeYpTypeFilter === 'favorites' && !item.favorite) return false;
            if ((activeYpTypeFilter === 'service' || activeYpTypeFilter === 'person') && (item.type || 'service') !== activeYpTypeFilter) return false;
            const cat = (item.category || 'Other').trim() || 'Other';
            if (activeYpCategoryFilter !== 'all' && cat !== activeYpCategoryFilter) return false;
            if (!query) return true;
            const hay = `${item.name || ''} ${item.role || ''} ${item.company || ''} ${cat} ${item.phone || ''} ${item.email || ''} ${item.address || ''} ${item.website || ''} ${item.hours || ''} ${item.tags || ''} ${item.notes || ''}`.toLowerCase();
            return query.split(/\s+/).filter(Boolean).every(t => hay.includes(t));
        }).slice();

        filtered.sort((a, b) => {
            if (sortBy === 'alpha') {
                return (a.name || '').localeCompare(b.name || '');
            }
            if (sortBy === 'category') {
                const cmp = (a.category || 'Other').localeCompare(b.category || 'Other');
                return cmp !== 0 ? cmp : (a.name || '').localeCompare(b.name || '');
            }
            if (sortBy === 'newest') {
                return String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''));
            }
            // Default: Favorites first, then newest updated
            const favDiff = (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0);
            if (favDiff !== 0) return favDiff;
            return String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''));
        });

        if (filtered.length === 0) {
            grid.innerHTML = `
                <div class="col-span-full py-12 px-4 text-center rounded-2xl border border-dashed border-slate-700/80 bg-slate-900/50 space-y-2.5">
                    <div class="w-11 h-11 rounded-full bg-amber-500/15 text-amber-400 mx-auto flex items-center justify-center text-lg">
                        <i class="fas fa-address-book"></i>
                    </div>
                    <p class="text-sm font-semibold text-slate-200">${allEntries.length === 0 ? 'Your Yellow Pages directory is empty' : 'No cards match your current search or filters'}</p>
                    <p class="text-xs text-slate-400 max-w-md mx-auto">Add trusted local businesses, doctors, mechanics, colleagues, or friends above so their info stays one click away.</p>
                </div>
            `;
            return;
        }

        const badgeStyles = {
            amber: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
            sky: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
            emerald: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
            rose: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
            violet: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
            slate: 'bg-slate-700/60 text-slate-200 border-slate-600/60',
        };

        grid.innerHTML = filtered.map(item => {
            const accent = YP_ACCENTS.includes(item.accent) ? item.accent : 'amber';
            const isPerson = item.type === 'person';
            const initials = String(item.name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0] || '').join('').toUpperCase() || '?';
            const websiteHref = normalizeYpUrl(item.website);
            const mapsHref = item.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(item.address)}` : '';
            const tagsList = String(item.tags || '').split(',').map(t => t.trim()).filter(Boolean).slice(0, 6);
            const subline = [item.role, item.company].filter(Boolean).join(' \u2022 ');

            return `
                <article class="yp-business-card yp-accent-${accent} p-4 flex flex-col justify-between gap-3" data-yp-id="${item.id}">
                    <div class="space-y-3">
                        <div class="flex items-start justify-between gap-2.5">
                            <div class="flex items-start gap-3 min-w-0">
                                <div class="w-10 h-10 rounded-xl border ${badgeStyles[accent]} flex items-center justify-center font-bold text-xs flex-shrink-0">
                                    ${isPerson ? escapeHtml(initials) : '<i class="fas fa-store text-sm"></i>'}
                                </div>
                                <div class="min-w-0">
                                    <h4 class="text-sm font-bold text-white leading-snug break-words">${escapeHtml(item.name || 'Unnamed Entry')}</h4>
                                    ${subline ? `<p class="text-xs text-slate-300 mt-0.5 break-words">${escapeHtml(subline)}</p>` : ''}
                                    <div class="flex flex-wrap items-center gap-1.5 mt-1.5">
                                        <span class="text-[10px] px-2 py-0.5 rounded-full border ${badgeStyles[accent]} font-semibold">${escapeHtml(item.category || 'Other')}</span>
                                        <span class="text-[10px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700">${isPerson ? 'Person' : 'Service'}</span>
                                    </div>
                                </div>
                            </div>
                            <button type="button" onclick="toggleYellowPageFavorite(${item.id})" class="p-1.5 rounded-lg hover:bg-slate-800 transition flex-shrink-0 ${item.favorite ? 'text-amber-400' : 'text-slate-500 hover:text-amber-300'}" title="${item.favorite ? 'Unpin Favorite' : 'Pin as Favorite'}">
                                <i class="${item.favorite ? 'fas' : 'far'} fa-star text-sm"></i>
                            </button>
                        </div>

                        <div class="space-y-1.5 text-xs text-slate-300">
                            ${item.phone ? `
                                <div class="flex items-center justify-between gap-2 group">
                                    <a href="tel:${escapeHtml(item.phone.replace(/[^+\d]/g, ''))}" class="flex items-center gap-2 hover:text-amber-300 transition truncate">
                                        <i class="fas fa-phone text-amber-400/80 w-3.5 text-center flex-shrink-0"></i>
                                        <span class="font-mono truncate">${escapeHtml(item.phone)}</span>
                                    </a>
                                    <button type="button" onclick="copyYellowPageField(${item.id}, 'phone')" class="opacity-60 hover:opacity-100 text-slate-400 hover:text-white p-1 rounded" title="Copy phone"><i class="far fa-copy text-[11px]"></i></button>
                                </div>
                            ` : ''}
                            ${item.email ? `
                                <div class="flex items-center justify-between gap-2 group">
                                    <a href="mailto:${escapeHtml(item.email)}" class="flex items-center gap-2 hover:text-sky-300 transition truncate">
                                        <i class="fas fa-envelope text-sky-400/80 w-3.5 text-center flex-shrink-0"></i>
                                        <span class="truncate">${escapeHtml(item.email)}</span>
                                    </a>
                                    <button type="button" onclick="copyYellowPageField(${item.id}, 'email')" class="opacity-60 hover:opacity-100 text-slate-400 hover:text-white p-1 rounded" title="Copy email"><i class="far fa-copy text-[11px]"></i></button>
                                </div>
                            ` : ''}
                            ${websiteHref ? `
                                <div class="flex items-center justify-between gap-2">
                                    <a href="${escapeHtml(websiteHref)}" target="_blank" rel="noopener noreferrer" class="flex items-center gap-2 hover:text-emerald-300 transition truncate">
                                        <i class="fas fa-globe text-emerald-400/80 w-3.5 text-center flex-shrink-0"></i>
                                        <span class="truncate">${escapeHtml(item.website)}</span>
                                    </a>
                                </div>
                            ` : ''}
                            ${item.address ? `
                                <div class="flex items-start justify-between gap-2">
                                    <a href="${escapeHtml(mapsHref)}" target="_blank" rel="noopener noreferrer" class="flex items-start gap-2 hover:text-rose-300 transition break-words">
                                        <i class="fas fa-map-marker-alt text-rose-400/80 w-3.5 text-center mt-0.5 flex-shrink-0"></i>
                                        <span>${escapeHtml(item.address)}</span>
                                    </a>
                                    <button type="button" onclick="copyYellowPageField(${item.id}, 'address')" class="opacity-60 hover:opacity-100 text-slate-400 hover:text-white p-1 rounded flex-shrink-0" title="Copy address"><i class="far fa-copy text-[11px]"></i></button>
                                </div>
                            ` : ''}
                            ${item.hours ? `
                                <div class="flex items-center gap-2 text-slate-400">
                                    <i class="far fa-clock w-3.5 text-center flex-shrink-0"></i>
                                    <span class="truncate">${escapeHtml(item.hours)}</span>
                                </div>
                            ` : ''}
                        </div>

                        ${tagsList.length ? `
                            <div class="flex flex-wrap gap-1 pt-0.5">
                                ${tagsList.map(t => `<span class="text-[10px] px-2 py-0.5 rounded bg-slate-800/90 text-slate-300 border border-slate-700/80">#${escapeHtml(t)}</span>`).join('')}
                            </div>
                        ` : ''}

                        ${item.notes ? `
                            <div class="text-[11px] text-slate-300 bg-slate-900/80 border border-slate-800 rounded-xl p-2.5 whitespace-pre-wrap max-h-24 overflow-y-auto leading-relaxed">${escapeHtml(item.notes)}</div>
                        ` : ''}
                    </div>

                    <div class="pt-2.5 border-t border-slate-800 flex items-center justify-between gap-2 text-[11px]">
                        <div class="flex items-center gap-1.5">
                            <button type="button" onclick="copyYellowPageCard(${item.id})" class="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 transition flex items-center gap-1" title="Copy full contact details">
                                <i class="far fa-copy"></i> <span>Copy</span>
                            </button>
                            <button type="button" onclick="exportSingleYellowPageVCF(${item.id})" class="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-slate-700 transition flex items-center gap-1" title="Export vCard (.vcf)">
                                <i class="fas fa-id-card"></i> <span>vCard</span>
                            </button>
                        </div>
                        <div class="flex items-center gap-1.5">
                            <button type="button" onclick="editYellowPageCard(${item.id})" class="px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/30 text-sky-300 border border-sky-500/30 font-semibold transition flex items-center gap-1">
                                <i class="fas fa-edit"></i> <span>Edit</span>
                            </button>
                            <button type="button" onclick="deleteYellowPageCard(${item.id})" class="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 border border-slate-700 transition" title="Delete card">
                                <i class="fas fa-trash-alt"></i>
                            </button>
                        </div>
                    </div>
                </article>
            `;
        }).join('');
    }
    window.renderYellowPages = renderYellowPages;

    window.toggleYellowPagesEditor = function (forceOpen) {
        const form = document.getElementById('yp-card-form');
        const chevron = document.getElementById('yp-editor-chevron');
        const panel = document.getElementById('yp-editor-panel');
        if (!form) return;
        const shouldShow = typeof forceOpen === 'boolean' ? forceOpen : form.classList.contains('hidden');
        if (shouldShow) {
            form.classList.remove('hidden');
            if (chevron) { chevron.classList.remove('fa-chevron-down'); chevron.classList.add('fa-chevron-up'); }
            if (forceOpen === true) {
                if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
                const nameEl = document.getElementById('yp-name');
                if (nameEl) setTimeout(() => nameEl.focus(), 120);
            }
        } else {
            form.classList.add('hidden');
            if (chevron) { chevron.classList.remove('fa-chevron-up'); chevron.classList.add('fa-chevron-down'); }
        }
    };

    window.toggleYellowPageQuickPaste = function () {
        const box = document.getElementById('yp-quick-paste-box');
        if (!box) return;
        box.classList.toggle('hidden');
        if (!box.classList.contains('hidden')) {
            const inp = document.getElementById('yp-quick-paste-input');
            if (inp) inp.focus();
        }
    };

    window.parseYellowPageQuickPaste = async function () {
        const raw = (document.getElementById('yp-quick-paste-input')?.value || '').trim();
        if (!raw) {
            showPortalToast('Paste a signature, card text, or business details first.', 'warn');
            return;
        }
        toggleYellowPagesEditor(true);
        const btn = document.getElementById('yp-quick-paste-btn');
        const origHtml = btn ? btn.innerHTML : '';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> <span>Parsing...</span>';
        }
        let parsed = null;
        try {
            const apiKey = (localStorage.getItem('gemini_api_key') || '').trim();
            if (apiKey && typeof callGeminiJson === 'function') {
                try {
                    const prompt = `Extract contact/business card details from this text. Choose the best matching category from: "Home & Auto", "Health & Medical", "Financial & Legal", "Food & Local", "Academic & Work", "Personal & Family", "Tech & Services", "Other".
Return ONLY JSON: {"type":"service|person","name":"","role":"","company":"","category":"","phone":"","email":"","website":"","address":"","hours":"","tags":"","notes":""}

TEXT:
${raw.slice(0, 3000)}`;
                    parsed = await callGeminiJson(apiKey, prompt, _stickyWorkingFlashModel || 'gemini-3.8-flash', null, { timeoutMs: 20000, maxOutputTokens: 1024 });
                } catch (e) {
                    console.warn('[Yellow Pages Quick Paste] Gemini fallback:', e);
                }
            }
            if (!parsed || typeof parsed !== 'object' || !parsed.name) {
                const emailMatch = raw.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
                const urlMatch = raw.match(/(?:https?:\/\/|www\.)[^\s,|<>]+/i);
                const phoneMatch = raw.match(/(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/);
                const lines = raw.split(/\r?\n|\s+\|\s+/).map(s => s.trim()).filter(Boolean);
                parsed = {
                    type: /\b(Dr\.|Mr\.|Ms\.|Mrs\.|Prof\.)/i.test(lines[0] || '') ? 'person' : 'service',
                    name: (lines[0] || '').slice(0, 80),
                    role: lines.length > 1 && lines[1].length <= 60 ? lines[1] : '',
                    phone: phoneMatch ? phoneMatch[0] : '',
                    email: emailMatch ? emailMatch[0] : '',
                    website: urlMatch ? urlMatch[0] : '',
                    notes: raw,
                };
            }
            const setVal = (id, v) => { const el = document.getElementById(id); if (el && v) el.value = String(v).trim(); };
            if (parsed.type === 'person' || parsed.type === 'service') setVal('yp-type', parsed.type);
            setVal('yp-name', parsed.name);
            setVal('yp-role', parsed.role);
            setVal('yp-company', parsed.company);
            if (parsed.category) {
                const catEl = document.getElementById('yp-category');
                if (catEl && Array.from(catEl.options).some(o => o.value === parsed.category)) {
                    catEl.value = parsed.category;
                }
            }
            setVal('yp-phone', parsed.phone);
            setVal('yp-email', parsed.email);
            setVal('yp-website', parsed.website);
            setVal('yp-address', parsed.address);
            setVal('yp-hours', parsed.hours);
            setVal('yp-tags', parsed.tags);
            setVal('yp-notes', parsed.notes);
            showPortalToast('Populated card fields! Review details and click Save to Yellow Pages.');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = origHtml;
            }
        }
    };

    window.resetYellowPageForm = function () {
        const form = document.getElementById('yp-card-form');
        if (form) form.reset();
        const editIdEl = document.getElementById('yp-edit-id');
        if (editIdEl) editIdEl.value = '';
        const heading = document.getElementById('yp-editor-heading');
        if (heading) heading.textContent = 'Add Business Card / Contact';
        const submitBtn = document.getElementById('yp-submit-btn');
        if (submitBtn) submitBtn.innerHTML = '<i class="fas fa-save"></i> <span>Save to Yellow Pages</span>';
        const cancelBtn = document.getElementById('yp-cancel-edit-btn');
        if (cancelBtn) cancelBtn.classList.add('hidden');
    };

    window.saveYellowPageCardFromForm = function (event) {
        if (event) event.preventDefault();
        const name = (document.getElementById('yp-name')?.value || '').trim();
        if (!name) {
            showPortalToast('Please enter a Name or Business before saving.', 'warn');
            document.getElementById('yp-name')?.focus();
            return;
        }
        const editIdRaw = (document.getElementById('yp-edit-id')?.value || '').trim();
        const nowIso = new Date().toISOString();
        const payload = {
            type: document.getElementById('yp-type')?.value === 'person' ? 'person' : 'service',
            name,
            role: (document.getElementById('yp-role')?.value || '').trim(),
            company: (document.getElementById('yp-company')?.value || '').trim(),
            category: document.getElementById('yp-category')?.value || 'Other',
            phone: (document.getElementById('yp-phone')?.value || '').trim(),
            email: (document.getElementById('yp-email')?.value || '').trim(),
            website: (document.getElementById('yp-website')?.value || '').trim(),
            address: (document.getElementById('yp-address')?.value || '').trim(),
            hours: (document.getElementById('yp-hours')?.value || '').trim(),
            tags: (document.getElementById('yp-tags')?.value || '').trim(),
            accent: YP_ACCENTS.includes(document.getElementById('yp-accent')?.value) ? document.getElementById('yp-accent').value : 'amber',
            notes: (document.getElementById('yp-notes')?.value || '').trim(),
            favorite: Boolean(document.getElementById('yp-favorite')?.checked),
            updatedAt: nowIso,
        };

        const db = getYellowPages().slice();
        if (editIdRaw) {
            const idx = db.findIndex(e => String(e.id) === editIdRaw);
            if (idx !== -1) {
                db[idx] = { ...db[idx], ...payload };
                saveYellowPages(db);
                resetYellowPageForm();
                showPortalToast(`Updated "${name}" in My Yellow Pages.`);
                return;
            }
        }
        db.unshift({
            id: Date.now() + Math.floor(Math.random() * 100),
            ...payload,
            createdAt: nowIso,
        });
        saveYellowPages(db);
        resetYellowPageForm();
        showPortalToast(`Saved "${name}" to My Yellow Pages!`);
    };

    window.editYellowPageCard = function (entryId) {
        const entry = getYellowPages().find(e => e.id === entryId);
        if (!entry) return;
        toggleYellowPagesEditor(true);
        const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v || ''; };
        setVal('yp-edit-id', String(entry.id));
        setVal('yp-type', entry.type === 'person' ? 'person' : 'service');
        setVal('yp-name', entry.name);
        setVal('yp-role', entry.role);
        setVal('yp-company', entry.company);
        setVal('yp-category', entry.category || 'Other');
        setVal('yp-phone', entry.phone);
        setVal('yp-email', entry.email);
        setVal('yp-website', entry.website);
        setVal('yp-address', entry.address);
        setVal('yp-hours', entry.hours);
        setVal('yp-tags', entry.tags);
        setVal('yp-accent', YP_ACCENTS.includes(entry.accent) ? entry.accent : 'amber');
        setVal('yp-notes', entry.notes);
        const favEl = document.getElementById('yp-favorite');
        if (favEl) favEl.checked = Boolean(entry.favorite);
        const heading = document.getElementById('yp-editor-heading');
        if (heading) heading.textContent = `Edit Card: ${entry.name}`;
        const submitBtn = document.getElementById('yp-submit-btn');
        if (submitBtn) submitBtn.innerHTML = '<i class="fas fa-save"></i> <span>Update Card</span>';
        const cancelBtn = document.getElementById('yp-cancel-edit-btn');
        if (cancelBtn) cancelBtn.classList.remove('hidden');
    };

    window.deleteYellowPageCard = function (entryId) {
        const entry = getYellowPages().find(e => e.id === entryId);
        if (!entry) return;
        if (confirm(`Remove "${entry.name}" from My Yellow Pages?`)) {
            const db = getYellowPages().filter(e => e.id !== entryId);
            saveYellowPages(db);
            const editIdEl = document.getElementById('yp-edit-id');
            if (editIdEl && editIdEl.value === String(entryId)) resetYellowPageForm();
            showPortalToast(`Removed "${entry.name}" from My Yellow Pages.`, 'info');
        }
    };

    window.toggleYellowPageFavorite = function (entryId) {
        const db = getYellowPages().slice();
        const idx = db.findIndex(e => e.id === entryId);
        if (idx === -1) return;
        db[idx] = { ...db[idx], favorite: !db[idx].favorite, updatedAt: new Date().toISOString() };
        saveYellowPages(db);
    };

    window.setYellowPageTypeFilter = function (type) {
        activeYpTypeFilter = type || 'all';
        renderYellowPages();
    };

    window.setYellowPageCategoryFilter = function (cat) {
        activeYpCategoryFilter = cat || 'all';
        renderYellowPages();
    };

    window.copyYellowPageField = function (entryId, field) {
        const entry = getYellowPages().find(e => e.id === entryId);
        const val = entry && entry[field];
        if (!val) return;
        navigator.clipboard.writeText(String(val)).then(() => {
            showPortalToast(`Copied ${field} for "${entry.name}" to clipboard.`);
        }).catch(() => prompt(`Copy ${field}:`, String(val)));
    };

    window.copyYellowPageCard = function (entryId) {
        const entry = getYellowPages().find(e => e.id === entryId);
        if (!entry) return;
        const lines = [
            entry.name,
            [entry.role, entry.company].filter(Boolean).join(' - '),
            entry.category ? `Category: ${entry.category}` : '',
            entry.phone ? `Phone: ${entry.phone}` : '',
            entry.email ? `Email: ${entry.email}` : '',
            entry.website ? `Web: ${entry.website}` : '',
            entry.address ? `Address: ${entry.address}` : '',
            entry.hours ? `Hours: ${entry.hours}` : '',
            entry.notes ? `Notes: ${entry.notes}` : '',
        ].filter(Boolean).join('\n');
        navigator.clipboard.writeText(lines).then(() => {
            showPortalToast(`Copied "${entry.name}" card to clipboard.`);
        }).catch(() => prompt('Copy contact card:', lines));
    };

    function buildVCardString(entries) {
        return entries.map(e => {
            const esc = s => String(s || '').replace(/\r?\n/g, '\\n').replace(/;/g, '\\;').replace(/,/g, '\\,');
            const lines = [
                'BEGIN:VCARD',
                'VERSION:3.0',
                `FN:${esc(e.name)}`,
            ];
            if (e.company) lines.push(`ORG:${esc(e.company)}`);
            if (e.role) lines.push(`TITLE:${esc(e.role)}`);
            if (e.phone) lines.push(`TEL;TYPE=CELL:${String(e.phone).trim()}`);
            if (e.email) lines.push(`EMAIL;TYPE=INTERNET:${String(e.email).trim()}`);
            if (e.website) lines.push(`URL:${normalizeYpUrl(e.website)}`);
            if (e.address) lines.push(`ADR;TYPE=WORK:;;${esc(e.address)};;;;`);
            if (e.category) lines.push(`CATEGORIES:${esc(e.category)}`);
            if (e.notes) lines.push(`NOTE:${esc(e.notes)}`);
            lines.push('END:VCARD');
            return lines.join('\r\n');
        }).join('\r\n');
    }

    window.exportSingleYellowPageVCF = function (entryId) {
        const entry = getYellowPages().find(e => e.id === entryId);
        if (!entry) return;
        const vcf = buildVCardString([entry]);
        const blob = new Blob([vcf], { type: 'text/vcard;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${String(entry.name || 'contact').replace(/[^a-z0-9_-]+/gi, '_').toLowerCase()}.vcf`;
        a.click();
        URL.revokeObjectURL(url);
    };

    window.exportYellowPagesVCF = function () {
        const db = getYellowPages();
        if (db.length === 0) {
            showPortalToast('Your Yellow Pages directory is empty.', 'warn');
            return;
        }
        const vcf = buildVCardString(db);
        const blob = new Blob([vcf], { type: 'text/vcard;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `my_yellow_pages_${new Date().toISOString().slice(0, 10)}.vcf`;
        a.click();
        URL.revokeObjectURL(url);
        showPortalToast(`Exported ${db.length} contact${db.length === 1 ? '' : 's'} to vCard (.vcf)!`);
    };

    window.exportYellowPagesJSON = function () {
        const db = getYellowPages();
        if (db.length === 0) {
            showPortalToast('Your Yellow Pages directory is empty.', 'warn');
            return;
        }
        const payload = {
            _format: 'portal_yellow_pages_v1',
            total_cards: db.length,
            exported_at: new Date().toISOString(),
            cards: db,
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `my_yellow_pages_${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
        showPortalToast(`Exported ${db.length} Yellow Pages card${db.length === 1 ? '' : 's'} to JSON.`);
    };

    window.triggerImportYellowPages = function () {
        const input = document.getElementById('yp-import-file');
        if (input) {
            input.value = '';
            input.click();
        }
    };

    window.handleImportYellowPagesFile = async function (event) {
        const file = event.target.files?.[0];
        if (!file) return;
        try {
            const payload = JSON.parse(await file.text());
            const incoming = Array.isArray(payload) ? payload : (Array.isArray(payload.cards) ? payload.cards : []);
            if (!incoming.length) {
                showPortalToast('No Yellow Pages cards found in JSON file.', 'warn');
                return;
            }
            const existing = getYellowPages().slice();
            const seen = new Set(existing.map(e => `${String(e.name || '').toLowerCase()}|${String(e.phone || '').toLowerCase()}|${String(e.email || '').toLowerCase()}`));
            let added = 0;
            incoming.forEach((c, idx) => {
                if (!c || !c.name) return;
                const key = `${String(c.name || '').toLowerCase()}|${String(c.phone || '').toLowerCase()}|${String(c.email || '').toLowerCase()}`;
                if (seen.has(key)) return;
                seen.add(key);
                existing.push({
                    id: Number(c.id) || (Date.now() + idx + 10),
                    type: c.type === 'person' ? 'person' : 'service',
                    name: String(c.name || '').trim(),
                    role: String(c.role || '').trim(),
                    company: String(c.company || '').trim(),
                    category: String(c.category || 'Other').trim(),
                    phone: String(c.phone || '').trim(),
                    email: String(c.email || '').trim(),
                    website: String(c.website || '').trim(),
                    address: String(c.address || '').trim(),
                    hours: String(c.hours || '').trim(),
                    tags: String(c.tags || '').trim(),
                    accent: YP_ACCENTS.includes(c.accent) ? c.accent : 'amber',
                    notes: String(c.notes || '').trim(),
                    favorite: Boolean(c.favorite),
                    createdAt: c.createdAt || new Date().toISOString(),
                    updatedAt: c.updatedAt || new Date().toISOString(),
                });
                added++;
            });
            saveYellowPages(existing);
            showPortalToast(`Imported ${added} new Yellow Pages card${added === 1 ? '' : 's'}!`);
        } catch (err) {
            showPortalToast(`Failed to import JSON: ${err.message || err}`, 'error');
        }
    };

    function renderAll() {
        renderDashboardRemember();
        renderDashboardFavorites();
        initRememberDragAndDrop();
        renderSubfolderChips();
        renderBookmarks();
        renderInbox();
        renderTasks();
        initScratchpad();
        renderScratchesDb();
        initYellowPages();
        initGeminiSettings();
        initAuthGatewaySettings();
        initGithubPublishSettings();
        initHandshakeSettings();
        updateStats();
        if (typeof window.__initPortalProjectsHub === 'function') {
            window.__initPortalProjectsHub();
        }
        if (typeof window.__initDashboardIntelWidgets === 'function') {
            window.__initDashboardIntelWidgets();
        }
        if (!_dropMsgsAutoSynced && typeof syncPrivateDropMessages === 'function' && getAuthGatewayUrl() && getStoredSessionToken()) {
            _dropMsgsAutoSynced = true;
            syncPrivateDropMessages(true);
        }
    }

    // -------------------------------------------------------------------------
    // 14. INITIALIZATION
    // -------------------------------------------------------------------------
    document.addEventListener('DOMContentLoaded', async () => {
        if (!isLocalhostRuntime()) {
            try { localStorage.removeItem(AUTH_SESSION_KEY); } catch (e) { }
        }
        initAuth();
        startClock();
        initTabs();
        initCategoryPills();
        initSearch();
        initAddBookmarkForm();
        initSecretDispatchForm();
        initRememberDragAndDrop();
        initPasswordVault();

        const gwUrl = getAuthGatewayUrl();
        const sessionTok = getStoredSessionToken();
        if (gwUrl && sessionTok && portalSessionPasscode) {
            const statusEl = document.getElementById('login-status');
            const statusText = document.getElementById('login-status-text');
            if (statusEl) statusEl.classList.remove('hidden');
            if (statusText) statusText.textContent = 'Restoring authenticated 2FA session...';
            try {
                const res = await gatewayPost({ action: 'fetch_bundle', sessionToken: sessionTok });
                if (res && res.ok && res.bundle) {
                    const decrypted = await decryptPrivateBundleEnvelope(res.bundle, portalSessionPasscode);
                    if (decrypted) {
                        hydrateDecryptedPortalBundle(decrypted);
                        if (res.expiresAt) setStoredSessionToken(sessionTok, res.expiresAt);
                        await unlockSqliteVault(portalSessionPasscode);
                        if (typeof window.__initPortalProjectsHub === 'function') {
                            await window.__initPortalProjectsHub();
                        }
                        revealPortalWorkspace();
                        return;
                    }
                }
            } catch (err) {
                console.warn('[Portal 2FA] Failed to restore session:', err);
            } finally {
                if (statusEl) statusEl.classList.add('hidden');
            }
            logout();
            return;
        }

        if (isLocalhostRuntime() && sessionStorage.getItem(AUTH_SESSION_KEY) === 'authenticated' && portalSessionPasscode) {
            localDevOfflineMode = true;
            await loadLocalDevDataScripts();
            if (!unlockedVaultSecrets.master_passcode) {
                await unlockSqliteVault(portalSessionPasscode);
            }
            if (typeof window.__initPortalProjectsHub === 'function') {
                await window.__initPortalProjectsHub();
            }
            if (!portalProjectsState.liveMode && !getPlaintextProjectsBundle() && getEncryptedProjectsBlob() && !portalProjectsState.unlocked) {
                logout();
                return;
            }
            revealPortalWorkspace();
        }
    });

    // -------------------------------------------------------------------------
    // 15. AI SEMANTIC SEARCH & SETTINGS CONFIGURATION
    // -------------------------------------------------------------------------
    function initGeminiSettings() {
        const keyInput = document.getElementById('settings-gemini-key');
        const statusBadge = document.getElementById('gemini-status-badge');
        const savedKey = localStorage.getItem('gemini_api_key') || '';

        if (keyInput) keyInput.value = savedKey;
        if (statusBadge) {
            if (savedKey) {
                statusBadge.textContent = 'Key Stored \u2713';
                statusBadge.className = 'text-[10px] font-mono px-2 py-0.5 rounded-full bg-sky-500/10 text-sky-300 border border-sky-500/30';
            } else {
                statusBadge.textContent = 'No Key Configured';
                statusBadge.className = 'text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700';
            }
        }
    }

    window.toggleGeminiKeyVisibility = function () {
        const input = document.getElementById('settings-gemini-key');
        const icon = document.getElementById('gemini-eye-icon');
        if (!input) return;
        if (input.type === 'password') {
            input.type = 'text';
            if (icon) { icon.classList.remove('fa-eye'); icon.classList.add('fa-eye-slash'); }
        } else {
            input.type = 'password';
            if (icon) { icon.classList.remove('fa-eye-slash'); icon.classList.add('fa-eye'); }
        }
    };

    window.saveGeminiApiKey = function () {
        const keyInput = document.getElementById('settings-gemini-key');
        const msg = document.getElementById('gemini-save-msg');
        const keyVal = keyInput ? keyInput.value.trim() : '';

        localStorage.setItem('gemini_api_key', keyVal);
        initGeminiSettings();

        if (msg) {
            msg.className = 'text-xs text-emerald-400 block';
            msg.textContent = 'Gemini API Key saved successfully!';
            setTimeout(() => { if (msg) msg.textContent = ''; }, 3000);
        }
    };

    window.clearGeminiApiKey = function () {
        if (confirm('Clear your saved Gemini API Key?')) {
            localStorage.removeItem('gemini_api_key');
            const keyInput = document.getElementById('settings-gemini-key');
            if (keyInput) keyInput.value = '';
            initGeminiSettings();
            const msg = document.getElementById('gemini-save-msg');
            if (msg) {
                msg.className = 'text-xs text-slate-400 block';
                msg.textContent = 'API Key cleared.';
                setTimeout(() => { if (msg) msg.textContent = ''; }, 3000);
            }
        }
    };

    window.testGeminiApiKey = async function () {
        const keyInput = document.getElementById('settings-gemini-key');
        const keyVal = keyInput ? keyInput.value.trim() : '';
        const msg = document.getElementById('gemini-save-msg');
        const statusBadge = document.getElementById('gemini-status-badge');

        if (!keyVal) {
            if (msg) {
                msg.className = 'text-xs text-rose-400 block';
                msg.textContent = 'Please enter an API key to test.';
            }
            return;
        }

        if (msg) {
            msg.className = 'text-xs text-sky-300 block';
            msg.textContent = 'Testing connection with Google Gemini API...';
        }

        try {
            const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${keyVal}`);
            if (resp.ok) {
                if (msg) {
                    msg.className = 'text-xs text-emerald-400 block font-semibold';
                    msg.textContent = 'Connection Verified! API Key is active and valid.';
                }
                if (statusBadge) {
                    statusBadge.textContent = 'Verified Valid \u2713';
                    statusBadge.className = 'text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-300 border border-emerald-500/30';
                }
            } else {
                const errData = await resp.text();
                throw new Error(`HTTP ${resp.status}: ${errData.slice(0, 100)}`);
            }
        } catch (err) {
            if (msg) {
                msg.className = 'text-xs text-rose-400 block';
                msg.textContent = `Verification Failed: ${err.message}`;
            }
            if (statusBadge) {
                statusBadge.textContent = 'Test Failed \u2717';
                statusBadge.className = 'text-[10px] font-mono px-2 py-0.5 rounded-full bg-rose-500/10 text-rose-400 border border-rose-500/30';
            }
        }
    };

    window.triggerAISearch = async function(targetScope = 'dashboard') {
        const isDirectory = targetScope === 'bookmarks';
        const inputEl = document.getElementById(isDirectory ? 'tab-bm-search-input' : 'bm-search-input');
        const query = (inputEl ? inputEl.value : '').trim();
        if (!query) {
            showPortalToast('Enter a search query first to run AI Semantic Search.', 'warn');
            if (inputEl) inputEl.focus();
            return;
        }

        const apiKey = localStorage.getItem('gemini_api_key');
        if (!apiKey) {
            alert('Please set your Gemini API Key in Settings to use AI Search.');
            switchTab('tab-settings');
            const keyInput = document.getElementById('settings-gemini-key');
            if (keyInput) keyInput.focus();
            return;
        }

        const btn = document.getElementById(isDirectory ? 'tab-ai-search-btn' : 'ai-search-btn');
        const originalText = btn ? btn.innerHTML : '';
        if (btn) {
            btn.innerHTML = `<i class="fas fa-spinner fa-spin text-xs"></i> Searching...`;
            btn.disabled = true;
        }

        const grid = document.getElementById(isDirectory ? 'bookmarks-grid' : 'dashboard-bookmarks-grid');
        if (grid) {
            grid.innerHTML = `<div class="col-span-full py-12 flex flex-col items-center justify-center text-sky-400">
                <i class="fas fa-spinner fa-spin text-2xl mb-3"></i>
                <p class="font-semibold text-sm animate-pulse">AI is semantically ranking your bookmarks...</p>
            </div>`;
        }

        try {
            const allBms = typeof getAllBookmarks === 'function' ? getAllBookmarks() : window.PORTAL_BOOKMARKS.bookmarks;
            const minimizedBms = allBms.map(bm => ({ id: bm.id, name: bm.name, domain: bm.domain, sub: bm.subfolder }));

            const prompt = `You are a semantic search assistant for my bookmarks. The user query is: "${query}"

Here is the JSON list of my bookmarks:
${JSON.stringify(minimizedBms)}

Return ONLY a JSON array of the "id"s of bookmarks that conceptually or semantically match the query. Do not wrap in markdown blocks, just return the raw JSON array. If no matches, return [].`;

            const matchedIds = await callGeminiJson(apiKey, prompt);
            if (!Array.isArray(matchedIds)) {
                throw new Error('Response is not an array');
            }

            aiSearchMode = true;
            aiSearchTarget = isDirectory ? 'bookmarks' : 'dashboard';
            aiMatchedIds = matchedIds.map(id => Number(id));

            if (isDirectory) {
                activeCategory = 'all';
                activeSubfolder = null;
                const clearTabBm = document.getElementById('tab-bm-clear-btn');
                if (clearTabBm) clearTabBm.classList.remove('hidden');
                renderBookmarks();
            } else if (typeof renderDashboardSearchResults === 'function') {
                const emptyState = document.getElementById('dashboard-search-initial');
                if (emptyState) emptyState.classList.add('hidden');
                renderDashboardSearchResults();
                const clearBm = document.getElementById('bm-clear-btn');
                if (clearBm) clearBm.classList.remove('hidden');
            }

            if (aiMatchedIds.length === 0) {
                showPortalToast("AI didn't find any bookmarks matching that query.", 'warn');
            } else {
                showPortalToast(`AI matched ${aiMatchedIds.length} bookmark(s)`);
            }
        } catch (err) {
            console.error(err);
            showPortalToast('AI Search failed: ' + err.message, 'error');
            if (isDirectory) renderBookmarks();
            else renderDashboardSearchResults();
        } finally {
            if (btn) {
                btn.innerHTML = originalText;
                btn.disabled = false;
            }
        }
    };


    // -------------------------------------------------------------------------
    // 16. ZERO-KNOWLEDGE ENCRYPTED PASSWORD VAULT (AES-256-GCM + PBKDF2)
    // -------------------------------------------------------------------------
    const VAULT_STORAGE_KEY = 'portal_encrypted_passwords_v1';
    const VAULT_PBKDF2_ITERATIONS = 310000;
    const VAULT_AUTOLOCK_SECONDS = 300; // 5 minutes

    let vaultMasterPassword = null;      // Volatile memory only while unlocked
    let unlockedCredentials = [];        // Decrypted credentials in memory only
    let activeVaultCategory = 'all';
    let vaultAutoLockRemaining = VAULT_AUTOLOCK_SECONDS;
    let vaultAutoLockInterval = null;
    let pendingCsvParsedRecords = [];

    function uint8ArrayToBase64(bytes) {
        let bin = '';
        for (let i = 0; i < bytes.length; i++) {
            bin += String.fromCharCode(bytes[i]);
        }
        return btoa(bin);
    }

    function getEncryptedVaultBlobs() {
        const dbBlobs = (window.__SITE_DATABASE && Array.isArray(window.__SITE_DATABASE.portal_passwords))
            ? window.__SITE_DATABASE.portal_passwords
            : [];
        let localBlobs = null;
        try {
            const raw = localStorage.getItem(VAULT_STORAGE_KEY);
            if (raw) localBlobs = JSON.parse(raw);
        } catch (e) { }

        // If localStorage has been initialized by the user, prefer the union or latest local snapshot
        if (Array.isArray(localBlobs)) {
            const mergedMap = new Map();
            dbBlobs.forEach(b => mergedMap.set(b.id, b));
            localBlobs.forEach(b => mergedMap.set(b.id, b));
            return Array.from(mergedMap.values());
        }
        return dbBlobs;
    }

    function saveEncryptedVaultBlobs(blobs) {
        localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(blobs));
        updateVaultCountBadges(blobs.length);
    }

    function updateVaultCountBadges(count) {
        const navBadge = document.getElementById('nav-vault-count');
        const subBadge = document.getElementById('sec-subtab-vault-count');
        const dbCountEl = document.getElementById('vault-db-blob-count');
        if (navBadge) {
            navBadge.textContent = count;
            navBadge.classList.toggle('hidden', count === 0);
        }
        if (subBadge) {
            subBadge.textContent = count;
            subBadge.classList.toggle('hidden', count === 0);
        }
        if (dbCountEl) dbCountEl.textContent = count;
    }

    async function encryptVaultPayload(plainObj, masterPassword) {
        const enc = new TextEncoder();
        const salt = window.crypto.getRandomValues(new Uint8Array(16));
        const iv = window.crypto.getRandomValues(new Uint8Array(12));

        const keyMaterial = await window.crypto.subtle.importKey(
            'raw', enc.encode(masterPassword), { name: 'PBKDF2' }, false, ['deriveKey']
        );
        const aesKey = await window.crypto.subtle.deriveKey(
            { name: 'PBKDF2', salt: salt, iterations: VAULT_PBKDF2_ITERATIONS, hash: 'SHA-256' },
            keyMaterial,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt']
        );

        const plaintextBytes = enc.encode(JSON.stringify(plainObj));
        const encryptedBuf = await window.crypto.subtle.encrypt(
            { name: 'AES-GCM', iv: iv },
            aesKey,
            plaintextBytes
        );

        return {
            id: plainObj.id,
            ciphertext: uint8ArrayToBase64(new Uint8Array(encryptedBuf)),
            nonce: uint8ArrayToBase64(iv),
            salt: uint8ArrayToBase64(salt),
            updated_at: plainObj.updatedAt || new Date().toISOString()
        };
    }

    async function decryptVaultBlob(blob, masterPassword) {
        if (!blob || !blob.ciphertext || !blob.nonce || !blob.salt) return null;
        try {
            const enc = new TextEncoder();
            const salt = base64ToUint8Array(blob.salt);
            const iv = base64ToUint8Array(blob.nonce);
            const ciphertext = base64ToUint8Array(blob.ciphertext);

            const keyMaterial = await window.crypto.subtle.importKey(
                'raw', enc.encode(masterPassword), { name: 'PBKDF2' }, false, ['deriveKey']
            );
            const aesKey = await window.crypto.subtle.deriveKey(
                { name: 'PBKDF2', salt: salt, iterations: VAULT_PBKDF2_ITERATIONS, hash: 'SHA-256' },
                keyMaterial,
                { name: 'AES-GCM', length: 256 },
                false,
                ['decrypt']
            );

            const decryptedBuf = await window.crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: iv },
                aesKey,
                ciphertext
            );
            const jsonStr = new TextDecoder().decode(decryptedBuf);
            return JSON.parse(jsonStr);
        } catch (err) {
            return null;
        }
    }

    function initPasswordVault() {
        const blobs = getEncryptedVaultBlobs();
        updateVaultCountBadges(blobs.length);

        const setupHint = document.getElementById('vault-setup-hint');
        const gateTitle = document.getElementById('vault-gate-title');
        const btnText = document.getElementById('vault-unlock-btn-text');
        if (blobs.length === 0) {
            if (setupHint) setupHint.classList.remove('hidden');
            if (gateTitle) gateTitle.textContent = 'Initialize Encrypted Password Vault';
            if (btnText) btnText.textContent = 'Create & Unlock Vault';
        } else {
            if (setupHint) setupHint.classList.add('hidden');
            if (gateTitle) gateTitle.textContent = 'Unlock Encrypted Password Vault';
            if (btnText) btnText.textContent = 'Unlock Vault';
        }

        const unlockForm = document.getElementById('vault-unlock-form');
        if (unlockForm && !unlockForm.dataset.bound) {
            unlockForm.dataset.bound = 'true';
            unlockForm.addEventListener('submit', async (e) => {
                e.preventDefault();
                const input = document.getElementById('vault-master-input');
                const errEl = document.getElementById('vault-unlock-error');
                const submitBtn = document.getElementById('vault-unlock-submit');
                const pass = input ? input.value : '';
                if (!pass) return;

                if (errEl) errEl.classList.add('hidden');
                if (submitBtn) {
                    submitBtn.disabled = true;
                    submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Deriving Key...';
                }

                const currentBlobs = getEncryptedVaultBlobs();
                if (currentBlobs.length === 0) {
                    // First-time initialization with empty vault
                    vaultMasterPassword = pass;
                    unlockedCredentials = [];
                    if (input) input.value = '';
                    showUnlockedVaultView();
                    showPortalToast('Password Vault initialized with AES-256-GCM');
                } else {
                    const decryptedList = [];
                    let failed = false;
                    for (const blob of currentBlobs) {
                        const dec = await decryptVaultBlob(blob, pass);
                        if (!dec) {
                            failed = true;
                            break;
                        }
                        decryptedList.push(dec);
                    }

                    if (failed) {
                        if (errEl) errEl.classList.remove('hidden');
                    } else {
                        vaultMasterPassword = pass;
                        unlockedCredentials = decryptedList;
                        if (input) input.value = '';
                        showUnlockedVaultView();
                        showPortalToast(`Unlocked ${decryptedList.length} encrypted credentials`);
                    }
                }

                if (submitBtn) {
                    submitBtn.disabled = false;
                    submitBtn.innerHTML = '<i class="fas fa-unlock-alt"></i> <span id="vault-unlock-btn-text">Unlock Vault</span>';
                }
            });
        }

        const credForm = document.getElementById('vault-credential-form');
        if (credForm && !credForm.dataset.bound) {
            credForm.dataset.bound = 'true';
            credForm.addEventListener('submit', async (e) => {
                e.preventDefault();
                await saveVaultCredentialFromModal();
            });
        }
    }

    function showUnlockedVaultView() {
        const lockedView = document.getElementById('vault-locked-view');
        const unlockedView = document.getElementById('vault-unlocked-view');
        if (lockedView) lockedView.classList.add('hidden');
        if (unlockedView) unlockedView.classList.remove('hidden');
        resetVaultAutoLock();
        renderVaultCredentials();
    }

    window.lockPasswordVault = function() {
        vaultMasterPassword = null;
        unlockedCredentials = [];
        if (vaultAutoLockInterval) {
            clearInterval(vaultAutoLockInterval);
            vaultAutoLockInterval = null;
        }
        const lockedView = document.getElementById('vault-locked-view');
        const unlockedView = document.getElementById('vault-unlocked-view');
        if (unlockedView) unlockedView.classList.add('hidden');
        if (lockedView) lockedView.classList.remove('hidden');
        const grid = document.getElementById('vault-credentials-grid');
        if (grid) grid.innerHTML = '';
        initPasswordVault();
        showPortalToast('Password Vault locked & memory cleared');
    };

    function resetVaultAutoLock() {
        vaultAutoLockRemaining = VAULT_AUTOLOCK_SECONDS;
        if (vaultAutoLockInterval) clearInterval(vaultAutoLockInterval);
        vaultAutoLockInterval = setInterval(() => {
            if (!vaultMasterPassword) {
                clearInterval(vaultAutoLockInterval);
                return;
            }
            vaultAutoLockRemaining--;
            const timerEl = document.getElementById('vault-autolock-timer');
            if (timerEl) {
                const mins = String(Math.floor(vaultAutoLockRemaining / 60)).padStart(2, '0');
                const secs = String(vaultAutoLockRemaining % 60).padStart(2, '0');
                timerEl.textContent = `Locks in ${mins}:${secs}`;
            }
            if (vaultAutoLockRemaining <= 0) {
                lockPasswordVault();
            }
        }, 1000);
    }

    function calculatePasswordEntropy(pwd) {
        if (!pwd) return { bits: 0, label: 'Empty', color: 'text-slate-500', isWeak: true };
        let pool = 0;
        if (/[a-z]/.test(pwd)) pool += 26;
        if (/[A-Z]/.test(pwd)) pool += 26;
        if (/[0-9]/.test(pwd)) pool += 10;
        if (/[^a-zA-Z0-9]/.test(pwd)) pool += 32;
        const bits = Math.round(pwd.length * Math.log2(Math.max(pool, 1)));
        if (bits < 45 || pwd.length < 10) return { bits, label: 'Weak', color: 'text-rose-400', isWeak: true };
        if (bits < 70) return { bits, label: 'Fair', color: 'text-amber-400', isWeak: false };
        if (bits < 100) return { bits, label: 'Strong', color: 'text-emerald-400', isWeak: false };
        return { bits, label: 'Very Strong', color: 'text-sky-400', isWeak: false };
    }

    function inferCredentialCategory(name, url) {
        const text = `${name || ''} ${url || ''}`.toLowerCase();
        if (['bank', 'chase', 'capitalone', 'fidelity', 'robinhood', 'tiaa', 'trs', 'tax', 'earnin', 'upstart', 'payment', 'paypal', 'stripe', 'empower', 'moneymanagement', 'alahly'].some(k => text.includes(k))) {
            return 'Banking & Finance';
        }
        if (['twu.edu', 'instructure', 'canvas', 'nih.gov', 'nsf.gov', 'grants', 'overleaf', 'scholar', 'orcid', 'research', 'arxiv', 'ieee'].some(k => text.includes(k))) {
            return 'Work & Academic';
        }
        if (['mail', 'gmail', 'outlook', 'proton', 'yahoo', 'slack', 'discord', 'zoom', 'teams'].some(k => text.includes(k))) {
            return 'Email & Comms';
        }
        if (['github', 'gitlab', 'aws', 'cloud', 'azure', 'google', 'huggingface', 'kaggle', 'nvidia', 'docker', 'vercel', 'netlify'].some(k => text.includes(k))) {
            return 'Cloud & Dev';
        }
        return 'General';
    }

    function extractDomainSafe(url) {
        try {
            if (!url) return 'web';
            const u = new URL(url.startsWith('http') ? url : 'https://' + url);
            return u.hostname.replace(/^www\./, '');
        } catch (e) {
            return 'web';
        }
    }

    window.setVaultCategoryFilter = function(cat) {
        activeVaultCategory = cat;
        document.querySelectorAll('.vault-cat-btn').forEach(btn => {
            const isMatch = btn.getAttribute('data-vault-cat') === cat;
            if (isMatch) {
                btn.className = 'vault-cat-btn px-3 py-1 rounded-full text-[11px] font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 transition';
            } else if (btn.getAttribute('data-vault-cat') === '__issues__') {
                btn.className = 'vault-cat-btn px-3 py-1 rounded-full text-[11px] font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/30 hover:bg-amber-500/20 transition';
            } else {
                btn.className = 'vault-cat-btn px-3 py-1 rounded-full text-[11px] font-semibold bg-slate-800 text-slate-400 border border-slate-700 hover:text-white transition';
            }
        });
        renderVaultCredentials();
    };

    window.renderVaultCredentials = function() {
        if (!vaultMasterPassword) return;
        resetVaultAutoLock();

        const grid = document.getElementById('vault-credentials-grid');
        const emptyMsg = document.getElementById('vault-empty-msg');
        if (!grid) return;

        // Compute reuse counts in-memory
        const pwdFreq = {};
        unlockedCredentials.forEach(c => {
            if (c.password) pwdFreq[c.password] = (pwdFreq[c.password] || 0) + 1;
        });

        let strongCount = 0;
        let issuesCount = 0;
        unlockedCredentials.forEach(c => {
            const ent = calculatePasswordEntropy(c.password);
            const isReused = (pwdFreq[c.password] || 0) > 1;
            if (ent.isWeak || isReused) issuesCount++;
            else strongCount++;
        });

        const statTotal = document.getElementById('vault-stat-total');
        const statStrong = document.getElementById('vault-stat-strong');
        const statIssues = document.getElementById('vault-stat-issues');
        if (statTotal) statTotal.textContent = unlockedCredentials.length;
        if (statStrong) statStrong.textContent = strongCount;
        if (statIssues) statIssues.textContent = issuesCount;

        const query = (document.getElementById('vault-search-input')?.value || '').toLowerCase().trim();

        const filtered = unlockedCredentials.filter(c => {
            const ent = calculatePasswordEntropy(c.password);
            const isReused = (pwdFreq[c.password] || 0) > 1;
            if (activeVaultCategory === '__issues__') {
                if (!ent.isWeak && !isReused) return false;
            } else if (activeVaultCategory !== 'all') {
                if ((c.category || 'General') !== activeVaultCategory) return false;
            }

            if (query) {
                const hay = `${c.name || ''} ${c.url || ''} ${c.domain || ''} ${c.username || ''} ${c.category || ''} ${c.notes || ''}`.toLowerCase();
                if (!hay.includes(query)) return false;
            }
            return true;
        });

        if (filtered.length === 0) {
            grid.innerHTML = '';
            if (emptyMsg) emptyMsg.classList.remove('hidden');
            return;
        }
        if (emptyMsg) emptyMsg.classList.add('hidden');

        grid.innerHTML = filtered.map(c => {
            const domain = c.domain || extractDomainSafe(c.url);
            const faviconUrl = `https://www.google.com/s2/favicons?domain=${domain}&sz=64`;
            const ent = calculatePasswordEntropy(c.password);
            const isReused = (pwdFreq[c.password] || 0) > 1;

            let healthBadge = `<span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">${ent.label}</span>`;
            if (ent.isWeak) {
                healthBadge = `<span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-400 border border-rose-500/30">Weak (${ent.bits}b)</span>`;
            } else if (isReused) {
                healthBadge = `<span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-400 border border-amber-500/30">Reused</span>`;
            }

            return `
            <div class="bg-slate-900 border border-slate-800 hover:border-emerald-500/40 rounded-2xl p-4 shadow-sm transition flex flex-col justify-between">
                <div>
                    <div class="flex items-start justify-between gap-2 mb-3">
                        <div class="flex items-center gap-2.5 min-w-0">
                            <img src="${faviconUrl}" alt="" onerror="this.onerror=null;this.src='../../images/favicon.png'" class="w-6 h-6 rounded object-contain bg-slate-950 p-0.5 border border-slate-800 flex-shrink-0">
                            <div class="min-w-0">
                                <h4 class="text-sm font-bold text-slate-100 truncate" title="${escapeHtml(c.name)}">${escapeHtml(c.name)}</h4>
                                <p class="text-[10px] font-mono text-slate-500 truncate">${escapeHtml(domain)}</p>
                            </div>
                        </div>
                        <div class="flex items-center gap-1 flex-shrink-0">
                            ${healthBadge}
                        </div>
                    </div>

                    <div class="space-y-2 mb-3">
                        <div class="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800/80">
                            <div class="min-w-0">
                                <span class="text-[9px] uppercase tracking-wider text-slate-500 block">Username</span>
                                <span class="text-xs font-mono text-slate-200 truncate block">${escapeHtml(c.username)}</span>
                            </div>
                            <button onclick="copyVaultField('${escapeHtml(c.id)}', 'username')" class="text-slate-400 hover:text-sky-400 p-1.5 rounded-lg hover:bg-slate-800 transition text-xs flex-shrink-0" title="Copy Username">
                                <i class="far fa-copy"></i>
                            </button>
                        </div>

                        <div class="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800/80">
                            <div class="min-w-0 flex-1">
                                <span class="text-[9px] uppercase tracking-wider text-slate-500 block">Password</span>
                                <span id="vault-pwd-display-${escapeHtml(c.id)}" data-revealed="false" class="text-xs font-mono text-slate-200 tracking-widest truncate block">&bull;&bull;&bull;&bull;&bull;&bull;&bull;&bull;&bull;&bull;&bull;&bull;</span>
                            </div>
                            <div class="flex items-center gap-1 flex-shrink-0">
                                <button onclick="toggleRevealVaultPwd('${escapeHtml(c.id)}', this)" class="text-slate-400 hover:text-amber-400 p-1.5 rounded-lg hover:bg-slate-800 transition text-xs" title="Show / Hide">
                                    <i class="fas fa-eye"></i>
                                </button>
                                <button onclick="copyVaultField('${escapeHtml(c.id)}', 'password')" class="text-slate-400 hover:text-emerald-400 p-1.5 rounded-lg hover:bg-slate-800 transition text-xs" title="Copy Password (Auto-clears in 30s)">
                                    <i class="far fa-copy"></i>
                                </button>
                            </div>
                        </div>
                    </div>

                    ${c.notes ? `<p class="text-[11px] text-slate-400 line-clamp-2 mb-3 bg-slate-950/60 px-2.5 py-1.5 rounded-lg border border-slate-800/50">${escapeHtml(c.notes)}</p>` : ''}
                </div>

                <div class="pt-2.5 border-t border-slate-800/60 flex items-center justify-between">
                    <span class="text-[10px] font-semibold text-slate-400 bg-slate-800/70 px-2 py-0.5 rounded-full">${escapeHtml(c.category || 'General')}</span>
                    <div class="flex items-center gap-1.5">
                        ${c.url ? `<a href="${escapeHtml(c.url.startsWith('http') ? c.url : 'https://' + c.url)}" target="_blank" rel="noopener" class="w-7 h-7 rounded-lg bg-sky-600/15 hover:bg-sky-600 text-sky-400 hover:text-white flex items-center justify-center transition text-[10px]" title="Open Login Page"><i class="fas fa-external-link-alt"></i></a>` : ''}
                        <button onclick="openVaultCredentialModal('${escapeHtml(c.id)}')" class="w-7 h-7 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center transition text-[10px]" title="Edit"><i class="fas fa-pen"></i></button>
                        <button onclick="deleteVaultCredential('${escapeHtml(c.id)}')" class="w-7 h-7 rounded-lg bg-rose-500/10 hover:bg-rose-500 text-rose-400 hover:text-white flex items-center justify-center transition text-[10px]" title="Delete"><i class="fas fa-trash-alt"></i></button>
                    </div>
                </div>
            </div>`;
        }).join('');
    };

    window.togglePasswordVisibility = function(inputId, btn) {
        const input = document.getElementById(inputId);
        if (!input) return;
        const isPwd = input.type === 'password';
        input.type = isPwd ? 'text' : 'password';
        if (btn) btn.innerHTML = isPwd ? '<i class="fas fa-eye-slash"></i>' : '<i class="fas fa-eye"></i>';
    };

    window.toggleRevealVaultPwd = function(credId, btn) {
        resetVaultAutoLock();
        const cred = unlockedCredentials.find(c => c.id === credId);
        const span = document.getElementById(`vault-pwd-display-${credId}`);
        if (!cred || !span) return;
        const revealed = span.getAttribute('data-revealed') === 'true';
        if (revealed) {
            span.innerHTML = '&bull;&bull;&bull;&bull;&bull;&bull;&bull;&bull;&bull;&bull;&bull;&bull;';
            span.classList.add('tracking-widest');
            span.setAttribute('data-revealed', 'false');
            if (btn) btn.innerHTML = '<i class="fas fa-eye"></i>';
        } else {
            span.textContent = cred.password;
            span.classList.remove('tracking-widest');
            span.setAttribute('data-revealed', 'true');
            if (btn) btn.innerHTML = '<i class="fas fa-eye-slash text-amber-400"></i>';
        }
    };

    window.copyVaultField = async function(credId, field) {
        resetVaultAutoLock();
        const cred = unlockedCredentials.find(c => c.id === credId);
        if (!cred) return;
        const val = cred[field] || '';
        try {
            await navigator.clipboard.writeText(val);
            if (field === 'password') {
                showPortalToast('Password copied! Clipboard auto-clears in 30s');
                setTimeout(async () => {
                    try {
                        const current = await navigator.clipboard.readText();
                        if (current === val) await navigator.clipboard.writeText('');
                    } catch (e) { }
                }, 30000);
            } else {
                showPortalToast('Username copied to clipboard');
            }
        } catch (err) {
            showPortalToast('Clipboard access denied by browser');
        }
    };

    function generateCryptographicPassword(length = 20, useUpper = true, useLower = true, useNums = true, useSyms = true) {
        let charset = '';
        if (useUpper) charset += 'ABCDEFGHJKLMNPQRSTUVWXYZ';
        if (useLower) charset += 'abcdefghijkmnopqrstuvwxyz';
        if (useNums) charset += '23456789';
        if (useSyms) charset += '!@#$%^&*-_=+?';
        if (!charset) charset = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

        const arr = new Uint32Array(length);
        window.crypto.getRandomValues(arr);
        let pwd = '';
        for (let i = 0; i < length; i++) {
            pwd += charset[arr[i] % charset.length];
        }
        return pwd;
    }

    window.openVaultCredentialModal = function(credId = null) {
        resetVaultAutoLock();
        const modal = document.getElementById('vault-credential-modal');
        if (!modal) return;

        const titleEl = document.getElementById('vault-cred-modal-title');
        const idEl = document.getElementById('vault-cred-id');
        const nameEl = document.getElementById('vault-cred-name');
        const urlEl = document.getElementById('vault-cred-url');
        const userEl = document.getElementById('vault-cred-username');
        const pwdEl = document.getElementById('vault-cred-password');
        const catEl = document.getElementById('vault-cred-category');
        const notesEl = document.getElementById('vault-cred-notes');

        if (credId) {
            const cred = unlockedCredentials.find(c => c.id === credId);
            if (!cred) return;
            if (titleEl) titleEl.innerHTML = '<i class="fas fa-pen text-sky-400"></i> Edit Credential';
            if (idEl) idEl.value = cred.id;
            if (nameEl) nameEl.value = cred.name || '';
            if (urlEl) urlEl.value = cred.url || '';
            if (userEl) userEl.value = cred.username || '';
            if (pwdEl) { pwdEl.value = cred.password || ''; pwdEl.type = 'password'; }
            if (catEl) catEl.value = cred.category || 'General';
            if (notesEl) notesEl.value = cred.notes || '';
        } else {
            if (titleEl) titleEl.innerHTML = '<i class="fas fa-key text-emerald-400"></i> Add Credential';
            if (idEl) idEl.value = '';
            if (nameEl) nameEl.value = '';
            if (urlEl) urlEl.value = '';
            if (userEl) userEl.value = '';
            if (pwdEl) { pwdEl.value = ''; pwdEl.type = 'password'; }
            if (catEl) catEl.value = 'General';
            if (notesEl) notesEl.value = '';
        }

        updateModalPasswordStrength();
        modal.classList.remove('hidden');
        modal.classList.add('flex');
        if (nameEl) nameEl.focus();
    };

    window.closeVaultCredentialModal = function() {
        const modal = document.getElementById('vault-credential-modal');
        if (modal) {
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        }
    };

    window.fillGeneratedPasswordInModal = function() {
        const pwdEl = document.getElementById('vault-cred-password');
        if (!pwdEl) return;
        pwdEl.value = generateCryptographicPassword(22, true, true, true, true);
        pwdEl.type = 'text';
        updateModalPasswordStrength();
    };

    window.updateModalPasswordStrength = function() {
        const pwd = document.getElementById('vault-cred-password')?.value || '';
        const ent = calculatePasswordEntropy(pwd);
        const lbl = document.getElementById('vault-cred-strength-label');
        const bitsLbl = document.getElementById('vault-cred-entropy-label');
        if (lbl) {
            lbl.textContent = `Strength: ${ent.label}`;
            lbl.className = ent.color;
        }
        if (bitsLbl) bitsLbl.textContent = `${ent.bits} bits entropy`;
    };

    async function saveVaultCredentialFromModal() {
        if (!vaultMasterPassword) return;
        const idVal = document.getElementById('vault-cred-id')?.value;
        const name = document.getElementById('vault-cred-name')?.value.trim() || '';
        const url = document.getElementById('vault-cred-url')?.value.trim() || '';
        const username = document.getElementById('vault-cred-username')?.value.trim() || '';
        const password = document.getElementById('vault-cred-password')?.value || '';
        const category = document.getElementById('vault-cred-category')?.value || inferCredentialCategory(name, url);
        const notes = document.getElementById('vault-cred-notes')?.value.trim() || '';

        if (!name || !username || !password) return;

        const nowIso = new Date().toISOString();
        const credId = idVal || ('cred_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7));
        const credObj = {
            id: credId,
            name,
            url,
            domain: extractDomainSafe(url),
            username,
            password,
            category,
            notes,
            updatedAt: nowIso
        };

        const blob = await encryptVaultPayload(credObj, vaultMasterPassword);
        const blobs = getEncryptedVaultBlobs().filter(b => b.id !== credId);
        blobs.unshift(blob);
        saveEncryptedVaultBlobs(blobs);

        unlockedCredentials = unlockedCredentials.filter(c => c.id !== credId);
        unlockedCredentials.unshift(credObj);

        closeVaultCredentialModal();
        renderVaultCredentials();
        showPortalToast(`Encrypted & saved login for ${name}`);
    }

    window.deleteVaultCredential = function(credId) {
        if (!vaultMasterPassword) return;
        const cred = unlockedCredentials.find(c => c.id === credId);
        if (!cred) return;
        if (!confirm(`Delete encrypted login for "${cred.name}" (${cred.username})?`)) return;

        unlockedCredentials = unlockedCredentials.filter(c => c.id !== credId);
        const blobs = getEncryptedVaultBlobs().filter(b => b.id !== credId);
        saveEncryptedVaultBlobs(blobs);
        renderVaultCredentials();
        showPortalToast(`Deleted ${cred.name} from vault`);
    };

    // Password Generator Modal
    window.openVaultGeneratorModal = function() {
        resetVaultAutoLock();
        const modal = document.getElementById('vault-generator-modal');
        if (!modal) return;
        generateAndDisplayPassword();
        modal.classList.remove('hidden');
        modal.classList.add('flex');
    };

    window.closeVaultGeneratorModal = function() {
        const modal = document.getElementById('vault-generator-modal');
        if (modal) {
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        }
    };

    window.generateAndDisplayPassword = function() {
        const len = parseInt(document.getElementById('vault-gen-len')?.value || '20', 10);
        const u = document.getElementById('vault-gen-upper')?.checked !== false;
        const l = document.getElementById('vault-gen-lower')?.checked !== false;
        const n = document.getElementById('vault-gen-nums')?.checked !== false;
        const s = document.getElementById('vault-gen-syms')?.checked !== false;

        const pwd = generateCryptographicPassword(len, u, l, n, s);
        const outEl = document.getElementById('vault-gen-output');
        const entEl = document.getElementById('vault-gen-entropy');
        if (outEl) outEl.textContent = pwd;
        if (entEl) {
            const ent = calculatePasswordEntropy(pwd);
            entEl.innerHTML = `Entropy: <strong class="${ent.color}">${ent.bits} bits (${ent.label})</strong>`;
        }
    };

    window.copyGeneratedPassword = async function() {
        const pwd = document.getElementById('vault-gen-output')?.textContent || '';
        if (!pwd) return;
        await navigator.clipboard.writeText(pwd);
        showPortalToast('Generated password copied to clipboard');
    };

    // CSV Parser & Importer (Google Password Manager & LastPass)
    function parseCsvMatrix(text) {
        const rows = [];
        let row = [];
        let field = '';
        let inQuotes = false;
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            const next = text[i + 1];
            if (inQuotes) {
                if (ch === '"' && next === '"') {
                    field += '"';
                    i++;
                } else if (ch === '"') {
                    inQuotes = false;
                } else {
                    field += ch;
                }
            } else {
                if (ch === '"') {
                    inQuotes = true;
                } else if (ch === ',') {
                    row.push(field);
                    field = '';
                } else if (ch === '\r' && next === '\n') {
                    row.push(field);
                    rows.push(row);
                    row = [];
                    field = '';
                    i++;
                } else if (ch === '\n' || ch === '\r') {
                    row.push(field);
                    rows.push(row);
                    row = [];
                    field = '';
                } else {
                    field += ch;
                }
            }
        }
        if (field.length > 0 || row.length > 0) {
            row.push(field);
            rows.push(row);
        }
        return rows;
    }

    window.openVaultImportModal = function() {
        resetVaultAutoLock();
        pendingCsvParsedRecords = [];
        const statusEl = document.getElementById('vault-import-status');
        const btn = document.getElementById('vault-confirm-import-btn');
        const fileEl = document.getElementById('vault-csv-file');
        if (statusEl) statusEl.textContent = 'No file selected yet';
        if (btn) btn.disabled = true;
        if (fileEl) fileEl.value = '';
        const modal = document.getElementById('vault-import-modal');
        if (modal) {
            modal.classList.remove('hidden');
            modal.classList.add('flex');
        }
    };

    window.closeVaultImportModal = function() {
        const modal = document.getElementById('vault-import-modal');
        if (modal) {
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        }
    };

    window.handleVaultCsvFileSelect = function(event) {
        const file = event.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (e) => {
            const matrix = parseCsvMatrix(e.target.result || '');
            if (matrix.length < 2) return;
            const headers = matrix[0].map(h => h.trim().toLowerCase());
            const idxName = headers.indexOf('name');
            const idxUrl = headers.indexOf('url');
            const idxUser = headers.indexOf('username');
            const idxPwd = headers.indexOf('password');
            const idxExtra = headers.indexOf('extra') !== -1 ? headers.indexOf('extra') : headers.indexOf('note');
            const idxGroup = headers.indexOf('grouping');

            const parsed = [];
            for (let i = 1; i < matrix.length; i++) {
                const r = matrix[i];
                if (!r || r.length < 3) continue;
                const url = idxUrl !== -1 ? (r[idxUrl] || '').trim() : '';
                const name = (idxName !== -1 ? (r[idxName] || '').trim() : '') || extractDomainSafe(url) || 'Imported Login';
                const username = idxUser !== -1 ? (r[idxUser] || '').trim() : '';
                const password = idxPwd !== -1 ? (r[idxPwd] || '') : '';
                const notes = idxExtra !== -1 ? (r[idxExtra] || '').trim() : '';
                const grouping = idxGroup !== -1 ? (r[idxGroup] || '').trim() : '';

                if (!password && !username) continue;
                parsed.push({
                    name,
                    url,
                    domain: extractDomainSafe(url),
                    username,
                    password,
                    notes,
                    category: grouping || inferCredentialCategory(name, url)
                });
            }

            pendingCsvParsedRecords = parsed;
            const statusEl = document.getElementById('vault-import-status');
            const btn = document.getElementById('vault-confirm-import-btn');
            if (statusEl) statusEl.innerHTML = `<span class="text-emerald-400 font-semibold">Ready to encrypt &amp; import ${parsed.length} credentials from ${escapeHtml(file.name)}</span>`;
            if (btn) btn.disabled = (parsed.length === 0);
        };
        reader.readAsText(file);
    };

    window.confirmVaultCsvImport = async function() {
        if (!vaultMasterPassword || pendingCsvParsedRecords.length === 0) return;
        const btn = document.getElementById('vault-confirm-import-btn');
        const origHtml = btn ? btn.innerHTML : '';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Encrypting...';
        }

        const existingKeys = new Set(unlockedCredentials.map(c => `${c.domain}|${c.username}`));
        const blobs = getEncryptedVaultBlobs();
        let importedCount = 0;

        for (const rec of pendingCsvParsedRecords) {
            const key = `${rec.domain}|${rec.username}`;
            if (existingKeys.has(key)) continue;
            existingKeys.add(key);

            const credObj = {
                id: 'cred_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
                name: rec.name,
                url: rec.url,
                domain: rec.domain,
                username: rec.username,
                password: rec.password,
                category: rec.category,
                notes: rec.notes,
                updatedAt: new Date().toISOString()
            };
            const blob = await encryptVaultPayload(credObj, vaultMasterPassword);
            blobs.unshift(blob);
            unlockedCredentials.unshift(credObj);
            importedCount++;
        }

        saveEncryptedVaultBlobs(blobs);
        pendingCsvParsedRecords = [];
        closeVaultImportModal();
        renderVaultCredentials();
        showPortalToast(`Encrypted & imported ${importedCount} credentials (AES-256-GCM)`);
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = origHtml || 'Encrypt &amp; Import';
        }
    };

    // Export strictly encrypted blobs for SQLite content.db sync
    window.exportEncryptedVaultForSQLite = function() {
        const blobs = getEncryptedVaultBlobs();
        const payload = {
            _format: "portal_passwords_aes256gcm_v1",
            _exported_at: new Date().toISOString(),
            count: blobs.length,
            records: blobs
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `portal_vault_sync.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showPortalToast(`Downloaded ${blobs.length} encrypted blobs (run import_vault_to_db.py to save to content.db)`);
    };

    // -------------------------------------------------------------------------
    // 18. MASTER PROJECTS, DRIVE ARTIFACTS & WEBSITE PLACEMENTS HUB
    // -------------------------------------------------------------------------
    const PROJECT_PATCH_OPS_KEY = 'portal_project_patch_ops_v1';
    const DELETED_PROJ_SLUGS_KEY = 'portal_deleted_project_slugs_v1';
    const GITHUB_PAT_KEY = 'portal_github_pat_v1';
    const GITHUB_REPO_KEY = 'portal_github_repo_v1';
    const GITHUB_BRANCH_KEY = 'portal_github_branch_v1';
    const PROJECTS_PAGE_SIZE = 20;

    const portalProjectsState = {
        liveMode: false,
        backendChecked: false,
        unlocked: false,
        projects: [],
        placementSlots: [],
        driveRoots: [],
        driveRuns: [],
        statusFilter: 'all',
        slotFilter: '',
        kindFilter: '',
        search: '',
        page: 1,
        editingProjectId: null,
        pendingDraftArtifacts: [],
    };

    function getStagedPatchOps() {
        try {
            return JSON.parse(localStorage.getItem(PROJECT_PATCH_OPS_KEY) || '[]');
        } catch (e) {
            return [];
        }
    }

    function pushStagedPatchOp(op, payload) {
        pushStagedPatchOpsBatch([{ op, payload }]);
    }

    function pushStagedPatchOpsBatch(items) {
        if (!Array.isArray(items) || !items.length) return;
        const ops = getStagedPatchOps();
        const ts = new Date().toISOString();
        for (const it of items) {
            ops.push({ op: it.op, payload: it.payload, ts });
        }
        localStorage.setItem(PROJECT_PATCH_OPS_KEY, JSON.stringify(ops));
        updatePatchBadge();
    }

    function updatePatchBadge() {
        const ops = getStagedPatchOps();
        const badge = document.getElementById('projects-patch-count');
        const pendingBadge = document.getElementById('projects-pending-badge');
        if (badge) {
            if (ops.length > 0 && !portalProjectsState.liveMode) {
                badge.textContent = String(ops.length);
                badge.classList.remove('hidden');
            } else {
                badge.classList.add('hidden');
            }
        }
        if (pendingBadge) {
            const customBmCnt = getCustomBookmarks().length;
            const totalPending = ops.length + customBmCnt;
            if (totalPending > 0 && !portalProjectsState.liveMode) {
                pendingBadge.textContent = String(totalPending);
                pendingBadge.classList.remove('hidden');
            } else {
                pendingBadge.classList.add('hidden');
            }
        }
    }

    function applyLocalPatchOpsToMemory(projects) {
        const ops = getStagedPatchOps();
        if (!ops.length) return projects;
        const list = projects.map(p => ({ ...p, artifacts: [...(p.artifacts || [])], placements: [...(p.placements || [])], tags: [...(p.tags || [])] }));
        for (const item of ops) {
            const pl = item.payload || {};
            if (item.op === 'save_project') {
                const idx = list.findIndex(x => (pl.id && x.id === pl.id) || (pl.slug && x.slug === pl.slug));
                if (idx >= 0) {
                    list[idx] = { ...list[idx], ...pl };
                } else {
                    list.unshift({ id: pl.id || -Date.now(), artifacts: [], placements: [], ...pl });
                }
            } else if (item.op === 'delete_project') {
                const idx = list.findIndex(x => (pl.id && x.id === pl.id) || (pl.slug && x.slug === pl.slug));
                if (idx >= 0) list.splice(idx, 1);
            } else if (item.op === 'save_artifact') {
                const proj = list.find(x => (pl.project_id && x.id === pl.project_id) || (pl.project_slug && x.slug === pl.project_slug));
                if (proj) {
                    const art = { id: pl.id || -Date.now(), ...pl };
                    const aIdx = proj.artifacts.findIndex(a => a.id === art.id);
                    if (aIdx >= 0) proj.artifacts[aIdx] = art;
                    else proj.artifacts.push(art);
                }
            } else if (item.op === 'delete_artifact') {
                list.forEach(p => {
                    p.artifacts = p.artifacts.filter(a => a.id !== pl.id);
                });
            } else if (item.op === 'set_placements') {
                const proj = list.find(x => (pl.project_id && x.id === pl.project_id) || (pl.project_slug && x.slug === pl.project_slug));
                if (proj) {
                    proj.placements = pl.placements || [];
                    if (pl.auto_public && proj.placements.some(x => x.is_visible !== false)) {
                        proj.is_public = true;
                    }
                }
            } else if (item.op === 'merge_projects') {
                applyInMemoryMerge(list, pl.source_id, pl.source_slug, pl.target_id, pl.target_slug, pl);
            }
        }
        return list;
    }

    function applyInMemoryMerge(list, srcId, srcSlug, tgtId, tgtSlug, opts = {}) {
        const sIdx = list.findIndex(x => (srcId && x.id === srcId) || (srcSlug && x.slug === srcSlug));
        const tIdx = list.findIndex(x => (tgtId && x.id === tgtId) || (tgtSlug && x.slug === tgtSlug));
        if (sIdx < 0 || tIdx < 0 || sIdx === tIdx) return false;
        const src = list[sIdx];
        const tgt = list[tIdx];

        const seenUrls = new Set((tgt.artifacts || []).map(a => a.url).filter(Boolean));
        const seenGfids = new Set((tgt.artifacts || []).map(a => a.gdrive_file_id).filter(Boolean));
        tgt.artifacts = [...(tgt.artifacts || [])];
        (src.artifacts || []).forEach(a => {
            if (seenUrls.has(a.url) || (a.gdrive_file_id && seenGfids.has(a.gdrive_file_id))) return;
            tgt.artifacts.push(a);
            if (a.url) seenUrls.add(a.url);
            if (a.gdrive_file_id) seenGfids.add(a.gdrive_file_id);
        });

        const seenSlots = new Set((tgt.placements || []).map(p => `${p.page_slug}.${p.section_slot}`));
        tgt.placements = [...(tgt.placements || [])];
        (src.placements || []).forEach(p => {
            const key = `${p.page_slug}.${p.section_slot}`;
            if (!seenSlots.has(key)) {
                tgt.placements.push(p);
                seenSlots.add(key);
            }
        });

        tgt.tags = Array.from(new Set([...(tgt.tags || []), ...(src.tags || [])]));
        tgt.tech_stack = Array.from(new Set([...(tgt.tech_stack || []), ...(src.tech_stack || [])]));
        const kw = [...(tgt.keywords || []), ...(src.keywords || [])];
        if (opts.add_alias !== false) {
            if (src.title) kw.push(src.title);
            if (src.slug) kw.push(src.slug);
        }
        tgt.keywords = Array.from(new Set(kw.filter(Boolean)));
        const seenPubs = new Set((tgt.publications || []).map(pb => pb.id || pb.title));
        tgt.publications = [...(tgt.publications || [])];
        (src.publications || []).forEach(pb => {
            const k = pb.id || pb.title;
            if (!seenPubs.has(k)) { tgt.publications.push(pb); seenPubs.add(k); }
        });
        const years = [tgt.year_start, tgt.year_end, src.year_start, src.year_end].filter(y => Number.isFinite(Number(y)) && Number(y) > 1900).map(Number);
        if (years.length) { tgt.year_start = Math.min(...years); tgt.year_end = Math.max(...years); }
        if (opts.append_summary && src.short_summary && !(tgt.full_description || '').includes(src.short_summary)) {
            tgt.full_description = `${tgt.full_description || tgt.short_summary || ''}\n\n[Merged from ${src.title}]: ${src.short_summary}`.trim();
        }
        tgt.updated_at = new Date().toISOString();
        list.splice(sIdx, 1);
        return true;
    }

    async function probeLiveProjectsServer() {
        const host = window.location.hostname;
        if (host !== '127.0.0.1' && host !== 'localhost') return false;
        try {
            const resp = await fetch('/api/health', { cache: 'no-store' });
            if (!resp.ok) return false;
            const data = await resp.json();
            if (data && data.csrf_token) {
                portalServerCsrfToken = data.csrf_token;
            }
            return Boolean(data && data.ok);
        } catch (e) {
            return false;
        }
    }

    function populatePlacementDropdown() {
        const sel = document.getElementById('projects-slot-filter');
        if (!sel) return;
        const current = sel.value;
        const slots = portalProjectsState.placementSlots || [];
        sel.innerHTML = '<option value="">All Website Placement Slots</option>' + slots.map(s => {
            const val = `${s.page_slug}.${s.section_slot}`;
            return `<option value="${escapeHtml(val)}">${escapeHtml(s.label)}</option>`;
        }).join('');
        if (current) sel.value = current;
    }

    function updateProjectsModeUI() {
        const badge = document.getElementById('projects-mode-badge');
        const watchBtn = document.getElementById('projects-watch-btn');
        const syncBtn = document.getElementById('projects-sync-btn');
        const unlockCard = document.getElementById('projects-unlock-card');
        const hasGhPat = Boolean((localStorage.getItem(GITHUB_PAT_KEY) || '').trim());
        const repoName = localStorage.getItem(GITHUB_REPO_KEY) || 'iebeid/iebeid.github.io';
        if (badge) {
            if (portalProjectsState.liveMode) {
                badge.textContent = 'SQLite Live Mode (localhost)';
                badge.className = 'px-2.5 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/15 text-emerald-300 border border-emerald-500/40';
            } else if (hasGhPat) {
                badge.textContent = `GitHub Direct Publish (${repoName})`;
                badge.className = 'px-2.5 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/15 text-emerald-300 border border-emerald-500/40';
            } else {
                badge.textContent = 'Static Mode (Add GitHub PAT in Settings)';
                badge.className = 'px-2.5 py-0.5 rounded-full text-[10px] font-mono bg-amber-500/15 text-amber-300 border border-amber-500/40';
            }
        }
        if (watchBtn) watchBtn.classList.toggle('hidden', !portalProjectsState.liveMode);
        if (syncBtn) syncBtn.classList.toggle('hidden', !portalProjectsState.liveMode);
        if (unlockCard) unlockCard.classList.toggle('hidden', portalProjectsState.liveMode || portalProjectsState.unlocked);
        updatePatchBadge();
    }

    function hydrateBundleState(bundle) {
        portalProjectsState.projects = portalProjectsState.liveMode
            ? (bundle.projects || [])
            : applyLocalPatchOpsToMemory(bundle.projects || []);
        portalProjectsState.placementSlots = bundle.placement_slots || (window.__SITE_DATABASE && window.__SITE_DATABASE.site_placement_slots) || [];
        portalProjectsState.driveRoots = bundle.drive_scan_roots || [];
        portalProjectsState.driveRuns = bundle.drive_scan_runs || [];
        portalProjectsState.unlocked = true;
        populatePlacementDropdown();
        renderPortalProjectsHub();
    }

    window.unlockPortalProjectsBundle = async function (event) {
        if (event) event.preventDefault();
        const passEl = document.getElementById('projects-unlock-pass');
        const pass = (passEl && passEl.value.trim()) || portalSessionPasscode || vaultMasterPassword;
        if (!pass) return;
        const enc = getEncryptedProjectsBlob();
        if (!enc) {
            showPortalToast('Encrypted project bundle not found in portal_data.js.', 'error');
            return;
        }
        const plain = await decryptSqliteVaultEntry(enc, pass);
        if (!plain) {
            showPortalToast('Invalid passcode for encrypted project catalog.', 'error');
            return;
        }
        portalSessionPasscode = pass;
        try { sessionStorage.setItem(SESSION_PASS_KEY, pass); } catch (e) { }
        if (passEl) passEl.value = '';
        hydrateBundleState(JSON.parse(plain));
        updateProjectsModeUI();
        showPortalToast(`Unlocked ${portalProjectsState.projects.length} master projects`);
    };

    window.__initPortalProjectsHub = async function () {
        if (portalProjectsState._initPromise) {
            return portalProjectsState._initPromise;
        }
        const run = (async () => {
            if (!portalProjectsState.backendChecked) {
                const isLive = await probeLiveProjectsServer();
                portalProjectsState.liveMode = isLive;
                portalProjectsState.backendChecked = true;
            }
            if (portalProjectsState.liveMode) {
                try {
                    const resp = await fetch('/api/projects', { cache: 'no-store' });
                    const data = await resp.json();
                    if (data && data.ok) {
                        hydrateBundleState(data);
                    }
                } catch (e) {
                    portalProjectsState.liveMode = false;
                }
            }
            if (!portalProjectsState.liveMode && !portalProjectsState.unlocked) {
                const plainBundle = getPlaintextProjectsBundle();
                if (plainBundle) {
                    hydrateBundleState(plainBundle);
                } else {
                    const enc = getEncryptedProjectsBlob();
                    const decrypted = enc ? await decryptMasterProjectsWithCandidates() : null;
                    if (decrypted && decrypted.bundle) {
                        portalSessionPasscode = decrypted.passcode;
                        try { sessionStorage.setItem(SESSION_PASS_KEY, decrypted.passcode); } catch (e) { }
                        hydrateBundleState(decrypted.bundle);
                    }
                    if (!portalProjectsState.unlocked && window.__SITE_DATABASE && Array.isArray(window.__SITE_DATABASE.projects)) {
                        portalProjectsState.projects = applyLocalPatchOpsToMemory(
                            window.__SITE_DATABASE.projects.map(p => ({ ...p, is_public: true, discovery_status: p.discovery_status || 'canonical' }))
                        );
                        portalProjectsState.placementSlots = window.__SITE_DATABASE.site_placement_slots || [];
                        if (!enc) portalProjectsState.unlocked = true;
                        populatePlacementDropdown();
                    }
                }
            }
            updateProjectsModeUI();
            renderPortalProjectsHub();
        })();
        portalProjectsState._initPromise = run;
        try {
            return await run;
        } finally {
            if (portalProjectsState._initPromise === run) {
                portalProjectsState._initPromise = null;
            }
        }
    };

    window.setPortalProjectsStatusFilter = function (statusKey) {
        portalProjectsState.statusFilter = statusKey;
        portalProjectsState.page = 1;
        document.querySelectorAll('#projects-status-pills .proj-pill').forEach(btn => {
            const active = btn.getAttribute('data-pfilter') === statusKey;
            btn.className = active
                ? 'proj-pill active px-3 py-1 rounded-full bg-sky-600 text-white font-semibold'
                : 'proj-pill px-3 py-1 rounded-full bg-slate-800 text-slate-300 hover:bg-slate-700';
        });
        renderPortalProjectsHub();
    };

    window.onPortalProjectsFilterChange = function () {
        portalProjectsState.search = (document.getElementById('projects-search-input')?.value || '').trim().toLowerCase();
        portalProjectsState.slotFilter = document.getElementById('projects-slot-filter')?.value || '';
        portalProjectsState.kindFilter = document.getElementById('projects-kind-filter')?.value || '';
        portalProjectsState.page = 1;
        renderPortalProjectsHub();
    };

    window.goToProjectsPage = function (pageNum) {
        portalProjectsState.page = Math.max(1, pageNum);
        renderPortalProjectsHub();
    };

    function getFilteredPortalProjects() {
        const q = portalProjectsState.search;
        const sf = portalProjectsState.statusFilter;
        const slotF = portalProjectsState.slotFilter;
        const kindF = portalProjectsState.kindFilter;

        return portalProjectsState.projects.filter(p => {
            const visiblePlacements = (p.placements || []).filter(pl => pl.is_visible !== false);
            if (sf === 'placed' && visiblePlacements.length === 0) return false;
            if (sf === 'discovered' && p.discovery_status !== 'discovered') return false;
            if (sf === 'public' && !p.is_public) return false;
            if (sf === 'private' && p.is_public) return false;
            if (kindF && (p.project_kind || '').toLowerCase() !== kindF.toLowerCase()) return false;
            if (slotF && !visiblePlacements.some(pl => `${pl.page_slug}.${pl.section_slot}` === slotF)) return false;
            if (q) {
                const hay = [
                    p.title, p.slug, p.tagline, p.short_summary, p.category, p.project_kind,
                    ...(p.tags || []),
                    ...(p.artifacts || []).map(a => `${a.label} ${a.gdrive_path || ''} ${a.url || ''}`),
                ].join(' ').toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });
    }

    function renderPortalProjectsHub() {
        const listEl = document.getElementById('projects-list-container');
        const pagEl = document.getElementById('projects-pagination-bar');
        if (!listEl) return;

        const all = portalProjectsState.projects || [];
        const publicCnt = all.filter(p => p.is_public).length;
        const discCnt = all.filter(p => p.discovery_status === 'discovered').length;
        const gdriveCnt = all.reduce((acc, p) => acc + (p.artifacts || []).filter(a => a.storage_source === 'gdrive').length, 0);
        const placeCnt = all.reduce((acc, p) => acc + (p.placements || []).filter(pl => pl.is_visible !== false).length, 0);

        const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
        setTxt('proj-stat-total', all.length);
        setTxt('proj-stat-public', publicCnt);
        setTxt('proj-stat-discovered', discCnt);
        setTxt('proj-stat-gdrive', gdriveCnt);
        setTxt('proj-stat-placements', placeCnt);

        if (!portalProjectsState.unlocked && !portalProjectsState.liveMode && all.length === 0) {
            listEl.innerHTML = '';
            if (pagEl) pagEl.innerHTML = '';
            return;
        }

        const filtered = getFilteredPortalProjects();
        const sizeVal = document.getElementById('projects-page-size')?.value || 'all';
        const pageSize = (sizeVal === 'all') ? Math.max(1, filtered.length) : Math.max(1, Number(sizeVal) || 50);

        const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
        if (portalProjectsState.page > totalPages) portalProjectsState.page = totalPages;
        const start = (portalProjectsState.page - 1) * pageSize;
        const slice = filtered.slice(start, start + pageSize);
        setTxt('projects-result-count', filtered.length ? `Showing ${start + 1}–${start + slice.length} of ${filtered.length} (${all.length} total)` : `Showing 0 of ${all.length}`);

        const hubSelectedIds = (portalProjectsState.selectedIds ||= new Set());
        const existingSet = new Set(all.map(p => String(p.id)));
        Array.from(hubSelectedIds).forEach(idStr => {
            if (!existingSet.has(idStr)) hubSelectedIds.delete(idStr);
        });

        window.updateHubBulkBar = function () {
            const bar = document.getElementById('projects-bulk-bar');
            const cnt = document.getElementById('projects-bulk-count');
            const n = (portalProjectsState.selectedIds || new Set()).size;
            if (cnt) cnt.textContent = String(n);
            if (bar) bar.classList.toggle('hidden', n < 1);
        };

        window.toggleHubProjectSelection = function (id, checked) {
            const set = (portalProjectsState.selectedIds ||= new Set());
            const key = String(id);
            if (checked) set.add(key);
            else set.delete(key);
            updateHubBulkBar();
        };

        window.clearHubProjectSelection = function () {
            if (portalProjectsState.selectedIds) portalProjectsState.selectedIds.clear();
            updateHubBulkBar();
            renderPortalProjectsHub();
        };

        window.openBulkManualMerge = function () {
            const ids = Array.from(portalProjectsState.selectedIds || []).map(Number).filter(Boolean);
            openManualMergeModal(ids[0] || null, ids);
        };

        if (slice.length === 0) {
            listEl.innerHTML = '<div class="bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center text-xs text-slate-400">No projects match the current filter.</div>';
            if (pagEl) pagEl.innerHTML = '';
            updateHubBulkBar();
            return;
        }

        listEl.innerHTML = slice.map(p => {
            const visSlots = (p.placements || []).filter(pl => pl.is_visible !== false);
            const slotPills = visSlots.length
                ? visSlots.map(pl => `<span class="px-2 py-0.5 rounded-full text-[10px] font-mono bg-sky-500/15 text-sky-300 border border-sky-500/30">${escapeHtml(pl.page_slug)}.${escapeHtml(pl.section_slot)}</span>`).join('')
                : '<span class="text-[11px] text-slate-500 italic">Not placed on website yet</span>';

            const pubBadge = p.is_public
                ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">PUBLIC</span>'
                : '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-800 text-slate-400 border border-slate-700">PRIVATE</span>';

            const statusBadge = p.discovery_status === 'discovered'
                ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-mono bg-amber-500/15 text-amber-300 border border-amber-500/30">discovered</span>'
                : `<span class="px-2 py-0.5 rounded-full text-[10px] font-mono bg-slate-800 text-slate-300">${escapeHtml(p.discovery_status || 'canonical')}</span>`;

            const driveLink = p.gdrive_primary_url || ((p.artifacts || []).find(a => a.storage_source === 'gdrive') || {}).url || '';
            const safeId = JSON.stringify(p.id);
            const isChecked = hubSelectedIds.has(String(p.id)) ? 'checked' : '';

            return `
                <article class="bg-slate-900 border border-slate-800 hover:border-slate-700 rounded-2xl p-4 shadow transition">
                    <div class="flex flex-col md:flex-row md:items-start justify-between gap-3">
                        <div class="pt-1 flex-shrink-0">
                            <input type="checkbox" ${isChecked} onchange='toggleHubProjectSelection(${safeId}, this.checked)' class="w-4 h-4 accent-teal-500 rounded cursor-pointer" title="Select for multi-project merge" />
                        </div>
                        <div class="space-y-1.5 min-w-0 flex-1">
                            <div class="flex flex-wrap items-center gap-2">
                                ${pubBadge}
                                ${statusBadge}
                                <span class="px-2 py-0.5 rounded-full text-[10px] font-mono bg-teal-500/10 text-teal-300 border border-teal-500/30">${escapeHtml(p.project_kind || 'research')}</span>
                                <span class="text-[11px] font-mono text-slate-500">${escapeHtml(p.slug)}</span>
                            </div>
                            <h3 class="text-base font-bold text-white truncate">${escapeHtml(p.title)}</h3>
                            <p class="text-xs text-slate-400 line-clamp-2">${escapeHtml(p.short_summary || p.tagline || '')}</p>
                            <div class="flex flex-wrap items-center gap-1.5 pt-1">
                                <span class="text-[10px] uppercase tracking-wider text-slate-500 mr-1">Website Cards:</span>
                                ${slotPills}
                            </div>
                        </div>
                        <div class="flex flex-wrap md:flex-col items-end gap-2 flex-shrink-0">
                            <div class="flex items-center gap-1.5">
                                ${driveLink ? `<a href="${escapeHtml(driveLink)}" target="_blank" rel="noopener noreferrer" class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300 text-xs font-semibold flex items-center gap-1"><i class="fab fa-google-drive"></i> Drive (${(p.artifacts || []).length})</a>` : `<span class="px-2.5 py-1.5 rounded-lg bg-slate-950 text-slate-500 text-xs">${(p.artifacts || []).length} artifacts</span>`}
                                <button type="button" onclick='openProjectEditorModal(${safeId})' class="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold flex items-center gap-1"><i class="fas fa-edit"></i> Edit / Place</button>
                                <button type="button" onclick='openManualMergeModal(${safeId})' class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-teal-600/80 text-slate-300 hover:text-white text-xs font-semibold" title="Merge into another project"><i class="fas fa-code-branch"></i></button>
                                <button type="button" onclick='deletePortalProject(${safeId})' class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-rose-600/80 text-slate-300 hover:text-white text-xs" title="Delete project"><i class="fas fa-trash"></i></button>
                            </div>
                        </div>
                    </div>
                </article>
            `;
        }).join('');
        updateHubBulkBar();

        if (pagEl) {
            if (totalPages <= 1) {
                pagEl.innerHTML = '';
            } else {
                pagEl.innerHTML = `
                    <button type="button" onclick="goToProjectsPage(${portalProjectsState.page - 1})" ${portalProjectsState.page <= 1 ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs text-slate-300 disabled:opacity-40">Prev</button>
                    <span class="text-xs font-mono text-slate-400">Page ${portalProjectsState.page} / ${totalPages}</span>
                    <button type="button" onclick="goToProjectsPage(${portalProjectsState.page + 1})" ${portalProjectsState.page >= totalPages ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs text-slate-300 disabled:opacity-40">Next</button>
                `;
            }
        }
    }

    function renderEditorPlacementCheckboxes(proj) {
        const grid = document.getElementById('pe-placements-grid');
        if (!grid) return;
        const activeSet = new Set(
            ((proj && proj.placements) || [])
                .filter(pl => pl.is_visible !== false)
                .map(pl => `${pl.page_slug}.${pl.section_slot}`)
        );
        const slots = portalProjectsState.placementSlots || [];
        grid.innerHTML = slots.map(s => {
            const key = `${s.page_slug}.${s.section_slot}`;
            const checked = activeSet.has(key) ? 'checked' : '';
            return `
                <label class="flex items-start gap-2 p-2 rounded-lg bg-slate-900 border border-slate-800 hover:border-sky-500/40 cursor-pointer text-[11px] text-slate-300">
                    <input type="checkbox" class="pe-placement-cb accent-sky-500 mt-0.5" data-page="${escapeHtml(s.page_slug)}" data-slot="${escapeHtml(s.section_slot)}" ${checked} />
                    <span><strong class="text-white">${escapeHtml(s.page_slug)}.${escapeHtml(s.section_slot)}</strong><br/><span class="text-slate-400 text-[10px]">${escapeHtml(s.label)}</span></span>
                </label>
            `;
        }).join('');
    }

    function renderEditorArtifactsList(proj) {
        const listEl = document.getElementById('pe-artifacts-list');
        if (!listEl) return;
        const arts = (proj && proj.artifacts) || [];
        if (!arts.length) {
            listEl.innerHTML = '<div class="text-xs text-slate-500 italic">No artifacts linked yet.</div>';
            return;
        }
        listEl.innerHTML = arts.map((a, idx) => {
            const safeArtId = JSON.stringify(a.id != null ? a.id : idx);
            const srcBadge = a.storage_source === 'gdrive'
                ? '<span class="px-1.5 py-0.5 rounded text-[10px] bg-sky-500/15 text-sky-300 font-mono">gdrive</span>'
                : `<span class="px-1.5 py-0.5 rounded text-[10px] bg-slate-800 text-slate-400 font-mono">${escapeHtml(a.storage_source || 'repo')}</span>`;
            const pubChecked = a.is_public !== false ? 'checked' : '';
            return `
                <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs">
                    <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-2">
                            ${srcBadge}
                            <span class="font-semibold text-white truncate">${escapeHtml(a.label)}</span>
                            <span class="text-[10px] font-mono text-slate-500">${escapeHtml(a.type)}</span>
                        </div>
                        <a href="${escapeHtml(a.url)}" target="_blank" rel="noopener noreferrer" class="text-[11px] text-sky-400 hover:underline truncate block">${escapeHtml(a.gdrive_path || a.url)}</a>
                    </div>
                    <div class="flex items-center gap-2 flex-shrink-0">
                        <label class="inline-flex items-center gap-1 text-[11px] text-emerald-300 cursor-pointer">
                            <input type="checkbox" ${pubChecked} onchange='toggleArtifactPublic(${safeArtId}, this.checked)' class="accent-emerald-500" /> Public
                        </label>
                        <button type="button" onclick='deleteArtifactFromEditor(${safeArtId})' class="px-2 py-1 rounded bg-slate-800 hover:bg-rose-600/80 text-slate-300 hover:text-white text-[11px]"><i class="fas fa-trash"></i></button>
                    </div>
                </div>
            `;
        }).join('');
    }

    window.openProjectEditorModal = function (projectId) {
        const proj = projectId != null ? portalProjectsState.projects.find(p => p.id === projectId) : null;
        portalProjectsState.editingProjectId = proj ? proj.id : null;

        document.getElementById('proj-modal-heading').textContent = proj ? `Edit: ${proj.title}` : 'Create New Project';
        document.getElementById('pe-id').value = proj ? String(proj.id) : '';
        document.getElementById('pe-title').value = proj ? proj.title : '';
        document.getElementById('pe-slug').value = proj ? proj.slug : '';
        document.getElementById('pe-kind').value = (proj && proj.project_kind) || 'research';
        document.getElementById('pe-category').value = (proj && proj.category) || 'AI & Life Sciences';
        document.getElementById('pe-status').value = (proj && proj.status) || 'Active';
        document.getElementById('pe-discovery').value = (proj && proj.discovery_status) || 'canonical';
        document.getElementById('pe-year-start').value = (proj && proj.year_start) || '';
        document.getElementById('pe-year-end').value = (proj && proj.year_end) || '';
        document.getElementById('pe-order').value = (proj && proj.display_order != null) ? proj.display_order : 50;
        document.getElementById('pe-public').checked = proj ? Boolean(proj.is_public) : false;
        document.getElementById('pe-tagline').value = (proj && proj.tagline) || '';
        document.getElementById('pe-summary').value = (proj && proj.short_summary) || '';
        document.getElementById('pe-description').value = (proj && proj.full_description) || '';
        document.getElementById('pe-tech').value = ((proj && proj.tech_stack) || []).join(', ');
        document.getElementById('pe-tags').value = ((proj && proj.tags) || []).join(', ');
        document.getElementById('pe-org').value = (proj && (proj.grant_award || proj.institution_or_org)) || '';

        renderEditorPlacementCheckboxes(proj);
        const artSec = document.getElementById('pe-artifacts-section');
        if (artSec) artSec.classList.toggle('hidden', !proj);
        if (proj) renderEditorArtifactsList(proj);

        const modal = document.getElementById('project-editor-modal');
        modal.classList.remove('hidden');
        modal.classList.add('flex');
    };

    window.closeProjectEditorModal = function () {
        const modal = document.getElementById('project-editor-modal');
        if (modal) {
            modal.classList.add('hidden');
            modal.classList.remove('flex');
        }
    };

    window.submitProjectEditorForm = async function (event) {
        event.preventDefault();
        const idRaw = document.getElementById('pe-id').value;
        const existingProj = idRaw
            ? (portalProjectsState.projects || []).find(p => String(p.id) === String(idRaw))
            : null;

        const placements = [];
        document.querySelectorAll('#pe-placements-grid .pe-placement-cb:checked').forEach((cb, idx) => {
            const pg = cb.getAttribute('data-page');
            const sl = cb.getAttribute('data-slot');
            const prevPl = existingProj && Array.isArray(existingProj.placements)
                ? existingProj.placements.find(x => x.page_slug === pg && x.section_slot === sl)
                : null;
            placements.push({
                page_slug: pg,
                section_slot: sl,
                card_variant: prevPl ? prevPl.card_variant : undefined,
                display_order: prevPl && prevPl.display_order != null ? prevPl.display_order : (idx + 1) * 10,
                is_visible: true,
            });
        });

        const orgInputVal = document.getElementById('pe-org').value.trim();
        let instOrgVal = orgInputVal;
        let grantAwardVal = existingProj ? (existingProj.grant_award || '') : '';
        if (existingProj && existingProj.grant_award && orgInputVal === existingProj.grant_award) {
            instOrgVal = existingProj.institution_or_org || '';
            grantAwardVal = existingProj.grant_award;
        } else if (!existingProj && /nsf|nih|grant|award|\$/i.test(orgInputVal)) {
            grantAwardVal = orgInputVal;
        }

        const isHomeFeatured = placements.some(pl => pl.page_slug === 'home' && pl.section_slot === 'featured');
        const isSfCatalog = placements.some(pl => pl.page_slug === 'storefront' && pl.section_slot === 'catalog');

        const payload = {
            ...(existingProj ? {
                domain_stage: existingProj.domain_stage,
                keywords: existingProj.keywords,
                code_snippet: existingProj.code_snippet,
                license_model: existingProj.license_model,
                price_display: existingProj.price_display,
                storefront_category: existingProj.storefront_category,
                gdrive_primary_folder_id: existingProj.gdrive_primary_folder_id,
                gdrive_primary_url: existingProj.gdrive_primary_url,
                source_origin: existingProj.source_origin,
                confidence_score: existingProj.confidence_score,
            } : {}),
            id: idRaw ? Number(idRaw) : null,
            title: document.getElementById('pe-title').value.trim(),
            slug: document.getElementById('pe-slug').value.trim(),
            project_kind: document.getElementById('pe-kind').value,
            category: document.getElementById('pe-category').value.trim() || 'General Portfolio',
            status: document.getElementById('pe-status').value.trim(),
            discovery_status: document.getElementById('pe-discovery').value,
            year_start: document.getElementById('pe-year-start').value || null,
            year_end: document.getElementById('pe-year-end').value || null,
            display_order: Number(document.getElementById('pe-order').value || 50),
            is_public: document.getElementById('pe-public').checked || placements.length > 0,
            is_featured: isHomeFeatured || Boolean(existingProj && existingProj.is_featured && placements.length === 0),
            is_storefront: isSfCatalog || Boolean(existingProj && existingProj.is_storefront && placements.length === 0),
            tagline: document.getElementById('pe-tagline').value.trim(),
            short_summary: document.getElementById('pe-summary').value.trim(),
            full_description: document.getElementById('pe-description').value.trim(),
            tech_stack: document.getElementById('pe-tech').value.split(',').map(s => s.trim()).filter(Boolean),
            tags: document.getElementById('pe-tags').value.split(',').map(s => s.trim()).filter(Boolean),
            institution_or_org: instOrgVal,
            grant_award: grantAwardVal,
            placements,
            auto_public: true,
        };

        if (portalProjectsState.liveMode) {
            const resp = await portalServerPost('/api/projects/save', payload);
            const data = await resp.json();
            if (!data.ok) {
                showPortalToast(data.error || 'Failed to save project', 'error');
                return;
            }
            hydrateBundleState(data);
            showPortalToast(`Saved "${payload.title}" to SQLite content.db`);
        } else {
            if (!payload.id) payload.id = -Date.now();
            if (!payload.slug) payload.slug = payload.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
            pushStagedPatchOp('save_project', payload);
            pushStagedPatchOp('set_placements', { project_id: payload.id, project_slug: payload.slug, placements, auto_public: true });
            portalProjectsState.projects = applyLocalPatchOpsToMemory(portalProjectsState.projects);
            renderPortalProjectsHub();
            showPortalToast(`Staged "${payload.title}" locally (Export Patch JSON or Publish to GitHub)`);
        }
        closeProjectEditorModal();
    };

    window.deletePortalProject = async function (projectId) {
        const proj = portalProjectsState.projects.find(p => p.id === projectId);
        if (!proj || !confirm(`Delete "${proj.title}" from the master projects database?`)) return;
        if (portalProjectsState.liveMode) {
            const resp = await portalServerPost('/api/projects/delete', { id: proj.id, slug: proj.slug });
            const data = await resp.json();
            if (data.ok) hydrateBundleState(data);
            showPortalToast(`Deleted "${proj.title}" from content.db`);
        } else {
            if (proj.slug) {
                try {
                    const delSlugs = JSON.parse(localStorage.getItem(DELETED_PROJ_SLUGS_KEY) || '[]');
                    if (!delSlugs.includes(proj.slug)) delSlugs.push(proj.slug);
                    localStorage.setItem(DELETED_PROJ_SLUGS_KEY, JSON.stringify(delSlugs));
                } catch (e) { }
            }
            pushStagedPatchOp('delete_project', { id: proj.id, slug: proj.slug });
            portalProjectsState.projects = applyLocalPatchOpsToMemory(portalProjectsState.projects);
            renderPortalProjectsHub();
            showPortalToast(`Staged deletion of "${proj.title}"`);
        }
    };

    window.addArtifactFromEditor = async function () {
        const proj = portalProjectsState.projects.find(p => p.id === portalProjectsState.editingProjectId);
        if (!proj) return;
        const type = document.getElementById('pa-type').value;
        const label = document.getElementById('pa-label').value.trim();
        const url = document.getElementById('pa-url').value.trim();
        if (!label || !url) {
            showPortalToast('Provide both an artifact label and Drive/URL/path.', 'warn');
            return;
        }
        const payload = {
            project_id: proj.id,
            project_slug: proj.slug,
            type,
            label,
            url,
            is_public: Boolean(proj.is_public),
        };
        if (portalProjectsState.liveMode) {
            const resp = await portalServerPost('/api/artifacts/save', payload);
            const data = await resp.json();
            if (data.ok) {
                hydrateBundleState(data);
                const updated = portalProjectsState.projects.find(p => p.id === proj.id);
                renderEditorArtifactsList(updated);
            }
        } else {
            payload.id = -Date.now();
            pushStagedPatchOp('save_artifact', payload);
            portalProjectsState.projects = applyLocalPatchOpsToMemory(portalProjectsState.projects);
            const updated = portalProjectsState.projects.find(p => p.id === proj.id);
            renderEditorArtifactsList(updated);
        }
        document.getElementById('pa-label').value = '';
        document.getElementById('pa-url').value = '';
        showPortalToast(`Linked artifact "${label}"`);
    };

    window.toggleArtifactPublic = async function (artifactId, isPublic) {
        const proj = portalProjectsState.projects.find(p => p.id === portalProjectsState.editingProjectId);
        if (!proj) return;
        const art = (proj.artifacts || []).find(a => a.id === artifactId);
        if (!art) return;
        const payload = { ...art, project_id: proj.id, project_slug: proj.slug, is_public: isPublic };
        if (portalProjectsState.liveMode) {
            const resp = await portalServerPost('/api/artifacts/save', payload);
            const data = await resp.json();
            if (data.ok) hydrateBundleState(data);
        } else {
            pushStagedPatchOp('save_artifact', payload);
            portalProjectsState.projects = applyLocalPatchOpsToMemory(portalProjectsState.projects);
        }
        showPortalToast(`Artifact "${art.label}" marked ${isPublic ? 'PUBLIC' : 'PRIVATE'}`);
    };

    window.deleteArtifactFromEditor = async function (artifactId) {
        const proj = portalProjectsState.projects.find(p => p.id === portalProjectsState.editingProjectId);
        if (!proj) return;
        if (portalProjectsState.liveMode) {
            const resp = await portalServerPost('/api/artifacts/delete', { id: artifactId });
            const data = await resp.json();
            if (data.ok) {
                hydrateBundleState(data);
                const updated = portalProjectsState.projects.find(p => p.id === proj.id);
                renderEditorArtifactsList(updated);
            }
        } else {
            pushStagedPatchOp('delete_artifact', { id: artifactId });
            portalProjectsState.projects = applyLocalPatchOpsToMemory(portalProjectsState.projects);
            const updated = portalProjectsState.projects.find(p => p.id === proj.id);
            renderEditorArtifactsList(updated);
        }
        showPortalToast('Removed artifact');
    };

    window.exportPortalProjectPatch = function () {
        const ops = getStagedPatchOps();
        const payload = {
            _format: 'portal_project_patch_v1',
            _exported_at: new Date().toISOString(),
            operations: ops,
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'portal_project_patch.json';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showPortalToast(`Exported ${ops.length} change(s) -> run apply_portal_patch.py`);
    };

    window.triggerPortalSiteSync = async function () {
        if (!portalProjectsState.liveMode) return;
        const btn = document.getElementById('projects-sync-btn');
        const origHtml = btn ? btn.innerHTML : '';
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Syncing...'; }
        try {
            const resp = await portalServerPost('/api/sync', { export_only: true });
            const data = await resp.json();
            showPortalToast(data.ok ? 'Website bundles synced & verified!' : 'Sync reported errors (check terminal)', data.ok ? 'success' : 'error');
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = origHtml || '<i class="fas fa-database"></i> Local SQLite Sync'; }
        }
    };

    window.triggerPortalDriveWatch = async function () {
        if (!portalProjectsState.liveMode) return;
        const btn = document.getElementById('projects-watch-btn');
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Scanning Drive...'; }
        try {
            const resp = await portalServerPost('/api/discover', { mode: 'watch' });
            const data = await resp.json();
            if (data.ok) hydrateBundleState(data);
            showPortalToast(data.ok ? 'Drive watch scan complete & synced!' : 'Drive scan failed (check terminal)', data.ok ? 'success' : 'error');
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fab fa-google-drive"></i> Scan Drive Updates'; }
        }
    };

    // -------------------------------------------------------------------------
    // 19. 2FA GATEWAY DRIVE SYNC & GITHUB PUBLIC PUBLISH
    // -------------------------------------------------------------------------
    function initAuthGatewaySettings() {
        const urlEl = document.getElementById('settings-gateway-url');
        const badge = document.getElementById('gateway-status-badge');
        const savedUrl = getAuthGatewayUrl();

        if (urlEl) urlEl.value = savedUrl;
        if (badge) {
            if (savedUrl && getStoredSessionToken()) {
                badge.textContent = '2FA Active ✓';
                badge.className = 'text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/40';
            } else if (savedUrl) {
                badge.textContent = 'URL Configured';
                badge.className = 'text-[10px] font-mono px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/40';
            } else {
                badge.textContent = 'Not Configured';
                badge.className = 'text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700';
            }
        }
    }

    window.saveAuthGatewayUrl = function () {
        const urlEl = document.getElementById('settings-gateway-url');
        const msg = document.getElementById('gateway-save-msg');
        try {
            const saved = setAuthGatewayUrl(urlEl ? urlEl.value : '');
            const loginInput = document.getElementById('login-gateway-url-input');
            if (loginInput) loginInput.value = saved;
            initAuthGatewaySettings();
            if (msg) {
                msg.className = 'text-xs text-emerald-400 block';
                msg.textContent = saved ? '2FA Gateway URL saved!' : '2FA Gateway URL cleared.';
            }
        } catch (err) {
            if (msg) {
                msg.className = 'text-xs text-rose-400 block';
                msg.textContent = err.message;
            }
        }
    };

    window.testAuthGatewayConnection = async function () {
        const urlEl = document.getElementById('settings-gateway-url');
        const msg = document.getElementById('gateway-save-msg');
        try {
            const saved = setAuthGatewayUrl(urlEl ? urlEl.value : getAuthGatewayUrl());
            if (!saved) {
                if (msg) { msg.className = 'text-xs text-amber-400 block'; msg.textContent = 'Enter your Google Apps Script /exec URL first.'; }
                return;
            }
            initAuthGatewaySettings();
            if (msg) { msg.className = 'text-xs text-sky-400 block'; msg.textContent = 'Pinging 2FA Gateway...'; }
            const ping = await gatewayPost({ action: 'ping' });
            if (msg) {
                if (ping && ping.ok && ping.configured && ping.hasBundleFile) {
                    msg.className = 'text-xs text-emerald-400 block';
                    msg.textContent = 'Gateway connected, TOTP 2FA active, and Drive private bundle verified ✓';
                } else if (ping && ping.ok) {
                    msg.className = 'text-xs text-amber-400 block';
                    msg.textContent = `Gateway reachable (configured=${Boolean(ping.configured)}, bundleFile=${Boolean(ping.hasBundleFile)}).`;
                } else {
                    msg.className = 'text-xs text-rose-400 block';
                    msg.textContent = (ping && ping.error) || 'Gateway ping failed.';
                }
            }
        } catch (err) {
            if (msg) {
                msg.className = 'text-xs text-rose-400 block';
                msg.textContent = `Connection failed: ${err.message}`;
            }
        }
    };

    async function buildPrivateSnapshotForExport(nowIso, publishOrigin) {
        const passcode = portalSessionPasscode || vaultMasterPassword || '';
        const deletedSlugs = JSON.parse(localStorage.getItem(DELETED_PROJ_SLUGS_KEY) || '[]');
        const masterBundle = {
            _published_from: publishOrigin || 'portal_drive_gateway',
            _generated_at: nowIso,
            projects: portalProjectsState.projects || [],
            placement_slots: portalProjectsState.placementSlots || [],
            drive_scan_roots: portalProjectsState.driveRoots || [],
            drive_scan_runs: portalProjectsState.driveRuns || [],
            deleted_project_slugs: deletedSlugs,
        };
        const baseSite = window.__SITE_DATABASE || {};
        const liveTasks = (typeof getStoredTasks === 'function' ? getStoredTasks() : (baseSite.portal_tasks || []))
            .map((t, idx) => ({
                ...t,
                id: t.id || (idx + 1),
                task_id: t.task_id || `task-${t.id || (idx + 1)}`,
                text: t.text || t.title || '',
                priority: t.priority || 'normal',
                done: Boolean(t.done),
                created_at: t.created_at || nowIso,
            }));
        const liveActiveScratch = localStorage.getItem(SCRATCHPAD_KEY);
        const liveScratchesArchive = typeof getScratchesDb === 'function'
            ? getScratchesDb()
            : ((baseSite.portal_scratches && baseSite.portal_scratches.archive) || []);
        const liveMessages = typeof getStoredMessages === 'function'
            ? getStoredMessages()
            : (baseSite.portal_messages || []);
        const liveYellowPages = typeof getYellowPages === 'function'
            ? getYellowPages()
            : (baseSite.portal_yellow_pages || []);

        const liveVault = { ...(baseSite.portal_vault || {}) };
        if (passcode && unlockedVaultSecrets && Object.keys(unlockedVaultSecrets).length > 0) {
            liveVault.master_passcode = {
                ...(await encryptSqliteVaultEntry(passcode, passcode)),
                description: (liveVault.master_passcode && liveVault.master_passcode.description) || 'Portal Master Passcode',
                updated_at: nowIso,
            };
            for (const [vk, plainVal] of Object.entries(unlockedVaultSecrets)) {
                if (vk === 'master_passcode' || typeof plainVal !== 'string') continue;
                liveVault[vk] = {
                    ...(await encryptSqliteVaultEntry(plainVal, passcode)),
                    description: (liveVault[vk] && liveVault[vk].description) || '',
                    updated_at: nowIso,
                };
            }
        }

        const portalBundle = {
            portal_tasks: liveTasks,
            portal_scratches: {
                active_buffer: liveActiveScratch !== null ? liveActiveScratch : ((baseSite.portal_scratches && baseSite.portal_scratches.active_buffer) || ''),
                archive: liveScratchesArchive,
            },
            portal_messages: liveMessages,
            portal_yellow_pages: liveYellowPages,
            portal_vault: liveVault,
            portal_passwords: getEncryptedVaultBlobs ? getEncryptedVaultBlobs() : (baseSite.portal_passwords || []),
            portal_projects_bundle: masterBundle,
            site_placement_slots: portalProjectsState.placementSlots || baseSite.site_placement_slots || [],
        };
        const bmPayload = buildBookmarksPublishPayload(nowIso);
        return { portalBundle, bmPayload };
    }

    window.savePrivateBundleToGateway = async function (opts = {}) {
        const silent = Boolean(opts && opts.silent);
        const nowIso = (opts && opts.nowIso) || new Date().toISOString();
        const publishOrigin = (opts && opts.publishOrigin) || 'portal_drive_gateway';
        const msg = document.getElementById('gateway-save-msg');
        const gwUrl = getAuthGatewayUrl();
        const token = getStoredSessionToken();
        const passcode = portalSessionPasscode || vaultMasterPassword || '';

        if (!gwUrl || !token) {
            const errTxt = 'Sign in through the 2FA Gateway first before syncing private data to Google Drive.';
            if (!silent) showPortalToast(errTxt, 'warn');
            if (msg) { msg.className = 'text-xs text-amber-400 block'; msg.textContent = errTxt; }
            return { ok: false, error: errTxt };
        }
        if (!passcode) {
            const errTxt = 'Active Master Passcode is required to encrypt the private bundle.';
            if (!silent) showPortalToast(errTxt, 'error');
            return { ok: false, error: errTxt };
        }

        try {
            if (msg && !silent) { msg.className = 'text-xs text-sky-400 block'; msg.textContent = 'Encrypting & syncing private portal bundle to Google Drive...'; }
            const { portalBundle, bmPayload } = await buildPrivateSnapshotForExport(nowIso, publishOrigin);
            const unified = {
                _schema: 'portal_private_bundle_v1',
                _generated_at: nowIso,
                _source: publishOrigin,
                portal_database: portalBundle,
                portal_bookmarks: bmPayload,
            };
            const encryptedBundle = await encryptPrivateBundleEnvelope(unified, passcode);
            const res = await gatewayPost({
                action: 'save_bundle',
                sessionToken: token,
                encryptedBundle,
            });
            if (!res || !res.ok) {
                throw new Error((res && res.error) || 'Failed to save encrypted bundle to Google Drive.');
            }
            window.PORTAL_BOOKMARKS = bmPayload;
            window.PORTAL_BOOKMARKS_DATA = bmPayload;
            Object.assign(window.__SITE_DATABASE, portalBundle);
            if (!silent) showPortalToast('Encrypted private portal bundle synced to Google Drive!');
            if (msg) { msg.className = 'text-xs text-emerald-400 block'; msg.textContent = `Encrypted Drive bundle synced (${new Date().toLocaleTimeString()}).`; }
            return { ok: true, portalBundle, bmPayload };
        } catch (err) {
            if (!silent) showPortalToast(`Drive sync failed: ${err.message}`, 'error');
            if (msg) { msg.className = 'text-xs text-rose-400 block'; msg.textContent = `Drive sync failed: ${err.message}`; }
            return { ok: false, error: err.message };
        }
    };

    function initGithubPublishSettings() {
        const repoEl = document.getElementById('settings-github-repo');
        const branchEl = document.getElementById('settings-github-branch');
        const patEl = document.getElementById('settings-github-pat');
        const badge = document.getElementById('github-pat-status-badge');

        const savedRepo = localStorage.getItem(GITHUB_REPO_KEY) || 'iebeid/iebeid.github.io';
        const savedBranch = localStorage.getItem(GITHUB_BRANCH_KEY) || 'master';
        const savedPat = localStorage.getItem(GITHUB_PAT_KEY) || '';

        if (repoEl) repoEl.value = savedRepo;
        if (branchEl) branchEl.value = savedBranch;
        if (patEl) patEl.value = savedPat;
        if (badge) {
            if (savedPat) {
                badge.textContent = 'Token Stored ✓';
                badge.className = 'text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/40';
            } else {
                badge.textContent = 'Not Configured';
                badge.className = 'text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700';
            }
        }
        updateProjectsModeUI();
    }

    window.toggleGithubPatVisibility = function () {
        const input = document.getElementById('settings-github-pat');
        const icon = document.getElementById('github-pat-eye-icon');
        if (!input) return;
        if (input.type === 'password') {
            input.type = 'text';
            if (icon) { icon.classList.remove('fa-eye'); icon.classList.add('fa-eye-slash'); }
        } else {
            input.type = 'password';
            if (icon) { icon.classList.remove('fa-eye-slash'); icon.classList.add('fa-eye'); }
        }
    };

    window.saveGithubPublishSettings = function () {
        const repo = (document.getElementById('settings-github-repo')?.value || 'iebeid/iebeid.github.io').trim();
        const branch = (document.getElementById('settings-github-branch')?.value || 'master').trim();
        const pat = (document.getElementById('settings-github-pat')?.value || '').trim();
        const msg = document.getElementById('github-pat-msg');

        localStorage.setItem(GITHUB_REPO_KEY, repo);
        localStorage.setItem(GITHUB_BRANCH_KEY, branch);
        if (pat) localStorage.setItem(GITHUB_PAT_KEY, pat);
        else localStorage.removeItem(GITHUB_PAT_KEY);

        initGithubPublishSettings();
        if (msg) {
            msg.className = 'text-xs text-emerald-400 block';
            msg.textContent = pat ? `GitHub Direct Publish configured for ${repo} (${branch}).` : 'GitHub token cleared.';
        }
    };

    window.clearGithubPublishSettings = function () {
        localStorage.removeItem(GITHUB_PAT_KEY);
        const patEl = document.getElementById('settings-github-pat');
        if (patEl) patEl.value = '';
        initGithubPublishSettings();
        const msg = document.getElementById('github-pat-msg');
        if (msg) {
            msg.className = 'text-xs text-slate-400 block';
            msg.textContent = 'GitHub token removed from browser storage.';
        }
    };

    window.testGithubPublishConnection = async function () {
        const repo = (document.getElementById('settings-github-repo')?.value || localStorage.getItem(GITHUB_REPO_KEY) || 'iebeid/iebeid.github.io').trim();
        const pat = (document.getElementById('settings-github-pat')?.value || localStorage.getItem(GITHUB_PAT_KEY) || '').trim();
        const msg = document.getElementById('github-pat-msg');
        if (!pat) {
            if (msg) { msg.className = 'text-xs text-amber-400 block'; msg.textContent = 'Enter a Fine-Grained GitHub PAT first.'; }
            return;
        }
        try {
            const resp = await fetch(`https://api.github.com/repos/${repo}`, {
                headers: { Authorization: `Bearer ${pat}`, Accept: 'application/vnd.github+json' },
            });
            const data = await resp.json();
            if (!resp.ok) throw new Error(data.message || `HTTP ${resp.status}`);
            const canPush = Boolean(data.permissions && data.permissions.push);
            if (msg) {
                msg.className = canPush ? 'text-xs text-emerald-400 block' : 'text-xs text-amber-400 block';
                msg.textContent = canPush
                    ? `Connected to ${data.full_name} (push permission verified ✓)`
                    : `Connected to ${data.full_name}, but push permission is missing.`;
            }
        } catch (err) {
            if (msg) { msg.className = 'text-xs text-rose-400 block'; msg.textContent = `Connection failed: ${err.message}`; }
        }
    };

    async function encryptSqliteVaultEntry(plaintextStr, passcode) {
        const enc = new TextEncoder();
        const salt = window.crypto.getRandomValues(new Uint8Array(16));
        const iv = window.crypto.getRandomValues(new Uint8Array(12));
        const keyMaterial = await window.crypto.subtle.importKey(
            'raw', enc.encode(passcode), { name: 'PBKDF2' }, false, ['deriveKey']
        );
        const aesKey = await window.crypto.subtle.deriveKey(
            { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
            keyMaterial,
            { name: 'AES-GCM', length: 256 },
            false,
            ['encrypt']
        );
        const encrypted = await window.crypto.subtle.encrypt(
            { name: 'AES-GCM', iv },
            aesKey,
            enc.encode(plaintextStr)
        );
        return {
            ciphertext: uint8ArrayToBase64(new Uint8Array(encrypted)),
            nonce: uint8ArrayToBase64(iv),
            salt: uint8ArrayToBase64(salt),
        };
    }

    function utf8ToBase64(str) {
        const bytes = new TextEncoder().encode(str);
        const chunk = 0x8000;
        let bin = '';
        for (let i = 0; i < bytes.length; i += chunk) {
            bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
        }
        return btoa(bin);
    }

    function buildBookmarksPublishPayload(nowIso) {
        const pinnedSet = new Set(getPinnedIds().map(String));
        const remSet = new Set(getRememberedIds().map(String));
        const usage = getUsageStats();

        const bookmarksList = getAllBookmarks().map(b => {
            const idStr = String(b.id);
            const cat = b.category || 'Bookmarks';
            const sub = b.subfolder || '';
            const clicks = (usage[idStr] && usage[idStr].count) ? Number(usage[idStr].count) : Number(b.clicks || 0);
            return {
                id: b.id,
                name: b.name,
                type: 'bookmark',
                url: b.url,
                domain: b.domain || sub || 'web',
                category: cat,
                subfolder: sub,
                path: b.path || (sub ? `${cat} > ${sub}` : cat),
                path_parts: sub ? [cat, sub] : [cat],
                ai_tags: b.ai_tags || '',
                favicon: b.favicon || '',
                pinned: pinnedSet.has(idStr),
                clicks,
                description: b.description || '',
                remembered: remSet.has(idStr),
            };
        });

        const categories = Array.from(new Set(bookmarksList.map(b => b.category))).sort();
        const categoryCounts = {};
        const foldersTree = {};
        bookmarksList.forEach(b => {
            categoryCounts[b.category] = (categoryCounts[b.category] || 0) + 1;
            const sub = b.subfolder || 'General';
            if (!foldersTree[b.category]) foldersTree[b.category] = {};
            if (!foldersTree[b.category][sub]) foldersTree[b.category][sub] = [];
            foldersTree[b.category][sub].push(b);
        });
        const topFolders = Object.keys(foldersTree).sort().map(catName => ({
            name: catName,
            type: 'folder',
            children: Object.keys(foldersTree[catName]).sort().map(subName => ({
                name: subName,
                type: 'folder',
                children: foldersTree[catName][subName],
            })),
        }));

        return {
            total_bookmarks: bookmarksList.length,
            categories,
            category_counts: categoryCounts,
            top_folders: topFolders,
            bookmarks: bookmarksList,
            _synced_from_sqlite: nowIso,
        };
    }

    function buildPublicContentPayload(nowIso) {
        const base = window.__SITE_DATABASE || {};
        const publicKeys = [
            'meta', 'navigation_menu', 'html_templates', 'stylesheets', 'pages',
            'documents', 'images', 'publications', 'site_placement_slots',
            'courses', 'contacts', 'xlpm_datasets',
        ];
        const out = {
            _generated_at: nowIso,
            _source: 'portal.html (Direct GitHub Publish)',
        };
        publicKeys.forEach(k => {
            if (base[k] !== undefined) out[k] = base[k];
        });

        out.projects = (portalProjectsState.projects || [])
            .filter(p => p.is_public)
            .sort((a, b) => (a.display_order || 0) - (b.display_order || 0))
            .map(p => ({
                id: p.id,
                slug: p.slug,
                title: p.title,
                tagline: p.tagline || '',
                short_summary: p.short_summary || '',
                full_description: p.full_description || '',
                category: p.category || 'General Portfolio',
                domain_stage: p.domain_stage || 'foundational',
                status: p.status || '',
                year_start: p.year_start || null,
                year_end: p.year_end || null,
                institution_or_org: p.institution_or_org || '',
                grant_award: p.grant_award || '',
                tech_stack: p.tech_stack || [],
                code_snippet: p.code_snippet || '',
                license_model: p.license_model || '',
                price_display: p.price_display || '',
                storefront_category: p.storefront_category || '',
                is_featured: Boolean(p.is_featured),
                is_storefront: Boolean(p.is_storefront),
                display_order: p.display_order || 0,
                project_kind: p.project_kind || 'research',
                keywords: p.keywords || [],
                artifacts: (p.artifacts || [])
                    .filter(a => a.is_public !== false)
                    .map(a => ({
                        type: a.type,
                        label: a.label,
                        url: a.url,
                        badge: a.badge || '',
                        document_id: a.document_id ?? null,
                        storage_source: a.storage_source || 'repo',
                    })),
                placements: (p.placements || [])
                    .filter(pl => pl.is_visible !== false)
                    .map(pl => ({
                        page_slug: pl.page_slug,
                        section_slot: pl.section_slot,
                        card_variant: pl.card_variant || 'research-cards',
                        display_order: pl.display_order || 0,
                        is_visible: true,
                    })),
                tags: p.tags || [],
                publications: p.publications || [],
            }));
        return out;
    }

    async function githubApiRequest(repo, pat, path, method = 'GET', bodyObj = null) {
        const opts = {
            method,
            headers: {
                Authorization: `Bearer ${pat}`,
                Accept: 'application/vnd.github+json',
            },
        };
        if (bodyObj !== null) {
            opts.headers['Content-Type'] = 'application/json';
            opts.body = JSON.stringify(bodyObj);
        }
        const resp = await fetch(`https://api.github.com/repos/${repo}/${path}`, opts);
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            throw new Error(data.message || `GitHub API ${method} ${path} failed (${resp.status})`);
        }
        return data;
    }

    window.publishPortalToGithub = async function () {
        const pat = (localStorage.getItem(GITHUB_PAT_KEY) || '').trim();
        const repo = (localStorage.getItem(GITHUB_REPO_KEY) || 'iebeid/iebeid.github.io').trim();
        const branch = (localStorage.getItem(GITHUB_BRANCH_KEY) || 'master').trim();

        if (!pat) {
            showPortalToast('Configure your GitHub Fine-Grained PAT in Settings & Security first.', 'warn');
            switchTab('tab-settings');
            return;
        }

        let passcode = portalSessionPasscode || vaultMasterPassword || '';
        if (!portalProjectsState.unlocked && getPlaintextProjectsBundle()) {
            hydrateBundleState(getPlaintextProjectsBundle());
        }
        if ((portalProjectsState.projects || []).length === 0) {
            showPortalToast('Refusing to publish an empty project catalog.', 'error');
            return;
        }

        const btn = document.getElementById('projects-github-publish-btn');
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Publishing...'; }

        try {
            const nowIso = new Date().toISOString();

            // 1. Build ONLY public website files (private portal data NEVER goes to public GitHub)
            const publicPayload = buildPublicContentPayload(nowIso);
            const publicJsonStr = JSON.stringify(publicPayload, null, 2);
            const publicJsStr = `window.__SITE_DATABASE = ${publicJsonStr};\n`;

            const files = [
                { path: 'data/public_content.json', content: publicJsonStr },
                { path: 'data/public_content.js', content: publicJsStr },
            ];

            // 2. Atomic multi-file commit via GitHub Git Data API (public content only)
            const refData = await githubApiRequest(repo, pat, `git/ref/heads/${branch}`);
            const latestCommitSha = refData.object.sha;
            const commitData = await githubApiRequest(repo, pat, `git/commits/${latestCommitSha}`);
            const baseTreeSha = commitData.tree.sha;

            const blobResults = await Promise.all(
                files.map(f =>
                    githubApiRequest(repo, pat, 'git/blobs', 'POST', {
                        content: utf8ToBase64(f.content),
                        encoding: 'base64',
                    }).then(res => ({ path: f.path, mode: '100644', type: 'blob', sha: res.sha }))
                )
            );

            const treeData = await githubApiRequest(repo, pat, 'git/trees', 'POST', {
                base_tree: baseTreeSha,
                tree: blobResults,
            });
            const newCommit = await githubApiRequest(repo, pat, 'git/commits', 'POST', {
                message: `Portal Public Publish: ${publicPayload.projects.length} public projects (${nowIso.slice(0, 19)}Z)`,
                tree: treeData.sha,
                parents: [latestCommitSha],
            });
            await githubApiRequest(repo, pat, `git/refs/heads/${branch}`, 'PATCH', {
                sha: newCommit.sha,
                force: false,
            });

            // 3. Sync encrypted private portal bundle (projects, bookmarks, tasks, vault) to Google Drive via 2FA Gateway
            let driveSyncOk = false;
            if (getAuthGatewayUrl() && getStoredSessionToken()) {
                const driveRes = await window.savePrivateBundleToGateway({
                    silent: true,
                    nowIso,
                    publishOrigin: 'portal_drive_gateway',
                });
                driveSyncOk = Boolean(driveRes && driveRes.ok);
            }

            // 4. Update local in-memory caches and clear pending diffs
            Object.assign(window.__SITE_DATABASE, publicPayload);
            localStorage.removeItem(PROJECT_PATCH_OPS_KEY);
            localStorage.removeItem(DELETED_PROJ_SLUGS_KEY);
            localStorage.removeItem(PORTAL_LOCAL_REENC_PROJ_KEY);
            localStorage.removeItem(CUSTOM_BM_KEY);
            localStorage.removeItem(DELETED_BM_KEY);
            updatePatchBadge();

            showPortalToast(
                driveSyncOk
                    ? `Published public site (${newCommit.sha.slice(0, 7)}) & synced encrypted vault to Drive!`
                    : `Published public site (${newCommit.sha.slice(0, 7)}) — note: sign in via 2FA Gateway to sync private Drive bundle.`
            );
        } catch (err) {
            console.error('[GitHub Publish Error]', err);
            showPortalToast(`GitHub publish failed: ${err.message}`, 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = '<i class="fab fa-github"></i> Publish to GitHub <span id="projects-pending-badge" class="hidden px-1.5 py-0.5 rounded bg-slate-950/40 text-[10px] font-mono">0</span>';
                updatePatchBadge();
            }
        }
    };

    // -------------------------------------------------------------------------
    // 20. SMART SEMANTIC ENTITY RESOLUTION & MANUAL MERGE ENGINE
    // -------------------------------------------------------------------------
    const ER_DISMISSED_KEY = 'portal_er_dismissed_pairs_v1';
    const ER_STOP_WORDS = new Set([
        'the', 'and', 'for', 'with', 'from', 'into', 'using', 'via', 'over', 'under',
        'project', 'projects', 'system', 'systems', 'tool', 'toolkit', 'engine', 'app',
        'application', 'web', 'website', 'suite', 'model', 'models', 'modeling',
        'discovered', 'workspace', 'drive', 'source', 'research', 'scholarship',
        'internal', 'manuscripts', 'presentations', 'images', 'videos', 'code', 'data',
        'artifacts', 'artifact', 'located', 'google', 'draft', 'final', 'old', 'new',
        'test', 'demo', 'exp', 'in', 'on', 'of', 'to', 'a', 'an',
        'computer', 'vision', 'graphics', 'human', 'interaction', 'career',
        'statement', 'relations', 'society', 'class', 'learning', 'dallas',
        'teaching', 'service', 'business', 'hobbies', 'education', 'artificial',
        'intelligence', 'software', 'engineering', 'science', 'sciences',
    ]);
    const ER_SYNONYMS = {
        coronavirus: 'covid', sarscov2: 'covid', kg: 'knowledgegraph', kge: 'knowledgegraph',
        gcn: 'gnn', digcn: 'gnn', directgcn: 'gnn', grapher: 'entityresolution', moder: 'entityresolution',
        ditk: 'dataintegration', kit: 'toolkit', realsense: 'rgbd', kinect: 'rgbd',
        odometry: 'slam', localization: 'slam', eyetracking: 'gaze', eye: 'gaze',
        ge: 'googleearth', earthviz: 'googleearth',
        cv: 'curriculumvitae', resume: 'curriculumvitae', llms: 'llm', biomedical: 'medical',
        med: 'medical', medgraph: 'pubmed', vrjuggler: 'vrj', vrj: 'vr',
    };

    let currentErCandidates = [];

    function erTokenizeCamel(text) {
        const s = String(text || '')
            .replace(/\.[A-Za-z0-9]{1,5}$/g, ' ')
            .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
            .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
            .replace(/[^A-Za-z0-9]+/g, ' ')
            .toLowerCase()
            .trim();
        return s ? s.split(/\s+/).filter(Boolean) : [];
    }

    function erCanonicalTokens(text) {
        const raw = erTokenizeCamel(text);
        const out = [];
        for (let i = 0; i < raw.length; i++) {
            if (i + 1 < raw.length) {
                const pair = raw[i] + raw[i + 1];
                if (pair === 'knowledgegraph' || pair === 'entityresolution' || pair === 'dataintegration' || pair === 'eyetracking' || pair === 'curriculumvitae' || pair === 'googleearth') {
                    out.push(pair);
                    i++;
                    continue;
                }
            }
            const mapped = ER_SYNONYMS[raw[i]] || raw[i];
            if (!ER_STOP_WORDS.has(mapped) && mapped.length >= 2) out.push(mapped);
        }
        return out;
    }

    function erCharNgrams(text, n = 3) {
        const clean = String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const counts = {};
        if (!clean) return counts;
        if (clean.length < n) { counts[clean] = 1; return counts; }
        for (let i = 0; i <= clean.length - n; i++) {
            const g = clean.slice(i, i + n);
            counts[g] = (counts[g] || 0) + 1;
        }
        return counts;
    }

    function erExtractAcronyms(rawTitle) {
        const explicit = new Set();
        const matches = String(rawTitle || '').match(/\b[A-Z][A-Z0-9]{1,7}\b/g) || [];
        matches.forEach(m => explicit.add(m.toLowerCase()));
        const toks = erTokenizeCamel(rawTitle).filter(t => !['the', 'and', 'of', 'for', 'in', 'to'].includes(t));
        const initials = new Set();
        if (toks.length >= 2 && toks.length <= 6) {
            initials.add(toks.map(t => t[0]).join(''));
        }
        return { explicit, initials };
    }

    function erCosine(vecA, vecB) {
        const keysA = Object.keys(vecA);
        const keysB = Object.keys(vecB);
        if (!keysA.length || !keysB.length) return 0;
        let dot = 0, normA = 0, normB = 0;
        for (const k of keysA) {
            const va = vecA[k];
            normA += va * va;
            if (vecB[k]) dot += va * vecB[k];
        }
        if (dot <= 0) return 0;
        for (const k of keysB) normB += vecB[k] * vecB[k];
        return (normA > 0 && normB > 0) ? dot / (Math.sqrt(normA) * Math.sqrt(normB)) : 0;
    }

    function getDismissedErSet() {
        try { return new Set(JSON.parse(localStorage.getItem(ER_DISMISSED_KEY) || '[]')); }
        catch (e) { return new Set(); }
    }

    function erPairKey(idA, idB) {
        const a = String(idA), b = String(idB);
        return a < b ? `${a}|${b}` : `${b}|${a}`;
    }

    function runSemanticEntityResolution(minScore = 0.45, topK = 50) {
        const projects = portalProjectsState.projects || [];
        const dismissed = getDismissedErSet();
        const nDocs = Math.max(1, projects.length);
        const df = {};

        const profiles = projects.map(p => {
            const artText = (p.artifacts || []).map(a => `${a.label || ''} ${a.gdrive_path || ''}`).join(' ');
            const urls = new Set((p.artifacts || []).map(a => a.url).filter(u => u && u.startsWith('http') && !u.includes('drive.google.com')));
            const titleToks = erCanonicalTokens(`${p.title} ${p.slug} ${(p.keywords || []).join(' ')}`);
            const bodyToks = erCanonicalTokens(`${p.tagline || ''} ${p.short_summary || ''} ${(p.tags || []).join(' ')} ${artText}`);
            const fullToks = [...titleToks, ...titleToks, ...titleToks, ...bodyToks];
            const tf = {};
            fullToks.forEach(t => { tf[t] = (tf[t] || 0) + 1; });
            Object.keys(tf).forEach(t => { df[t] = (df[t] || 0) + 1; });
            const acr = erExtractAcronyms(p.title);
            const keepPriority =
                (p.is_public ? 1000 : 0) +
                (p.discovery_status === 'canonical' ? 500 : p.discovery_status === 'reviewed' ? 100 : 0) +
                ((p.placements || []).filter(pl => pl.is_visible !== false).length * 50) +
                (p.artifacts || []).length;

            return {
                proj: p,
                titleTokSet: new Set(titleToks),
                gramVec: erCharNgrams(`${p.title} ${p.slug}`, 3),
                explicitAcr: acr.explicit,
                phraseInit: acr.initials,
                tf,
                urls,
                keepPriority,
            };
        });

        const idf = {};
        Object.keys(df).forEach(t => { idf[t] = Math.log((nDocs + 1) / (df[t] + 1)) + 1.0; });
        profiles.forEach(pr => {
            const vec = {};
            Object.keys(pr.tf).forEach(t => { vec[t] = pr.tf[t] * (idf[t] || 1.0); });
            pr.tfidf = vec;
        });

        const cands = [];
        for (let i = 0; i < profiles.length; i++) {
            const a = profiles[i];
            for (let j = i + 1; j < profiles.length; j++) {
                const b = profiles[j];
                if (dismissed.has(erPairKey(a.proj.id, b.proj.id))) continue;
                if (a.proj.project_kind === 'poetry' && b.proj.project_kind === 'poetry') {
                    if (erCosine(a.gramVec, b.gramVec) < 0.72) continue;
                }

                const tfidfSim = erCosine(a.tfidf, b.tfidf);
                const gramSim = erCosine(a.gramVec, b.gramVec);
                const sharedTitle = Array.from(a.titleTokSet).filter(t => b.titleTokSet.has(t));
                const unionSize = new Set([...a.titleTokSet, ...b.titleTokSet]).size;
                const titleJaccard = unionSize ? sharedTitle.length / unionSize : 0;

                const acrMatches = [
                    ...Array.from(a.explicitAcr).filter(x => b.phraseInit.has(x) || b.explicitAcr.has(x)),
                    ...Array.from(b.explicitAcr).filter(x => a.phraseInit.has(x)),
                ];
                const uniqueAcr = Array.from(new Set(acrMatches));
                const strongAcr = uniqueAcr.some(x => x.length >= 3);
                const sharedUrls = Array.from(a.urls).filter(u => b.urls.has(u));

                let score = 0.42 * tfidfSim + 0.28 * gramSim + 0.30 * titleJaccard;
                const reasons = [];
                if (strongAcr) {
                    score += 0.16;
                    reasons.push(`acronym:${uniqueAcr[0]}`);
                } else if (uniqueAcr.length && gramSim >= 0.35) {
                    score += 0.08;
                    reasons.push(`acronym:${uniqueAcr[0]}`);
                }
                if (sharedUrls.length) {
                    score += 0.25;
                    reasons.push('shared_external_url');
                }
                score = Math.min(0.99, score);
                if (score < minScore) continue;

                if (sharedTitle.length) reasons.push(`tokens:${sharedTitle.slice(0, 4).join(',')}`);
                if (gramSim >= 0.45) reasons.push(`char3:${gramSim.toFixed(2)}`);
                if (tfidfSim >= 0.35) reasons.push(`tfidf:${tfidfSim.toFixed(2)}`);

                const target = (a.keepPriority >= b.keepPriority) ? a.proj : b.proj;
                const source = (a.keepPriority >= b.keepPriority) ? b.proj : a.proj;
                cands.push({ score, source, target, reasons, aiVerdict: null });
            }
        }

        cands.sort((x, y) => (y.score - x.score) || ((y.target.artifacts || []).length - (x.target.artifacts || []).length));
        return cands.slice(0, topK);
    }

    window.openDuplicateResolverModal = function () {
        if (!portalProjectsState.unlocked && !portalProjectsState.liveMode && window.__SITE_DATABASE?.portal_projects_encrypted) {
            showPortalToast('Unlock the encrypted master portfolio first to scan all 228 projects.', 'warn');
        }
        const modal = document.getElementById('er-duplicates-modal');
        if (modal) { modal.classList.remove('hidden'); modal.classList.add('flex'); }
        runAndRenderErDuplicates();
    };

    window.closeDuplicateResolverModal = function () {
        const modal = document.getElementById('er-duplicates-modal');
        if (modal) { modal.classList.add('hidden'); modal.classList.remove('flex'); }
    };

    window.onErThresholdChange = function () {
        const val = document.getElementById('er-threshold-slider')?.value || '45';
        const lbl = document.getElementById('er-threshold-label');
        if (lbl) lbl.textContent = `${val}%`;
        runAndRenderErDuplicates();
    };

    window.runAndRenderErDuplicates = function () {
        const pct = Number(document.getElementById('er-threshold-slider')?.value || 45);
        currentErCandidates = runSemanticEntityResolution(pct / 100, 60);
        renderErDuplicatesList();
    };

    let currentErClusters = [];

    function canonicalPriorityScore(p) {
        return (p.is_public ? 1000 : 0)
            + (p.discovery_status === 'canonical' ? 500 : 0)
            + ((p.placements || []).length * 15)
            + ((p.artifacts || []).length * 2)
            + ((p.short_summary || '').length > 50 ? 20 : 0);
    }

    function buildErDuplicateClusters(candidates) {
        const active = (candidates || []).filter(c => c.aiVerdict?.verdict !== 'DISTINCT');
        const projMap = new Map();
        const pairEdges = [];
        active.forEach(c => {
            if (!c.source || !c.target) return;
            projMap.set(String(c.source.id), c.source);
            projMap.set(String(c.target.id), c.target);
            pairEdges.push(c);
        });

        // Sort strongest edges first (AI SAME_PROJECT first, then score) so union-find builds clean core clusters
        pairEdges.sort((x, y) => {
            const ax = x.aiVerdict?.verdict === 'SAME_PROJECT' ? 1 : 0;
            const ay = y.aiVerdict?.verdict === 'SAME_PROJECT' ? 1 : 0;
            return (ay - ax) || (y.score - x.score);
        });

        const parent = new Map();
        const sizeMap = new Map();
        projMap.forEach((_, k) => { parent.set(k, k); sizeMap.set(k, 1); });
        const find = k => {
            while (parent.get(k) !== k) {
                parent.set(k, parent.get(parent.get(k)));
                k = parent.get(k);
            }
            return k;
        };
        const union = (a, b) => {
            const ra = find(a), rb = find(b);
            if (ra === rb) return;
            const totalSize = (sizeMap.get(ra) || 1) + (sizeMap.get(rb) || 1);
            if (totalSize > 10) return; // guard against mega-chaining unrelated groups
            parent.set(rb, ra);
            sizeMap.set(ra, totalSize);
        };

        pairEdges.forEach(e => {
            union(String(e.source.id), String(e.target.id));
        });

        const groups = new Map();
        projMap.forEach((p, k) => {
            const root = find(k);
            if (!groups.has(root)) groups.set(root, { members: [], edges: [] });
            groups.get(root).members.push(p);
        });
        pairEdges.forEach(e => {
            const r1 = find(String(e.source.id));
            const r2 = find(String(e.target.id));
            if (r1 === r2 && groups.has(r1)) groups.get(r1).edges.push(e);
        });

        const clusters = [];
        groups.forEach(g => {
            if (g.members.length < 2) return;
            g.members.sort((a, b) => canonicalPriorityScore(b) - canonicalPriorityScore(a));
            const targetId = g.members[0].id;
            const maxScore = g.edges.reduce((mx, e) => Math.max(mx, e.score || 0), 0);
            const hasSameAi = g.edges.some(e => e.aiVerdict?.verdict === 'SAME_PROJECT');
            const reasonSet = new Set();
            g.edges.forEach(e => (e.reasons || []).forEach(r => reasonSet.add(r)));
            const aiNotes = g.edges.filter(e => e.aiVerdict).map(e => `${e.aiVerdict.verdict}: ${e.aiVerdict.reason || ''}`);
            clusters.push({
                members: g.members,
                edges: g.edges,
                targetId,
                checkedSourceIds: new Set(g.members.filter(m => m.id !== targetId).map(m => String(m.id))),
                maxScore,
                hasSameAi,
                reasons: Array.from(reasonSet).slice(0, 5),
                aiNote: aiNotes[0] || '',
            });
        });

        clusters.sort((a, b) => ((b.hasSameAi ? 1 : 0) - (a.hasSameAi ? 1 : 0)) || (b.members.length - a.members.length) || (b.maxScore - a.maxScore));
        return clusters;
    }

    function renderErDuplicatesList() {
        currentErClusters = buildErDuplicateClusters(currentErCandidates);
        const listEl = document.getElementById('er-duplicates-list');
        const cntEl = document.getElementById('er-candidate-count');
        const multiCount = currentErClusters.filter(cl => cl.members.length > 2).length;
        if (cntEl) cntEl.textContent = `${currentErClusters.length} cluster(s) (${currentErCandidates.length} pairs${multiCount ? `, ${multiCount} multi-way` : ''})`;
        if (!listEl) return;

        if (!currentErClusters.length) {
            listEl.innerHTML = '<div class="bg-slate-950/60 border border-slate-800 rounded-xl p-8 text-center text-xs text-slate-400">No duplicate clusters above this similarity threshold.</div>';
            return;
        }

        listEl.innerHTML = currentErClusters.map((cl, cIdx) => {
            const pctStr = `${(cl.maxScore * 100).toFixed(1)}%`;
            const scoreCls = cl.maxScore >= 0.70 ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                : cl.maxScore >= 0.55 ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                : 'bg-amber-500/20 text-amber-300 border-amber-500/40';
            const clusterBadge = cl.members.length > 2
                ? `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-teal-500/20 text-teal-300 border border-teal-500/40">${cl.members.length}-Way Cluster</span>`
                : `<span class="px-2 py-0.5 rounded-full text-[11px] font-mono bg-slate-800 text-slate-300">2-Way Pair</span>`;
            const aiBadge = cl.aiNote
                ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-mono ${cl.hasSameAi ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40' : 'bg-slate-800 text-slate-300 border border-slate-700'}">${escapeHtml(cl.aiNote)}</span>`
                : '';

            const checkedCount = Array.from(cl.checkedSourceIds).filter(id => id !== String(cl.targetId)).length;

            const memberRows = cl.members.map(m => {
                const isTarget = String(m.id) === String(cl.targetId);
                const isFoldChecked = !isTarget && cl.checkedSourceIds.has(String(m.id));
                const safeMid = escapeHtml(String(m.id));
                const roleBadge = isTarget
                    ? '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">KEEP TARGET</span>'
                    : (isFoldChecked
                        ? '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-500/15 text-rose-300 border border-rose-500/30">FOLD INTO TARGET</span>'
                        : '<span class="px-2 py-0.5 rounded text-[10px] font-mono bg-slate-800 text-slate-400">EXCLUDED</span>');

                return `
                    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-slate-900/90 border ${isTarget ? 'border-emerald-500/40' : (isFoldChecked ? 'border-rose-500/25' : 'border-slate-800 opacity-60')} rounded-lg p-3 text-xs">
                        <div class="flex items-start gap-2.5 min-w-0 flex-1">
                            <input type="checkbox" ${isFoldChecked ? 'checked' : ''} ${isTarget ? 'disabled' : ''} onchange="toggleErClusterSource(${cIdx}, '${safeMid}', this.checked)" class="mt-0.5 accent-rose-500 w-4 h-4 cursor-pointer flex-shrink-0" title="Include this duplicate in merge" />
                            <div class="min-w-0 flex-1 space-y-0.5">
                                <div class="flex flex-wrap items-center gap-1.5">
                                    ${roleBadge}
                                    <span class="font-bold text-white">${escapeHtml(m.title)}</span>
                                    <span class="font-mono text-[10px] text-slate-500">${escapeHtml(m.slug)}</span>
                                    <span class="text-[10px] text-slate-400">&bull; ${escapeHtml(m.discovery_status || 'canonical')} &bull; ${(m.artifacts || []).length} artifacts</span>
                                </div>
                                <p class="text-slate-400 text-[11px] line-clamp-1">${escapeHtml(m.short_summary || m.tagline || '')}</p>
                            </div>
                        </div>
                        <label class="inline-flex items-center gap-1.5 text-[11px] font-semibold ${isTarget ? 'text-emerald-300' : 'text-slate-400 hover:text-white'} cursor-pointer flex-shrink-0">
                            <input type="radio" name="er-target-c${cIdx}" ${isTarget ? 'checked' : ''} onchange="setErClusterTarget(${cIdx}, '${safeMid}')" class="accent-emerald-500" />
                            Keep as Target
                        </label>
                    </div>
                `;
            }).join('');

            return `
                <div class="bg-slate-950/80 border ${cl.members.length > 2 ? 'border-teal-500/40' : 'border-slate-800'} rounded-xl p-4 space-y-2.5">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <div class="flex flex-wrap items-center gap-2">
                            ${clusterBadge}
                            <span class="px-2.5 py-0.5 rounded-full text-[11px] font-mono font-bold border ${scoreCls}">${pctStr} Match</span>
                            <span class="text-[11px] font-mono text-slate-400">${escapeHtml(cl.reasons.join(' | '))}</span>
                            ${aiBadge}
                        </div>
                        <div class="flex items-center gap-1.5">
                            <button type="button" onclick="mergeErCluster(${cIdx})" ${checkedCount < 1 ? 'disabled' : ''} class="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-[11px] font-bold"><i class="fas fa-compress-arrows-alt mr-1"></i> Merge ${checkedCount} into Target</button>
                            <button type="button" onclick="dismissErCluster(${cIdx})" class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-rose-600/70 text-slate-400 hover:text-white text-[11px]">Dismiss</button>
                        </div>
                    </div>
                    <div class="space-y-2">${memberRows}</div>
                </div>
            `;
        }).join('');
    }

    window.toggleErClusterSource = function (cIdx, idStr, checked) {
        const cl = currentErClusters[cIdx];
        if (!cl) return;
        if (checked) cl.checkedSourceIds.add(String(idStr));
        else cl.checkedSourceIds.delete(String(idStr));
        // Update button/row visually without wiping cluster state
        renderErClustersPreservingState();
    };

    window.setErClusterTarget = function (cIdx, idStr) {
        const cl = currentErClusters[cIdx];
        if (!cl) return;
        const oldTarget = String(cl.targetId);
        cl.targetId = cl.members.find(m => String(m.id) === String(idStr))?.id || cl.targetId;
        cl.checkedSourceIds.delete(String(cl.targetId));
        if (oldTarget !== String(cl.targetId)) cl.checkedSourceIds.add(oldTarget);
        renderErClustersPreservingState();
    };

    function renderErClustersPreservingState() {
        // Re-render in-place without rebuilding clusters from scratch so user target/checkbox toggles persist
        const listEl = document.getElementById('er-duplicates-list');
        if (!listEl) return;
        const saved = currentErClusters.map(cl => ({
            targetId: cl.targetId,
            checkedSourceIds: new Set(cl.checkedSourceIds),
        }));
        renderErDuplicatesList();
        currentErClusters.forEach((cl, idx) => {
            if (saved[idx]) {
                const memberSet = new Set(cl.members.map(m => String(m.id)));
                if (memberSet.has(String(saved[idx].targetId))) cl.targetId = saved[idx].targetId;
                cl.checkedSourceIds = new Set(Array.from(saved[idx].checkedSourceIds).filter(id => id !== String(cl.targetId)));
            }
        });
        // Update HTML with restored selections directly by delegating to helper loop
        const cardsHtml = currentErClusters.map((cl, cIdx) => {
            const pctStr = `${(cl.maxScore * 100).toFixed(1)}%`;
            const scoreCls = cl.maxScore >= 0.70 ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                : cl.maxScore >= 0.55 ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                : 'bg-amber-500/20 text-amber-300 border-amber-500/40';
            const clusterBadge = cl.members.length > 2
                ? `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-teal-500/20 text-teal-300 border border-teal-500/40">${cl.members.length}-Way Cluster</span>`
                : `<span class="px-2 py-0.5 rounded-full text-[11px] font-mono bg-slate-800 text-slate-300">2-Way Pair</span>`;
            const aiBadge = cl.aiNote
                ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-mono ${cl.hasSameAi ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40' : 'bg-slate-800 text-slate-300 border border-slate-700'}">${escapeHtml(cl.aiNote)}</span>`
                : '';
            const checkedCount = Array.from(cl.checkedSourceIds).filter(id => id !== String(cl.targetId)).length;
            const memberRows = cl.members.map(m => {
                const isTarget = String(m.id) === String(cl.targetId);
                const isFoldChecked = !isTarget && cl.checkedSourceIds.has(String(m.id));
                const safeMid = escapeHtml(String(m.id));
                const roleBadge = isTarget
                    ? '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">KEEP TARGET</span>'
                    : (isFoldChecked
                        ? '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-500/15 text-rose-300 border border-rose-500/30">FOLD INTO TARGET</span>'
                        : '<span class="px-2 py-0.5 rounded text-[10px] font-mono bg-slate-800 text-slate-400">EXCLUDED</span>');
                return `
                    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-slate-900/90 border ${isTarget ? 'border-emerald-500/40' : (isFoldChecked ? 'border-rose-500/25' : 'border-slate-800 opacity-60')} rounded-lg p-3 text-xs">
                        <div class="flex items-start gap-2.5 min-w-0 flex-1">
                            <input type="checkbox" ${isFoldChecked ? 'checked' : ''} ${isTarget ? 'disabled' : ''} onchange="toggleErClusterSource(${cIdx}, '${safeMid}', this.checked)" class="mt-0.5 accent-rose-500 w-4 h-4 cursor-pointer flex-shrink-0" title="Include this duplicate in merge" />
                            <div class="min-w-0 flex-1 space-y-0.5">
                                <div class="flex flex-wrap items-center gap-1.5">
                                    ${roleBadge}
                                    <span class="font-bold text-white">${escapeHtml(m.title)}</span>
                                    <span class="font-mono text-[10px] text-slate-500">${escapeHtml(m.slug)}</span>
                                    <span class="text-[10px] text-slate-400">&bull; ${escapeHtml(m.discovery_status || 'canonical')} &bull; ${(m.artifacts || []).length} artifacts</span>
                                </div>
                                <p class="text-slate-400 text-[11px] line-clamp-1">${escapeHtml(m.short_summary || m.tagline || '')}</p>
                            </div>
                        </div>
                        <label class="inline-flex items-center gap-1.5 text-[11px] font-semibold ${isTarget ? 'text-emerald-300' : 'text-slate-400 hover:text-white'} cursor-pointer flex-shrink-0">
                            <input type="radio" name="er-target-c${cIdx}" ${isTarget ? 'checked' : ''} onchange="setErClusterTarget(${cIdx}, '${safeMid}')" class="accent-emerald-500" />
                            Keep as Target
                        </label>
                    </div>
                `;
            }).join('');
            return `
                <div class="bg-slate-950/80 border ${cl.members.length > 2 ? 'border-teal-500/40' : 'border-slate-800'} rounded-xl p-4 space-y-2.5">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <div class="flex flex-wrap items-center gap-2">
                            ${clusterBadge}
                            <span class="px-2.5 py-0.5 rounded-full text-[11px] font-mono font-bold border ${scoreCls}">${pctStr} Match</span>
                            <span class="text-[11px] font-mono text-slate-400">${escapeHtml(cl.reasons.join(' | '))}</span>
                            ${aiBadge}
                        </div>
                        <div class="flex items-center gap-1.5">
                            <button type="button" onclick="mergeErCluster(${cIdx})" ${checkedCount < 1 ? 'disabled' : ''} class="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-[11px] font-bold"><i class="fas fa-compress-arrows-alt mr-1"></i> Merge ${checkedCount} into Target</button>
                            <button type="button" onclick="dismissErCluster(${cIdx})" class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-rose-600/70 text-slate-400 hover:text-white text-[11px]">Dismiss</button>
                        </div>
                    </div>
                    <div class="space-y-2">${memberRows}</div>
                </div>
            `;
        }).join('');
        listEl.innerHTML = cardsHtml;
    }

    window.dismissErCluster = function (cIdx) {
        const cl = currentErClusters[cIdx];
        if (!cl) return;
        const set = getDismissedErSet();
        for (let i = 0; i < cl.members.length; i++) {
            for (let j = i + 1; j < cl.members.length; j++) {
                set.add(erPairKey(cl.members[i].id, cl.members[j].id));
            }
        }
        localStorage.setItem(ER_DISMISSED_KEY, JSON.stringify(Array.from(set)));
        const ids = new Set(cl.members.map(m => String(m.id)));
        currentErCandidates = currentErCandidates.filter(c => !(ids.has(String(c.source.id)) && ids.has(String(c.target.id))));
        renderErDuplicatesList();
    };

    window.mergeErCluster = async function (cIdx) {
        const cl = currentErClusters[cIdx];
        if (!cl) return;
        const sourcesToMerge = cl.members.filter(m => String(m.id) !== String(cl.targetId) && cl.checkedSourceIds.has(String(m.id)));
        if (!sourcesToMerge.length) {
            showPortalToast('Check at least one source duplicate to fold into the target.', 'warn');
            return;
        }
        let mergedCount = 0;
        const removedIds = new Set();
        for (let i = 0; i < sourcesToMerge.length; i++) {
            const isLast = i === sourcesToMerge.length - 1;
            const ok = await mergePortalProjects(sourcesToMerge[i].id, cl.targetId, {
                appendSummary: false,
                addAlias: true,
                deferRender: !isLast,
                silentToast: sourcesToMerge.length > 1,
            });
            if (ok) {
                mergedCount++;
                removedIds.add(String(sourcesToMerge[i].id));
            }
        }
        if (mergedCount > 0) {
            // Rebind project references in remaining candidates & drop deleted IDs while keeping existing AI verdicts
            const liveById = new Map((portalProjectsState.projects || []).map(p => [String(p.id), p]));
            currentErCandidates = currentErCandidates
                .filter(c => !removedIds.has(String(c.source.id)) && !removedIds.has(String(c.target.id)))
                .map(c => ({
                    ...c,
                    source: liveById.get(String(c.source.id)) || c.source,
                    target: liveById.get(String(c.target.id)) || c.target,
                }));
            renderErDuplicatesList();
            if (sourcesToMerge.length > 1) {
                const tgtTitle = liveById.get(String(cl.targetId))?.title || 'Target';
                showPortalToast(`Merged ${mergedCount} duplicate projects into "${tgtTitle}"!`);
            }
        }
    };

    window.clearDismissedErPairs = function () {
        localStorage.removeItem(ER_DISMISSED_KEY);
        runAndRenderErDuplicates();
        showPortalToast('Cleared dismissed duplicate pairs');
    };

    function setErProgressBanner(msg) {
        const el = document.getElementById('er-progress-banner');
        if (!el) return;
        if (!msg) {
            el.classList.add('hidden');
            el.textContent = '';
        } else {
            el.classList.remove('hidden');
            el.textContent = msg;
        }
    }

    function needsSemanticDescription(proj) {
        const s = (proj.short_summary || '').trim();
        return !s || s.startsWith('Discovered ') || s.length < 40;
    }

    function buildProjectPromptSnapshot(p) {
        const arts = (p.artifacts || []).slice(0, 8).map(a => `${a.type}: ${a.label}${a.gdrive_path ? ' [' + a.gdrive_path + ']' : ''}`);
        return {
            id: p.id,
            title: p.title,
            slug: p.slug,
            kind: p.project_kind || 'research',
            category: p.category || '',
            tagline: p.tagline || '',
            artifacts: arts,
        };
    }

    const sleepMs = ms => new Promise(resolve => setTimeout(resolve, ms));
    let _cachedGeminiFlashModels = null;
    let _stickyWorkingFlashModel = null;
    const _deprioritizedGeminiModels = new Set();

    async function discoverGeminiFlashModels(apiKey, preferred = 'gemini-2.5-flash') {
        const defaults = [
            _stickyWorkingFlashModel,
            preferred,
            'gemini-2.5-flash',
            'gemini-2.5-flash-lite',
            'gemini-3-flash-preview',
            'gemini-3-flash',
            'gemini-3.8-flash',
            'gemini-3.6-flash',
            'gemini-3.5-flash',
            'gemini-3.5-flash-lite',
        ];
        if (!_cachedGeminiFlashModels) {
            try {
                const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`);
                if (resp.ok) {
                    const data = await resp.json();
                    const available = (data.models || [])
                        .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
                        .map(m => String(m.name || '').replace(/^models\//, ''))
                        .filter(n => /flash/i.test(n) && !/image|audio|tts|live|thinking-exp|customtools|robotics|computer-use/i.test(n));
                    if (available.length) {
                        _cachedGeminiFlashModels = available;
                    }
                }
            } catch (e) { /* keep defaults */ }
        }
        const availSet = _cachedGeminiFlashModels ? new Set(_cachedGeminiFlashModels) : null;
        const prioritized = defaults.filter(m => m && (!availSet || availSet.has(m)));
        const extra = (_cachedGeminiFlashModels || []).filter(m => !prioritized.includes(m));
        const merged = Array.from(new Set([...prioritized, ...extra]));
        const list = merged.length ? merged : Array.from(new Set(defaults.filter(Boolean)));
        // Put models that failed earlier in this session at the end so subsequent batches don't repeat 503/404s
        return [
            ...list.filter(m => !_deprioritizedGeminiModels.has(m)),
            ...list.filter(m => _deprioritizedGeminiModels.has(m)),
        ];
    }

    function parseGeminiJsonPayload(txt) {
        const clean = String(txt || '').replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '').trim();
        try {
            return JSON.parse(clean);
        } catch (e) {
            const m = clean.match(/(\[[\s\S]*\]|\{[\s\S]*\})/);
            if (m) return JSON.parse(m[1]);
            throw e;
        }
    }

    async function callGeminiJson(apiKey, promptText, model = 'gemini-2.5-flash', onStatus = null, opts = null) {
        const candidates = await discoverGeminiFlashModels(apiKey, model);
        const timeoutMs = (opts && Number(opts.timeoutMs)) || 26000;
        const maxOutputTokens = (opts && Number(opts.maxOutputTokens)) || 8192;
        let lastErr = null;
        for (let mIdx = 0; mIdx < candidates.length; mIdx++) {
            const mdl = candidates[mIdx];
            const hasMoreModels = mIdx + 1 < candidates.length;
            const maxAttempts = hasMoreModels ? 1 : 3;
            let useThinkingCfg = true;
            for (let attempt = 1; attempt <= maxAttempts; attempt++) {
                const ctrl = new AbortController();
                const timer = setTimeout(() => ctrl.abort(new Error(`Gemini ${mdl} timed out after ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
                try {
                    const genCfg = { responseMimeType: 'application/json', maxOutputTokens };
                    if (useThinkingCfg) {
                        if (/^gemini-[34]/i.test(mdl)) {
                            genCfg.thinkingConfig = { thinkingLevel: 'low' };
                        } else if (/^gemini-2\.5/i.test(mdl) && !/lite/i.test(mdl)) {
                            genCfg.thinkingConfig = { thinkingBudget: 0 };
                        }
                    }
                    const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${mdl}:generateContent?key=${encodeURIComponent(apiKey)}`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        signal: ctrl.signal,
                        body: JSON.stringify({
                            contents: [{ parts: [{ text: promptText }] }],
                            generationConfig: genCfg,
                        }),
                    });
                    clearTimeout(timer);
                    const rawText = await resp.text();
                    let data = {};
                    try { data = JSON.parse(rawText); } catch (e) { data = {}; }
                    if (resp.ok) {
                        const txt = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
                        const parsed = parseGeminiJsonPayload(txt);
                        _stickyWorkingFlashModel = mdl;
                        _deprioritizedGeminiModels.delete(mdl);
                        return parsed;
                    }
                    const msg = data.error?.message || `Gemini HTTP ${resp.status}`;
                    lastErr = new Error(msg);

                    // If model rejects thinkingConfig, retry this same model immediately without thinkingConfig
                    if (resp.status === 400 && useThinkingCfg && /thinking/i.test(msg)) {
                        useThinkingCfg = false;
                        attempt--;
                        continue;
                    }
                    // Auth / permission errors are non-retryable
                    if (resp.status === 401 || resp.status === 403 || /api key not valid|permission denied|has not been used/i.test(msg)) {
                        throw lastErr;
                    }
                    // Model retired/not found -> mark deprioritized & move straight to next fallback model
                    if (resp.status === 404 || /no longer available|not found|not supported/i.test(msg)) {
                        _deprioritizedGeminiModels.add(mdl);
                        break;
                    }
                    // Transient server overload / rate limit -> quick failover when fallback exists
                    const isTransient = [429, 500, 502, 503, 504].includes(resp.status) || /unavailable|overloaded|high demand|resource exhausted|try again/i.test(msg);
                    if (isTransient) {
                        if (attempt < maxAttempts) {
                            const waitMs = hasMoreModels ? 650 : (1400 * Math.pow(2, attempt - 1));
                            if (onStatus) onStatus(`Gemini ${mdl} returned ${resp.status} — ${hasMoreModels ? 'quick retry' : 'retrying'}...`);
                            await sleepMs(waitMs);
                            continue;
                        }
                        _deprioritizedGeminiModels.add(mdl);
                        if (hasMoreModels) {
                            if (onStatus) onStatus(`Switching from ${mdl} (${resp.status}) to ${candidates[mIdx + 1]}...`);
                            break;
                        }
                    }
                    throw lastErr;
                } catch (err) {
                    clearTimeout(timer);
                    lastErr = err;
                    const msg = String(err?.message || err);
                    if (/api key not valid|permission denied|has not been used/i.test(msg)) {
                        throw err;
                    }
                    const isRetryable = err?.name === 'AbortError' || err?.name === 'TypeError' || err?.name === 'SyntaxError' || /timed out|failed to fetch|network|timeout|json|unexpected|unavailable|overloaded|high demand|429|503|500|502|504/i.test(msg);
                    if (isRetryable && attempt < maxAttempts) {
                        await sleepMs(700 * attempt);
                        continue;
                    }
                    if (hasMoreModels) {
                        _deprioritizedGeminiModels.add(mdl);
                        break;
                    }
                    if (!isRetryable) throw err;
                }
            }
        }
        throw lastErr || new Error('Gemini API call failed across all candidate Flash models');
    }

    window.aiDescribeSingleProject = async function () {
        const apiKey = (localStorage.getItem('gemini_api_key') || '').trim();
        if (!apiKey) {
            showPortalToast('Add your Gemini API Key in Settings & Security first.', 'warn');
            return;
        }
        const title = document.getElementById('pe-title')?.value.trim();
        if (!title) return;
        const proj = portalProjectsState.projects.find(p => p.id === portalProjectsState.editingProjectId) || {
            id: 0,
            title,
            slug: document.getElementById('pe-slug')?.value.trim() || '',
            project_kind: document.getElementById('pe-kind')?.value || 'research',
            category: document.getElementById('pe-category')?.value || '',
            artifacts: [],
        };
        const btn = document.getElementById('pe-ai-describe-btn');
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> Generating...'; }
        try {
            const snap = buildProjectPromptSnapshot({ ...proj, title });
            const prompt = `Generate a crisp, factual portfolio description for this project based strictly on its title, domain kind, Drive folder paths, and artifact filenames. Return JSON object: {"short_summary": "1-2 factual sentences", "tagline": "short 5-9 word subtitle", "tags": ["3-5 domain tags"], "keywords": ["acronyms, aliases, key concepts"]}.\n\n${JSON.stringify(snap)}`;
            const res = await callGeminiJson(apiKey, prompt);
            if (res.short_summary) document.getElementById('pe-summary').value = res.short_summary;
            if (res.tagline && !document.getElementById('pe-tagline').value.trim()) document.getElementById('pe-tagline').value = res.tagline;
            if (Array.isArray(res.tags) && !document.getElementById('pe-tags').value.trim()) document.getElementById('pe-tags').value = res.tags.join(', ');
            showPortalToast('Generated semantic summary via Gemini');
        } catch (err) {
            showPortalToast(`AI Describe failed: ${err.message}`, 'error');
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-magic mr-1"></i> AI Describe'; }
        }
    };

    window.aiEnrichPortalProjects = async function () {
        const apiKey = (localStorage.getItem('gemini_api_key') || '').trim();
        if (!apiKey) {
            showPortalToast('Add your Gemini API Key in Settings & Security first.', 'warn');
            return;
        }
        const targets = (portalProjectsState.projects || []).filter(needsSemanticDescription);
        if (!targets.length) {
            showPortalToast('All projects already have semantic descriptions!');
            return;
        }
        const btn = document.getElementById('er-ai-enrich-btn');
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> Enriching...'; }

        let enrichedCount = 0;
        let completedBatches = 0;
        const BATCH_SIZE = 18;
        const batches = [];
        for (let i = 0; i < targets.length; i += BATCH_SIZE) {
            batches.push(targets.slice(i, i + BATCH_SIZE));
        }

        async function processEnrichBatch(batch, bIdx) {
            const snaps = batch.map(buildProjectPromptSnapshot);
            const prompt = `You are curating Dr. Islam Akef Ebeid's academic, software, and creative portfolio. For each project below, infer what it is from its title, kind, Google Drive path, and artifact filenames (do not invent fake metrics or grants). Return a JSON array matching every input id: [{"id": number, "short_summary": "1-2 clear factual sentences", "tagline": "short 5-9 word subtitle", "tags": ["3-5 tags"], "keywords": ["acronyms, aliases, key domain concepts"]}].\n\n${JSON.stringify(snaps)}`;
            const raw = await callGeminiJson(apiKey, prompt, 'gemini-3.8-flash', msg => {
                setErProgressBanner(`Batch ${bIdx + 1}/${batches.length}: ${msg}`);
            });
            const arr = Array.isArray(raw)
                ? raw
                : (raw && typeof raw === 'object' ? (raw.projects || raw.items || raw.results || Object.values(raw).find(Array.isArray) || []) : []);
            const byId = new Map(arr.map(r => [String(r.id), r]));
            const stagedBatch = [];

            for (const p of batch) {
                const r = byId.get(String(p.id));
                if (!r || !r.short_summary) continue;
                const mergedTags = Array.from(new Set([...(p.tags || []), ...(r.tags || [])].filter(Boolean)));
                const mergedKw = Array.from(new Set([...(p.keywords || []), ...(r.keywords || [])].filter(Boolean)));
                const updated = {
                    ...p,
                    short_summary: r.short_summary,
                    full_description: (!p.full_description || p.full_description.startsWith('Discovered ')) ? r.short_summary : p.full_description,
                    tagline: (!p.tagline || p.tagline.startsWith('Drive Source:')) ? (r.tagline || p.tagline) : p.tagline,
                    tags: mergedTags,
                    keywords: mergedKw,
                    updated_at: new Date().toISOString(),
                };
                if (portalProjectsState.liveMode) {
                    await portalServerPost('/api/projects/save', updated);
                } else {
                    const { artifacts: _a, placements: _pl, publications: _pb, ...compactPayload } = updated;
                    stagedBatch.push({ op: 'save_project', payload: compactPayload });
                }
                Object.assign(p, updated);
                enrichedCount++;
            }
            if (!portalProjectsState.liveMode && stagedBatch.length) {
                pushStagedPatchOpsBatch(stagedBatch);
            }
            completedBatches++;
            setErProgressBanner(`Enriching via ${_stickyWorkingFlashModel || 'Gemini Flash'}: ${enrichedCount} / ${targets.length} projects (${completedBatches}/${batches.length} batches)...`);
        }

        try {
            setErProgressBanner(`Starting fast batch enrichment (${targets.length} projects in ${batches.length} batches)...`);
            // Warm batch 0 first so _stickyWorkingFlashModel locks onto the fastest healthy model
            if (batches.length > 0) {
                await processEnrichBatch(batches[0], 0);
            }
            // Process remaining batches 4 at a time cleanly
            for (let b = 1; b < batches.length; b += 4) {
                const chunk = batches.slice(b, b + 4).map((bt, idx) => processEnrichBatch(bt, b + idx));
                await Promise.all(chunk);
            }
            if (!portalProjectsState.liveMode) {
                portalProjectsState.projects = applyLocalPatchOpsToMemory(portalProjectsState.projects);
            }
            renderPortalProjectsHub();
            setErProgressBanner(`Enriched ${enrichedCount} project descriptions & keywords via ${_stickyWorkingFlashModel || 'Gemini'}! Now click "2. AI Semantic Match".`);
            showPortalToast(`Enriched ${enrichedCount} projects with Gemini semantic descriptions`);
        } catch (err) {
            if (!portalProjectsState.liveMode && enrichedCount > 0) {
                portalProjectsState.projects = applyLocalPatchOpsToMemory(portalProjectsState.projects);
                renderPortalProjectsHub();
            }
            const remaining = Math.max(0, targets.length - enrichedCount);
            setErProgressBanner(`Enriched ${enrichedCount} projects before pause (${remaining} left): ${err.message}. Click "1. AI Enrich Descriptions" to resume remaining.`);
            showPortalToast(`AI enrichment paused (${enrichedCount} saved): ${err.message}`, 'error');
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-magic mr-1"></i> 1. AI Enrich Descriptions'; }
        }
    };

    function cosineDense(a, b) {
        let dot = 0, na = 0, nb = 0;
        for (let i = 0; i < a.length; i++) {
            dot += a[i] * b[i];
            na += a[i] * a[i];
            nb += b[i] * b[i];
        }
        return (na > 0 && nb > 0) ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
    }

    const EMB_CACHE_KEY = 'portal_project_embeddings_v1';

    function hashString32(str) {
        let h = 2166136261;
        for (let i = 0; i < str.length; i++) {
            h ^= str.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        return (h >>> 0).toString(36);
    }

    function buildProjectEmbeddingText(p) {
        const artPaths = (p.artifacts || []).slice(0, 6).map(a => a.gdrive_path || a.label).join('; ');
        return `${p.title} (${p.slug}) | Kind: ${p.project_kind || ''} | Category: ${p.category || ''} | ${p.tagline || ''} | ${p.short_summary || ''} | Tags: ${(p.tags || []).join(', ')} | Keywords: ${(p.keywords || []).join(', ')} | Artifacts: ${artPaths}`.slice(0, 1800);
    }

    async function waitWithErCountdown(totalSeconds, prefixMsg) {
        for (let s = Math.max(1, Math.ceil(totalSeconds)); s > 0; s--) {
            setErProgressBanner(`${prefixMsg} (${s}s)...`);
            await sleepMs(1000);
        }
    }

    window.aiRunFullSemanticEntityResolution = async function () {
        const apiKey = (localStorage.getItem('gemini_api_key') || '').trim();
        if (!apiKey) {
            showPortalToast('Add your Gemini API Key in Settings & Security first.', 'warn');
            return;
        }
        const projects = portalProjectsState.projects || [];
        if (projects.length < 2) return;

        const btn = document.getElementById('er-ai-embed-btn');
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> Embedding...'; }

        try {
            const dismissed = getDismissedErSet();
            let embCache = {};
            try { embCache = JSON.parse(localStorage.getItem(EMB_CACHE_KEY) || '{}') || {}; } catch (e) { embCache = {}; }

            const embeddings = new Array(projects.length);
            const missingIndices = [];
            const texts = projects.map(buildProjectEmbeddingText);
            const hashes = texts.map(hashString32);

            projects.forEach((p, idx) => {
                const key = p.slug || String(p.id);
                const cached = embCache[key];
                if (cached && cached.h === hashes[idx] && Array.isArray(cached.v) && cached.v.length) {
                    embeddings[idx] = cached.v;
                } else {
                    missingIndices.push(idx);
                }
            });

            const EMB_BATCH = 45; // Stay comfortably under Free Tier 100 embed requests/min limit
            const FREE_TIER_SAFE_RPM = 90;
            const embModels = ['gemini-embedding-001', 'gemini-embedding-2'];
            let activeEmbModel = embModels[0];
            let windowStart = Date.now();
            let sentInWindow = 0;

            for (let m = 0; m < missingIndices.length; m += EMB_BATCH) {
                const batchIndices = missingIndices.slice(m, m + EMB_BATCH);
                if (sentInWindow > 0 && sentInWindow + batchIndices.length > FREE_TIER_SAFE_RPM) {
                    const elapsedMs = Date.now() - windowStart;
                    if (elapsedMs < 62000) {
                        const waitSec = Math.ceil((62000 - elapsedMs) / 1000);
                        await waitWithErCountdown(waitSec, `Free Tier quota pause (${projects.length - missingIndices.length + m}/${projects.length} embedded) — auto-resuming in`);
                    }
                    windowStart = Date.now();
                    sentInWindow = 0;
                }

                const cachedDone = projects.length - missingIndices.length + m;
                setErProgressBanner(`Computing Gemini semantic embeddings (${cachedDone}/${projects.length}, ${missingIndices.length - m} uncached left)...`);

                let data = null;
                let lastErr = null;
                for (const em of (m === 0 ? embModels : [activeEmbModel])) {
                    const requests = batchIndices.map(idx => ({
                        model: `models/${em}`,
                        content: { parts: [{ text: texts[idx] }] },
                        taskType: 'SEMANTIC_SIMILARITY',
                        outputDimensionality: 256,
                    }));
                    let modelDone = false;
                    for (let attempt = 1; attempt <= 6; attempt++) {
                        const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${em}:batchEmbedContents?key=${encodeURIComponent(apiKey)}`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ requests }),
                        });
                        const parsed = await resp.json().catch(() => ({}));
                        if (resp.ok) {
                            data = parsed;
                            activeEmbModel = em;
                            modelDone = true;
                            sentInWindow += batchIndices.length;
                            break;
                        }
                        const msg = parsed.error?.message || `Embedding HTTP ${resp.status}`;
                        lastErr = new Error(msg);
                        if (resp.status === 401 || resp.status === 403 || /api key not valid|permission denied|has not been used/i.test(msg)) {
                            throw lastErr;
                        }
                        if (resp.status === 404 || /no longer available|not found|not supported/i.test(msg)) {
                            break;
                        }
                        if ([429, 500, 502, 503, 504].includes(resp.status) && attempt < 6) {
                            const retryMatch = msg.match(/retry in\s*([\d.]+)\s*s/i);
                            if (resp.status === 429) {
                                const waitSec = retryMatch ? (Math.ceil(Number(retryMatch[1])) + 2) : Math.min(62, 15 * attempt);
                                await waitWithErCountdown(waitSec, `Free Tier embedding limit (100/min) at ${cachedDone}/${projects.length} — auto-retrying in`);
                                windowStart = Date.now();
                                sentInWindow = 0;
                            } else {
                                const waitMs = 1500 * Math.pow(2, attempt - 1);
                                setErProgressBanner(`Embedding ${em} returned ${resp.status} — retrying (${attempt}/6)...`);
                                await sleepMs(waitMs);
                            }
                            continue;
                        }
                        break;
                    }
                    if (modelDone) break;
                }
                if (!data) throw lastErr || new Error('Embedding call failed');

                const vecs = data.embeddings || [];
                batchIndices.forEach((projIdx, k) => {
                    const vals = (vecs[k]?.values || []).map(v => Math.round(v * 10000) / 10000);
                    embeddings[projIdx] = vals;
                    const pKey = projects[projIdx].slug || String(projects[projIdx].id);
                    embCache[pKey] = { h: hashes[projIdx], v: vals };
                });
                try { localStorage.setItem(EMB_CACHE_KEY, JSON.stringify(embCache)); } catch (e) { }
            }

            // Compute all-pairs semantic embedding cosine similarity + keep top 40 pairs
            setErProgressBanner('Scoring all pairs by Gemini embedding similarity & verifying top candidates with Gemini LLM...');
            const heuristicMap = new Map();
            runSemanticEntityResolution(0.20, 400).forEach(c => {
                heuristicMap.set(erPairKey(c.source.id, c.target.id), c);
            });

            const semPairs = [];
            for (let i = 0; i < projects.length; i++) {
                const va = embeddings[i];
                if (!va || !va.length) continue;
                for (let j = i + 1; j < projects.length; j++) {
                    const vb = embeddings[j];
                    if (!vb || !vb.length) continue;
                    const a = projects[i], b = projects[j];
                    if (dismissed.has(erPairKey(a.id, b.id))) continue;
                    const embSim = cosineDense(va, vb);
                    if (embSim < 0.68) continue;
                    const h = heuristicMap.get(erPairKey(a.id, b.id));
                    const blended = h ? (0.65 * embSim + 0.35 * h.score) : embSim;
                    const keepA = ((a.is_public ? 1000 : 0) + (a.discovery_status === 'canonical' ? 500 : 0) + (a.artifacts || []).length)
                        >= ((b.is_public ? 1000 : 0) + (b.discovery_status === 'canonical' ? 500 : 0) + (b.artifacts || []).length);
                    semPairs.push({
                        score: Math.min(0.99, blended),
                        embSim,
                        source: keepA ? b : a,
                        target: keepA ? a : b,
                        reasons: [`gemini_emb:${embSim.toFixed(2)}`, ...(h ? h.reasons : [])],
                        aiVerdict: null,
                    });
                }
            }
            semPairs.sort((x, y) => y.score - x.score);
            currentErCandidates = semPairs.slice(0, 40);
            renderErDuplicatesList();

            // Automatically run LLM verification on top 25 embedding pairs
            const toVerify = currentErCandidates.slice(0, 25);
            if (toVerify.length) {
                const promptPairs = toVerify.map((c, idx) => ({
                    idx,
                    a: buildProjectPromptSnapshot(c.source),
                    b: buildProjectPromptSnapshot(c.target),
                    a_summary: (c.source.short_summary || '').slice(0, 220),
                    b_summary: (c.target.short_summary || '').slice(0, 220),
                }));
                const prompt = `Judge whether each pair of projects refers to the SAME underlying project (e.g. code folder + paper + slides + renamed version of the exact same work) vs a RELATED_SERIES (separate projects/courses/poems in a series) vs DISTINCT. For each pair, return JSON array: [{"idx": number, "verdict": "SAME_PROJECT" | "RELATED_SERIES" | "DISTINCT", "recommended_target": "a" | "b", "reason": "concise 6-12 word explanation"}].\n\n${JSON.stringify(promptPairs)}`;
                const verdicts = await callGeminiJson(apiKey, prompt);
                (Array.isArray(verdicts) ? verdicts : []).forEach(v => {
                    const c = currentErCandidates[v.idx];
                    if (!c) return;
                    c.aiVerdict = v;
                    if (v.recommended_target === 'a') {
                        const tmp = c.source; c.source = c.target; c.target = tmp;
                    }
                });
                const order = { SAME_PROJECT: 0, RELATED_SERIES: 1, DISTINCT: 2 };
                currentErCandidates.sort((x, y) => {
                    const ox = x.aiVerdict ? (order[x.aiVerdict.verdict] ?? 3) : 3;
                    const oy = y.aiVerdict ? (order[y.aiVerdict.verdict] ?? 3) : 3;
                    return (ox - oy) || (y.score - x.score);
                });
                renderErDuplicatesList();
            }

            const sameCnt = currentErCandidates.filter(c => c.aiVerdict?.verdict === 'SAME_PROJECT').length;
            setErProgressBanner(`Semantic Match complete: ${sameCnt} SAME_PROJECT duplicate(s) highlighted out of ${currentErCandidates.length} semantic pairs.`);
            showPortalToast(`Found ${sameCnt} AI-confirmed duplicate project pairs!`);
        } catch (err) {
            setErProgressBanner(`Semantic Match error: ${err.message}`);
            showPortalToast(`AI Semantic Match failed: ${err.message}`, 'error');
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-brain mr-1"></i> 2. AI Semantic Match (Embeddings + LLM)'; }
        }
    };

    window.aiVerifyTopErDuplicates = async function () {
        const apiKey = (localStorage.getItem('gemini_api_key') || '').trim();
        if (!apiKey) {
            showPortalToast('Add your Gemini API Key in Settings & Security to run AI semantic verification.', 'warn');
            return;
        }
        const slice = currentErCandidates.slice(0, 15);
        if (!slice.length) return;
        const btn = document.getElementById('er-ai-verify-btn');
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> Verifying...'; }

        try {
            const promptPairs = slice.map((c, idx) => ({
                idx,
                a: { title: c.source.title, slug: c.source.slug, kind: c.source.project_kind, summary: (c.source.short_summary || '').slice(0, 220) },
                b: { title: c.target.title, slug: c.target.slug, kind: c.target.project_kind, summary: (c.target.short_summary || '').slice(0, 220) },
            }));
            const prompt = `Evaluate these project pairs from an academic/software portfolio. For each pair, return JSON array of objects: {"idx": number, "verdict": "SAME_PROJECT" | "RELATED_SERIES" | "DISTINCT", "reason": "short 6-10 word reason"}. Return ONLY raw JSON.\n\n${JSON.stringify(promptPairs)}`;
            const verdicts = await callGeminiJson(apiKey, prompt);
            (Array.isArray(verdicts) ? verdicts : []).forEach(v => {
                if (currentErCandidates[v.idx]) currentErCandidates[v.idx].aiVerdict = v;
            });
            renderErDuplicatesList();
            showPortalToast(`AI verified top ${verdicts.length} pairs`);
        } catch (err) {
            showPortalToast(`AI verify failed: ${err.message}`, 'error');
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-check-double mr-1"></i> Verify Listed Pairs'; }
        }
    };

    // Multi-Project Manual Merge Modal Controls
    const manualMergeSelectedSources = new Set();

    window.openManualMergeModal = function (preselectedSourceId = null, extraSourceIds = null) {
        const modal = document.getElementById('manual-merge-modal');
        if (!modal) return;
        document.getElementById('mm-source-filter').value = '';
        document.getElementById('mm-target-filter').value = '';
        manualMergeSelectedSources.clear();

        let seedIds = Array.isArray(extraSourceIds) && extraSourceIds.length
            ? extraSourceIds.map(String)
            : (preselectedSourceId != null ? [String(preselectedSourceId)] : []);

        // If 2+ items came from Hub checkboxes, auto-pick best canonical item as Target and others as Sources
        let suggestedTargetId = null;
        if (seedIds.length >= 2) {
            const byId = new Map((portalProjectsState.projects || []).map(p => [String(p.id), p]));
            const seededProjects = seedIds.map(id => byId.get(id)).filter(Boolean);
            if (seededProjects.length >= 2) {
                seededProjects.sort((a, b) => canonicalPriorityScore(b) - canonicalPriorityScore(a));
                suggestedTargetId = String(seededProjects[0].id);
                seedIds = seededProjects.slice(1).map(p => String(p.id));
            }
        }
        seedIds.forEach(id => manualMergeSelectedSources.add(String(id)));
        populateManualMergeSelects(suggestedTargetId);
        modal.classList.remove('hidden');
        modal.classList.add('flex');
    };

    window.closeManualMergeModal = function () {
        const modal = document.getElementById('manual-merge-modal');
        if (modal) { modal.classList.add('hidden'); modal.classList.remove('flex'); }
    };

    window.toggleManualMergeSource = function (idStr, checked) {
        const tgtVal = document.getElementById('mm-target-select')?.value || '';
        if (checked && idStr === tgtVal) {
            showPortalToast('A project cannot be both a source and the target.', 'warn');
            renderManualMergeSourceList();
            return;
        }
        if (checked) manualMergeSelectedSources.add(String(idStr));
        else manualMergeSelectedSources.delete(String(idStr));
        renderManualMergePreview();
    };

    window.selectAllFilteredManualSources = function () {
        const tgtVal = document.getElementById('mm-target-select')?.value || '';
        const srcQ = (document.getElementById('mm-source-filter')?.value || '').toLowerCase();
        (portalProjectsState.projects || []).forEach(p => {
            if (`${p.title} ${p.slug} ${p.category} ${p.project_kind}`.toLowerCase().includes(srcQ) && String(p.id) !== tgtVal) {
                manualMergeSelectedSources.add(String(p.id));
            }
        });
        renderManualMergeSourceList();
        renderManualMergePreview();
    };

    window.clearManualMergeSources = function () {
        manualMergeSelectedSources.clear();
        renderManualMergeSourceList();
        renderManualMergePreview();
    };

    function renderManualMergeSourceList() {
        const listEl = document.getElementById('mm-source-list');
        if (!listEl) return;
        const projects = [...(portalProjectsState.projects || [])].sort((a, b) => (a.title || '').localeCompare(b.title || ''));
        const srcQ = (document.getElementById('mm-source-filter')?.value || '').toLowerCase();
        const tgtVal = document.getElementById('mm-target-select')?.value || '';
        const filtered = projects.filter(p => !srcQ || `${p.title} ${p.slug} ${p.category} ${p.project_kind}`.toLowerCase().includes(srcQ));

        listEl.innerHTML = filtered.map(p => {
            const idStr = String(p.id);
            const isTarget = idStr === tgtVal;
            const checked = !isTarget && manualMergeSelectedSources.has(idStr);
            if (isTarget && manualMergeSelectedSources.has(idStr)) manualMergeSelectedSources.delete(idStr);
            return `
                <label class="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-slate-800/80 text-xs cursor-pointer ${isTarget ? 'opacity-40' : ''}">
                    <input type="checkbox" ${checked ? 'checked' : ''} ${isTarget ? 'disabled' : ''} onchange="toggleManualMergeSource('${escapeHtml(idStr)}', this.checked)" class="accent-rose-500 w-3.5 h-3.5 flex-shrink-0" />
                    <span class="truncate text-white font-medium flex-1">${escapeHtml(p.title)}</span>
                    <span class="font-mono text-[10px] text-slate-500 flex-shrink-0">${(p.artifacts || []).length} art</span>
                </label>
            `;
        }).join('') || '<div class="text-[11px] text-slate-500 p-2">No matching projects.</div>';
    }

    window.populateManualMergeSelects = function (preferredTargetId = null) {
        const projects = [...(portalProjectsState.projects || [])].sort((a, b) => (a.title || '').localeCompare(b.title || ''));
        const tgtQ = (document.getElementById('mm-target-filter')?.value || '').toLowerCase();
        const tgtSel = document.getElementById('mm-target-select');
        if (!tgtSel) return;

        const prevTgt = preferredTargetId != null ? String(preferredTargetId) : tgtSel.value;
        const filterFn = (p, q) => !q || `${p.title} ${p.slug} ${p.category} ${p.project_kind}`.toLowerCase().includes(q);

        tgtSel.innerHTML = projects.filter(p => filterFn(p, tgtQ)).map(p =>
            `<option value="${escapeHtml(String(p.id))}">${escapeHtml(p.title)} [${escapeHtml(p.slug)}] (${p.is_public ? 'PUBLIC' : 'private'}, ${(p.artifacts || []).length} art)</option>`
        ).join('');

        if (prevTgt && Array.from(tgtSel.options).some(o => o.value === prevTgt)) {
            tgtSel.value = prevTgt;
        } else {
            const firstNonSource = Array.from(tgtSel.options).find(o => !manualMergeSelectedSources.has(o.value));
            if (firstNonSource) tgtSel.value = firstNonSource.value;
        }
        renderManualMergeSourceList();
        renderManualMergePreview();
    };

    window.renderManualMergePreview = function () {
        const tgtId = Number(document.getElementById('mm-target-select')?.value);
        const byId = new Map((portalProjectsState.projects || []).map(p => [String(p.id), p]));
        const srcs = Array.from(manualMergeSelectedSources).filter(id => id !== String(tgtId)).map(id => byId.get(id)).filter(Boolean);
        const tgt = byId.get(String(tgtId));

        const cntEl = document.getElementById('mm-selected-count');
        if (cntEl) cntEl.textContent = String(srcs.length);

        const sEl = document.getElementById('mm-source-preview');
        if (sEl) {
            if (!srcs.length) {
                sEl.innerHTML = '<span class="text-slate-500">Check one or more duplicate source projects above.</span>';
            } else {
                const totalArt = srcs.reduce((acc, p) => acc + (p.artifacts || []).length, 0);
                const listHtml = srcs.slice(0, 6).map(p => `<div class="truncate">&bull; <strong class="text-white">${escapeHtml(p.title)}</strong> (${(p.artifacts || []).length} art)</div>`).join('');
                const moreHtml = srcs.length > 6 ? `<div class="text-slate-500">+ ${srcs.length - 6} more...</div>` : '';
                sEl.innerHTML = `<div class="text-rose-300 font-semibold mb-1">${srcs.length} source(s) &bull; ${totalArt} artifacts moving to Target:</div>${listHtml}${moreHtml}`;
            }
        }
        const tEl = document.getElementById('mm-target-preview');
        if (tEl) {
            tEl.innerHTML = tgt
                ? `<div><strong>${escapeHtml(tgt.title)}</strong> (${escapeHtml(tgt.discovery_status || 'canonical')})</div><div>${(tgt.artifacts || []).length} artifacts &bull; ${(tgt.placements || []).length} placements</div><div class="truncate text-slate-500 mt-1">${escapeHtml(tgt.short_summary || '')}</div>`
                : 'Select a target project';
        }
    };

    window.swapManualMergeSides = function () {
        const tgtSel = document.getElementById('mm-target-select');
        if (!tgtSel) return;
        const firstSrc = Array.from(manualMergeSelectedSources)[0];
        const curTgt = tgtSel.value;
        if (!firstSrc || !curTgt || firstSrc === curTgt) return;
        if (Array.from(tgtSel.options).some(o => o.value === firstSrc)) {
            manualMergeSelectedSources.delete(firstSrc);
            manualMergeSelectedSources.add(curTgt);
            tgtSel.value = firstSrc;
            renderManualMergeSourceList();
            renderManualMergePreview();
        }
    };

    window.executeManualMerge = async function () {
        const tgtId = Number(document.getElementById('mm-target-select')?.value);
        const srcIds = Array.from(manualMergeSelectedSources).map(Number).filter(id => id && id !== tgtId);
        if (!tgtId || !srcIds.length) {
            showPortalToast('Check at least one Source project (different from Target).', 'warn');
            return;
        }
        const appendSummary = Boolean(document.getElementById('mm-append-summary')?.checked);
        const addAlias = Boolean(document.getElementById('mm-add-alias')?.checked);

        let mergedCount = 0;
        for (let i = 0; i < srcIds.length; i++) {
            const isLast = i === srcIds.length - 1;
            const ok = await mergePortalProjects(srcIds[i], tgtId, {
                appendSummary,
                addAlias,
                deferRender: !isLast,
                silentToast: srcIds.length > 1,
            });
            if (ok) mergedCount++;
        }
        if (mergedCount > 0) {
            if (portalProjectsState.selectedIds) portalProjectsState.selectedIds.clear();
            closeManualMergeModal();
            if (srcIds.length > 1) {
                const tgtTitle = (portalProjectsState.projects || []).find(p => p.id === tgtId)?.title || 'Target';
                showPortalToast(`Merged ${mergedCount} source projects into "${tgtTitle}"`);
            }
        }
    };

    async function mergePortalProjects(sourceId, targetId, opts = {}) {
        const src = (portalProjectsState.projects || []).find(p => p.id === sourceId);
        const tgt = (portalProjectsState.projects || []).find(p => p.id === targetId);
        if (!src || !tgt || src.id === tgt.id) return false;

        if (portalProjectsState.liveMode) {
            const resp = await portalServerPost('/api/projects/merge', {
                source_id: src.id,
                target_id: tgt.id,
                append_summary: Boolean(opts.appendSummary),
                add_alias: opts.addAlias !== false,
            });
            const data = await resp.json();
            if (!data.ok) {
                showPortalToast(data.error || 'Merge failed', 'error');
                return false;
            }
            if (!opts.deferRender) {
                hydrateBundleState(data);
            } else {
                portalProjectsState.projects = data.projects || portalProjectsState.projects;
            }
        } else {
            if (src.slug) {
                try {
                    const delSlugs = JSON.parse(localStorage.getItem(DELETED_PROJ_SLUGS_KEY) || '[]');
                    if (!delSlugs.includes(src.slug)) delSlugs.push(src.slug);
                    localStorage.setItem(DELETED_PROJ_SLUGS_KEY, JSON.stringify(delSlugs));
                } catch (e) { }
            }
            pushStagedPatchOp('merge_projects', {
                source_id: src.id,
                source_slug: src.slug,
                target_id: tgt.id,
                target_slug: tgt.slug,
                append_summary: Boolean(opts.appendSummary),
                add_alias: opts.addAlias !== false,
            });
            portalProjectsState.projects = applyLocalPatchOpsToMemory(portalProjectsState.projects);
            if (!opts.deferRender) renderPortalProjectsHub();
        }
        if (!opts.silentToast) {
            showPortalToast(`Merged "${src.title}" -> "${tgt.title}"`);
        }
        return true;
    }

    // -------------------------------------------------------------------------
    // 21. DASHBOARD INTELLIGENCE WIDGETS: WEATHER/FORECAST & GEMINI CURATED NEWS
    // -------------------------------------------------------------------------
    const WEATHER_LOC_KEY = 'portal_weather_location_v1';
    const WEATHER_UNIT_KEY = 'portal_weather_unit_v1';
    const WEATHER_CACHE_KEY = 'portal_weather_cache_v1';
    const NEWS_PROFILE_KEY = 'portal_semantic_interest_profile_v2';
    const NEWS_CACHE_KEY = 'portal_curated_news_cache_v2';
    const NEWS_ARC_HISTORY_KEY = 'portal_news_arc_history_v1';
    const NEWS_DIGEST_EMAIL = 'islam.akef@gmail.com';
    const NEWS_DIGEST_SUBJECT = 'Daily Investigative News Digest';

    let _dashboardWeatherBusy = false;
    let _dashboardNewsBusy = false;

    function mapWmoWeather(code, isDay = 1) {
        const c = Number(code);
        if (c === 0) return { label: 'Clear Sky', icon: isDay ? 'fa-sun text-amber-400' : 'fa-moon text-sky-300' };
        if (c === 1) return { label: 'Mainly Clear', icon: isDay ? 'fa-sun text-amber-300' : 'fa-moon text-sky-300' };
        if (c === 2) return { label: 'Partly Cloudy', icon: isDay ? 'fa-cloud-sun text-amber-300' : 'fa-cloud-moon text-sky-300' };
        if (c === 3) return { label: 'Overcast', icon: 'fa-cloud text-slate-300' };
        if (c === 45 || c === 48) return { label: 'Foggy', icon: 'fa-smog text-slate-400' };
        if (c >= 51 && c <= 57) return { label: 'Drizzle', icon: 'fa-cloud-rain text-sky-400' };
        if (c >= 61 && c <= 67) return { label: 'Rain', icon: 'fa-cloud-showers-heavy text-sky-400' };
        if (c >= 71 && c <= 77) return { label: 'Snow', icon: 'fa-snowflake text-cyan-200' };
        if (c >= 80 && c <= 82) return { label: 'Rain Showers', icon: 'fa-cloud-rain text-sky-300' };
        if (c === 85 || c === 86) return { label: 'Snow Showers', icon: 'fa-snowflake text-cyan-200' };
        if (c >= 95) return { label: 'Thunderstorm', icon: 'fa-bolt text-amber-400' };
        return { label: 'Conditions', icon: 'fa-cloud-sun text-sky-300' };
    }

    function getWeatherUnit() {
        return localStorage.getItem(WEATHER_UNIT_KEY) === 'celsius' ? 'celsius' : 'fahrenheit';
    }

    function getSavedWeatherLocation() {
        try {
            const parsed = JSON.parse(localStorage.getItem(WEATHER_LOC_KEY) || 'null');
            if (parsed && Number.isFinite(Number(parsed.lat)) && Number.isFinite(Number(parsed.lon)) && parsed.name) {
                return parsed;
            }
        } catch (e) { }
        return null;
    }

    function saveWeatherLocation(loc) {
        try { localStorage.setItem(WEATHER_LOC_KEY, JSON.stringify(loc)); } catch (e) { }
    }

    async function reverseGeocodeCoords(lat, lon) {
        try {
            const resp = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&localityLanguage=en`);
            if (resp.ok) {
                const d = await resp.json();
                const parts = [d.city || d.locality, d.principalSubdivisionCode ? d.principalSubdivisionCode.split('-').pop() : d.principalSubdivision, d.countryCode].filter(Boolean);
                if (parts.length) return parts.join(', ');
            }
        } catch (e) { }
        return `${Number(lat).toFixed(2)}, ${Number(lon).toFixed(2)}`;
    }

    async function detectIpLocationFallback() {
        const endpoints = [
            {
                url: 'https://get.geojs.io/v1/ip/geo.json',
                parse: d => ({
                    lat: Number(d.latitude),
                    lon: Number(d.longitude),
                    name: [d.city, d.region, d.country_code].filter(Boolean).join(', '),
                }),
            },
            {
                url: 'https://ipwho.is/',
                parse: d => ({
                    lat: Number(d.latitude),
                    lon: Number(d.longitude),
                    name: [d.city, d.region_code || d.region, d.country_code].filter(Boolean).join(', '),
                }),
            },
        ];
        for (const ep of endpoints) {
            try {
                const resp = await fetch(ep.url);
                if (!resp.ok) continue;
                const d = await resp.json();
                const loc = ep.parse(d);
                if (Number.isFinite(loc.lat) && Number.isFinite(loc.lon) && loc.name) {
                    return { ...loc, source: 'IP' };
                }
            } catch (e) { }
        }
        return { name: 'Denton, TX, US', lat: 33.2148, lon: -97.1331, source: 'Default' };
    }

    window.detectDashboardWeatherLocation = async function (forceFresh = false) {
        if (!forceFresh) {
            const saved = getSavedWeatherLocation();
            if (saved) {
                await refreshDashboardWeather(false, saved);
                return;
            }
        }
        const locEl = document.getElementById('weather-location-label');
        if (locEl) locEl.textContent = 'Detecting your location...';

        let resolved = null;
        if (navigator.geolocation) {
            resolved = await new Promise(resolve => {
                navigator.geolocation.getCurrentPosition(
                    async pos => {
                        const lat = pos.coords.latitude;
                        const lon = pos.coords.longitude;
                        const name = await reverseGeocodeCoords(lat, lon);
                        resolve({ name, lat, lon, source: 'GPS' });
                    },
                    () => resolve(null),
                    { enableHighAccuracy: false, timeout: 5500, maximumAge: 600000 }
                );
            });
        }
        if (!resolved) {
            resolved = await detectIpLocationFallback();
        }
        saveWeatherLocation(resolved);
        await refreshDashboardWeather(true, resolved);
    };

    window.searchDashboardWeatherCity = async function (event) {
        if (event) event.preventDefault();
        const input = document.getElementById('weather-city-input');
        const q = (input?.value || '').trim();
        if (!q) return;
        try {
            const resp = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=1&language=en&format=json`);
            const data = await resp.json();
            const hit = (data.results || [])[0];
            if (!hit) {
                showPortalToast(`Could not find city "${q}". Try "City, State" or "City".`, 'warn');
                return;
            }
            const name = [hit.name, hit.admin1, hit.country_code].filter(Boolean).join(', ');
            const loc = { name, lat: hit.latitude, lon: hit.longitude, source: 'Manual' };
            saveWeatherLocation(loc);
            if (input) input.value = '';
            await refreshDashboardWeather(true, loc);
            showPortalToast(`Weather location updated to ${name}`);
        } catch (err) {
            showPortalToast(`City lookup failed: ${err.message}`, 'error');
        }
    };

    window.toggleDashboardWeatherUnit = function () {
        const next = getWeatherUnit() === 'fahrenheit' ? 'celsius' : 'fahrenheit';
        localStorage.setItem(WEATHER_UNIT_KEY, next);
        const btn = document.getElementById('weather-unit-btn');
        if (btn) btn.textContent = next === 'fahrenheit' ? '°F' : '°C';
        refreshDashboardWeather(true);
    };

    function toBothTempUnits(val, unit) {
        if (val == null || Number.isNaN(Number(val))) return null;
        const n = Number(val);
        if (unit === 'celsius') {
            const c = Math.round(n);
            const f = Math.round((n * 9) / 5 + 32);
            return { primary: `${c}°C`, secondary: `${f}°F`, pNum: c, sNum: f, pSym: '°C', sSym: '°F' };
        }
        const f = Math.round(n);
        const c = Math.round(((n - 32) * 5) / 9);
        return { primary: `${f}°F`, secondary: `${c}°C`, pNum: f, sNum: c, pSym: '°F', sSym: '°C' };
    }

    function renderDashboardWeatherData(loc, data, unit) {
        const unitSym = unit === 'fahrenheit' ? '°F / °C' : '°C / °F';
        const windUnit = unit === 'fahrenheit' ? 'mph' : 'km/h';
        const locEl = document.getElementById('weather-location-label');
        const srcEl = document.getElementById('weather-loc-source');
        const unitBtn = document.getElementById('weather-unit-btn');
        if (locEl) locEl.textContent = `${loc.name}${data.timezone_abbreviation ? ` (${data.timezone_abbreviation})` : ''}`;
        if (srcEl) srcEl.textContent = loc.source || 'Auto';
        if (unitBtn) unitBtn.textContent = unitSym;

        const cur = data.current || {};
        const wInfo = mapWmoWeather(cur.weather_code, cur.is_day ?? 1);
        const curT = toBothTempUnits(cur.temperature_2m, unit);
        const feelsT = toBothTempUnits(cur.apparent_temperature, unit);
        const iconEl = document.getElementById('weather-current-icon');
        const tempEl = document.getElementById('weather-current-temp');
        const descEl = document.getElementById('weather-current-desc');
        const metaEl = document.getElementById('weather-current-meta');
        if (iconEl) iconEl.innerHTML = `<i class="fas ${wInfo.icon}"></i>`;
        if (tempEl) {
            tempEl.innerHTML = curT
                ? `${escapeHtml(curT.primary)} <span class="text-base font-semibold text-sky-300/80">/ ${escapeHtml(curT.secondary)}</span>`
                : '--°';
        }
        if (descEl) descEl.textContent = wInfo.label;
        if (metaEl) {
            metaEl.innerHTML = `
                <div>Feels <strong class="text-slate-200">${feelsT ? `${feelsT.primary} / ${feelsT.secondary}` : '--'}</strong></div>
                <div>Humidity <strong class="text-slate-200">${cur.relative_humidity_2m != null ? Math.round(cur.relative_humidity_2m) + '%' : '--'}</strong></div>
                <div>Wind <strong class="text-slate-200">${cur.wind_speed_10m != null ? Math.round(cur.wind_speed_10m) + ' ' + windUnit : '--'}</strong></div>
            `;
        }

        const daily = data.daily || {};
        const times = daily.time || [];
        const gridEl = document.getElementById('weather-forecast-grid');
        if (gridEl && times.length) {
            gridEl.innerHTML = times.slice(0, 5).map((iso, idx) => {
                const dt = new Date(`${iso}T12:00:00`);
                const dayLbl = idx === 0 ? 'Today' : dt.toLocaleDateString('en-US', { weekday: 'short' });
                const dInfo = mapWmoWeather(daily.weather_code?.[idx], 1);
                const hi = toBothTempUnits(daily.temperature_2m_max?.[idx], unit);
                const lo = toBothTempUnits(daily.temperature_2m_min?.[idx], unit);
                const pop = daily.precipitation_probability_max?.[idx];
                const pLine = (hi && lo) ? `${hi.pNum}°/${lo.pNum}${hi.pSym}` : '--';
                const sLine = (hi && lo) ? `${hi.sNum}°/${lo.sNum}${hi.sSym}` : '--';
                return `
                    <div class="bg-slate-950/60 border border-slate-800/80 rounded-xl p-2 text-center space-y-0.5">
                        <div class="text-[10px] font-bold uppercase text-slate-400">${escapeHtml(dayLbl)}</div>
                        <div class="text-base py-0.5"><i class="fas ${dInfo.icon}" title="${escapeHtml(dInfo.label)}"></i></div>
                        <div class="text-[10px] font-mono text-white font-bold leading-tight">${escapeHtml(pLine)}</div>
                        <div class="text-[9px] font-mono text-sky-300/80 leading-tight">${escapeHtml(sLine)}</div>
                        <div class="text-[9px] font-mono ${pop > 30 ? 'text-sky-300' : 'text-slate-500'} pt-0.5"><i class="fas fa-tint mr-0.5"></i>${pop != null ? pop : 0}%</div>
                    </div>
                `;
            }).join('');
        }
        const updEl = document.getElementById('weather-updated-at');
        if (updEl) updEl.textContent = `Updated ${new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
    }

    window.refreshDashboardWeather = async function (force = false, explicitLoc = null) {
        if (!document.getElementById('dashboard-weather-widget') || _dashboardWeatherBusy) return;
        const loc = explicitLoc || getSavedWeatherLocation();
        if (!loc) {
            await detectDashboardWeatherLocation(false);
            return;
        }
        const unit = getWeatherUnit();
        const windUnit = unit === 'fahrenheit' ? 'mph' : 'kmh';
        const cacheKey = `${Number(loc.lat).toFixed(2)},${Number(loc.lon).toFixed(2)}:${unit}`;

        if (!force) {
            try {
                const cached = JSON.parse(localStorage.getItem(WEATHER_CACHE_KEY) || 'null');
                if (cached && cached.key === cacheKey && (Date.now() - cached.ts) < 20 * 60 * 1000 && cached.data) {
                    renderDashboardWeatherData(loc, cached.data, unit);
                    return;
                }
            } catch (e) { }
        }

        _dashboardWeatherBusy = true;
        try {
            const url = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(loc.lat)}&longitude=${encodeURIComponent(loc.lon)}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,is_day&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&temperature_unit=${unit}&wind_speed_unit=${windUnit}&timezone=auto&forecast_days=5`;
            const resp = await fetch(url);
            if (!resp.ok) throw new Error(`Open-Meteo HTTP ${resp.status}`);
            const data = await resp.json();
            try { localStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify({ key: cacheKey, ts: Date.now(), data })); } catch (e) { }
            renderDashboardWeatherData(loc, data, unit);
        } catch (err) {
            const descEl = document.getElementById('weather-current-desc');
            if (descEl) descEl.textContent = `Weather unavailable: ${err.message}`;
        } finally {
            _dashboardWeatherBusy = false;
        }
    };

    // --- Curated Daily News via Website Corpus Parsing + Gemini Semantic Profile + Search Grounding ---
    window.toggleSemanticInterestDrawer = function () {
        const el = document.getElementById('news-profile-drawer');
        if (el) el.classList.toggle('hidden');
    };

    function setNewsStatusBanner(msg) {
        const el = document.getElementById('news-status-banner');
        if (!el) return;
        if (!msg) {
            el.classList.add('hidden');
            el.textContent = '';
        } else {
            el.classList.remove('hidden');
            el.textContent = msg;
        }
    }

    function extractBookmarksProfileDigest() {
        const allBms = (typeof getAllBookmarks === 'function' ? getAllBookmarks() : (window.PORTAL_BOOKMARKS?.bookmarks || [])) || [];
        const usage = (typeof getUsageStats === 'function' ? getUsageStats() : {}) || {};
        const domainMap = new Map();
        const subfolderCounts = new Map();

        allBms.forEach(bm => {
            if (!bm || !bm.url) return;
            let host = '';
            try {
                host = new URL(bm.url).hostname.replace(/^www\./i, '').toLowerCase();
            } catch (e) {
                host = String(bm.domain || '').replace(/^www\./i, '').toLowerCase();
            }
            if (!host || /^(localhost|127\.|192\.168\.|10\.|172\.)/.test(host)) return;
            const rawUse = usage[bm.id];
            const clickCnt = (rawUse && typeof rawUse === 'object')
                ? Number(rawUse.count || 0)
                : Number(rawUse ?? bm.clicks ?? bm.click_count ?? 0);
            const weight = 1 + (bm.pinned ? 3 : 0) + Math.min(5, Number.isFinite(clickCnt) ? clickCnt : 0);
            const entry = domainMap.get(host) || { host, count: 0, weight: 0, names: [], cats: new Set() };
            entry.count += 1;
            entry.weight += weight;
            if (bm.name && entry.names.length < 2) entry.names.push(String(bm.name).slice(0, 48));
            if (bm.category) entry.cats.add(bm.category);
            if (bm.subfolder) {
                entry.cats.add(bm.subfolder);
                subfolderCounts.set(bm.subfolder, (subfolderCounts.get(bm.subfolder) || 0) + 1);
            }
            domainMap.set(host, entry);
        });

        const topDomains = Array.from(domainMap.values())
            .sort((a, b) => (b.weight - a.weight) || (b.count - a.count))
            .slice(0, 55);
        const topSubfolders = Array.from(subfolderCounts.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, 18)
            .map(([sf, cnt]) => `${sf}(${cnt})`);

        const lines = topDomains.map(d => `${d.host} [${d.names.join('; ')}]`);
        return {
            bookmarksParsed: allBms.length,
            uniqueDomains: domainMap.size,
            topDomainList: topDomains.map(d => d.host),
            topSubfolders,
            digestText: `Top Bookmark Folders: ${topSubfolders.join(', ')}\nKey Domains & Services (${allBms.length} bookmarks, ${domainMap.size} unique domains):\n${lines.join(' | ')}`,
        };
    }

    function collectWebsiteCorpusForProfile() {
        const db = window.__SITE_DATABASE || {};
        const rawPages = db.pages || [];
        const pageList = Array.isArray(rawPages)
            ? rawPages
            : Object.entries(rawPages).map(([k, v]) => ({ slug: k, ...(v || {}) }));
        const excludedPages = new Set(['portal', 'drop', 'index', 'talk-notes']);
        const pageChunks = [];
        let pagesParsed = 0;

        pageList.forEach(pageObj => {
            if (!pageObj) return;
            const slug = String(pageObj.slug || '').trim();
            if (!slug || excludedPages.has(slug)) return;
            const secs = Array.isArray(pageObj.sections) ? pageObj.sections : [];
            const secTexts = [];
            secs.forEach(s => {
                const heading = (s.heading || '').trim();
                const txt = String(s.content_text || '').replace(/\s+/g, ' ').trim();
                if (!txt || txt.length < 25) return;
                secTexts.push(`${heading ? heading + ': ' : ''}${txt.slice(0, 320)}`);
            });
            if (secTexts.length) {
                pagesParsed++;
                pageChunks.push(`[PAGE ${slug} | ${pageObj.title || slug}]\n${secTexts.slice(0, 5).join(' | ').slice(0, 800)}`);
            }
        });

        const projList = (portalProjectsState.unlocked && portalProjectsState.projects.length)
            ? portalProjectsState.projects
            : (Array.isArray(db.projects) ? db.projects : []);
        const projectSummaryLines = projList.slice(0, 45).map(p =>
            `${p.title} (${p.project_kind || p.category || 'project'}): ${(p.short_summary || p.tagline || '').slice(0, 120)}`
        );

        const pubLines = (Array.isArray(db.publications) ? db.publications : []).slice(0, 15).map(pub =>
            `${pub.year || ''} ${pub.title || ''} (${pub.venue || ''})`.trim()
        );
        const courseLines = (Array.isArray(db.courses) ? db.courses : []).slice(0, 15).map(c =>
            `${c.code || ''} ${c.title || ''}`.trim()
        );

        const bmDigest = extractBookmarksProfileDigest();

        const standingMandate = [
            'PRIORITY DAILY INVESTIGATIVE INTERESTS (Explicit User Mandate):',
            '- Human trafficking (anti-trafficking enforcement, modern slavery, survivor protection, supply-chain accountability, UNODC/NGO reports)',
            '- United Nations initiatives (UN News, UN OCHA, UNHCR, UNICEF, UNODC, WHO, UN General Assembly & Security Council developments)',
            '- Global humanitarian efforts & crisis relief (displacement, humanitarian corridors, aid funding, NGOs, global development)',
            '- Companies, institutions, banks, cloud/AI vendors, universities, and service domains inferred directly from the user\'s bookmarks',
            '- Ongoing investigative story arcs and long-term structural significance rather than surface repetition',
        ].join('\n');

        const corpusText = [
            standingMandate,
            '=== BOOKMARKS: COMPANIES, INSTITUTIONS & DOMAINS ===',
            bmDigest.digestText.slice(0, 3200),
            '=== WEBSITE PAGES ===',
            pageChunks.join('\n').slice(0, 4200),
            '=== PORTFOLIO PROJECTS ===',
            projectSummaryLines.join('\n').slice(0, 2200),
            pubLines.length ? '=== PUBLICATIONS ===\n' + pubLines.join('\n').slice(0, 900) : '',
            courseLines.length ? '=== COURSES ===\n' + courseLines.join('\n').slice(0, 600) : '',
        ].filter(Boolean).join('\n\n');

        return {
            corpusText,
            corpusHash: hashString32(corpusText),
            pagesParsed,
            projectsParsed: projList.length,
            bookmarksParsed: bmDigest.bookmarksParsed,
            topDomainList: bmDigest.topDomainList,
        };
    }

    function renderSemanticInterestProfileUI(stored) {
        if (!stored || !stored.profile) return;
        const sumEl = document.getElementById('news-profile-summary');
        const metaEl = document.getElementById('news-profile-meta');
        const themesEl = document.getElementById('news-profile-themes');
        const compEl = document.getElementById('news-profile-companies');
        if (sumEl) sumEl.textContent = stored.profile.semantic_summary || '';
        if (metaEl) {
            const dt = stored.generatedAt ? new Date(stored.generatedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
            metaEl.textContent = `Parsed ${stored.pagesParsed || 0} pages, ${stored.projectsParsed || 0} projects & ${stored.bookmarksParsed || 0} bookmarks${dt ? ` • ${dt}` : ''}`;
        }
        if (themesEl) {
            const themes = Array.isArray(stored.profile.core_themes) ? stored.profile.core_themes : [];
            themesEl.innerHTML = themes.map(t => {
                const label = typeof t === 'string' ? t : (t.topic || '');
                return label ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-teal-500/15 text-teal-200 border border-teal-500/30">${escapeHtml(label)}</span>` : '';
            }).join('');
        }
        if (compEl) {
            const comps = Array.isArray(stored.profile.companies_and_orgs) ? stored.profile.companies_and_orgs : [];
            const doms = Array.isArray(stored.profile.bookmark_domains) ? stored.profile.bookmark_domains : [];
            if (comps.length || doms.length) {
                compEl.classList.remove('hidden');
                compEl.innerHTML = `<span class="text-[10px] uppercase tracking-wider font-bold text-sky-300 mr-1">Inferred from Bookmarks:</span>` +
                    comps.slice(0, 12).map(c => `<span class="px-2 py-0.5 rounded-full text-[10px] font-mono bg-sky-500/15 text-sky-200 border border-sky-500/30">${escapeHtml(c)}</span>`).join('') +
                    doms.slice(0, 6).map(d => `<span class="px-2 py-0.5 rounded-full text-[10px] bg-emerald-500/10 text-emerald-300 border border-emerald-500/25">${escapeHtml(d)}</span>`).join('');
            } else {
                compEl.classList.add('hidden');
            }
        }
    }

    function buildLocalFallbackInterestProfile(corpus) {
        const inferredCompanies = (corpus.topDomainList || [])
            .filter(h => !/google\.com|youtube\.com|wikipedia\.org/.test(h))
            .slice(0, 10)
            .map(h => h.split('.')[0].toUpperCase().length <= 4 ? h.split('.')[0].toUpperCase() : h.split('.')[0].replace(/^\w/, c => c.toUpperCase()));
        const coreThemes = [
            { topic: 'Human Trafficking & Modern Slavery', focus: 'Anti-trafficking enforcement, UNODC, survivor advocacy, supply-chain accountability', search_query: 'human trafficking UNODC' },
            { topic: 'United Nations & Humanitarian Work', focus: 'UN OCHA, UNHCR, UNICEF, global humanitarian aid, crisis diplomacy', search_query: 'United Nations humanitarian' },
            { topic: 'Companies & Domains (Bookmarks)', focus: `News on organizations and sectors from bookmarks (${inferredCompanies.slice(0, 6).join(', ')})`, search_query: inferredCompanies.slice(0, 3).join(' ') || 'enterprise cloud tech' },
            { topic: 'AI for Life Sciences & Bioinformatics', focus: 'Protein GNNs, structural biology, biomedical knowledge graphs & entity resolution', search_query: 'AI protein bioinformatics' },
            { topic: 'Higher-Ed CS, NSF & Visualization', focus: 'NSF grants, academic AI, WebGL/VR scientific visualization & HCI', search_query: 'NSF AI computer science' },
        ];
        return {
            semantic_summary: `Synthesized from ${corpus.pagesParsed} website pages, ${corpus.projectsParsed} projects, and ${corpus.bookmarksParsed} bookmarks with priority investigative tracking of human trafficking, United Nations initiatives, humanitarian work, inferred bookmark companies/domains, and AI for life sciences. (Click "Rebuild" once Gemini quota resets for full LLM prose synthesis.)`,
            core_themes: coreThemes,
            companies_and_orgs: inferredCompanies,
            bookmark_domains: ['Cloud & AI Tech', 'Higher Education', 'Finance & Banking', 'Biotech & Healthcare', 'Humanitarian & Global Policy'],
            keywords: ['human trafficking', 'United Nations', 'UNHCR', 'UNODC', 'humanitarian', 'modern slavery', 'refugees', 'AI', 'bioinformatics', 'protein', 'knowledge graph', 'NSF', ...inferredCompanies.slice(0, 6)],
            fallbackLocal: true,
        };
    }

    async function ensureSemanticInterestProfile(apiKey, forceRebuild = false) {
        const corpus = collectWebsiteCorpusForProfile();
        if (!forceRebuild) {
            try {
                const cached = JSON.parse(localStorage.getItem(NEWS_PROFILE_KEY) || 'null');
                if (cached && cached.corpusHash === corpus.corpusHash && cached.profile?.semantic_summary && !cached.profile.fallbackLocal) {
                    renderSemanticInterestProfileUI(cached);
                    return cached;
                }
            } catch (e) { }
        }

        setNewsStatusBanner(`Stage 1/2: Parsing ${corpus.pagesParsed} pages, ${corpus.projectsParsed} projects & ${corpus.bookmarksParsed} bookmarks to build Gemini semantic profile...`);
        const compactCorpus = corpus.corpusText.slice(0, 9200);
        const prompt = `Analyze ALL of the following parsed personal website content, 431 browser bookmarks, and explicit investigative priorities for Dr. Islam Akef Ebeid.
1. Infer the key real-world companies, platforms, universities, banks, healthcare/biotech orgs, and industry domains the user deals with based on their bookmarks.
2. Integrate their explicit high-priority investigative focus on human trafficking, United Nations initiatives, and global humanitarian efforts.
3. Combine with their academic/scientific/software/cultural website identity (AI for life sciences, bioinformatics, knowledge graphs, entity resolution, NSF/higher-ed CS, visualization, poetry/scholarship).

Return ONLY a JSON object:
{
  "semantic_summary": "3-4 rich sentences capturing their humanitarian/UN investigative focus, companies/domains inferred from bookmarks, and scientific/academic/personal interests.",
  "core_themes": [
    {"topic": "Short Theme Name (3-5 words)", "focus": "Specific angles to track for ongoing story arcs", "search_query": "2-4 crisp search terms"}
  ],
  "companies_and_orgs": ["8-12 specific companies, institutions, or organizations inferred from the bookmarks (e.g. AWS, Intel, AbbVie, Microsoft, Fidelity, TWU, etc.)"],
  "bookmark_domains": ["5-7 industry/life domains inferred from bookmarks"],
  "keywords": ["14-18 high-signal keywords covering human trafficking, United Nations, humanitarian work, inferred companies, and AI/bioinformatics"]
}

Corpus:
${compactCorpus}`;

        let profileObj = null;
        try {
            const raw = await callGeminiJson(apiKey, prompt, 'gemini-3.8-flash', msg => {
                setNewsStatusBanner(`Stage 1/2 (Interest Profile): ${msg}`);
            });
            profileObj = {
                semantic_summary: raw?.semantic_summary || '',
                core_themes: Array.isArray(raw?.core_themes) ? raw.core_themes.slice(0, 7) : [],
                companies_and_orgs: Array.isArray(raw?.companies_and_orgs) ? raw.companies_and_orgs.slice(0, 14) : [],
                bookmark_domains: Array.isArray(raw?.bookmark_domains) ? raw.bookmark_domains.slice(0, 8) : [],
                keywords: Array.isArray(raw?.keywords) ? raw.keywords.slice(0, 20) : [],
                fallbackLocal: false,
            };
        } catch (err) {
            if (/quota|429|rate.?limit|billing/i.test(String(err?.message || ''))) {
                profileObj = buildLocalFallbackInterestProfile(corpus);
            } else {
                throw err;
            }
        }

        const stored = {
            corpusHash: corpus.corpusHash,
            generatedAt: new Date().toISOString(),
            pagesParsed: corpus.pagesParsed,
            projectsParsed: corpus.projectsParsed,
            bookmarksParsed: corpus.bookmarksParsed,
            profile: profileObj,
        };
        try { localStorage.setItem(NEWS_PROFILE_KEY, JSON.stringify(stored)); } catch (e) { }
        renderSemanticInterestProfileUI(stored);
        return stored;
    }

    async function fetchLiveOpenNewsPool(prof) {
        const comps = Array.isArray(prof?.companies_and_orgs) ? prof.companies_and_orgs : [];
        const compQuery = comps.slice(0, 3).join(' ') || 'Microsoft AWS Intel Google';
        const themes = Array.isArray(prof?.core_themes) ? prof.core_themes : [];
        const sciTheme = themes.find(t => /ai|bio|protein|graph|science|tech/i.test(String(t?.topic || ''))) || themes[0];
        const sciQuery = (sciTheme?.search_query || sciTheme?.topic || 'AI protein bioinformatics').split(/[^A-Za-z0-9]+/).filter(w => w.length > 2).slice(0, 3).join(' ');

        const safeJson = async (url, timeoutMs = 8000) => {
            const ctrl = new AbortController();
            const t = setTimeout(() => ctrl.abort(), timeoutMs);
            try {
                const r = await fetch(url, { signal: ctrl.signal });
                if (!r.ok) return null;
                return await r.json();
            } catch (e) {
                return null;
            } finally {
                clearTimeout(t);
            }
        };

        const stripHtml = s => String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        const fmtDate = iso => {
            if (!iso) return 'Recent';
            const d = new Date(iso);
            return Number.isNaN(d.getTime()) ? String(iso).slice(0, 10) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        };

        const rssFeeds = [
            // Priority Pillar 1: United Nations, Humanitarian Work & Human Trafficking
            { source: 'UN News', pillar: 'humanitarian_un', url: 'https://news.un.org/feed/subscribe/en/news/all/rss.xml', take: 7 },
            { source: 'ReliefWeb (UN OCHA)', pillar: 'humanitarian_un', url: 'https://reliefweb.int/updates/rss.xml', take: 6 },
            { source: 'The New Humanitarian', pillar: 'humanitarian_un', url: 'https://www.thenewhumanitarian.org/rss/all.xml', take: 5 },
            { source: 'The Guardian — Modern Slavery', pillar: 'human_trafficking', url: 'https://www.theguardian.com/global-development/series/modern-day-slavery-in-focus/rss', take: 5 },
            { source: 'The Guardian — Global Dev', pillar: 'humanitarian_un', url: 'https://www.theguardian.com/global-development/rss', take: 5 },
            // Priority Pillar 2: Companies & Business Domains (Bookmarks)
            { source: 'CNBC Business', pillar: 'companies', url: 'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100003114', take: 5 },
            { source: 'TechCrunch', pillar: 'companies', url: 'https://techcrunch.com/feed/', take: 5 },
            // Priority Pillar 3: AI, Life Sciences & Research (Website + Bookmarks)
            { source: 'Nature', pillar: 'science_ai', url: 'https://www.nature.com/nature.rss', take: 5 },
            { source: 'ScienceDaily AI', pillar: 'science_ai', url: 'https://www.sciencedaily.com/rss/computers_math/artificial_intelligence.xml', take: 5 },
        ];

        // Dynamically add news & science sources discovered in the user's bookmarks
        try {
            const bmUrls = getAllBookmarks().map(b => `${b.domain || ''} ${b.url || ''} ${b.name || ''}`.toLowerCase()).join(' | ');
            const bookmarkFeedCatalog = [
                { match: /dallasnews\.com/, source: 'Dallas Morning News (Bookmark)', pillar: 'companies', url: 'https://www.dallasnews.com/arc/outboundfeeds/rss/?outputType=xml', take: 4 },
                { match: /natmachintell/, source: 'Nature Machine Intelligence (Bookmark)', pillar: 'science_ai', url: 'https://www.nature.com/natmachintell.rss', take: 4 },
                { match: /natcomputsci/, source: 'Nature Computational Science (Bookmark)', pillar: 'science_ai', url: 'https://www.nature.com/natcomputsci.rss', take: 4 },
                { match: /nature\.com\/sdata/, source: 'Nature Scientific Data (Bookmark)', pillar: 'science_ai', url: 'https://www.nature.com/sdata.rss', take: 3 },
                { match: /ieee\.org|computer\.org/, source: 'IEEE Spectrum (Bookmark)', pillar: 'science_ai', url: 'https://spectrum.ieee.org/feeds/feed.rss', take: 4 },
                { match: /acm\.org/, source: 'Communications of the ACM (Bookmark)', pillar: 'science_ai', url: 'https://cacm.acm.org/feed/', take: 4 },
                { match: /nih\.gov/, source: 'NIH Funding & Research (Bookmark)', pillar: 'science_ai', url: 'https://grants.nih.gov/grants/guide/newsfeed/fundingopps.xml', take: 4 },
                { match: /rescue\.org/, source: 'International Rescue Committee (Bookmark)', pillar: 'humanitarian_un', url: 'https://www.rescue.org/rss.xml', take: 4 },
            ];
            bookmarkFeedCatalog.forEach(entry => {
                if (entry.match.test(bmUrls)) rssFeeds.push(entry);
            });
        } catch (e) { }

        const [rssResults, hnComp, hnSci, oa] = await Promise.all([
            Promise.all(rssFeeds.map(f => safeJson(`https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(f.url)}`).then(d => ({ ...f, data: d })))),
            safeJson(`https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(compQuery)}&tags=story&hitsPerPage=6`),
            safeJson(`https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(sciQuery || 'AI')}&tags=story&hitsPerPage=5`),
            safeJson(`https://api.openalex.org/works?search=${encodeURIComponent(sciQuery || 'protein graph neural network')}&filter=from_publication_date:${rdDaysAgoIso(60)},to_publication_date:${toIsoDateLocal(new Date())}&sort=publication_date:desc&per-page=4`),
        ]);

        const items = [];
        const seenUrls = new Set();
        const pushItem = (it) => {
            const url = (it.url || '').trim();
            const headline = stripHtml(it.headline);
            if (!url || !headline || seenUrls.has(url)) return;
            seenUrls.add(url);
            items.push({
                id: items.length,
                pillar: it.pillar || 'general',
                headline: headline.slice(0, 180),
                snippet: stripHtml(it.snippet).slice(0, 220),
                source_name: it.source_name || 'News',
                published: fmtDate(it.published),
                url,
            });
        };

        rssResults.forEach(({ source, pillar, take, data }) => {
            ((data && data.items) || []).slice(0, take || 5).forEach(entry => {
                pushItem({
                    pillar,
                    headline: entry.title,
                    snippet: entry.description || entry.content,
                    source_name: source,
                    published: entry.pubDate,
                    url: entry.link,
                });
            });
        });

        (hnComp?.hits || []).forEach(h => {
            if (!h.title) return;
            pushItem({
                pillar: 'companies',
                headline: h.title,
                snippet: `Hacker News tech/company discussion (${h.points || 0} pts, ${h.num_comments || 0} comments).`,
                source_name: 'Hacker News',
                published: h.created_at,
                url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
            });
        });

        (hnSci?.hits || []).forEach(h => {
            if (!h.title) return;
            pushItem({
                pillar: 'science_ai',
                headline: h.title,
                snippet: `Hacker News AI/science discussion (${h.points || 0} pts).`,
                source_name: 'Hacker News',
                published: h.created_at,
                url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
            });
        });

        ((oa && oa.results) || []).forEach(w => {
            const url = w.doi || w.primary_location?.landing_page_url || w.id;
            pushItem({
                pillar: 'science_ai',
                headline: w.display_name || w.title,
                snippet: `New peer-reviewed work${w.primary_location?.source?.display_name ? ' in ' + w.primary_location.source.display_name : ''}.`,
                source_name: w.primary_location?.source?.display_name || 'OpenAlex Research',
                published: w.publication_date,
                url,
            });
        });

        return items;
    }

    function getRecentNewsArcs() {
        try {
            const arr = JSON.parse(localStorage.getItem(NEWS_ARC_HISTORY_KEY) || '[]');
            return Array.isArray(arr) ? arr.slice(-20) : [];
        } catch (e) { return []; }
    }

    function recordNewsArcs(dateISO, stories) {
        try {
            const prev = getRecentNewsArcs().filter(x => x.date !== dateISO);
            (stories || []).slice(0, 6).forEach(s => {
                prev.push({ date: dateISO, topic: s.topic || '', headline: (s.headline || '').slice(0, 110) });
            });
            localStorage.setItem(NEWS_ARC_HISTORY_KEY, JSON.stringify(prev.slice(-30)));
        } catch (e) { }
    }

    function buildStructuredFallbackBriefing(pool, prof) {
        const ranked = rankLiveNewsLocally(pool, prof);
        const humPool = ranked.filter(x => x.pillar === 'human_trafficking' || x.pillar === 'humanitarian_un');
        const compPool = ranked.filter(x => x.pillar === 'companies');
        const sciPool = ranked.filter(x => x.pillar === 'science_ai');

        const used = new Set();
        const takeOne = (arr) => {
            const hit = arr.find(x => !used.has(x.url));
            if (hit) used.add(hit.url);
            return hit || null;
        };

        const lead = takeOne(humPool) || takeOne(ranked);
        const deep = takeOne(humPool.filter(x => x.pillar === 'human_trafficking')) || takeOne(humPool) || takeOne(sciPool) || takeOne(ranked);
        const quick = [
            takeOne(humPool),
            takeOne(compPool),
            takeOne(sciPool),
            takeOne(compPool),
            takeOne(ranked),
        ].filter(Boolean);

        const enrich = (st, isDeep) => st ? ({
            ...st,
            long_term_impact: st.long_term_impact || (isDeep ? 'Signals ongoing structural shifts in policy, international funding, and institutional accountability.' : ''),
            arc_evolution: st.arc_evolution || 'Tracked against live humanitarian, UN, and domain feeds.',
        }) : null;

        return {
            lead_story: enrich(lead, true),
            quick_hits: quick.map(q => enrich(q, false)),
            deep_dive: enrich(deep, true),
        };
    }

    function rankLiveNewsLocally(pool, prof) {
        const kwList = [
            'trafficking', 'slavery', 'unhcr', 'unodc', 'ocha', 'humanitarian', 'united nations', 'refugee', 'aid',
            ...(prof?.keywords || []),
            ...(prof?.companies_and_orgs || []),
            ...(prof?.core_themes || []).map(t => typeof t === 'string' ? t : `${t.topic || ''} ${t.focus || ''}`),
        ].join(' ').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2);
        const kwSet = new Set(kwList);

        const scored = pool.map(it => {
            const txt = `${it.headline} ${it.snippet} ${it.source_name}`.toLowerCase();
            let score = it.pillar === 'human_trafficking' ? 4.5 : (it.pillar === 'humanitarian_un' ? 3.5 : 1.0);
            const matched = [];
            kwSet.forEach(w => {
                if (txt.includes(w)) {
                    score += 2;
                    if (matched.length < 3) matched.push(w);
                }
            });
            return {
                ...it,
                _score: score,
                topic: it.pillar === 'human_trafficking' ? 'Human Trafficking'
                    : (it.pillar === 'humanitarian_un' ? 'UN & Humanitarian'
                    : (it.pillar === 'companies' ? 'Bookmarks & Companies' : 'AI & Science')),
                summary: it.snippet || `Update from ${it.source_name}.`,
                why_relevant: matched.length ? `Matches profile: ${matched.join(', ')}` : `Live coverage via ${it.source_name}`,
            };
        });

        scored.sort((a, b) => b._score - a._score);
        return scored;
    }

    function formatBriefingAsMarkdown(bundle) {
        const dt = bundle?.generatedAt ? new Date(bundle.generatedAt).toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }) : 'Today';
        const lines = [`# ${NEWS_DIGEST_SUBJECT} — ${dt}`, ''];
        const b = bundle?.briefing;
        if (b?.lead_story) {
            const s = b.lead_story;
            lines.push(`## LEAD STORY: ${s.headline}`);
            lines.push(`- **Topic:** ${s.topic || 'Briefing'} | **Source:** [${s.source_name || 'Source'}](${s.url}) (${s.published || 'Recent'})`);
            lines.push(`- **Summary:** ${s.summary || ''}`);
            if (s.long_term_impact) lines.push(`- **Why It Matters Long-Term:** ${s.long_term_impact}`);
            if (s.arc_evolution) lines.push(`- **Story Arc Evolution:** ${s.arc_evolution}`);
            lines.push('');
        }
        if (Array.isArray(b?.quick_hits) && b.quick_hits.length) {
            lines.push('## QUICK HITS');
            b.quick_hits.forEach((q, idx) => {
                lines.push(`${idx + 1}. **${q.headline}** — ${q.summary || ''} ([${q.source_name || 'Source'}](${q.url}))${q.why_relevant ? ` *— ${q.why_relevant}*` : ''}`);
            });
            lines.push('');
        }
        if (b?.deep_dive) {
            const d = b.deep_dive;
            lines.push(`## DEEP DIVE: ${d.headline}`);
            lines.push(`- **Topic:** ${d.topic || 'Deep Dive'} | **Source:** [${d.source_name || 'Source'}](${d.url}) (${d.published || 'Recent'})`);
            lines.push(`- **Analysis:** ${d.summary || ''}`);
            if (d.long_term_impact) lines.push(`- **Long-Term Impact:** ${d.long_term_impact}`);
            if (d.arc_evolution) lines.push(`- **Ongoing Arc:** ${d.arc_evolution}`);
            lines.push('');
        }
        return lines.join('\n');
    }

    window.copyDashboardNewsMarkdown = async function () {
        try {
            const bundle = JSON.parse(localStorage.getItem(NEWS_CACHE_KEY) || 'null');
            if (!bundle || !bundle.briefing) {
                showPortalToast('Generate today\'s briefing first before copying.', 'warn');
                return;
            }
            const md = formatBriefingAsMarkdown(bundle);
            await navigator.clipboard.writeText(md);
            showPortalToast('Copied Daily Investigative News Digest (Markdown with citations)');
        } catch (err) {
            showPortalToast(`Copy failed: ${err.message}`, 'error');
        }
    };

    window.emailDashboardNewsDigest = function () {
        try {
            const bundle = JSON.parse(localStorage.getItem(NEWS_CACHE_KEY) || 'null');
            if (!bundle || !bundle.briefing) {
                showPortalToast('Generate today\'s briefing first before drafting email.', 'warn');
                return;
            }
            const md = formatBriefingAsMarkdown(bundle).slice(0, 1850);
            const mailto = `mailto:${encodeURIComponent(NEWS_DIGEST_EMAIL)}?subject=${encodeURIComponent(NEWS_DIGEST_SUBJECT)}&body=${encodeURIComponent(md)}`;
            window.location.href = mailto;
            showPortalToast(`Opening email draft to ${NEWS_DIGEST_EMAIL}`);
        } catch (err) {
            showPortalToast(`Could not open email draft: ${err.message}`, 'error');
        }
    };

    function matchStoryToGroundedSource(story, groundingSources) {
        const directUrl = (story.url || '').trim();
        if (directUrl && /^https?:\/\//i.test(directUrl)) return directUrl;
        if (Array.isArray(groundingSources) && groundingSources.length) {
            const hay = `${story.headline || ''} ${story.source_name || ''}`.toLowerCase();
            const hit = groundingSources.find(s => s.uri && hay.includes(String(s.title || '').toLowerCase().slice(0, 18)));
            if (hit) return hit.uri;
        }
        return `https://news.google.com/search?q=${encodeURIComponent(story.headline || story.topic || '')}`;
    }

    function renderBriefingStoryCard(st, variant, sources) {
        if (!st) return '';
        const href = matchStoryToGroundedSource(st, sources);
        const topic = st.topic || 'Briefing';
        const srcName = st.source_name || 'News';
        const pub = st.published || 'Recent';

        if (variant === 'lead') {
            return `
                <article class="bg-gradient-to-br from-teal-950/50 via-slate-950 to-slate-950 border border-teal-500/40 rounded-xl p-4 space-y-2 shadow">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <div class="flex flex-wrap items-center gap-1.5">
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-rose-500/20 text-rose-300 border border-rose-500/40"><i class="fas fa-bolt mr-1"></i>Lead Story</span>
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-teal-500/15 text-teal-300 border border-teal-500/30">${escapeHtml(topic)}</span>
                            <span class="text-[10px] font-mono text-slate-400">${escapeHtml(srcName)} &bull; ${escapeHtml(pub)}</span>
                        </div>
                        <a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" class="text-[11px] font-bold text-sky-400 hover:text-sky-300 inline-flex items-center gap-1">Source <i class="fas fa-external-link-alt text-[9px]"></i></a>
                    </div>
                    <h3 class="text-sm font-bold text-white leading-snug"><a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" class="hover:text-sky-300 transition">${escapeHtml(st.headline || '')}</a></h3>
                    <p class="text-[11px] text-slate-200 leading-relaxed">${escapeHtml(st.summary || '')}</p>
                    ${st.long_term_impact ? `<div class="text-[11px] text-amber-200/90 bg-amber-500/10 border border-amber-500/20 rounded-lg px-2.5 py-1.5"><strong class="text-amber-300">Long-Term Impact:</strong> ${escapeHtml(st.long_term_impact)}</div>` : ''}
                    ${st.arc_evolution ? `<div class="text-[10px] text-sky-300/90 flex items-start gap-1.5"><i class="fas fa-project-diagram mt-0.5 text-[9px]"></i><span><strong>Arc Evolution:</strong> ${escapeHtml(st.arc_evolution)}</span></div>` : ''}
                </article>
            `;
        }

        if (variant === 'deep') {
            return `
                <article class="bg-slate-950/90 border border-emerald-500/35 rounded-xl p-4 space-y-2">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <div class="flex flex-wrap items-center gap-1.5">
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"><i class="fas fa-microscope mr-1"></i>Deep Dive</span>
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-800 text-slate-200 border border-slate-700">${escapeHtml(topic)}</span>
                            <span class="text-[10px] font-mono text-slate-400">${escapeHtml(srcName)} &bull; ${escapeHtml(pub)}</span>
                        </div>
                        <a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" class="text-[11px] font-bold text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1">Cite <i class="fas fa-external-link-alt text-[9px]"></i></a>
                    </div>
                    <h3 class="text-xs sm:text-sm font-bold text-white leading-snug"><a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" class="hover:text-emerald-300 transition">${escapeHtml(st.headline || '')}</a></h3>
                    <p class="text-[11px] text-slate-300 leading-relaxed">${escapeHtml(st.summary || '')}</p>
                    ${st.long_term_impact ? `<div class="text-[11px] text-emerald-200/90"><strong class="text-emerald-300">Why It Matters:</strong> ${escapeHtml(st.long_term_impact)}</div>` : ''}
                    ${st.arc_evolution ? `<div class="text-[10px] text-slate-400"><strong class="text-slate-300">Ongoing Arc:</strong> ${escapeHtml(st.arc_evolution)}</div>` : ''}
                </article>
            `;
        }

        return `
            <article class="bg-slate-950/70 hover:bg-slate-950 border border-slate-800/80 hover:border-sky-500/40 rounded-xl p-3 transition space-y-1">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex flex-wrap items-center gap-1.5">
                        <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-500/15 text-sky-300 border border-sky-500/30">${escapeHtml(topic)}</span>
                        <span class="text-[10px] font-mono text-slate-400">${escapeHtml(srcName)} &bull; ${escapeHtml(pub)}</span>
                    </div>
                    <a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" class="text-[10px] font-semibold text-sky-400 hover:text-sky-300 inline-flex items-center gap-1 flex-shrink-0">Read <i class="fas fa-external-link-alt text-[8px]"></i></a>
                </div>
                <h4 class="text-xs font-bold text-white leading-snug"><a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" class="hover:text-sky-300 transition">${escapeHtml(st.headline || '')}</a></h4>
                <p class="text-[11px] text-slate-300 leading-relaxed">${escapeHtml(st.summary || '')}</p>
                ${st.why_relevant ? `<div class="text-[10px] text-emerald-300/85">${escapeHtml(st.why_relevant)}</div>` : ''}
            </article>
        `;
    }

    function renderDashboardCuratedNews(bundle) {
        const listEl = document.getElementById('dashboard-news-list');
        const badgeEl = document.getElementById('news-date-badge');
        const srcBar = document.getElementById('news-sources-bar');
        if (!listEl) return;

        const sources = Array.isArray(bundle?.groundingSources) ? bundle.groundingSources : [];
        const b = bundle?.briefing || null;
        const legacyStories = Array.isArray(bundle?.stories) ? bundle.stories : [];

        if (badgeEl) {
            const dt = bundle?.generatedAt
                ? new Date(bundle.generatedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
                : 'Today';
            badgeEl.textContent = `${dt} • ${bundle?.modeLabel || bundle?.model || 'Gemini Semantic'}`;
        }

        if (!b && !legacyStories.length) {
            listEl.innerHTML = '<div class="bg-slate-950/60 border border-slate-800 rounded-xl p-5 text-center text-xs text-slate-400">No stories returned. Click <strong>Refresh</strong> to try again.</div>';
            if (srcBar) srcBar.classList.add('hidden');
            return;
        }

        if (b) {
            const quickHtml = (b.quick_hits || []).length
                ? `<div class="space-y-2"><div class="text-[10px] uppercase tracking-wider font-bold text-slate-400 px-1 pt-1"><i class="fas fa-stream mr-1 text-sky-400"></i>Quick Hits (UN/Humanitarian &bull; Bookmark Companies &bull; AI/Science)</div>${b.quick_hits.map(q => renderBriefingStoryCard(q, 'quick', sources)).join('')}</div>`
                : '';
            listEl.innerHTML = [
                renderBriefingStoryCard(b.lead_story, 'lead', sources),
                quickHtml,
                renderBriefingStoryCard(b.deep_dive, 'deep', sources),
            ].filter(Boolean).join('');
        } else {
            listEl.innerHTML = legacyStories.map(st => renderBriefingStoryCard(st, 'quick', sources)).join('');
        }

        if (srcBar) {
            if (sources.length) {
                srcBar.classList.remove('hidden');
                const dedup = [];
                const seenUri = new Set();
                for (const s of sources) {
                    if (!seenUri.has(s.uri)) { seenUri.add(s.uri); dedup.push(s); }
                }
                srcBar.innerHTML = `<span class="font-bold uppercase tracking-wider text-slate-500 mr-1">Cited Sources:</span>` +
                    dedup.slice(0, 8).map(s => `<a href="${escapeHtml(s.uri)}" target="_blank" rel="noopener noreferrer" class="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-sky-300 truncate max-w-[180px]" title="${escapeHtml(s.title || s.uri)}">${escapeHtml(s.title || s.uri)}</a>`).join('');
            } else {
                srcBar.classList.add('hidden');
            }
        }
    }

    window.refreshDashboardCuratedNews = async function (forceRebuildProfile = false) {
        if (!document.getElementById('dashboard-news-widget') || _dashboardNewsBusy) return;
        const apiKey = (localStorage.getItem('gemini_api_key') || '').trim();
        const listEl = document.getElementById('dashboard-news-list');
        if (!apiKey) {
            if (listEl) {
                listEl.innerHTML = `
                    <div class="bg-slate-950/70 border border-slate-800 rounded-xl p-5 text-center space-y-2.5">
                        <p class="text-xs text-slate-300">Add your <strong>Gemini API Key</strong> to parse your website + bookmarks and build your Daily Investigative News Digest.</p>
                        <button type="button" onclick="switchTab('tab-settings')" class="px-3.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold">Open Settings &amp; Security</button>
                    </div>
                `;
            }
            return;
        }

        _dashboardNewsBusy = true;
        const refreshBtn = document.getElementById('news-refresh-btn');
        const rebuildBtn = document.getElementById('news-rebuild-profile-btn');
        const origRefreshHtml = refreshBtn ? refreshBtn.innerHTML : '';
        if (refreshBtn) { refreshBtn.disabled = true; refreshBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> <span>Curating...</span>'; }
        if (rebuildBtn) rebuildBtn.disabled = true;

        try {
            const profileRecord = await ensureSemanticInterestProfile(apiKey, forceRebuildProfile);
            const prof = profileRecord.profile || {};
            const todayISO = toIsoDateLocal(new Date());
            const todayHuman = new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

            setNewsStatusBanner(`Stage 2/2: Fetching live feeds (UN News, ReliefWeb, New Humanitarian, Guardian Modern Slavery, CNBC, TechCrunch, Nature, ScienceDaily, HN, OpenAlex)...`);
            const livePool = await fetchLiveOpenNewsPool(prof);
            if (!livePool.length) {
                throw new Error('Could not reach live news feeds right now. Check your internet connection.');
            }

            let briefing = null;
            let modeLabel = 'Gemini Investigative';
            let quotaFallbackNote = '';
            const recentArcs = getRecentNewsArcs();

            setNewsStatusBanner(`Stage 2/2: Prompting Gemini to curate Lead Story, Quick Hits & Deep Dive from ${livePool.length} live headlines...`);
            const compactPool = livePool.slice(0, 48).map(it => ({
                id: it.id,
                pillar: it.pillar,
                headline: it.headline,
                snippet: it.snippet.slice(0, 130),
                source: it.source_name,
                date: it.published,
            }));

            const curatePrompt = `Today is ${todayHuman}. Curate a "Daily Investigative News Digest" for Dr. Islam Akef Ebeid strictly from LIVE_NEWS_CANDIDATES below.

USER SEMANTIC INTEREST PROFILE (Website + 431 Bookmarks + Investigative Mandate):
Summary: ${prof.semantic_summary || ''}
Priority Humanitarian/UN Focus: Human trafficking, modern slavery, United Nations initiatives (UN OCHA, UNHCR, UNODC, UNICEF), global humanitarian work.
Inferred Companies & Orgs (from Bookmarks): ${(prof.companies_and_orgs || []).join(', ')}
Bookmark Domains: ${(prof.bookmark_domains || []).join(', ')}
Core Themes: ${(prof.core_themes || []).map(t => typeof t === 'string' ? t : t.topic).join(' | ')}

RECENT STORY ARCS (track evolution rather than repeating past framing):
${JSON.stringify(recentArcs.slice(-12))}

LIVE_NEWS_CANDIDATES:
${JSON.stringify(compactPool)}

INSTRUCTIONS:
1. Choose a high-impact LEAD STORY (strongly prioritizing human trafficking, United Nations initiatives, or major humanitarian developments from the past 24-48 hours). Analyze why it matters long-term and how the story arc is evolving.
2. Choose 4 to 5 QUICK HITS covering a balanced mix of: (a) UN / humanitarian / human trafficking updates, (b) news about companies or domains inferred from the user's bookmarks, and (c) AI for life sciences / research / higher-ed computing.
3. Choose 1 DEEP DIVE story (distinct from the Lead Story) analyzing structural long-term significance and ongoing story-arc evolution.
4. Every item MUST reference a real candidate "id" from LIVE_NEWS_CANDIDATES so citations and URLs are 100% factual.

Return ONLY a JSON object:
{
  "lead_story": {"id": number, "topic": "2-4 word tag", "summary": "2 concise factual sentences", "long_term_impact": "1-2 sentences on why it matters long-term", "arc_evolution": "1 sentence on how this ongoing arc is evolving"},
  "quick_hits": [{"id": number, "topic": "2-4 word tag", "summary": "1-2 crisp factual sentences", "why_relevant": "6-12 word tie-in to profile/bookmarks/UN focus"}],
  "deep_dive": {"id": number, "topic": "2-4 word tag", "summary": "2-3 analytical sentences", "long_term_impact": "1-2 sentences on structural impact", "arc_evolution": "1 sentence tracking ongoing evolution"}
}`;

            try {
                const raw = await callGeminiJson(apiKey, curatePrompt, 'gemini-3.8-flash', msg => {
                    setNewsStatusBanner(`Stage 2/2 (Gemini Investigative Curation): ${msg}`);
                });
                const byId = new Map(livePool.map(it => [String(it.id), it]));
                const hydrate = (obj) => {
                    if (!obj || typeof obj !== 'object') return null;
                    const orig = byId.get(String(obj.id));
                    if (!orig) return null;
                    return {
                        headline: orig.headline,
                        summary: obj.summary || orig.snippet || orig.headline,
                        long_term_impact: obj.long_term_impact || '',
                        arc_evolution: obj.arc_evolution || '',
                        why_relevant: obj.why_relevant || '',
                        topic: obj.topic || orig.source_name,
                        source_name: orig.source_name,
                        published: orig.published,
                        url: orig.url,
                    };
                };
                const lead = hydrate(raw?.lead_story);
                const deep = hydrate(raw?.deep_dive);
                const quicks = (Array.isArray(raw?.quick_hits) ? raw.quick_hits : []).map(hydrate).filter(Boolean);
                if (lead || quicks.length || deep) {
                    briefing = { lead_story: lead, quick_hits: quicks, deep_dive: deep };
                    modeLabel = `${_stickyWorkingFlashModel || 'Gemini'} Investigative`;
                }
            } catch (gemErr) {
                if (/quota|429|rate.?limit|billing/i.test(String(gemErr?.message || ''))) {
                    briefing = buildStructuredFallbackBriefing(livePool, prof);
                    modeLabel = 'Live Feeds (Local Rank)';
                    quotaFallbackNote = 'Gemini API Free-Tier quota is currently reached on your key — showing live UN/humanitarian, bookmark-company & science feeds ranked locally. Click Refresh once quota resets.';
                } else {
                    throw gemErr;
                }
            }

            if (!briefing) {
                briefing = buildStructuredFallbackBriefing(livePool, prof);
                modeLabel = 'Live Feeds (Fallback)';
            }

            const flatStories = [briefing.lead_story, ...(briefing.quick_hits || []), briefing.deep_dive].filter(Boolean);
            recordNewsArcs(todayISO, flatStories);
            const groundingSources = flatStories.map(s => ({ title: `${s.source_name}: ${s.headline.slice(0, 32)}`, uri: s.url }));

            const bundle = {
                dateKey: todayISO,
                profileHash: profileRecord.corpusHash,
                generatedAt: new Date().toISOString(),
                model: _stickyWorkingFlashModel || 'local',
                modeLabel,
                briefing,
                stories: flatStories,
                groundingSources,
            };
            try { localStorage.setItem(NEWS_CACHE_KEY, JSON.stringify(bundle)); } catch (e) { }
            renderDashboardCuratedNews(bundle);
            setNewsStatusBanner(quotaFallbackNote);
            showPortalToast(quotaFallbackNote
                ? `Loaded ${flatStories.length} live stories (local rank — Gemini quota reached)`
                : `Curated ${flatStories.length}-story Daily Investigative News Digest via ${modeLabel}`);
        } catch (err) {
            setNewsStatusBanner(`Curated news error: ${err.message}`);
            showPortalToast(`Curated news failed: ${err.message}`, 'error');
        } finally {
            _dashboardNewsBusy = false;
            if (refreshBtn) { refreshBtn.disabled = false; refreshBtn.innerHTML = origRefreshHtml || '<i class="fas fa-sync-alt"></i> <span>Refresh News</span>'; }
            if (rebuildBtn) rebuildBtn.disabled = false;
        }
    };

    // =========================================================================
    // 20. MULTI-INBOX NEWS SYNTHESIS WIDGET (2-STAGE: EXTRACT SUMMARIES -> SYNTHESIZE NEWS)
    // =========================================================================
    const INBOX_BRIDGE_URL_KEY = 'portal_gmail_bridge_url_v1';
    const INBOX_BRIDGE_TOKEN_KEY = 'portal_gmail_bridge_token_v1';
    const INBOX_BRIDGE_DAYS_KEY = 'portal_gmail_bridge_days_v1';
    const INBOX_BRIDGE_LIMIT_KEY = 'portal_gmail_bridge_limit_v1';
    const INBOX_BRIDGE_UNREAD_KEY = 'portal_gmail_bridge_unread_v1';
    const INBOX_BRIDGES_KEY = 'portal_gmail_bridges_v2';
    const INBOX_NEWS_CACHE_KEY = 'portal_inbox_synthesized_news_cache_v2';

    let _inboxNewsBusy = false;
    let _inboxNewsFilter = 'all';

    const INBOX_NEWS_DESKS = {
        lead: {
            label: 'Lead & Urgent',
            badgeCls: 'bg-rose-500/15 text-rose-300 border border-rose-500/35',
            icon: 'fa-bolt',
        },
        academic: {
            label: 'Research & Academic',
            badgeCls: 'bg-sky-500/15 text-sky-300 border border-sky-500/35',
            icon: 'fa-flask',
        },
        industry: {
            label: 'Industry & Tech',
            badgeCls: 'bg-indigo-500/15 text-indigo-300 border border-indigo-500/35',
            icon: 'fa-microchip',
        },
        opportunities: {
            label: 'Opportunities & Events',
            badgeCls: 'bg-amber-500/15 text-amber-300 border border-amber-500/35',
            icon: 'fa-calendar-alt',
        },
        operations: {
            label: 'Operations & Life',
            badgeCls: 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/35',
            icon: 'fa-briefcase',
        },
    };

    const GMAIL_BRIDGE_APPS_SCRIPT_TEMPLATE = `const BRIDGE_SECRET = 'CHANGE_ME_TO_A_STRONG_SECRET_TOKEN';
const BRIDGE_VERSION = 2;

function cleanPlainEmailBody_(raw) {
  var text = String(raw || '')
    .replace(/\\r/g, '')
    .replace(/[\\u200B-\\u200F\\uFEFF\\u034F\\u00AD]/g, '')
    .replace(/https?:\\/\\/\\S{50,}/g, '[link]')
    .replace(/[ \\t]+/g, ' ')
    .replace(/\\n{3,}/g, '\\n\\n')
    .trim();
  var cutMarkers = [
    /\\nOn\\s.+?wrote:\\s*\\n/i,
    /\\n-{3,}\\s*Original Message\\s*-{3,}/i,
    /\\n_{10,}\\n/,
    /\\nUnsubscribe\\b/i,
    /\\nTo unsubscribe\\b/i,
    /\\nManage (?:your )?(?:email )?preferences\\b/i,
    /\\nYou are receiving this email because\\b/i
  ];
  for (var i = 0; i < cutMarkers.length; i++) {
    var m = text.search(cutMarkers[i]);
    if (m > 220) text = text.slice(0, m).trim();
  }
  var lines = text.split('\\n');
  var unquoted = lines.filter(function (ln) { return !/^\\s*>/.test(ln); });
  if (unquoted.join('\\n').trim().length > 100) text = unquoted.join('\\n').trim();
  return text;
}

function doGet(e) {
  var startMs = Date.now();
  try {
    var params = (e && e.parameter) || {};
    var token = String(params.token || '').trim();
    var expected = PropertiesService.getScriptProperties().getProperty('BRIDGE_SECRET') || BRIDGE_SECRET;
    if (!expected || expected === 'CHANGE_ME_TO_A_STRONG_SECRET_TOKEN') {
      return jsonOut({ ok: false, bridgeVersion: BRIDGE_VERSION, error: 'Set BRIDGE_SECRET in your Google Apps Script before deploying.' });
    }
    if (!token || token !== expected) {
      return jsonOut({ ok: false, bridgeVersion: BRIDGE_VERSION, error: 'Unauthorized: invalid bridge token.' });
    }
    var rawDays = parseInt(params.days, 10);
    var days = isNaN(rawDays) ? 30 : Math.max(0, Math.min(365, rawDays));
    var limit = Math.max(1, Math.min(200, parseInt(params.limit || '60', 10) || 60));
    var unreadOnly = String(params.unread || 'false').toLowerCase() === 'true';
    var primaryOnly = String(params.primaryOnly || 'false').toLowerCase() === 'true';

    var threads = [];
    var query = 'in:inbox';
    if (days === 0 && !unreadOnly && !primaryOnly) {
      threads = GmailApp.getInboxThreads(0, limit);
      query = 'in:inbox (all tabs, no date cutoff)';
    } else {
      var queryParts = ['in:inbox'];
      if (days > 0) queryParts.push('newer_than:' + days + 'd');
      if (unreadOnly) queryParts.push('is:unread');
      if (primaryOnly) queryParts.push('category:primary');
      query = queryParts.join(' ');
      threads = GmailApp.search(query, 0, limit);
    }

    var items = [];
    var unreadCount = 0;
    var truncatedByTime = false;
    for (var i = 0; i < threads.length; i++) {
      if (i > 0 && (Date.now() - startMs) > 24000) {
        truncatedByTime = true;
        break;
      }
      try {
        var th = threads[i];
        var msgs = th.getMessages();
        if (!msgs || !msgs.length) continue;
        var latest = msgs[msgs.length - 1];
        var isUnread = th.isUnread();
        if (isUnread) unreadCount++;
        var latestClean = cleanPlainEmailBody_(latest.getPlainBody());
        var combinedBody = latestClean;
        if (msgs.length > 1 && latestClean.length < 300) {
          var firstClean = cleanPlainEmailBody_(msgs[0].getPlainBody());
          if (firstClean) {
            combinedBody = '[Thread Start] ' + firstClean.slice(0, 800) + '\\n\\n[Latest Reply] ' + latestClean.slice(0, 1200);
          }
        }
        var threadId = th.getId();
        items.push({
          id: latest.getId(),
          threadId: threadId,
          subject: th.getFirstMessageSubject() || '(No Subject)',
          from: latest.getFrom() || '',
          date: latest.getDate() ? latest.getDate().toISOString() : '',
          isUnread: isUnread,
          isStarred: th.hasStarredMessages(),
          messageCount: msgs.length,
          labels: th.getLabels().map(function (lb) { return lb.getName(); }),
          snippet: latestClean.slice(0, 260).replace(/\\s+/g, ' ').trim(),
          bodyExcerpt: combinedBody.slice(0, 2200),
          permalink: 'https://mail.google.com/mail/u/0/#inbox/' + threadId
        });
      } catch (threadErr) {}
    }
    return jsonOut({
      ok: true,
      bridgeVersion: BRIDGE_VERSION,
      account: Session.getActiveUser().getEmail() || 'Gmail Inbox',
      fetchedAt: new Date().toISOString(),
      query: query,
      days: days,
      limit: limit,
      primaryOnly: primaryOnly,
      truncatedByTime: truncatedByTime,
      totalMatched: threads.length,
      totalReturned: items.length,
      unreadCount: unreadCount,
      emails: items
    });
  } catch (err) {
    return jsonOut({ ok: false, bridgeVersion: BRIDGE_VERSION, error: String(err && err.message ? err.message : err) });
  }
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}`;

    function normalizeInboxDays(raw) {
        const n = parseInt(raw, 10);
        if (Number.isNaN(n)) return 30;
        return Math.max(0, Math.min(365, n));
    }

    function normalizeInboxLimit(raw) {
        const n = parseInt(raw, 10);
        if (Number.isNaN(n)) return 60;
        return Math.max(5, Math.min(200, n));
    }

    function getInboxBridges() {
        try {
            const raw = JSON.parse(localStorage.getItem(INBOX_BRIDGES_KEY) || 'null');
            if (Array.isArray(raw) && raw.length > 0) {
                const widenedFlag = 'portal_gmail_bridges_widened_v2';
                const shouldWidenLegacyDefault = !localStorage.getItem(widenedFlag);
                let didWiden = false;
                const mapped = raw.filter(b => b && b.url && b.token).map((b, i) => {
                    let days = normalizeInboxDays(b.days);
                    let limit = normalizeInboxLimit(b.limit);
                    if (shouldWidenLegacyDefault && days === 7 && limit === 25) {
                        days = 30;
                        limit = 60;
                        didWiden = true;
                    }
                    return {
                        id: b.id || `inbox-${i + 1}`,
                        label: (b.label || b.account || `Inbox ${i + 1}`).trim(),
                        url: String(b.url || '').trim(),
                        token: String(b.token || '').trim(),
                        days,
                        limit,
                        unreadOnly: Boolean(b.unreadOnly),
                        primaryOnly: Boolean(b.primaryOnly),
                        enabled: b.enabled !== false,
                        account: b.account || '',
                        bridgeVersion: Number(b.bridgeVersion || 0) || 0,
                    };
                });
                if (shouldWidenLegacyDefault) {
                    try { localStorage.setItem(widenedFlag, '1'); } catch (e) { }
                    if (didWiden) saveInboxBridges(mapped);
                }
                return mapped;
            }
        } catch (e) { }

        // Seamless one-time migration from legacy single-inbox v1 config (widen to 30d / 60 emails / all tabs)
        const legacyUrl = (localStorage.getItem(INBOX_BRIDGE_URL_KEY) || '').trim();
        const legacyTok = (localStorage.getItem(INBOX_BRIDGE_TOKEN_KEY) || '').trim();
        if (legacyUrl && legacyTok) {
            const migrated = [{
                id: 'inbox-primary',
                label: 'Primary Gmail',
                url: legacyUrl,
                token: legacyTok,
                days: 30,
                limit: 60,
                unreadOnly: false,
                primaryOnly: false,
                enabled: true,
                account: '',
                bridgeVersion: 0,
            }];
            saveInboxBridges(migrated);
            return migrated;
        }
        return [];
    }

    function saveInboxBridges(bridges) {
        const clean = Array.isArray(bridges) ? bridges : [];
        try { localStorage.setItem(INBOX_BRIDGES_KEY, JSON.stringify(clean)); } catch (e) { }
        // Keep v1 mirror updated with first bridge for compatibility
        if (clean.length > 0) {
            localStorage.setItem(INBOX_BRIDGE_URL_KEY, clean[0].url);
            localStorage.setItem(INBOX_BRIDGE_TOKEN_KEY, clean[0].token);
            localStorage.setItem(INBOX_BRIDGE_DAYS_KEY, String(clean[0].days));
            localStorage.setItem(INBOX_BRIDGE_LIMIT_KEY, String(clean[0].limit));
            localStorage.setItem(INBOX_BRIDGE_UNREAD_KEY, String(Boolean(clean[0].unreadOnly)));
        } else {
            localStorage.removeItem(INBOX_BRIDGE_URL_KEY);
            localStorage.removeItem(INBOX_BRIDGE_TOKEN_KEY);
        }
        updateInboxConnectButtonBadge(clean);
    }

    function updateInboxConnectButtonBadge(bridges) {
        const lbl = document.getElementById('inbox-connect-btn-label');
        const list = Array.isArray(bridges) ? bridges : getInboxBridges();
        const activeCnt = list.filter(b => b.enabled !== false).length;
        if (lbl) {
            lbl.textContent = activeCnt > 0 ? `Inboxes (${activeCnt})` : 'Inboxes';
        }
    }

    function renderInboxBridgesList() {
        const listEl = document.getElementById('inbox-bridge-list');
        const bridges = getInboxBridges();
        updateInboxConnectButtonBadge(bridges);
        if (!listEl) return;
        if (!bridges.length) {
            listEl.innerHTML = `<div class="text-[11px] text-slate-500 italic bg-slate-900/60 border border-slate-800 rounded-lg px-3 py-2">No inboxes connected yet. Add your first Gmail Apps Script bridge below.</div>`;
            return;
        }
        const dayOpts = [
            { v: 7, l: '7 days' },
            { v: 14, l: '14 days' },
            { v: 30, l: '30 days' },
            { v: 90, l: '90 days' },
            { v: 0, l: 'All Inbox' },
        ];
        const limOpts = [25, 60, 100, 150, 200];

        listEl.innerHTML = bridges.map(b => {
            const verBadge = b.bridgeVersion >= 2
                ? `<span class="px-1.5 py-0.5 rounded text-[9px] font-mono bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">v${b.bridgeVersion}</span>`
                : (b.account ? `<span class="px-1.5 py-0.5 rounded text-[9px] font-mono bg-amber-500/15 text-amber-300 border border-amber-500/35" title="Older v1 Apps Script excludes Promotions/Social and caps at 50 emails">v1 (update recommended)</span>` : '');
            return `
            <div class="bg-slate-900/90 border border-slate-800 rounded-lg p-3 space-y-2">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex items-center gap-2 min-w-0">
                        <input type="checkbox" ${b.enabled !== false ? 'checked' : ''} onchange="toggleInboxBridgeEnabled('${escapeHtml(b.id)}')" class="rounded border-slate-700 bg-slate-950 text-emerald-500 focus:ring-emerald-500 cursor-pointer" title="Include this inbox in news synthesis" />
                        <span class="text-xs font-bold text-white truncate">${escapeHtml(b.label)}</span>
                        ${b.account && b.account !== b.label ? `<span class="text-[10px] font-mono text-emerald-300/90 truncate">${escapeHtml(b.account)}</span>` : ''}
                        ${verBadge}
                    </div>
                    <button type="button" onclick="removeInboxBridge('${escapeHtml(b.id)}')" class="px-2 py-1 rounded-md bg-slate-800 hover:bg-rose-600/80 text-slate-300 hover:text-white text-[10px] font-semibold transition" title="Remove this inbox bridge">
                        <i class="fas fa-trash-alt"></i>
                    </button>
                </div>
                <div class="flex flex-wrap items-center gap-2.5 text-[11px] pl-5">
                    <label class="flex items-center gap-1.5 text-slate-400">
                        <span>Window:</span>
                        <select onchange="updateInboxBridgeField('${escapeHtml(b.id)}', 'days', this.value)" class="bg-slate-950 border border-slate-700 rounded px-1.5 py-0.5 text-[11px] text-slate-200 outline-none">
                            ${dayOpts.map(o => `<option value="${o.v}" ${Number(b.days) === o.v ? 'selected' : ''}>${o.l}</option>`).join('')}
                        </select>
                    </label>
                    <label class="flex items-center gap-1.5 text-slate-400">
                        <span>Max:</span>
                        <select onchange="updateInboxBridgeField('${escapeHtml(b.id)}', 'limit', this.value)" class="bg-slate-950 border border-slate-700 rounded px-1.5 py-0.5 text-[11px] text-slate-200 outline-none">
                            ${limOpts.map(v => `<option value="${v}" ${Number(b.limit) === v ? 'selected' : ''}>${v} emails</option>`).join('')}
                        </select>
                    </label>
                    <label class="flex items-center gap-1.5 text-slate-300 cursor-pointer select-none">
                        <input type="checkbox" ${b.unreadOnly ? 'checked' : ''} onchange="updateInboxBridgeField('${escapeHtml(b.id)}', 'unreadOnly', this.checked)" class="rounded border-slate-700 bg-slate-950 text-emerald-500 focus:ring-emerald-500" />
                        Unread only
                    </label>
                    <label class="flex items-center gap-1.5 text-slate-300 cursor-pointer select-none" title="Leave unchecked to include newsletters, digests, Promotions & Social tabs">
                        <input type="checkbox" ${b.primaryOnly ? 'checked' : ''} onchange="updateInboxBridgeField('${escapeHtml(b.id)}', 'primaryOnly', this.checked)" class="rounded border-slate-700 bg-slate-950 text-emerald-500 focus:ring-emerald-500" />
                        Primary only
                    </label>
                </div>
            </div>`;
        }).join('');
    }

    function hydrateInboxBridgeForm() {
        renderInboxBridgesList();
    }

    function setInboxNewsStatus(msg) {
        const el = document.getElementById('inbox-news-status-banner');
        if (!el) return;
        if (!msg) {
            el.classList.add('hidden');
            el.textContent = '';
        } else {
            el.classList.remove('hidden');
            el.textContent = msg;
        }
    }

    window.toggleInboxBridgeConfigDrawer = function (forceOpen) {
        const drawer = document.getElementById('inbox-bridge-config-drawer');
        if (!drawer) return;
        hydrateInboxBridgeForm();
        if (forceOpen === true) drawer.classList.remove('hidden');
        else if (forceOpen === false) drawer.classList.add('hidden');
        else drawer.classList.toggle('hidden');
    };

    window.toggleInboxBridgeEnabled = function (bridgeId) {
        const bridges = getInboxBridges().map(b => b.id === bridgeId ? { ...b, enabled: !(b.enabled !== false) } : b);
        saveInboxBridges(bridges);
        renderInboxBridgesList();
    };

    window.updateInboxBridgeField = function (bridgeId, field, value) {
        const bridges = getInboxBridges().map(b => {
            if (b.id !== bridgeId) return b;
            if (field === 'days') return { ...b, days: normalizeInboxDays(value) };
            if (field === 'limit') return { ...b, limit: normalizeInboxLimit(value) };
            if (field === 'unreadOnly') return { ...b, unreadOnly: Boolean(value) };
            if (field === 'primaryOnly') return { ...b, primaryOnly: Boolean(value) };
            return b;
        });
        saveInboxBridges(bridges);
        showPortalToast('Inbox scan settings saved — click Synthesize News to refresh.', 'info');
    };

    window.applyDeepScanPresetToInboxes = async function () {
        const bridges = getInboxBridges();
        if (!bridges.length) {
            showPortalToast('Connect at least one inbox bridge first.', 'warn');
            return;
        }
        const updated = bridges.map(b => ({
            ...b,
            days: 0,
            limit: 100,
            unreadOnly: false,
            primaryOnly: false,
            enabled: true,
        }));
        saveInboxBridges(updated);
        renderInboxBridgesList();
        toggleInboxBridgeConfigDrawer(false);
        showPortalToast('Set all inboxes to Deep Scan (All Inbox, 100 emails, all tabs) — synthesizing...');
        await refreshDashboardInboxNews(true);
    };

    window.removeInboxBridge = function (bridgeId) {
        const bridges = getInboxBridges().filter(b => b.id !== bridgeId);
        saveInboxBridges(bridges);
        renderInboxBridgesList();
        showPortalToast('Removed inbox bridge');
    };

    window.copyGmailAppsScriptCode = async function () {
        try {
            await navigator.clipboard.writeText(GMAIL_BRIDGE_APPS_SCRIPT_TEMPLATE);
            showPortalToast('Copied v2 Gmail Apps Script (All Tabs + up to 200 emails) to clipboard!');
        } catch (e) {
            showPortalToast('See scripts/gmail_inbox_bridge.gs in your repo.', 'warn');
        }
    };

    window.saveInboxBridgeConfig = async function (event) {
        if (event) event.preventDefault();
        const labelInput = document.getElementById('inbox-bridge-label-input');
        const urlInput = document.getElementById('inbox-bridge-url-input');
        const tokInput = document.getElementById('inbox-bridge-token-input');
        const url = (urlInput?.value || '').trim();
        const token = (tokInput?.value || '').trim();
        const days = normalizeInboxDays(document.getElementById('inbox-bridge-days-select')?.value);
        const limit = normalizeInboxLimit(document.getElementById('inbox-bridge-limit-select')?.value);
        const unreadOnly = Boolean(document.getElementById('inbox-bridge-unread-check')?.checked);
        const primaryOnly = Boolean(document.getElementById('inbox-bridge-primary-check')?.checked);
        if (!url || !token) {
            showPortalToast('Enter both the Apps Script Web App URL and secret token.', 'error');
            return;
        }

        const bridges = getInboxBridges();
        const label = (labelInput?.value || '').trim() || `Inbox ${bridges.length + 1}`;
        const existingIdx = bridges.findIndex(b => b.url === url);
        if (existingIdx >= 0) {
            bridges[existingIdx] = {
                ...bridges[existingIdx],
                label,
                token,
                days,
                limit,
                unreadOnly,
                primaryOnly,
                enabled: true,
            };
        } else {
            bridges.push({
                id: `inbox-${Date.now()}`,
                label,
                url,
                token,
                days,
                limit,
                unreadOnly,
                primaryOnly,
                enabled: true,
                account: '',
                bridgeVersion: 0,
            });
        }
        saveInboxBridges(bridges);
        if (labelInput) labelInput.value = '';
        if (urlInput) urlInput.value = '';
        if (tokInput) tokInput.value = '';
        renderInboxBridgesList();
        toggleInboxBridgeConfigDrawer(false);
        showPortalToast(`Saved "${label}" — extracting email summaries & synthesizing news...`);
        await refreshDashboardInboxNews(true);
    };

    window.clearInboxBridgeConfig = function () {
        saveInboxBridges([]);
        localStorage.removeItem(INBOX_NEWS_CACHE_KEY);
        renderInboxBridgesList();
        setInboxNewsStatus('');
        const filters = document.getElementById('inbox-news-filters');
        if (filters) filters.classList.add('hidden');
        const bodyEl = document.getElementById('dashboard-inbox-news-body');
        if (bodyEl) {
            bodyEl.innerHTML = `
                <div class="bg-slate-950/60 border border-slate-800/80 rounded-xl p-5 text-center space-y-2.5">
                    <p class="text-xs text-slate-300">All Gmail Bridges disconnected. Connect one or more read-only <strong>Gmail Apps Script Bridges</strong> to extract summaries from every email and synthesize your Inbox News Briefing.</p>
                    <button type="button" onclick="toggleInboxBridgeConfigDrawer(true)" class="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold">Connect Gmail Inbox</button>
                </div>`;
        }
        showPortalToast('Disconnected all Gmail Bridges');
    };

    window.setInboxNewsFilter = function (filterKey) {
        _inboxNewsFilter = filterKey || 'all';
        document.querySelectorAll('#inbox-news-filters .inbox-news-pill').forEach(btn => {
            const key = btn.getAttribute('data-inbox-filter');
            const active = key === _inboxNewsFilter;
            if (active) {
                btn.className = 'inbox-news-pill px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-600 text-white';
            } else if (key === 'actions') {
                btn.className = 'inbox-news-pill px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-500/10 text-amber-300 hover:bg-amber-500/20 border border-amber-500/40';
            } else if (key === 'summaries') {
                btn.className = 'inbox-news-pill px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-800/70 text-slate-400 hover:bg-slate-700 border border-slate-700/60';
            } else {
                btn.className = 'inbox-news-pill px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700';
            }
        });
        try {
            const cached = JSON.parse(localStorage.getItem(INBOX_NEWS_CACHE_KEY) || 'null');
            if (cached) renderDashboardInboxNews(cached);
        } catch (e) { }
    };

    // -------------------------------------------------------------------------
    // Stage 0 Helper: Clean raw email body & sender metadata for extraction
    // -------------------------------------------------------------------------
    function cleanEmailSenderName(rawFrom) {
        const s = String(rawFrom || '').trim();
        const beforeAngle = s.replace(/<.*?>/g, '').replace(/"/g, '').trim();
        if (beforeAngle && beforeAngle.length > 1) return beforeAngle;
        const emailMatch = s.match(/([a-zA-Z0-9._%+-]+)@([a-zA-Z0-9.-]+)/);
        return emailMatch ? `${emailMatch[1]} (${emailMatch[2]})` : (s || 'Inbox');
    }

    function cleanEmailSubject(rawSubj) {
        return String(rawSubj || '')
            .replace(/^\s*(?:(?:re|fwd|fw)\s*:\s*)+/i, '')
            .replace(/^\s*\[(?:ext|external|caution|newsletter|digest|alert)\]\s*/i, '')
            .replace(/\s+/g, ' ')
            .trim() || '(No Subject)';
    }

    function cleanInboxEmailText(rawText) {
        let text = String(rawText || '')
            .replace(/\r/g, '')
            .replace(/[\u200B-\u200F\uFEFF\u034F\u00AD]/g, '')
            .replace(/<[^>]{1,120}>/g, ' ')
            .replace(/https?:\/\/\S+/g, ' ')
            .replace(/\[image:[^\]]*\]/gi, ' ')
            .replace(/[=_\-*~]{5,}/g, '\n')
            .replace(/[ \t]+/g, ' ')
            .replace(/\n{3,}/g, '\n\n')
            .trim();

        const cutPatterns = [
            /\nOn\s.+?wrote:\s*/i,
            /\n-{2,}\s*Original Message\s*-{2,}/i,
            /\nUnsubscribe\b/i,
            /\nTo unsubscribe\b/i,
            /\nYou are receiving this email because\b/i,
            /\nManage (?:your )?(?:email )?preferences\b/i,
            /\nSent from my (?:iPhone|iPad|Android|Galaxy)/i,
            /\nCONFIDENTIALITY NOTICE\b/i,
        ];
        for (const pat of cutPatterns) {
            const idx = text.search(pat);
            if (idx > 140) text = text.slice(0, idx).trim();
        }
        const lines = text.split('\n').filter(ln => !/^\s*>/.test(ln));
        if (lines.join('\n').trim().length > 80) text = lines.join('\n').trim();
        return text;
    }

    const INBOX_STOP_WORDS = new Set([
        'about','after','again','all','also','and','any','are','because','been','before','being','between',
        'both','but','can','could','date','dear','does','doing','done','email','emails','for','from','fwd',
        'get','getting','good','great','has','have','hello','here','hope','into','its','just','know','let',
        'like','mail','make','may','message','more','most','need','new','not','now','our','out','over',
        'please','regards','reply','said','see','send','sent','should','some','team','thank','thanks',
        'that','the','their','them','there','these','they','this','those','time','today','update','use',
        'very','view','want','was','web','week','well','were','what','when','where','which','while','who',
        'will','with','would','you','your','yours'
    ]);

    function tokenizeInboxText(text) {
        return String(text || '')
            .toLowerCase()
            .replace(/[^a-z0-9\s-]/g, ' ')
            .split(/\s+/)
            .filter(w => w.length >= 3 && !INBOX_STOP_WORDS.has(w) && !/^\d+$/.test(w));
    }

    function normalizeInboxCategory(rawCat) {
        const c = String(rawCat || '').toLowerCase().trim();
        if (c === 'noise' || c === 'low' || c === 'spam' || c === 'automated') return 'noise';
        if (c.includes('lead') || c.includes('urgent') || c.includes('action') || c.includes('breaking')) return 'lead';
        if (c.includes('acad') || c.includes('research') || c.includes('univ') || c.includes('work') || c.includes('lab') || c.includes('teach')) return 'academic';
        if (c.includes('indus') || c.includes('tech') || c.includes('ai') || c.includes('news') || c.includes('science') || c.includes('world')) return 'industry';
        if (c.includes('opp') || c.includes('event') || c.includes('grant') || c.includes('conf') || c.includes('invite') || c.includes('cfp')) return 'opportunities';
        return 'operations';
    }

    // -------------------------------------------------------------------------
    // Stage 1 Fallback: Local Extractive Summarizer (reads body, not subject)
    // -------------------------------------------------------------------------
    function extractEmailSummaryLocally(em) {
        const cleanSubj = cleanEmailSubject(em.subject);
        const sender = cleanEmailSenderName(em.from);
        const body = cleanInboxEmailText(em.bodyExcerpt || em.snippet || '');
        const hay = `${cleanSubj} ${sender} ${body}`;

        // Detect strictly contentless automated machine noise (OTPs, login alerts, bare shipping notices)
        // Never mark newsletters, briefings, digests, or announcements as noise!
        const newsletterSignalRe = /\b(newsletter|digest|briefing|issue\s*#?\d+|weekly|daily|roundup|journal|report|announcement|conference|webinar|seminar|research|grant|policy|article)\b/i;
        const noiseRe = /\b(verification code|one-time (?:code|passcode|password)|security code|2fa|sign-in attempt|new login|new sign-in|your order (?:has )?shipped|out for delivery|package delivered|tracking number|password reset|confirm your email|auto-reply|automatic reply|out of office)\b/i;
        const isNoise = noiseRe.test(hay) && !newsletterSignalRe.test(hay) && body.length < 550;

        // Classify desk category
        const leadRe = /\b(urgent|asap|action required|deadline|due\s+(?:by|on|date)|approval|signature|please respond|decision needed|critical|final notice|overdue|immediately)\b/i;
        const academicRe = /\b(twu|university|faculty|department|student|course|canvas|syllabus|lab|research|manuscript|paper|journal|reviewer|nsf|nih|committee|dean|provost|chair|thesis|dissertation|bioinformatics|protein|curriculum|semester)\b/i;
        const industryRe = /\b(newsletter|digest|briefing|ai\b|openai|google|deepmind|anthropic|nvidia|microsoft|github|release|launch|announcement|market|economy|policy|report|study finds|breakthrough|startup|tech|united nations|un\b|humanitarian)\b/i;
        const oppRe = /\b(invitation|invited|cfp|call for papers|keynote|seminar|workshop|conference|symposium|grant|fellowship|collaboration|webinar|opportunity|panel|award|funding|nomination)\b/i;

        let category = 'operations';
        if (isNoise) category = 'noise';
        else if (leadRe.test(hay)) category = 'lead';
        else if (academicRe.test(hay)) category = 'academic';
        else if (oppRe.test(hay)) category = 'opportunities';
        else if (industryRe.test(hay)) category = 'industry';

        // Extract candidate sentences from body (skip greetings, disclaimers, newsletter preheaders)
        const greetingRe = /^(?:hi|hello|hey|dear|good\s+(?:morning|afternoon|evening)|greetings|hope\s+(?:this|you)|i\s+hope|thank\s+you\s+for|thanks\s+for|view\s+(?:this\s+)?(?:email\s+)?(?:in\s+(?:your\s+)?)?(?:web\s+)?browser|read\s+(?:this\s+)?online|having\s+trouble\s+viewing|trouble\s+reading\s+this|if\s+you\s+(?:can(?:'t|not)|are\s+unable\s+to)\s+(?:see|view|read)|email\s+not\s+displaying|click\s+here|read\s+more|unsubscribe|follow\s+us|copyright|all\s+rights\s+reserved)\b/i;
        const rawSegments = body
            .replace(/\[Thread Start\]|\[Latest Reply\]/g, '\n')
            .split(/(?:\n+|(?<=[.!?])\s+(?=[A-Z0-9"'(]))/)
            .map(s => s.replace(/^[\s•\-*▪►]+/, '').replace(/\s+/g, ' ').trim())
            .filter(s => s.length >= 24 && s.length <= 340 && !greetingRe.test(s) && !/^\[link\]$/i.test(s));

        const infoVerbRe = /\b(announced|launched|released|approved|updated|scheduled|deadline|due|invited|submitted|accepted|published|awarded|changed|required|report|new|starting|ends|opens|closes|funding|grant|meeting|version|million|billion|percent)\b/i;
        const dateNumRe = /\b(?:\d{1,2}\/\d{1,2}|\d+%|\$[\d,]+|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}|\d{1,2}:\d{2}\s*(?:am|pm)?)\b/i;

        const scored = [];
        const seenNorm = new Set();
        rawSegments.forEach((seg, idx) => {
            const norm = seg.toLowerCase().slice(0, 60);
            if (seenNorm.has(norm)) return;
            seenNorm.add(norm);
            let score = 0;
            if (idx < 6) score += 1.5;
            if (seg.length >= 45 && seg.length <= 210) score += 2.0;
            if (infoVerbRe.test(seg)) score += 2.5;
            if (dateNumRe.test(seg)) score += 2.2;
            const properNouns = (seg.match(/\b[A-Z][a-z]{2,}\b/g) || []).length;
            score += Math.min(2.5, properNouns * 0.5);
            if (seg.toLowerCase() === cleanSubj.toLowerCase()) score -= 2.0;
            scored.push({ text: seg, score, idx });
        });
        scored.sort((a, b) => b.score - a.score);

        const topPicked = scored.slice(0, 3).sort((a, b) => a.idx - b.idx).map(s => s.text);
        let summary = '';
        if (topPicked.length >= 2) {
            summary = `${topPicked[0].replace(/[.!?]*$/, '.')} ${topPicked[1].replace(/[.!?]*$/, '.')}`;
        } else if (topPicked.length === 1) {
            summary = topPicked[0].replace(/[.!?]*$/, '.');
        } else {
            const fallbackBody = body.replace(/\s+/g, ' ').slice(0, 220).trim();
            summary = fallbackBody ? `${fallbackBody}${fallbackBody.length >= 220 ? '...' : ''}` : `Message from ${sender} regarding ${cleanSubj}.`;
        }

        const keyPoints = topPicked.slice(0, 3).map(s => s.length > 150 ? s.slice(0, 147) + '...' : s);

        // Extract clean proper noun entities for clustering (split sentences first so phrases never cross boundaries)
        const entMatches = `${cleanSubj}. ${summary}`.match(/\b(?:[A-Z]{2,6}(?:\s+[A-Z][a-z]{2,})?|[A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,}){0,2})\b/g) || [];
        const entities = Array.from(new Set(
            entMatches
                .map(e => e.split(/\s+/).filter(w => !INBOX_STOP_WORDS.has(w.toLowerCase())).join(' ').trim())
                .filter(e => e.length > 2 && !/^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December|Meanwhile|Following|Please|Best|Dear|Hello|Thanks)$/i.test(e))
        )).slice(0, 6);

        const signal = isNoise ? 'low' : (category === 'lead' || em.isUnread || em.isStarred ? 'high' : 'medium');
        const topic = entities.length ? entities.slice(0, 2).join(' · ') : (INBOX_NEWS_DESKS[category]?.label || 'General Update');
        const action_items = isNoise ? [] : extractActionItemsLocally(rawSegments, cleanSubj, sender, category === 'lead');

        return {
            uid: em.uid,
            inbox: em.inboxLabel || em.account || 'Gmail',
            sender,
            subject: cleanSubj,
            date: (em.date || '').slice(0, 10),
            permalink: em.permalink || '',
            topic,
            category,
            signal,
            summary,
            key_points: keyPoints,
            entities,
            action_items,
        };
    }

    // -------------------------------------------------------------------------
    // Stage 1: Extract a Content Summary from EVERY Email (Batched Gemini + Fallback)
    // -------------------------------------------------------------------------
    async function extractAllEmailSummaries(emails, apiKey, onStatus) {
        if (!emails.length) return { summaries: [], usedGemini: false };
        if (!apiKey || typeof callGeminiJson !== 'function') {
            return { summaries: emails.map(extractEmailSummaryLocally), usedGemini: false };
        }

        const BATCH_SIZE = 35;
        const byUid = new Map();
        let usedGemini = false;
        let geminiUnavailable = false;
        const totalBatches = Math.ceil(emails.length / BATCH_SIZE);

        for (let b = 0; b < emails.length; b += BATCH_SIZE) {
            const batchIdx = Math.floor(b / BATCH_SIZE) + 1;
            const batch = emails.slice(b, b + BATCH_SIZE);

            if (geminiUnavailable) {
                batch.forEach(em => byUid.set(em.uid, extractEmailSummaryLocally(em)));
                continue;
            }

            if (onStatus) {
                onStatus(`Stage 1/2: Reading & extracting summaries from every email (batch ${batchIdx}/${totalBatches}, ${emails.length} total)...`);
            }

            const payload = batch.map(em => ({
                uid: em.uid,
                inbox: em.inboxLabel || em.account || 'Gmail',
                from: cleanEmailSenderName(em.from).slice(0, 65),
                date: (em.date || '').slice(0, 10),
                unread: Boolean(em.isUnread),
                subject: cleanEmailSubject(em.subject).slice(0, 140),
                body: cleanInboxEmailText(em.bodyExcerpt || em.snippet || '').slice(0, 850),
            }));

            const extractPrompt = `You are an intelligence analyst extracting the actual substance inside every email for Dr. Islam Akef Ebeid.
Read the BODY of EVERY email below (do NOT just repeat subject lines or metadata). For EACH email, extract what is actually inside it: concrete facts, developments, announcements, decisions, deadlines, numbers, or newsletter/digest news items.

RULES:
1. Return an entry for EVERY single email uid in the input (${payload.length} entries).
2. "summary" must state WHAT IS IN THE EMAIL in 1-2 concrete, information-dense sentences (e.g. if it is a newsletter, briefing, or digest, summarize the actual news stories/developments INSIDE it — NEVER say "X sent a newsletter").
3. "key_points" must list 1-3 specific extracted facts, dates, figures, updates, or takeaways from the email body.
4. IMPORTANT: Newsletters, daily/weekly briefings, research digests, tech/AI/industry bulletins, UN/humanitarian alerts, university announcements, event/CFP notices, and product updates are VALUABLE NEWS — classify them under "industry", "academic", "opportunities", or "operations" with signal "high" or "medium", NEVER as "noise"!
5. ONLY classify as "noise" (signal "low") truly contentless machine artifacts: 6-digit OTP/2FA codes, password resets, routine login alerts, bare package tracking/shipping notices, automated receipts with no policy change, or empty out-of-office replies.
6. "category" must be one of: "lead" | "academic" | "industry" | "opportunities" | "operations" | "noise".
7. "signal" must be "high" | "medium" | "low".
8. "action_items": list 0-3 concrete TO-DO actions that Dr. Ebeid PERSONALLY needs to take because of this email (e.g. reply/confirm, submit, review, sign, register, pay, schedule, attend, upload, grade, approve). Start each "task" with an imperative verb and include the key object/person (e.g. "Reply to Dr. Smith confirming the Dec 12 committee slot"). Set "due" to an ISO date (YYYY-MM-DD) if a deadline/date is stated, else "". Set "priority" to "high" for explicit deadlines within ~7 days, urgent requests, or direct asks from people; otherwise "normal". Use an EMPTY array for pure FYI emails, newsletters with no required action, marketing, and noise. Never invent actions.

Return ONLY valid JSON:
{
  "summaries": [
    {
      "uid": "exact uid",
      "topic": "2-4 word theme",
      "category": "lead|academic|industry|opportunities|operations|noise",
      "signal": "high|medium|low",
      "summary": "1-2 concrete sentences describing what is actually inside this email.",
      "key_points": ["concrete fact/date/update 1", "concrete fact 2"],
      "entities": ["Person", "Org", "Project"],
      "action_items": [{ "task": "Imperative to-do for Dr. Ebeid", "due": "YYYY-MM-DD or empty", "priority": "high|normal" }]
    }
  ]
}

EMAILS:
${JSON.stringify(payload)}`;

            try {
                const res = await callGeminiJson(apiKey, extractPrompt, _stickyWorkingFlashModel || 'gemini-3.8-flash', (st) => {
                    if (onStatus) onStatus(`Stage 1/2 (Batch ${batchIdx}/${totalBatches}): ${st}`);
                }, { timeoutMs: 45000, maxOutputTokens: 16384 });
                const arr = Array.isArray(res?.summaries) ? res.summaries : (Array.isArray(res) ? res : []);
                if (arr.length) {
                    usedGemini = true;
                    const emailMap = new Map(batch.map(em => [em.uid, em]));
                    arr.forEach(item => {
                        if (!item || !item.uid || !emailMap.has(String(item.uid))) return;
                        const orig = emailMap.get(String(item.uid));
                        const cat = normalizeInboxCategory(item.category);
                        const sig = ['high', 'medium', 'low'].includes(String(item.signal || '').toLowerCase())
                            ? String(item.signal).toLowerCase()
                            : (cat === 'noise' ? 'low' : 'medium');
                        byUid.set(orig.uid, {
                            uid: orig.uid,
                            inbox: orig.inboxLabel || orig.account || 'Gmail',
                            sender: cleanEmailSenderName(orig.from),
                            subject: cleanEmailSubject(orig.subject),
                            date: (orig.date || '').slice(0, 10),
                            permalink: orig.permalink || '',
                            topic: String(item.topic || INBOX_NEWS_DESKS[cat]?.label || 'Update').slice(0, 60),
                            category: cat,
                            signal: sig,
                            summary: String(item.summary || '').trim() || extractEmailSummaryLocally(orig).summary,
                            key_points: Array.isArray(item.key_points)
                                ? item.key_points.map(k => String(k || '').trim()).filter(Boolean).slice(0, 3)
                                : [],
                            entities: Array.isArray(item.entities)
                                ? item.entities.map(e => String(e || '').trim()).filter(Boolean).slice(0, 6)
                                : [],
                            action_items: cat === 'noise' ? [] : normalizeInboxActionItemList(item.action_items),
                        });
                    });
                }
            } catch (err) {
                console.warn('[Portal Inbox Extract] Gemini batch fallback:', err);
                if (/quota|429|rate.?limit|billing|api key|401|403/i.test(String(err?.message || ''))) {
                    geminiUnavailable = true;
                }
            }

            // Guarantee 100% coverage: fill any email not returned by Gemini via local extractor
            batch.forEach(em => {
                if (!byUid.has(em.uid)) {
                    byUid.set(em.uid, extractEmailSummaryLocally(em));
                }
            });
        }

        const ordered = emails.map(em => byUid.get(em.uid) || extractEmailSummaryLocally(em));
        return { summaries: ordered, usedGemini };
    }

    // -------------------------------------------------------------------------
    // Stage 2 Fallback: Cluster & Synthesize News Stories Locally from Stage-1 Summaries
    // -------------------------------------------------------------------------
    function synthesizeNewsLocallyFromSummaries(allSummaries) {
        const signalItems = allSummaries.filter(s => s.category !== 'noise' && s.signal !== 'low');
        const working = signalItems.length ? signalItems : allSummaries;
        const noiseFiltered = Math.max(0, allSummaries.length - working.length);

        // Tokenize each summary + entities for semantic/thematic clustering
        const enriched = working.map(s => ({
            ...s,
            tokens: new Set([
                ...tokenizeInboxText(`${s.topic} ${s.summary} ${(s.key_points || []).join(' ')}`),
                ...(s.entities || []).map(e => e.toLowerCase()),
            ]),
            entSet: new Set((s.entities || []).map(e => e.toLowerCase())),
        }));

        const clusters = [];
        for (const item of enriched) {
            let bestCluster = null;
            let bestSim = 0;
            for (const cl of clusters) {
                if (cl.category !== item.category && item.category !== 'lead' && cl.category !== 'lead') continue;
                let inter = 0;
                item.tokens.forEach(t => { if (cl.tokens.has(t)) inter++; });
                const union = cl.tokens.size + item.tokens.size - inter || 1;
                let sim = inter / union;
                // Boost if sharing a named entity in the same desk
                let sharedEnt = false;
                item.entSet.forEach(e => { if (cl.entSet.has(e)) sharedEnt = true; });
                if (sharedEnt && cl.category === item.category) sim += 0.22;
                if (sim >= 0.24 && sim > bestSim) {
                    bestSim = sim;
                    bestCluster = cl;
                }
            }
            if (bestCluster) {
                bestCluster.items.push(item);
                item.tokens.forEach(t => bestCluster.tokens.add(t));
                item.entSet.forEach(e => bestCluster.entSet.add(e));
                if (item.signal === 'high') bestCluster.hasHigh = true;
                if (item.category === 'lead') bestCluster.category = 'lead';
            } else {
                clusters.push({
                    category: item.category === 'noise' ? 'operations' : item.category,
                    items: [item],
                    tokens: new Set(item.tokens),
                    entSet: new Set(item.entSet),
                    hasHigh: item.signal === 'high',
                });
            }
        }

        // Sort clusters: lead/high first, then multi-email clusters, then recency
        clusters.sort((a, b) => {
            const pa = (a.category === 'lead' ? 4 : 0) + (a.hasHigh ? 2 : 0) + Math.min(3, a.items.length);
            const pb = (b.category === 'lead' ? 4 : 0) + (b.hasHigh ? 2 : 0) + Math.min(3, b.items.length);
            if (pb !== pa) return pb - pa;
            const da = a.items.map(x => x.date).sort().pop() || '';
            const db = b.items.map(x => x.date).sort().pop() || '';
            return db.localeCompare(da);
        });

        const stories = clusters.slice(0, 24).map((cl, idx) => {
            const primary = cl.items[0];
            const cat = INBOX_NEWS_DESKS[cl.category] ? cl.category : 'operations';
            const topEnts = Array.from(new Set(cl.items.flatMap(x => x.entities || []))).slice(0, 3);
            let headline = '';
            if (cl.items.length > 1) {
                const deskName = INBOX_NEWS_DESKS[cat]?.label || 'Inbox';
                const theme = topEnts.length ? topEnts.slice(0, 2).join(' & ') : (primary.topic || deskName);
                headline = `${theme}: ${cl.items.length} Connected Developments Across ${deskName}`;
            } else {
                // Build journalistic headline from extracted summary's first clause rather than raw subject
                const firstClause = (primary.summary || '').split(/[.!?]/)[0].trim();
                if (firstClause.length >= 25 && firstClause.length <= 120) {
                    headline = firstClause;
                } else {
                    const subj = primary.subject || '';
                    const topicClean = (primary.topic || '').split('·')[0].trim();
                    headline = (topicClean && !subj.toLowerCase().includes(topicClean.toLowerCase()))
                        ? `${topicClean}: ${subj}`
                        : subj;
                }
            }

            // Merge unique extracted summary sentences across cluster emails
            const summaryParts = [];
            const seenSent = new Set();
            cl.items.forEach(it => {
                const s = (it.summary || '').trim();
                const key = s.toLowerCase().slice(0, 50);
                if (s && !seenSent.has(key) && summaryParts.length < 3) {
                    seenSent.add(key);
                    summaryParts.push(s.replace(/[.!?]*$/, '.'));
                }
            });

            const takeaways = [];
            const seenTk = new Set();
            cl.items.forEach(it => {
                (it.key_points || []).forEach(kp => {
                    const k = kp.toLowerCase().slice(0, 45);
                    if (kp && !seenTk.has(k) && takeaways.length < 3) {
                        seenTk.add(k);
                        takeaways.push(kp);
                    }
                });
            });

            return {
                headline,
                category: cat,
                priority: idx === 0 ? 'lead' : (cl.hasHigh || cl.items.length > 1 ? 'high' : 'normal'),
                summary: summaryParts.join(' '),
                takeaways,
                source_uids: cl.items.map(it => it.uid),
            };
        });

        const topTopics = stories.slice(0, 3).map(s => s.headline.split(':')[0].slice(0, 40));
        const executive_brief = stories.length
            ? `Synthesized ${stories.length} news stories from ${working.length} substantive emails (${noiseFiltered} low-signal alerts filtered). Top developments center on ${topTopics.join('; ')}.`
            : 'No substantive news developments detected in the scanned inbox window.';

        return { executive_brief, stories, noise_filtered_count: noiseFiltered };
    }

    // -------------------------------------------------------------------------
    // Stage 2: Synthesize Curated News Stories from Stage-1 Email Summaries (Gemini + Fallback)
    // -------------------------------------------------------------------------
    async function synthesizeNewsFromSummaries(allSummaries, apiKey, onStatus) {
        const signalSummaries = allSummaries.filter(s => s.category !== 'noise' && s.signal !== 'low');
        const working = signalSummaries.length ? signalSummaries : allSummaries;
        const noiseFiltered = Math.max(0, allSummaries.length - working.length);

        if (!working.length) {
            return {
                synthesis: {
                    executive_brief: 'No emails were returned in this time window.',
                    stories: [],
                    noise_filtered_count: 0,
                },
                usedGemini: false,
            };
        }

        if (!apiKey || typeof callGeminiJson !== 'function') {
            return {
                synthesis: synthesizeNewsLocallyFromSummaries(allSummaries),
                usedGemini: false,
            };
        }

        if (onStatus) {
            onStatus(`Stage 2/2: Synthesizing a unified news briefing from ${working.length} extracted email summaries...`);
        }

        const compactSummaries = working.map(s => ({
            uid: s.uid,
            inbox: s.inbox,
            date: s.date,
            topic: s.topic,
            category: s.category,
            signal: s.signal,
            summary: s.summary,
            key_points: s.key_points,
            entities: s.entities,
        }));

        const targetMin = Math.min(working.length, Math.max(4, Math.round(working.length / 4)));
        const targetMax = Math.min(25, Math.max(10, Math.round(working.length * 0.75)));

        const synthPrompt = `You are the Chief News Editor for Dr. Islam Akef Ebeid's personal executive briefing.
Below are extracted content summaries from ${working.length} substantive emails across his connected inboxes (${noiseFiltered} machine-noise alerts have already been filtered out).

YOUR MISSION — DO NOT LIST EMAILS!
Instead, SYNTHESIZE ALL ${working.length} extracted email summaries into a comprehensive, newspaper-style list of NEWS STORIES covering the full breadth of what is happening across his inboxes:
1. BROAD COVERAGE: Represent all meaningful themes, developments, newsletters, university/research updates, opportunities, and industry news present in the summaries — produce roughly ${targetMin} to ${targetMax} distinct synthesized news stories (never collapse a rich inbox into just 2-3 vague blurbs!).
2. MERGE related email summaries (multiple emails about the same university initiative, research paper, grant, project, company, or news topic — even across different inboxes!) into ONE cohesive news story citing all contributing "source_uids".
3. EXTRACT NEWS FROM NEWSLETTERS: When an email is a newsletter or digest containing multiple notable developments, surface the concrete news stories inside it (NOT "Newsletter X arrived").
4. WRITE JOURNALISTIC NEWS HEADLINES stating WHAT HAPPENED / WHAT CHANGED / WHAT'S NEW (NEVER copy raw email subject lines like "Re: Weekly update" or "Digest #14" or start with "Email from...").
5. Write each story's "summary" as 2-3 cohesive, readable news sentences synthesizing the facts from the underlying summary/summaries and why it matters.
6. Include 2-3 crisp factual "takeaways" (specific dates, deadlines, figures, decisions, or next steps extracted from the emails).
7. Mark the single most important/time-sensitive story as priority "lead", other important ones as "high", and the rest as "normal".
8. Every story MUST cite 1 or more valid "source_uids" from the input summaries below.
9. "category" MUST be one of: "lead", "academic", "industry", "opportunities", "operations".

Return ONLY valid JSON:
{
  "executive_brief": "2-3 sentence editorial overview synthesizing the biggest news and themes across all connected inboxes right now.",
  "stories": [
    {
      "headline": "Journalistic news headline describing what happened",
      "category": "lead|academic|industry|opportunities|operations",
      "priority": "lead|high|normal",
      "summary": "2-3 cohesive news sentences synthesizing what happened across the source email(s) and why it matters.",
      "takeaways": ["Specific fact, date, metric, or action 1", "Takeaway 2"],
      "source_uids": ["uid1", "uid2"]
    }
  ]
}

EXTRACTED EMAIL SUMMARIES:
${JSON.stringify(compactSummaries)}`;

        try {
            const parsed = await callGeminiJson(apiKey, synthPrompt, _stickyWorkingFlashModel || 'gemini-3.8-flash', (st) => {
                if (onStatus) onStatus(`Stage 2/2 (News Synthesis): ${st}`);
            }, { timeoutMs: 45000, maxOutputTokens: 16384 });
            const rawStories = Array.isArray(parsed?.stories) ? parsed.stories : [];
            const validUids = new Set(allSummaries.map(s => s.uid));
            const cleanStories = rawStories
                .filter(st => st && st.headline && st.summary)
                .map((st, idx) => {
                    const cat = normalizeInboxCategory(st.category);
                    const safeCat = cat === 'noise' ? 'operations' : cat;
                    const uids = Array.isArray(st.source_uids)
                        ? Array.from(new Set(st.source_uids.map(String).filter(u => validUids.has(u))))
                        : [];
                    const prio = ['lead', 'high', 'normal'].includes(String(st.priority || '').toLowerCase())
                        ? String(st.priority).toLowerCase()
                        : (idx === 0 ? 'lead' : 'normal');
                    return {
                        headline: String(st.headline).trim(),
                        category: safeCat,
                        priority: prio,
                        summary: String(st.summary).trim(),
                        takeaways: Array.isArray(st.takeaways)
                            ? st.takeaways.map(t => String(t || '').trim()).filter(Boolean).slice(0, 4)
                            : [],
                        source_uids: uids,
                    };
                });

            if (cleanStories.length > 0) {
                return {
                    synthesis: {
                        executive_brief: String(parsed.executive_brief || '').trim() || `Synthesized ${cleanStories.length} news stories from ${working.length} email summaries.`,
                        stories: cleanStories,
                        noise_filtered_count: noiseFiltered,
                    },
                    usedGemini: true,
                };
            }
        } catch (err) {
            console.warn('[Portal Inbox Synthesis] Gemini fallback:', err);
        }

        return {
            synthesis: synthesizeNewsLocallyFromSummaries(allSummaries),
            usedGemini: false,
        };
    }

    // -------------------------------------------------------------------------
    // Stage 3: Inbox Action Items -> To-Do List (Scratchpad Tasks)
    // -------------------------------------------------------------------------
    const INBOX_TASK_DISMISSED_KEY = 'portal_inbox_task_dismissed_v1';
    const INBOX_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

    function toIsoDateLocal(d) {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }

    function normalizeInboxDueDate(raw) {
        const s = String(raw || '').trim();
        if (!s) return '';
        const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
        const parsed = parseLooseInboxDate(s);
        return parsed || '';
    }

    // Parse loose dates in email text ("Dec 12", "December 12, 2026", "12/15", "2026-12-15")
    function parseLooseInboxDate(text) {
        const s = String(text || '');
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const resolveYear = (month, day, explicitYear) => {
            if (explicitYear) {
                const y = Number(explicitYear) < 100 ? 2000 + Number(explicitYear) : Number(explicitYear);
                return new Date(y, month, day);
            }
            let d = new Date(today.getFullYear(), month, day);
            // Dates more than ~2 months in the past most likely refer to next year
            if ((today - d) / 86400000 > 60) d = new Date(today.getFullYear() + 1, month, day);
            return d;
        };
        let m = s.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
        if (m) {
            const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
            return Number.isNaN(d.getTime()) ? '' : toIsoDateLocal(d);
        }
        m = s.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/i);
        if (m) {
            const mon = INBOX_MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
            const day = Number(m[2]);
            if (mon >= 0 && day >= 1 && day <= 31) return toIsoDateLocal(resolveYear(mon, day, m[3]));
        }
        m = s.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?(?:,?\s+(\d{4}))?\b/i);
        if (m) {
            const mon = INBOX_MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
            const day = Number(m[1]);
            if (mon >= 0 && day >= 1 && day <= 31) return toIsoDateLocal(resolveYear(mon, day, m[3]));
        }
        m = s.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
        if (m) {
            const mon = Number(m[1]) - 1;
            const day = Number(m[2]);
            if (mon >= 0 && mon <= 11 && day >= 1 && day <= 31) return toIsoDateLocal(resolveYear(mon, day, m[3]));
        }
        return '';
    }

    function normalizeInboxActionItemList(rawList) {
        if (!Array.isArray(rawList)) return [];
        return rawList
            .map(a => (typeof a === 'string' ? { task: a } : (a || {})))
            .map(a => ({
                task: String(a.task || a.text || a.title || '').replace(/\s+/g, ' ').trim().slice(0, 220),
                due: normalizeInboxDueDate(a.due || a.deadline || ''),
                priority: String(a.priority || '').toLowerCase() === 'high' ? 'high' : 'normal',
            }))
            .filter(a => a.task.length >= 6)
            .slice(0, 3);
    }

    // Local fallback: detect explicit asks / deadlines inside the email body
    function extractActionItemsLocally(segments, subject, sender, isLead) {
        const askRe = /\b(?:please|kindly|could you|can you|would you|you (?:need|are required|must|should|will need) to|action required|required to|reminder to|don'?t forget to|make sure to|be sure to|rsvp|register by|submit by|respond by|reply by|complete by|due (?:by|on)|deadline|no later than|awaiting your|pending your|needs? your (?:approval|signature|review|input|response))\b/i;
        const junkRe = /\b(?:unsubscribe|view (?:this )?(?:email )?in (?:your )?browser|click here|privacy policy|terms of (?:service|use)|add us to your address book|shop now|buy now|limited time|% off|free trial|follow us)\b/i;
        const verbStartRe = /^(?:reply|respond|confirm|submit|review|complete|sign|register|rsvp|upload|send|fill|return|approve|schedule|book|attend|join|update|pay|renew|grade|read|prepare|share|provide|check|finalize|verify|accept|decline|let)\b/i;
        const out = [];
        const seen = new Set();
        for (const seg of segments || []) {
            if (out.length >= 2) break;
            if (!askRe.test(seg) || junkRe.test(seg)) continue;
            let task = seg
                .replace(/^(?:hi|hello|dear)[^,]{0,40},\s*/i, '')
                .replace(/^(?:reminder|action required|important|urgent)\s*[:\-–]\s*/i, '')
                .replace(/^(?:please|kindly)\s+/i, '')
                .replace(/^(?:could|can|would) you(?: please)?\s+/i, '')
                .replace(/^you (?:need|are required|must|should|will need) to\s+/i, '')
                .replace(/[?]+$/, '')
                .trim();
            if (!task) continue;
            task = task.charAt(0).toUpperCase() + task.slice(1);
            if (!verbStartRe.test(task)) task = `Follow up on "${subject.slice(0, 70)}": ${task}`;
            if (task.length > 180) task = task.slice(0, 177).trim() + '...';
            const key = task.toLowerCase().slice(0, 60);
            if (seen.has(key)) continue;
            seen.add(key);
            const due = parseLooseInboxDate(seg);
            let priority = isLead ? 'high' : 'normal';
            if (due) {
                const days = (new Date(due + 'T00:00:00') - new Date(new Date().toDateString())) / 86400000;
                if (days <= 7) priority = 'high';
            }
            out.push({ task, due, priority });
        }
        return out;
    }

    function inboxTaskKey(text) {
        return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 90);
    }

    function inboxTaskSimilarity(aText, bText) {
        const a = new Set(tokenizeInboxText(aText));
        const b = new Set(tokenizeInboxText(bText));
        if (!a.size || !b.size) return 0;
        let inter = 0;
        a.forEach(t => { if (b.has(t)) inter++; });
        return inter / (a.size + b.size - inter);
    }

    function getDismissedInboxTaskKeys() {
        try {
            const arr = JSON.parse(localStorage.getItem(INBOX_TASK_DISMISSED_KEY) || '[]');
            return Array.isArray(arr) ? arr : [];
        } catch (e) { return []; }
    }

    function rememberDismissedInboxTasks(taskList) {
        const inboxOnes = (taskList || []).filter(t => t && (t.source === 'inbox' || t.source === 'remember' || t.source === 'scratchpad'));
        if (!inboxOnes.length) return;
        const keys = getDismissedInboxTaskKeys();
        inboxOnes.forEach(t => {
            const k = inboxTaskKey(t.text);
            if (k && !keys.includes(k)) keys.push(k);
        });
        try { localStorage.setItem(INBOX_TASK_DISMISSED_KEY, JSON.stringify(keys.slice(-600))); } catch (e) { }
    }

    function forgetDismissedInboxTask(text) {
        const k = inboxTaskKey(text);
        const keys = getDismissedInboxTaskKeys().filter(x => x !== k && inboxTaskSimilarity(x, text) < 0.6);
        try { localStorage.setItem(INBOX_TASK_DISMISSED_KEY, JSON.stringify(keys)); } catch (e) { }
    }

    function findMatchingTask(tasks, text) {
        const k = inboxTaskKey(text);
        return (tasks || []).find(t => {
            const tt = t.text || t.title || '';
            return inboxTaskKey(tt) === k || inboxTaskSimilarity(tt, text) >= 0.6;
        }) || null;
    }

    function isInboxTaskDismissed(text) {
        const k = inboxTaskKey(text);
        return getDismissedInboxTaskKeys().some(x => x === k || inboxTaskSimilarity(x, text) >= 0.6);
    }

    function getInboxActionItemStatus(item) {
        const match = findMatchingTask(getStoredTasks(), item.task);
        if (match) return match.done ? 'done' : 'added';
        if (isInboxTaskDismissed(item.task)) return 'dismissed';
        return 'new';
    }

    function localConsolidateInboxActionItems(allSummaries) {
        const items = [];
        allSummaries.forEach(s => {
            if (s.category === 'noise') return;
            let acts = Array.isArray(s.action_items) ? s.action_items : null;
            if (!acts) {
                // Legacy cached summary (no action_items field): scan summary + key points
                const segs = [s.summary, ...(s.key_points || [])].filter(Boolean);
                acts = extractActionItemsLocally(segs, s.subject || '', s.sender || '', s.category === 'lead');
            }
            acts.forEach(a => {
                const dup = items.find(it => inboxTaskSimilarity(it.task, a.task) >= 0.6);
                if (dup) {
                    if (!dup.source_uids.includes(s.uid)) dup.source_uids.push(s.uid);
                    if (a.priority === 'high') dup.priority = 'high';
                    if (!dup.due && a.due) dup.due = a.due;
                } else {
                    items.push({ task: a.task, due: a.due || '', priority: a.priority || 'normal', context: s.topic || '', source_uids: [s.uid] });
                }
            });
        });
        return sortInboxActionItems(items).slice(0, 40);
    }

    function sortInboxActionItems(items) {
        return items.sort((a, b) => {
            const pa = a.priority === 'high' ? 0 : 1;
            const pb = b.priority === 'high' ? 0 : 1;
            if (pa !== pb) return pa - pb;
            if (a.due && b.due) return a.due.localeCompare(b.due);
            if (a.due) return -1;
            if (b.due) return 1;
            return 0;
        });
    }

    async function consolidateInboxActionItems(allSummaries, apiKey, onStatus) {
        const working = (allSummaries || []).filter(s => s && s.category !== 'noise');
        if (!working.length) return { items: [], usedGemini: false };
        if (!apiKey || typeof callGeminiJson !== 'function') {
            return { items: localConsolidateInboxActionItems(working), usedGemini: false };
        }

        if (onStatus) onStatus(`Stage 3/3: Extracting your to-do list from ${working.length} email summaries...`);
        const todayIso = toIsoDateLocal(new Date());
        const compact = working.map(s => ({
            uid: s.uid,
            inbox: s.inbox,
            from: (s.sender || '').slice(0, 60),
            date: s.date,
            subject: (s.subject || '').slice(0, 120),
            summary: (s.summary || '').slice(0, 320),
            key_points: (s.key_points || []).slice(0, 3),
            candidate_actions: Array.isArray(s.action_items) ? s.action_items : undefined,
        }));

        const prompt = `You are the executive assistant of Dr. Islam Akef Ebeid. Today is ${todayIso}.
Below are extracted summaries of emails across his connected inboxes, some with "candidate_actions" detected per email.

Build his consolidated, de-duplicated TO-DO LIST of concrete action items he personally must do:
1. Use candidate_actions when present, and ALSO scan summaries/key_points (especially emails without candidate_actions) for explicit asks, deadlines, requests for replies/reviews/signatures/submissions/registrations/payments, meetings to schedule or attend.
2. MERGE duplicates (same action mentioned in several emails/inboxes) into ONE item citing all "source_uids".
3. Each "task" starts with an imperative verb and is specific and self-contained (who/what), max ~18 words.
4. DROP: marketing/promotional calls-to-action, generic newsletter "read more"/"register now" for things he never signed up for, FYI-only updates, and events/deadlines that have clearly already passed.
5. "due": ISO date YYYY-MM-DD if stated or clearly implied, else "".
6. "priority": "high" for deadlines within 7 days, overdue items, or direct personal requests from colleagues/students/administration; otherwise "normal".
7. "context": 2-5 word label of the topic (e.g. "NSF grant report", "CSCI 4350 grading").
8. Never invent actions that are not supported by the emails. Return at most 30 items, most important first.

Return ONLY valid JSON:
{
  "action_items": [
    { "task": "Imperative action", "due": "YYYY-MM-DD or empty", "priority": "high|normal", "context": "short topic", "source_uids": ["uid1"] }
  ]
}

EMAIL SUMMARIES:
${JSON.stringify(compact)}`;

        try {
            const res = await callGeminiJson(apiKey, prompt, _stickyWorkingFlashModel || 'gemini-3.8-flash', (st) => {
                if (onStatus) onStatus(`Stage 3/3 (To-Do Extraction): ${st}`);
            }, { timeoutMs: 45000, maxOutputTokens: 8192 });
            const arr = Array.isArray(res?.action_items) ? res.action_items : (Array.isArray(res) ? res : null);
            if (arr) {
                const validUids = new Set(working.map(s => s.uid));
                const items = arr
                    .map(a => ({
                        task: String(a?.task || '').replace(/\s+/g, ' ').trim().slice(0, 220),
                        due: normalizeInboxDueDate(a?.due),
                        priority: String(a?.priority || '').toLowerCase() === 'high' ? 'high' : 'normal',
                        context: String(a?.context || '').trim().slice(0, 60),
                        source_uids: Array.isArray(a?.source_uids)
                            ? Array.from(new Set(a.source_uids.map(String).filter(u => validUids.has(u))))
                            : [],
                    }))
                    .filter(a => a.task.length >= 6);
                return { items: sortInboxActionItems(items).slice(0, 40), usedGemini: true };
            }
        } catch (err) {
            console.warn('[Portal Inbox To-Dos] Gemini fallback:', err);
        }
        return { items: localConsolidateInboxActionItems(working), usedGemini: false };
    }

    function buildTaskFromInboxActionItem(item, summaryByUid, idOffset = 0) {
        const sources = (item.source_uids || []).map(u => summaryByUid.get(u)).filter(Boolean);
        const primary = sources[0] || {};
        const id = Date.now() + idOffset;
        return {
            id,
            task_id: `inbox-task-${id}`,
            text: item.task,
            priority: item.priority === 'high' ? 'high' : 'normal',
            done: false,
            source: 'inbox',
            due: item.due || '',
            context: item.context || '',
            permalink: primary.permalink || '',
            sender: primary.sender || '',
            inbox: primary.inbox || '',
            email_subject: primary.subject || '',
            source_uids: item.source_uids || [],
            created_at: new Date().toISOString(),
        };
    }

    // Adds new inbox action items to the Scratchpad task list (skips duplicates & previously dismissed)
    function mergeInboxActionItemsIntoTasks(items, summaryByUid, opts = {}) {
        const tasks = getStoredTasks().slice();
        let added = 0;
        let duplicates = 0;
        let dismissed = 0;
        (items || []).forEach((item, idx) => {
            if (!item || !item.task) return;
            const existing = findMatchingTask(tasks, item.task);
            if (existing) {
                duplicates++;
                // Enrich an existing inbox task with a newly discovered due date / higher priority
                if (existing.source === 'inbox' && !existing.done) {
                    if (!existing.due && item.due) existing.due = item.due;
                    if (item.priority === 'high' && existing.priority === 'normal') existing.priority = 'high';
                }
                return;
            }
            if (!opts.force && isInboxTaskDismissed(item.task)) {
                dismissed++;
                return;
            }
            if (opts.force) forgetDismissedInboxTask(item.task);
            tasks.unshift(buildTaskFromInboxActionItem(item, summaryByUid, idx));
            added++;
        });
        saveTasks(tasks);
        return { added, duplicates, dismissed };
    }

    function getCachedInboxBundle() {
        try {
            const b = JSON.parse(localStorage.getItem(INBOX_NEWS_CACHE_KEY) || 'null');
            return b && b.synthesis ? b : null;
        } catch (e) { return null; }
    }

    function renderInboxActionItemsView(bundle, summaryByUid) {
        const items = Array.isArray(bundle.actionItems) ? bundle.actionItems : null;
        if (!items) {
            return `
                <div class="bg-slate-950/60 border border-slate-800 rounded-xl p-5 text-center space-y-2.5">
                    <p class="text-xs text-slate-300">No to-do list extracted for this inbox scan yet.</p>
                    <button type="button" onclick="extractInboxActionItemsToTasks()" class="px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold"><i class="fas fa-tasks mr-1"></i>Extract To-Dos Now</button>
                </div>`;
        }
        if (!items.length) {
            return `<div class="bg-slate-950/60 border border-slate-800 rounded-xl p-5 text-center text-xs text-slate-400">No action items found in the scanned emails. Inbox zero on to-dos!</div>`;
        }
        const statusMeta = {
            added: { label: 'In Tasks', cls: 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30', icon: 'fa-check' },
            done: { label: 'Completed', cls: 'bg-slate-800 text-slate-400 border border-slate-700', icon: 'fa-check-double' },
            dismissed: { label: 'Dismissed', cls: 'bg-slate-800 text-slate-500 border border-slate-700', icon: 'fa-eye-slash' },
        };
        const rows = items.map((it, idx) => {
            const st = getInboxActionItemStatus(it);
            const meta = statusMeta[st];
            const srcs = (it.source_uids || []).map(u => summaryByUid.get(u)).filter(Boolean);
            const srcHtml = srcs.slice(0, 3).map(s => s.permalink
                ? `<a href="${escapeHtml(s.permalink)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(`${s.inbox}: ${s.subject}`)}" class="text-[10px] text-sky-400 hover:text-sky-300 hover:underline truncate max-w-[180px]">${escapeHtml(s.sender.slice(0, 28))}</a>`
                : `<span class="text-[10px] text-slate-500 truncate max-w-[180px]">${escapeHtml(s.sender.slice(0, 28))}</span>`).join('<span class="text-slate-600">·</span>');
            const actionBtn = meta
                ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold flex items-center gap-1 ${meta.cls}"><i class="fas ${meta.icon} text-[9px]"></i>${meta.label}</span>`
                : `<button type="button" onclick="addInboxActionItemToTasks(${idx})" class="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500 text-amber-300 hover:text-slate-950 border border-amber-500/40 text-[10px] font-bold transition"><i class="fas fa-plus mr-1"></i>Add</button>`;
            const restoreBtn = st === 'dismissed'
                ? `<button type="button" onclick="addInboxActionItemToTasks(${idx}, true)" class="text-[10px] text-slate-400 hover:text-amber-300 underline">Re-add</button>`
                : '';
            return `
                <li class="flex items-start justify-between gap-3 p-3 rounded-xl bg-slate-950/70 border ${it.priority === 'high' ? 'border-rose-500/30' : 'border-slate-800'}">
                    <div class="min-w-0 flex-1 space-y-1">
                        <div class="text-xs text-slate-100 font-semibold leading-snug ${st === 'done' ? 'line-through text-slate-500' : ''}">${escapeHtml(it.task)}</div>
                        <div class="flex flex-wrap items-center gap-1.5">
                            ${it.priority === 'high' ? '<span class="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-rose-500/15 text-rose-300 border border-rose-500/30">High</span>' : ''}
                            ${renderTaskDueChip(it.due)}
                            ${it.context ? `<span class="px-1.5 py-0.5 rounded text-[9px] font-mono bg-slate-800 text-slate-400 border border-slate-700/60">${escapeHtml(it.context)}</span>` : ''}
                            ${srcHtml}
                        </div>
                    </div>
                    <div class="flex flex-col items-end gap-1 flex-shrink-0">${actionBtn}${restoreBtn}</div>
                </li>`;
        }).join('');
        const newCount = items.filter(it => getInboxActionItemStatus(it) === 'new').length;
        return `
            <div class="text-[11px] text-slate-300 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3.5 py-2 flex flex-wrap items-center justify-between gap-2">
                <span><i class="fas fa-tasks text-amber-400 mr-1.5"></i><strong>${items.length} action items</strong> extracted from your emails &mdash; new ones are added automatically to <strong>Scratchpad &rarr; Immediate Tasks</strong>.</span>
                <div class="flex items-center gap-1.5">
                    ${newCount ? `<button type="button" onclick="addAllInboxActionItemsToTasks()" class="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-[10px] font-bold transition"><i class="fas fa-plus mr-1"></i>Add ${newCount} to Tasks</button>` : ''}
                    <button type="button" onclick="switchTab('tab-scratchpad')" class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[10px] font-semibold transition">Open Tasks <i class="fas fa-arrow-right ml-1 text-[9px]"></i></button>
                </div>
            </div>
            <ul class="space-y-2 max-h-[640px] overflow-y-auto pr-1">${rows}</ul>`;
    }

    window.addInboxActionItemToTasks = function (idx, force = false) {
        const bundle = getCachedInboxBundle();
        const item = bundle && Array.isArray(bundle.actionItems) ? bundle.actionItems[idx] : null;
        if (!item) return;
        const summaryByUid = new Map((bundle.emailSummaries || []).map(s => [s.uid, s]));
        const res = mergeInboxActionItemsIntoTasks([item], summaryByUid, { force: true });
        showPortalToast(res.added ? 'Added to Scratchpad tasks' : 'Already in your task list', res.added ? 'success' : 'info');
        renderDashboardInboxNews(bundle);
    };

    window.addAllInboxActionItemsToTasks = function () {
        const bundle = getCachedInboxBundle();
        if (!bundle || !Array.isArray(bundle.actionItems)) return;
        const summaryByUid = new Map((bundle.emailSummaries || []).map(s => [s.uid, s]));
        const fresh = bundle.actionItems.filter(it => getInboxActionItemStatus(it) === 'new');
        const res = mergeInboxActionItemsIntoTasks(fresh, summaryByUid);
        showPortalToast(`Added ${res.added} inbox to-do${res.added === 1 ? '' : 's'} to Scratchpad tasks`);
        renderDashboardInboxNews(bundle);
    };

    // Re-runs Stage 3 on the cached inbox scan (or rescans read + unread emails when rescanAll=true)
    window.extractInboxActionItemsToTasks = async function (rescanAll = false) {
        const bundle = getCachedInboxBundle();
        const hasBridges = getInboxBridges().some(b => b.enabled !== false);
        if (rescanAll && hasBridges) {
            showPortalToast('Rescanning all inbox emails (read + unread) for news & to-dos...', 'info');
            await refreshDashboardInboxNews(true, { includeRead: true });
            return;
        }
        if (!bundle || !Array.isArray(bundle.emailSummaries) || !bundle.emailSummaries.length) {
            if (!hasBridges) {
                switchTab('tab-news');
                toggleInboxBridgeConfigDrawer(true);
                showPortalToast('Connect a Gmail inbox bridge first to extract to-dos from your email.', 'warn');
                return;
            }
            showPortalToast('Scanning your inboxes (read + unread) to extract news & to-dos...', 'info');
            await refreshDashboardInboxNews(true, { includeRead: true });
            return;
        }
        if (_inboxNewsBusy) return;
        _inboxNewsBusy = true;
        const btns = Array.from(document.querySelectorAll('[data-inbox-todo-btn]'));
        btns.forEach(b => { b.disabled = true; b.dataset.prevHtml = b.innerHTML; b.innerHTML = '<i class="fas fa-spinner fa-spin"></i> <span>Extracting...</span>'; });
        try {
            const apiKey = (localStorage.getItem('gemini_api_key') || '').trim();
            const stage3 = await consolidateInboxActionItems(bundle.emailSummaries, apiKey, setInboxNewsStatus);
            bundle.actionItems = stage3.items;
            bundle.actionItemsAt = new Date().toISOString();
            try { localStorage.setItem(INBOX_NEWS_CACHE_KEY, JSON.stringify(bundle)); } catch (e) { }
            const summaryByUid = new Map(bundle.emailSummaries.map(s => [s.uid, s]));
            const res = mergeInboxActionItemsIntoTasks(stage3.items, summaryByUid);
            setInboxNewsStatus('');
            renderDashboardInboxNews(bundle);
            showPortalToast(`Extracted ${stage3.items.length} action items — added ${res.added} new to-do${res.added === 1 ? '' : 's'} to Scratchpad tasks${stage3.usedGemini ? '' : ' (local)'}`);
        } catch (err) {
            setInboxNewsStatus(`To-do extraction error: ${err.message}`);
            showPortalToast(`To-do extraction failed: ${err.message}`, 'error');
        } finally {
            _inboxNewsBusy = false;
            btns.forEach(b => { b.disabled = false; if (b.dataset.prevHtml) b.innerHTML = b.dataset.prevHtml; });
        }
    };

    // -------------------------------------------------------------------------
    // UI Renderers: Synthesized News Stories + Stage-1 Audit Summaries View
    // -------------------------------------------------------------------------
    function formatShortInboxDate(rawDate) {
        if (!rawDate) return '';
        const dStr = String(rawDate).trim();
        const d = /^\d{4}-\d{2}-\d{2}$/.test(dStr) ? new Date(dStr + 'T00:00:00') : new Date(dStr);
        if (Number.isNaN(d.getTime())) return dStr.slice(0, 10);
        return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    }

    function renderSourceEmailChips(sourceUids, summaryByUid) {
        const sources = (sourceUids || []).map(u => summaryByUid.get(u)).filter(Boolean);
        if (!sources.length) return '';
        const chips = sources.map(src => {
            const dt = formatShortInboxDate(src.date);
            const label = `${src.sender.slice(0, 26)}${dt ? ` · ${dt}` : ''}`;
            const title = `${src.inbox}: ${src.subject}`;
            return src.permalink
                ? `<a href="${escapeHtml(src.permalink)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(title)}" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-700/80 hover:border-sky-500/50 text-[10px] text-slate-300 hover:text-sky-300 transition"><i class="fas fa-envelope-open-text text-[9px] text-slate-500"></i><span class="truncate max-w-[160px]">${escapeHtml(label)}</span><i class="fas fa-external-link-alt text-[8px] text-sky-400/80"></i></a>`
                : `<span title="${escapeHtml(title)}" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-900 border border-slate-800 text-[10px] text-slate-400">${escapeHtml(label)}</span>`;
        }).join('');
        return `
            <div class="pt-2 mt-1 border-t border-slate-800/80 flex flex-wrap items-center gap-1.5">
                <span class="text-[10px] font-mono uppercase tracking-wider text-slate-500 mr-0.5">From ${sources.length} ${sources.length === 1 ? 'email' : 'emails'}:</span>
                ${chips}
            </div>`;
    }

    function renderSynthesizedNewsStoryCard(story, summaryByUid, isHero = false) {
        const desk = INBOX_NEWS_DESKS[story.category] || INBOX_NEWS_DESKS.operations;
        const sources = (story.source_uids || []).map(u => summaryByUid.get(u)).filter(Boolean);
        const inboxes = Array.from(new Set(sources.map(s => s.inbox).filter(Boolean)));
        const dates = sources.map(s => s.date).filter(Boolean).sort();
        const latestDate = dates.length ? formatShortInboxDate(dates[dates.length - 1]) : '';

        const takeawaysHtml = Array.isArray(story.takeaways) && story.takeaways.length
            ? `<ul class="space-y-1 pt-0.5">${story.takeaways.map(tk => `<li class="text-[11px] text-slate-300 flex items-start gap-1.5 leading-snug"><i class="fas fa-angle-right text-emerald-400 mt-0.5 text-[10px] flex-shrink-0"></i><span>${escapeHtml(tk)}</span></li>`).join('')}</ul>`
            : '';

        const synthBadge = sources.length > 1
            ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-mono bg-teal-500/15 text-teal-300 border border-teal-500/30"><i class="fas fa-layer-group mr-1 text-[9px]"></i>${sources.length} emails merged</span>`
            : '';

        const inboxTags = inboxes.length
            ? inboxes.slice(0, 2).map(ib => `<span class="px-1.5 py-0.5 rounded text-[9px] font-mono bg-slate-800/90 text-slate-400 border border-slate-700/60">${escapeHtml(ib)}</span>`).join('')
            : '';

        if (isHero) {
            return `
                <article class="bg-gradient-to-br from-emerald-950/50 via-slate-950 to-slate-950 border border-emerald-500/40 rounded-xl p-4 space-y-2.5 shadow">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <div class="flex flex-wrap items-center gap-1.5">
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-rose-500/20 text-rose-300 border border-rose-500/40"><i class="fas fa-bolt mr-1"></i>Lead Inbox Story</span>
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${desk.badgeCls}">${escapeHtml(desk.label)}</span>
                            ${synthBadge}
                            ${inboxTags}
                        </div>
                        ${latestDate ? `<span class="text-[10px] font-mono text-slate-400">${escapeHtml(latestDate)}</span>` : ''}
                    </div>
                    <h3 class="text-sm font-bold text-white leading-snug">${escapeHtml(story.headline)}</h3>
                    <p class="text-xs text-slate-200 leading-relaxed">${escapeHtml(story.summary)}</p>
                    ${takeawaysHtml}
                    ${renderSourceEmailChips(story.source_uids, summaryByUid)}
                </article>`;
        }

        return `
            <article class="bg-slate-950/80 hover:bg-slate-950 border border-slate-800 hover:border-slate-700 rounded-xl p-3.5 flex flex-col justify-between gap-2 transition">
                <div class="space-y-2">
                    <div class="flex flex-wrap items-center justify-between gap-1.5">
                        <div class="flex flex-wrap items-center gap-1.5">
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${desk.badgeCls}">${escapeHtml(desk.label)}</span>
                            ${story.priority === 'high' ? `<span class="px-1.5 py-0.5 rounded-full text-[9px] font-bold uppercase bg-amber-500/15 text-amber-300 border border-amber-500/30">High</span>` : ''}
                            ${synthBadge}
                        </div>
                        <div class="flex items-center gap-1.5">
                            ${inboxTags}
                            ${latestDate ? `<span class="text-[10px] font-mono text-slate-500">${escapeHtml(latestDate)}</span>` : ''}
                        </div>
                    </div>
                    <h4 class="text-xs sm:text-[13px] font-bold text-white leading-snug">${escapeHtml(story.headline)}</h4>
                    <p class="text-[11px] text-slate-300 leading-relaxed">${escapeHtml(story.summary)}</p>
                    ${takeawaysHtml}
                </div>
                ${renderSourceEmailChips(story.source_uids, summaryByUid)}
            </article>`;
    }

    function renderStage1EmailSummaryCard(sum) {
        const isNoise = sum.category === 'noise' || sum.signal === 'low';
        const sigBadge = isNoise
            ? 'bg-slate-800 text-slate-400 border border-slate-700'
            : (sum.signal === 'high'
                ? 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30');
        const sigLabel = isNoise ? 'Filtered Noise' : `${sum.signal.toUpperCase()} Signal`;
        const dt = formatShortInboxDate(sum.date);
        const kpHtml = Array.isArray(sum.key_points) && sum.key_points.length
            ? `<ul class="space-y-0.5 pt-1">${sum.key_points.map(k => `<li class="text-[10px] text-slate-400 flex items-start gap-1.5"><span class="text-emerald-400">&bull;</span><span>${escapeHtml(k)}</span></li>`).join('')}</ul>`
            : '';

        return `
            <article class="bg-slate-950/70 border ${isNoise ? 'border-slate-800/60 opacity-75' : 'border-slate-800'} rounded-xl p-3 space-y-1.5">
                <div class="flex flex-wrap items-center justify-between gap-1.5">
                    <div class="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span class="px-2 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider ${sigBadge}">${escapeHtml(sigLabel)}</span>
                        <span class="px-1.5 py-0.5 rounded text-[9px] font-mono bg-slate-800 text-sky-300 border border-slate-700/70">${escapeHtml(sum.topic || 'Summary')}</span>
                        <span class="text-[10px] font-mono text-slate-500">${escapeHtml(sum.inbox)}${dt ? ` &bull; ${escapeHtml(dt)}` : ''}</span>
                    </div>
                    ${sum.permalink ? `<a href="${escapeHtml(sum.permalink)}" target="_blank" rel="noopener noreferrer" class="text-[10px] font-semibold text-sky-400 hover:text-sky-300 flex items-center gap-1">Gmail <i class="fas fa-external-link-alt text-[8px]"></i></a>` : ''}
                </div>
                <div class="text-[11px] font-semibold text-slate-200 leading-snug">${escapeHtml(sum.summary)}</div>
                ${kpHtml}
                <div class="text-[10px] text-slate-500 truncate pt-0.5">Source: ${escapeHtml(sum.sender)} &mdash; <span class="italic">${escapeHtml(sum.subject)}</span></div>
            </article>`;
    }

    function updateInboxUpgradeBannerVisibility(hasLegacyV1) {
        const el = document.getElementById('inbox-bridge-upgrade-banner');
        if (!el) return;
        if (hasLegacyV1) el.classList.remove('hidden');
        else el.classList.add('hidden');
    }

    function renderDashboardInboxNews(bundle) {
        const bodyEl = document.getElementById('dashboard-inbox-news-body');
        const filtersEl = document.getElementById('inbox-news-filters');
        const metaEl = document.getElementById('inbox-news-meta');
        const badgeEl = document.getElementById('inbox-news-badge');
        if (!bodyEl || !bundle || !bundle.synthesis) return;

        updateInboxUpgradeBannerVisibility(Boolean(bundle.hasLegacyV1Bridge));

        const synthesis = bundle.synthesis;
        const stories = Array.isArray(synthesis.stories) ? synthesis.stories : [];
        const summaries = Array.isArray(bundle.emailSummaries) ? bundle.emailSummaries : [];
        const summaryByUid = new Map(summaries.map(s => [s.uid, s]));
        const inboxCount = Array.isArray(bundle.inboxes) ? bundle.inboxes.length : 1;

        if (filtersEl) filtersEl.classList.remove('hidden');
        if (badgeEl) {
            const todoCount = Array.isArray(bundle.actionItems) ? ` • ${bundle.actionItems.length} to-dos` : '';
            badgeEl.textContent = `${stories.length} stories${todoCount} from ${bundle.totalEmails || summaries.length} emails • ${bundle.modeLabel || 'AI Synthesis'}`;
        }
        if (metaEl) {
            const ts = bundle.generatedAt ? new Date(bundle.generatedAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }) : '';
            const noiseNote = synthesis.noise_filtered_count ? ` • ${synthesis.noise_filtered_count} noise filtered` : '';
            metaEl.textContent = `${inboxCount} ${inboxCount === 1 ? 'inbox' : 'inboxes'}${noiseNote} • Updated ${ts}`;
        }

        const f = _inboxNewsFilter;

        // Stage-3 To-Do View: action items extracted from emails (synced into Scratchpad tasks)
        if (f === 'actions') {
            bodyEl.innerHTML = renderInboxActionItemsView(bundle, summaryByUid);
            return;
        }

        // Stage-1 Audit View: inspect the extracted summary of every individual email
        if (f === 'summaries') {
            bodyEl.innerHTML = summaries.length
                ? `<div class="text-[11px] text-slate-400 bg-slate-950/60 border border-slate-800 rounded-xl px-3.5 py-2 flex items-center justify-between gap-2">
                       <span><i class="fas fa-microscope text-sky-400 mr-1.5"></i><strong>Stage-1 Extracted Email Summaries:</strong> Distilled content extracted from every scanned email before Stage-2 news synthesis.</span>
                       <span class="font-mono text-[10px] text-slate-500">${summaries.length} emails</span>
                   </div>
                   <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-[640px] overflow-y-auto pr-1">${summaries.map(renderStage1EmailSummaryCard).join('')}</div>`
                : `<div class="bg-slate-950/60 border border-slate-800 rounded-xl p-5 text-center text-xs text-slate-400">No extracted email summaries cached yet.</div>`;
            return;
        }

        // Synthesized News View (default)
        const filteredStories = f === 'all'
            ? stories
            : stories.filter(st => st.category === f || (f === 'lead' && st.priority === 'lead'));

        const briefBanner = synthesis.executive_brief
            ? `<div class="bg-gradient-to-r from-emerald-950/60 via-slate-950/85 to-sky-950/50 border border-emerald-500/25 rounded-xl px-4 py-3 text-xs text-slate-200 leading-relaxed flex flex-wrap items-start justify-between gap-3">
                   <div class="flex items-start gap-2.5 min-w-0 flex-1">
                       <i class="fas fa-newspaper text-emerald-400 mt-0.5 flex-shrink-0"></i>
                       <div><span class="font-bold text-emerald-300 uppercase tracking-wider text-[10px] mr-1.5">Inbox News Brief</span>${escapeHtml(synthesis.executive_brief)}</div>
                   </div>
                   ${(bundle.totalEmails || 0) < 25 ? `<button type="button" onclick="applyDeepScanPresetToInboxes()" class="px-2.5 py-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-500/40 text-[10px] font-bold flex-shrink-0 transition" title="Widen lookback to All Inbox and scan up to 100 emails across all tabs"><i class="fas fa-layer-group mr-1"></i>Scan Deeper (100)</button>` : ''}
               </div>`
            : '';

        if (!filteredStories.length) {
            bodyEl.innerHTML = briefBanner + `<div class="bg-slate-950/60 border border-slate-800 rounded-xl p-5 text-center text-xs text-slate-400">No synthesized news stories in this desk for the current inbox scan.</div>`;
            return;
        }

        let heroStory = null;
        let gridStories = filteredStories;
        if ((f === 'all' || f === 'lead') && filteredStories.length > 0) {
            const leadIdx = filteredStories.findIndex(st => st.priority === 'lead');
            const pickIdx = leadIdx >= 0 ? leadIdx : 0;
            heroStory = filteredStories[pickIdx];
            gridStories = filteredStories.filter((_, i) => i !== pickIdx);
        }

        const heroHtml = heroStory ? renderSynthesizedNewsStoryCard(heroStory, summaryByUid, true) : '';
        const gridHtml = gridStories.length
            ? `<div class="grid grid-cols-1 md:grid-cols-2 gap-3 max-h-[640px] overflow-y-auto pr-1">${gridStories.map(st => renderSynthesizedNewsStoryCard(st, summaryByUid, false)).join('')}</div>`
            : '';

        bodyEl.innerHTML = briefBanner + heroHtml + gridHtml;
    }

    window.copyInboxNewsMarkdown = async function () {
        try {
            const bundle = JSON.parse(localStorage.getItem(INBOX_NEWS_CACHE_KEY) || 'null');
            if (!bundle || !bundle.synthesis) {
                showPortalToast('Synthesize your inbox news first before copying.', 'warn');
                return;
            }
            const syn = bundle.synthesis;
            const summaryByUid = new Map((bundle.emailSummaries || []).map(s => [s.uid, s]));
            const lines = [
                `# Inbox News Briefing (${(bundle.generatedAt || '').slice(0, 10)})`,
                '',
                `> ${syn.executive_brief || ''}`,
                '',
            ];
            (syn.stories || []).forEach((st, idx) => {
                const desk = INBOX_NEWS_DESKS[st.category]?.label || st.category;
                lines.push(`## ${idx + 1}. ${st.headline} [${desk}]`);
                lines.push(st.summary || '');
                if (Array.isArray(st.takeaways) && st.takeaways.length) {
                    st.takeaways.forEach(tk => lines.push(`- ${tk}`));
                }
                const srcs = (st.source_uids || []).map(u => summaryByUid.get(u)).filter(Boolean);
                if (srcs.length) {
                    const srcLinks = srcs.map(s => s.permalink ? `[${s.sender} (${s.date})](${s.permalink})` : `${s.sender} (${s.date})`).join(', ');
                    lines.push(`*Synthesized from ${srcs.length} email(s): ${srcLinks}*`);
                }
                lines.push('');
            });
            if (Array.isArray(bundle.actionItems) && bundle.actionItems.length) {
                lines.push('## Action Items (To-Do)');
                bundle.actionItems.forEach(it => {
                    const src = (it.source_uids || []).map(u => summaryByUid.get(u)).filter(Boolean)[0];
                    const due = it.due ? ` (due ${it.due})` : '';
                    const prio = it.priority === 'high' ? ' **[HIGH]**' : '';
                    const from = src ? ` — ${src.permalink ? `[${src.sender}](${src.permalink})` : src.sender}` : '';
                    lines.push(`- [ ] ${it.task}${due}${prio}${from}`);
                });
                lines.push('');
            }
            await navigator.clipboard.writeText(lines.join('\n'));
            showPortalToast('Copied synthesized Inbox News Briefing (Markdown) to clipboard!');
        } catch (e) {
            showPortalToast('Could not copy briefing.', 'error');
        }
    };

    window.refreshDashboardInboxNews = async function (forceRefresh = false, opts = {}) {
        if (_inboxNewsBusy) return;
        const includeRead = opts.includeRead !== false;
        const allBridges = getInboxBridges();
        const enabledBridges = allBridges.filter(b => b.enabled !== false);
        if (!enabledBridges.length) {
            if (forceRefresh) {
                toggleInboxBridgeConfigDrawer(true);
                showPortalToast('Connect at least one Gmail Apps Script Bridge first.', 'warn');
            }
            return;
        }

        _inboxNewsBusy = true;
        const btn = document.getElementById('inbox-news-refresh-btn');
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> <span>Synthesizing...</span>';
        }
        setInboxNewsStatus(`Fetching ${includeRead ? 'all (read + unread)' : 'matching'} emails from ${enabledBridges.length} connected ${enabledBridges.length === 1 ? 'inbox' : 'inboxes'}...`);

        try {
            // Fetch all enabled inbox bridges in parallel (includeRead=true ensures read emails already in inbox are scanned)
            const results = await Promise.allSettled(enabledBridges.map(async (b) => {
                const sep = b.url.includes('?') ? '&' : '?';
                const unreadParam = includeRead ? false : Boolean(b.unreadOnly);
                const fetchUrl = `${b.url}${sep}token=${encodeURIComponent(b.token)}&days=${b.days}&limit=${b.limit}&unread=${unreadParam}&primaryOnly=${Boolean(b.primaryOnly)}`;
                const resp = await fetch(fetchUrl, { method: 'GET', cache: 'no-store' });
                const data = await resp.json();
                if (!data || !data.ok) {
                    throw new Error(`${b.label}: ${(data && data.error) || `HTTP ${resp.status}`}`);
                }
                return { bridge: b, data };
            }));

            const emails = [];
            const connectedInboxes = [];
            const fetchErrors = [];
            let unreadTotal = 0;
            let bridgesUpdated = false;
            let hasLegacyV1Bridge = false;

            results.forEach((res, idx) => {
                if (res.status === 'fulfilled') {
                    const { bridge, data } = res.value;
                    const acct = data.account || bridge.label;
                    const ver = Number(data.bridgeVersion || 1);
                    if (ver < 2) hasLegacyV1Bridge = true;
                    if (data.account && data.account !== bridge.account) {
                        bridge.account = data.account;
                        bridgesUpdated = true;
                    }
                    if (ver !== Number(bridge.bridgeVersion || 0)) {
                        bridge.bridgeVersion = ver;
                        bridgesUpdated = true;
                    }
                    const inboxTag = bridge.label || acct;
                    connectedInboxes.push({ id: bridge.id, label: inboxTag, account: acct, bridgeVersion: ver });
                    const list = Array.isArray(data.emails) ? data.emails : [];
                    unreadTotal += Number(data.unreadCount || list.filter(e => e.isUnread).length);
                    list.forEach((em, eIdx) => {
                        emails.push({
                            ...em,
                            uid: `${bridge.id}::${em.threadId || em.id || eIdx}`,
                            inboxLabel: inboxTag,
                            account: acct,
                        });
                    });
                } else {
                    fetchErrors.push(res.reason?.message || `${enabledBridges[idx]?.label || 'Inbox'} failed`);
                }
            });

            if (bridgesUpdated) {
                saveInboxBridges(allBridges);
                renderInboxBridgesList();
            }
            updateInboxUpgradeBannerVisibility(hasLegacyV1Bridge);

            if (!connectedInboxes.length) {
                throw new Error(fetchErrors.join(' | ') || 'Could not reach any connected Gmail bridge.');
            }

            // Sort newest first across all inboxes
            emails.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

            const apiKey = (localStorage.getItem('gemini_api_key') || '').trim();

            // STAGE 1: Extract a concrete content summary from EVERY email
            const stage1 = await extractAllEmailSummaries(emails, apiKey, setInboxNewsStatus);

            // STAGE 2: Synthesize a curated list of News Stories from the Stage-1 summaries
            const stage2 = await synthesizeNewsFromSummaries(stage1.summaries, apiKey, setInboxNewsStatus);

            // STAGE 3: Consolidate action items into a de-duplicated to-do list
            let stage3 = { items: [], usedGemini: false };
            try {
                stage3 = await consolidateInboxActionItems(stage1.summaries, apiKey, setInboxNewsStatus);
            } catch (e) {
                console.warn('[Portal Inbox To-Dos] Stage 3 failed:', e);
            }

            const modeLabel = (stage1.usedGemini || stage2.usedGemini)
                ? `Gemini (${_stickyWorkingFlashModel || 'Flash'})`
                : (apiKey ? 'Local Synthesis (Quota Fallback)' : 'Local Synthesis');

            const bundle = {
                version: 2,
                generatedAt: new Date().toISOString(),
                inboxes: connectedInboxes,
                hasLegacyV1Bridge,
                totalEmails: emails.length,
                unreadCount: unreadTotal,
                modeLabel,
                emailSummaries: stage1.summaries,
                synthesis: stage2.synthesis,
                actionItems: stage3.items,
                actionItemsAt: new Date().toISOString(),
            };
            try { localStorage.setItem(INBOX_NEWS_CACHE_KEY, JSON.stringify(bundle)); } catch (e) { }
            const todoMerge = mergeInboxActionItemsIntoTasks(stage3.items, new Map(stage1.summaries.map(s => [s.uid, s])));
            renderDashboardInboxNews(bundle);

            if (fetchErrors.length) {
                setInboxNewsStatus(`Partial scan notice — ${fetchErrors.join(' | ')}`);
            } else if (!stage2.usedGemini && apiKey) {
                setInboxNewsStatus('Gemini quota reached — synthesized news stories locally from extracted email body summaries. Click Synthesize News again once quota resets.');
            } else {
                setInboxNewsStatus('');
            }
            const todoNote = todoMerge.added ? ` • ${todoMerge.added} new to-do${todoMerge.added === 1 ? '' : 's'} added to Scratchpad tasks` : '';
            showPortalToast(`Synthesized ${stage2.synthesis.stories.length} news stories from ${emails.length} emails (${modeLabel})${todoNote}`);
        } catch (err) {
            setInboxNewsStatus(`Inbox Synthesis error: ${err.message}`);
            showPortalToast(`Inbox news synthesis failed: ${err.message}`, 'error');
        } finally {
            _inboxNewsBusy = false;
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-sync-alt"></i> <span>Synthesize News</span>';
            }
        }
    };

    // =========================================================================
    // THE MORNING NEWS: edition helpers, Science Desk (research feed) & Agenda
    // =========================================================================
    const RESEARCH_TOPICS_KEY = 'portal_research_topics_v1';
    const RESEARCH_PREFS_KEY = 'portal_research_prefs_v1';
    const RESEARCH_CACHE_KEY = 'portal_research_desk_cache_v2';
    const RESEARCH_TTL_MS = 2 * 3600 * 1000;
    const RD_ARXIV_OPENALEX_SOURCE = 'S4306400194'; // arXiv's source id inside OpenAlex
    const RD_OA_SELECT = 'id,doi,title,publication_date,authorships,primary_location,cited_by_count,abstract_inverted_index,type,open_access';
    const RD_MAILTO = 'islam.akef%40gmail.com';
    const RD_STOP = new Set(['and', 'the', 'for', 'with', 'using', 'based', 'from', 'into', 'via', 'its', 'are', 'that', 'this']);

    // Seeded from the research pages of the site (Data2AI4LifeSciences lab, XLPM, ProtGram, KG mining, data quality / ER)
    const RESEARCH_DEFAULT_TOPICS = [
        { id: 'xlms', label: 'Cross-Linking MS & Proteomics', q: 'cross-linking mass spectrometry', enabled: true },
        { id: 'gnn-kg', label: 'Graph Neural Networks & Biomedical Knowledge Graphs', q: 'graph neural network biomedical knowledge graph', enabled: true },
        { id: 'er-dq', label: 'Entity Resolution & Data Quality', q: 'entity resolution data quality', enabled: true },
        { id: 'fm-bio', label: 'Biomedical Foundation Models', q: 'biomedical foundation model', enabled: true },
        { id: 'plm', label: 'Protein Language Models', q: 'protein language model', enabled: true },
        { id: 'bio-llm', label: 'LLMs & Biomedical Text Mining', q: 'large language model biomedical text mining', enabled: true },
        { id: 'biosec', label: 'AI & Computational Biosecurity', q: 'AI biosecurity biological risk', enabled: true },
        { id: 'viz-perc', label: 'Scientific Visualization & Visual Perception', q: 'scientific visualization eye tracking perception', enabled: false },
    ];

    let _researchBusy = false;

    function rdGetTopics() {
        try {
            const raw = JSON.parse(localStorage.getItem(RESEARCH_TOPICS_KEY) || 'null');
            if (Array.isArray(raw) && raw.length) return raw.filter(t => t && t.q && t.label).map(t => ({ id: t.id, label: t.label, q: t.q, enabled: t.enabled !== false }));
        } catch (e) { }
        return RESEARCH_DEFAULT_TOPICS.map(t => ({ ...t }));
    }
    function rdTopicsSig() { return rdGetTopics().filter(t => t.enabled).map(t => t.q).join('|'); }
    function rdGetPrefs() {
        const d = { view: 'latest', windowDays: 30, topic: 'all' };
        try { return { ...d, ...(JSON.parse(localStorage.getItem(RESEARCH_PREFS_KEY) || '{}') || {}) }; } catch (e) { return d; }
    }
    function rdSetPrefs(p) { try { localStorage.setItem(RESEARCH_PREFS_KEY, JSON.stringify(p)); } catch (e) { } }
    function rdGetCache() { try { return JSON.parse(localStorage.getItem(RESEARCH_CACHE_KEY) || '{}') || {}; } catch (e) { return {}; } }
    function rdSetCache(c) {
        try { localStorage.setItem(RESEARCH_CACHE_KEY, JSON.stringify(c)); } catch (e) {
            try { localStorage.removeItem(RESEARCH_CACHE_KEY); } catch (e2) { }
        }
    }
    function rdCacheKey(prefs) { return prefs.view === 'sota' ? 'sota' : `latest_${prefs.windowDays}`; }
    function rdDaysAgoIso(d) { return toIsoDateLocal(new Date(Date.now() - d * 86400000)); }
    function rdStripTags(s) { return String(s || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim(); }
    function rdNormTitle(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 110); }

    function rdTokens(s) {
        return Array.from(new Set(String(s || '').toLowerCase().replace(/-/g, '').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
            .filter(w => w.length >= 3 && !RD_STOP.has(w))));
    }
    function rdStem(w) { return w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w; }
    function rdRelevance(text, topicQ) {
        const toks = rdTokens(topicQ);
        if (!toks.length) return 0;
        const hay = String(text || '').toLowerCase().replace(/-/g, '');
        let hit = 0;
        toks.forEach(t => { if (hay.includes(rdStem(t))) hit++; });
        return hit / toks.length;
    }

    async function rdFetchJson(url, timeoutMs = 22000) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
            const resp = await fetch(url, { signal: ctrl.signal });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            return await resp.json();
        } finally { clearTimeout(timer); }
    }

    function rdAbstractFromInverted(inv) {
        if (!inv || typeof inv !== 'object') return '';
        const words = [];
        Object.keys(inv).forEach(w => (inv[w] || []).forEach(p => { words[p] = w; }));
        return words.filter(Boolean).join(' ').trim();
    }

    function rdMakeItem(o) {
        return {
            title: String(o.title || '').replace(/\s+/g, ' ').trim().replace(/\.$/, ''),
            doi: String(o.doi || '').replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').trim(),
            url: o.url || '',
            date: String(o.date || '').slice(0, 10),
            authors: Array.isArray(o.authors) ? o.authors.filter(Boolean) : [],
            venue: String(o.venue || '').trim(),
            abstract: String(o.abstract || '').trim(),
            cited: Number(o.cited || 0) || 0,
            type: String(o.type || '').toLowerCase(),
            oa: Boolean(o.oa),
            sources: Array.isArray(o.sources) ? o.sources : [],
            topicIds: Array.isArray(o.topicIds) ? o.topicIds : [],
        };
    }

    async function rdFetchOpenAlex(topic, view, windowDays, arxivOnly) {
        const days = view === 'sota' ? 365 : windowDays;
        const per = view === 'sota' ? 25 : 18;
        let filter = `from_publication_date:${rdDaysAgoIso(days)},to_publication_date:${toIsoDateLocal(new Date())},type:article%7Cpreprint%7Creview`;
        if (arxivOnly) filter += `,locations.source.id:${RD_ARXIV_OPENALEX_SOURCE}`;
        const sort = view === 'sota' ? 'cited_by_count:desc' : 'publication_date:desc';
        const url = `https://api.openalex.org/works?search=${encodeURIComponent(topic.q)}&filter=${filter}&sort=${sort}&per-page=${per}&select=${RD_OA_SELECT}&mailto=${RD_MAILTO}`;
        const data = await rdFetchJson(url);
        return (data.results || []).map(w => {
            const loc = w.primary_location || {};
            const src = loc.source || {};
            const venue = src.display_name || '';
            const isArxiv = /arxiv/i.test(venue);
            const doi = w.doi || '';
            return rdMakeItem({
                title: w.title,
                doi,
                url: doi ? `https://doi.org/${String(doi).replace(/^https?:\/\/doi\.org\//i, '')}` : (loc.landing_page_url || w.id),
                date: w.publication_date,
                authors: (w.authorships || []).map(a => a.author && a.author.display_name),
                venue: venue || (w.type === 'preprint' ? 'Preprint' : ''),
                abstract: rdAbstractFromInverted(w.abstract_inverted_index),
                cited: w.cited_by_count,
                type: w.type,
                oa: w.open_access && w.open_access.is_oa,
                sources: [isArxiv || arxivOnly ? 'arXiv' : 'OpenAlex'],
                topicIds: [topic.id],
            });
        });
    }

    async function rdFetchEuropePmc(topic, view, windowDays) {
        const days = view === 'sota' ? 365 : windowDays;
        const toks = topic.q.toLowerCase().split(/\s+/).filter(w => w.length >= 3 && !RD_STOP.has(w)).slice(0, 5);
        const termQ = toks.map(t => `TITLE_ABS:"${t}"`).join(' AND ');
        const query = `(${termQ}) AND (FIRST_PDATE:[${rdDaysAgoIso(days)} TO ${toIsoDateLocal(new Date())}])`;
        const sort = view === 'sota' ? 'CITED desc' : 'P_PDATE_D desc';
        const url = `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(query)}&format=json&pageSize=${view === 'sota' ? 20 : 15}&sort=${encodeURIComponent(sort)}&resultType=core`;
        const data = await rdFetchJson(url, 28000);
        return ((data.resultList && data.resultList.result) || []).map(r => {
            const isPreprint = r.source === 'PPR';
            const venue = r.journalTitle || (r.journalInfo && r.journalInfo.journal && r.journalInfo.journal.title)
                || (r.bookOrReportDetails && r.bookOrReportDetails.publisher) || (isPreprint ? 'Preprint' : '');
            return rdMakeItem({
                title: r.title,
                doi: r.doi,
                url: r.doi ? `https://doi.org/${r.doi}` : `https://europepmc.org/article/${r.source}/${r.id}`,
                date: r.firstPublicationDate || r.pubYear,
                authors: String(r.authorString || '').replace(/\.$/, '').split(/,\s*/).filter(Boolean),
                venue,
                abstract: rdStripTags(r.abstractText),
                cited: r.citedByCount,
                type: isPreprint ? 'preprint' : (/review/i.test(JSON.stringify(r.pubTypeList || '')) ? 'review' : 'article'),
                oa: r.isOpenAccess === 'Y',
                sources: [isPreprint ? 'Europe PMC · Preprint' : (r.source === 'MED' ? 'PubMed' : 'Europe PMC')],
                topicIds: [topic.id],
            });
        });
    }

    function rdIsReviewish(it) { return it.type === 'review' || /\b(review|survey|roadmap|perspective|benchmark|state[- ]of[- ]the[- ]art|systematic|meta-analysis|overview)\b/i.test(it.title); }

    function rdMergeAndRank(rawItems, topics, view, windowDays) {
        const byKey = new Map();
        rawItems.forEach(it => {
            if (!it.title) return;
            const key = it.doi ? `doi:${it.doi.toLowerCase()}` : `ti:${rdNormTitle(it.title)}`;
            const alt = `ti:${rdNormTitle(it.title)}`;
            const ex = byKey.get(key) || byKey.get(alt);
            if (!ex) { byKey.set(key, { ...it }); byKey.set(alt, byKey.get(key)); return; }
            ex.sources = Array.from(new Set([...ex.sources, ...it.sources]));
            ex.topicIds = Array.from(new Set([...ex.topicIds, ...it.topicIds]));
            ex.cited = Math.max(ex.cited, it.cited);
            if (it.abstract.length > ex.abstract.length) ex.abstract = it.abstract;
            if (it.authors.length > ex.authors.length) ex.authors = it.authors;
            if (!ex.venue && it.venue) ex.venue = it.venue;
            ex.oa = ex.oa || it.oa;
            if (it.type === 'review') ex.type = 'review';
        });
        const unique = Array.from(new Set(byKey.values()));
        const now = Date.now();
        const scored = [];
        unique.forEach(it => {
            const hay = `${it.title} ${it.abstract} ${it.venue}`;
            // Cross-assign every matching desk + compute best relevance
            let best = 0;
            topics.forEach(t => {
                const r = rdRelevance(hay, t.q);
                if (it.topicIds.includes(t.id)) best = Math.max(best, r);
                else if (r >= 0.67) { it.topicIds.push(t.id); best = Math.max(best, r); }
            });
            const hasAbs = it.abstract.length > 60;
            if (best < (hasAbs ? 0.5 : 0.4)) return;
            it.rel = best;
            const ts = Date.parse(it.date);
            const ageDays = Number.isNaN(ts) ? 9999 : Math.max(0, (now - ts) / 86400000);
            let score;
            if (view === 'sota') {
                const velocity = it.cited / (ageDays / 30 + 1);
                score = Math.log10(1 + velocity) * 2 + Math.log10(1 + it.cited) * 0.8 + best * 1.5 + (rdIsReviewish(it) ? 1 : 0);
            } else {
                score = best * 3 + Math.max(0, 1 - ageDays / Math.max(1, windowDays)) * 2.5 + Math.log10(1 + it.cited) * 0.4 + (it.sources.length > 1 ? 0.4 : 0);
            }
            it.score = score;
            scored.push(it);
        });
        scored.sort((a, b) => b.score - a.score);
        // Keep the desks balanced: cap how many stories a single desk can contribute
        const perDesk = {};
        const out = [];
        for (const it of scored) {
            const primary = it.topicIds[0] || 'x';
            perDesk[primary] = (perDesk[primary] || 0) + 1;
            if (perDesk[primary] > 10) continue;
            out.push(it);
            if (out.length >= 48) break;
        }
        return view === 'sota' ? out.filter((it, i) => it.cited >= 2 || i < 6) : out;
    }

    async function rdFetchCrossref(topic, view, windowDays) {
        const days = view === 'sota' ? 365 : windowDays;
        const rows = view === 'sota' ? 12 : 10;
        const sort = view === 'sota' ? 'is-referenced-by-count' : 'published';
        const url = `https://api.crossref.org/works?query=${encodeURIComponent(topic.q)}&filter=from-pub-date:${rdDaysAgoIso(days)}&sort=${sort}&order=desc&rows=${rows}&select=DOI,title,published,created,author,container-title,is-referenced-by-count,type,abstract&mailto=${RD_MAILTO}`;
        const data = await rdFetchJson(url, 22000);
        return ((data.message && data.message.items) || []).map(w => {
            const dp = (w.published && w.published['date-parts'] && w.published['date-parts'][0]) || (w.created && w.created['date-parts'] && w.created['date-parts'][0]) || [];
            const date = dp.length ? `${dp[0]}-${String(dp[1] || 1).padStart(2, '0')}-${String(dp[2] || 1).padStart(2, '0')}` : '';
            const venue = Array.isArray(w['container-title']) ? (w['container-title'][0] || '') : '';
            return rdMakeItem({
                title: Array.isArray(w.title) ? w.title[0] : w.title,
                doi: w.DOI,
                url: w.DOI ? `https://doi.org/${w.DOI}` : '',
                date,
                authors: (w.author || []).map(a => [a.given, a.family].filter(Boolean).join(' ')),
                venue,
                abstract: rdStripTags(w.abstract),
                cited: w['is-referenced-by-count'],
                type: /review/i.test(String(w.type || '')) ? 'review' : 'article',
                oa: false,
                sources: ['Crossref'],
                topicIds: [topic.id],
            });
        });
    }

    async function rdFetchSemanticScholar(topic, view, windowDays) {
        const days = view === 'sota' ? 365 : windowDays;
        const fromIso = rdDaysAgoIso(days);
        const toIso = toIsoDateLocal(new Date());
        const limit = view === 'sota' ? 20 : 15;
        const fields = 'title,url,externalIds,publicationDate,authors,venue,abstract,citationCount,isOpenAccess,publicationTypes';
        const url = `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(topic.q)}&publicationDateOrYear=${fromIso}:${toIso}&fields=${fields}&limit=${limit}`;
        const data = await rdFetchJson(url, 20000);
        return (data.data || []).map(p => {
            const ext = p.externalIds || {};
            const doi = ext.DOI || '';
            const types = Array.isArray(p.publicationTypes) ? p.publicationTypes.join(' ').toLowerCase() : '';
            const isPreprint = /arxiv|biorxiv|medrxiv/i.test(p.venue || '') || Boolean(ext.ArXiv);
            return rdMakeItem({
                title: p.title,
                doi,
                url: doi ? `https://doi.org/${doi}` : (p.url || (ext.ArXiv ? `https://arxiv.org/abs/${ext.ArXiv}` : '')),
                date: p.publicationDate || '',
                authors: (p.authors || []).map(a => a.name),
                venue: p.venue || (ext.ArXiv ? 'arXiv' : ''),
                abstract: p.abstract || '',
                cited: p.citationCount || 0,
                type: /review/i.test(types) ? 'review' : (isPreprint ? 'preprint' : 'article'),
                oa: Boolean(p.isOpenAccess),
                sources: ['Semantic Scholar'],
                topicIds: [topic.id],
            });
        });
    }

    async function rdFetchDblp(topic, view, windowDays) {
        const days = view === 'sota' ? 365 : windowDays;
        const minYear = Number(rdDaysAgoIso(days).slice(0, 4));
        const h = view === 'sota' ? 15 : 12;
        const url = `https://dblp.org/search/publ/api?q=${encodeURIComponent(topic.q)}&format=json&h=${h}`;
        const data = await rdFetchJson(url, 18000);
        const hits = (data.result && data.result.hits && data.result.hits.hit) || [];
        return hits.map(hit => {
            const info = hit.info || {};
            const yr = parseInt(info.year, 10) || 0;
            if (yr < minYear) return null;
            const rawAuthors = info.authors && info.authors.author;
            const authors = Array.isArray(rawAuthors)
                ? rawAuthors.map(a => (typeof a === 'string' ? a : a.text)).filter(Boolean)
                : (rawAuthors ? [typeof rawAuthors === 'string' ? rawAuthors : rawAuthors.text].filter(Boolean) : []);
            const doi = info.doi || '';
            return rdMakeItem({
                title: info.title,
                doi,
                url: doi ? `https://doi.org/${doi}` : (info.ee || info.url || ''),
                date: yr ? `${yr}-01-01` : '',
                authors,
                venue: info.venue || '',
                abstract: '',
                cited: 0,
                type: /corr/i.test(String(info.venue || '')) ? 'preprint' : 'article',
                oa: /corr/i.test(String(info.venue || '')),
                sources: ['DBLP'],
                topicIds: [topic.id],
            });
        }).filter(Boolean);
    }

    async function rdFetchBookmarkJournals(topics) {
        let bmText = '';
        try { bmText = getAllBookmarks().map(b => `${b.domain || ''} ${b.url || ''} ${b.name || ''}`.toLowerCase()).join(' | '); } catch (e) { }
        const feeds = [
            { match: /natmachintell/, name: 'Nature Machine Intelligence', url: 'https://www.nature.com/natmachintell.rss' },
            { match: /natcomputsci/, name: 'Nature Computational Science', url: 'https://www.nature.com/natcomputsci.rss' },
            { match: /nature\.com\/sdata/, name: 'Scientific Data', url: 'https://www.nature.com/sdata.rss' },
            { match: /nature\.com\/srep/, name: 'Scientific Reports', url: 'https://www.nature.com/srep.rss' },
            { match: /biorxiv/, name: 'bioRxiv Bioinformatics', url: 'https://connect.biorxiv.org/biorxiv_xml.php?subject=bioinformatics' },
            { match: /acm\.org/, name: 'ACM Communications', url: 'https://cacm.acm.org/feed/' },
            { match: /ieee\.org|computer\.org/, name: 'IEEE Spectrum', url: 'https://spectrum.ieee.org/feeds/feed.rss' },
        ].filter(f => !bmText || f.match.test(bmText));

        const settled = await Promise.allSettled(feeds.map(f =>
            rdFetchJson(`https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(f.url)}`, 15000).then(d => ({ feed: f, data: d }))
        ));
        const out = [];
        settled.forEach(res => {
            if (res.status !== 'fulfilled') return;
            const { feed, data } = res.value;
            ((data && data.items) || []).forEach(entry => {
                const title = rdStripTags(entry.title);
                const abstract = rdStripTags(entry.description || entry.content);
                if (!title) return;
                const hay = `${title} ${abstract}`;
                const matchedTopics = topics.filter(t => rdRelevance(hay, t.q) >= 0.34).map(t => t.id);
                if (!matchedTopics.length) return;
                out.push(rdMakeItem({
                    title,
                    doi: '',
                    url: entry.link || '',
                    date: String(entry.pubDate || '').slice(0, 10),
                    authors: entry.author ? [entry.author] : [],
                    venue: feed.name,
                    abstract,
                    cited: 0,
                    type: /biorxiv/i.test(feed.name) ? 'preprint' : 'article',
                    oa: /biorxiv|scientific/i.test(feed.name),
                    sources: [`${feed.name} (Bookmark)`],
                    topicIds: matchedTopics,
                }));
            });
        });
        return out;
    }

    function rdSourceStatusHtml(status) {
        const names = { openalex: 'OpenAlex', s2: 'Semantic Scholar', arxiv: 'arXiv', epmc: 'Europe PMC', crossref: 'Crossref', dblp: 'DBLP', bookmarks: 'Bookmark Journals' };
        return Object.keys(names).filter(k => status && status[k]).map(k => {
            const s = status[k];
            const cls = s.fail === 0 && s.ok === s.total ? 'np-src-ok' : (s.ok + s.fail < s.total ? 'np-src-wait' : (s.ok ? 'np-src-wait' : 'np-src-fail'));
            return `<span class="${cls}">${names[k]} ${s.ok}/${s.total}</span>`;
        }).join(' &middot; ');
    }

    window.refreshResearchDesk = async function (force = false) {
        if (_researchBusy) return;
        const prefs = rdGetPrefs();
        const key = rdCacheKey(prefs);
        const cache = rdGetCache();
        const entry = cache[key];
        if (!force && entry && entry.topicsSig === rdTopicsSig() && Date.now() - Date.parse(entry.generatedAt) < RESEARCH_TTL_MS) {
            renderResearchDesk();
            return;
        }
        const topics = rdGetTopics().filter(t => t.enabled);
        if (!topics.length) {
            const body = document.getElementById('research-desk-body');
            if (body) body.innerHTML = '<div class="np-empty">No research interests are enabled. Open <b>Keywords</b> to add some.</div>';
            return;
        }
        _researchBusy = true;
        const btn = document.getElementById('research-refresh-btn');
        if (btn) { btn.disabled = true; btn.textContent = 'Filing\u2026'; }
        const status = { openalex: { ok: 0, fail: 0, total: 0 }, s2: { ok: 0, fail: 0, total: 0 }, epmc: { ok: 0, fail: 0, total: 0 }, crossref: { ok: 0, fail: 0, total: 0 }, dblp: { ok: 0, fail: 0, total: 0 }, bookmarks: { ok: 0, fail: 0, total: 0 } };
        if (prefs.view === 'latest') status.arxiv = { ok: 0, fail: 0, total: 0 };
        let raw = [];
        let live = null;
        let renderTimer = null;
        const build = () => {
            live = {
                generatedAt: new Date().toISOString(), topicsSig: rdTopicsSig(), view: prefs.view, windowDays: prefs.windowDays,
                status: JSON.parse(JSON.stringify(status)),
                items: rdMergeAndRank(raw, topics, prefs.view, prefs.windowDays),
                brief: entry && entry.topicsSig === rdTopicsSig() ? entry.brief : null,
            };
            return live;
        };
        const job = (src, delay, fn) => {
            status[src].total++;
            return (async () => {
                await sleepMs(delay);
                try { raw = raw.concat(await fn()); status[src].ok++; } catch (e) { status[src].fail++; console.warn(`[Science Desk] ${src} failed:`, e); }
                clearTimeout(renderTimer);
                renderTimer = setTimeout(() => renderResearchDesk(build(), true), 150);
            })();
        };
        renderResearchDesk(build(), true);
        const jobs = [];
        topics.forEach((t, i) => {
            jobs.push(job('openalex', i * 160, () => rdFetchOpenAlex(t, prefs.view, prefs.windowDays, false)));
            if (prefs.view === 'latest') jobs.push(job('arxiv', i * 160 + 80, () => rdFetchOpenAlex(t, prefs.view, prefs.windowDays, true)));
            jobs.push(job('s2', i * 220 + 60, () => rdFetchSemanticScholar(t, prefs.view, prefs.windowDays)));
            jobs.push(job('epmc', i * 120, () => rdFetchEuropePmc(t, prefs.view, prefs.windowDays)));
            jobs.push(job('crossref', i * 140 + 40, () => rdFetchCrossref(t, prefs.view, prefs.windowDays)));
            jobs.push(job('dblp', i * 180 + 100, () => rdFetchDblp(t, prefs.view, prefs.windowDays)));
        });
        jobs.push(job('bookmarks', 50, () => rdFetchBookmarkJournals(topics)));
        try {
            await Promise.all(jobs);
        } finally {
            clearTimeout(renderTimer);
            const finalEntry = build();
            const c = rdGetCache();
            const anyOk = Object.values(status).some(s => s.ok > 0);
            if (anyOk) {
                c[key] = finalEntry;
                rdSetCache(c);
            }
            _researchBusy = false;
            if (btn) { btn.disabled = false; btn.textContent = 'Refresh'; }
            renderResearchDesk(finalEntry);
            if (!anyOk) showPortalToast('Science Desk could not reach any research source. Check your connection.', 'error');
        }
    };

    function rdAgeLabel(dateStr) {
        const ts = Date.parse(dateStr);
        if (Number.isNaN(ts)) return '';
        const d = Math.round((Date.now() - ts) / 86400000);
        if (d <= 0) return 'Today';
        if (d === 1) return 'Yesterday';
        if (d < 14) return `${d} days ago`;
        return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: d > 300 ? 'numeric' : undefined });
    }

    function rdItemHtml(it, isLead, topics, view) {
        const tl = it.topicIds.map(id => topics.find(t => t.id === id)).filter(Boolean)[0];
        const authors = it.authors.length ? `${it.authors.slice(0, 3).join(', ')}${it.authors.length > 3 ? ' et al.' : ''}` : '';
        const tags = [];
        if (it.type === 'preprint' || /preprint/i.test(it.sources.join(' '))) tags.push('<span class="np-tag">Preprint</span>');
        if (rdIsReviewish(it)) tags.push(`<span class="np-tag ${view === 'sota' ? 'is-hot' : ''}">Review</span>`);
        if (view === 'sota' && it.cited >= 25) tags.push('<span class="np-tag is-hot">Highly cited</span>');
        if (it.oa) tags.push('<span class="np-tag">Open access</span>');
        it.sources.forEach(s => tags.push(`<span class="np-tag">${escapeHtml(s)}</span>`));
        const age = rdAgeLabel(it.date);
        const metaBits = [it.venue ? escapeHtml(it.venue) : '', age, it.cited > 0 ? `${it.cited.toLocaleString()} citation${it.cited === 1 ? '' : 's'}` : ''].filter(Boolean).join(' &middot; ');
        const snippetLen = isLead ? 460 : 190;
        const snippet = it.abstract ? `<p>${escapeHtml(it.abstract.length > snippetLen ? it.abstract.slice(0, snippetLen).replace(/\s+\S*$/, '') + '\u2026' : it.abstract)}</p>` : '';
        const why = it.why ? `<div class="np-why">${escapeHtml(it.why)}</div>` : '';
        return `
            <article class="np-item">
                ${tl ? `<div class="np-topic">${escapeHtml(tl.label)}</div>` : ''}
                <a class="np-hl" href="${escapeHtml(it.url || '#')}" target="_blank" rel="noopener noreferrer">${escapeHtml(it.title)}</a>
                ${authors ? `<div class="np-by">By ${escapeHtml(authors)}</div>` : ''}
                <div class="np-meta">${metaBits}</div>
                <div class="np-meta" style="margin-top:4px">${tags.join('')}</div>
                ${snippet}${why}
            </article>`;
    }

    function renderResearchDesk(entryOverride, loading = false) {
        const body = document.getElementById('research-desk-body');
        if (!body) return;
        const prefs = rdGetPrefs();
        const entry = entryOverride || rdGetCache()[rdCacheKey(prefs)];
        const topics = rdGetTopics();

        const lat = document.getElementById('research-view-latest');
        const sota = document.getElementById('research-view-sota');
        if (lat) lat.classList.toggle('is-on', prefs.view === 'latest');
        if (sota) sota.classList.toggle('is-on', prefs.view === 'sota');
        const winSel = document.getElementById('research-window-select');
        if (winSel) { winSel.value = String(prefs.windowDays); winSel.disabled = prefs.view === 'sota'; winSel.style.opacity = prefs.view === 'sota' ? '.45' : '1'; }

        const statusEl = document.getElementById('research-status');
        const pillsEl = document.getElementById('research-topic-pills');
        const briefEl = document.getElementById('research-brief-box');
        const scholarEl = document.getElementById('research-scholar-links');

        if (!entry) {
            body.innerHTML = '<div class="np-empty">The Science Desk files its first edition when you open this page. Press <b>Refresh</b> to fetch now.</div>';
            if (pillsEl) pillsEl.hidden = true;
            if (briefEl) briefEl.hidden = true;
            return;
        }

        const items = Array.isArray(entry.items) ? entry.items : [];
        const counts = {};
        items.forEach(it => it.topicIds.forEach(id => { counts[id] = (counts[id] || 0) + 1; }));
        if (pillsEl) {
            pillsEl.hidden = false;
            const act = prefs.topic;
            pillsEl.innerHTML = `<button type="button" class="np-pill ${act === 'all' ? 'is-on' : ''}" onclick="setResearchTopicFilter('all')">All Desks <small>${items.length}</small></button>` +
                topics.filter(t => counts[t.id]).map(t => `<button type="button" class="np-pill ${act === t.id ? 'is-on' : ''}" onclick="setResearchTopicFilter('${escapeHtml(t.id)}')">${escapeHtml(t.label)} <small>${counts[t.id]}</small></button>`).join('');
        }

        const list = prefs.topic === 'all' ? items : items.filter(it => it.topicIds.includes(prefs.topic));
        if (statusEl) {
            const t = entry.generatedAt ? new Date(entry.generatedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '';
            const what = prefs.view === 'sota' ? 'Most-cited work from the past two years, ranked by citation velocity' : `New publications from the past ${prefs.windowDays} days, ranked by relevance and recency`;
            statusEl.innerHTML = `<b>${loading ? 'Filing\u2026 ' : ''}${list.length} stories.</b> ${what}. Sources: ${rdSourceStatusHtml(entry.status)}${t ? ` &middot; updated ${t}` : ''}`;
        }
        const upd = document.getElementById('np-updated');
        if (upd && entry.generatedAt) upd.textContent = `\u00b7 Science Desk updated ${new Date(entry.generatedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;

        if (briefEl) {
            if (entry.brief && (entry.brief.overview || (entry.brief.topics || []).length)) {
                briefEl.hidden = false;
                briefEl.innerHTML = `<div class="np-brief"><b>From the Science Desk &mdash;</b> ${escapeHtml(entry.brief.overview || '')}` +
                    ((entry.brief.topics || []).length ? `<ul style="margin:8px 0 0 18px;list-style:disc">${entry.brief.topics.map(t => `<li><b>${escapeHtml(t.label)}.</b> ${escapeHtml(t.summary)}</li>`).join('')}</ul>` : '') + '</div>';
            } else {
                briefEl.hidden = true;
            }
        }

        if (!list.length) {
            body.innerHTML = loading
                ? '<div class="np-empty">Gathering the latest publications&hellip;</div>'
                : '<div class="np-empty">No matching publications found for this window. Try a longer window or broaden your Keywords.</div>';
        } else {
            const lead = list[0];
            const side = list.slice(1, 5);
            const rest = list.slice(5, 29);
            body.innerHTML = `
                <div class="np-research-top">
                    <div class="np-lead">${rdItemHtml(lead, true, topics, prefs.view)}</div>
                    <div class="np-side">${side.map(it => rdItemHtml(it, false, topics, prefs.view)).join('')}</div>
                </div>
                ${rest.length ? `<div class="np-research-cols">${rest.map(it => rdItemHtml(it, false, topics, prefs.view)).join('')}</div>` : ''}`;
        }

        if (scholarEl) {
            const yr = new Date().getFullYear();
            const shown = (prefs.topic === 'all' ? topics.filter(t => t.enabled) : topics.filter(t => t.id === prefs.topic));
            const links = shown.map(t => {
                const params = prefs.view === 'sota'
                    ? `q=${encodeURIComponent(t.q)}&as_ylo=${yr - 2}`
                    : `q=${encodeURIComponent(t.q)}&as_ylo=${yr}&scisbd=1`;
                return `<a href="https://scholar.google.com/scholar?hl=en&${params}" target="_blank" rel="noopener noreferrer">${escapeHtml(t.label)} &#8599;</a>`;
            });
            scholarEl.hidden = !links.length;
            scholarEl.innerHTML = links.length ? `<b style="color:var(--np-ink)">Google Scholar ${prefs.view === 'sota' ? '(most relevant)' : '(newest first)'}:</b> ${links.join(' &middot; ')}` : '';
        }
    }

    window.setResearchView = function (view) {
        const p = rdGetPrefs();
        p.view = view === 'sota' ? 'sota' : 'latest';
        rdSetPrefs(p);
        renderResearchDesk();
        refreshResearchDesk(false);
    };
    window.setResearchWindow = function (v) {
        const p = rdGetPrefs();
        p.windowDays = Math.max(1, Math.min(365, parseInt(v, 10) || 30));
        rdSetPrefs(p);
        refreshResearchDesk(false);
    };
    window.setResearchTopicFilter = function (id) {
        const p = rdGetPrefs();
        p.topic = id || 'all';
        rdSetPrefs(p);
        renderResearchDesk();
    };

    window.toggleResearchTopicsDrawer = function (force) {
        const dr = document.getElementById('research-topics-drawer');
        const ta = document.getElementById('research-topics-input');
        if (!dr) return;
        const open = typeof force === 'boolean' ? force : dr.hidden;
        dr.hidden = !open;
        if (open && ta) ta.value = rdGetTopics().map(t => `${t.enabled ? '' : '# '}${t.label} | ${t.q}`).join('\n');
    };
    window.saveResearchTopics = function () {
        const ta = document.getElementById('research-topics-input');
        if (!ta) return;
        const existing = rdGetTopics();
        const topics = [];
        ta.value.split('\n').map(l => l.trim()).filter(Boolean).forEach((line, i) => {
            const disabled = line.startsWith('#');
            const clean = line.replace(/^#+\s*/, '');
            const parts = clean.split('|');
            const label = (parts[0] || '').trim();
            const q = ((parts[1] || parts[0]) || '').trim();
            if (!label || !q) return;
            const prev = existing.find(t => t.label.toLowerCase() === label.toLowerCase());
            topics.push({ id: prev ? prev.id : `c-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24)}-${i}`, label, q, enabled: !disabled });
        });
        if (!topics.length) { showPortalToast('Add at least one research interest.', 'warn'); return; }
        try { localStorage.setItem(RESEARCH_TOPICS_KEY, JSON.stringify(topics)); } catch (e) { }
        const p = rdGetPrefs(); p.topic = 'all'; rdSetPrefs(p);
        toggleResearchTopicsDrawer(false);
        showPortalToast('Research interests saved \u2014 refreshing the Science Desk\u2026');
        refreshResearchDesk(true);
    };
    window.resetResearchTopics = function () {
        try { localStorage.removeItem(RESEARCH_TOPICS_KEY); } catch (e) { }
        toggleResearchTopicsDrawer(true);
        showPortalToast('Research interests reset to defaults. Press Save & Refresh.', 'info');
    };

    window.generateResearchBrief = async function () {
        const apiKey = (localStorage.getItem('gemini_api_key') || '').trim();
        if (!apiKey || typeof callGeminiJson !== 'function') {
            showPortalToast('Add your Gemini API key in Settings & Security to enable the AI Brief.', 'warn');
            return;
        }
        const prefs = rdGetPrefs();
        const cache = rdGetCache();
        const key = rdCacheKey(prefs);
        const entry = cache[key];
        if (!entry || !(entry.items || []).length) { showPortalToast('Refresh the Science Desk first.', 'warn'); return; }
        const topics = rdGetTopics();
        const pool = (prefs.topic === 'all' ? entry.items : entry.items.filter(it => it.topicIds.includes(prefs.topic))).slice(0, 16);
        const payload = pool.map((it, i) => ({
            n: i + 1,
            desk: (topics.find(t => t.id === it.topicIds[0]) || {}).label || '',
            title: it.title,
            venue: it.venue,
            date: it.date,
            cited: it.cited,
            abstract: it.abstract.slice(0, 520),
        }));
        const btn = document.getElementById('research-brief-btn');
        if (btn) { btn.disabled = true; btn.textContent = 'Reading\u2026'; }
        try {
            const myInterests = topics.filter(t => t.enabled).map(t => t.label).join('; ');
            const prompt = `You are the science editor of a personal morning newspaper for Dr. Islam Akef Ebeid (AI for life sciences, proteomics / cross-linking MS, graph neural networks on biomedical knowledge graphs, entity resolution & data quality, biomedical NLP, computational biosecurity).
His tracked research desks: ${myInterests}.
View: ${prefs.view === 'sota' ? 'STATE OF THE ART (most-cited recent work)' : `LATEST (published in the past ${prefs.windowDays} days)`}.

From the papers below produce:
1. "overview": 2-3 sentence editorial lede describing what is moving in these fields right now (${prefs.view === 'sota' ? 'the current state of the art and leading approaches' : 'the newest developments'}). Be concrete; mention named methods or findings from the papers; do not invent facts beyond the titles/abstracts.
2. "topics": up to 5 objects {"label": desk name, "summary": one sentence on the trend in that desk}.
3. "items": for every paper n, a one-sentence "why" explaining why it matters to Dr. Ebeid's work (be specific; say "Marginal relevance" if weak).

Return ONLY JSON: {"overview": "...", "topics": [{"label": "...", "summary": "..."}], "items": [{"n": 1, "why": "..."}]}

PAPERS:
${JSON.stringify(payload)}`;
            const res = await callGeminiJson(apiKey, prompt, _stickyWorkingFlashModel || 'gemini-3.8-flash', null, { timeoutMs: 45000, maxOutputTokens: 8192 });
            entry.brief = {
                overview: String(res.overview || '').trim(),
                topics: Array.isArray(res.topics) ? res.topics.map(t => ({ label: String(t.label || '').trim(), summary: String(t.summary || '').trim() })).filter(t => t.label && t.summary).slice(0, 5) : [],
                generatedAt: new Date().toISOString(),
            };
            (Array.isArray(res.items) ? res.items : []).forEach(x => {
                const it = pool[(Number(x.n) || 0) - 1];
                if (it && x.why) it.why = String(x.why).trim();
            });
            cache[key] = entry;
            rdSetCache(cache);
            renderResearchDesk();
            showPortalToast('AI Brief added to the Science Desk');
        } catch (err) {
            showPortalToast(`AI Brief failed: ${err.message}`, 'error');
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = 'AI Brief'; }
        }
    };

    // =========================================================================
    // EGYPT LOCAL NEWS (ARABIC): Al-Ahram, Akhbar El-Yom & Egypt Arabic Press
    // =========================================================================
    const EGYPT_NEWS_CACHE_KEY = 'portal_egypt_news_cache_v2';
    const EGYPT_NEWS_TTL_MS = 30 * 60 * 1000;
    let _egyptNewsBusy = false;
    let _egyptNewsFilter = 'all';

    function egClassifySource(titleOrSource) {
        const s = String(titleOrSource || '');
        if (/الأهرام|بوابة الأهرام|ahram/i.test(s)) return { key: 'ahram', label: 'بوابة الأهرام' };
        if (/أخبار اليوم|اخبار اليوم|akhbarelyom/i.test(s)) return { key: 'akhbar', label: 'أخبار اليوم' };
        return { key: 'other', label: s.trim() || 'صحافة مصر' };
    }

    function egSplitHeadlineSource(rawTitle) {
        const t = String(rawTitle || '').trim();
        const idx = t.lastIndexOf(' - ');
        if (idx > 8) {
            return { title: t.slice(0, idx).trim(), sourceName: t.slice(idx + 3).trim() };
        }
        return { title: t, sourceName: '' };
    }

    async function egFetchRssViaJson(rssUrl) {
        const api = `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(rssUrl)}`;
        const data = await rdFetchJson(api, 18000);
        if (!data || data.status !== 'ok' || !Array.isArray(data.items)) throw new Error('rss2json empty');
        return data.items.map(it => {
            const { title, sourceName } = egSplitHeadlineSource(it.title);
            const src = egClassifySource(sourceName || it.author || it.link);
            return {
                title,
                url: it.link || '',
                date: String(it.pubDate || '').slice(0, 16),
                sourceKey: src.key,
                sourceLabel: src.label,
                snippet: rdStripTags(it.description || '').slice(0, 220),
            };
        }).filter(x => x.title);
    }

    async function egFetchRssViaProxy(rssUrl) {
        const proxyUrl = `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(rssUrl)}`;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 18000);
        try {
            const resp = await fetch(proxyUrl, { signal: ctrl.signal });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const xmlText = await resp.text();
            const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
            return Array.from(doc.querySelectorAll('item')).slice(0, 15).map(el => {
                const rawTitle = el.querySelector('title')?.textContent || '';
                const { title, sourceName } = egSplitHeadlineSource(rawTitle);
                const srcEl = el.querySelector('source')?.textContent || sourceName;
                const src = egClassifySource(srcEl);
                return {
                    title,
                    url: el.querySelector('link')?.textContent?.trim() || '',
                    date: el.querySelector('pubDate')?.textContent?.trim() || '',
                    sourceKey: src.key,
                    sourceLabel: src.label,
                    snippet: rdStripTags(el.querySelector('description')?.textContent || '').slice(0, 220),
                };
            }).filter(x => x.title);
        } finally { clearTimeout(timer); }
    }

    async function egFetchFeed(rssUrl, force = false) {
        const sep = rssUrl.includes('?') ? '&' : '?';
        const bustedUrl = force ? `${rssUrl}${sep}_cb=${Date.now()}` : `${rssUrl}${sep}_cb=${Math.floor(Date.now() / 600000)}`;
        try { return await egFetchRssViaProxy(bustedUrl); }
        catch (e) { return await egFetchRssViaJson(bustedUrl); }
    }

    window.refreshEgyptLocalNews = async function (force = false) {
        if (_egyptNewsBusy) return;
        let cached = null;
        try { cached = JSON.parse(localStorage.getItem(EGYPT_NEWS_CACHE_KEY) || 'null'); } catch (e) { }
        if (!force && cached && Array.isArray(cached.items) && cached.items.length && (Date.now() - Date.parse(cached.generatedAt || 0) < EGYPT_NEWS_TTL_MS)) {
            renderEgyptLocalNews(cached);
            return;
        }
        _egyptNewsBusy = true;
        const btn = document.getElementById('egypt-news-refresh-btn');
        if (btn) { btn.disabled = true; btn.textContent = 'جارٍ التحديث…'; }
        const stEl = document.getElementById('egypt-news-status');
        if (stEl) stEl.textContent = 'جارٍ جلب أحدث أخبار مصر من بوابة الأهرام وأخبار اليوم والصحف المصرية…';

        const feeds = [
            'https://news.google.com/rss/search?q=site:gate.ahram.org.eg+when:1d&hl=ar&gl=EG&ceid=EG:ar',
            'https://news.google.com/rss/search?q=site:akhbarelyom.com+when:1d&hl=ar&gl=EG&ceid=EG:ar',
            'https://news.google.com/rss/search?q=(site:youm7.com+OR+site:almasryalyoum.com+OR+site:masrawy.com)+when:1d&hl=ar&gl=EG&ceid=EG:ar',
            'https://news.google.com/rss/search?q=(site:shorouknews.com+OR+site:elbalad.news+OR+site:bbc.com/arabic)+when:1d&hl=ar&gl=EG&ceid=EG:ar',
            'https://news.google.com/rss?hl=ar&gl=EG&ceid=EG:ar',
        ];
        try {
            const settled = await Promise.allSettled(feeds.map(u => egFetchFeed(u, force)));
            const merged = [];
            const seen = new Set();
            settled.forEach((res, idx) => {
                if (res.status !== 'fulfilled') return;
                res.value.forEach(it => {
                    if (idx === 0) { it.sourceKey = 'ahram'; it.sourceLabel = 'بوابة الأهرام'; }
                    else if (idx === 1) { it.sourceKey = 'akhbar'; it.sourceLabel = 'أخبار اليوم'; }
                    const key = it.title.replace(/[^\u0600-\u06FFa-z0-9]+/gi, '').slice(0, 50);
                    if (!key || seen.has(key)) return;
                    seen.add(key);
                    it._ts = Date.parse(it.date) || 0;
                    merged.push(it);
                });
            });
            if (!merged.length) throw new Error('تعذر الاتصال بمصادر الأخبار المصرية حالياً');
            merged.sort((a, b) => (b._ts || 0) - (a._ts || 0));
            const cutoff = Date.now() - 48 * 3600 * 1000;
            const fresh = merged.filter(it => !it._ts || it._ts >= cutoff);
            const finalItems = fresh.length >= 6 ? fresh : merged;
            const newsHour = await synthesizeEgyptNewsHour(finalItems.slice(0, 30));
            const bundle = {
                generatedAt: new Date().toISOString(),
                items: finalItems.slice(0, 32),
                newsHour,
                brief: newsHour.summary || (cached && cached.brief ? cached.brief : null),
            };
            try { localStorage.setItem(EGYPT_NEWS_CACHE_KEY, JSON.stringify(bundle)); } catch (e) { }
            renderEgyptLocalNews(bundle);
        } catch (err) {
            const body = document.getElementById('egypt-news-body');
            if (stEl) stEl.textContent = err.message;
            if (body && (!cached || !cached.items?.length)) {
                body.innerHTML = `<div class="np-empty">تعذر تحميل الخلاصة تلقائياً (${escapeHtml(err.message)}). يمكنك التصفح مباشرة عبر <a href="https://gate.ahram.org.eg/daily/" target="_blank" rel="noopener noreferrer">بوابة الأهرام</a> و <a href="https://akhbarelyom.com/" target="_blank" rel="noopener noreferrer">أخبار اليوم</a>.</div>`;
            }
        } finally {
            _egyptNewsBusy = false;
            if (btn) { btn.disabled = false; btn.textContent = 'تحديث'; }
        }
    };

    window.setEgyptNewsFilter = function (key) {
        _egyptNewsFilter = key || 'all';
        try {
            const cached = JSON.parse(localStorage.getItem(EGYPT_NEWS_CACHE_KEY) || 'null');
            if (cached) renderEgyptLocalNews(cached);
        } catch (e) { }
    };

    function buildLocalEgyptNewsHour(items) {
        const interestBuckets = [
            { tag: 'الذكاء الاصطناعي والتكنولوجيا', re: /(ذكاء|تكنولوج|رقمي|إنترنت|برمج|اتصالات|هاتف|منصة|أمن سيبراني|تقني)/i },
            { tag: 'التعليم العالي والبحث العلمي', re: /(جامع|تعليم|بحث علمي|منح|طلاب|دكتور|أكاديم|ثانوي|تكنولوجيا حيوية|صحة|طب)/i },
            { tag: 'الاقتصاد والتنمية', re: /(اقتصاد|دولار|جنيه|بنك|استثمار|صادرات|تجارة|طاقة|قناة السويس|مشروع|سوق)/i },
            { tag: 'المجتمع والعمل العام', re: /(مصر|القاهرة|حكومة|وزير|مبادرة|رئيس|برلمان|خدمات|مواطن|إنسان)/i },
        ];
        const scored = items.map(it => {
            let pts = 0;
            let matchedTag = 'الشأن المصري';
            for (const b of interestBuckets) {
                if (b.re.test(it.title)) { pts += 3; matchedTag = b.tag; break; }
            }
            if (/الأهرام|أخبار اليوم|المصري اليوم|اليوم السابع/i.test(it.sourceLabel)) pts += 1;
            return { ...it, _pts: pts, _tag: matchedTag };
        }).sort((a, b) => b._pts - a._pts);

        const top = scored.slice(0, 4);
        const summary = top.length
            ? `تتصدر نشرة الساعة المصرية تطورات ${top.map(x => x._tag).filter((v, i, a) => a.indexOf(v) === i).slice(0, 3).join('، و')}؛ حيث أبرزت الصحف: ${top.slice(0, 2).map(x => x.title).join(' — ')}.`
            : '';
        return {
            summary,
            headlines: top.map(x => ({ title: x.title, source: x.sourceLabel, url: x.url, tag: x._tag })),
            usedGemini: false,
        };
    }

    async function synthesizeEgyptNewsHour(items) {
        const apiKey = (localStorage.getItem('gemini_api_key') || '').trim();
        if (!apiKey || typeof callGeminiJson !== 'function' || !items.length) {
            return buildLocalEgyptNewsHour(items);
        }
        try {
            const payload = items.slice(0, 24).map((x, i) => ({ n: i, src: x.sourceLabel, title: x.title }));
            const prompt = `أنت رئيس تحرير "نشرة أخبار الساعة" للدكتور إسلام عاكف عبيد (أستاذ علوم الحاسوب والذكاء الاصطناعي، مهتم بالذكاء الاصطناعي والتكنولوجيا، التعليم والبحث العلمي، الشأن المصري العام، والاقتصاد والتنمية والعمل الإنساني).
من عناوين الصحف المصرية التالية فقط، اصنع نشرة أخبار ساعة موجزة:
1. "summary": فقرة موجزة من 3 جمل عربية صحفية تربط أهم الأخبار في نشرة واحدة.
2. "headlines": اختر 4 إلى 5 عناوين مرتبة حسب اهتماماته (أعطِ أولوية للذكاء الاصطناعي/التكنولوجيا/الجامعات/البحث/الاقتصاد/الشأن العام)، مع إعادة صياغة صحفية جذابة لكل عنوان ووسم "tag" قصير.
أرجع JSON فقط: {"summary":"...","headlines":[{"n":0,"headline":"...","tag":"..."}]}
العناوين:\n${JSON.stringify(payload)}`;
            const res = await callGeminiJson(apiKey, prompt, _stickyWorkingFlashModel || 'gemini-3.8-flash', null, { timeoutMs: 25000, maxOutputTokens: 2048 });
            if (res && res.summary) {
                const headlines = (Array.isArray(res.headlines) ? res.headlines : []).map(h => {
                    const orig = items[Number(h.n)] || {};
                    return {
                        title: String(h.headline || orig.title || '').trim(),
                        source: orig.sourceLabel || 'صحافة مصر',
                        url: orig.url || '#',
                        tag: String(h.tag || 'مصر').trim(),
                    };
                }).filter(h => h.title);
                return { summary: String(res.summary).trim(), headlines, usedGemini: true };
            }
        } catch (e) {
            console.warn('[Egypt News Hour] fallback:', e);
        }
        return buildLocalEgyptNewsHour(items);
    }

    function renderEgyptLocalNews(bundle) {
        const body = document.getElementById('egypt-news-body');
        const stEl = document.getElementById('egypt-news-status');
        const pillsEl = document.getElementById('egypt-news-pills');
        const briefEl = document.getElementById('egypt-news-brief-box');
        if (!body || !bundle) return;

        const items = Array.isArray(bundle.items) ? bundle.items : [];
        const ahramCnt = items.filter(x => x.sourceKey === 'ahram').length;
        const akhbarCnt = items.filter(x => x.sourceKey === 'akhbar').length;
        const otherCnt = items.length - ahramCnt - akhbarCnt;

        if (pillsEl) {
            pillsEl.hidden = !items.length;
            const mk = (k, lbl, cnt) => `<button type="button" class="np-pill ${_egyptNewsFilter === k ? 'is-on' : ''}" onclick="setEgyptNewsFilter('${k}')">${lbl} <small>${cnt}</small></button>`;
            pillsEl.innerHTML = [
                mk('all', 'كل الأخبار', items.length),
                ahramCnt ? mk('ahram', 'بوابة الأهرام', ahramCnt) : '',
                akhbarCnt ? mk('akhbar', 'أخبار اليوم', akhbarCnt) : '',
                otherCnt ? mk('other', 'مصادر مصرية أخرى', otherCnt) : '',
            ].filter(Boolean).join('');
        }

        const shown = _egyptNewsFilter === 'all' ? items : items.filter(x => x.sourceKey === _egyptNewsFilter);
        if (stEl) {
            const ts = bundle.generatedAt ? new Date(bundle.generatedAt).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : '';
            stEl.innerHTML = `<b>${shown.length} خبر</b> من الصحافة المصرية${ts ? ` &middot; آخر تحديث ${ts}` : ''}`;
        }

        if (briefEl) {
            const nh = bundle.newsHour;
            const summaryText = (nh && nh.summary) || bundle.brief;
            const hlList = (nh && Array.isArray(nh.headlines) && nh.headlines.length)
                ? `<ul style="margin:8px 0 0;padding:0;list-style:none;display:grid;gap:6px">${nh.headlines.map(h => `
                    <li style="display:flex;flex-wrap:wrap;align-items:baseline;gap:6px">
                        <span class="np-tag is-hot">${escapeHtml(h.tag || 'مصر')}</span>
                        <a href="${escapeHtml(h.url || '#')}" target="_blank" rel="noopener noreferrer" style="font-weight:700;text-decoration:none">${escapeHtml(h.title)}</a>
                        <span style="font-size:.75rem;color:var(--np-ink-3)">(${escapeHtml(h.source || '')})</span>
                    </li>`).join('')}</ul>`
                : '';
            if (summaryText || hlList) {
                briefEl.hidden = false;
                briefEl.innerHTML = `<div class="np-brief" style="border-left:0;border-right:4px solid var(--np-ink)"><b>نشرة أخبار الساعة &mdash;</b> ${escapeHtml(summaryText || '')}${hlList}</div>`;
            } else {
                briefEl.hidden = true;
            }
        }

        if (!shown.length) {
            body.innerHTML = '<div class="np-empty">لا توجد أخبار في هذا التصنيف حالياً.</div>';
            return;
        }
        body.innerHTML = `<div class="np-ar-cols">${shown.map((it, idx) => `
            <article class="np-item">
                <div class="np-topic">${escapeHtml(it.sourceLabel)}</div>
                <a class="np-hl" href="${escapeHtml(it.url || '#')}" target="_blank" rel="noopener noreferrer">${escapeHtml(it.title)}</a>
                ${it.date ? `<div class="np-meta">${escapeHtml(it.date)}</div>` : ''}
                ${idx < 6 && it.snippet ? `<p>${escapeHtml(it.snippet)}</p>` : ''}
            </article>`).join('')}</div>`;
    }

    window.generateEgyptNewsBrief = async function () {
        const apiKey = (localStorage.getItem('gemini_api_key') || '').trim();
        if (!apiKey || typeof callGeminiJson !== 'function') {
            showPortalToast('أضف مفتاح Gemini API في Settings لتفعيل الملخص الذكي.', 'warn');
            return;
        }
        let cached = null;
        try { cached = JSON.parse(localStorage.getItem(EGYPT_NEWS_CACHE_KEY) || 'null'); } catch (e) { }
        if (!cached || !cached.items?.length) { showPortalToast('حدّث أخبار مصر أولاً.', 'warn'); return; }
        const btn = document.getElementById('egypt-news-brief-btn');
        if (btn) { btn.disabled = true; btn.textContent = 'جارٍ التلخيص…'; }
        try {
            const payload = cached.items.slice(0, 18).map(x => `${x.sourceLabel}: ${x.title}`);
            const prompt = `لخّص أهم التطورات المصرية المحلية والعامة في 3 جمل عربية صحفية واضحة ومكثفة اعتماداً فقط على هذه العناوين:\n${payload.join('\n')}\nأرجع JSON فقط: {"brief": "..."}`;
            const res = await callGeminiJson(apiKey, prompt, _stickyWorkingFlashModel || 'gemini-3.8-flash', null, { timeoutMs: 25000, maxOutputTokens: 1024 });
            if (res && res.brief) {
                cached.brief = String(res.brief).trim();
                try { localStorage.setItem(EGYPT_NEWS_CACHE_KEY, JSON.stringify(cached)); } catch (e) { }
                renderEgyptLocalNews(cached);
                showPortalToast('تم إنشاء موجز أخبار مصر');
            }
        } catch (err) {
            showPortalToast(`تعذر إنشاء الملخص: ${err.message}`, 'error');
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = 'ملخص الذكاء'; }
        }
    };

    // =========================================================================
    // MULTI-SOURCE TO-DO ENGINE (Inbox + Remember + Scratchpad + Manual)
    // Dynamic Life-Importance Ranking + AI Consolidation / Merging
    // =========================================================================
    function computeTaskLifeScore(task) {
        if (!task) return { score: 0, pillar: 'General' };
        if (typeof task.ai_life_score === 'number' && task.ai_life_score > 0 && task.life_pillar) {
            return { score: task.ai_life_score, pillar: task.life_pillar };
        }
        const txt = `${task.text || task.title || ''} ${task.context || ''}`.toLowerCase();
        let score = 42;
        let pillar = 'Admin & Logistics';

        // 1. Health, family & human well-being (highest human-life value)
        if (/\b(health|doctor|dentist|clinic|hospital|medical|medicine|prescription|family|mom|dad|mother|father|wife|kid|child|children|sleep|exercise|gym|mental|wellness|therapy|visa|passport|rent|mortgage|insurance|tax|bill)\b/i.test(txt)) {
            score += 32;
            pillar = 'Health & Family';
        }
        // 2. Career, research, grants, teaching & students
        else if (/\b(nsf|nih|grant|manuscript|paper|submit|review|reviewer|twu|university|dean|provost|chair|student|thesis|dissertation|grade|grading|syllabus|canvas|lab|protgram|xlpm|research|proposal|collaborat)\b/i.test(txt)) {
            score += 22;
            pillar = 'Career & Research';
        }
        // 3. Growth, creativity & fulfillment
        else if (/\b(learn|course|book|read|write|build|create|design|plan|travel|trip|volunteer|community|mentor|talk|keynote|workshop|fellowship|award)\b/i.test(txt)) {
            score += 16;
            pillar = 'Growth & Fulfillment';
        }

        // 4. Priority & deadline urgency
        if (task.priority === 'milestone') { score += 20; if (pillar === 'Admin & Logistics') pillar = 'Career & Research'; }
        else if (task.priority === 'high') { score += 16; }

        if (task.due && /^\d{4}-\d{2}-\d{2}$/.test(String(task.due))) {
            const d = new Date(task.due + 'T00:00:00');
            if (!Number.isNaN(d.getTime())) {
                const today = new Date(); today.setHours(0, 0, 0, 0);
                const days = Math.round((d - today) / 86400000);
                if (days < 0) { score += 30; pillar = 'Urgent Deadline'; }
                else if (days === 0) { score += 26; pillar = 'Urgent Deadline'; }
                else if (days <= 2) { score += 20; if (pillar === 'Admin & Logistics') pillar = 'Urgent Deadline'; }
                else if (days <= 7) score += 12;
                else if (days <= 14) score += 5;
            }
        }

        // 5. Source weighting: direct human requests & scratchpad commitments > passive link visits
        if (task.source === 'manual' || !task.source) score += 8;
        else if (task.source === 'scratchpad') score += 7;
        else if (task.source === 'inbox') score += 6;
        else if (task.source === 'remember') {
            score -= 10;
            if (pillar === 'Admin & Logistics') pillar = 'Quick Review';
        }

        return { score: Math.max(1, Math.min(100, Math.round(score))), pillar };
    }

    function getSortedTasksByLifeImportance(tasks) {
        const active = [];
        const done = [];
        (tasks || []).forEach(t => {
            const meta = computeTaskLifeScore(t);
            const enriched = { ...t, _lifeScore: meta.score, _lifePillar: meta.pillar };
            if (t.done) done.push(enriched);
            else active.push(enriched);
        });
        active.sort((a, b) => (b._lifeScore - a._lifeScore) || String(a.due || '9999').localeCompare(String(b.due || '9999')));
        return { active, done };
    }

    window.extractRememberToTodos = function (showToast = true) {
        const remIds = getRememberedIds();
        const allBms = getAllBookmarks();
        const tasks = getStoredTasks().slice();
        let added = 0;

        remIds.forEach((bmId, idx) => {
            const bm = allBms.find(b => b.id === bmId);
            if (!bm) return;
            const title = `Visit & review: ${bm.name}`;
            const exists = tasks.find(t =>
                (t.source === 'remember' && String(t.remember_id) === String(bmId)) ||
                (t.permalink && bm.url && t.permalink === bm.url) ||
                findMatchingTask([t], title)
            );
            if (exists || isInboxTaskDismissed(title)) return;
            const id = Date.now() + idx + 100;
            tasks.unshift({
                id,
                task_id: `rem-task-${id}`,
                text: title,
                priority: 'normal',
                done: false,
                source: 'remember',
                remember_id: bmId,
                permalink: bm.url || '',
                context: bm.domain || bm.subfolder || 'Save for Later',
                created_at: new Date().toISOString(),
            });
            added++;
        });

        saveTasks(tasks);
        if (showToast) {
            showPortalToast(added ? `Added ${added} Save for Later link${added === 1 ? '' : 's'} to your to-do list` : 'All Save for Later links are already synced to your to-do list', added ? 'success' : 'info');
        }
        return added;
    };

    function parseScratchpadTasksLocally(rawText) {
        const lines = String(rawText || '').replace(/\r/g, '').split('\n');
        const verbRe = /^(?:call|email|send|reply|respond|submit|review|finish|complete|schedule|book|buy|pay|register|rsvp|upload|prepare|draft|write|check|verify|update|fix|read|meet|talk|ask|remind|pick|clean|organize|renew|apply|sign|grade|print|backup|sync|test|deploy)\b/i;
        const out = [];
        const seen = new Set();
        lines.forEach(line => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.length < 5) return;
            if (/^-\s*\[[xX]\]/.test(trimmed)) return; // already checked markdown box
            let isTask = false;
            let clean = trimmed;
            let prio = 'normal';

            if (/^(?:[-*•]\s*)?\[\s*\]\s+/.test(trimmed)) {
                isTask = true;
                clean = trimmed.replace(/^(?:[-*•]\s*)?\[\s*\]\s+/, '');
            } else if (/^(?:todo|to-do|action|task|reminder|deadline)\s*[:\-–]\s*/i.test(trimmed)) {
                isTask = true;
                if (/^(?:deadline|urgent)\b/i.test(trimmed)) prio = 'high';
                clean = trimmed.replace(/^(?:todo|to-do|action|task|reminder|deadline)\s*[:\-–]\s*/i, '');
            } else {
                const noBullet = trimmed.replace(/^[-*•\d.)]+\s+/, '');
                if (verbRe.test(noBullet) && noBullet.length <= 180) {
                    isTask = true;
                    clean = noBullet;
                }
            }
            if (!isTask || clean.length < 4) return;
            clean = clean.charAt(0).toUpperCase() + clean.slice(1);
            const key = inboxTaskKey(clean);
            if (!key || seen.has(key)) return;
            seen.add(key);
            const due = parseLooseInboxDate(clean);
            if (/\b(urgent|asap|today|important|critical|!+)\b/i.test(clean)) prio = 'high';
            out.push({ task: clean.slice(0, 200), due, priority: prio });
        });
        return out.slice(0, 25);
    }

    window.extractScratchpadToTodos = async function (showToast = true, singleEntryId = null) {
        const db = getScratchesDb().slice().sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
        const hasSingleId = singleEntryId !== null && singleEntryId !== undefined;
        const targetEntry = hasSingleId ? db.find(e => e.id === singleEntryId) : null;

        let raw = '';
        if (hasSingleId) {
            if (targetEntry) {
                raw = [targetEntry.title ? `# ${targetEntry.title}` : '', targetEntry.content || ''].filter(Boolean).join('\n').trim();
            }
        } else {
            const normChunk = (t, c) => `${String(t || '').trim().toLowerCase()}||${String(c || '').trim().toLowerCase()}`;
            const seenChunks = new Set();
            const chunks = [];
            db.forEach(e => {
                const t = String(e.title || '').trim();
                const c = String(e.content || '').trim();
                if (!t && !c) return;
                const k = normChunk(t, c);
                if (seenChunks.has(k)) return;
                seenChunks.add(k);
                chunks.push(t && c ? `## ${t}\n${c}` : (t ? `## ${t}` : c));
            });
            try {
                const quickNotes = (typeof getBulletinNotes === 'function' ? getBulletinNotes() : []).slice().sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
                quickNotes.forEach(n => {
                    const t = String(n.title || '').trim();
                    const b = String(n.body || '').trim();
                    if (!t && !b) return;
                    const k = normChunk(t, b);
                    if (seenChunks.has(k)) return;
                    seenChunks.add(k);
                    chunks.push(t && b ? `## ${t}\n${b}` : (t ? `## ${t}` : b));
                });
            } catch (e) { }
            raw = chunks.join('\n\n---\n\n').trim();
        }

        if (!raw) {
            if (showToast) {
                showPortalToast(
                    hasSingleId
                        ? 'This persistent sticky note is empty.'
                        : 'Your Persistent Bulletin Board is empty — save Post-it notes from Home or pin notes here first.',
                    'warn'
                );
            }
            return 0;
        }

        const extractBtn = document.getElementById('studio-scratchpad-extract-todos-btn');
        const origBtnHtml = extractBtn ? extractBtn.innerHTML : '';
        if (extractBtn) {
            extractBtn.disabled = true;
            extractBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> <span>Extracting...</span>';
        }

        let extracted = [];
        try {
            const apiKey = (localStorage.getItem('gemini_api_key') || '').trim();
            if (apiKey && typeof callGeminiJson === 'function') {
                try {
                    const todayIso = toIsoDateLocal(new Date());
                    const prompt = `Today is ${todayIso}. Extract all actionable TO-DO items from these persistent sticky notes.
Each item should start with an imperative verb, preserve any specific names/dates, and not invent things not in the notes.
Return ONLY JSON: {"action_items":[{"task":"...","due":"YYYY-MM-DD or empty","priority":"high|normal|milestone","context":"2-4 word topic"}]}\n\nPERSISTENT STICKY NOTES:\n${raw.slice(0, 8000)}`;
                    const res = await callGeminiJson(apiKey, prompt, _stickyWorkingFlashModel || 'gemini-3.8-flash', null, { timeoutMs: 25000, maxOutputTokens: 4096 });
                    if (Array.isArray(res?.action_items)) {
                        extracted = res.action_items.map(a => ({
                            task: String(a.task || '').trim().slice(0, 200),
                            due: normalizeInboxDueDate(a.due),
                            priority: ['high', 'milestone'].includes(String(a.priority || '').toLowerCase()) ? String(a.priority).toLowerCase() : 'normal',
                            context: String(a.context || (targetEntry && targetEntry.title ? targetEntry.title.slice(0, 40) : 'Persistent Notes')).trim().slice(0, 40),
                        })).filter(a => a.task.length >= 4);
                    }
                } catch (e) {
                    console.warn('[Persistent Sticky Notes To-Dos] Gemini fallback:', e);
                }
            }
            if (!extracted.length) extracted = parseScratchpadTasksLocally(raw);

            const tasks = getStoredTasks().slice();
            let added = 0;
            const defaultCtx = (targetEntry && targetEntry.title) ? targetEntry.title.slice(0, 40) : 'Persistent Notes';
            extracted.forEach((it, idx) => {
                if (findMatchingTask(tasks, it.task) || isInboxTaskDismissed(it.task)) return;
                const id = Date.now() + idx + 300;
                tasks.unshift({
                    id,
                    task_id: `scratch-task-${id}`,
                    text: it.task,
                    priority: it.priority || 'normal',
                    done: false,
                    source: 'scratchpad',
                    due: it.due || '',
                    context: it.context || defaultCtx,
                    created_at: new Date().toISOString(),
                });
                added++;
            });
            saveTasks(tasks);
            if (showToast) {
                const targetDesc = targetEntry ? `"${targetEntry.title || 'sticky note'}"` : 'your persistent bulletin board';
                showPortalToast(
                    added
                        ? `Extracted ${added} to-do${added === 1 ? '' : 's'} from ${targetDesc}`
                        : `No new to-dos found in ${targetDesc} (or already synced)`,
                    added ? 'success' : 'info'
                );
            }
            return added;
        } finally {
            if (extractBtn) {
                extractBtn.disabled = false;
                extractBtn.innerHTML = origBtnHtml;
            }
        }
    };

    window.syncAllTodoSources = async function (withAiMerge = false) {
        const remAdded = extractRememberToTodos(false);
        const scrAdded = await extractScratchpadToTodos(false);
        const bundle = getCachedInboxBundle();
        let inbAdded = 0;
        if (bundle && Array.isArray(bundle.actionItems)) {
            const res = mergeInboxActionItemsIntoTasks(bundle.actionItems, new Map((bundle.emailSummaries || []).map(s => [s.uid, s])));
            inbAdded = res.added;
        }
        if (withAiMerge) {
            await consolidateAndRankAllTodosWithAI();
        } else {
            renderTasks();
            showPortalToast(`Synced sources (+${remAdded} Remember, +${scrAdded} Scratchpad, +${inbAdded} Inbox) & ranked by life importance`);
        }
    };

    function localConsolidateAllTasks(tasks) {
        const active = tasks.filter(t => !t.done);
        const done = tasks.filter(t => t.done);
        const kept = [];
        let mergedCount = 0;
        for (const t of active) {
            const dup = kept.find(k => inboxTaskSimilarity(k.text || k.title, t.text || t.title) >= 0.78);
            if (dup) {
                mergedCount++;
                if (!dup.due && t.due) dup.due = t.due;
                if (!dup.permalink && t.permalink) dup.permalink = t.permalink;
                if (t.priority === 'milestone') dup.priority = 'milestone';
                else if (t.priority === 'high' && dup.priority === 'normal') dup.priority = 'high';
                const srcs = new Set([dup.source || 'manual', t.source || 'manual', ...(dup.merged_sources || [])]);
                dup.merged_sources = Array.from(srcs);
            } else {
                kept.push({ ...t });
            }
        }
        return { tasks: [...kept, ...done], mergedCount };
    }

    window.consolidateAndRankAllTodosWithAI = async function () {
        const all = getStoredTasks().slice();
        const active = all.filter(t => !t.done);
        const done = all.filter(t => t.done);
        if (active.length < 2) {
            showPortalToast('Need at least 2 active tasks to merge & rank.', 'info');
            return;
        }
        const mergeBtns = Array.from(document.querySelectorAll('[data-ai-merge-btn], #agenda-ai-merge-btn'));
        mergeBtns.forEach(b => {
            b.disabled = true;
            b.dataset.prevHtml = b.innerHTML;
            b.textContent = 'Merging & Ranking\u2026';
        });
        const apiKey = (localStorage.getItem('gemini_api_key') || '').trim();
        try {
            if (!apiKey || typeof callGeminiJson !== 'function') {
                const loc = localConsolidateAllTasks(all);
                saveTasks(loc.tasks);
                showPortalToast(`Merged ${loc.mergedCount} duplicate task(s) & ranked by life importance (local)`);
                return;
            }
            const todayIso = toIsoDateLocal(new Date());
            const payload = active.map((t, i) => ({
                idx: i,
                text: t.text || t.title,
                source: t.source || 'manual',
                priority: t.priority || 'normal',
                due: t.due || '',
                context: t.context || '',
            }));
            const prompt = `You are a thoughtful life-and-executive coach for Dr. Islam Akef Ebeid. Today is ${todayIso}.
Review his active to-do list from all sources (manual, email inbox, Save-for-Later links, scratchpad):
1. MERGE ONLY TRUE DUPLICATES — items that refer to the exact same specific action, deliverable, link, or email thread (for example, the same task synced from both Inbox and Scratchpad). NEVER merge distinct tasks just because they share a broad topic, category, person, or project; when in doubt, keep tasks separate. List merged indices in "from_indices".
2. RANK every resulting task by importance to a human's life (1-100 "life_score") with the goal of making his life easier, healthier, calmer, and more fulfilling:
   - 85-100: Health, family, well-being, critical deadlines, high-stakes commitments to people.
   - 65-84: Meaningful career/research/teaching progress, grants, creative & fulfilling work.
   - 40-64: Routine logistics, errands, standard emails.
   - 15-39: Passive "visit/read link later" items (unless urgent).
3. Assign "life_pillar": one of "Health & Family", "Urgent Deadline", "Career & Research", "Growth & Fulfillment", "Admin & Logistics", "Quick Review".

Return ONLY JSON:
{"tasks":[{"text":"Clear imperative task","from_indices":[0],"priority":"high|milestone|normal","due":"YYYY-MM-DD or empty","life_score":88,"life_pillar":"Career & Research"}]}

ACTIVE TASKS:
${JSON.stringify(payload)}`;
            const res = await callGeminiJson(apiKey, prompt, _stickyWorkingFlashModel || 'gemini-3.8-flash', null, { timeoutMs: 35000, maxOutputTokens: 8192 });
            if (Array.isArray(res?.tasks) && res.tasks.length) {
                const tasksAreSameAction = (a, b) => {
                    if (!a || !b) return false;
                    if (a.permalink && b.permalink && a.permalink === b.permalink) return true;
                    if (a.email_subject && b.email_subject && a.email_subject.trim().toLowerCase() === b.email_subject.trim().toLowerCase()) return true;
                    return inboxTaskSimilarity(a.text || a.title, b.text || b.title) >= 0.35;
                };
                const usedIndices = new Set();
                const consolidated = [];
                res.tasks.forEach((rt, i) => {
                    const rawIndices = Array.isArray(rt.from_indices) ? rt.from_indices.map(Number).filter(n => n >= 0 && n < active.length && !usedIndices.has(n)) : [];
                    const origs = rawIndices.map(n => ({ idx: n, task: active[n] })).filter(x => x.task);
                    if (!origs.length) return;
                    const primaryEntry = origs[0];
                    const compatible = [primaryEntry];
                    const splitOut = [];
                    origs.slice(1).forEach(entry => {
                        if (tasksAreSameAction(primaryEntry.task, entry.task)) compatible.push(entry);
                        else splitOut.push(entry);
                    });
                    compatible.forEach(x => usedIndices.add(x.idx));
                    const compatTasks = compatible.map(x => x.task);
                    const primary = compatTasks[0];
                    const mergedSources = Array.from(new Set(compatTasks.flatMap(o => [o.source || 'manual', ...(o.merged_sources || [])])));
                    consolidated.push({
                        id: primary.id || (Date.now() + i),
                        task_id: primary.task_id || `merged-task-${Date.now() + i}`,
                        text: String(rt.text || primary.text || '').trim().slice(0, 220),
                        priority: ['high', 'milestone', 'normal'].includes(String(rt.priority || '').toLowerCase()) ? String(rt.priority).toLowerCase() : (primary.priority || 'normal'),
                        due: normalizeInboxDueDate(rt.due) || primary.due || '',
                        done: false,
                        source: primary.source || (mergedSources[0] || 'manual'),
                        merged_sources: mergedSources.length > 1 ? mergedSources : undefined,
                        permalink: compatTasks.map(o => o.permalink).find(Boolean) || '',
                        sender: compatTasks.map(o => o.sender).find(Boolean) || '',
                        email_subject: compatTasks.map(o => o.email_subject).find(Boolean) || '',
                        context: primary.context || '',
                        ai_life_score: Math.max(1, Math.min(100, Number(rt.life_score) || 50)),
                        life_pillar: String(rt.life_pillar || '').trim().slice(0, 32),
                        created_at: primary.created_at || new Date().toISOString(),
                    });
                    splitOut.forEach(entry => {
                        usedIndices.add(entry.idx);
                        const o = entry.task;
                        consolidated.push({
                            ...o,
                            ai_life_score: o.ai_life_score || Math.max(1, Math.min(100, Number(rt.life_score) || 50)),
                            life_pillar: o.life_pillar || String(rt.life_pillar || '').trim().slice(0, 32),
                        });
                    });
                });
                // Never silently drop any active task omitted by the AI
                active.forEach((t, idx) => {
                    if (!usedIndices.has(idx)) consolidated.push({ ...t });
                });
                const cleanConsolidated = consolidated.filter(t => t.text || t.title);
                const mergedDiff = Math.max(0, active.length - cleanConsolidated.length);
                saveTasks([...cleanConsolidated, ...done]);
                showPortalToast(`AI consolidated ${active.length} tasks into ${cleanConsolidated.length} (${mergedDiff} merged) & ranked by life importance`);
                return;
            }
        } catch (err) {
            console.warn('[AI Merge & Rank] fallback:', err);
            const loc = localConsolidateAllTasks(all);
            saveTasks(loc.tasks);
            showPortalToast(`Merged ${loc.mergedCount} similar task(s) locally & ranked by life importance`, 'info');
        } finally {
            mergeBtns.forEach(b => {
                b.disabled = false;
                if (b.dataset.prevHtml !== undefined) {
                    b.innerHTML = b.dataset.prevHtml;
                    delete b.dataset.prevHtml;
                } else {
                    b.textContent = '2. AI Deduplicate & Rank';
                }
            });
        }
    };

    // ---- Agenda: a live mirror of the Scratchpad Studio task list -----------------
    function npDueChip(due) {
        if (!due || !/^\d{4}-\d{2}-\d{2}$/.test(String(due))) return '';
        const d = new Date(due + 'T00:00:00');
        if (Number.isNaN(d.getTime())) return '';
        const today = new Date(); today.setHours(0, 0, 0, 0);
        const days = Math.round((d - today) / 86400000);
        const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        if (days < 0) return `<span class="np-chip hot">Overdue &middot; ${label}</span>`;
        if (days === 0) return '<span class="np-chip hot">Due today</span>';
        if (days <= 2) return `<span class="np-chip warn">${days === 1 ? 'Due tomorrow' : `Due ${label}`}</span>`;
        return `<span class="np-chip">Due ${label}</span>`;
    }

    // ---- Manual Task Merge (shared across Morning News Agenda & Scratchpad Hub) ----
    let _taskMergeMode = false;
    const _taskMergeSelectedIds = new Set();

    function updateTaskMergeButtons() {
        const count = _taskMergeSelectedIds.size;
        document.querySelectorAll('[data-task-merge-toggle]').forEach(btn => {
            btn.classList.toggle('is-on', _taskMergeMode);
            btn.textContent = _taskMergeMode ? 'Cancel Merge' : 'Merge Tasks';
        });
        document.querySelectorAll('[data-task-merge-confirm]').forEach(btn => {
            const show = _taskMergeMode && count >= 2;
            btn.classList.toggle('hidden', !show);
            btn.textContent = `Merge Selected (${count})`;
        });
    }

    window.toggleTaskMergeMode = function () {
        _taskMergeMode = !_taskMergeMode;
        if (!_taskMergeMode) _taskMergeSelectedIds.clear();
        updateTaskMergeButtons();
        renderTasks();
    };

    window.toggleTaskForMerge = function (id) {
        const key = String(id);
        if (_taskMergeSelectedIds.has(key)) _taskMergeSelectedIds.delete(key);
        else _taskMergeSelectedIds.add(key);
        updateTaskMergeButtons();
        renderTasks();
    };

    window.mergeSelectedTasks = function () {
        if (_taskMergeSelectedIds.size < 2) {
            showPortalToast('Select at least 2 active tasks to merge.', 'info');
            return;
        }
        const all = getStoredTasks().slice();
        const selected = all.filter(t => _taskMergeSelectedIds.has(String(t.id)));
        if (selected.length < 2) return;

        const defaultTitle = selected[0].text || selected[0].title || '';
        const chosenTitle = window.prompt(
            `Merge ${selected.length} tasks into one.\nEdit the merged task title:`,
            defaultTitle
        );
        if (chosenTitle === null) return; // cancelled
        const finalTitle = chosenTitle.trim() || defaultTitle;

        const prioRank = { normal: 1, high: 2, milestone: 3 };
        let bestPrio = 'normal';
        let earliestDue = '';
        let permalink = '';
        const srcSet = new Set();
        selected.forEach(t => {
            const p = String(t.priority || 'normal').toLowerCase();
            if ((prioRank[p] || 1) > (prioRank[bestPrio] || 1)) bestPrio = p;
            if (t.due && /^\d{4}-\d{2}-\d{2}$/.test(String(t.due))) {
                if (!earliestDue || String(t.due) < earliestDue) earliestDue = String(t.due);
            }
            if (!permalink && t.permalink) permalink = t.permalink;
            srcSet.add(t.source || 'manual');
            if (Array.isArray(t.merged_sources)) t.merged_sources.forEach(s => srcSet.add(s));
        });

        const primary = selected[0];
        const mergedTask = {
            ...primary,
            text: finalTitle.slice(0, 240),
            priority: bestPrio,
            due: earliestDue || primary.due || '',
            permalink: permalink || primary.permalink || '',
            merged_sources: srcSet.size > 1 ? Array.from(srcSet) : primary.merged_sources,
            done: false,
        };

        const mergedIds = new Set(selected.map(t => String(t.id)));
        const remaining = all.filter(t => !mergedIds.has(String(t.id)));
        remaining.unshift(mergedTask);

        _taskMergeMode = false;
        _taskMergeSelectedIds.clear();
        updateTaskMergeButtons();
        saveTasks(remaining);
        showPortalToast(`Merged ${selected.length} tasks into "${finalTitle.slice(0, 50)}" (synced with Hub).`);
    };

    function npTaskRow(t) {
        const id = escapeHtml(String(t.id));
        const inbox = t.source === 'inbox';
        const rem = t.source === 'remember';
        const scr = t.source === 'scratchpad';
        const isMergeSel = _taskMergeMode && !t.done && _taskMergeSelectedIds.has(id);
        const mergeBtn = (_taskMergeMode && !t.done)
            ? `<button type="button" class="np-btn ${isMergeSel ? 'is-on' : ''}" style="padding:2px 6px;font-size:.62rem" onclick="toggleTaskForMerge('${id}')">${isMergeSel ? 'Selected' : 'Select'}</button>`
            : '';
        const subj = inbox ? `From ${t.sender || t.inbox || 'email'}${t.email_subject ? ` \u2014 ${t.email_subject}` : ''}` : (t.context || '');
        const chips = [
            !t.done && t._lifePillar ? `<span class="np-chip" title="Dynamic life-importance score: ${t._lifeScore}/100">${escapeHtml(t._lifePillar)} &middot; ${t._lifeScore}</span>` : '',
            t.done ? '' : npDueChip(t.due),
            t.priority === 'high' ? '<span class="np-chip hot">High</span>' : '',
            t.priority === 'milestone' ? '<span class="np-chip warn">Milestone</span>' : '',
            inbox ? (t.permalink ? `<a class="np-chip" href="${escapeHtml(t.permalink)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(subj)}">Inbox &#8599;</a>` : `<span class="np-chip" title="${escapeHtml(subj)}">Inbox</span>`) : '',
            rem ? (t.permalink ? `<a class="np-chip" href="${escapeHtml(t.permalink)}" target="_blank" rel="noopener noreferrer">Remember &#8599;</a>` : '<span class="np-chip">Remember</span>') : '',
            scr ? '<span class="np-chip">Scratchpad</span>' : '',
            t.context && !rem ? `<span class="np-chip">${escapeHtml(t.context)}</span>` : '',
        ].filter(Boolean).join('');
        return `
            <div class="np-task ${t.done ? 'is-done' : ''}"${isMergeSel ? ' style="outline:1px solid var(--np-accent);background:rgba(245,158,11,.08)"' : ''}>
                ${mergeBtn}
                <input type="checkbox" ${t.done ? 'checked' : ''} onchange="toggleTask('${id}')" aria-label="Mark done">
                <div class="np-task-body">
                    <div class="np-task-text">${escapeHtml(t.text || t.title || '')}</div>
                    ${chips ? `<div class="np-task-meta">${chips}</div>` : ''}
                </div>
                <button type="button" class="np-x" onclick="deleteTask('${id}')" title="Remove task">&#10005;</button>
            </div>`;
    }

    let _morningAgendaView = 'brief';

    window.setMorningAgendaView = function (mode) {
        _morningAgendaView = (mode === 'checklist') ? 'checklist' : 'brief';
        try { renderNewsAgenda(getStoredTasks()); } catch (e) { }
    };

    window.completeAgendaBriefItem = function (encodedIds) {
        const ids = new Set(String(encodedIds || '').split(',').map(s => s.trim()).filter(Boolean));
        if (!ids.size) return;
        const tasks = getStoredTasks().slice();
        let changed = 0;
        const updated = tasks.map((t) => {
            const matchId = ids.has(String(t.id)) || (t.task_id && ids.has(String(t.task_id)));
            if (matchId && !t.done) {
                changed++;
                return { ...t, done: true };
            }
            return t;
        });
        if (changed > 0) {
            saveTasks(updated);
            if (typeof showPortalToast === 'function') {
                showPortalToast(`Completed ${changed} task${changed === 1 ? '' : 's'} from Today's Agenda.`);
            }
        }
    };

    function renderMorningAgendaBrief(tasks) {
        const briefEl = document.getElementById('news-agenda-brief-body');
        const listEl = document.getElementById('news-agenda-list');
        const btnBrief = document.getElementById('agenda-view-brief');
        const btnCheck = document.getElementById('agenda-view-checklist');
        const btnMerge = document.getElementById('agenda-merge-toggle');
        if (!briefEl) return;

        const mn = getConsolidatedMorningNews();
        const agendaRaw = (mn && Array.isArray(mn.agenda)) ? mn.agenda : [];
        const hasBrief = agendaRaw.length > 0;
        const useBrief = hasBrief && _morningAgendaView === 'brief';

        if (btnBrief) btnBrief.classList.toggle('is-on', useBrief);
        if (btnCheck) btnCheck.classList.toggle('is-on', !useBrief);
        if (btnMerge) btnMerge.classList.toggle('hidden', useBrief);
        briefEl.classList.toggle('hidden', !useBrief);
        if (listEl) listEl.classList.toggle('hidden', useBrief);
        if (!useBrief) return;

        const allTasks = Array.isArray(tasks) ? tasks : [];
        const activeById = new Map();
        const activeByTaskId = new Map();
        allTasks.forEach((t) => {
            if (!t.done) {
                activeById.set(String(t.id), t);
                if (t.task_id) activeByTaskId.set(String(t.task_id), t);
            }
        });

        const coveredActiveIds = new Set();
        const liveCards = [];
        let hiddenDoneCount = 0;

        agendaRaw.forEach((card) => {
            const srcIds = Array.isArray(card.source_task_ids) ? card.source_task_ids.map(String) : [];
            const matchingActive = [];
            srcIds.forEach((sid) => {
                const hit = activeByTaskId.get(sid) || activeById.get(sid);
                if (hit && !matchingActive.includes(hit)) {
                    matchingActive.push(hit);
                    coveredActiveIds.add(String(hit.id));
                }
            });
            if (srcIds.length > 0 && matchingActive.length === 0) {
                hiddenDoneCount++;
                return;
            }
            liveCards.push({
                ...card,
                _activeIds: matchingActive.length ? matchingActive.map(t => String(t.task_id || t.id)) : srcIds,
                _activeCount: matchingActive.length || Number(card.merged_count || 1),
            });
        });

        // Surface any newly added active tasks created after the last brief run
        allTasks.forEach((t) => {
            if (t.done || coveredActiveIds.has(String(t.id))) return;
            const rawTxt = String(t.text || t.title || '').trim();
            if (!rawTxt) return;
            const inboxMatch = rawTxt.match(/\[Inbox:\s*(https?:\/\/[^\s\]]+)\]/i);
            const cleanTxt = rawTxt.replace(/\s*\[Inbox:\s*[^\]]*\]/ig, '').trim();
            const refs = inboxMatch ? [{ label: 'Gmail Thread', url: inboxMatch[1], kind: 'inbox' }] : [];
            liveCards.push({
                subtitle: 'Newly Added Tasks',
                headline: cleanTxt.slice(0, 110),
                priority: t.priority || 'normal',
                deadline: t.due || '',
                comprehensive_summary: cleanTxt,
                action_steps: ['Complete this newly added task, or re-run build_morning_news.py --build-agenda-only to expand it with web research.'],
                web_context: '',
                reference_links: refs,
                source_task_ids: [String(t.task_id || t.id)],
                merged_count: 1,
                _activeIds: [String(t.task_id || t.id)],
                _activeCount: 1,
            });
        });

        if (!liveCards.length) {
            briefEl.innerHTML = `<div class="np-empty">All agenda items are completed!${hiddenDoneCount ? ` (${hiddenDoneCount} resolved brief card${hiddenDoneCount === 1 ? '' : 's'}).` : ''}</div>`;
            return;
        }

        // Group strictly by canonical newspaper subtitle
        const groupMap = new Map();
        const groups = [];
        liveCards.forEach((c) => {
            const sub = String(c.subtitle || 'Civic Advocacy & Personal Logistics').trim();
            if (!groupMap.has(sub)) {
                const grp = { subtitle: sub, items: [] };
                groupMap.set(sub, grp);
                groups.push(grp);
            }
            groupMap.get(sub).items.push(c);
        });

        let activeSub = _morningTopicFilters['news-agenda-brief-body'] || null;
        if (activeSub && !groupMap.has(activeSub)) {
            activeSub = null;
            _morningTopicFilters['news-agenda-brief-body'] = null;
        }
        const visibleGroups = activeSub ? groups.filter(g => g.subtitle === activeSub) : groups;

        const ordered = [];
        visibleGroups.forEach((grp) => {
            grp.items.forEach((it) => ordered.push({ item: it, subtitle: grp.subtitle }));
        });

        const w = window.innerWidth || 1280;
        const maxCols = w < 640 ? 1 : (w < 1024 ? 2 : 3);
        const colsCount = Math.max(1, Math.min(maxCols, ordered.length));
        const availW = briefEl.clientWidth || (briefEl.parentElement ? briefEl.parentElement.clientWidth : 900) || 900;
        const colWidthPx = Math.max(220, Math.floor((availW - (colsCount - 1) * 24) / colsCount));

        const cardHtml = (c) => {
            const chips = [
                c.priority === 'high' ? '<span class="np-chip hot">High</span>' : '',
                c.priority === 'milestone' ? '<span class="np-chip warn">Milestone</span>' : '',
                c.deadline ? `<span class="np-chip">${escapeHtml(c.deadline)}</span>` : '',
                Number(c.merged_count || 1) > 1 ? `<span class="np-agenda-badge">Consolidated &times;${Number(c.merged_count)}</span>` : '',
            ].filter(Boolean).join('');
            const steps = Array.isArray(c.action_steps) ? c.action_steps.filter(Boolean) : [];
            const refs = Array.isArray(c.reference_links) ? c.reference_links.filter(r => r && r.url) : [];
            const idsAttr = escapeHtml((c._activeIds || []).join(','));
            return `
                <article class="np-item np-agenda-card">
                    <div class="np-agenda-card-top">
                        <div class="np-agenda-chips">${chips}</div>
                        <button type="button" class="np-agenda-done-btn" onclick="completeAgendaBriefItem('${idsAttr}')" title="Mark consolidated tasks completed">&#10003; Done</button>
                    </div>
                    <div class="np-agenda-hl">${escapeHtml(c.headline || '')}</div>
                    ${c.comprehensive_summary ? `<p class="np-agenda-summary">${escapeHtml(c.comprehensive_summary)}</p>` : ''}
                    ${steps.length ? `<ul class="np-agenda-steps">${steps.map(s => `<li>${escapeHtml(s)}</li>`).join('')}</ul>` : ''}
                    ${c.web_context ? `<div class="np-agenda-web"><strong>Web Context</strong>${escapeHtml(c.web_context)}</div>` : ''}
                    ${refs.length ? `<div class="np-agenda-refs">${refs.slice(0, 5).map(r => `<a class="np-agenda-ref${r.kind === 'inbox' ? ' is-inbox' : ''}" href="${escapeHtml(r.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(r.label || (r.kind === 'inbox' ? 'Gmail Thread' : 'Web'))} &#8599;</a>`).join('')}</div>` : ''}
                </article>`;
        };

        const htmls = ordered.map(e => cardHtml(e.item));
        const measured = measureItemsAtWidth(colWidthPx, htmls, false);
        const weights = measured.map((h, i) => h + ((i === 0 || ordered[i].subtitle !== ordered[i - 1].subtitle) ? 38 : 0));
        const ranges = partitionOrderedOptimal(weights, colsCount);

        briefEl.innerHTML = '';
        if (groups.length > 1) {
            const jb = document.createElement('div');
            jb.className = 'np-topic-jumpbar';
            jb.innerHTML =
                `<button type="button" class="np-topic-jump${!activeSub ? ' is-active' : ''}" data-ag-sub="__all__">All <span>(${liveCards.length})</span></button>` +
                groups.map(g => `<button type="button" class="np-topic-jump${activeSub === g.subtitle ? ' is-active' : ''}" data-ag-sub="${escapeHtml(g.subtitle)}">${escapeHtml(g.subtitle)} <span>(${g.items.length})</span></button>`).join('');
            jb.querySelectorAll('button.np-topic-jump').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const picked = btn.getAttribute('data-ag-sub') || '__all__';
                    _morningTopicFilters['news-agenda-brief-body'] = (picked === '__all__' || _morningTopicFilters['news-agenda-brief-body'] === picked) ? null : picked;
                    renderMorningAgendaBrief(getStoredTasks());
                });
            });
            briefEl.appendChild(jb);
        }

        const colsWrap = document.createElement('div');
        colsWrap.className = `np-flow-cols f-cols-${colsCount}`;
        briefEl.appendChild(colsWrap);
        const colsArr = [];
        const seenSubs = new Set();

        ranges.forEach(([start, end]) => {
            const colEl = document.createElement('div');
            colEl.className = 'np-flow-col';
            colsWrap.appendChild(colEl);
            colsArr.push(colEl);
            let prevSub = null;
            for (let idx = start; idx < end; idx++) {
                const { subtitle } = ordered[idx];
                if (subtitle !== prevSub) {
                    const isCont = seenSubs.has(subtitle);
                    seenSubs.add(subtitle);
                    const hd = document.createElement('div');
                    hd.className = 'np-inline-topic-head';
                    const subCnt = groupMap.get(subtitle).items.length;
                    hd.innerHTML = `<span class="np-inline-topic-title"><span>${escapeHtml(subtitle)}</span>${isCont ? '<span class="np-inline-topic-cont">&middot; cont.</span>' : ''}</span>${!isCont ? `<span class="np-inline-topic-count">${subCnt}</span>` : ''}`;
                    colEl.appendChild(hd);
                    prevSub = subtitle;
                }
                colEl.insertAdjacentHTML('beforeend', htmls[idx]);
            }
        });
        applyBottomFlushJustification(colsArr, 160);
    }

    function renderNewsAgenda(tasks) {
        const listEl = document.getElementById('news-agenda-list');
        if (!listEl) return;
        const all = Array.isArray(tasks) ? tasks : [];
        const { active, done } = getSortedTasksByLifeImportance(all);
        const inboxActive = active.filter(t => t.source === 'inbox').length;
        const mn = getConsolidatedMorningNews();
        const agendaLen = (mn && Array.isArray(mn.agenda)) ? mn.agenda.length : 0;
        const countEl = document.getElementById('news-agenda-count');
        if (countEl) {
            const briefBit = agendaLen ? ` &middot; <b>${agendaLen} consolidated brief cards</b>` : '';
            countEl.innerHTML = `<b>${active.length} open</b>${briefBit} &middot; ${done.length} completed${inboxActive ? ` &middot; ${inboxActive} from your inbox` : ''}`;
        }
        renderMorningAgendaBrief(all);
        if (!all.length) {
            listEl.innerHTML = '<div class="np-empty" style="column-span:all">Nothing on the agenda. Add a task above, or pull action items from your inbox.</div>';
            return;
        }
        listEl.innerHTML = active.map(npTaskRow).join('') +
            (done.length ? `<details class="np-done" style="column-span:all"><summary>Completed (${done.length})</summary><div class="np-agenda-cols">${done.slice(0, 30).map(npTaskRow).join('')}</div></details>` : '');
    }

    window.addNewsAgendaTask = function (event) {
        if (event) event.preventDefault();
        const input = document.getElementById('news-agenda-input');
        const sel = document.getElementById('news-agenda-priority');
        if (!input || !input.value.trim()) return;
        const tasks = getStoredTasks().slice();
        tasks.push({ id: Date.now(), text: input.value.trim(), priority: sel ? sel.value : 'normal', done: false });
        saveTasks(tasks);
        input.value = '';
    };

    // ---- Edition chrome ----------------------------------------------------------
    window.scrollToNewsSection = function (id) {
        const el = document.getElementById(id);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    function setNewsDate() {
        const el = document.getElementById('np-date');
        if (el) el.textContent = new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    }

    // ---- Consolidated Backend-Driven Morning News Renderer -----------------------
    const EVENTS_TOPIC_LABEL = 'Conferences, Events & Publishers News';

    function getConsolidatedMorningNews() {
        return (window.__PORTAL_DATABASE && window.__PORTAL_DATABASE.morning_news)
            || (window.__SITE_DATABASE && window.__SITE_DATABASE.morning_news)
            || null;
    }

    function parseNewsItemTimestamp(it) {
        let raw = String((it && it.published_at) || '').trim();
        if (raw) {
            // Handle truncated ISO timestamps like "2026-12-27T01:21:58."
            if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d*$/.test(raw)) {
                raw = raw.replace(/\.\d*$/, 'Z');
            } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw)) {
                raw = raw + ':00Z';
            } else if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
                raw = raw + 'T12:00:00Z';
            } else if (/^\d{4}$/.test(raw)) {
                raw = raw + '-01-01T00:00:00Z';
            }
            const ts = Date.parse(raw);
            if (!Number.isNaN(ts)) return ts;
        }
        const ed = String((it && it.edition_date) || '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(ed)) {
            const ts = Date.parse(ed + 'T00:00:00Z');
            if (!Number.isNaN(ts)) return ts;
        }
        return 0;
    }

    const _NP_SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    function formatNewsDisplayDate(it) {
        const ts = parseNewsItemTimestamp(it);
        if (ts > 0) {
            const d = new Date(ts);
            const dd = String(d.getUTCDate()).padStart(2, '0');
            return `${dd} ${_NP_SHORT_MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
        }
        return String((it && (it.published_at || it.edition_date)) || '').slice(0, 16);
    }

    function compareNewsByDateThenMatch(a, b) {
        const ta = parseNewsItemTimestamp(a);
        const tb = parseNewsItemTimestamp(b);
        const dayDiff = Math.floor(tb / 86400000) - Math.floor(ta / 86400000);
        if (dayDiff !== 0) return dayDiff;
        const relDiff = Number((b && b.relevance_score) || 0) - Number((a && a.relevance_score) || 0);
        if (relDiff !== 0) return relDiff;
        const titleA = String((a && a.title) || '').trim().toLowerCase();
        const titleB = String((b && b.title) || '').trim().toLowerCase();
        if (titleA < titleB) return -1;
        if (titleA > titleB) return 1;
        return Number((b && b.id) || 0) - Number((a && a.id) || 0);
    }

    function mnCardHtml(it, isRtl = false, opts = {}) {
        const rel = Number(it.relevance_score || 0);
        const cites = Number(it.cited_by_count || 0);
        const showSota = Boolean(opts.showSotaBadge && (it.is_sota || it.category === 'science_sota' || cites >= 25));
        const pubLabel = formatNewsDisplayDate(it);
        const metaBits = [
            it.source_name ? escapeHtml(it.source_name) : '',
            pubLabel ? escapeHtml(pubLabel) : '',
            cites > 0 ? `${cites.toLocaleString()} citations` : '',
            rel > 0 ? `${rel}% match` : '',
        ].filter(Boolean).join(' &middot; ');
        const sotaHtml = showSota ? '<span class="np-sota-tag">State of the Art</span>' : '';
        const backfillHtml = it.backfill ? `<span class="np-backfill-tag"${opts.hideTopic && !showSota ? ' style="margin-left:0"' : ''}>Recent</span>` : '';
        let topicHtml = '';
        if (opts.hideTopic) {
            if (sotaHtml || backfillHtml) {
                topicHtml = `<div class="np-topic">${sotaHtml}${backfillHtml}</div>`;
            }
        } else if (it.topic_tag) {
            topicHtml = `<div class="np-topic">${sotaHtml}${escapeHtml(it.topic_tag)}${backfillHtml}</div>`;
        } else if (sotaHtml || backfillHtml) {
            topicHtml = `<div class="np-topic">${sotaHtml}${backfillHtml}</div>`;
        }
        const authors = it.authors ? `<div class="np-by">${escapeHtml(it.authors)}</div>` : '';
        const href = it.url ? escapeHtml(it.url) : '#';
        const itemRtl = Boolean(isRtl || it.language === 'ar' || /[\u0600-\u06FF]/.test(String(it.title || '')));
        const dirAttr = itemRtl ? ' dir="rtl" lang="ar"' : '';
        const arCls = itemRtl ? ' np-ar' : '';
        const newsIdAttr = (it && it.id !== undefined && it.id !== null && it.id !== '')
            ? ` data-news-id="${escapeHtml(String(it.id))}"`
            : '';
        return `
            <article class="np-item${arCls}"${dirAttr}${newsIdAttr}>
                ${topicHtml}
                <a class="np-hl" href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(it.title || '')}</a>
                ${authors}
                ${metaBits ? `<div class="np-meta">${metaBits}</div>` : ''}
                ${it.brief_summary ? `<p>${escapeHtml(it.brief_summary)}</p>` : ''}
            </article>`;
    }

    function slugifyTopicId(prefix, topic) {
        const clean = String(topic || 'topic').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
        return `${prefix}${clean || 'general'}`;
    }

    function mnBriefHtml(it, isRtl = false, showSotaBadge = false) {
        const rel = Number(it.relevance_score || 0);
        const cites = Number(it.cited_by_count || 0);
        const showSota = Boolean(showSotaBadge && (it.is_sota || it.category === 'science_sota' || cites >= 25));
        const sotaHtml = showSota ? '<span class="np-sota-tag">SOTA</span>' : '';
        const pubLabel = formatNewsDisplayDate(it);
        const metaBits = [
            it.source_name ? escapeHtml(it.source_name) : '',
            pubLabel ? escapeHtml(pubLabel) : '',
            cites > 0 ? `${cites.toLocaleString()} cites` : '',
            rel > 0 ? `${rel}% match` : '',
        ].filter(Boolean).join(' &middot; ');
        const href = it.url ? escapeHtml(it.url) : '#';
        const itemRtl = Boolean(isRtl || it.language === 'ar' || /[\u0600-\u06FF]/.test(String(it.title || '')));
        const dirAttr = itemRtl ? ' dir="rtl" lang="ar"' : '';
        const arCls = itemRtl ? ' np-ar' : '';
        const newsIdAttr = (it && it.id !== undefined && it.id !== null && it.id !== '')
            ? ` data-news-id="${escapeHtml(String(it.id))}"`
            : '';
        return `
            <div class="np-brief-item${arCls}"${dirAttr}${newsIdAttr}>
                <a href="${href}" target="_blank" rel="noopener noreferrer">${sotaHtml}${escapeHtml(it.title || '')}</a>
                ${metaBits ? `<div class="np-brief-meta">${metaBits}</div>` : ''}
            </div>`;
    }

    // ---- Floating Story Inspector Popover (Hover Preview) -----------------------
    const _morningNewsItemMap = new Map();
    const _storyPopAiCache = new Map();
    let _storyPopOpenTimer = null;
    let _storyPopCloseTimer = null;
    let _storyPopPinned = false;
    let _storyPopCurrentId = null;
    let _storyPopDragging = false;
    let _storyHoverWired = false;

    const _NP_CATEGORY_LABELS = {
        global: 'Global News',
        regional: 'Regional (US & MENA)',
        local_us: 'Local Texas',
        local_eg: 'مصر · Local Egypt',
        tech: 'Tech, AI & Industry',
        health: 'Health & Wellness',
        faith: 'Faith & Religion',
        culture: 'Culture & Poetry',
        science_latest: 'The Science Desk',
        science_sota: 'The Science Desk',
        science: 'The Science Desk',
        personal_admin: 'Personal & Admin',
        sports: 'Sports Desk',
        hiking: 'Field Dispatch · Hiking',
    };

    const _NP_POP_STOPWORDS = new Set([
        'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were',
        'has', 'have', 'had', 'not', 'but', 'into', 'over', 'after', 'about', 'your',
        'our', 'new', 'via', 'more', 'than', 'also', 'its', 'their', 'his', 'her',
        'will', 'how', 'why', 'what', 'when', 'where', 'who', 'can', 'says', 'just',
    ]);

    function _popTokenize(text) {
        const toks = String(text || '').toLowerCase().match(/[a-z0-9\u0600-\u06FF]{3,}/g) || [];
        return new Set(toks.filter(t => !_NP_POP_STOPWORDS.has(t)));
    }

    function findRelatedStoriesForItem(item, maxCount = 3) {
        if (!item) return [];
        const baseId = String(item.id || '');
        const baseTokens = _popTokenize(`${item.title || ''} ${item.brief_summary || ''}`);
        const baseTopic = String(item.topic_tag || '').trim().toLowerCase();
        const baseCat = String(item.category || '').trim().toLowerCase();
        const scored = [];
        _morningNewsItemMap.forEach((cand, cid) => {
            if (cid === baseId || !cand || !cand.title) return;
            const cTokens = _popTokenize(`${cand.title || ''} ${cand.brief_summary || ''}`);
            let overlap = 0;
            baseTokens.forEach((t) => { if (cTokens.has(t)) overlap++; });
            const union = baseTokens.size + cTokens.size - overlap;
            let score = union > 0 ? (overlap / union) : 0;
            const sameTopic = baseTopic && String(cand.topic_tag || '').trim().toLowerCase() === baseTopic;
            const sameCat = baseCat && String(cand.category || '').trim().toLowerCase() === baseCat;
            if (sameTopic) score += 0.15;
            if (sameCat) score += 0.08;
            if (score >= 0.16) {
                scored.push({ item: cand, score, sameTopic, overlap });
            }
        });
        scored.sort((a, b) => (b.score - a.score) || (b.overlap - a.overlap));
        let picked = scored.slice(0, maxCount).map(x => x.item);
        if (picked.length < 2 && baseTopic) {
            const seen = new Set([baseId, ...picked.map(x => String(x.id))]);
            _morningNewsItemMap.forEach((cand, cid) => {
                if (picked.length >= maxCount || seen.has(cid)) return;
                if (String(cand.topic_tag || '').trim().toLowerCase() === baseTopic) {
                    picked.push(cand);
                    seen.add(cid);
                }
            });
        }
        return picked;
    }

    function ensureStoryPopoverEl() {
        let pop = document.getElementById('np-story-popover');
        if (pop) return pop;
        pop = document.createElement('div');
        pop.id = 'np-story-popover';
        pop.setAttribute('role', 'dialog');
        pop.setAttribute('aria-label', 'Story details');
        document.body.appendChild(pop);

        pop.addEventListener('mouseenter', () => {
            clearTimeout(_storyPopCloseTimer);
        });
        pop.addEventListener('mouseleave', () => {
            if (_storyPopPinned || _storyPopDragging) return;
            clearTimeout(_storyPopCloseTimer);
            _storyPopCloseTimer = setTimeout(() => closeStoryPopover(false), 240);
        });

        // Drag support via header handle (auto-pins when moved)
        let dragOffX = 0;
        let dragOffY = 0;
        pop.addEventListener('mousedown', (e) => {
            const head = e.target.closest('.np-pop-head');
            if (!head || e.target.closest('button, a')) return;
            _storyPopDragging = true;
            _storyPopPinned = true;
            pop.classList.add('is-pinned');
            const pinBtn = pop.querySelector('[data-pop-pin="1"]');
            if (pinBtn) { pinBtn.classList.add('is-on'); pinBtn.textContent = 'Pinned'; }
            const r = pop.getBoundingClientRect();
            dragOffX = e.clientX - r.left;
            dragOffY = e.clientY - r.top;
            e.preventDefault();
        });
        document.addEventListener('mousemove', (e) => {
            if (!_storyPopDragging) return;
            const vw = window.innerWidth || 1280;
            const vh = window.innerHeight || 720;
            const r = pop.getBoundingClientRect();
            const nx = Math.max(8, Math.min(vw - r.width - 8, e.clientX - dragOffX));
            const ny = Math.max(8, Math.min(vh - r.height - 8, e.clientY - dragOffY));
            pop.style.left = `${nx}px`;
            pop.style.top = `${ny}px`;
        });
        document.addEventListener('mouseup', () => {
            _storyPopDragging = false;
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && pop.classList.contains('is-open')) {
                closeStoryPopover(true);
            }
        });
        document.addEventListener('click', (e) => {
            if (!_storyPopPinned && pop.classList.contains('is-open') && !pop.contains(e.target) && !e.target.closest('[data-news-id]')) {
                closeStoryPopover(false);
            }
        });
        return pop;
    }

    function positionStoryPopover(anchorEl, popEl) {
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 720;
        const rect = anchorEl.getBoundingClientRect();
        const popW = Math.min(440, vw - 28);
        const popH = Math.min(popEl.offsetHeight || 360, Math.min(Math.floor(vh * 0.76), 620));
        let left = rect.right + 14;
        if (left + popW > vw - 14) {
            left = rect.left - popW - 14;
        }
        if (left < 14) {
            left = Math.max(14, Math.min(vw - popW - 14, rect.left + (rect.width - popW) / 2));
        }
        let top = rect.top - 10;
        if (top + popH > vh - 14) {
            top = Math.max(74, vh - popH - 14);
        }
        if (top < 74) top = 74;
        popEl.style.left = `${Math.round(left)}px`;
        popEl.style.top = `${Math.round(top)}px`;
    }

    window.closeStoryPopover = function (forceUnpin = false) {
        clearTimeout(_storyPopOpenTimer);
        clearTimeout(_storyPopCloseTimer);
        if (_storyPopPinned && !forceUnpin) return;
        if (forceUnpin) _storyPopPinned = false;
        const pop = document.getElementById('np-story-popover');
        if (pop) {
            pop.classList.remove('is-open');
            if (forceUnpin) pop.classList.remove('is-pinned');
        }
        _storyPopCurrentId = null;
    };

    window.toggleStoryPopoverPin = function () {
        _storyPopPinned = !_storyPopPinned;
        const pop = document.getElementById('np-story-popover');
        if (!pop) return;
        pop.classList.toggle('is-pinned', _storyPopPinned);
        const btn = pop.querySelector('[data-pop-pin="1"]');
        if (btn) {
            btn.classList.toggle('is-on', _storyPopPinned);
            btn.textContent = _storyPopPinned ? 'Pinned' : 'Pin';
        }
    };

    window.saveStoryToAgenda = function (idStr) {
        const it = _morningNewsItemMap.get(String(idStr || ''));
        if (!it || typeof getStoredTasks !== 'function' || typeof saveTasks !== 'function') return;
        const title = String(it.title || 'Saved News Item').trim();
        const url = String(it.url || '').trim();
        const taskText = url && url !== '#' ? `Read: ${title} [Inbox: ${url}]` : `Read: ${title}`;
        const tasks = getStoredTasks().slice();
        if (tasks.some(t => String(t.text || '').toLowerCase().includes(title.toLowerCase().slice(0, 48)))) {
            if (typeof showPortalToast === 'function') showPortalToast('Already on your Agenda.');
            return;
        }
        tasks.unshift({ id: Date.now(), text: taskText, priority: 'normal', done: false, source: 'news' });
        saveTasks(tasks);
        if (typeof showPortalToast === 'function') showPortalToast('Saved story to Today\'s Agenda.');
    };

    window.expandStoryPopoverWithAI = async function (idStr) {
        const key = String(idStr || '');
        const it = _morningNewsItemMap.get(key);
        if (!it) return;
        const apiKey = (localStorage.getItem('gemini_api_key') || '').trim();
        if (!apiKey || typeof callGeminiJson !== 'function') {
            if (typeof showPortalToast === 'function') {
                showPortalToast('Add your Gemini API Key in Settings & Security to expand stories with AI.', 'warn');
            }
            return;
        }
        const pop = ensureStoryPopoverEl();
        const btn = pop.querySelector('[data-pop-ai-btn="1"]');
        if (btn) { btn.disabled = true; btn.textContent = 'Expanding with AI...'; }

        const isAr = it.language === 'ar' || /[\u0600-\u06FF]/.test(String(it.title || ''));
        const langRule = isAr
            ? 'Write strictly in MODERN STANDARD ARABIC. Do NOT translate into English.'
            : 'Write strictly in ENGLISH. Do NOT translate into Arabic.';
        const prompt = `You are a sharp executive research editor expanding a news brief for Dr. Islam Akef Ebeid (CS Professor, Biomedical AI/GNN researcher, civic & global affairs reader).
${langRule}

Story headline: ${it.title || ''}
Source: ${it.source_name || ''}
Venue/Journal: ${it.venue || ''}
Published: ${it.published_at || ''}
Existing summary: ${it.brief_summary || '(none)'}

Return ONLY JSON:
{
  "expanded_context": "1 concise paragraph (60-100 words) adding helpful background and broader significance without inventing unsupported quotes or numbers.",
  "key_points": ["3 concise takeaways or implications"],
  "follow_up_question": "1 sharp question worth investigating further"
}`;
        try {
            const res = await callGeminiJson(
                apiKey,
                prompt,
                (typeof _stickyWorkingFlashModel !== 'undefined' && _stickyWorkingFlashModel) ? _stickyWorkingFlashModel : 'gemini-3.8-flash',
                null,
                { timeoutMs: 28000, maxOutputTokens: 1200 }
            );
            if (res && (res.expanded_context || Array.isArray(res.key_points))) {
                _storyPopAiCache.set(key, {
                    expanded_context: String(res.expanded_context || '').trim(),
                    key_points: Array.isArray(res.key_points) ? res.key_points.map(s => String(s || '').trim()).filter(Boolean).slice(0, 4) : [],
                    follow_up_question: String(res.follow_up_question || '').trim(),
                });
                if (_storyPopCurrentId === key && pop.classList.contains('is-open')) {
                    renderStoryPopoverContent(it, pop);
                }
            }
        } catch (e) {
            if (btn) { btn.disabled = false; btn.textContent = 'Expand Summary & Context with AI'; }
            if (typeof showPortalToast === 'function') showPortalToast(`AI expand failed: ${e.message || e}`, 'warn');
        }
    };

    function renderStoryPopoverContent(item, popEl) {
        const idStr = String(item.id || '');
        const isRtl = Boolean(item.language === 'ar' || /[\u0600-\u06FF]/.test(String(item.title || '')));
        popEl.setAttribute('dir', isRtl ? 'rtl' : 'ltr');
        if (isRtl) popEl.setAttribute('lang', 'ar');
        else popEl.removeAttribute('lang');
        popEl.classList.toggle('is-pinned', _storyPopPinned);

        const catLabel = _NP_CATEGORY_LABELS[String(item.category || '').toLowerCase()] || 'Morning News';
        const kicker = [catLabel, item.topic_tag || ''].filter(Boolean).join(' · ');
        const cites = Number(item.cited_by_count || 0);
        const rel = Number(item.relevance_score || 0);
        const isSci = String(item.category || '').startsWith('science');
        const isSota = Boolean(item.is_sota || item.category === 'science_sota' || cites >= 25);

        const badges = [
            isSota ? '<span class="np-pop-badge is-sota">State of the Art</span>' : '',
            item.backfill ? '<span class="np-pop-badge">Recent</span>' : '',
            rel > 0 ? `<span class="np-pop-badge is-match">${rel}% match</span>` : '',
            cites > 0 ? `<span class="np-pop-badge">${cites.toLocaleString()} citations</span>` : '',
        ].filter(Boolean).join('');

        const metaParts = [];
        if (item.source_name) metaParts.push(`<strong>${escapeHtml(item.source_name)}</strong>`);
        if (item.venue && String(item.venue).trim().toLowerCase() !== String(item.source_name || '').trim().toLowerCase()) {
            metaParts.push(escapeHtml(item.venue));
        }
        if (item.published_at) metaParts.push(escapeHtml(String(item.published_at)));
        else if (item.edition_date) metaParts.push(escapeHtml(String(item.edition_date)));
        const authorsHtml = item.authors ? `<div style="margin-top:3px;color:#d1d5db;">${escapeHtml(item.authors)}</div>` : '';

        const aiData = _storyPopAiCache.get(idStr);
        let aiHtml = '';
        if (aiData) {
            aiHtml = `
                <div class="np-pop-ai">
                    <div class="np-pop-kicker" style="margin-bottom:4px;">${isRtl ? 'تحليل موسع بالذكاء الاصطناعي' : 'AI Deep-Dive'}</div>
                    ${aiData.expanded_context ? `<p class="np-pop-summary" style="font-size:.82rem;">${escapeHtml(aiData.expanded_context)}</p>` : ''}
                    ${aiData.key_points.length ? `<ul class="np-pop-ai-points">${aiData.key_points.map(p => `<li>${escapeHtml(p)}</li>`).join('')}</ul>` : ''}
                    ${aiData.follow_up_question ? `<div style="margin-top:6px;font-family:'Inter',sans-serif;font-size:.71rem;color:#93c5fd;"><strong>${isRtl ? 'سؤال للمتابعة:' : 'Follow-up:'}</strong> ${escapeHtml(aiData.follow_up_question)}</div>` : ''}
                </div>`;
        } else {
            aiHtml = `<button type="button" class="np-pop-ai-btn" data-pop-ai-btn="1" onclick="expandStoryPopoverWithAI('${escapeHtml(idStr)}')">&#10024; ${isRtl ? 'توسيع الملخص والسياق بالذكاء الاصطناعي' : 'Expand Summary &amp; Context with AI'}</button>`;
        }

        const related = findRelatedStoriesForItem(item, 3);
        const relatedHtml = related.length ? `
            <div>
                <div class="np-pop-section-head">${isRtl ? 'أخبار مرتبطة في عدد اليوم' : 'Related in Today&rsquo;s Edition'}</div>
                <div class="np-pop-related">
                    ${related.map(r => `
                        <a class="np-pop-rel-item" href="${escapeHtml(r.url || '#')}" target="_blank" rel="noopener noreferrer">
                            ${escapeHtml(r.title || '')}
                            <span class="np-pop-rel-meta">${escapeHtml([r.source_name, r.topic_tag].filter(Boolean).join(' · '))}</span>
                        </a>`).join('')}
                </div>
            </div>` : '';

        const cleanTitle = String(item.title || '').replace(/\s*-\s*[^-]{2,40}$/, '').trim() || String(item.title || '');
        const gnewsUrl = isRtl
            ? `https://news.google.com/search?q=${encodeURIComponent(cleanTitle)}&hl=ar&gl=EG&ceid=EG:ar`
            : `https://news.google.com/search?q=${encodeURIComponent(cleanTitle)}&hl=en-US&gl=US&ceid=US:en`;
        const scholarUrl = `https://scholar.google.com/scholar?q=${encodeURIComponent(cleanTitle)}`;
        const ddgUrl = `https://duckduckgo.com/?q=${encodeURIComponent(cleanTitle)}`;
        const primaryUrl = item.url || '#';

        popEl.innerHTML = `
            <div class="np-pop-head">
                <span class="np-pop-kicker" title="${escapeHtml(kicker)}">${escapeHtml(kicker)}</span>
                <div class="np-pop-actions">
                    <button type="button" class="np-pop-btn${_storyPopPinned ? ' is-on' : ''}" data-pop-pin="1" onclick="toggleStoryPopoverPin()">${_storyPopPinned ? 'Pinned' : 'Pin'}</button>
                    <button type="button" class="np-pop-btn" onclick="closeStoryPopover(true)" title="Close (Esc)">&#10005;</button>
                </div>
            </div>
            <div class="np-pop-body">
                ${badges ? `<div class="np-pop-badges">${badges}</div>` : ''}
                <a class="np-pop-hl" href="${escapeHtml(primaryUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.title || '')}</a>
                <div class="np-pop-meta">${metaParts.join(' &middot; ')}${authorsHtml}</div>
                <p class="np-pop-summary">${escapeHtml(item.brief_summary || (isRtl ? 'لا يتوفر ملخص مفصل لهذا الخبر بعد.' : 'No extended summary stored yet — use the links below or expand with AI.'))}</p>
                ${aiHtml}
                ${relatedHtml}
            </div>
            <div class="np-pop-links">
                <a class="np-pop-link is-primary" href="${escapeHtml(primaryUrl)}" target="_blank" rel="noopener noreferrer">${isRtl ? 'قراءة الخبر' : 'Read Story'} &#8599;</a>
                <a class="np-pop-link" href="${escapeHtml(gnewsUrl)}" target="_blank" rel="noopener noreferrer">${isRtl ? 'تغطية إضافية' : 'More Coverage'} &#8599;</a>
                ${isSci ? `<a class="np-pop-link" href="${escapeHtml(scholarUrl)}" target="_blank" rel="noopener noreferrer">Scholar &#8599;</a>` : ''}
                <a class="np-pop-link" href="${escapeHtml(ddgUrl)}" target="_blank" rel="noopener noreferrer">${isRtl ? 'بحث ويب' : 'Web Search'} &#8599;</a>
                <button type="button" class="np-pop-link" onclick="saveStoryToAgenda('${escapeHtml(idStr)}')">+ ${isRtl ? 'أضف للأجندة' : 'Save to Agenda'}</button>
            </div>`;
    }

    function initStoryHoverPopover() {
        if (_storyHoverWired) return;
        const tab = document.getElementById('tab-news');
        if (!tab) return;
        _storyHoverWired = true;
        ensureStoryPopoverEl();

        tab.addEventListener('mouseover', (e) => {
            const card = e.target.closest('[data-news-id]');
            if (!card || card.closest('#np-measure-sandbox')) return;
            if (_storyPopPinned) return;
            const idStr = card.getAttribute('data-news-id') || '';
            const item = _morningNewsItemMap.get(idStr);
            if (!item) return;
            clearTimeout(_storyPopCloseTimer);
            if (_storyPopCurrentId === idStr) return;
            clearTimeout(_storyPopOpenTimer);
            _storyPopOpenTimer = setTimeout(() => {
                if (_storyPopPinned) return;
                const pop = ensureStoryPopoverEl();
                _storyPopCurrentId = idStr;
                renderStoryPopoverContent(item, pop);
                pop.classList.add('is-open');
                requestAnimationFrame(() => positionStoryPopover(card, pop));
            }, 260);
        });

        tab.addEventListener('mouseout', (e) => {
            const card = e.target.closest('[data-news-id]');
            if (!card || card.closest('#np-measure-sandbox')) return;
            const toEl = e.relatedTarget;
            if (toEl && (card.contains(toEl) || toEl.closest('#np-story-popover'))) return;
            clearTimeout(_storyPopOpenTimer);
            if (_storyPopPinned) return;
            clearTimeout(_storyPopCloseTimer);
            _storyPopCloseTimer = setTimeout(() => closeStoryPopover(false), 240);
        });

        window.addEventListener('scroll', () => {
            if (!_storyPopPinned && _storyPopCurrentId) {
                closeStoryPopover(false);
            }
        }, { passive: true });
    }

    // Exact Painter's Partition DP: splits ordered weights into k contiguous columns minimizing max column height
    function partitionOrderedOptimal(weights, k) {
        const n = weights.length;
        if (n === 0) return [];
        const cols = Math.max(1, Math.min(k, n));
        if (cols === 1) return [[0, n]];
        if (cols === n) {
            return Array.from({ length: n }, (_, i) => [i, i + 1]);
        }
        const prefix = new Array(n + 1).fill(0);
        for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + Math.max(1, Number(weights[i] || 0));

        const target = prefix[n] / cols;
        const INF = 1e30;
        const dp = Array.from({ length: cols + 1 }, () => new Array(n + 1).fill(INF));
        const split = Array.from({ length: cols + 1 }, () => new Array(n + 1).fill(0));
        dp[0][0] = 0;
        for (let c = 1; c <= cols; c++) {
            for (let i = c; i <= n; i++) {
                for (let p = c - 1; p < i; p++) {
                    const seg = prefix[i] - prefix[p];
                    const diff = seg - target;
                    const cost = dp[c - 1][p] + diff * diff;
                    if (cost < dp[c][i]) {
                        dp[c][i] = cost;
                        split[c][i] = p;
                    }
                }
            }
        }
        const ranges = new Array(cols);
        let cur = n;
        for (let c = cols; c >= 1; c--) {
            const start = split[c][cur];
            ranges[c - 1] = [start, cur];
            cur = start;
        }
        return ranges;
    }

    let _morningNewsFontsWired = false;
    let _morningNewsRafId = 0;

    function isMorningNewsVisible() {
        const tab = document.getElementById('tab-news');
        return Boolean(tab && !tab.classList.contains('hidden') && tab.offsetWidth > 0);
    }

    function scheduleMorningNewsLayout() {
        if (!_morningNewsFontsWired && document.fonts && document.fonts.ready) {
            _morningNewsFontsWired = true;
            document.fonts.ready.then(() => {
                if (isMorningNewsVisible()) {
                    requestAnimationFrame(() => renderConsolidatedMorningNews());
                }
            }).catch(() => { });
        }
        if (_morningNewsRafId) cancelAnimationFrame(_morningNewsRafId);
        _morningNewsRafId = requestAnimationFrame(() => {
            _morningNewsRafId = requestAnimationFrame(() => {
                _morningNewsRafId = 0;
                if (isMorningNewsVisible()) {
                    renderConsolidatedMorningNews();
                }
            });
        });
    }

    function getMeasureSandbox() {
        let box = document.getElementById('np-measure-sandbox');
        if (!box) {
            const host = document.querySelector('#tab-news .np-sheet') || document.body;
            box = document.createElement('div');
            box.id = 'np-measure-sandbox';
            box.setAttribute('aria-hidden', 'true');
            box.style.cssText = 'position:fixed;left:-99999px;top:0;visibility:hidden;pointer-events:none;box-sizing:border-box;z-index:-1;';
            host.appendChild(box);
        }
        return box;
    }

    function measureItemsAtWidth(colWidthPx, htmlList, isRtl) {
        if (!htmlList.length) return [];
        const box = getMeasureSandbox();
        box.className = isRtl ? 'np-flow-cols np-ar' : 'np-flow-cols';
        box.style.display = 'block';
        box.style.width = `${Math.max(180, Math.floor(colWidthPx))}px`;
        box.innerHTML = `<div class="np-flow-col" style="padding:0;border:0;">${htmlList.map(h => `<div class="np-measure-item" style="display:flow-root;">${h}</div>`).join('')}</div>`;
        const inner = box.firstElementChild;
        const heights = Array.from(inner ? inner.children : []).map(ch => Math.max(24, ch.offsetHeight || 0));
        box.innerHTML = '';
        return heights;
    }

    function naturalColHeight(colEl) {
        let sum = 0;
        const children = colEl ? Array.from(colEl.children) : [];
        children.forEach((ch) => {
            const cs = window.getComputedStyle(ch);
            sum += (ch.offsetHeight || 0) + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
        });
        return sum;
    }

    function appendBriefToCol(colEl, briefHtmlStr, isRtl) {
        let box = colEl.querySelector(':scope > .np-brief-box');
        if (!box) {
            box = document.createElement('div');
            box.className = 'np-brief-box';
            if (isRtl) {
                box.setAttribute('dir', 'rtl');
                box.setAttribute('lang', 'ar');
            }
            box.innerHTML = `<div class="np-brief-kicker">${isRtl ? 'مختارات سريعة' : 'In Brief'}</div>`;
            colEl.appendChild(box);
        }
        box.insertAdjacentHTML('beforeend', briefHtmlStr);
        return box;
    }

    function appendBriefAfterNode(colEl, anchorNode, briefHtmlStr, isRtl) {
        if (!anchorNode || anchorNode.parentElement !== colEl) {
            return appendBriefToCol(colEl, briefHtmlStr, isRtl);
        }
        let box = anchorNode.nextElementSibling;
        if (!box || !box.classList || !box.classList.contains('np-brief-box')) {
            box = document.createElement('div');
            box.className = 'np-brief-box';
            if (isRtl) {
                box.setAttribute('dir', 'rtl');
                box.setAttribute('lang', 'ar');
            }
            box.innerHTML = `<div class="np-brief-kicker">${isRtl ? 'مختارات سريعة' : 'In Brief'}</div>`;
            anchorNode.insertAdjacentElement('afterend', box);
        }
        box.insertAdjacentHTML('beforeend', briefHtmlStr);
        return box;
    }

    function equalizeColumnsWithSummaryClamp(colsArr) {
        if (!Array.isArray(colsArr) || colsArr.length <= 1) return;
        const clampClasses = ['np-clamp-3', 'np-clamp-5', 'np-clamp-6', 'np-clamp-7', 'np-clamp-none'];
        colsArr.forEach(c => {
            c.querySelectorAll('.np-item p').forEach(p => p.classList.remove(...clampClasses));
        });

        let heights = colsArr.map(c => naturalColHeight(c));
        let maxH = Math.max(...heights);
        let minH = Math.min(...heights);
        if ((maxH - minH) <= 30) return;

        // 1. Expand shorter columns progressively by revealing hidden clamped summary lines
        const expandSteps = ['np-clamp-5', 'np-clamp-6', 'np-clamp-7', 'np-clamp-none'];
        for (let ci = 0; ci < colsArr.length; ci++) {
            const colEl = colsArr[ci];
            let curH = heights[ci];
            if ((maxH - curH) <= 28) continue;
            const paras = Array.from(colEl.querySelectorAll('.np-item p'));
            for (const stepCls of expandSteps) {
                if ((maxH - curH) <= 24) break;
                for (let pi = 0; pi < paras.length; pi++) {
                    if ((maxH - curH) <= 24) break;
                    const p = paras[pi];
                    if (p.scrollHeight <= p.clientHeight + 2) continue;
                    const prevCls = expandSteps.filter(cls => p.classList.contains(cls));
                    p.classList.remove(...expandSteps);
                    p.classList.add(stepCls);
                    const nextH = naturalColHeight(colEl);
                    if (nextH > maxH + 14) {
                        p.classList.remove(stepCls);
                        prevCls.forEach(cls => p.classList.add(cls));
                    } else if (nextH > curH) {
                        curH = nextH;
                    }
                }
            }
            heights[ci] = curH;
        }

        // 2. If one outlier column is still > 55px taller than the shortest, trim default/expanded cards to 3 lines
        for (let guard = 0; guard < 12; guard++) {
            heights = colsArr.map(c => naturalColHeight(c));
            maxH = Math.max(...heights);
            minH = Math.min(...heights);
            if ((maxH - minH) <= 55) break;
            const tallIdx = heights.indexOf(maxH);
            const tallCol = colsArr[tallIdx];
            const paras = Array.from(tallCol.querySelectorAll('.np-item p')).reverse();
            let shrank = false;
            for (const p of paras) {
                if (p.classList.contains('np-clamp-3')) continue;
                const prevCls = clampClasses.filter(cls => p.classList.contains(cls));
                p.classList.remove(...clampClasses);
                p.classList.add('np-clamp-3');
                const nextH = naturalColHeight(tallCol);
                if (nextH < maxH - 2) {
                    shrank = true;
                    break;
                }
                p.classList.remove('np-clamp-3');
                prevCls.forEach(cls => p.classList.add(cls));
            }
            if (!shrank) break;
        }
    }

    function applyBottomFlushJustification(colsArr, maxGapPx = 140) {
        if (!Array.isArray(colsArr) || colsArr.length <= 1) return;
        colsArr.forEach(c => c.classList.remove('is-justified'));
        const heights = colsArr.map(c => naturalColHeight(c));
        const maxH = Math.max(...heights);
        colsArr.forEach((c, idx) => {
            if (c.children.length >= 2 && (maxH - heights[idx]) <= maxGapPx) {
                c.classList.add('is-justified');
            }
        });
    }

    const _morningTopicFilters = {};
    const _morningDeskRenderState = new Map();

    function renderConsolidatedMorningNews() {
        const mn = getConsolidatedMorningNews();
        const updEl = document.getElementById('np-updated');
        const srcMetaEl = document.getElementById('np-source-meta');
        const mainStoryEl = document.getElementById('news-main-story-body');
        const globalEl = document.getElementById('news-global-body');
        const regionalEl = document.getElementById('news-regional-body');
        const usEl = document.getElementById('news-local-us-body');
        const egEl = document.getElementById('news-local-eg-body');
        const techEl = document.getElementById('news-tech-body');
        const healthEl = document.getElementById('news-health-body');
        const faithEl = document.getElementById('news-faith-body');
        const cultureEl = document.getElementById('news-culture-body');
        const personalEl = document.getElementById('news-personal-body');
        const sciEl = document.getElementById('news-science-body');
        if (!mainStoryEl && !globalEl && !regionalEl && !usEl && !egEl && !techEl && !healthEl && !faithEl && !cultureEl && !personalEl && !sciEl) return;

        if (!mn) return;
        const cats = mn.categories || {};
        _morningNewsItemMap.clear();
        (Array.isArray(mn.items) ? mn.items : []).forEach((it) => {
            if (it && it.id !== undefined && it.id !== null) _morningNewsItemMap.set(String(it.id), it);
        });
        Object.keys(cats).forEach((ck) => {
            (Array.isArray(cats[ck]) ? cats[ck] : []).forEach((it) => {
                if (it && it.id !== undefined && it.id !== null) _morningNewsItemMap.set(String(it.id), it);
            });
        });
        if (updEl) {
            if (mn.generated_at) {
                const t = new Date(mn.generated_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
                updEl.textContent = `Updated ${t}`;
            } else {
                updEl.textContent = 'Ready for first run';
            }
        }
        if (srcMetaEl) {
            const total = Array.isArray(mn.items) ? mn.items.length : 0;
            srcMetaEl.textContent = `${mn.source_count || 0} sources · ${total} items`;
        }

        // Always update Sports & Trail widgets; defer DOM pixel optimization until tab is actually visible
        renderMorningSportsWidget();
        renderDailyTrailWidget();
        if (!isMorningNewsVisible()) return;

        // Preserve backend diverse MMR ranking (rank_position ASC), backfill always after fresh items
        const byDiverseRank = (arr) => (Array.isArray(arr) ? arr.slice().sort((a, b) => {
            const bfDiff = (a.backfill ? 1 : 0) - (b.backfill ? 1 : 0);
            if (bfDiff !== 0) return bfDiff;
            const ra = Number(a.rank_position || 999);
            const rb = Number(b.rank_position || 999);
            if (ra !== rb) return ra - rb;
            return (Number(b.relevance_score || 0) - Number(a.relevance_score || 0)) || (Number(b.cited_by_count || 0) - Number(a.cited_by_count || 0));
        }) : []);

        const getEffectiveCols = (maxCols) => {
            const w = window.innerWidth || 1280;
            if (w < 640) return 1;
            if (w < 1024) return Math.min(2, maxCols);
            if (w < 1200 && maxCols >= 4) return 3;
            return maxCols;
        };

        const makeInlineTopicHeader = (topic, count, isRtl, isCont, idAttr) => {
            const el = document.createElement('div');
            el.className = 'np-inline-topic-head';
            if (idAttr) el.id = idAttr;
            if (isRtl) {
                el.setAttribute('dir', 'rtl');
                el.setAttribute('lang', 'ar');
            }
            const iconHtml = topic === EVENTS_TOPIC_LABEL
                ? '<i class="fas fa-calendar-alt" style="opacity:.85"></i>'
                : '';
            const contHtml = isCont
                ? `<span class="np-inline-topic-cont">${isRtl ? '· يتبع' : '· cont.'}</span>`
                : '';
            const countHtml = (!isCont && count > 0)
                ? `<span class="np-inline-topic-count" data-topic-count="${escapeHtml(topic)}">${count}</span>`
                : '';
            el.innerHTML = `<span class="np-inline-topic-title">${iconHtml}<span>${escapeHtml(topic)}</span>${contHtml}</span>${countHtml}`;
            return el;
        };

        // Strategies 1 + 2 + 3: Continuous Flow + Exact Painter's Partition DP + Multi-Size Filler Bricks + Flex Bottom-Flush
        const renderContinuousBroadsheet = (el, list, emptyMsg, opts = {}) => {
            const emptyResult = { colsWrap: null, colsArr: [], reserveAll: [], isRtl: Boolean(opts.isRtl), showSotaBadge: Boolean(opts.showSotaBadge), maxCols: Number(opts.maxCols || 2) };
            if (!el) return emptyResult;
            const sorted = byDiverseRank(list);
            if (!sorted.length) {
                el.innerHTML = emptyMsg ? `<div class="np-empty">${emptyMsg}</div>` : '';
                return emptyResult;
            }
            const isRtl = Boolean(opts.isRtl);
            const maxCols = Number(opts.maxCols || 3);
            const primaryPerTopic = Number(opts.primaryPerTopic || (maxCols >= 4 ? 7 : 6));
            const fallbackTopic = opts.fallbackTopic || (isRtl ? 'أخبار عامة' : 'General');
            const idPrefix = opts.idPrefix || '';
            const showJumpBar = Boolean(opts.showJumpBar);
            const showSotaBadge = Boolean(opts.showSotaBadge);

            // Store desk render state so filter pill clicks persist across re-renders
            if (el.id) _morningDeskRenderState.set(el.id, { el, list, emptyMsg, opts });

            // Group cleanly by canonical topic_tag (preserving rank order across groups)
            const groupMap = new Map();
            const groups = [];
            sorted.forEach((it) => {
                const topic = String(it.topic_tag || fallbackTopic).trim() || fallbackTopic;
                if (!groupMap.has(topic)) {
                    const grp = { topic, items: [] };
                    groupMap.set(topic, grp);
                    groups.push(grp);
                }
                groupMap.get(topic).items.push(it);
            });

            // Within each subtopic, rank by date (calendar day DESC), then matching % (relevance_score DESC)
            groups.forEach((grp) => {
                grp.items.sort(compareNewsByDateThenMatch);
            });

            // Resolve active subcategory filter for this desk
            let activeTopic = (el.id && _morningTopicFilters[el.id]) ? _morningTopicFilters[el.id] : null;
            if (activeTopic && !groupMap.has(activeTopic)) {
                activeTopic = null;
                if (el.id) _morningTopicFilters[el.id] = null;
            }
            const visibleGroups = activeTopic ? groups.filter(g => g.topic === activeTopic) : groups;

            // Build contiguous stream:
            // - In ALL view, each subtopic emits its top full cards followed immediately by
            //   its remaining stories as compact brief-title bricks for fine-grained balancing.
            // - In single-subtopic view, adaptively pick (colsCount, tailBriefCount) so tricky
            //   counts (e.g., 5, 6, 9, 10, 13, 15) don't leave a full-card gap in shorter columns.
            const availW = el.clientWidth || (el.parentElement ? el.parentElement.clientWidth : 900) || 900;
            const calcColW = (c) => Math.max(180, Math.floor((availW - (c - 1) * 26) / c));
            const orderedStream = [];
            const reserveByTopic = new Map();
            const usedIds = new Set();
            let colsCount = 1;
            let streamHtmls = [];
            let measured = [];
            let weights = [];
            let ranges = [[0, 0]];

            if (activeTopic && visibleGroups.length === 1) {
                const grp = visibleGroups[0];
                const items = grp.items;
                const n = items.length;
                const effMax = Math.max(1, Math.min(getEffectiveCols(maxCols), n));
                const candCols = (effMax > 2 && n < effMax * 5) ? [effMax - 1, effMax] : [effMax];
                let bestChoice = null;

                candCols.forEach((c) => {
                    const cw = calcColW(c);
                    const fullHtmls = items.map(it => mnCardHtml(it, isRtl, { hideTopic: true, showSotaBadge }));
                    const briefHtmls = items.map(it => mnBriefHtml(it, isRtl, showSotaBadge));
                    const fullH = measureItemsAtWidth(cw, fullHtmls, isRtl);
                    const briefH = measureItemsAtWidth(cw, briefHtmls, isRtl);
                    const maxTail = n > c + 2 ? Math.min(6, n - c) : 0;

                    for (let b = 0; b <= maxTail; b++) {
                        const splitIdx = n - b;
                        const w = items.map((_, i) => {
                            const isBr = i >= splitIdx;
                            const head = (i === 0 ? 38 : 0) + (isBr && i === splitIdx ? 26 : 0);
                            return (isBr ? briefH[i] : fullH[i]) + head;
                        });
                        const r = partitionOrderedOptimal(w, c);
                        const sums = r.map(([s, e]) => w.slice(s, e).reduce((a, x) => a + x, 0));
                        const spread = Math.max(...sums) - Math.min(...sums);
                        // Prefer b=0 (all full cards) and c=effMax when spread is already tight (<= 70px)
                        const score = spread + b * 14 + (c < effMax ? 28 : 0);
                        if (!bestChoice || score < bestChoice.score) {
                            bestChoice = { c, b, splitIdx, fullHtmls, briefHtmls, fullH, briefH, w, r, spread, score };
                        }
                    }
                });

                colsCount = bestChoice.c;
                items.forEach((it, i) => {
                    orderedStream.push({ item: it, topic: grp.topic, isBrief: i >= bestChoice.splitIdx });
                    usedIds.add(it.id);
                });
                reserveByTopic.set(grp.topic, []);
                streamHtmls = items.map((_, i) => i >= bestChoice.splitIdx ? bestChoice.briefHtmls[i] : bestChoice.fullHtmls[i]);
                measured = items.map((_, i) => i >= bestChoice.splitIdx ? bestChoice.briefH[i] : bestChoice.fullH[i]);
                weights = bestChoice.w;
                ranges = bestChoice.r;
            } else {
                visibleGroups.forEach((grp) => {
                    const pItems = grp.items.slice(0, primaryPerTopic);
                    const bItems = grp.items.slice(primaryPerTopic);
                    pItems.forEach((it) => {
                        orderedStream.push({ item: it, topic: grp.topic, isBrief: false });
                        usedIds.add(it.id);
                    });
                    bItems.forEach((it) => {
                        orderedStream.push({ item: it, topic: grp.topic, isBrief: true });
                        usedIds.add(it.id);
                    });
                    reserveByTopic.set(grp.topic, []);
                });

                // Adaptively scale columns down when a today-only desk has fewer items
                const fullCardCount = orderedStream.filter(e => !e.isBrief).length;
                let maxForCount = getEffectiveCols(maxCols);
                if (fullCardCount <= 2) {
                    maxForCount = Math.min(maxForCount, Math.max(1, fullCardCount));
                } else if (fullCardCount <= 5) {
                    maxForCount = Math.min(maxForCount, 2);
                } else if (fullCardCount <= 11 && maxForCount >= 4) {
                    maxForCount = 3;
                }
                colsCount = Math.max(1, Math.min(maxForCount, orderedStream.length));
                const colWidthPx = calcColW(colsCount);

                // Measure exact rendered heights at the symmetric column width
                streamHtmls = orderedStream.map(e => (
                    e.isBrief
                        ? mnBriefHtml(e.item, isRtl, showSotaBadge)
                        : mnCardHtml(e.item, isRtl, { hideTopic: true, showSotaBadge })
                ));
                measured = measureItemsAtWidth(colWidthPx, streamHtmls, isRtl);
                weights = measured.map((h, i) => {
                    const cur = orderedStream[i];
                    const prev = i > 0 ? orderedStream[i - 1] : null;
                    const startsNewTopic = !prev || cur.topic !== prev.topic;
                    const startsBriefBox = cur.isBrief && (!prev || !prev.isBrief || cur.topic !== prev.topic);
                    return h + (startsNewTopic ? 38 : 0) + (startsBriefBox ? 26 : 0);
                });
                ranges = partitionOrderedOptimal(weights, colsCount);
            }

            el.innerHTML = '';
            let jumpBarEl = null;
            if (showJumpBar && groups.length > 1) {
                jumpBarEl = document.createElement('div');
                jumpBarEl.className = 'np-topic-jumpbar';
                if (isRtl) {
                    jumpBarEl.setAttribute('dir', 'rtl');
                    jumpBarEl.setAttribute('lang', 'ar');
                }
                el.appendChild(jumpBarEl);
            }

            const colsWrap = document.createElement('div');
            colsWrap.className = `np-flow-cols f-cols-${colsCount}`;
            if (isRtl) {
                colsWrap.setAttribute('dir', 'rtl');
                colsWrap.setAttribute('lang', 'ar');
            }
            el.appendChild(colsWrap);

            const renderColsFromRanges = (activeRanges) => {
                colsWrap.innerHTML = '';
                const builtCols = [];
                const builtCounts = new Map();
                const seenTopic = new Set();
                const builtLast = [];

                activeRanges.forEach(([start, end]) => {
                    const colEl = document.createElement('div');
                    colEl.className = 'np-flow-col';
                    colsWrap.appendChild(colEl);
                    builtCols.push(colEl);

                    let prevTopic = null;
                    let curBriefBox = null;
                    for (let idx = start; idx < end; idx++) {
                        const { topic, isBrief } = orderedStream[idx];
                        if (topic !== prevTopic) {
                            const isCont = seenTopic.has(topic);
                            const idAttr = (!isCont && idPrefix) ? slugifyTopicId(idPrefix, topic) : '';
                            seenTopic.add(topic);
                            colEl.appendChild(makeInlineTopicHeader(topic, 0, isRtl, isCont, idAttr));
                            prevTopic = topic;
                            curBriefBox = null;
                        }
                        if (isBrief) {
                            if (!curBriefBox) {
                                curBriefBox = document.createElement('div');
                                curBriefBox.className = 'np-brief-box';
                                if (isRtl) {
                                    curBriefBox.setAttribute('dir', 'rtl');
                                    curBriefBox.setAttribute('lang', 'ar');
                                }
                                curBriefBox.innerHTML = `<div class="np-brief-kicker">${isRtl ? 'مختارات سريعة' : 'In Brief'}</div>`;
                                colEl.appendChild(curBriefBox);
                            }
                            curBriefBox.insertAdjacentHTML('beforeend', streamHtmls[idx]);
                            if (curBriefBox.lastElementChild) curBriefBox.lastElementChild.setAttribute('data-stream-idx', String(idx));
                        } else {
                            curBriefBox = null;
                            colEl.insertAdjacentHTML('beforeend', streamHtmls[idx]);
                            if (colEl.lastElementChild) colEl.lastElementChild.setAttribute('data-stream-idx', String(idx));
                        }
                        builtCounts.set(topic, (builtCounts.get(topic) || 0) + 1);
                    }
                    builtLast.push(prevTopic || '');
                });
                return { colsArr: builtCols, topicCounts: builtCounts, colLastTopic: builtLast };
            };

            let renderRes = renderColsFromRanges(ranges);

            // Two-stage live DOM rebalance pass (both ALL and single-subtopic views)
            if (colsCount > 1) {
                const measureScore = (arr) => {
                    const heights = arr.map(c => naturalColHeight(c));
                    const mean = heights.reduce((a, b) => a + b, 0) / heights.length;
                    const variance = heights.reduce((a, h) => a + (h - mean) * (h - mean), 0);
                    const spread = Math.max(...heights) - Math.min(...heights);
                    return { heights, variance, spread };
                };

                let bestRanges = ranges.map(r => [r[0], r[1]]);
                let bestScore = measureScore(renderRes.colsArr);

                // Stage A: Live-DOM Re-DP using exact rendered heights read back from [data-stream-idx]
                const liveWeights = weights.slice();
                colsWrap.querySelectorAll('[data-stream-idx]').forEach((node) => {
                    const idx = Number(node.getAttribute('data-stream-idx'));
                    if (Number.isNaN(idx) || idx < 0 || idx >= liveWeights.length) return;
                    const cs = window.getComputedStyle(node);
                    const nodeH = (node.offsetHeight || 0) + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
                    const cur = orderedStream[idx];
                    const prev = idx > 0 ? orderedStream[idx - 1] : null;
                    const startsNewTopic = !prev || cur.topic !== prev.topic;
                    const startsBriefBox = cur.isBrief && (!prev || !prev.isBrief || cur.topic !== prev.topic);
                    liveWeights[idx] = Math.max(24, nodeH) + (startsNewTopic ? 38 : 0) + (startsBriefBox ? 26 : 0);
                });
                const redpRanges = partitionOrderedOptimal(liveWeights, colsCount);
                const redpRes = renderColsFromRanges(redpRanges);
                const redpScore = measureScore(redpRes.colsArr);
                if (redpScore.variance + 100 < bestScore.variance) {
                    bestRanges = redpRanges.map(r => [r[0], r[1]]);
                    bestScore = redpScore;
                }

                // Stage B: Adjacent-boundary polish minimizing real-DOM variance
                for (let pass = 0; pass < 16; pass++) {
                    if (bestScore.spread <= 32) break;
                    let moveRanges = null;
                    let moveScore = bestScore;

                    for (let c = 0; c < colsCount - 1; c++) {
                        let delta = 0;
                        if (bestScore.heights[c] < bestScore.heights[c + 1] - 20 && (bestRanges[c + 1][1] - bestRanges[c + 1][0]) > 1) {
                            delta = 1;
                        } else if (bestScore.heights[c] > bestScore.heights[c + 1] + 20 && (bestRanges[c][1] - bestRanges[c][0]) > 1) {
                            delta = -1;
                        }
                        if (!delta) continue;
                        const trial = bestRanges.map(r => [r[0], r[1]]);
                        trial[c][1] += delta;
                        trial[c + 1][0] += delta;
                        const trialRes = renderColsFromRanges(trial);
                        const trialScore = measureScore(trialRes.colsArr);
                        if (trialScore.variance + 100 < moveScore.variance) {
                            moveRanges = trial;
                            moveScore = trialScore;
                        }
                    }

                    if (!moveRanges) break;
                    bestRanges = moveRanges;
                    bestScore = moveScore;
                }

                ranges = bestRanges;
                renderRes = renderColsFromRanges(ranges);
            }

            const { colsArr, topicCounts, colLastTopic } = renderRes;

            // Stage C: Elastic summary-clamp equalization absorbs remaining card-granularity gaps
            equalizeColumnsWithSummaryClamp(colsArr);

            // Update header counts & jumpbar after filler pass
            el.querySelectorAll('[data-topic-count]').forEach(node => {
                const t = node.getAttribute('data-topic-count') || '';
                node.textContent = String(topicCounts.get(t) || 0);
            });
            if (jumpBarEl) {
                const allLabel = isRtl ? 'الكل' : 'All';
                const allBtn = `<button type="button" class="np-topic-jump${!activeTopic ? ' is-active' : ''}" data-desk-id="${escapeHtml(el.id || '')}" data-topic="__all__">${allLabel} <span>(${sorted.length})</span></button>`;
                const groupBtns = groups.map((grp) => {
                    const isEvents = grp.topic === EVENTS_TOPIC_LABEL;
                    const isOn = activeTopic === grp.topic;
                    const cls = `np-topic-jump${isEvents ? ' is-events' : ''}${isOn ? ' is-active' : ''}`;
                    const cnt = grp.items.length;
                    return `<button type="button" class="${cls}" data-desk-id="${escapeHtml(el.id || '')}" data-topic="${escapeHtml(grp.topic)}">${escapeHtml(grp.topic)} <span>(${cnt})</span></button>`;
                }).join('');
                jumpBarEl.innerHTML = allBtn + groupBtns;
                jumpBarEl.querySelectorAll('button.np-topic-jump').forEach((btn) => {
                    btn.addEventListener('click', () => {
                        const picked = btn.getAttribute('data-topic') || '__all__';
                        const deskId = btn.getAttribute('data-desk-id') || el.id;
                        if (!deskId) return;
                        if (picked === '__all__' || _morningTopicFilters[deskId] === picked) {
                            _morningTopicFilters[deskId] = null;
                        } else {
                            _morningTopicFilters[deskId] = picked;
                        }
                        renderContinuousBroadsheet(el, list, emptyMsg, opts);
                        if (el.getBoundingClientRect().top < 72) {
                            const scrollTarget = el.closest('.np-desk') || el;
                            scrollTarget.scrollIntoView({ behavior: 'smooth', block: 'start' });
                        }
                    });
                });
            }

            // Stage D: Bottom-flush flex micro-justification for tight residual gaps
            applyBottomFlushJustification(colsArr, 60);

            return { colsWrap, colsArr, colLastTopic, reserveByTopic, usedIds, isRtl, showSotaBadge, maxCols };
        };

        const renderMainStory = (ms) => {
            if (!mainStoryEl) return;
            if (!ms || !ms.headline) {
                mainStoryEl.innerHTML = '<div class="np-empty">No Main Story built yet. Run <code>python scripts/build_morning_news.py</code> to generate today&rsquo;s lead report.</div>';
                return;
            }
            const href = ms.lead_url ? escapeHtml(ms.lead_url) : '#';
            const metaBits = [
                ms.lead_source ? escapeHtml(ms.lead_source) : '',
                ms.primary_topic ? escapeHtml(ms.primary_topic) : '',
                ms.published_at ? escapeHtml(String(ms.published_at).slice(0, 16)) : '',
            ].filter(Boolean).join(' &middot; ');
            const paras = String(ms.long_brief || '').split(/\n{2,}/).map(p => p.trim()).filter(Boolean)
                .map(p => `<p>${escapeHtml(p)}</p>`).join('');
            const takeaways = Array.isArray(ms.key_takeaways) ? ms.key_takeaways.filter(Boolean) : [];
            const arc = Array.isArray(ms.story_arc) ? ms.story_arc.filter(s => s && s.phase && s.detail) : [];
            const links = Array.isArray(ms.related_links) ? ms.related_links.filter(l => l && l.title) : [];
            const hasImg = Boolean(ms.image_url);

            mainStoryEl.innerHTML = `
                <article class="np-main-card">
                    <div class="np-main-photo-wrap">
                        <div class="np-main-photo-fallback" id="np-main-photo-fb">
                            <i class="fas fa-newspaper" style="font-size:2rem;opacity:.4"></i>
                            <span>${escapeHtml(ms.kicker || 'Major Headline')}</span>
                        </div>
                        ${hasImg ? `<img id="np-main-photo-img" class="np-main-photo" src="${escapeHtml(ms.image_url)}" alt="${escapeHtml(ms.headline)}" loading="eager" />` : ''}
                        <span class="np-main-badge">${escapeHtml(ms.kicker || 'Main Story')}</span>
                        ${(ms.image_caption || ms.image_credit) ? `
                            <div class="np-main-caption">
                                <span>${escapeHtml(ms.image_caption || '')}</span>
                                <span>${escapeHtml(ms.image_credit || '')}</span>
                            </div>` : ''}
                    </div>
                    <div class="np-main-content">
                        <div>
                            <div class="np-main-kicker">${escapeHtml(ms.kicker || 'Main Story')}</div>
                            <a class="np-main-hl" href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(ms.headline)}</a>
                            ${ms.subheadline ? `<p class="np-main-deck">${escapeHtml(ms.subheadline)}</p>` : ''}
                        </div>
                        ${metaBits ? `<div class="np-main-meta">${metaBits}</div>` : ''}
                        ${paras ? `<div class="np-main-brief">${paras}</div>` : ''}
                        ${ms.why_it_matters ? `<div class="np-main-why"><strong>Why It Matters</strong>${escapeHtml(ms.why_it_matters)}</div>` : ''}
                        ${(takeaways.length || arc.length) ? `
                            <div class="np-main-lower">
                                ${takeaways.length ? `
                                    <div class="np-main-panel">
                                        <h4>Key Takeaways</h4>
                                        <ul class="np-main-takeaways">${takeaways.map(t => `<li>${escapeHtml(t)}</li>`).join('')}</ul>
                                    </div>` : ''}
                                ${arc.length ? `
                                    <div class="np-main-panel">
                                        <h4>Story Arc &amp; Timeline</h4>
                                        <div class="np-arc-list">
                                            ${arc.map(st => `
                                                <div class="np-arc-step">
                                                    <div class="np-arc-phase">${escapeHtml(st.phase)}</div>
                                                    <div class="np-arc-detail">${escapeHtml(st.detail)}</div>
                                                </div>`).join('')}
                                        </div>
                                    </div>` : ''}
                            </div>` : ''}
                        ${(ms.lead_url || links.length) ? `
                            <div class="np-main-links">
                                <div class="np-main-links-head">Sources &amp; Related Reporting</div>
                                ${ms.lead_url ? `<div class="np-main-link-item"><a href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(ms.headline)}</a><span class="np-main-link-src">${escapeHtml(ms.lead_source || 'Primary Source')} · Lead Report</span></div>` : ''}
                                ${links.map(lk => `<div class="np-main-link-item"><a href="${escapeHtml(lk.url || '#')}" target="_blank" rel="noopener noreferrer">${escapeHtml(lk.title)}</a><span class="np-main-link-src">${escapeHtml([lk.source_name, lk.published_at ? String(lk.published_at).slice(0, 16) : ''].filter(Boolean).join(' · '))}</span></div>`).join('')}
                            </div>` : ''}
                    </div>
                </article>`;

            if (hasImg) {
                const imgEl = document.getElementById('np-main-photo-img');
                const fbEl = document.getElementById('np-main-photo-fb');
                if (imgEl) {
                    const markLoaded = () => {
                        imgEl.classList.add('is-loaded');
                        if (fbEl) fbEl.style.display = 'none';
                        if (typeof renderMorningSportsWidget === 'function') renderMorningSportsWidget();
                    };
                    if (imgEl.complete && imgEl.naturalWidth > 0) {
                        markLoaded();
                    } else {
                        imgEl.onload = markLoaded;
                    }
                }
            }
        };

        renderMainStory(mn.main_story || null);
        // Re-balance Sports Desk headline count against rendered Main Story height
        renderMorningSportsWidget();

        renderContinuousBroadsheet(
            globalEl,
            (cats.global || []).slice(0, 60),
            'No global edition items yet. Run <code>python scripts/build_morning_news.py</code> to fetch from <code>newssources</code>.',
            { maxCols: 4, primaryPerTopic: 8, showJumpBar: true, idPrefix: 'global-topic-', fallbackTopic: 'Geopolitics & Diplomacy' }
        );

        renderContinuousBroadsheet(
            regionalEl,
            (cats.regional || []).slice(0, 60),
            'No US or MENA regional news in this edition yet.',
            { maxCols: 4, primaryPerTopic: 6, showJumpBar: true, idPrefix: 'reg-topic-', fallbackTopic: 'US Politics & Policy' }
        );

        renderContinuousBroadsheet(
            usEl,
            (cats.local_us || []).slice(0, 48),
            'No local Texas items in this edition yet.',
            { maxCols: 3, primaryPerTopic: 8, showJumpBar: true, idPrefix: 'tx-topic-', fallbackTopic: 'Dallas, Denton, Austin & Houston' }
        );
        renderContinuousBroadsheet(
            egEl,
            (cats.local_eg || []).slice(0, 60),
            'لا توجد أخبار مصرية عربية أصلية في هذه النسخة بعد.',
            { isRtl: true, maxCols: 4, primaryPerTopic: 6, showJumpBar: true, idPrefix: 'eg-topic-', fallbackTopic: 'السياسة والحكومة' }
        );

        renderContinuousBroadsheet(
            techEl,
            (cats.tech || []).slice(0, 48),
            'No Tech, AI &amp; Industry items in this edition yet.',
            { maxCols: 3, primaryPerTopic: 6, showJumpBar: true, idPrefix: 'tech-topic-', fallbackTopic: 'AI, LLMs & Platforms' }
        );

        renderContinuousBroadsheet(
            healthEl,
            (cats.health || []).slice(0, 40),
            'No Health &amp; Wellness items in this edition yet.',
            { maxCols: 3, primaryPerTopic: 6, showJumpBar: true, idPrefix: 'health-topic-', fallbackTopic: 'Medicine, Clinical Care & Public Health' }
        );

        renderContinuousBroadsheet(
            faithEl,
            (cats.faith || []).slice(0, 40),
            'No faith &amp; religion items in this edition yet. Run <code>python scripts/build_morning_news.py --fetch-faith-culture-only</code>.',
            { maxCols: 3, primaryPerTopic: 6, showJumpBar: true, idPrefix: 'faith-topic-', fallbackTopic: 'Islamic Scholarship & Ethics' }
        );

        renderContinuousBroadsheet(
            cultureEl,
            (cats.culture || []).slice(0, 40),
            'No culture &amp; poetry items in this edition yet. Run <code>python scripts/build_morning_news.py --fetch-faith-culture-only</code>.',
            { maxCols: 3, primaryPerTopic: 6, showJumpBar: true, idPrefix: 'culture-topic-', fallbackTopic: 'Literature, Books & Essays' }
        );

        renderContinuousBroadsheet(
            personalEl,
            (cats.personal_admin || []).slice(0, 28),
            'No personal or administrative email briefs yet. Configure <code>GMAIL_BRIDGE_URL</code> and <code>GMAIL_BRIDGE_TOKEN</code> in <code>data/.env</code>.',
            { maxCols: 3, primaryPerTopic: 6, showJumpBar: true, idPrefix: 'pa-topic-', fallbackTopic: 'Personal & Logistics' }
        );

        if (sciEl) {
            let unifiedSci = [];
            if (Array.isArray(cats.science) && cats.science.length) {
                unifiedSci = cats.science;
            } else {
                const seen = new Set();
                (cats.science_latest || []).concat(cats.science_sota || []).forEach((it) => {
                    const key = String(it.title || '').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 70);
                    if (key && seen.has(key)) return;
                    if (key) seen.add(key);
                    unifiedSci.push(it);
                });
            }
            renderContinuousBroadsheet(
                sciEl,
                unifiedSci.slice(0, 112),
                'No research papers or scholarly news cached in this edition yet.',
                {
                    maxCols: 4,
                    primaryPerTopic: 8,
                    showJumpBar: true,
                    showSotaBadge: true,
                    idPrefix: 'sci-topic-',
                    fallbackTopic: 'Natural, Climate & Behavioral Sciences',
                }
            );
        }
        renderMorningAgendaBrief(getStoredTasks());
    }

    // ---- Right Sidebar Live Sports & Match Results Widget ------------------------
    let _morningSportsFilter = 'all';
    let _liveSportScores = [];
    let _liveScoresFetchedAt = 0;
    let _resizeNewsTimer = null;

    async function fetchJsonWithTimeout(url, timeoutMs = 8000) {
        const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
        try {
            const resp = await fetch(url, ctrl ? { signal: ctrl.signal } : {});
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            return await resp.json();
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    function parseEspnScoreboard(data, sportLabel, leagueLabel, limit = 4) {
        const events = Array.isArray(data && data.events) ? data.events : [];
        const out = [];
        for (const ev of events) {
            if (out.length >= limit) break;
            const comp = (ev.competitions && ev.competitions[0]) || null;
            const competitors = (comp && Array.isArray(comp.competitors)) ? comp.competitors : [];
            if (competitors.length < 2) continue;
            const home = competitors.find(c => c.homeAway === 'home') || competitors[0];
            const away = competitors.find(c => c.homeAway === 'away') || competitors[1];
            const st = (ev.status && ev.status.type) || {};
            const state = String(st.state || '').toLowerCase();
            const shortDetail = String(st.shortDetail || st.description || '').trim();
            const hScore = home.score !== undefined ? String(home.score) : '';
            const aScore = away.score !== undefined ? String(away.score) : '';
            out.push({
                sport: sportLabel,
                league: leagueLabel,
                homeAbbr: (home.team && (home.team.abbreviation || home.team.shortDisplayName)) || 'HOME',
                awayAbbr: (away.team && (away.team.abbreviation || away.team.shortDisplayName)) || 'AWAY',
                homeScore: hScore,
                awayScore: aScore,
                homeWin: Boolean(home.winner),
                awayWin: Boolean(away.winner),
                state: state,
                statusText: shortDetail || (state === 'post' ? 'FINAL' : (state === 'in' ? 'LIVE' : 'UPCOMING')),
                url: (ev.links && ev.links[0] && ev.links[0].href) || ''
            });
        }
        return out;
    }

    async function fetchLiveEspnScoreboards() {
        const sources = [
            { url: 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard', sport: 'Basketball', league: 'NBA', limit: 4 },
            { url: 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard', sport: 'American Football', league: 'NFL', limit: 4 },
            { url: 'https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard', sport: 'American Football', league: 'NCAAF', limit: 3 },
            { url: 'https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard', sport: 'Soccer', league: 'EPL', limit: 3 },
            { url: 'https://site.api.espn.com/apis/site/v2/sports/soccer/uefa.champions/scoreboard', sport: 'Soccer', league: 'UCL', limit: 3 }
        ];
        const settled = await Promise.allSettled(
            sources.map(s => fetchJsonWithTimeout(s.url, 8000).then(d => parseEspnScoreboard(d, s.sport, s.league, s.limit)))
        );
        const combined = [];
        settled.forEach(res => {
            if (res.status === 'fulfilled' && Array.isArray(res.value)) {
                combined.push(...res.value);
            }
        });
        // Sort live first, then final, then upcoming
        const rankState = (st) => (st === 'in' ? 0 : (st === 'post' ? 1 : 2));
        combined.sort((a, b) => rankState(a.state) - rankState(b.state));
        return combined;
    }

    function renderMorningSportsWidget() {
        const bar = document.getElementById('sports-filter-bar');
        const scoreWrap = document.getElementById('sports-scoreboard-wrap');
        const scoreGrid = document.getElementById('sports-scoreboard-grid');
        const listEl = document.getElementById('sports-headlines-list');
        if (!scoreGrid && !listEl) return;

        if (bar) {
            bar.querySelectorAll('.np-sport-pill').forEach(btn => {
                btn.classList.toggle('is-on', btn.getAttribute('data-sport') === _morningSportsFilter);
            });
        }

        // 1. Live & recent match scoreboards (Soccer, Basketball & American Football)
        const filteredAllScores = _liveSportScores.filter(m => _morningSportsFilter === 'all' || m.sport === _morningSportsFilter);
        const renderScoreTile = (m) => {
            const stCls = m.state === 'in' ? 'is-live' : (m.state === 'post' ? 'is-final' : '');
            const inner = `
                <div class="np-score-top">
                    <span>${escapeHtml(m.league)}</span>
                    <span class="np-score-status ${stCls}">${escapeHtml(m.statusText)}</span>
                </div>
                <div class="np-score-line ${m.awayWin ? 'is-win' : ''}"><span>${escapeHtml(m.awayAbbr)}</span><span class="sc">${escapeHtml(m.state === 'pre' ? '-' : m.awayScore)}</span></div>
                <div class="np-score-line ${m.homeWin ? 'is-win' : ''}"><span>${escapeHtml(m.homeAbbr)}</span><span class="sc">${escapeHtml(m.state === 'pre' ? '-' : m.homeScore)}</span></div>
            `;
            return m.url
                ? `<a class="np-score-tile" href="${escapeHtml(m.url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;display:block;">${inner}</a>`
                : `<div class="np-score-tile">${inner}</div>`;
        };
        const showScores = _morningSportsFilter === 'all' || _morningSportsFilter === 'Soccer' || _morningSportsFilter === 'Basketball' || _morningSportsFilter === 'American Football';
        if (scoreWrap && scoreGrid) {
            scoreWrap.classList.toggle('hidden', !showScores);
            if (showScores) {
                const initialScores = filteredAllScores.slice(0, 6);
                if (!initialScores.length) {
                    scoreGrid.innerHTML = `<div class="np-empty" style="grid-column:1/-1;padding:10px 6px;margin-top:2px;font-size:.74rem;">${_liveScoresFetchedAt ? 'No active match scores right now.' : 'Loading live scoreboards...'}</div>`;
                } else {
                    scoreGrid.innerHTML = initialScores.map(renderScoreTile).join('');
                }
            }
        }

        // 2. Headlines & tournament results across Soccer, Basketball, American Football, Ping Pong & Karate
        if (listEl) {
            const mn = getConsolidatedMorningNews();
            const allSports = (mn && mn.categories && Array.isArray(mn.categories.sports)) ? mn.categories.sports : [];
            let chosen = [];
            if (_morningSportsFilter === 'all') {
                // Balanced round-robin across all 5 sports so none is crowded out
                const order = ['Soccer', 'Basketball', 'American Football', 'Ping Pong', 'Karate'];
                const bySport = Object.fromEntries(order.map(s => [s, allSports.filter(x => x.topic_tag === s)]));
                const maxRounds = Math.max(0, ...order.map(s => bySport[s].length));
                for (let round = 0; round < maxRounds; round++) {
                    order.forEach(s => {
                        if (bySport[s][round]) chosen.push(bySport[s][round]);
                    });
                }
            } else {
                chosen = allSports.filter(x => x.topic_tag === _morningSportsFilter);
            }

            const renderSportRow = (it) => {
                const meta = [it.source_name, formatNewsDisplayDate(it)].filter(Boolean).join(' · ');
                const idAttr = (it && it.id !== undefined && it.id !== null && it.id !== '')
                    ? ` data-news-id="${escapeHtml(String(it.id))}"`
                    : '';
                return `
                    <div class="np-sport-row"${idAttr}>
                        <span class="np-sport-badge">${escapeHtml(it.topic_tag || 'Sports')}</span>
                        <a href="${escapeHtml(it.url || '#')}" target="_blank" rel="noopener noreferrer">${escapeHtml(it.title || '')}</a>
                        ${meta ? `<div class="np-sport-meta">${escapeHtml(meta)}</div>` : ''}
                    </div>`;
            };

            if (!chosen.length) {
                listEl.innerHTML = `<div class="np-empty" style="padding:10px 6px;margin-top:2px;font-size:.74rem;">No ${_morningSportsFilter === 'all' ? 'sports' : escapeHtml(_morningSportsFilter)} headlines cached yet. Run <code>build_morning_news.py</code>.</div>`;
            } else {
                const mainDesk = document.getElementById('news-main-story-desk');
                const sidebar = document.getElementById('news-right-sidebar');
                const canBalance = Boolean(
                    mainDesk && sidebar
                    && window.innerWidth >= 1024
                    && isMorningNewsVisible()
                    && mainDesk.getBoundingClientRect().height > 200
                );

                // Register every sports headline for Story Inspector hover popover
                chosen.forEach(it => {
                    if (it && it.id != null && typeof _morningNewsItemMap !== 'undefined') {
                        _morningNewsItemMap.set(String(it.id), it);
                    }
                });

                if (!canBalance) {
                    listEl.innerHTML = chosen.slice(0, 12).map(renderSportRow).join('');
                } else {
                    const targetH = mainDesk.getBoundingClientRect().height;
                    let idx = Math.min(8, chosen.length);
                    listEl.innerHTML = chosen.slice(0, idx).map(renderSportRow).join('');

                    // Add extra live scoreboard tiles (up to 10) first if sidebar has significant room
                    if (showScores && scoreGrid && filteredAllScores.length > 6) {
                        let sIdx = 6;
                        while (sIdx < Math.min(10, filteredAllScores.length) && sidebar.getBoundingClientRect().height < targetH - 120) {
                            // Append in pairs to keep the 2-column scoreboard grid visually balanced
                            const pairEnd = Math.min(10, filteredAllScores.length, sIdx + 2);
                            const addedHtml = filteredAllScores.slice(sIdx, pairEnd).map(renderScoreTile).join('');
                            scoreGrid.insertAdjacentHTML('beforeend', addedHtml);
                            sIdx = pairEnd;
                        }
                    }

                    // Dynamically append sports headlines until right sidebar matches Main Story height
                    while (idx < chosen.length && sidebar.getBoundingClientRect().height < targetH - 28) {
                        listEl.insertAdjacentHTML('beforeend', renderSportRow(chosen[idx]));
                        const newH = sidebar.getBoundingClientRect().height;
                        if (newH > targetH + 38 && idx >= 6) {
                            if (listEl.lastElementChild) listEl.lastElementChild.remove();
                            break;
                        }
                        idx++;
                    }
                }
            }
        }
    }

    window.setMorningSportsFilter = function (sport) {
        _morningSportsFilter = sport || 'all';
        renderMorningSportsWidget();
    };

    window.refreshMorningSports = async function (force = false) {
        const now = Date.now();
        if (!force && _liveScoresFetchedAt && (now - _liveScoresFetchedAt) < 10 * 60 * 1000) {
            renderMorningSportsWidget();
            return;
        }
        try {
            const scores = await fetchLiveEspnScoreboards();
            _liveSportScores = scores;
            _liveScoresFetchedAt = Date.now();
        } catch (e) {
            _liveScoresFetchedAt = Date.now();
        }
        renderMorningSportsWidget();
        // Re-balance top Global hero height once Sports widget height settles
        scheduleMorningNewsLayout();
    };

    function initMorningSportsWidget() {
        renderMorningSportsWidget();
        window.refreshMorningSports(false);
    }

    // ---- Daily Hiking & Photography Feature Widget (live from newssources) ----
    const _trailImgCache = new Map();
    let _trailSpotIndex = 0;

    function getLiveTrailDeck() {
        const mn = getConsolidatedMorningNews();
        const rawList = [];
        const seenKeys = new Set();
        const pushUnique = (entry) => {
            if (!entry || !entry.title) return;
            const k = String(entry.source_url || entry.url || entry.title || '').trim().toLowerCase();
            if (!k || seenKeys.has(k)) return;
            seenKeys.add(k);
            rawList.push(entry);
        };

        if (mn && mn.hiking_feature && mn.hiking_feature.title) {
            pushUnique({
                kind: 'feature',
                edition_date: mn.hiking_feature.edition_date || '',
                title: mn.hiking_feature.title,
                location: mn.hiking_feature.location || 'Field Dispatch',
                region: mn.hiking_feature.region || 'Live Feature',
                trail_name: mn.hiking_feature.trail_name || '',
                summary: mn.hiking_feature.summary || '',
                photo_tip: mn.hiking_feature.photo_tip || '',
                source_name: mn.hiking_feature.source_name || 'Hiking Feed',
                source_url: mn.hiking_feature.source_url || '',
                published_at: mn.hiking_feature.published_at || '',
                image_url: mn.hiking_feature.image_url || '',
                image_caption: mn.hiking_feature.image_caption || '',
                image_credit: mn.hiking_feature.image_credit || mn.hiking_feature.source_name || '',
                maps_query: mn.hiking_feature.maps_query || '',
                wiki_url: mn.hiking_feature.wiki_url || '',
            });
        }
        const hist = (mn && Array.isArray(mn.hiking_history)) ? mn.hiking_history : [];
        hist.forEach(h => pushUnique({
            kind: 'history',
            edition_date: h.edition_date || '',
            title: h.title || '',
            location: h.location || 'Archive Feature',
            region: h.region || h.edition_date || 'Archive',
            trail_name: h.trail_name || '',
            summary: h.summary || '',
            photo_tip: h.photo_tip || '',
            source_name: h.source_name || 'Hiking Feed',
            source_url: h.source_url || '',
            published_at: h.published_at || '',
            image_url: h.image_url || '',
            image_caption: h.image_caption || '',
            image_credit: h.image_credit || h.source_name || '',
            maps_query: h.maps_query || '',
            wiki_url: h.wiki_url || '',
        }));

        const catItems = ((mn && mn.categories && Array.isArray(mn.categories.hiking))
            ? mn.categories.hiking
            : ((mn && Array.isArray(mn.hiking_news)) ? mn.hiking_news : []))
            .slice()
            .sort(compareNewsByDateThenMatch);
        catItems.forEach(it => pushUnique({
            kind: 'dispatch',
            id: it.id,
            edition_date: it.edition_date || '',
            title: it.title || '',
            location: it.topic_tag || 'Trails & Outdoors',
            region: it.source_name || 'Hiking Feed',
            trail_name: '',
            summary: it.brief_summary || '',
            photo_tip: 'Arrive 30–45 minutes before sunrise or sunset for warm side light across terrain; shoot at f/8–f/11 for crisp foreground-to-horizon detail.',
            source_name: it.source_name || 'Hiking Feed',
            source_url: it.url || '',
            published_at: it.published_at || '',
            image_url: it.image_url || '',
            image_caption: '',
            image_credit: it.source_name || 'Wikimedia Commons',
            maps_query: '',
            wiki_url: '',
        }));
        return { deck: rawList, dispatches: catItems };
    }

    async function loadTrailWikiImage(wikiQuery) {
        const key = String(wikiQuery || '').trim();
        if (!key) return { url: '', pageUrl: '' };
        if (_trailImgCache.has(key)) return _trailImgCache.get(key);
        try {
            const sUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(key)}&srlimit=3&format=json&origin=*`;
            const sData = await fetchJsonWithTimeout(sUrl, 8000);
            const hits = (sData && sData.query && sData.query.search) ? sData.query.search : [];
            for (const h of hits) {
                const title = String((h && h.title) || '').trim();
                if (!title) continue;
                const enc = encodeURIComponent(title.replace(/\s+/g, '_'));
                const data = await fetchJsonWithTimeout(`https://en.wikipedia.org/api/rest_v1/page/summary/${enc}`, 8000);
                const url = (data && data.originalimage && data.originalimage.source) || (data && data.thumbnail && data.thumbnail.source) || '';
                if (url) {
                    const info = {
                        url,
                        pageUrl: (data && data.content_urls && data.content_urls.desktop && data.content_urls.desktop.page) || `https://en.wikipedia.org/wiki/${enc}`,
                        credit: `Wikimedia Commons / Wikipedia (${title})`,
                    };
                    _trailImgCache.set(key, info);
                    return info;
                }
            }
        } catch (e) { }
        const fallback = { url: '', pageUrl: `https://en.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(key)}`, credit: '' };
        _trailImgCache.set(key, fallback);
        return fallback;
    }

    function renderDailyTrailWidget() {
        const body = document.getElementById('trail-feature-body');
        if (!body) return;
        const { deck, dispatches } = getLiveTrailDeck();
        if (!deck.length) {
            body.innerHTML = `<div class="np-empty" style="padding:24px;">No live hiking &amp; outdoor photography items loaded yet. Run <code>python scripts/build_morning_news.py --fetch-hiking-only</code> to pull AllTrails, Backpacker, Outside, NPS, PetaPixel &amp; Wikimedia Commons.</div>`;
            return;
        }
        if (_trailSpotIndex < 0 || _trailSpotIndex >= deck.length) _trailSpotIndex = 0;
        const spot = deck[_trailSpotIndex];
        const isToday = _trailSpotIndex === 0;
        const todayBtn = document.getElementById('trail-today-btn');
        if (todayBtn) todayBtn.classList.toggle('is-on', isToday);

        const mapsUrl = spot.maps_query ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(spot.maps_query)}` : '';
        const wikiUrl = spot.wiki_url || '';
        const srcUrl = spot.source_url || '';
        const dateLabel = isToday ? 'Today’s Live Feature' : (spot.kind === 'history' ? `Archive · ${spot.edition_date}` : `Dispatch ${_trailSpotIndex + 1} of ${deck.length}`);
        const badgeText = [dateLabel, spot.region].filter(Boolean).join(' · ');
        const directImg = String(spot.image_url || '').trim();
        const fallbackQuery = spot.title.replace(/[-–—:|].*$/, '').trim() || 'National Park landscape';
        const cached = directImg ? { url: directImg, pageUrl: wikiUrl, credit: spot.image_credit || spot.source_name } : _trailImgCache.get(fallbackQuery);
        const pubShort = spot.published_at ? String(spot.published_at).replace(/T.*$/, '').replace(/\s+\d{2}:\d{2}.*$/, '').slice(0, 16) : '';

        // Related live dispatches grid below the single image feature (max 6)
        const dispatchSlice = dispatches
            .filter(d => String(d.url || '') !== String(srcUrl || ''))
            .slice(0, 6);
        dispatchSlice.forEach(d => {
            if (d && d.id != null && typeof _morningNewsItemMap !== 'undefined') {
                _morningNewsItemMap.set(String(d.id), d);
            }
        });
        const dispatchesHtml = dispatchSlice.length ? `
            <div class="np-trail-dispatches">
                <div class="np-trail-dispatch-head">
                    <span><i class="fas fa-compass" style="margin-right:5px"></i>Latest From Your Hiking Sources</span>
                    <span class="np-trail-src-count">${dispatchSlice.length} of ${dispatches.length} stories</span>
                </div>
                <div class="np-trail-dispatch-grid">
                    ${dispatchSlice.map(d => {
                        const dDate = d.published_at ? String(d.published_at).replace(/T.*$/, '').replace(/\s+\d{2}:\d{2}.*$/, '').slice(0, 16) : (d.edition_date || '');
                        return `
                            <article class="np-item np-trail-dispatch-item" data-news-id="${escapeHtml(String(d.id || ''))}">
                                <div class="np-trail-dispatch-meta">
                                    <span>${escapeHtml(d.source_name || 'Hiking')}</span>
                                    <span>${escapeHtml(dDate)}</span>
                                </div>
                                <a class="np-trail-dispatch-title" href="${escapeHtml(d.url || '#')}" target="_blank" rel="noopener noreferrer">${escapeHtml(d.title || '')}</a>
                            </article>
                        `;
                    }).join('')}
                </div>
            </div>
        ` : '';

        body.innerHTML = `
            <div class="np-trail-grid">
                <div class="np-trail-photo-wrap">
                    <div class="np-trail-photo-fallback" id="trail-photo-fallback" ${cached && cached.url ? 'style="display:none"' : ''}>
                        <i class="fas fa-mountain" style="font-size:1.8rem;opacity:.45"></i>
                        <span>${escapeHtml(spot.source_name || 'Field Dispatch')}</span>
                    </div>
                    <img id="trail-photo-img" class="np-trail-photo ${cached && cached.url ? 'is-loaded' : ''}" alt="${escapeHtml(spot.title)}" ${cached && cached.url ? `src="${escapeHtml(cached.url)}"` : ''} loading="lazy" />
                    <span class="np-trail-badge">${escapeHtml(badgeText)}</span>
                    <div class="np-trail-caption">
                        <span><i class="fas fa-newspaper" style="margin-right:4px"></i>${escapeHtml(spot.source_name || 'Hiking Source')}</span>
                        <span id="trail-photo-credit">${escapeHtml((cached && cached.credit) || spot.image_credit || 'Live Feed')}</span>
                    </div>
                </div>
                <div class="np-trail-body">
                    <div>
                        <div class="np-trail-loc">${escapeHtml(spot.location || 'Field Dispatch')}${pubShort ? ` · ${escapeHtml(pubShort)}` : ''}</div>
                        <h3 class="np-trail-title">${escapeHtml(spot.title)}</h3>
                        ${spot.trail_name ? `<div class="np-trail-sub">${escapeHtml(spot.trail_name)}</div>` : ''}
                        <div class="np-trail-meta-row">
                            <span class="np-trail-pill"><i class="fas fa-rss"></i>${escapeHtml(spot.source_name)}</span>
                            <span class="np-trail-pill"><i class="fas fa-layer-group"></i>${_trailSpotIndex + 1} / ${deck.length} live</span>
                        </div>
                    </div>
                    <p class="np-trail-desc">${escapeHtml(spot.summary || '')}</p>
                    ${spot.photo_tip ? `
                        <div class="np-trail-tip">
                            <strong><i class="fas fa-camera" style="margin-right:4px"></i>Photography Tip</strong>
                            ${escapeHtml(spot.photo_tip)}
                        </div>
                    ` : ''}
                    <div class="np-trail-actions">
                        ${srcUrl ? `<a class="np-trail-link" href="${escapeHtml(srcUrl)}" target="_blank" rel="noopener noreferrer"><i class="fas fa-external-link-alt"></i>Read Story</a>` : ''}
                        ${mapsUrl ? `<a class="np-trail-link" href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener noreferrer"><i class="fas fa-map"></i>Open in Maps</a>` : ''}
                        ${wikiUrl ? `<a class="np-trail-link" id="trail-wiki-link" href="${escapeHtml(wikiUrl)}" target="_blank" rel="noopener noreferrer"><i class="fas fa-book-open"></i>Wikipedia</a>` : `<a class="np-trail-link" id="trail-wiki-link" href="#" target="_blank" rel="noopener noreferrer" style="display:none"><i class="fas fa-book-open"></i>Wikipedia</a>`}
                    </div>
                </div>
            </div>
            ${dispatchesHtml}
        `;

        if (!directImg && !cached) {
            const requestedIdx = _trailSpotIndex;
            loadTrailWikiImage(fallbackQuery).then(info => {
                if (_trailSpotIndex !== requestedIdx) return;
                const imgEl = document.getElementById('trail-photo-img');
                const wkEl = document.getElementById('trail-wiki-link');
                const fbEl = document.getElementById('trail-photo-fallback');
                const crEl = document.getElementById('trail-photo-credit');
                if (wkEl && info.pageUrl) { wkEl.href = info.pageUrl; wkEl.style.display = 'inline-flex'; }
                if (crEl && info.credit) crEl.textContent = info.credit;
                if (imgEl && info.url) {
                    imgEl.onload = () => {
                        imgEl.classList.add('is-loaded');
                        if (fbEl) fbEl.style.display = 'none';
                    };
                    imgEl.src = info.url;
                }
            });
        }
    }

    window.stepDailyTrailSpot = function (delta) {
        const { deck } = getLiveTrailDeck();
        if (!deck.length) return;
        _trailSpotIndex = (_trailSpotIndex + delta + deck.length) % deck.length;
        renderDailyTrailWidget();
    };

    window.randomDailyTrailSpot = function () {
        const { deck } = getLiveTrailDeck();
        if (deck.length <= 1) return;
        let next = _trailSpotIndex;
        while (next === _trailSpotIndex) {
            next = Math.floor(Math.random() * deck.length);
        }
        _trailSpotIndex = next;
        renderDailyTrailWidget();
    };

    window.resetDailyTrailSpot = function () {
        _trailSpotIndex = 0;
        renderDailyTrailWidget();
    };

    function initDailyTrailWidget() {
        renderDailyTrailWidget();
    }

    window.setConsolidatedScienceTab = function () {
        scheduleMorningNewsLayout();
    };

    window.__onMorningNewsShown = function () {
        try {
            setNewsDate();
            initStoryHoverPopover();
            renderNewsAgenda(getStoredTasks());
            initMorningSportsWidget();
            initDailyTrailWidget();
            scheduleMorningNewsLayout();
        } catch (e) { }
    };

    window.__initDashboardIntelWidgets = function () {
        try {
            setNewsDate();
            initStoryHoverPopover();
            renderNewsAgenda(getStoredTasks());
            initMorningSportsWidget();
            initDailyTrailWidget();
            scheduleMorningNewsLayout();
        } catch (e) {
            console.warn('[Morning News] init', e);
        }
        // Keep Weather widget intact as requested
        detectDashboardWeatherLocation(false);
    };

    window.addEventListener('resize', () => {
        clearTimeout(_resizeNewsTimer);
        _resizeNewsTimer = setTimeout(() => {
            if (isMorningNewsVisible()) {
                scheduleMorningNewsLayout();
            }
        }, 250);
    });

})();
