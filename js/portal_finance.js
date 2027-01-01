/**
 * Executive Personal Portal — Monarch-Style Finance Hub & Debts/Assets Engine
 *
 * 100% client-side, zero bank linking required.
 * - Parses CSV, TSV, OFX, QFX, QIF, XLSX/XLS (lazy SheetJS), PDF (lazy PDF.js), and JSON backups.
 * - Auto-detects bank formats (Chase, Capital One, Bank of America, Citi, Amex, Discover,
 *   Wells Fargo, Apple Card, PayPal/Venmo, Fidelity/Robinhood/TIAA, NBE/Al Ahly Net, Generic).
 * - Deduplicates via deterministic fingerprints & OFX FITIDs; cleans merchant names; auto-labels
 *   and categorizes with custom priority rules + 70+ built-in smart rules.
 * - Powers interactive Chart.js analytics, Budgets, Recurring detection, Multi-currency FX,
 *   and a full Debts & Assets balance sheet with Avalanche/Snowball payoff simulator.
 */

(function () {
    'use strict';

    const STORAGE_KEY = 'portal_finance_state_v1';
    const CHART_CDN = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js';
    const XLSX_CDN = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
    const PDFJS_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
    const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

    const CURRENCIES = {
        USD: { symbol: '$', label: 'USD' },
        EGP: { symbol: 'E£', label: 'EGP' },
        EUR: { symbol: '€', label: 'EUR' },
        GBP: { symbol: '£', label: 'GBP' },
        CAD: { symbol: 'C$', label: 'CAD' },
        AED: { symbol: 'AED ', label: 'AED' },
        SAR: { symbol: 'SAR ', label: 'SAR' },
    };

    const DEFAULT_FX_TO_USD = {
        USD: 1,
        EGP: 0.020,
        EUR: 1.08,
        GBP: 1.27,
        CAD: 0.73,
        AED: 0.2723,
        SAR: 0.2666,
    };

    const CATEGORIES = [
        // Income
        { name: 'Salary & Payroll', group: 'Income', color: '#10b981', icon: 'fa-briefcase', type: 'income' },
        { name: 'Freelance & Consulting', group: 'Income', color: '#34d399', icon: 'fa-laptop-code', type: 'income' },
        { name: 'Dividends & Interest', group: 'Income', color: '#2dd4bf', icon: 'fa-chart-line', type: 'income' },
        { name: 'Refunds & Credits', group: 'Income', color: '#6ee7b7', icon: 'fa-undo', type: 'income' },
        { name: 'Other Income', group: 'Income', color: '#059669', icon: 'fa-coins', type: 'income' },
        // Housing & Bills
        { name: 'Housing & Rent', group: 'Housing', color: '#38bdf8', icon: 'fa-home', type: 'expense' },
        { name: 'Utilities & Internet', group: 'Housing', color: '#0ea5e9', icon: 'fa-bolt', type: 'expense' },
        { name: 'Phone & Mobile', group: 'Housing', color: '#7dd3fc', icon: 'fa-mobile-alt', type: 'expense' },
        // Food
        { name: 'Groceries', group: 'Food', color: '#f59e0b', icon: 'fa-shopping-basket', type: 'expense' },
        { name: 'Dining & Coffee', group: 'Food', color: '#fb923c', icon: 'fa-utensils', type: 'expense' },
        // Transportation
        { name: 'Gas & Fuel', group: 'Transport', color: '#eab308', icon: 'fa-gas-pump', type: 'expense' },
        { name: 'Rideshare & Transit', group: 'Transport', color: '#facc15', icon: 'fa-car', type: 'expense' },
        { name: 'Auto & Parking', group: 'Transport', color: '#ca8a04', icon: 'fa-parking', type: 'expense' },
        // Lifestyle & Shopping
        { name: 'Shopping & Retail', group: 'Lifestyle', color: '#a855f7', icon: 'fa-shopping-bag', type: 'expense' },
        { name: 'Subscriptions & Software', group: 'Lifestyle', color: '#8b5cf6', icon: 'fa-sync', type: 'expense' },
        { name: 'Entertainment', group: 'Lifestyle', color: '#c084fc', icon: 'fa-film', type: 'expense' },
        { name: 'Travel & Flights', group: 'Lifestyle', color: '#ec4899', icon: 'fa-plane', type: 'expense' },
        { name: 'Personal Care', group: 'Lifestyle', color: '#f472b6', icon: 'fa-spa', type: 'expense' },
        // Health & Protection
        { name: 'Health & Medical', group: 'Health', color: '#f43f5e', icon: 'fa-heartbeat', type: 'expense' },
        { name: 'Insurance', group: 'Health', color: '#fb7185', icon: 'fa-shield-alt', type: 'expense' },
        // Education, Family & Giving
        { name: 'Education & Research', group: 'Growth', color: '#6366f1', icon: 'fa-graduation-cap', type: 'expense' },
        { name: 'Kids & Family', group: 'Growth', color: '#818cf8', icon: 'fa-users', type: 'expense' },
        { name: 'Gifts & Charity', group: 'Growth', color: '#14b8a6', icon: 'fa-hand-holding-heart', type: 'expense' },
        // Financial
        { name: 'Loan & Debt Payments', group: 'Finance', color: '#ef4444', icon: 'fa-hand-holding-usd', type: 'expense' },
        { name: 'Fees & Interest', group: 'Finance', color: '#dc2626', icon: 'fa-percent', type: 'expense' },
        { name: 'Taxes', group: 'Finance', color: '#991b1b', icon: 'fa-file-invoice', type: 'expense' },
        { name: 'Investments & Savings', group: 'Finance', color: '#0284c7', icon: 'fa-piggy-bank', type: 'transfer' },
        { name: 'Transfers & Card Payments', group: 'Transfers', color: '#64748b', icon: 'fa-exchange-alt', type: 'transfer' },
        { name: 'ATM & Cash', group: 'Other', color: '#94a3b8', icon: 'fa-money-bill-wave', type: 'expense' },
        { name: 'Uncategorized', group: 'Other', color: '#6b7280', icon: 'fa-question-circle', type: 'expense' },
    ];

    const CATEGORY_MAP = Object.fromEntries(CATEGORIES.map(c => [c.name, c]));

    // Built-in smart bank keyword rules (lower priority than user's custom rules)
    const BUILTIN_RULES = [
        // Transfers & Card Payments (important to prevent double-counting!)
        { pattern: 'payment thank you|autopay payment|online payment|credit crd epay|chase credit crd|capital one mobile pmt|citi autopay|amex epayment|discover e-payment|bofa credit card|online transfer|xfer |internal transfer|zelle to self|from checking|to savings|to checking|incoming ach transfer|outgoing transfer ipn|incoming transfer ipn', category: 'Transfers & Card Payments', type: 'transfer', labels: ['transfer'] },
        { pattern: 'outgoing transfer fees|account statement charges|admin fees|account opening.*fees|credit fees|cash withdrawal commission|interest adjustment', category: 'Fees & Interest', type: 'auto', labels: ['fee'] },
        { pattern: 'fidelity|robinhood|vanguard|schwab|wealthfront|betterment|tiaa contrib|403\\(b\\)|401\\(k\\)', category: 'Investments & Savings', type: 'transfer', labels: ['investing'] },

        // Income
        { pattern: 'payroll|direct dep|salary|texas woman|twu payroll|state of texas|adp |gusto |workday payroll', category: 'Salary & Payroll', type: 'income', labels: ['payroll'] },
        { pattern: 'dividend|interest paid|interest earned|credit interest|apy |cashback|reward credit|cash reward|statement credit', category: 'Dividends & Interest', type: 'income', labels: ['passive'] },
        { pattern: 'refund|return credit|merchant credit|reimbursement|expense reimb', category: 'Refunds & Credits', type: 'income', labels: ['refund'] },
        { pattern: 'upwork|fiverr|stripe payout|consulting|honorarium|stipend|freelance', category: 'Freelance & Consulting', type: 'income', labels: ['side-income'] },

        // Groceries
        { pattern: 'wholefds|whole foods|trader joe|kroger|h-e-b|heb |aldi|costco|sam\'s club|sams club|sprouts|target groc|walmart|tom thumb|winco|publix|safeway|albertsons|wegmans|carrefour|hyper one|hyper market|elhawary|seoudi|spinneys|metro market|breadfast|kazyon|bim10|bim market|makka market|alban zaher|alarzaq|uladsaid|dar el salam|ncedc', category: 'Groceries', type: 'auto', labels: ['essential', 'food'] },

        // Dining & Coffee
        { pattern: 'starbucks|dutch bros|blue bottle|dunkin|peet\'s|coffee|cafe|espresso|bakery|panera|chipotle|cava|sweetgreen|mcdonald|chick-fil-a|wendy|burger|pizza|sushi|thai|ramen|taco|restaurant|resta\\b|bistro|grill|kitchen|doordash|uber eats|ubereats|grubhub|postmates|talabat|elmenus|instashop|zomato|beano|rubys|damaskino|sham pistachio|tarboush|east asia|elabd|syria for res|nos dasta', category: 'Dining & Coffee', type: 'auto', labels: ['dining'] },

        // Housing & Utilities
        { pattern: 'rent |apartment|leasing|breeze|realpage|appfolio|yardi|mortgage|hoa |property mgmt|escrow', category: 'Housing & Rent', type: 'auto', labels: ['essential', 'fixed'] },
        { pattern: 'electric|txu|reliant|green mountain|oncor|atmos energy|water dept|city of denton|con edison|pge|duke energy|frontier|spectrum|att fiber|comcast|xfinity|google fiber|we internet|telecom egypt|vodafone dsl|orange dsl|orange - home internet|orange egypt|utility|power', category: 'Utilities & Internet', type: 'auto', labels: ['essential', 'fixed'] },
        { pattern: 't-mobile|verizon|at&t|mint mobile|google fi|visible|vodafone|etisalat|orange\\b|cellular|wireless', category: 'Phone & Mobile', type: 'auto', labels: ['fixed'] },

        // Transportation
        { pattern: 'shell|exxon|mobil|chevron|bp |texaco|racetrac|buc-ee|quiktrip|valero|sunoco|murphy usa|costco gas|fuel|gas station|chillout|wataniya', category: 'Gas & Fuel', type: 'auto', labels: ['transport'] },
        { pattern: 'uber(?! eats)|lyft|dart |metro|subway|train|bus fare|careem|indrive|swvl|ntta|tolltag|ezpass|ez-pass|sunpass', category: 'Rideshare & Transit', type: 'auto', labels: ['transport'] },
        { pattern: 'parking|parkmobile|spothero|jiffy lube|autozone|o\'reilly|firestone|discount tire|car wash|dmv|registration|toyota|honda|ford|tesla supercharg', category: 'Auto & Parking', type: 'auto', labels: ['transport'] },

        // Subscriptions & Software
        { pattern: 'netflix|spotify|hulu|disney\\+|disney plus|max\\.com|hbo|apple\\.com/bill|icloud|google one|google cloud|google workspace|youtube|openai|chatgpt|anthropic|claude|github|cursor|vercel|netlify|adobe|microsoft 365|office 365|notion|dropbox|1password|bitwarden|slack|zoom|audible|kindle|nytimes|wsj|washington post|amazon prime|prime video|patreon|substack', category: 'Subscriptions & Software', type: 'auto', labels: ['subscription'] },

        // Shopping & Retail
        { pattern: 'amzn|amazon(?! prime)|best buy|apple store|ikea|home depot|lowe\'s|lowes|target|ebay|etsy|wayfair|nike|adidas|zara|h&m|uniqlo|nordstrom|macy|tj maxx|marshalls|ross|walgreens photo|noon\\.com|jumia|sephora|ulta|chewy|petco|petsmart', category: 'Shopping & Retail', type: 'auto', labels: ['shopping'] },

        // Travel
        { pattern: 'american air|united air|delta air|southwest|jetblue|emirates|qatar air|egyptair|turkish air|lufthansa|british air|airline|airways|airbnb|vrbo|marriott|hilton|hyatt|ihg|hotel|booking\\.com|expedia|kayak|hertz|avis|enterprise|turo|tsa |global entry', category: 'Travel & Flights', type: 'auto', labels: ['travel'] },

        // Health & Insurance
        { pattern: 'cvs|walgreens|rite aid|pharmacy|hospital|clinic|medical|dental|dentist|optom|vision|labcorp|quest diag|urgent care|physician|doctor|therapy|counseling|gym|equinox|planet fitness|la fitness|lifetime|classpass|24 hour fitness|peloton|vezeeta', category: 'Health & Medical', type: 'auto', labels: ['health'] },
        { pattern: 'geico|progressive|state farm|allstate|liberty mutual|usaa|lemonade|insurance|insur |metlife|delta dental|aetna|cigna|unitedhealth|bluecross|bcbstx|humana', category: 'Insurance', type: 'auto', labels: ['fixed', 'essential'] },

        // Education, Research & Growth
        { pattern: 'coursera|udemy|edx|overleaf|springer|elsevier|ieee|acm|nature |wiley|arxiv|tuition|university|textbook|bookstore|conference|workshop|registration fee|linkedin learning|skillshare', category: 'Education & Research', type: 'auto', labels: ['work'] },
        { pattern: 'daycare|school|tuition|babysit|pediatr|toys|lego|carters', category: 'Kids & Family', type: 'auto', labels: ['family'] },
        { pattern: 'donation|charity|zakat|sadaqah|red cross|unicef|islamic relief|gofundme|wikimedia|npr|pbs|gift', category: 'Gifts & Charity', type: 'auto', labels: ['giving'] },

        // Entertainment & Personal Care
        { pattern: 'amc |regal|cinemark|movie|cinema|theater|concert|ticketmaster|stubhub|eventbrite|steam|playstation|xbox|nintendo|golf|bowling|museum|park pass|rei ', category: 'Entertainment', type: 'auto', labels: ['fun'] },
        { pattern: 'barber|salon|haircut|spa|massage|dry clean|laundry|alteration', category: 'Personal Care', type: 'auto', labels: ['personal'] },

        // Loans, Fees & Taxes
        { pattern: 'upstart|sofi loan|navient|mohela|nelnet|aidvantage|student loan|auto loan|loan payment|earnin|affirm|klarna|afterpay', category: 'Loan & Debt Payments', type: 'auto', labels: ['debt'] },
        { pattern: 'late fee|overdraft|annual fee|monthly fee|maintenance fee|service charge|wire fee|foreign transaction|finance charge|interest charge|purchase interest|atm fee|nsf fee', category: 'Fees & Interest', type: 'auto', labels: ['fee'] },
        { pattern: 'irs |treasury|tax payment|turbotax|h&r block|freeTaxUSA|property tax|franchise tax', category: 'Taxes', type: 'auto', labels: ['tax'] },
        { pattern: 'atm withdrawal|cash withdrawal|atm cash|branch withdrawal', category: 'ATM & Cash', type: 'auto', labels: ['cash'] },
    ];

    // -------------------------------------------------------------------------
    // 1. STATE MANAGEMENT
    // -------------------------------------------------------------------------
    function createEmptyState() {
        return {
            version: 1,
            baseCurrency: 'USD',
            fxRates: Object.assign({}, DEFAULT_FX_TO_USD),
            accounts: [],
            transactions: [],
            rules: [],
            budgets: {},
            imports: [],
            assets: [],
            debts: [],
            netWorthSnapshots: [],
            entities: {},
            updatedAt: new Date().toISOString(),
        };
    }

    let state = loadState();
    let activeSubtab = 'overview';
    let selectedEntityKey = null;
    let txSortField = 'date';
    let txSortDir = 'desc';
    let txPage = 1;
    const TX_PAGE_SIZE = 50;
    let selectedTxIds = new Set();
    let stagedImports = []; // Pending parsed statement batches waiting for confirmation
    let payoffStrategy = 'avalanche';
    const charts = {}; // Chart.js instances by canvas ID
    let chartLibPromise = null;
    let xlsxLibPromise = null;
    let pdfLibPromise = null;

    function loadState() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return createEmptyState();
            const parsed = JSON.parse(raw);
            return Object.assign(createEmptyState(), parsed || {}, {
                fxRates: Object.assign({}, DEFAULT_FX_TO_USD, (parsed && parsed.fxRates) || {}),
                accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
                transactions: Array.isArray(parsed.transactions) ? parsed.transactions : [],
                rules: Array.isArray(parsed.rules) ? parsed.rules : [],
                budgets: (parsed.budgets && typeof parsed.budgets === 'object') ? parsed.budgets : {},
                imports: Array.isArray(parsed.imports) ? parsed.imports : [],
                assets: Array.isArray(parsed.assets) ? parsed.assets : [],
                debts: Array.isArray(parsed.debts) ? parsed.debts : [],
                netWorthSnapshots: Array.isArray(parsed.netWorthSnapshots) ? parsed.netWorthSnapshots : [],
                entities: (parsed.entities && typeof parsed.entities === 'object' && !Array.isArray(parsed.entities)) ? parsed.entities : {},
            });
        } catch (e) {
            console.warn('[FinanceHub] Failed to parse localStorage state:', e);
            return createEmptyState();
        }
    }

    function saveState() {
        state.updatedAt = new Date().toISOString();
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        } catch (e) {
            toast('Could not save finance state (storage quota may be full). Export a backup!', 'error');
        }
        updateNavBadges();
    }

    function uid(prefix) {
        return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    }

    function esc(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function toast(msg, level) {
        if (typeof window.showPortalToast === 'function') {
            window.showPortalToast(msg, level || 'info');
            return;
        }
        console.log(`[FinanceHub:${level || 'info'}] ${msg}`);
    }

    function convertToBase(amount, currency) {
        const cur = (currency || state.baseCurrency || 'USD').toUpperCase();
        const base = (state.baseCurrency || 'USD').toUpperCase();
        const num = Number(amount) || 0;
        if (cur === base) return num;
        const rateCurToUsd = Number(state.fxRates[cur] ?? DEFAULT_FX_TO_USD[cur] ?? 1);
        const rateBaseToUsd = Number(state.fxRates[base] ?? DEFAULT_FX_TO_USD[base] ?? 1);
        if (!rateBaseToUsd) return num;
        return (num * rateCurToUsd) / rateBaseToUsd;
    }

    function fmtMoney(amount, currency, showPlus) {
        const cur = (currency || state.baseCurrency || 'USD').toUpperCase();
        const meta = CURRENCIES[cur] || { symbol: cur + ' ' };
        const num = Number(amount) || 0;
        const abs = Math.abs(num).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        if (num < 0) return `-${meta.symbol}${abs}`;
        if (showPlus && num > 0) return `+${meta.symbol}${abs}`;
        return `${meta.symbol}${abs}`;
    }

    function fmtCompact(amount) {
        const cur = (state.baseCurrency || 'USD').toUpperCase();
        const meta = CURRENCIES[cur] || { symbol: '' };
        const n = Number(amount) || 0;
        const sign = n < 0 ? '-' : '';
        const a = Math.abs(n);
        if (a >= 1e6) return `${sign}${meta.symbol}${(a / 1e6).toFixed(2)}M`;
        if (a >= 1e3) return `${sign}${meta.symbol}${(a / 1e3).toFixed(1)}k`;
        return `${sign}${meta.symbol}${a.toFixed(0)}`;
    }

    function todayISO() {
        return new Date().toISOString().slice(0, 10);
    }

    function getCategoryMeta(name) {
        return CATEGORY_MAP[name] || CATEGORY_MAP['Uncategorized'];
    }

    function getAccountById(id) {
        return state.accounts.find(a => a.id === id) || null;
    }

    // -------------------------------------------------------------------------
    // 2. LAZY EXTERNAL LIBRARIES (Chart.js, SheetJS, PDF.js)
    // -------------------------------------------------------------------------
    function loadScriptOnce(src) {
        return new Promise((resolve, reject) => {
            const existing = document.querySelector(`script[src="${src}"]`);
            if (existing) {
                if (existing.getAttribute('data-loaded') === '1') return resolve(true);
                existing.addEventListener('load', () => resolve(true), { once: true });
                existing.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)), { once: true });
                return;
            }
            const s = document.createElement('script');
            s.src = src;
            s.async = true;
            s.onload = () => { s.setAttribute('data-loaded', '1'); resolve(true); };
            s.onerror = () => reject(new Error(`Failed to load ${src}`));
            document.head.appendChild(s);
        });
    }

    async function ensureChartJs() {
        if (window.Chart) return window.Chart;
        if (!chartLibPromise) {
            chartLibPromise = loadScriptOnce(CHART_CDN).then(() => window.Chart).catch(err => {
                chartLibPromise = null;
                console.warn('[FinanceHub] Chart.js load failed:', err);
                return null;
            });
        }
        return chartLibPromise;
    }

    async function ensureXlsx() {
        if (window.XLSX) return window.XLSX;
        if (!xlsxLibPromise) {
            xlsxLibPromise = loadScriptOnce(XLSX_CDN).then(() => window.XLSX).catch(err => {
                xlsxLibPromise = null;
                throw new Error('Could not load Excel parser (SheetJS) from CDN. Check internet connection or export as CSV.');
            });
        }
        return xlsxLibPromise;
    }

    async function ensurePdfJs() {
        if (window.pdfjsLib) return window.pdfjsLib;
        if (!pdfLibPromise) {
            pdfLibPromise = loadScriptOnce(PDFJS_CDN).then(() => {
                if (window.pdfjsLib) {
                    window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
                }
                return window.pdfjsLib;
            }).catch(err => {
                pdfLibPromise = null;
                throw new Error('Could not load PDF parser (PDF.js) from CDN. Check internet connection or export statement as CSV.');
            });
        }
        return pdfLibPromise;
    }

    function destroyChart(id) {
        if (charts[id]) {
            try { charts[id].destroy(); } catch (e) { }
            delete charts[id];
        }
    }

    // -------------------------------------------------------------------------
    // 3. MERCHANT CLEANUP, NORMALIZATION & AUTO-CATEGORIZATION ENGINE
    // -------------------------------------------------------------------------
    function cleanMerchantName(raw) {
        let s = String(raw || '').trim();
        if (!s) return 'Unknown Merchant';
        // Strip leading bank/ACH/card/NBE Meeza noise & trailing DES:/ID:/INDN:/CO ID: blocks
        s = s.replace(/domestic\s+purchases\s+refund\s+using\s+meeza\s+debit[\s\-0-9*]*/gi, ' ');
        s = s.replace(/domestic\s+purchases\s+using\s+meeza\s+debit[\s\-]*/gi, ' ');
        s = s.replace(/purchases\s+using\s+debit\s+card[\s\-]*/gi, ' ');
        s = s.replace(/misc\s+customer\s+debit[\s\-]*/gi, ' ');
        s = s.replace(/(?:paymob|geideae?|fawry(?:pf)?)\s*[\*\-]+\s*/gi, ' ');
        s = s.replace(/~[A-F0-9]{10,}/gi, ' ');
        s = s.replace(/\b(DES|ID|INDN|CO\s*ID|PPD|CCD|WEB|TEL|TRACE|REF|CONF)\s*[:#]\s*[A-Z0-9\-*]+/gi, ' ');
        s = s.replace(/^(POS|DEBIT|CREDIT|ACH\s+DEBIT|ACH\s+CREDIT|ACH\s+DEPOSIT|ACH|DIRECT\s+DEP(?:OSIT)?|CHECKCARD|PURCHASE|RECURRING\s+PAYMENT|RECURRING|DBT\s+CRD|CRD\s+PURCHASE|CRD|VISA|MASTERCARD|EXTRNL|ONLINE\s+PMT|SQ\s*\*|TST\s*\*|PAYPAL\s*\*|SP\s+|PP\s*\*|BT\s*\*|IN\s*\*|DD\s*\*|IC\s*\*|PMNT\s+SENT)\s*/i, '');
        const check = s.toLowerCase();

        // Canonical known entities (prevents multi-statement / ACH / NBE fragmentation!)
        if (/outgoing\s+transfer\s+fees\s+ipn|cash\s+withdrawal\s+commission|account\s+statement\s+charges|admin\s+fees|account\s+opening|credit\s+fees|credit\s+interest|interest\s+adjustment/i.test(check)) return 'National Bank of Egypt';
        if (/cash\s+withdrawal.*nbe\s+atm|cash\s+withdrawal\s+from\s+(?:debit\s+card|meeza)/i.test(check)) return 'NBE ATM';
        if (/incoming\s+ach\s+transfer.*islam/i.test(check)) return 'Islam Ebeid (ACH)';
        if (/orange\s*-?\s*home\s+internet|\borange\b.*\b(giza|mall|nile|eg)\b|fawrypf\*orange|\borange\b/i.test(check) && !/juice/i.test(check)) return 'Orange Egypt';
        if (/breadfast/i.test(check)) return 'Breadfast';
        if (/talabat/i.test(check)) return 'Talabat';
        if (/seoudi/i.test(check)) return 'Seoudi Supermarket';
        if (/kazyon/i.test(check)) return 'Kazyon';
        if (/\bbim10|\bbim\s+market/i.test(check)) return 'BIM Market';
        if (/makka\s+market/i.test(check)) return 'Makka Market';
        if (/elhawary/i.test(check)) return 'ElHawary Hypermarket';
        if (/alban\s+zaher/i.test(check)) return 'Alban Zaher';
        if (/beano'?s|beanosnas/i.test(check)) return "Beano's Cafe";
        if (/ruby'?s/i.test(check)) return "Ruby's Cafe";
        if (/coffee\s+berry/i.test(check)) return 'Coffee Berry';
        if (/damaskino/i.test(check)) return 'Damaskino';
        if (/sham\s+pistachio/i.test(check)) return 'Sham Pistachio';
        if (/tarboush/i.test(check)) return 'Tarboush Takeaway';
        if (/algnani/i.test(check)) return 'Algnani Restaurant';
        if (/syria\s+for\s+res/i.test(check)) return 'Syria Restaurant';
        if (/\belabd\b/i.test(check)) return 'El-Abd Patisserie';
        if (/pizza\s+hut/i.test(check)) return 'Pizza Hut';
        if (/east\s+asia/i.test(check)) return 'East Asia';
        if (/future\s+electronics/i.test(check)) return 'Future Electronics';
        if (/aman\s+electronice/i.test(check)) return 'Aman Electronics';
        if (/el\s+rashed\s+publisher/i.test(check)) return 'El Rashed Publisher';
        if (/egyptian\s+customs/i.test(check)) return 'Egyptian Customs Authority';
        if (/catzy\s+clinic/i.test(check)) return 'Catzy Clinic';
        if (/eldeep\s+pharmac/i.test(check)) return 'Eldeep Pharmacy';
        if (/nile\s+pharam?cy/i.test(check)) return 'Nile Pharmacy';
        if (/azzam\s+pha/i.test(check)) return 'Azzam Pharmacy';
        if (/dr\s+wael\s+ph/i.test(check)) return 'Dr. Wael Pharmacy';
        if (/dr\s+sara\s+elsobk/i.test(check)) return 'Dr. Sara Elsobky';
        if (/ncedc\s+nasr/i.test(check)) return 'NCEDC Nasr City';
        if (/flash\s+technologies/i.test(check)) return 'Flash Technologies';
        if (/petco/i.test(check)) return 'Petco';
        if (/cash\s+deposit/i.test(check)) return 'Cash Deposit';
        if (/\btwu\b|texas\s+woman'?s|texas\s+woman\s+s|tx\s+woman'?s|tx\s+womans|texas\s+womans\s+univ/i.test(check)) return "Texas Woman's University";
        if (/\bamazon\b|amzn|amazon\.com|amazon\s+mktp|amazon\s+retail|amazon\s+digital|amazon\s+web|aws\b/i.test(check) && !/prime\s+video|amazon\s+prime/i.test(check)) return 'Amazon';
        if (/amazon\s+prime|prime\s+video/i.test(check)) return 'Amazon Prime';
        if (/uber\s*\*?\s*eats/i.test(check)) return 'Uber Eats';
        if (/uber\s*\*?\s*trip|\buber\b/i.test(check)) return 'Uber';
        if (/\blyft\b/i.test(check)) return 'Lyft';
        if (/doordash/i.test(check)) return 'DoorDash';
        if (/wholefds|whole\s+foods/i.test(check)) return 'Whole Foods';
        if (/trader\s+joe/i.test(check)) return "Trader Joe's";
        if (/starbucks/i.test(check)) return 'Starbucks';
        if (/netflix/i.test(check)) return 'Netflix';
        if (/spotify/i.test(check)) return 'Spotify';
        if (/apple\.com\/bill|itunes|icloud/i.test(check)) return 'Apple';
        if (/google\s*\*?\s*(one|cloud|workspace|fiber|play|store|youtube)?/i.test(check) && /google/i.test(check)) {
            if (/youtube/i.test(check)) return 'YouTube';
            if (/google\s+fiber/i.test(check)) return 'Google Fiber';
            if (/google\s+cloud/i.test(check)) return 'Google Cloud';
            return 'Google';
        }
        if (/costco\s+gas/i.test(check)) return 'Costco Gas';
        if (/costco/i.test(check)) return 'Costco';
        if (/sam'?s\s+club/i.test(check)) return "Sam's Club";
        if (/\bh-?e-?b\b/i.test(check)) return 'H-E-B';
        if (/kroger/i.test(check)) return 'Kroger';
        if (/walmart|wal-mart/i.test(check)) return 'Walmart';
        if (/\btarget\b/i.test(check)) return 'Target';
        if (/\baldi\b/i.test(check)) return 'Aldi';
        if (/sprouts/i.test(check)) return 'Sprouts';
        if (/carrefour/i.test(check)) return 'Carrefour';
        if (/chipotle/i.test(check)) return 'Chipotle';
        if (/chick-?fil-?a/i.test(check)) return 'Chick-fil-A';
        if (/panera/i.test(check)) return 'Panera Bread';
        if (/mcdonald/i.test(check)) return "McDonald's";
        if (/dutch\s+bros/i.test(check)) return 'Dutch Bros';
        if (/t-mobile|tmobile/i.test(check)) return 'T-Mobile';
        if (/verizon/i.test(check)) return 'Verizon';
        if (/\bat&t\b|\batt\b/i.test(check)) return 'AT&T';
        if (/txu\s+energy/i.test(check)) return 'TXU Energy';
        if (/reliant\s+energy/i.test(check)) return 'Reliant Energy';
        if (/atmos\s+energy/i.test(check)) return 'Atmos Energy';
        if (/frontier\s+(comm|fiber|net)/i.test(check) || /\bfrontier\b/i.test(check)) return 'Frontier';
        if (/spectrum/i.test(check)) return 'Spectrum';
        if (/city\s+of\s+denton/i.test(check)) return 'City of Denton';
        if (/openai|chatgpt/i.test(check)) return 'OpenAI';
        if (/anthropic|claude/i.test(check)) return 'Anthropic';
        if (/github/i.test(check)) return 'GitHub';
        if (/microsoft|msft/i.test(check)) return 'Microsoft';
        if (/adobe/i.test(check)) return 'Adobe';
        if (/\bchase\b|jpmorgan/i.test(check)) return 'Chase';
        if (/capital\s*one|capone/i.test(check)) return 'Capital One';
        if (/bank\s+of\s+america|\bbofa\b|bk\s+of\s+amer/i.test(check)) return 'Bank of America';
        if (/citibank|citicard|\bciti\s+(autopay|card|bank|epay)/i.test(check)) return 'Citi';
        if (/\bamex\b|american\s+express/i.test(check)) return 'American Express';
        if (/wells\s+fargo/i.test(check)) return 'Wells Fargo';
        if (/discover\s+(e-?payment|card|bank|autopay)/i.test(check)) return 'Discover';
        if (/national\s+bank\s+of\s+egypt|alahly|\bnbe\b/i.test(check)) return 'National Bank of Egypt';
        if (/fidelity/i.test(check)) return 'Fidelity';
        if (/robinhood/i.test(check)) return 'Robinhood';
        if (/\btiaa\b/i.test(check)) return 'TIAA';
        if (/upstart/i.test(check)) return 'Upstart';
        if (/earnin/i.test(check)) return 'Earnin';
        if (/geico/i.test(check)) return 'GEICO';
        if (/state\s+farm/i.test(check)) return 'State Farm';
        if (/progressive/i.test(check)) return 'Progressive';
        if (/\bcvs\b/i.test(check)) return 'CVS Pharmacy';
        if (/walgreens/i.test(check)) return 'Walgreens';
        if (/\bshell\b/i.test(check)) return 'Shell';
        if (/exxon|mobil/i.test(check)) return 'ExxonMobil';
        if (/chevron/i.test(check)) return 'Chevron';
        if (/buc-?ee/i.test(check)) return "Buc-ee's";
        if (/racetrac/i.test(check)) return 'RaceTrac';
        if (/quiktrip/i.test(check)) return 'QuikTrip';
        if (/american\s+air/i.test(check)) return 'American Airlines';
        if (/united\s+air/i.test(check)) return 'United Airlines';
        if (/delta\s+air/i.test(check)) return 'Delta Air Lines';
        if (/southwest\s+air/i.test(check)) return 'Southwest Airlines';
        if (/egyptair/i.test(check)) return 'EgyptAir';

        // Strip transaction IDs, store numbers, dates, phone numbers, trailing payment suffixes & US states
        s = s.replace(/\b[A-Z0-9]{6,}\*[A-Z0-9]+\b/gi, '');
        s = s.replace(/#\s*\d+/g, '');
        s = s.replace(/\b\d{2}\/\d{2}(\/\d{2,4})?\b/g, '');
        s = s.replace(/\b\d{3}-\d{3}-\d{4}\b/g, '');
        s = s.replace(/\s+\d{3,}\b/g, '');
        s = s.replace(/\b(payroll|direct\s+dep(?:osit)?|autopay|e-?payment|mobile\s+pmt|online\s+pmt|bill\s+pay|payment|thank\s+you|pmt|deposit|transfer|credit|debit|ach|pos|mkt|store|branch|denton|dallas|austin|seattle)\b/gi, ' ');
        s = s.replace(/\b(TX|CA|NY|FL|IL|WA|MA|GA|VA|CO|NC|AZ|OH|PA|MI|NJ|US|USA)\s*$/i, '');
        s = s.replace(/\.com\b|\.net\b|\.org\b/gi, '');
        s = s.replace(/\s{2,}/g, ' ').replace(/^[\s\-*.,]+|[\s\-*.,]+$/g, '');
        if (!s) return String(raw).trim().slice(0, 42);
        if (s === s.toUpperCase() && /[A-Z]/.test(s)) {
            s = s.toLowerCase().replace(/\b([a-z])/g, m => m.toUpperCase());
        }
        return s.slice(0, 56);
    }

    function normalizeForFingerprint(str) {
        return String(str || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    }

    function computeTxFingerprint(date, amount, desc, accountId, fitId) {
        if (fitId) return `fit:${accountId || 'gen'}:${String(fitId).trim()}`;
        const a = (Math.round((Number(amount) || 0) * 100) / 100).toFixed(2);
        const d = normalizeForFingerprint(desc).slice(0, 64);
        return `${date}|${a}|${d}|${accountId || 'gen'}`;
    }

    function matchesRule(rule, tx, accountName) {
        if (!rule || rule.enabled === false) return false;
        const pattern = String(rule.pattern || '').trim();
        if (!pattern) return false;
        let hay = '';
        if (rule.matchField === 'description') hay = String(tx.originalDescription || tx.description || '');
        else if (rule.matchField === 'merchant') hay = String(tx.merchant || '');
        else if (rule.matchField === 'account') hay = String(accountName || '');
        else hay = `${tx.merchant || ''} ${tx.originalDescription || ''} ${tx.description || ''}`;
        const hayLow = hay.toLowerCase();
        const patLow = pattern.toLowerCase();
        const mode = rule.matchType || 'contains';
        if (mode === 'exact') return hayLow.trim() === patLow;
        if (mode === 'startsWith') return hayLow.trim().startsWith(patLow);
        if (mode === 'regex') {
            try { return new RegExp(pattern, 'i').test(hay); } catch (e) { return false; }
        }
        // 'contains' supports | as OR separator
        return patLow.split('|').map(p => p.trim()).filter(Boolean).some(part => hayLow.includes(part));
    }

    function autoResolveTransaction(tx, accountName) {
        const cleanMerch = tx.merchant && tx.merchant !== tx.originalDescription ? tx.merchant : cleanMerchantName(tx.originalDescription || tx.description);
        let category = tx.category || '';
        let type = tx.amount > 0 ? 'income' : 'expense';
        let labels = Array.isArray(tx.labels) ? [...tx.labels] : [];
        let merchant = cleanMerch;
        let ruleMatchedId = null;

        // 1. Custom user rules (highest priority first)
        const sortedRules = [...state.rules].sort((a, b) => (b.priority || 100) - (a.priority || 100));
        for (const r of sortedRules) {
            if (matchesRule(r, Object.assign({}, tx, { merchant }), accountName)) {
                if (r.category) category = r.category;
                if (r.merchantOverride) merchant = r.merchantOverride;
                if (r.txType && r.txType !== 'auto') type = r.txType;
                else if (category && CATEGORY_MAP[category] && CATEGORY_MAP[category].type === 'transfer') type = 'transfer';
                if (Array.isArray(r.labels)) {
                    r.labels.forEach(l => {
                        const cl = String(l).trim().toLowerCase();
                        if (cl && !labels.includes(cl)) labels.push(cl);
                    });
                }
                ruleMatchedId = r.id;
                break;
            }
        }

        // 2. Built-in smart bank keyword rules if no custom rule matched
        if (!ruleMatchedId) {
            const hay = `${merchant} ${tx.originalDescription || ''} ${tx.description || ''}`;
            for (const br of BUILTIN_RULES) {
                try {
                    if (new RegExp(br.pattern, 'i').test(hay)) {
                        // Don't override an already valid bank-provided category unless it's Uncategorized or transfer
                        if (!category || category === 'Uncategorized' || br.type === 'transfer' || !CATEGORY_MAP[category]) {
                            category = br.category;
                        }
                        if (br.type === 'transfer') type = 'transfer';
                        else if (br.type === 'income' && tx.amount >= 0) type = 'income';
                        else if (br.type === 'expense' && tx.amount < 0) type = 'expense';
                        if (Array.isArray(br.labels)) {
                            br.labels.forEach(l => {
                                if (!labels.includes(l)) labels.push(l);
                            });
                        }
                        ruleMatchedId = 'builtin';
                        break;
                    }
                } catch (e) { }
            }
        }

        // 3. Final fallback category based on sign
        if (!category || !CATEGORY_MAP[category]) {
            category = type === 'income' ? 'Other Income' : (type === 'transfer' ? 'Transfers & Card Payments' : 'Uncategorized');
        }
        // Keep type sensible for income-only categories when positive
        if (tx.amount > 0 && type === 'expense' && CATEGORY_MAP[category] && CATEGORY_MAP[category].type === 'income') {
            type = 'income';
        }
        if (tx.amount > 0 && !ruleMatchedId && category === 'Uncategorized') {
            category = 'Other Income';
            type = 'income';
        }

        return { merchant, category, type, labels: Array.from(new Set(labels)), ruleMatchedId };
    }

    // -------------------------------------------------------------------------
    // 4. DATE & NUMBER PARSING
    // -------------------------------------------------------------------------
    function parseFlexibleNumber(raw) {
        if (raw == null || raw === '') return null;
        if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
        let s = String(raw).trim();
        if (!s || s === '-' || s === '--') return null;
        let neg = false;
        if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
        if (/\b(DR|DEBIT)\b/i.test(s)) { neg = true; s = s.replace(/\b(DR|DEBIT)\b/gi, ''); }
        if (/\b(CR|CREDIT)\b/i.test(s)) { s = s.replace(/\b(CR|CREDIT)\b/gi, ''); }
        // Strip currency symbols & spaces
        s = s.replace(/[$€£¥]|EGP|USD|EUR|GBP|CAD|AED|SAR|E£|C\$/gi, '').replace(/\s+/g, '');
        if (s.startsWith('-')) { neg = true; s = s.slice(1); }
        else if (s.startsWith('+')) { s = s.slice(1); }
        // Handle European decimal comma (1.234,56) vs US (1,234.56)
        if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(s)) {
            s = s.replace(/\./g, '').replace(',', '.');
        } else if (/^\d+,\d{2}$/.test(s) && !s.includes('.')) {
            s = s.replace(',', '.');
        } else {
            s = s.replace(/,/g, '');
        }
        const n = parseFloat(s);
        if (!Number.isFinite(n)) return null;
        return neg ? -Math.abs(n) : n;
    }

    const MONTHS_MAP = {
        jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
        may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
        sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
    };

    function parseFlexibleDate(raw, preference) {
        if (raw == null || raw === '') return null;
        if (raw instanceof Date && !isNaN(raw.getTime())) {
            return raw.toISOString().slice(0, 10);
        }
        // Excel serial date
        if (typeof raw === 'number' && raw > 20000 && raw < 80000) {
            const dt = new Date(Date.UTC(1899, 11, 30) + raw * 86400000);
            return dt.toISOString().slice(0, 10);
        }
        const s = String(raw).trim().replace(/^"+|"+$/g, '').replace(/\s*-\s*/g, '-').replace(/\s+/g, ' ');
        if (!s) return null;

        // OFX YYYYMMDDHHMMSS
        let m = s.match(/^(\d{4})(\d{2})(\d{2})/);
        if (m) {
            const y = +m[1], mo = +m[2], d = +m[3];
            if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        }
        // ISO YYYY-MM-DD or YYYY/MM/DD
        m = s.match(/^(\d{4})[-\/\.](\d{1,2})[-\/\.](\d{1,2})/);
        if (m) {
            const y = +m[1], mo = +m[2], d = +m[3];
            if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        }
        // DD-MMM-YYYY or DD MMM YYYY
        m = s.match(/^(\d{1,2})[\s\-\/]([A-Za-z]{3,9})[\s\-\/,]+(\d{2,4})/);
        if (m && MONTHS_MAP[m[2].toLowerCase()]) {
            let y = +m[3]; if (y < 100) y += 2000;
            const mo = MONTHS_MAP[m[2].toLowerCase()], d = +m[1];
            return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        }
        // MMM DD, YYYY
        m = s.match(/^([A-Za-z]{3,9})[\s\-]+(\d{1,2})[\s\-,]+(\d{2,4})/);
        if (m && MONTHS_MAP[m[1].toLowerCase()]) {
            let y = +m[3]; if (y < 100) y += 2000;
            const mo = MONTHS_MAP[m[1].toLowerCase()], d = +m[2];
            return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        }
        // Numeric A/B/YYYY
        m = s.match(/^(\d{1,2})[-\/\.](\d{1,2})[-\/\.](\d{2,4})/);
        if (m) {
            const a = +m[1], b = +m[2];
            let y = +m[3]; if (y < 100) y += 2000;
            let mo, d;
            if (preference === 'dmy') { d = a; mo = b; }
            else if (preference === 'mdy') { mo = a; d = b; }
            else {
                if (a > 12 && b <= 12) { d = a; mo = b; }
                else { mo = a; d = b; }
            }
            if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
                return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            }
        }
        const parsed = new Date(s);
        if (!isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
        return null;
    }

    // -------------------------------------------------------------------------
    // 5. UNIVERSAL FILE PARSERS (CSV/TSV, OFX/QFX, QIF, XLSX, PDF)
    // -------------------------------------------------------------------------
    function parseDelimitedText(text, forceDelim) {
        const clean = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        const sampleLines = clean.split('\n').slice(0, 15).filter(l => l.trim().length > 0);
        let delim = forceDelim || ',';
        if (!forceDelim) {
            const scores = { ',': 0, '\t': 0, ';': 0 };
            sampleLines.forEach(line => {
                scores[','] += (line.match(/,/g) || []).length;
                scores['\t'] += (line.match(/\t/g) || []).length;
                scores[';'] += (line.match(/;/g) || []).length;
            });
            delim = Object.entries(scores).sort((a, b) => b[1] - a[1])[0][0] || ',';
        }
        const rows = [];
        let row = [];
        let field = '';
        let inQuotes = false;
        for (let i = 0; i < clean.length; i++) {
            const ch = clean[i];
            const next = clean[i + 1];
            if (inQuotes) {
                if (ch === '"' && next === '"') { field += '"'; i++; }
                else if (ch === '"') { inQuotes = false; }
                else { field += ch; }
            } else {
                if (ch === '"') { inQuotes = true; }
                else if (ch === delim) { row.push(field.trim()); field = ''; }
                else if (ch === '\n') {
                    row.push(field.trim());
                    if (row.some(c => c !== '')) rows.push(row);
                    row = [];
                    field = '';
                } else { field += ch; }
            }
        }
        row.push(field.trim());
        if (row.some(c => c !== '')) rows.push(row);
        return rows;
    }

    function detectHeaderRowAndMapping(rows) {
        const headerScoreWords = [
            'date', 'post date', 'trans. date', 'transaction date', 'posted date', 'value date',
            'description', 'payee', 'merchant', 'narration', 'details', 'memo', 'name', 'transaction description',
            'amount', 'debit', 'credit', 'withdrawal', 'deposit', 'withdrawals', 'deposits', 'transaction amount',
            'category', 'type', 'balance', 'currency', 'status', 'gross', 'net', 'reference', 'card no', 'clearing date',
            'تاريخ', 'بيان', 'مدين', 'دائن', 'المبلغ', 'الرصيد', 'وصف'
        ];
        // Check Wells Fargo headerless 5-column format: date, amount, *, check, description
        if (rows.length > 0 && rows[0].length === 5 && parseFlexibleDate(rows[0][0]) && parseFlexibleNumber(rows[0][1]) !== null) {
            return {
                headerIdx: -1,
                headers: ['Date', 'Amount', 'Flag', 'Check', 'Description'],
                dataRows: rows,
                bankPreset: 'Wells Fargo',
                datePref: 'mdy',
                invertSign: false,
                currency: 'USD',
                map: { date: 0, desc: 4, merchant: -1, memo: -1, amount: 1, debit: -1, credit: -1, category: -1, type: -1, currency: -1 },
            };
        }

        let bestIdx = 0;
        let bestScore = -1;
        const limit = Math.min(rows.length, 30);
        for (let i = 0; i < limit; i++) {
            const r = rows[i];
            if (r.length < 3) continue;
            let score = 0;
            r.forEach(cell => {
                const low = String(cell || '').toLowerCase().trim();
                if (!low || low.length > 48) return;
                if (headerScoreWords.some(w => low === w || low.includes(w))) score += 3;
            });
            // Bonus if next row looks like transaction data (has a parseable date & number)
            if (i + 1 < rows.length) {
                const next = rows[i + 1];
                const hasDate = next.some(c => parseFlexibleDate(c));
                const hasNum = next.some(c => parseFlexibleNumber(c) !== null && /[\d.,]/.test(String(c)));
                if (hasDate) score += 2;
                if (hasNum) score += 2;
            }
            if (score > bestScore) { bestScore = score; bestIdx = i; }
        }

        const headers = rows[bestIdx].map(h => String(h || '').trim());
        const hLow = headers.map(h => h.toLowerCase());
        const dataRows = rows.slice(bestIdx + 1).filter(r => r.length >= 2 && r.some(c => String(c || '').trim() !== ''));

        const findIdx = (patterns) => {
            for (const p of patterns) {
                const idx = hLow.findIndex(h => p.test(h));
                if (idx !== -1) return idx;
            }
            return -1;
        };

        // Detect specific bank presets
        let bankPreset = 'Generic CSV';
        let invertSign = false;
        let datePref = 'auto';
        let currency = state.baseCurrency || 'USD';
        const joined = hLow.join('|');

        if (joined.includes('transaction date') && joined.includes('post date') && joined.includes('category') && joined.includes('memo')) {
            bankPreset = 'Chase';
            currency = 'USD';
        } else if (joined.includes('details') && joined.includes('posting date') && joined.includes('description') && joined.includes('check or slip')) {
            bankPreset = 'Chase Checking';
            currency = 'USD';
        } else if (joined.includes('card no.') && joined.includes('debit') && joined.includes('credit')) {
            bankPreset = 'Capital One';
            currency = 'USD';
        } else if (joined.includes('transaction description') && joined.includes('transaction amount') && joined.includes('transaction type')) {
            bankPreset = 'Capital One Checking';
            currency = 'USD';
        } else if (joined.includes('posted date') && joined.includes('reference number') && joined.includes('payee')) {
            bankPreset = 'Bank of America Credit';
            currency = 'USD';
        } else if (joined.includes('running bal')) {
            bankPreset = 'Bank of America';
            currency = 'USD';
        } else if (joined.includes('status') && joined.includes('debit') && joined.includes('credit')) {
            bankPreset = 'Citi';
            currency = 'USD';
        } else if (joined.includes('clearing date') && joined.includes('purchased by')) {
            bankPreset = 'Apple Card';
            invertSign = true;
            currency = 'USD';
        } else if (joined.includes('trans. date') && joined.includes('post date') && joined.includes('category')) {
            bankPreset = 'Discover';
            invertSign = true;
            currency = 'USD';
        } else if (joined === 'date|description|amount' || (hLow.includes('date') && hLow.includes('description') && hLow.includes('amount') && joined.includes('extended details'))) {
            bankPreset = 'American Express';
            invertSign = true;
            currency = 'USD';
        } else if (joined.includes('gross') && joined.includes('net') && joined.includes('currency')) {
            bankPreset = 'PayPal';
            currency = 'USD';
        } else if (joined.includes('run date') && joined.includes('action') && joined.includes('symbol')) {
            bankPreset = 'Fidelity';
            currency = 'USD';
        } else if (joined.includes('تاريخ') || joined.includes('مدين') || joined.includes('دائن') || joined.includes('egp') || joined.includes('value date') || joined.includes('narration')) {
            bankPreset = 'NBE / International';
            datePref = 'dmy';
            if (joined.includes('egp') || joined.includes('مدين') || /egp/i.test(JSON.stringify(dataRows.slice(0, 5)))) {
                currency = 'EGP';
            }
        }

        const map = {
            date: findIdx([/^transaction date$/, /^trans\.? date$/, /^date$/, /^posting date$/, /^posted date$/, /^run date$/, /^value date$/, /تاريخ/, /date/]),
            desc: findIdx([/^transaction description$/, /^description$/, /^payee$/, /^narration$/, /^details$/, /^name$/, /^action$/, /بيان/, /وصف/, /desc|payee|narrat/]),
            merchant: findIdx([/^merchant$/, /^merchant name$/]),
            memo: findIdx([/^memo$/, /^extended details$/, /^note|notes$/]),
            amount: findIdx([/^amount \(usd\)$/, /^transaction amount$/, /^amount$/, /^net$/, /^gross$/, /^amount\b/, /المبلغ/]),
            debit: findIdx([/^debit$/, /^withdrawal$/, /^withdrawals$/, /^debit amount$/, /^outflow$/, /مدين/, /debit|withdraw/]),
            credit: findIdx([/^credit$/, /^deposit$/, /^deposits$/, /^credit amount$/, /^inflow$/, /دائن/, /credit|deposit/]),
            category: findIdx([/^category$/, /^merchant category$/]),
            type: findIdx([/^transaction type$/, /^type$/, /^dr\/cr$/]),
            currency: findIdx([/^currency$/, /^cur$/]),
        };

        // Check currency hints in rows
        if (map.currency !== -1 && dataRows.length > 0) {
            const firstCur = String(dataRows[0][map.currency] || '').trim().toUpperCase();
            if (CURRENCIES[firstCur]) currency = firstCur;
        }

        // If headerless-looking row or date ambiguity suggests DMY
        if (datePref === 'auto' && map.date !== -1) {
            let dmyEvidence = 0, mdyEvidence = 0;
            dataRows.slice(0, 40).forEach(r => {
                const m = String(r[map.date] || '').match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
                if (m) {
                    if (+m[1] > 12 && +m[2] <= 12) dmyEvidence++;
                    if (+m[2] > 12 && +m[1] <= 12) mdyEvidence++;
                }
            });
            if (dmyEvidence > mdyEvidence) datePref = 'dmy';
            else if (mdyEvidence > dmyEvidence) datePref = 'mdy';
        }

        return { headerIdx: bestIdx, headers, dataRows, bankPreset, datePref, invertSign, currency, map };
    }

    function parseOfxContent(text, fileName) {
        const curMatch = text.match(/<CURDEF>\s*([A-Z]{3})/i);
        const acctMatch = text.match(/<ACCTID>\s*([^<\r\n]+)/i);
        const orgMatch = text.match(/<ORG>\s*([^<\r\n]+)/i);
        const currency = (curMatch && CURRENCIES[curMatch[1].toUpperCase()]) ? curMatch[1].toUpperCase() : (state.baseCurrency || 'USD');
        const institution = orgMatch ? orgMatch[1].trim() : (fileName.replace(/\.[^.]+$/, ''));
        const last4 = acctMatch ? acctMatch[1].trim().slice(-4) : '';

        const blocks = text.split(/<STMTTRN>/i).slice(1);
        const rows = [];
        const getTag = (block, tag) => {
            const re = new RegExp(`<${tag}>([^<\\r\\n]+)`, 'i');
            const m = block.match(re);
            return m ? m[1].trim() : '';
        };
        blocks.forEach(b => {
            const dt = parseFlexibleDate(getTag(b, 'DTPOSTED') || getTag(b, 'DTUSER'));
            const amt = parseFlexibleNumber(getTag(b, 'TRNAMT'));
            const name = getTag(b, 'NAME');
            const memo = getTag(b, 'MEMO');
            const fitId = getTag(b, 'FITID');
            const desc = [name, memo && memo !== name ? memo : ''].filter(Boolean).join(' - ') || 'OFX Transaction';
            if (dt && amt !== null) {
                rows.push([dt, desc, String(amt), memo, fitId]);
            }
        });
        return {
            kind: 'ofx',
            headers: ['Date', 'Description', 'Amount', 'Memo', 'FITID'],
            dataRows: rows,
            bankPreset: `${institution} (OFX/QFX)`,
            datePref: 'auto',
            invertSign: false,
            currency,
            last4,
            institution,
            map: { date: 0, desc: 1, merchant: -1, memo: 3, amount: 2, debit: -1, credit: -1, category: -1, type: -1, currency: -1, fitId: 4 },
        };
    }

    function parseQifContent(text) {
        const blocks = text.split(/\^/);
        const rows = [];
        blocks.forEach(block => {
            const lines = block.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
            let date = null, amt = null, payee = '', memo = '', cat = '';
            lines.forEach(l => {
                const code = l[0], val = l.slice(1).trim();
                if (code === 'D') date = parseFlexibleDate(val);
                else if (code === 'T' || code === 'U') amt = parseFlexibleNumber(val);
                else if (code === 'P') payee = val;
                else if (code === 'M') memo = val;
                else if (code === 'L') cat = val;
            });
            if (date && amt !== null) {
                rows.push([date, payee || memo || 'QIF Transaction', String(amt), cat, memo]);
            }
        });
        return {
            headers: ['Date', 'Description', 'Amount', 'Category', 'Memo'],
            dataRows: rows,
            bankPreset: 'QIF Statement',
            datePref: 'auto',
            invertSign: false,
            currency: state.baseCurrency || 'USD',
            map: { date: 0, desc: 1, merchant: -1, memo: 4, amount: 2, debit: -1, credit: -1, category: 3, type: -1, currency: -1 },
        };
    }

    function normalizePdfTextItemsToRows(items) {
        // Group positioned PDF.js items into horizontal lines sorted top->bottom, left->right
        const lines = [];
        const sorted = items
            .map(it => ({
                x: Number(it.transform ? it.transform[4] : it.x) || 0,
                y: Number(it.transform ? it.transform[5] : it.y) || 0,
                w: Number(it.width ?? it.w) || 0,
                str: String(it.str || '').trim(),
            }))
            .filter(it => it.str.length > 0)
            .sort((a, b) => (Math.abs(b.y - a.y) > 3.5 ? b.y - a.y : a.x - b.x));

        sorted.forEach(it => {
            const last = lines[lines.length - 1];
            if (last && Math.abs(last.y - it.y) <= 3.5) {
                last.items.push(it);
                last.y = (last.y * (last.items.length - 1) + it.y) / last.items.length;
            } else {
                lines.push({ y: it.y, items: [it] });
            }
        });
        lines.forEach(l => l.items.sort((a, b) => a.x - b.x));
        return lines;
    }

    function detectPdfColumnHeaders(lines) {
        // Find a header line containing Date + Description + (Debit/Credit or Amount)
        for (let li = 0; li < lines.length; li++) {
            const l = lines[li];
            const text = l.items.map(i => i.str).join(' ').toLowerCase();
            const hasDate = /\b(transaction\s+date|trans\.?\s+date|posting\s+date|date)\b/.test(text);
            const hasDesc = /\b(description|narration|details|particulars|memo)\b/.test(text);
            const hasAmt = /\b(debit|credit|withdrawal|deposit|amount)\b/.test(text);
            if (!(hasDate && hasDesc && hasAmt)) continue;

            // Merge contiguous tokens that form a single header label (e.g., "Transaction" + "Date" with tiny kerning gap)
            const merged = [];
            l.items.forEach(it => {
                const prev = merged[merged.length - 1];
                const gap = prev ? (it.x - (prev.x + prev.w)) : 999;
                const startsNewCol = /^(transaction\b|value\b|posting\b|posted\b|description\b|narration\b|debit\b|credit\b|balance\b|amount\b|withdrawal\b|deposit\b|no\.?$)/i.test(it.str);
                if (prev && gap >= -2 && gap < 6 && !startsNewCol) {
                    prev.str = `${prev.str} ${it.str}`;
                    prev.w = (it.x + it.w) - prev.x;
                } else {
                    merged.push({ x: it.x, w: it.w, str: it.str });
                }
            });

            // Identify semantic column slots
            const cols = [];
            merged.forEach(h => {
                const low = h.str.toLowerCase().replace(/\s+/g, ' ').trim();
                let role = null;
                if (/^transaction\s*date$|^trans\.?\s*date$|^date$/.test(low)) role = 'date';
                else if (/^value\s*date$|^post(?:ed|ing)?\s*date$/.test(low)) role = 'valueDate';
                else if (/reference|ref\.?\s*no/.test(low)) role = 'ref';
                else if (/description|narration|details|particulars/.test(low)) role = 'desc';
                else if (/debit|withdrawal/.test(low)) role = 'debit';
                else if (/credit|deposit/.test(low)) role = 'credit';
                else if (/balance/.test(low)) role = 'balance';
                else if (/amount/.test(low)) role = 'amount';
                if (role && !cols.some(c => c.role === role)) {
                    cols.push({ role, label: h.str, x: h.x });
                }
            });

            if (cols.some(c => c.role === 'date') && cols.some(c => c.role === 'desc') && (cols.some(c => c.role === 'debit') || cols.some(c => c.role === 'credit') || cols.some(c => c.role === 'amount'))) {
                cols.sort((a, b) => a.x - b.x);
                // Compute generous left-aligned X boundaries (column cells start near header.x)
                const bounds = cols.map((c, idx) => ({
                    role: c.role,
                    label: c.label,
                    x: c.x,
                    minX: idx === 0 ? -999 : (c.x - 8),
                    maxX: idx === cols.length - 1 ? 9999 : (cols[idx + 1].x - 8),
                }));
                return { headerLineIdx: li, headerY: l.y, bounds };
            }
        }
        return null;
    }

    function parseColumnarPdfPages(pagesItems) {
        const allPageLines = pagesItems.map(items => normalizePdfTextItemsToRows(items));
        const page1Flat = (allPageLines[0] || []).map(l => l.items.map(i => i.str).join(' ')).join('\n');

        // Detect bank metadata from page 1
        let isNbe = /national\s+bank\s+of\s+egypt|البنك\s*الأهلي\s*المصري|meeza\s+debit/i.test(page1Flat);
        let currency = state.baseCurrency || 'USD';
        let last4 = '';
        let institution = '';

        if (isNbe) {
            institution = 'National Bank of Egypt';
            currency = 'EGP';
        }
        // Extract Currency & Account Number from page 1 summary row (e.g., "08721474  6435000872147400013  EGP  0.00  12,692.51")
        const curMeta = page1Flat.match(/\b(\d{10,24})\s+(EGP|USD|EUR|GBP|CAD|AED|SAR)\b/i);
        if (curMeta) {
            last4 = curMeta[1].slice(-4);
            currency = curMeta[2].toUpperCase();
        } else {
            const curOnly = page1Flat.match(/Account\s+Currency[:\s]+(EGP|USD|EUR|GBP|CAD|AED|SAR)/i);
            if (curOnly) currency = curOnly[1].toUpperCase();
        }

        const dateStartTokenRe = /^(\d{1,2})\s*[-/]\s*([A-Za-z]{3,9}|\d{1,2})?(?:[-/](\d{2,4}))?$/;
        const numCellRe = /^[-+]?\(?[\d,]+(?:\.\d{1,2})\)?$/;

        let activeBounds = null;
        const rawRecords = [];

        allPageLines.forEach((lines, pageIdx) => {
            const detected = detectPdfColumnHeaders(lines);
            if (detected) activeBounds = detected.bounds;
            if (!activeBounds) return;

            const startIdx = detected ? detected.headerLineIdx + 1 : 0;
            const roleToCol = x => {
                for (const b of activeBounds) {
                    if (x >= b.minX && x < b.maxX) return b.role;
                }
                return activeBounds[activeBounds.length - 1].role;
            };

            let current = null;
            const flush = () => {
                if (!current) return;
                const dateStr = current.date.join(' ').replace(/\s*-\s*/g, '-').replace(/\s+/g, ' ').trim();
                const parsedDate = parseFlexibleDate(dateStr, 'dmy');
                const valDateStr = current.valueDate.join(' ').replace(/\s*-\s*/g, '-').replace(/\s+/g, ' ').trim();
                const refStr = current.ref.join(' ').replace(/\s+/g, ' ').trim();
                const descStr = current.desc.join(' ').replace(/\s{2,}/g, ' ').trim();
                const debitStr = current.debit.join(' ').trim();
                const creditStr = current.credit.join(' ').trim();
                const amtStr = current.amount.join(' ').trim();
                const balStr = current.balance.join(' ').trim();

                if (parsedDate && (debitStr || creditStr || amtStr || balStr)) {
                    rawRecords.push({
                        date: parsedDate,
                        valueDate: parseFlexibleDate(valDateStr, 'dmy') || '',
                        ref: refStr,
                        desc: descStr || 'Bank Entry',
                        debit: parseFlexibleNumber(debitStr),
                        credit: parseFlexibleNumber(creditStr),
                        amount: parseFlexibleNumber(amtStr),
                        balance: parseFlexibleNumber(balStr),
                    });
                }
                current = null;
            };

            for (let li = startIdx; li < lines.length; li++) {
                const l = lines[li];
                const fullText = l.items.map(i => i.str).join(' ').trim();
                if (!fullText) continue;

                // Skip standalone page footer number or repeated header continuation ("No.")
                if (/^\d{1,3}$/.test(fullText) && l.y < 80) continue;
                if (/^no\.?$/i.test(fullText)) continue;
                if (/^transaction\s+date\s+value\s+date/i.test(fullText)) continue;
                if (/^account\s+activity$/i.test(fullText)) continue;
                if (/^page\s+\d+\s+of\s+\d+$/i.test(fullText)) continue;

                // Bucket items into columns for this Y line
                const cells = { date: [], valueDate: [], ref: [], desc: [], debit: [], credit: [], amount: [], balance: [] };
                l.items.forEach(it => {
                    const role = roleToCol(it.x);
                    if (cells[role]) cells[role].push(it.str);
                });

                const dCell = cells.date.join(' ').replace(/\s+/g, ' ').trim();
                const startsNewDate = dCell && dateStartTokenRe.test(dCell);
                const hasMoney = cells.debit.length || cells.credit.length || cells.amount.length || cells.balance.length;
                const hasRefToken = cells.ref.length > 0 && /^[A-Z0-9]{6,}$/i.test(cells.ref[0]);

                // Anchor a new row when Date column starts with DD- or DD-Month-YYYY, OR ref+money starts while previous row already has money
                if (startsNewDate || (current && (current.debit.length || current.credit.length || current.amount.length || current.balance.length) && hasMoney && hasRefToken)) {
                    flush();
                    current = { date: [], valueDate: [], ref: [], desc: [], debit: [], credit: [], amount: [], balance: [] };
                } else if (!current) {
                    continue; // ignore noise before first row
                }

                // Append cell tokens cleanly; guard against accidentally swallowing wrapped header text
                Object.keys(cells).forEach(k => {
                    if (!cells[k].length) return;
                    if (k === 'debit' || k === 'credit' || k === 'amount' || k === 'balance') {
                        cells[k].forEach(tok => { if (numCellRe.test(tok.replace(/\s+/g, ''))) current[k].push(tok); });
                    } else {
                        current[k].push(...cells[k]);
                    }
                });
            }
            flush();
        });

        if (!rawRecords.length) return null;

        // Mathematical Running-Balance Verification (detects newest-first vs oldest-first & fixes negative credits / drifted columns!)
        const withBal = rawRecords.filter(r => r.balance !== null);
        if (withBal.length >= 2) {
            let newestFirstVotes = 0, oldestFirstVotes = 0;
            for (let i = 0; i < rawRecords.length - 1; i++) {
                const cur = rawRecords[i], nxt = rawRecords[i + 1];
                if (cur.balance === null || nxt.balance === null) continue;
                const expectedAmt = cur.debit !== null ? -cur.debit : (cur.credit !== null ? cur.credit : cur.amount);
                if (expectedAmt === null) continue;
                const diffNF = Math.round((cur.balance - nxt.balance) * 100) / 100;
                const diffOF = Math.round((nxt.balance - cur.balance) * 100) / 100;
                if (Math.abs(diffNF - expectedAmt) < 0.05) newestFirstVotes++;
                if (Math.abs(diffOF - expectedAmt) < 0.05) oldestFirstVotes++;
            }
            const isNewestFirst = newestFirstVotes >= oldestFirstVotes;
            for (let i = 0; i < rawRecords.length; i++) {
                const r = rawRecords[i];
                // Preserve exact signed credit (e.g., NBE interest adjustment Credit: -65.99!)
                if (r.credit !== null && r.credit < 0) {
                    r.debit = Math.abs(r.credit);
                    r.credit = null;
                }
                const peer = isNewestFirst ? rawRecords[i + 1] : rawRecords[i - 1];
                if (r.balance !== null && peer && peer.balance !== null) {
                    const delta = Math.round((r.balance - peer.balance) * 100) / 100;
                    const curSigned = r.debit !== null ? -Math.abs(r.debit) : (r.credit !== null ? r.credit : r.amount);
                    // Only override if current debit/credit is missing or clearly swapped/contradicts running balance
                    if (curSigned === null && Math.abs(delta) > 0) {
                        if (delta < 0) { r.debit = Math.abs(delta); r.credit = null; }
                        else { r.credit = delta; r.debit = null; }
                    } else if (curSigned !== null && Math.abs(curSigned + delta) < 0.05 && Math.abs(delta) > 0) {
                        // Exact opposite sign matched the running balance -> swap Debit/Credit!
                        if (delta < 0) { r.debit = Math.abs(delta); r.credit = null; }
                        else { r.credit = delta; r.debit = null; }
                    }
                }
            }
        }

        const dataRows = rawRecords.map(r => [
            r.date,
            r.valueDate,
            r.ref,
            r.desc,
            r.debit !== null ? String(r.debit) : '',
            r.credit !== null ? String(r.credit) : '',
            r.balance !== null ? String(r.balance) : '',
        ]);

        const preset = isNbe
            ? `National Bank of Egypt (${pagesItems.length} pg PDF)`
            : `Columnar PDF Statement (${pagesItems.length} pg)`;

        return {
            headers: ['Transaction Date', 'Value Date', 'Reference No.', 'Description', 'Debit', 'Credit', 'Balance'],
            dataRows,
            bankPreset: preset,
            datePref: 'dmy',
            invertSign: false,
            currency,
            last4,
            institution: institution || '',
            map: { date: 0, desc: 3, merchant: -1, memo: 2, amount: -1, debit: 4, credit: 5, category: -1, type: -1, currency: -1 },
        };
    }

    async function parsePdfFile(file) {
        const pdfjs = await ensurePdfJs();
        const buf = await file.arrayBuffer();
        const pdf = await pdfjs.getDocument({ data: buf }).promise;
        const pagesItems = [];
        const allLines = [];
        for (let p = 1; p <= pdf.numPages; p++) {
            const page = await pdf.getPage(p);
            const tc = await page.getTextContent();
            pagesItems.push(tc.items);
            const lines = normalizePdfTextItemsToRows(tc.items);
            lines.forEach(l => {
                const line = l.items.map(i => i.str).join(' ').replace(/\s{2,}/g, ' ').trim();
                if (line) allLines.push(line);
            });
        }

        // 1. Try column-aware multi-line table parser first (NBE, international & standard multi-column bank PDFs)
        const columnar = parseColumnarPdfPages(pagesItems);
        if (columnar && columnar.dataRows.length > 0) {
            return columnar;
        }

        // 2. Fallback: single-line regex extractor for simpler PDF statements
        const dateStartRe = /^(\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?|\d{4}[\/\-]\d{2}[\/\-]\d{2}|[A-Za-z]{3}\s+\d{1,2}(?:,?\s+\d{4})?)\s+(.+?)\s+([-+]?\$?\(?[\d,]+\.\d{2}\)?(?:\s*(?:CR|DR))?)\s*$/i;
        const yearMatch = allLines.slice(0, 60).join(' ').match(/\b(20\d{2})\b/);
        const fallbackYear = yearMatch ? yearMatch[1] : String(new Date().getFullYear());
        const rows = [];
        allLines.forEach(line => {
            if (/total|balance forward|ending balance|beginning balance|minimum payment|previous balance|new balance/i.test(line)) return;
            const m = line.match(dateStartRe);
            if (!m) return;
            let rawDate = m[1];
            if (/^\d{1,2}[\/\-]\d{1,2}$/.test(rawDate) || /^[A-Za-z]{3}\s+\d{1,2}$/.test(rawDate)) {
                rawDate = `${rawDate} ${fallbackYear}`;
            }
            const dt = parseFlexibleDate(rawDate);
            const amt = parseFlexibleNumber(m[3]);
            const desc = m[2].replace(/\s+\d{1,2}[\/\-]\d{1,2}(?:[\/\-]\d{2,4})?\s+/, ' ').trim();
            if (dt && amt !== null && desc.length >= 2) {
                rows.push([dt, desc, String(amt)]);
            }
        });
        return {
            headers: ['Date', 'Description', 'Amount'],
            dataRows: rows,
            bankPreset: `PDF Statement (${pdf.numPages} pg — review signs!)`,
            datePref: 'auto',
            invertSign: false,
            currency: state.baseCurrency || 'USD',
            map: { date: 0, desc: 1, merchant: -1, memo: -1, amount: 2, debit: -1, credit: -1, category: -1, type: -1, currency: -1 },
        };
    }

    async function parseStatementFile(file) {
        const name = file.name || 'statement';
        const ext = (name.split('.').pop() || '').toLowerCase();

        if (ext === 'json') {
            const text = await file.text();
            return { isJsonBackup: true, rawText: text, fileName: name };
        }
        if (ext === 'ofx' || ext === 'qfx') {
            const text = await file.text();
            const parsed = parseOfxContent(text, name);
            return Object.assign({ fileName: name }, parsed);
        }
        if (ext === 'qif') {
            const text = await file.text();
            const parsed = parseQifContent(text);
            return Object.assign({ fileName: name }, parsed);
        }
        if (ext === 'xlsx' || ext === 'xls') {
            const XLSX = await ensureXlsx();
            const buf = await file.arrayBuffer();
            const wb = XLSX.read(buf, { type: 'array', cellDates: false });
            const sheet = wb.Sheets[wb.SheetNames[0]];
            const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true })
                .map(r => r.map(c => c == null ? '' : c))
                .filter(r => r.some(c => String(c).trim() !== ''));
            const detected = detectHeaderRowAndMapping(rows);
            return Object.assign({ fileName: name, bankPreset: `${detected.bankPreset} (Excel)` }, detected);
        }
        if (ext === 'pdf') {
            const parsed = await parsePdfFile(file);
            return Object.assign({ fileName: name }, parsed);
        }
        // CSV / TSV / TXT
        const text = await file.text();
        const rows = parseDelimitedText(text, ext === 'tsv' ? '\t' : null);
        if (!rows.length) throw new Error(`No rows found in ${name}`);
        const detected = detectHeaderRowAndMapping(rows);
        return Object.assign({ fileName: name }, detected);
    }

    function guessAccountForImport(parsed) {
        const lowName = String(parsed.fileName || '').toLowerCase();
        const lowPreset = String(parsed.bankPreset || '').toLowerCase();
        if (parsed.last4) {
            const byLast4 = state.accounts.find(a => a.last4 && a.last4 === parsed.last4);
            if (byLast4) return byLast4.id;
        }
        for (const a of state.accounts) {
            const an = String(a.name || '').toLowerCase();
            const ai = String(a.institution || '').toLowerCase();
            if (ai && (lowName.includes(ai) || lowPreset.includes(ai))) return a.id;
            if (an && lowName.includes(an.split(' ')[0])) return a.id;
        }
        return 'new';
    }

    function extractBankRefCode(desc) {
        const s = String(desc || '');
        // Matches typical bank ref tokens like NBE 782NPMP263021Yrj, 643FTID263056149, 599ITEC2630206ZB, 643SA31EGP
        const m = s.match(/\b(\d{3}[A-Z]{3,5}\d{5,}[A-Za-z0-9]{0,6})\b/);
        return m ? m[1].toUpperCase() : '';
    }

    function dateDiffDays(d1, d2) {
        if (!d1 || !d2) return 999;
        const a = Date.parse(`${d1}T00:00:00Z`);
        const b = Date.parse(`${d2}T00:00:00Z`);
        if (isNaN(a) || isNaN(b)) return 999;
        return Math.round(Math.abs(a - b) / 86400000);
    }

    function sameAmount(a, b) {
        return Math.abs((Number(a) || 0) - (Number(b) || 0)) < 0.005;
    }

    function findMatchingTransaction(cand, existingList, usedIds, targetAccId) {
        const candDescNorm = normalizeForFingerprint(cand.originalDescription || cand.description || '');
        const candMerchNorm = normalizeForFingerprint(cand.merchant || cleanMerchantName(cand.originalDescription || ''));
        const candRef = (cand.ref || extractBankRefCode(cand.originalDescription) || '').toUpperCase();
        const candCur = (cand.currency || state.baseCurrency || 'USD').toUpperCase();

        // Tier 1: Exact FITID (OFX) or exact bank reference + exact amount + exact date
        for (const ex of existingList) {
            if (usedIds.has(ex.id)) continue;
            if (!sameAmount(ex.amount, cand.amount)) continue;
            if ((ex.currency || state.baseCurrency || 'USD').toUpperCase() !== candCur) continue;
            if (cand.fitId && ex.fitId && cand.fitId === ex.fitId) return { tx: ex, reason: 'FITID' };
            const exRef = (ex.ref || extractBankRefCode(ex.originalDescription) || '').toUpperCase();
            if (candRef && exRef && candRef === exRef && ex.date === cand.date) return { tx: ex, reason: 'ref' };
        }

        // Tier 2: Exact date + exact amount + exact currency + exact normalized description (account-agnostic!)
        for (const ex of existingList) {
            if (usedIds.has(ex.id)) continue;
            if (ex.date !== cand.date) continue;
            if (!sameAmount(ex.amount, cand.amount)) continue;
            if ((ex.currency || state.baseCurrency || 'USD').toUpperCase() !== candCur) continue;
            const exDescNorm = normalizeForFingerprint(ex.originalDescription || ex.description || '');
            if (candDescNorm && exDescNorm && candDescNorm === exDescNorm) {
                return { tx: ex, reason: 'exact' };
            }
        }

        // Tier 3: Cross-export fuzzy match (same account or same merchant, exact amount, date within ±3 days)
        for (const ex of existingList) {
            if (usedIds.has(ex.id)) continue;
            if (!sameAmount(ex.amount, cand.amount)) continue;
            if ((ex.currency || state.baseCurrency || 'USD').toUpperCase() !== candCur) continue;
            const dayGap = dateDiffDays(ex.date, cand.date);
            if (dayGap > 3) continue;
            // Do NOT merge two rows on the same day if they carry DIFFERENT explicit bank reference codes!
            const exRef = (ex.ref || extractBankRefCode(ex.originalDescription) || '').toUpperCase();
            if (candRef && exRef && candRef !== exRef) continue;

            const exMerchNorm = normalizeForFingerprint(ex.merchant || cleanMerchantName(ex.originalDescription || ''));
            const exDescNorm = normalizeForFingerprint(ex.originalDescription || ex.description || '');
            const sameMerchant = candMerchNorm && exMerchNorm && candMerchNorm === exMerchNorm;
            const descOverlap = candDescNorm && exDescNorm && (candDescNorm.includes(exDescNorm) || exDescNorm.includes(candDescNorm));
            const sameAccount = targetAccId && targetAccId !== 'new' && ex.accountId === targetAccId;

            if (dayGap === 0 && (sameMerchant || descOverlap)) return { tx: ex, reason: 'merchant' };
            if (dayGap <= 3 && sameAccount && sameMerchant && !candRef && !exRef) return { tx: ex, reason: 'date-shift' };
        }
        return null;
    }

    function mergeTransactionRecords(existing, incoming, sourceFile) {
        let changed = false;
        // Keep richer original description
        const inDesc = String(incoming.originalDescription || '').trim();
        const exDesc = String(existing.originalDescription || '').trim();
        if (inDesc.length > exDesc.length) {
            existing.originalDescription = inDesc;
            changed = true;
        }
        // Preserve bank ref / FITID
        if (incoming.ref && !existing.ref) { existing.ref = incoming.ref; changed = true; }
        if (incoming.fitId && !existing.fitId) { existing.fitId = incoming.fitId; changed = true; }
        // Upgrade weak/generic merchant name
        if ((!existing.merchant || existing.merchant === 'Unknown Merchant' || existing.merchant === 'Statement Entry') && incoming.merchant) {
            existing.merchant = incoming.merchant;
            existing.description = incoming.merchant;
            changed = true;
        }
        // Upgrade Uncategorized / generic category
        const isGenericCat = c => !c || c === 'Uncategorized' || c === 'Other Income';
        if (isGenericCat(existing.category) && incoming.category && !isGenericCat(incoming.category)) {
            existing.category = incoming.category;
            if (incoming.type) existing.type = incoming.type;
            changed = true;
        }
        // Merge labels
        const mergedLabels = Array.from(new Set([...(existing.labels || []), ...(incoming.labels || [])]));
        if (mergedLabels.length !== (existing.labels || []).length) {
            existing.labels = mergedLabels;
            changed = true;
        }
        // Track all contributing source statement files
        const sources = new Set(Array.isArray(existing.mergedSources) ? existing.mergedSources : (existing.sourceFile ? [existing.sourceFile] : []));
        if (sourceFile && !sources.has(sourceFile)) {
            sources.add(sourceFile);
            existing.mergedSources = Array.from(sources);
            changed = true;
        }
        return changed;
    }

    function resolveStagedBatch(batch) {
        const usedExistingIds = new Set();
        const batchSeen = []; // tracks rows within THIS same batch to handle genuine duplicate lines while allowing distinct refs
        const m = batch.map;
        const acc = batch.accountId !== 'new' ? getAccountById(batch.accountId) : null;
        const accountName = acc ? acc.name : batch.newAccountName;
        const resolved = [];

        batch.dataRows.forEach((row, idx) => {
            const rawDate = m.date >= 0 ? row[m.date] : null;
            const date = parseFlexibleDate(rawDate, batch.datePref);
            if (!date) return;

            let desc = m.desc >= 0 ? String(row[m.desc] || '').trim() : '';
            const rawMerch = m.merchant >= 0 ? String(row[m.merchant] || '').trim() : '';
            const memo = m.memo >= 0 ? String(row[m.memo] || '').trim() : '';
            if (!desc && rawMerch) desc = rawMerch;
            if (memo && !desc.includes(memo)) desc = `${desc} ${memo}`.trim();
            if (!desc) desc = 'Statement Entry';

            let amount = null;
            if (m.amount >= 0 && row[m.amount] !== undefined && String(row[m.amount]).trim() !== '') {
                amount = parseFlexibleNumber(row[m.amount]);
            }
            if (amount === null && (m.debit >= 0 || m.credit >= 0)) {
                const debit = m.debit >= 0 ? parseFlexibleNumber(row[m.debit]) : null;
                const credit = m.credit >= 0 ? parseFlexibleNumber(row[m.credit]) : null;
                if (debit !== null && debit !== 0) amount = -debit;
                else if (credit !== null && credit !== 0) amount = credit;
            }
            if (amount === null) return;

            // Type column hint (e.g. "Debit" / "Credit" in Capital One Checking)
            if (m.type >= 0 && m.debit < 0 && m.credit < 0) {
                const tv = String(row[m.type] || '').toLowerCase();
                if (/debit|withdrawal|dr\b|out/i.test(tv)) amount = -Math.abs(amount);
                else if (/credit|deposit|cr\b|in\b/i.test(tv)) amount = Math.abs(amount);
            }
            if (batch.invertSign) amount = -amount;

            let currency = batch.currency || state.baseCurrency || 'USD';
            if (m.currency >= 0) {
                const rc = String(row[m.currency] || '').trim().toUpperCase();
                if (CURRENCIES[rc]) currency = rc;
            }
            const fitId = (m.fitId >= 0 && row[m.fitId]) ? String(row[m.fitId]).trim() : '';
            const ref = extractBankRefCode(memo || desc);
            const roundedAmt = Math.round(amount * 100) / 100;

            const rawCat = m.category >= 0 ? String(row[m.category] || '').trim() : '';
            const mappedBankCat = mapBankCategory(rawCat);
            const draft = {
                date,
                amount: roundedAmt,
                currency,
                description: desc,
                originalDescription: desc,
                merchant: rawMerch || '',
                category: mappedBankCat,
                labels: [],
            };
            const auto = autoResolveTransaction(draft, accountName);
            const fp = computeTxFingerprint(date, roundedAmt, desc, batch.accountId, fitId);

            // Check against existing saved transactions (1-to-1 match for smart merge!)
            const candidate = {
                date,
                amount: roundedAmt,
                currency,
                originalDescription: desc,
                merchant: auto.merchant,
                ref,
                fitId,
            };
            const existingMatch = findMatchingTransaction(candidate, state.transactions, usedExistingIds, batch.accountId);
            let isDuplicate = false;
            let mergeTargetId = null;
            let mergeReason = '';

            if (existingMatch) {
                isDuplicate = true;
                mergeTargetId = existingMatch.tx.id;
                mergeReason = existingMatch.reason;
                usedExistingIds.add(existingMatch.tx.id);
            } else {
                // Check exact duplicate within THIS SAME statement batch (different ref codes stay separate!)
                const intraHit = batchSeen.find(s =>
                    s.date === date &&
                    sameAmount(s.amount, roundedAmt) &&
                    s.currency === currency &&
                    ((fitId && s.fitId && fitId === s.fitId) ||
                     (ref && s.ref && ref === s.ref) ||
                     (!ref && !s.ref && normalizeForFingerprint(s.originalDescription) === normalizeForFingerprint(desc)))
                );
                if (intraHit) {
                    isDuplicate = true;
                    mergeReason = 'batch-dup';
                } else {
                    batchSeen.push(candidate);
                }
            }

            resolved.push({
                idx,
                date,
                amount: roundedAmt,
                currency,
                originalDescription: desc,
                merchant: auto.merchant,
                category: auto.category,
                type: auto.type,
                labels: auto.labels,
                ruleMatchedId: auto.ruleMatchedId,
                fitId,
                ref,
                fingerprint: fp,
                isDuplicate,
                mergeTargetId,
                mergeReason,
                include: !isDuplicate,
            });
        });

        batch.resolved = resolved;
        return resolved;
    }

    function mapBankCategory(raw) {
        if (!raw) return '';
        const l = raw.toLowerCase();
        if (CATEGORY_MAP[raw]) return raw;
        if (/grocer/.test(l)) return 'Groceries';
        if (/food|drink|dining|restaurant/.test(l)) return 'Dining & Coffee';
        if (/gas|fuel/.test(l)) return 'Gas & Fuel';
        if (/travel|airline|hotel/.test(l)) return 'Travel & Flights';
        if (/shop|merchandise|retail|department/.test(l)) return 'Shopping & Retail';
        if (/health|medical|wellness|pharmacy/.test(l)) return 'Health & Medical';
        if (/entertain/.test(l)) return 'Entertainment';
        if (/bill|utilit/.test(l)) return 'Utilities & Internet';
        if (/automotive|auto|transport/.test(l)) return 'Auto & Parking';
        if (/education/.test(l)) return 'Education & Research';
        if (/fee|interest/.test(l)) return 'Fees & Interest';
        if (/payment|credit|transfer/.test(l)) return 'Transfers & Card Payments';
        if (/insurance/.test(l)) return 'Insurance';
        if (/charity|gift|donat/.test(l)) return 'Gifts & Charity';
        if (/personal/.test(l)) return 'Personal Care';
        if (/home|rent|housing/.test(l)) return 'Housing & Rent';
        return '';
    }

    // -------------------------------------------------------------------------
    // 6. FILE IMPORT UI HANDLERS
    // -------------------------------------------------------------------------
    window.finHandleFileSelect = async function (event) {
        const files = Array.from(event.target.files || []);
        event.target.value = '';
        if (!files.length) return;
        await ingestFiles(files);
    };

    async function ingestFiles(files) {
        const previewEl = document.getElementById('fin-import-preview');
        if (previewEl) {
            previewEl.classList.remove('hidden');
            previewEl.innerHTML = `<div class="p-6 text-center text-xs text-sky-300"><i class="fas fa-spinner fa-spin mr-2"></i>Parsing ${files.length} statement file(s)...</div>`;
        }
        const newlyStaged = [];
        const errors = [];

        for (const f of files) {
            try {
                const parsed = await parseStatementFile(f);
                if (parsed.isJsonBackup) {
                    handleJsonRestoreText(parsed.rawText);
                    continue;
                }
                const guessedAcc = guessAccountForImport(parsed);
                const accObj = guessedAcc !== 'new' ? getAccountById(guessedAcc) : null;
                const batch = {
                    id: uid('stg'),
                    fileName: parsed.fileName,
                    headers: parsed.headers,
                    dataRows: parsed.dataRows,
                    bankPreset: parsed.bankPreset,
                    datePref: parsed.datePref || 'auto',
                    invertSign: accObj ? Boolean(accObj.invertSign) : Boolean(parsed.invertSign),
                    currency: accObj ? accObj.currency : (parsed.currency || state.baseCurrency || 'USD'),
                    accountId: guessedAcc,
                    newAccountName: (parsed.institution || parsed.bankPreset || f.name.replace(/\.[^.]+$/, '')).slice(0, 40),
                    newAccountType: /credit|amex|discover|sapphire|apple card/i.test(parsed.bankPreset + ' ' + f.name) ? 'credit' : 'checking',
                    last4: parsed.last4 || '',
                    map: Object.assign({}, parsed.map),
                    resolved: [],
                };
                resolveStagedBatch(batch);
                newlyStaged.push(batch);
            } catch (err) {
                errors.push(`${f.name}: ${err.message || err}`);
            }
        }

        stagedImports = stagedImports.concat(newlyStaged);
        renderImportPreview();
        if (errors.length) {
            toast(`Some files failed: ${errors.join(' | ')}`, 'error');
        } else if (newlyStaged.length) {
            toast(`Parsed ${newlyStaged.length} statement(s). Review & click Confirm Import!`);
        }
    }

    function renderImportPreview() {
        const container = document.getElementById('fin-import-preview');
        if (!container) return;
        if (!stagedImports.length) {
            container.classList.add('hidden');
            container.innerHTML = '';
            return;
        }
        container.classList.remove('hidden');

        const colOpts = (headers, selected) => {
            return `<option value="-1" ${selected === -1 ? 'selected' : ''}>— None —</option>` +
                headers.map((h, i) => `<option value="${i}" ${i === selected ? 'selected' : ''}>${esc(h || `Col ${i + 1}`)}</option>`).join('');
        };

        const totalNew = stagedImports.reduce((s, b) => s + b.resolved.filter(r => r.include).length, 0);

        container.innerHTML = `
            <div class="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-700/70">
                <div>
                    <h3 class="text-sm font-bold text-white flex items-center gap-2">
                        <i class="fas fa-check-double text-emerald-400"></i> Review &amp; Confirm Staged Imports (${stagedImports.length} file${stagedImports.length > 1 ? 's' : ''})
                    </h3>
                    <p class="text-[11px] text-slate-400">Verify detected bank columns, sign direction, and auto-assigned labels before committing.</p>
                </div>
                <div class="flex items-center gap-2">
                    <button type="button" onclick="window.finClearStaged()" class="px-3 py-1.5 rounded-lg fin-surface text-xs text-slate-300 hover:text-white">Discard All</button>
                    <button type="button" onclick="window.finCommitAllStaged()" class="px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow">
                        <i class="fas fa-check mr-1"></i> Confirm &amp; Import ${totalNew} New Tx
                    </button>
                </div>
            </div>
            <div class="space-y-4">
                ${stagedImports.map((b, bi) => {
                    const addCnt = b.resolved.filter(r => r.include).length;
                    const dupCnt = b.resolved.filter(r => r.isDuplicate).length;
                    const accOptions = `<option value="new" ${b.accountId === 'new' ? 'selected' : ''}>+ Create New Account</option>` +
                        state.accounts.map(a => `<option value="${esc(a.id)}" ${b.accountId === a.id ? 'selected' : ''}>${esc(a.name)} (${esc(a.currency)})</option>`).join('');
                    const curOptions = Object.keys(CURRENCIES).map(c => `<option value="${c}" ${b.currency === c ? 'selected' : ''}>${c}</option>`).join('');
                    const previewRows = b.resolved.slice(0, 12);
                    return `
                    <div class="p-4 rounded-xl fin-surface space-y-3">
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <div class="flex flex-wrap items-center gap-2">
                                <span class="text-xs font-bold text-white"><i class="fas fa-file-csv text-sky-400 mr-1.5"></i>${esc(b.fileName)}</span>
                                <span class="px-2 py-0.5 rounded-full text-[10px] font-mono bg-sky-500/15 text-sky-300 border border-sky-500/30">${esc(b.bankPreset)}</span>
                                <span class="px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/15 text-emerald-300">${addCnt} new</span>
                                ${dupCnt ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-mono bg-sky-500/15 text-sky-300">${dupCnt} will merge</span>` : ''}
                            </div>
                            <button type="button" onclick="window.finRemoveStaged(${bi})" class="text-[11px] text-rose-400 hover:text-rose-300"><i class="fas fa-times mr-1"></i>Remove</button>
                        </div>

                        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 text-xs">
                            <div>
                                <label class="block text-[10px] uppercase text-slate-400 mb-0.5">Target Account</label>
                                <select onchange="window.finUpdateStaged(${bi}, 'accountId', this.value)" class="fin-input w-full px-2 py-1.5 text-xs">${accOptions}</select>
                            </div>
                            ${b.accountId === 'new' ? `
                            <div>
                                <label class="block text-[10px] uppercase text-slate-400 mb-0.5">New Account Name</label>
                                <input type="text" value="${esc(b.newAccountName)}" onchange="window.finUpdateStaged(${bi}, 'newAccountName', this.value)" class="fin-input w-full px-2 py-1.5 text-xs" />
                            </div>` : ''}
                            <div>
                                <label class="block text-[10px] uppercase text-slate-400 mb-0.5">Currency</label>
                                <select onchange="window.finUpdateStaged(${bi}, 'currency', this.value)" class="fin-input w-full px-2 py-1.5 text-xs font-mono">${curOptions}</select>
                            </div>
                            <div>
                                <label class="block text-[10px] uppercase text-slate-400 mb-0.5">Date Format</label>
                                <select onchange="window.finUpdateStaged(${bi}, 'datePref', this.value)" class="fin-input w-full px-2 py-1.5 text-xs">
                                    <option value="auto" ${b.datePref === 'auto' ? 'selected' : ''}>Auto Detect</option>
                                    <option value="mdy" ${b.datePref === 'mdy' ? 'selected' : ''}>MM/DD/YYYY (US)</option>
                                    <option value="dmy" ${b.datePref === 'dmy' ? 'selected' : ''}>DD/MM/YYYY (EG/EU)</option>
                                </select>
                            </div>
                            <div class="flex items-end pb-1">
                                <label class="inline-flex items-center gap-1.5 text-[11px] text-amber-300 cursor-pointer">
                                    <input type="checkbox" ${b.invertSign ? 'checked' : ''} onchange="window.finUpdateStaged(${bi}, 'invertSign', this.checked)" class="accent-amber-500" />
                                    Invert +/- Signs
                                </label>
                            </div>
                        </div>

                        <details class="text-[11px]">
                            <summary class="cursor-pointer text-slate-400 hover:text-sky-300 select-none">Adjust Column Mapping (${b.headers.length} columns detected)</summary>
                            <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2 pt-2">
                                <div><label class="text-[10px] text-slate-400">Date</label><select onchange="window.finUpdateStagedMap(${bi}, 'date', this.value)" class="fin-input w-full px-1.5 py-1 text-[11px]">${colOpts(b.headers, b.map.date)}</select></div>
                                <div><label class="text-[10px] text-slate-400">Description</label><select onchange="window.finUpdateStagedMap(${bi}, 'desc', this.value)" class="fin-input w-full px-1.5 py-1 text-[11px]">${colOpts(b.headers, b.map.desc)}</select></div>
                                <div><label class="text-[10px] text-slate-400">Amount</label><select onchange="window.finUpdateStagedMap(${bi}, 'amount', this.value)" class="fin-input w-full px-1.5 py-1 text-[11px]">${colOpts(b.headers, b.map.amount)}</select></div>
                                <div><label class="text-[10px] text-slate-400">Debit</label><select onchange="window.finUpdateStagedMap(${bi}, 'debit', this.value)" class="fin-input w-full px-1.5 py-1 text-[11px]">${colOpts(b.headers, b.map.debit)}</select></div>
                                <div><label class="text-[10px] text-slate-400">Credit</label><select onchange="window.finUpdateStagedMap(${bi}, 'credit', this.value)" class="fin-input w-full px-1.5 py-1 text-[11px]">${colOpts(b.headers, b.map.credit)}</select></div>
                                <div><label class="text-[10px] text-slate-400">Category</label><select onchange="window.finUpdateStagedMap(${bi}, 'category', this.value)" class="fin-input w-full px-1.5 py-1 text-[11px]">${colOpts(b.headers, b.map.category)}</select></div>
                            </div>
                        </details>

                        ${b.resolved.length === 0
                            ? `<div class="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">No valid transactions matched yet. Try expanding "Adjust Column Mapping" above.</div>`
                            : `<div class="overflow-x-auto max-h-[260px] overflow-y-auto border border-slate-700/60 rounded-lg">
                                <table class="w-full text-[11px]">
                                    <thead class="bg-slate-900/80 text-[10px] uppercase text-slate-400 sticky top-0">
                                        <tr>
                                            <th class="text-left p-2">Status</th>
                                            <th class="text-left p-2">Date</th>
                                            <th class="text-left p-2">Resolved Merchant</th>
                                            <th class="text-left p-2">Auto Category &amp; Labels</th>
                                            <th class="text-right p-2">Amount</th>
                                        </tr>
                                    </thead>
                                    <tbody class="divide-y divide-slate-800/70">
                                        ${previewRows.map(r => {
                                            const cm = getCategoryMeta(r.category);
                                            return `<tr class="${r.isDuplicate ? 'opacity-45' : ''}">
                                                <td class="p-2">${r.isDuplicate ? `<span class="px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 text-[9px] font-mono" title="Matched existing (${esc(r.mergeReason || 'dup')})">MERGE</span>` : `<span class="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[9px] font-mono">${esc(r.type.toUpperCase())}</span>`}</td>
                                                <td class="p-2 font-mono text-slate-300 whitespace-nowrap">${esc(r.date)}</td>
                                                <td class="p-2"><div class="text-white font-semibold">${esc(r.merchant)}</div><div class="text-[10px] text-slate-500 truncate max-w-[260px]">${esc(r.originalDescription)}</div></td>
                                                <td class="p-2"><span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px]" style="background:${cm.color}22;color:${cm.color};border:1px solid ${cm.color}55">${esc(r.category)}</span> ${r.labels.map(l => `<span class="text-[9px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">#${esc(l)}</span>`).join(' ')}</td>
                                                <td class="p-2 text-right fin-num font-bold whitespace-nowrap ${r.amount < 0 ? 'text-rose-400' : 'text-emerald-400'}">${fmtMoney(r.amount, r.currency, true)}</td>
                                            </tr>`;
                                        }).join('')}
                                    </tbody>
                                </table>
                            </div>
                            ${b.resolved.length > previewRows.length ? `<div class="text-[10px] text-slate-500 text-right">Showing first ${previewRows.length} of ${b.resolved.length} parsed rows.</div>` : ''}`}
                    </div>`;
                }).join('')}
            </div>`;
    }

    window.finUpdateStaged = function (bi, key, val) {
        if (!stagedImports[bi]) return;
        stagedImports[bi][key] = val;
        resolveStagedBatch(stagedImports[bi]);
        renderImportPreview();
    };

    window.finUpdateStagedMap = function (bi, key, val) {
        if (!stagedImports[bi]) return;
        stagedImports[bi].map[key] = parseInt(val, 10);
        resolveStagedBatch(stagedImports[bi]);
        renderImportPreview();
    };

    window.finRemoveStaged = function (bi) {
        stagedImports.splice(bi, 1);
        renderImportPreview();
    };

    window.finClearStaged = function () {
        stagedImports = [];
        renderImportPreview();
    };

    window.finCommitAllStaged = function () {
        let totalAdded = 0, totalMerged = 0, totalEnriched = 0;
        const usedExistingIds = new Set();

        stagedImports.forEach(b => {
            let accId = b.accountId;
            if (accId === 'new') {
                // Reuse existing matching account by last4 + currency before creating a duplicate account!
                const reuse = (b.last4 && state.accounts.find(a => a.last4 && a.last4 === b.last4 && a.currency === (b.currency || state.baseCurrency)))
                    || state.accounts.find(a => normalizeForFingerprint(a.name) === normalizeForFingerprint(b.newAccountName || '') && a.currency === (b.currency || state.baseCurrency));
                if (reuse) {
                    accId = reuse.id;
                } else {
                    const newAcc = {
                        id: uid('acc'),
                        name: b.newAccountName || 'Bank Account',
                        institution: b.bankPreset.replace(/\s*\(.*\)$/, ''),
                        type: b.newAccountType || 'checking',
                        currency: b.currency || state.baseCurrency || 'USD',
                        last4: b.last4 || '',
                        invertSign: Boolean(b.invertSign),
                        createdAt: new Date().toISOString(),
                    };
                    state.accounts.push(newAcc);
                    accId = newAcc.id;
                }
            }
            const impId = uid('imp');
            let added = 0, merged = 0;
            let dateMin = '', dateMax = '';

            b.resolved.forEach(r => {
                // Re-match against live state so overlapping staged files in the SAME drop ALSO merge cleanly!
                let targetTx = r.mergeTargetId ? state.transactions.find(t => t.id === r.mergeTargetId) : null;
                if (!targetTx && r.isDuplicate && r.mergeReason === 'batch-dup') {
                    merged++;
                    return;
                }
                if (!targetTx) {
                    const liveMatch = findMatchingTransaction(r, state.transactions, usedExistingIds, accId);
                    if (liveMatch) targetTx = liveMatch.tx;
                }

                if (targetTx) {
                    usedExistingIds.add(targetTx.id);
                    const enriched = mergeTransactionRecords(targetTx, r, b.fileName);
                    if (enriched) totalEnriched++;
                    merged++;
                    return;
                }

                if (!r.include) { merged++; return; }

                // Compute fingerprint with the REAL resolved accId (never 'new' or raw account name!)
                const finalFp = computeTxFingerprint(r.date, r.amount, r.originalDescription, accId, r.fitId);
                const tx = {
                    id: uid('tx'),
                    importId: impId,
                    fingerprint: finalFp,
                    fitId: r.fitId || '',
                    ref: r.ref || '',
                    date: r.date,
                    description: r.merchant,
                    originalDescription: r.originalDescription,
                    merchant: r.merchant,
                    amount: r.amount,
                    currency: r.currency,
                    accountId: accId,
                    category: r.category,
                    labels: r.labels,
                    type: r.type,
                    reviewed: false,
                    notes: '',
                    sourceFile: b.fileName,
                    mergedSources: [b.fileName],
                    ruleMatchedId: r.ruleMatchedId,
                    createdAt: new Date().toISOString(),
                };
                state.transactions.push(tx);
                usedExistingIds.add(tx.id);
                added++;
                if (!dateMin || r.date < dateMin) dateMin = r.date;
                if (!dateMax || r.date > dateMax) dateMax = r.date;
            });

            state.imports.unshift({
                id: impId,
                fileName: b.fileName,
                bankPreset: b.bankPreset,
                accountId: accId,
                importedAt: new Date().toISOString(),
                rowsTotal: b.resolved.length,
                rowsAdded: added,
                rowsSkippedDup: merged,
                dateMin,
                dateMax,
            });
            totalAdded += added;
            totalMerged += merged;
        });

        stagedImports = [];
        saveState();
        renderImportPreview();
        renderAllFinance();
        toast(`Imported ${totalAdded} new transaction(s)${totalMerged ? ` and merged ${totalMerged} existing (${totalEnriched} enriched)` : ''}!`);
        if (totalAdded > 0) window.finSwitchSubtab('overview');
    };

    window.finDeduplicateExisting = function () {
        if (state.transactions.length < 2) { toast('Not enough transactions to deduplicate.', 'info'); return; }
        const kept = [];
        const usedIds = new Set();
        let mergedCount = 0;

        // Sort reviewed/annotated/oldest first so user edits win as the canonical record
        const ordered = [...state.transactions].sort((a, b) => {
            if (Boolean(b.reviewed) !== Boolean(a.reviewed)) return (b.reviewed ? 1 : 0) - (a.reviewed ? 1 : 0);
            if (Boolean(b.notes) !== Boolean(a.notes)) return (b.notes ? 1 : 0) - (a.notes ? 1 : 0);
            return (a.createdAt || '').localeCompare(b.createdAt || '');
        });

        ordered.forEach(tx => {
            // Only merge across DIFFERENT import batches OR identical ref/description with exact amount
            const match = findMatchingTransaction(
                { date: tx.date, amount: tx.amount, currency: tx.currency, originalDescription: tx.originalDescription, merchant: tx.merchant, ref: tx.ref || extractBankRefCode(tx.originalDescription), fitId: tx.fitId || '' },
                kept.filter(k => k.importId !== tx.importId || (tx.ref && k.ref && tx.ref === k.ref) || normalizeForFingerprint(k.originalDescription) === normalizeForFingerprint(tx.originalDescription)),
                usedIds,
                tx.accountId
            );
            if (match) {
                mergeTransactionRecords(match.tx, tx, tx.sourceFile || 'import');
                if (tx.notes && !match.tx.notes) match.tx.notes = tx.notes;
                if (tx.reviewed) match.tx.reviewed = true;
                mergedCount++;
            } else {
                // Ensure fingerprint is normalized with real accountId
                tx.fingerprint = computeTxFingerprint(tx.date, tx.amount, tx.originalDescription || tx.description, tx.accountId, tx.fitId);
                kept.push(tx);
            }
        });

        state.transactions = kept;
        saveState();
        renderAllFinance();
        toast(mergedCount ? `Resolved & merged ${mergedCount} duplicate transaction(s) → ${kept.length} unique entries!` : 'All transactions are already unique — no duplicates found.');
    };

    window.finUndoImport = function (impId) {
        const imp = state.imports.find(i => i.id === impId);
        if (!imp) return;
        if (!confirm(`Undo import "${imp.fileName}" and remove all ${imp.rowsAdded} transactions from this batch?`)) return;
        state.transactions = state.transactions.filter(t => t.importId !== impId);
        state.imports = state.imports.filter(i => i.id !== impId);
        saveState();
        renderAllFinance();
        toast(`Removed batch "${imp.fileName}".`);
    };

    function renderImportHistory() {
        const el = document.getElementById('fin-import-history');
        if (!el) return;
        if (!state.imports.length) {
            el.innerHTML = `<div class="text-xs text-slate-500 py-4 text-center">No statements uploaded yet.</div>`;
            return;
        }
        el.innerHTML = `
            <table class="w-full text-xs">
                <thead class="text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-700/70">
                    <tr>
                        <th class="text-left py-2 pr-3">Uploaded File</th>
                        <th class="text-left py-2 pr-3">Bank Preset</th>
                        <th class="text-left py-2 pr-3">Account</th>
                        <th class="text-left py-2 pr-3">Date Span</th>
                        <th class="text-right py-2 pr-3">Added / Skipped</th>
                        <th class="text-right py-2">Action</th>
                    </tr>
                </thead>
                <tbody class="divide-y divide-slate-800/70">
                    ${state.imports.map(i => {
                        const acc = getAccountById(i.accountId);
                        return `<tr>
                            <td class="py-2 pr-3 font-semibold text-white">${esc(i.fileName)}<div class="text-[10px] text-slate-500">${esc(new Date(i.importedAt).toLocaleString())}</div></td>
                            <td class="py-2 pr-3 text-sky-300">${esc(i.bankPreset)}</td>
                            <td class="py-2 pr-3 text-slate-300">${esc(acc ? acc.name : 'Deleted')}</td>
                            <td class="py-2 pr-3 font-mono text-[11px] text-slate-400">${esc(i.dateMin || '—')} → ${esc(i.dateMax || '—')}</td>
                            <td class="py-2 pr-3 text-right fin-num"><span class="text-emerald-400">+${i.rowsAdded}</span> / <span class="text-amber-300">${i.rowsSkippedDup} dup</span></td>
                            <td class="py-2 text-right"><button type="button" onclick="window.finUndoImport('${esc(i.id)}')" class="text-rose-400 hover:text-rose-300 text-[11px] font-semibold"><i class="fas fa-undo mr-1"></i>Undo</button></td>
                        </tr>`;
                    }).join('')}
                </tbody>
            </table>`;
    }

    window.finRunAutoRulesOnAll = function () {
        if (!state.transactions.length) { toast('No transactions to classify.', 'warn'); return; }
        let updated = 0;
        state.transactions.forEach(tx => {
            const acc = getAccountById(tx.accountId);
            const auto = autoResolveTransaction(Object.assign({}, tx, { category: '' }), acc ? acc.name : '');
            if (auto.category !== tx.category || auto.type !== tx.type || auto.merchant !== tx.merchant || JSON.stringify(auto.labels) !== JSON.stringify(tx.labels)) {
                tx.category = auto.category;
                tx.type = auto.type;
                tx.merchant = auto.merchant;
                tx.labels = auto.labels;
                tx.ruleMatchedId = auto.ruleMatchedId;
                updated++;
            }
        });
        saveState();
        renderAllFinance();
        toast(`Re-applied auto-labeling rules: updated ${updated} transaction(s).`);
    };

    // -------------------------------------------------------------------------
    // 7. FILTERING HELPERS
    // -------------------------------------------------------------------------
    function getPeriodBounds() {
        const p = document.getElementById('fin-period-filter')?.value || 'last_12m';
        const now = new Date();
        const pad = n => String(n).padStart(2, '0');
        const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

        if (p === 'all') return { from: '', to: '' };
        if (p === 'custom') {
            return {
                from: document.getElementById('fin-date-from')?.value || '',
                to: document.getElementById('fin-date-to')?.value || '',
            };
        }
        if (p === 'this_month') {
            return { from: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`, to: iso(now) };
        }
        if (p === 'last_month') {
            const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
            const end = new Date(now.getFullYear(), now.getMonth(), 0);
            return { from: iso(start), to: iso(end) };
        }
        if (p === 'ytd') {
            return { from: `${now.getFullYear()}-01-01`, to: iso(now) };
        }
        const monthsBack = p === 'last_3m' ? 3 : (p === 'last_6m' ? 6 : 12);
        const start = new Date(now.getFullYear(), now.getMonth() - monthsBack + 1, 1);
        return { from: iso(start), to: iso(now) };
    }

    function getGlobalFilteredTxs(respectHideTransfers) {
        const { from, to } = getPeriodBounds();
        const accFilter = document.getElementById('fin-account-filter')?.value || 'all';
        const hideTransfers = respectHideTransfers && (document.getElementById('fin-hide-transfers')?.checked ?? true);

        return state.transactions.filter(t => {
            if (from && t.date < from) return false;
            if (to && t.date > to) return false;
            if (accFilter !== 'all' && t.accountId !== accFilter) return false;
            if (hideTransfers && t.type === 'transfer') return false;
            return true;
        });
    }

    // -------------------------------------------------------------------------
    // 8. OVERVIEW & CHARTS RENDERING
    // -------------------------------------------------------------------------
    async function renderOverview() {
        const txs = getGlobalFilteredTxs(true);
        const allPeriodTxs = getGlobalFilteredTxs(false);

        let income = 0, expense = 0, incCount = 0, expCount = 0;
        const catSpend = {};
        const merchSpend = {};
        const monthly = {};

        txs.forEach(t => {
            const amt = convertToBase(t.amount, t.currency);
            const mo = t.date.slice(0, 7);
            if (!monthly[mo]) monthly[mo] = { income: 0, expense: 0 };

            if (t.type === 'income' || (t.type !== 'transfer' && amt > 0)) {
                income += Math.abs(amt);
                incCount++;
                monthly[mo].income += Math.abs(amt);
            } else if (t.type === 'expense' || (t.type !== 'transfer' && amt < 0)) {
                const abs = Math.abs(amt);
                expense += abs;
                expCount++;
                monthly[mo].expense += abs;
                const c = t.category || 'Uncategorized';
                catSpend[c] = (catSpend[c] || 0) + abs;
                const m = t.merchant || 'Unknown';
                merchSpend[m] = (merchSpend[m] || 0) + abs;
            }
        });

        const net = income - expense;
        const savRate = income > 0 ? (net / income) * 100 : 0;
        const unreviewed = state.transactions.filter(t => !t.reviewed).length;
        const nwTotals = computeNetWorthTotals();

        const setEl = (id, txt, cls) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.textContent = txt;
            if (cls) el.className = cls;
        };

        setEl('fin-kpi-income', fmtMoney(income));
        setEl('fin-kpi-income-sub', `${incCount} inflow${incCount === 1 ? '' : 's'}`);
        setEl('fin-kpi-expense', fmtMoney(expense));
        setEl('fin-kpi-expense-sub', `${expCount} outflow${expCount === 1 ? '' : 's'}`);
        setEl('fin-kpi-net', fmtMoney(net, null, true), `fin-num text-xl font-bold ${net >= 0 ? 'text-emerald-400' : 'text-rose-400'}`);
        setEl('fin-kpi-net-sub', net >= 0 ? 'Positive cash flow' : 'Net deficit');
        setEl('fin-kpi-savings-rate', `${savRate.toFixed(1)}%`, `fin-num text-xl font-bold ${savRate >= 20 ? 'text-emerald-400' : (savRate >= 0 ? 'text-sky-300' : 'text-rose-400')}`);
        setEl('fin-kpi-savings-sub', savRate >= 20 ? 'Exceeds 20% target' : 'Target: 20%+');
        setEl('fin-kpi-networth', fmtCompact(nwTotals.netWorth));
        setEl('fin-kpi-review-sub', `${unreviewed} need${unreviewed === 1 ? 's' : ''} review`);

        // Category legend (clickable -> filter transactions tab)
        const sortedCats = Object.entries(catSpend).sort((a, b) => b[1] - a[1]);
        const legEl = document.getElementById('fin-category-legend');
        if (legEl) {
            if (!sortedCats.length) {
                legEl.innerHTML = `<div class="text-center text-slate-500 py-2">No expense data in period.</div>`;
            } else {
                legEl.innerHTML = sortedCats.map(([cat, amt]) => {
                    const cm = getCategoryMeta(cat);
                    const pct = expense > 0 ? (amt / expense) * 100 : 0;
                    return `<button type="button" onclick="window.finJumpToCategory('${esc(cat)}')" class="w-full flex items-center justify-between gap-2 px-2 py-1 rounded hover:bg-slate-800/80 transition text-left">
                        <span class="flex items-center gap-2 min-w-0">
                            <span class="w-2.5 h-2.5 rounded-full flex-shrink-0" style="background:${cm.color}"></span>
                            <span class="truncate text-slate-200">${esc(cat)}</span>
                        </span>
                        <span class="fin-num whitespace-nowrap text-slate-300">${fmtMoney(amt)} <span class="text-slate-500 text-[10px]">${pct.toFixed(0)}%</span></span>
                    </button>`;
                }).join('');
            }
        }

        // Budgets overview (current month)
        renderOverviewBudgets();

        // Recent transactions table
        const recentBody = document.getElementById('fin-recent-tx-tbody');
        if (recentBody) {
            const recent = [...allPeriodTxs].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 10);
            if (!recent.length) {
                recentBody.innerHTML = `<tr><td colspan="5" class="py-6 text-center text-slate-500">No transactions in this period.</td></tr>`;
            } else {
                recentBody.innerHTML = recent.map(t => {
                    const cm = getCategoryMeta(t.category);
                    const acc = getAccountById(t.accountId);
                    const amtBase = convertToBase(t.amount, t.currency);
                    return `<tr class="hover:bg-slate-800/40 cursor-pointer" onclick="window.finOpenTxModal('${esc(t.id)}')">
                        <td class="py-2 pr-3 font-mono text-[11px] text-slate-400 whitespace-nowrap">${esc(t.date)}</td>
                        <td class="py-2 pr-3">
                            <div class="font-semibold text-white truncate max-w-[230px]">${esc(t.merchant)}</div>
                            ${t.labels?.length ? `<div class="flex flex-wrap gap-1 mt-0.5">${t.labels.slice(0, 3).map(l => `<span class="text-[9px] px-1.5 rounded bg-slate-800 text-slate-400">#${esc(l)}</span>`).join('')}</div>` : ''}
                        </td>
                        <td class="py-2 pr-3 whitespace-nowrap"><span class="px-2 py-0.5 rounded-full text-[10px]" style="background:${cm.color}22;color:${cm.color}">${esc(t.category)}</span></td>
                        <td class="py-2 pr-3 text-slate-400 hidden sm:table-cell truncate max-w-[130px]">${esc(acc ? acc.name : '—')}</td>
                        <td class="py-2 text-right fin-num font-bold whitespace-nowrap ${t.type === 'transfer' ? 'text-slate-400' : (amtBase < 0 ? 'text-rose-400' : 'text-emerald-400')}">${fmtMoney(amtBase, null, true)}</td>
                    </tr>`;
                }).join('');
            }
        }

        // Charts via Chart.js
        const ChartLib = await ensureChartJs();
        if (!ChartLib) return;
        ChartLib.defaults.color = '#9ca3af';
        ChartLib.defaults.font.family = "'Inter', system-ui, sans-serif";

        // 1. Monthly Income vs Expenses + Net Line
        const sortedMonths = Object.keys(monthly).sort();
        const capEl = document.getElementById('fin-chart-cashflow-caption');
        if (capEl) capEl.textContent = `${sortedMonths.length} month${sortedMonths.length === 1 ? '' : 's'}`;

        destroyChart('fin-chart-cashflow');
        const cfCanvas = document.getElementById('fin-chart-cashflow');
        if (cfCanvas) {
            charts['fin-chart-cashflow'] = new ChartLib(cfCanvas, {
                type: 'bar',
                data: {
                    labels: sortedMonths.map(fmtMonthLabel),
                    datasets: [
                        { label: 'Income', data: sortedMonths.map(m => round2(monthly[m].income)), backgroundColor: 'rgba(16,185,129,0.75)', borderRadius: 5 },
                        { label: 'Expenses', data: sortedMonths.map(m => round2(monthly[m].expense)), backgroundColor: 'rgba(244,63,94,0.75)', borderRadius: 5 },
                        { label: 'Net Cash Flow', data: sortedMonths.map(m => round2(monthly[m].income - monthly[m].expense)), type: 'line', borderColor: '#38bdf8', backgroundColor: '#38bdf8', tension: 0.3, borderWidth: 2.5, pointRadius: 4 },
                    ],
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    interaction: { mode: 'index', intersect: false },
                    scales: {
                        x: { grid: { color: 'rgba(255,255,255,0.04)' } },
                        y: { grid: { color: 'rgba(255,255,255,0.06)' }, ticks: { callback: v => fmtCompact(v) } },
                    },
                    plugins: {
                        legend: { position: 'top', labels: { boxWidth: 12, font: { size: 11 } } },
                        tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${fmtMoney(ctx.parsed.y)}` } },
                    },
                },
            });
        }

        // 2. Spending by Category Doughnut
        destroyChart('fin-chart-categories');
        const catCanvas = document.getElementById('fin-chart-categories');
        if (catCanvas) {
            const topCats = sortedCats.slice(0, 10);
            const otherSum = sortedCats.slice(10).reduce((s, [, v]) => s + v, 0);
            if (otherSum > 0) topCats.push(['Other', otherSum]);
            charts['fin-chart-categories'] = new ChartLib(catCanvas, {
                type: 'doughnut',
                data: {
                    labels: topCats.length ? topCats.map(([k]) => k) : ['No Data'],
                    datasets: [{
                        data: topCats.length ? topCats.map(([, v]) => round2(v)) : [1],
                        backgroundColor: topCats.length ? topCats.map(([k]) => getCategoryMeta(k).color) : ['#353942'],
                        borderColor: '#222428',
                        borderWidth: 2,
                    }],
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    cutout: '64%',
                    onClick: (_, els) => {
                        if (els.length && topCats[els[0].index]) {
                            window.finJumpToCategory(topCats[els[0].index][0]);
                        }
                    },
                    plugins: {
                        legend: { display: false },
                        tooltip: { callbacks: { label: ctx => `${ctx.label}: ${fmtMoney(ctx.parsed)}` } },
                    },
                },
            });
        }

        // 3. Cumulative Cash Flow Trend
        destroyChart('fin-chart-cumulative');
        const cumCanvas = document.getElementById('fin-chart-cumulative');
        if (cumCanvas) {
            const byDate = {};
            txs.forEach(t => {
                const a = convertToBase(t.amount, t.currency);
                byDate[t.date] = (byDate[t.date] || 0) + a;
            });
            const dates = Object.keys(byDate).sort();
            let running = 0;
            const cumVals = dates.map(d => { running += byDate[d]; return round2(running); });
            charts['fin-chart-cumulative'] = new ChartLib(cumCanvas, {
                type: 'line',
                data: {
                    labels: dates,
                    datasets: [{
                        label: 'Cumulative Net',
                        data: cumVals,
                        borderColor: '#38bdf8',
                        backgroundColor: 'rgba(56,189,248,0.14)',
                        fill: true,
                        tension: 0.25,
                        pointRadius: dates.length > 40 ? 0 : 2.5,
                        borderWidth: 2,
                    }],
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    scales: {
                        x: { grid: { display: false }, ticks: { maxTicksLimit: 7 } },
                        y: { grid: { color: 'rgba(255,255,255,0.06)' }, ticks: { callback: v => fmtCompact(v) } },
                    },
                    plugins: {
                        legend: { display: false },
                        tooltip: { callbacks: { label: ctx => fmtMoney(ctx.parsed.y, null, true) } },
                    },
                },
            });
        }

        // 4. Top 10 Merchants Horizontal Bar
        destroyChart('fin-chart-merchants');
        const merchCanvas = document.getElementById('fin-chart-merchants');
        if (merchCanvas) {
            const topM = Object.entries(merchSpend).sort((a, b) => b[1] - a[1]).slice(0, 10);
            charts['fin-chart-merchants'] = new ChartLib(merchCanvas, {
                type: 'bar',
                data: {
                    labels: topM.map(([k]) => k.length > 22 ? k.slice(0, 21) + '…' : k),
                    datasets: [{
                        label: 'Spend',
                        data: topM.map(([, v]) => round2(v)),
                        backgroundColor: 'rgba(168,85,247,0.75)',
                        borderRadius: 4,
                    }],
                },
                options: {
                    indexAxis: 'y',
                    responsive: true,
                    maintainAspectRatio: false,
                    scales: {
                        x: { grid: { color: 'rgba(255,255,255,0.06)' }, ticks: { callback: v => fmtCompact(v) } },
                        y: { grid: { display: false } },
                    },
                    plugins: {
                        legend: { display: false },
                        tooltip: { callbacks: { label: ctx => fmtMoney(ctx.parsed.x) } },
                    },
                },
            });
        }
    }

    function fmtMonthLabel(ym) {
        const [y, m] = ym.split('-');
        const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        return `${names[(+m || 1) - 1]} ${String(y).slice(2)}`;
    }

    function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

    function getCurrentMonthSpendByCategory() {
        const ym = todayISO().slice(0, 7);
        const spend = {};
        state.transactions.forEach(t => {
            if (t.date.slice(0, 7) !== ym || t.type !== 'expense') return;
            const c = t.category || 'Uncategorized';
            spend[c] = (spend[c] || 0) + Math.abs(convertToBase(t.amount, t.currency));
        });
        return { ym, spend };
    }

    function renderOverviewBudgets() {
        const el = document.getElementById('fin-overview-budgets');
        const lbl = document.getElementById('fin-budget-month-label');
        if (!el) return;
        const { ym, spend } = getCurrentMonthSpendByCategory();
        if (lbl) lbl.textContent = `${fmtMonthLabel(ym)} progress`;
        const entries = Object.entries(state.budgets || {}).filter(([, tgt]) => Number(tgt) > 0);
        if (!entries.length) {
            el.innerHTML = `<div class="text-xs text-slate-500 py-6 text-center">No monthly budgets set yet. <button type="button" onclick="window.finSwitchSubtab('budgets')" class="text-sky-400 underline">Set budgets</button> or auto-fill from your 3-month average.</div>`;
            return;
        }
        el.innerHTML = entries.map(([cat, target]) => {
            const actual = spend[cat] || 0;
            const pct = Math.min(100, (actual / target) * 100);
            const over = actual > target;
            const warn = !over && pct >= 80;
            const barColor = over ? '#f43f5e' : (warn ? '#f59e0b' : '#10b981');
            return `<div class="space-y-1">
                <div class="flex items-center justify-between text-xs">
                    <span class="text-slate-200 font-semibold">${esc(cat)}</span>
                    <span class="fin-num ${over ? 'text-rose-400 font-bold' : 'text-slate-300'}">${fmtMoney(actual)} <span class="text-slate-500">/ ${fmtMoney(target)}</span></span>
                </div>
                <div class="h-2 rounded-full bg-slate-800 overflow-hidden">
                    <div class="h-full rounded-full transition-all" style="width:${pct.toFixed(1)}%;background:${barColor}"></div>
                </div>
            </div>`;
        }).join('');
    }

    window.finJumpToCategory = function (cat) {
        window.finSwitchSubtab('transactions');
        const sel = document.getElementById('fin-tx-cat-filter');
        if (sel) sel.value = cat;
        txPage = 1;
        window.finRenderTransactions();
    };

    // -------------------------------------------------------------------------
    // 9. TRANSACTIONS LEDGER
    // -------------------------------------------------------------------------
    function getLedgerFilteredTxs() {
        let txs = getGlobalFilteredTxs(false);
        const q = (document.getElementById('fin-tx-search')?.value || '').trim().toLowerCase();
        const cat = document.getElementById('fin-tx-cat-filter')?.value || 'all';
        const lbl = document.getElementById('fin-tx-label-filter')?.value || 'all';
        const typ = document.getElementById('fin-tx-type-filter')?.value || 'all';
        const rev = document.getElementById('fin-tx-review-filter')?.value || 'all';

        txs = txs.filter(t => {
            if (cat !== 'all' && t.category !== cat) return false;
            if (lbl !== 'all' && !(t.labels || []).includes(lbl)) return false;
            if (typ !== 'all' && t.type !== typ) return false;
            if (rev === 'unreviewed' && t.reviewed) return false;
            if (rev === 'reviewed' && !t.reviewed) return false;
            if (q) {
                const hay = `${t.merchant} ${t.originalDescription} ${t.category} ${(t.labels || []).join(' ')} ${t.notes || ''}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });

        txs.sort((a, b) => {
            let av, bv;
            if (txSortField === 'amount') { av = convertToBase(a.amount, a.currency); bv = convertToBase(b.amount, b.currency); return txSortDir === 'asc' ? av - bv : bv - av; }
            if (txSortField === 'merchant') { av = (a.merchant || '').toLowerCase(); bv = (b.merchant || '').toLowerCase(); }
            else { av = a.date; bv = b.date; }
            if (av < bv) return txSortDir === 'asc' ? -1 : 1;
            if (av > bv) return txSortDir === 'asc' ? 1 : -1;
            return 0;
        });
        return txs;
    }

    window.finRenderTransactions = function () {
        const txs = getLedgerFilteredTxs();
        const totalIn = txs.filter(t => t.type === 'income').reduce((s, t) => s + Math.abs(convertToBase(t.amount, t.currency)), 0);
        const totalOut = txs.filter(t => t.type === 'expense').reduce((s, t) => s + Math.abs(convertToBase(t.amount, t.currency)), 0);

        const sumEl = document.getElementById('fin-tx-filter-summary');
        const totEl = document.getElementById('fin-tx-filter-totals');
        if (sumEl) sumEl.textContent = `Showing ${txs.length} transaction${txs.length === 1 ? '' : 's'}`;
        if (totEl) totEl.innerHTML = `<span class="text-emerald-400">+${fmtMoney(totalIn)}</span> &nbsp;•&nbsp; <span class="text-rose-400">-${fmtMoney(totalOut)}</span>`;

        ['date', 'merchant', 'amount'].forEach(f => {
            const el = document.getElementById(`fin-sort-${f}`);
            if (el) el.textContent = txSortField === f ? (txSortDir === 'asc' ? '▲' : '▼') : '';
        });

        const totalPages = Math.max(1, Math.ceil(txs.length / TX_PAGE_SIZE));
        if (txPage > totalPages) txPage = totalPages;
        const pageSlice = txs.slice((txPage - 1) * TX_PAGE_SIZE, txPage * TX_PAGE_SIZE);

        const tbody = document.getElementById('fin-tx-tbody');
        if (tbody) {
            if (!pageSlice.length) {
                tbody.innerHTML = `<tr><td colspan="8" class="py-10 text-center text-slate-500">No matching transactions. Adjust filters or upload a bank statement.</td></tr>`;
            } else {
                const catSelectOpts = (cur) => CATEGORIES.map(c => `<option value="${esc(c.name)}" ${c.name === cur ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
                tbody.innerHTML = pageSlice.map(t => {
                    const acc = getAccountById(t.accountId);
                    const cm = getCategoryMeta(t.category);
                    const checked = selectedTxIds.has(t.id);
                    const isForeign = (t.currency || state.baseCurrency) !== state.baseCurrency;
                    const amtBase = convertToBase(t.amount, t.currency);
                    return `<tr class="hover:bg-slate-800/40 ${checked ? 'bg-sky-500/10' : ''}">
                        <td class="py-2 pr-2"><input type="checkbox" ${checked ? 'checked' : ''} onchange="window.finToggleSelectTx('${esc(t.id)}', this.checked)" class="accent-sky-500" /></td>
                        <td class="py-2 pr-3 font-mono text-[11px] text-slate-300 whitespace-nowrap">${esc(t.date)}</td>
                        <td class="py-2 pr-3">
                            <div class="font-semibold text-white flex items-center gap-1.5">
                                ${esc(t.merchant)}
                                ${t.reviewed ? '' : '<span class="w-1.5 h-1.5 rounded-full bg-amber-400" title="Needs review"></span>'}
                            </div>
                            <div class="text-[10px] text-slate-500 truncate max-w-[260px]" title="${esc(t.originalDescription)}">${esc(t.originalDescription)}</div>
                        </td>
                        <td class="py-2 pr-3 text-slate-300 whitespace-nowrap text-[11px]">${esc(acc ? acc.name : '—')}</td>
                        <td class="py-2 pr-3">
                            <select onchange="window.finQuickSetCategory('${esc(t.id)}', this.value)" class="bg-transparent text-[11px] rounded-full px-2 py-0.5 cursor-pointer outline-none" style="background:${cm.color}22;color:${cm.color};border:1px solid ${cm.color}55">
                                ${catSelectOpts(t.category)}
                            </select>
                        </td>
                        <td class="py-2 pr-3">
                            <div class="flex flex-wrap items-center gap-1">
                                ${(t.labels || []).map(l => `<span class="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">#${esc(l)}</span>`).join('')}
                                <button type="button" onclick="window.finQuickAddLabel('${esc(t.id)}')" class="text-[10px] px-1.5 py-0.5 rounded border border-dashed border-slate-600 text-slate-400 hover:text-sky-300 hover:border-sky-400">+</button>
                            </div>
                        </td>
                        <td class="py-2 pr-3 text-right fin-num font-bold whitespace-nowrap ${t.type === 'transfer' ? 'text-slate-400' : (t.amount < 0 ? 'text-rose-400' : 'text-emerald-400')}">
                            ${fmtMoney(t.amount, t.currency, true)}
                            ${isForeign ? `<div class="text-[9px] text-slate-500 font-normal">≈ ${fmtMoney(amtBase, null, true)}</div>` : ''}
                        </td>
                        <td class="py-2 text-center whitespace-nowrap">
                            <button type="button" onclick="window.finToggleReviewed('${esc(t.id)}')" title="Toggle Reviewed" class="px-1.5 py-1 text-[11px] ${t.reviewed ? 'text-emerald-400' : 'text-slate-500 hover:text-amber-300'}"><i class="fas fa-check-circle"></i></button>
                            <button type="button" onclick="window.finOpenTxModal('${esc(t.id)}')" title="Edit" class="px-1.5 py-1 text-[11px] text-slate-400 hover:text-sky-300"><i class="fas fa-pen"></i></button>
                            <button type="button" onclick="window.finDeleteTx('${esc(t.id)}')" title="Delete" class="px-1.5 py-1 text-[11px] text-slate-400 hover:text-rose-400"><i class="fas fa-trash"></i></button>
                        </td>
                    </tr>`;
                }).join('');
            }
        }

        const pagEl = document.getElementById('fin-tx-pagination');
        if (pagEl) {
            pagEl.innerHTML = `
                <span>Page ${txPage} of ${totalPages}</span>
                <div class="flex items-center gap-1.5">
                    <button type="button" ${txPage <= 1 ? 'disabled' : ''} onclick="window.finSetTxPage(${txPage - 1})" class="px-2.5 py-1 rounded fin-surface disabled:opacity-40">Prev</button>
                    <button type="button" ${txPage >= totalPages ? 'disabled' : ''} onclick="window.finSetTxPage(${txPage + 1})" class="px-2.5 py-1 rounded fin-surface disabled:opacity-40">Next</button>
                </div>`;
        }
        updateBulkBar();
    };

    window.finSortTx = function (field) {
        if (txSortField === field) txSortDir = txSortDir === 'asc' ? 'desc' : 'asc';
        else { txSortField = field; txSortDir = field === 'merchant' ? 'asc' : 'desc'; }
        window.finRenderTransactions();
    };
    window.finSetTxPage = function (p) { txPage = Math.max(1, p); window.finRenderTransactions(); };
    window.finClearTxFilters = function () {
        ['fin-tx-search'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
        ['fin-tx-cat-filter', 'fin-tx-label-filter', 'fin-tx-type-filter', 'fin-tx-review-filter'].forEach(id => { const el = document.getElementById(id); if (el) el.value = 'all'; });
        txPage = 1;
        window.finRenderTransactions();
    };

    window.finQuickSetCategory = function (id, cat) {
        const tx = state.transactions.find(t => t.id === id);
        if (!tx) return;
        tx.category = cat;
        if (CATEGORY_MAP[cat]?.type === 'transfer') tx.type = 'transfer';
        else if (tx.amount > 0 && CATEGORY_MAP[cat]?.type === 'income') tx.type = 'income';
        else if (tx.amount < 0) tx.type = 'expense';
        tx.reviewed = true;
        saveState();
        renderAllFinance();
    };

    window.finQuickAddLabel = function (id) {
        const tx = state.transactions.find(t => t.id === id);
        if (!tx) return;
        const lbl = prompt('Add label (e.g. work, tax-deductible, trip-2026):');
        if (!lbl || !lbl.trim()) return;
        const clean = lbl.trim().toLowerCase().replace(/^#/, '');
        tx.labels = Array.from(new Set([...(tx.labels || []), clean]));
        saveState();
        renderAllFinance();
    };

    window.finToggleReviewed = function (id) {
        const tx = state.transactions.find(t => t.id === id);
        if (!tx) return;
        tx.reviewed = !tx.reviewed;
        saveState();
        renderAllFinance();
    };

    window.finDeleteTx = function (id) {
        if (!confirm('Delete this transaction?')) return;
        state.transactions = state.transactions.filter(t => t.id !== id);
        selectedTxIds.delete(id);
        saveState();
        renderAllFinance();
    };

    window.finToggleSelectTx = function (id, checked) {
        if (checked) selectedTxIds.add(id); else selectedTxIds.delete(id);
        updateBulkBar();
    };
    window.finToggleSelectAll = function (checked) {
        const list = getLedgerFilteredTxs().slice((txPage - 1) * TX_PAGE_SIZE, txPage * TX_PAGE_SIZE);
        list.forEach(t => { if (checked) selectedTxIds.add(t.id); else selectedTxIds.delete(t.id); });
        window.finRenderTransactions();
    };
    window.finClearSelection = function () { selectedTxIds.clear(); const all = document.getElementById('fin-select-all'); if (all) all.checked = false; window.finRenderTransactions(); };

    function updateBulkBar() {
        const bar = document.getElementById('fin-bulk-bar');
        const cnt = document.getElementById('fin-bulk-count');
        if (!bar) return;
        if (selectedTxIds.size > 0) {
            bar.classList.remove('hidden');
            if (cnt) cnt.textContent = selectedTxIds.size;
        } else {
            bar.classList.add('hidden');
        }
    }

    window.finBulkApplyCategory = function () {
        const cat = document.getElementById('fin-bulk-cat')?.value;
        if (!cat) return;
        state.transactions.forEach(t => { if (selectedTxIds.has(t.id)) { t.category = cat; t.reviewed = true; } });
        selectedTxIds.clear();
        saveState();
        renderAllFinance();
        toast(`Applied "${cat}" to selected transactions.`);
    };
    window.finBulkAddLabel = function () {
        const raw = document.getElementById('fin-bulk-label')?.value || '';
        const clean = raw.trim().toLowerCase().replace(/^#/, '');
        if (!clean) return;
        state.transactions.forEach(t => { if (selectedTxIds.has(t.id)) t.labels = Array.from(new Set([...(t.labels || []), clean])); });
        document.getElementById('fin-bulk-label').value = '';
        selectedTxIds.clear();
        saveState();
        renderAllFinance();
        toast(`Added label #${clean}.`);
    };
    window.finBulkMarkReviewed = function () {
        state.transactions.forEach(t => { if (selectedTxIds.has(t.id)) t.reviewed = true; });
        selectedTxIds.clear();
        saveState();
        renderAllFinance();
    };
    window.finBulkDelete = function () {
        if (!confirm(`Delete ${selectedTxIds.size} selected transaction(s)?`)) return;
        state.transactions = state.transactions.filter(t => !selectedTxIds.has(t.id));
        selectedTxIds.clear();
        saveState();
        renderAllFinance();
    };

    // Transaction Modal
    window.finOpenTxModal = function (id) {
        const modal = document.getElementById('fin-tx-modal');
        if (!modal) return;
        populateSelects();
        const tx = id ? state.transactions.find(t => t.id === id) : null;
        document.getElementById('fin-tx-modal-title').textContent = tx ? 'Edit Transaction' : 'Add Transaction';
        document.getElementById('fin-tx-id').value = tx ? tx.id : '';
        document.getElementById('fin-tx-date').value = tx ? tx.date : todayISO();
        document.getElementById('fin-tx-type').value = tx ? tx.type : 'expense';
        document.getElementById('fin-tx-amount').value = tx ? Math.abs(tx.amount).toFixed(2) : '';
        document.getElementById('fin-tx-account').value = tx ? (tx.accountId || '') : (state.accounts[0]?.id || '');
        document.getElementById('fin-tx-merchant').value = tx ? tx.merchant : '';
        document.getElementById('fin-tx-category').value = tx ? tx.category : 'Uncategorized';
        document.getElementById('fin-tx-desc').value = tx ? (tx.originalDescription || '') : '';
        document.getElementById('fin-tx-labels').value = tx ? (tx.labels || []).join(', ') : '';
        document.getElementById('fin-tx-currency').value = tx ? (tx.currency || state.baseCurrency) : state.baseCurrency;
        document.getElementById('fin-tx-notes').value = tx ? (tx.notes || '') : '';
        document.getElementById('fin-tx-reviewed').checked = tx ? Boolean(tx.reviewed) : true;
        document.getElementById('fin-tx-create-rule').checked = false;
        modal.classList.remove('hidden');
    };

    window.finSaveTxForm = function (e) {
        e.preventDefault();
        const id = document.getElementById('fin-tx-id').value;
        const date = document.getElementById('fin-tx-date').value;
        const type = document.getElementById('fin-tx-type').value;
        const absAmt = Math.abs(parseFloat(document.getElementById('fin-tx-amount').value) || 0);
        const signedAmt = type === 'income' ? absAmt : (type === 'expense' ? -absAmt : (id ? (state.transactions.find(x => x.id === id)?.amount < 0 ? -absAmt : absAmt) : -absAmt));
        const accountId = document.getElementById('fin-tx-account').value || (ensureDefaultAccount().id);
        const merchant = document.getElementById('fin-tx-merchant').value.trim();
        const category = document.getElementById('fin-tx-category').value;
        const origDesc = document.getElementById('fin-tx-desc').value.trim() || merchant;
        const labels = document.getElementById('fin-tx-labels').value.split(',').map(s => s.trim().toLowerCase().replace(/^#/, '')).filter(Boolean);
        const currency = document.getElementById('fin-tx-currency').value;
        const notes = document.getElementById('fin-tx-notes').value.trim();
        const reviewed = document.getElementById('fin-tx-reviewed').checked;
        const createRule = document.getElementById('fin-tx-create-rule').checked;

        if (id) {
            const tx = state.transactions.find(t => t.id === id);
            if (tx) Object.assign(tx, { date, type, amount: signedAmt, accountId, merchant, description: merchant, originalDescription: origDesc, category, labels, currency, notes, reviewed });
        } else {
            state.transactions.push({
                id: uid('tx'),
                fingerprint: computeTxFingerprint(date, signedAmt, origDesc, accountId, ''),
                date, type, amount: signedAmt, accountId, merchant, description: merchant, originalDescription: origDesc,
                category, labels, currency, notes, reviewed, sourceFile: 'manual', createdAt: new Date().toISOString(),
            });
        }

        if (createRule && merchant) {
            state.rules.unshift({
                id: uid('rule'),
                name: `${merchant} → ${category}`,
                matchField: 'any',
                matchType: 'contains',
                pattern: merchant.toLowerCase(),
                merchantOverride: merchant,
                category,
                labels,
                txType: type,
                enabled: true,
                priority: 150,
            });
            window.finRunAutoRulesOnAll();
        } else {
            saveState();
            renderAllFinance();
        }
        window.finCloseModal('fin-tx-modal');
        toast(id ? 'Transaction updated.' : 'Transaction added.');
    };

    function ensureDefaultAccount() {
        if (state.accounts.length) return state.accounts[0];
        const acc = { id: uid('acc'), name: 'Manual Account', institution: 'Manual', type: 'checking', currency: state.baseCurrency, last4: '', invertSign: false, createdAt: new Date().toISOString() };
        state.accounts.push(acc);
        return acc;
    }

    // -------------------------------------------------------------------------
    // 10. BUDGETS, RULES & MULTI-CURRENCY
    // -------------------------------------------------------------------------
    function renderBudgetsAndRules() {
        const { spend } = getCurrentMonthSpendByCategory();
        const expenseCats = CATEGORIES.filter(c => c.type === 'expense');
        const totBudget = expenseCats.reduce((s, c) => s + (Number(state.budgets[c.name]) || 0), 0);
        const totSpent = expenseCats.reduce((s, c) => s + (spend[c.name] || 0), 0);

        const totEl = document.getElementById('fin-budget-totals');
        if (totEl) {
            totEl.innerHTML = `
                <div><div class="text-[10px] text-slate-400 uppercase">Total Budgeted</div><div class="fin-num text-sm font-bold text-white">${fmtMoney(totBudget)}</div></div>
                <div><div class="text-[10px] text-slate-400 uppercase">Spent This Month</div><div class="fin-num text-sm font-bold ${totSpent > totBudget && totBudget > 0 ? 'text-rose-400' : 'text-emerald-400'}">${fmtMoney(totSpent)}</div></div>
                <div><div class="text-[10px] text-slate-400 uppercase">Remaining</div><div class="fin-num text-sm font-bold text-sky-300">${fmtMoney(totBudget - totSpent)}</div></div>`;
        }

        const edEl = document.getElementById('fin-budget-editor');
        if (edEl) {
            edEl.innerHTML = expenseCats.map(c => {
                const val = state.budgets[c.name] || '';
                const act = spend[c.name] || 0;
                const tgt = Number(val) || 0;
                const pct = tgt > 0 ? Math.min(100, (act / tgt) * 100) : 0;
                const barColor = act > tgt && tgt > 0 ? '#f43f5e' : (pct >= 80 ? '#f59e0b' : c.color);
                return `<div class="p-2.5 rounded-lg fin-surface space-y-1.5">
                    <div class="flex items-center justify-between gap-2 text-xs">
                        <span class="flex items-center gap-2 text-slate-200 font-semibold"><i class="fas ${c.icon} w-4 text-center" style="color:${c.color}"></i>${esc(c.name)}</span>
                        <div class="flex items-center gap-2">
                            <span class="fin-num text-[11px] text-slate-400">${fmtMoney(act)}</span>
                            <input type="number" min="0" step="25" value="${val}" placeholder="0" onchange="window.finSetBudget('${esc(c.name)}', this.value)" class="fin-input w-20 px-2 py-1 text-right text-xs fin-num" />
                        </div>
                    </div>
                    ${tgt > 0 ? `<div class="h-1.5 rounded-full bg-slate-800 overflow-hidden"><div class="h-full rounded-full" style="width:${pct.toFixed(1)}%;background:${barColor}"></div></div>` : ''}
                </div>`;
            }).join('');
        }

        // Rules list
        const rlEl = document.getElementById('fin-rules-list');
        if (rlEl) {
            if (!state.rules.length) {
                rlEl.innerHTML = `<div class="p-5 rounded-xl fin-surface text-center text-xs text-slate-400">No custom rules yet. Built-in smart rules are active automatically — add custom rules to override merchants or add custom labels.</div>`;
            } else {
                rlEl.innerHTML = state.rules.map(r => {
                    const cm = getCategoryMeta(r.category);
                    return `<div class="p-3 rounded-xl fin-surface flex flex-wrap items-center justify-between gap-2 text-xs ${r.enabled === false ? 'opacity-50' : ''}">
                        <div class="min-w-0 flex-1 space-y-0.5">
                            <div class="font-bold text-white flex flex-wrap items-center gap-2">
                                <span>${esc(r.name)}</span>
                                <span class="px-2 py-0.5 rounded-full text-[10px]" style="background:${cm.color}22;color:${cm.color}">${esc(r.category)}</span>
                                ${(r.labels || []).map(l => `<span class="text-[10px] px-1.5 rounded bg-slate-800 text-slate-300">#${esc(l)}</span>`).join('')}
                            </div>
                            <div class="text-[11px] font-mono text-slate-400 truncate">if ${esc(r.matchField)} ${esc(r.matchType)} "${esc(r.pattern)}"${r.txType !== 'auto' ? ` → type:${esc(r.txType)}` : ''}</div>
                        </div>
                        <div class="flex items-center gap-1.5">
                            <button type="button" onclick="window.finToggleRule('${esc(r.id)}')" class="px-2 py-1 rounded bg-slate-800 text-[11px] ${r.enabled === false ? 'text-slate-400' : 'text-emerald-400'}">${r.enabled === false ? 'Paused' : 'Active'}</button>
                            <button type="button" onclick="window.finOpenRuleModal('${esc(r.id)}')" class="px-2 py-1 rounded bg-slate-800 text-sky-300"><i class="fas fa-pen"></i></button>
                            <button type="button" onclick="window.finDeleteRule('${esc(r.id)}')" class="px-2 py-1 rounded bg-slate-800 text-rose-400"><i class="fas fa-trash"></i></button>
                        </div>
                    </div>`;
                }).join('');
            }
        }

        // FX Rates grid
        const baseSel = document.getElementById('fin-base-currency-select');
        if (baseSel) baseSel.value = state.baseCurrency || 'USD';
        const fxGrid = document.getElementById('fin-fx-grid');
        if (fxGrid) {
            fxGrid.innerHTML = Object.keys(CURRENCIES).filter(c => c !== 'USD').map(c => `
                <div class="p-2 rounded-lg fin-surface flex items-center justify-between gap-2">
                    <span class="font-mono text-slate-300">1 ${c} =</span>
                    <input type="number" step="0.0001" min="0" value="${state.fxRates[c] ?? DEFAULT_FX_TO_USD[c]}" onchange="window.finUpdateFxRate('${c}', this.value)" class="fin-input w-20 px-1.5 py-1 text-right font-mono text-[11px]" />
                    <span class="text-[10px] text-slate-500">USD</span>
                </div>`).join('');
        }
    }

    window.finSetBudget = function (cat, val) {
        const n = parseFloat(val);
        if (!n || n <= 0) delete state.budgets[cat];
        else state.budgets[cat] = n;
        saveState();
        renderBudgetsAndRules();
        renderOverviewBudgets();
    };

    window.finAutoFillBudgets = function () {
        const cutoff = new Date();
        cutoff.setMonth(cutoff.getMonth() - 3);
        const cutIso = cutoff.toISOString().slice(0, 10);
        const sums = {};
        const monthsSet = new Set();
        state.transactions.forEach(t => {
            if (t.type !== 'expense' || t.date < cutIso) return;
            monthsSet.add(t.date.slice(0, 7));
            sums[t.category] = (sums[t.category] || 0) + Math.abs(convertToBase(t.amount, t.currency));
        });
        const div = Math.max(1, monthsSet.size);
        Object.entries(sums).forEach(([cat, total]) => {
            state.budgets[cat] = Math.ceil((total / div) / 25) * 25;
        });
        saveState();
        renderAllFinance();
        toast(`Auto-filled budgets from ${div}-month spending average.`);
    };

    window.finUpdateBaseCurrency = function (cur) {
        state.baseCurrency = cur;
        saveState();
        renderAllFinance();
        renderNetWorthTab();
        toast(`Base currency updated to ${cur}.`);
    };

    window.finUpdateFxRate = function (cur, val) {
        const n = parseFloat(val);
        if (n > 0) {
            state.fxRates[cur] = n;
            saveState();
            renderAllFinance();
            renderNetWorthTab();
        }
    };

    window.finOpenRuleModal = function (id) {
        populateSelects();
        const r = id ? state.rules.find(x => x.id === id) : null;
        document.getElementById('fin-rule-modal-title').textContent = r ? 'Edit Rule' : 'Add Auto-Labeling Rule';
        document.getElementById('fin-rule-id').value = r ? r.id : '';
        document.getElementById('fin-rule-name').value = r ? r.name : '';
        document.getElementById('fin-rule-field').value = r ? r.matchField : 'any';
        document.getElementById('fin-rule-mode').value = r ? r.matchType : 'contains';
        document.getElementById('fin-rule-pattern').value = r ? r.pattern : '';
        document.getElementById('fin-rule-category').value = r ? r.category : 'Shopping & Retail';
        document.getElementById('fin-rule-type').value = r ? (r.txType || 'auto') : 'auto';
        document.getElementById('fin-rule-merchant').value = r ? (r.merchantOverride || '') : '';
        document.getElementById('fin-rule-labels').value = r ? (r.labels || []).join(', ') : '';
        document.getElementById('fin-rule-modal').classList.remove('hidden');
    };

    window.finSaveRuleForm = function (e) {
        e.preventDefault();
        const id = document.getElementById('fin-rule-id').value;
        const data = {
            name: document.getElementById('fin-rule-name').value.trim(),
            matchField: document.getElementById('fin-rule-field').value,
            matchType: document.getElementById('fin-rule-mode').value,
            pattern: document.getElementById('fin-rule-pattern').value.trim(),
            category: document.getElementById('fin-rule-category').value,
            txType: document.getElementById('fin-rule-type').value,
            merchantOverride: document.getElementById('fin-rule-merchant').value.trim(),
            labels: document.getElementById('fin-rule-labels').value.split(',').map(s => s.trim().toLowerCase().replace(/^#/, '')).filter(Boolean),
            enabled: true,
            priority: 120,
        };
        if (id) {
            const idx = state.rules.findIndex(r => r.id === id);
            if (idx !== -1) state.rules[idx] = Object.assign({}, state.rules[idx], data);
        } else {
            state.rules.unshift(Object.assign({ id: uid('rule') }, data));
        }
        window.finCloseModal('fin-rule-modal');
        window.finRunAutoRulesOnAll();
    };

    window.finToggleRule = function (id) {
        const r = state.rules.find(x => x.id === id);
        if (!r) return;
        r.enabled = r.enabled === false ? true : false;
        saveState();
        renderBudgetsAndRules();
    };

    window.finDeleteRule = function (id) {
        if (!confirm('Delete this rule?')) return;
        state.rules = state.rules.filter(x => x.id !== id);
        saveState();
        renderBudgetsAndRules();
    };

    // -------------------------------------------------------------------------
    // 11. ACCOUNTS & AUTO-DETECTED RECURRING BILLS
    // -------------------------------------------------------------------------
    function renderAccountsAndRecurring() {
        const grid = document.getElementById('fin-accounts-grid');
        if (grid) {
            if (!state.accounts.length) {
                grid.innerHTML = `<div class="col-span-full p-6 rounded-xl fin-surface text-center text-xs text-slate-400">No accounts yet. Uploading a bank statement automatically creates an account, or add one manually.</div>`;
            } else {
                const typeIcons = { checking: 'fa-university', savings: 'fa-piggy-bank', credit: 'fa-credit-card', investment: 'fa-chart-line', retirement: 'fa-shield-alt', cash: 'fa-wallet', loan: 'fa-hand-holding-usd', other: 'fa-landmark' };
                grid.innerHTML = state.accounts.map(a => {
                    const accTxs = state.transactions.filter(t => t.accountId === a.id);
                    const flow = accTxs.reduce((s, t) => s + t.amount, 0);
                    return `<div class="p-4 rounded-xl fin-surface space-y-2">
                        <div class="flex items-start justify-between gap-2">
                            <div class="flex items-center gap-2.5">
                                <div class="w-9 h-9 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-400 flex items-center justify-center"><i class="fas ${typeIcons[a.type] || 'fa-university'}"></i></div>
                                <div>
                                    <div class="text-sm font-bold text-white">${esc(a.name)}${a.last4 ? ` <span class="text-xs font-mono text-slate-400">••${esc(a.last4)}</span>` : ''}</div>
                                    <div class="text-[11px] text-slate-400">${esc(a.institution || a.type)} • ${esc(a.currency)}${a.invertSign ? ' • Auto-invert' : ''}</div>
                                </div>
                            </div>
                            <div class="flex items-center gap-1">
                                <button type="button" onclick="window.finOpenAccountModal('${esc(a.id)}')" class="p-1 text-slate-400 hover:text-sky-300 text-xs"><i class="fas fa-pen"></i></button>
                                <button type="button" onclick="window.finDeleteAccount('${esc(a.id)}')" class="p-1 text-slate-400 hover:text-rose-400 text-xs"><i class="fas fa-trash"></i></button>
                            </div>
                        </div>
                        <div class="flex items-center justify-between pt-2 border-t border-slate-700/60 text-xs">
                            <span class="text-slate-400">${accTxs.length} transaction${accTxs.length === 1 ? '' : 's'}</span>
                            <span class="fin-num font-bold ${flow >= 0 ? 'text-emerald-400' : 'text-rose-400'}">Net Flow: ${fmtMoney(flow, a.currency, true)}</span>
                        </div>
                    </div>`;
                }).join('');
            }
        }

        // Detect recurring expenses automatically
        const byMerch = {};
        state.transactions.forEach(t => {
            if (t.type !== 'expense') return;
            const k = normalizeForFingerprint(t.merchant);
            if (!k) return;
            if (!byMerch[k]) byMerch[k] = { merchant: t.merchant, category: t.category, entries: [] };
            byMerch[k].entries.push({ date: t.date, amount: Math.abs(convertToBase(t.amount, t.currency)) });
        });

        const recurring = [];
        Object.values(byMerch).forEach(g => {
            const months = new Set(g.entries.map(e => e.date.slice(0, 7)));
            if (months.size < 2) return;
            const amts = g.entries.map(e => e.amount);
            const avg = amts.reduce((s, v) => s + v, 0) / amts.length;
            const variance = amts.reduce((s, v) => s + Math.pow(v - avg, 2), 0) / amts.length;
            const cv = avg > 0 ? Math.sqrt(variance) / avg : 1;
            if (cv > 0.30) return; // inconsistent amounts aren't recurring bills
            const sorted = g.entries.sort((a, b) => a.date.localeCompare(b.date));
            const last = sorted[sorted.length - 1].date;
            const nextDate = new Date(last + 'T00:00:00');
            nextDate.setMonth(nextDate.getMonth() + 1);
            recurring.push({
                merchant: g.merchant,
                category: g.category,
                count: g.entries.length,
                months: months.size,
                avg,
                annual: avg * 12,
                last,
                next: nextDate.toISOString().slice(0, 10),
            });
        });
        recurring.sort((a, b) => b.annual - a.annual);
        const totalAnnual = recurring.reduce((s, r) => s + r.annual, 0);
        const pill = document.getElementById('fin-recurring-annual-pill');
        if (pill) pill.textContent = `Est. ${fmtMoney(totalAnnual)}/yr (${fmtMoney(totalAnnual / 12)}/mo)`;

        const rlEl = document.getElementById('fin-recurring-list');
        if (rlEl) {
            if (!recurring.length) {
                rlEl.innerHTML = `<div class="text-xs text-slate-500 py-4 text-center">Upload 2+ months of statements to automatically detect recurring subscriptions &amp; bills.</div>`;
            } else {
                rlEl.innerHTML = `<table class="w-full text-xs">
                    <thead class="text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-700/70">
                        <tr>
                            <th class="text-left py-2 pr-3">Merchant</th>
                            <th class="text-left py-2 pr-3">Category</th>
                            <th class="text-center py-2 pr-3">Occurrences</th>
                            <th class="text-left py-2 pr-3">Next Expected</th>
                            <th class="text-right py-2 pr-3">Avg / Month</th>
                            <th class="text-right py-2">Est. Annual</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-slate-800/70">
                        ${recurring.map(r => {
                            const cm = getCategoryMeta(r.category);
                            return `<tr>
                                <td class="py-2 pr-3 font-semibold text-white">${esc(r.merchant)}</td>
                                <td class="py-2 pr-3"><span class="px-2 py-0.5 rounded-full text-[10px]" style="background:${cm.color}22;color:${cm.color}">${esc(r.category)}</span></td>
                                <td class="py-2 pr-3 text-center text-slate-300">${r.count}× (${r.months} mo)</td>
                                <td class="py-2 pr-3 font-mono text-[11px] text-amber-300">${esc(r.next)}</td>
                                <td class="py-2 pr-3 text-right fin-num text-rose-400 font-semibold">${fmtMoney(r.avg)}</td>
                                <td class="py-2 text-right fin-num text-slate-200 font-bold">${fmtMoney(r.annual)}</td>
                            </tr>`;
                        }).join('')}
                    </tbody>
                </table>`;
            }
        }
    }

    window.finOpenAccountModal = function (id) {
        const a = id ? getAccountById(id) : null;
        document.getElementById('fin-account-modal-title').textContent = a ? 'Edit Account' : 'Add Statement Account';
        document.getElementById('fin-acc-id').value = a ? a.id : '';
        document.getElementById('fin-acc-name').value = a ? a.name : '';
        document.getElementById('fin-acc-inst').value = a ? (a.institution || '') : '';
        document.getElementById('fin-acc-type').value = a ? a.type : 'checking';
        document.getElementById('fin-acc-currency').value = a ? (a.currency || state.baseCurrency) : state.baseCurrency;
        document.getElementById('fin-acc-last4').value = a ? (a.last4 || '') : '';
        document.getElementById('fin-acc-invert').checked = a ? Boolean(a.invertSign) : false;
        document.getElementById('fin-account-modal').classList.remove('hidden');
    };
    window.finSaveAccountForm = function (e) {
        e.preventDefault();
        const id = document.getElementById('fin-acc-id').value;
        const data = {
            name: document.getElementById('fin-acc-name').value.trim(),
            institution: document.getElementById('fin-acc-inst').value.trim(),
            type: document.getElementById('fin-acc-type').value,
            currency: document.getElementById('fin-acc-currency').value,
            last4: document.getElementById('fin-acc-last4').value.trim(),
            invertSign: document.getElementById('fin-acc-invert').checked,
        };
        if (id) {
            const idx = state.accounts.findIndex(x => x.id === id);
            if (idx !== -1) state.accounts[idx] = Object.assign({}, state.accounts[idx], data);
        } else {
            state.accounts.push(Object.assign({ id: uid('acc'), createdAt: new Date().toISOString() }, data));
        }
        window.finCloseModal('fin-account-modal');
        saveState();
        renderAllFinance();
    };
    window.finDeleteAccount = function (id) {
        const cnt = state.transactions.filter(t => t.accountId === id).length;
        if (!confirm(`Delete this account?${cnt ? ` (${cnt} linked transactions will remain unlinked)` : ''}`)) return;
        state.accounts = state.accounts.filter(a => a.id !== id);
        saveState();
        renderAllFinance();
    };

    // -------------------------------------------------------------------------
    // 12. DEBTS & ASSETS TAB (NET WORTH & PAYOFF PLANNER)
    // -------------------------------------------------------------------------
    function computeNetWorthTotals() {
        const assetsTotal = state.assets.reduce((s, a) => s + convertToBase(a.balance, a.currency), 0);
        const liquidTotal = state.assets.filter(a => a.liquid).reduce((s, a) => s + convertToBase(a.balance, a.currency), 0);
        const debtsTotal = state.debts.reduce((s, d) => s + convertToBase(d.balance, d.currency), 0);
        const minPayTotal = state.debts.reduce((s, d) => s + convertToBase(d.minPayment || 0, d.currency), 0);
        const weightedApr = debtsTotal > 0 ? state.debts.reduce((s, d) => s + convertToBase(d.balance, d.currency) * (Number(d.apr) || 0), 0) / debtsTotal : 0;
        const ccDebts = state.debts.filter(d => d.category === 'Credit Card' && Number(d.creditLimit) > 0);
        const ccBal = ccDebts.reduce((s, d) => s + convertToBase(d.balance, d.currency), 0);
        const ccLim = ccDebts.reduce((s, d) => s + convertToBase(d.creditLimit, d.currency), 0);
        const utilization = ccLim > 0 ? (ccBal / ccLim) * 100 : null;
        return {
            assetsTotal, liquidTotal, debtsTotal, netWorth: assetsTotal - debtsTotal,
            minPayTotal, weightedApr, utilization,
            ratio: assetsTotal > 0 ? (debtsTotal / assetsTotal) * 100 : (debtsTotal > 0 ? 100 : 0),
        };
    }

    async function renderNetWorthTab() {
        const nw = computeNetWorthTotals();
        const badge = document.getElementById('nw-currency-badge');
        if (badge) badge.textContent = `${state.baseCurrency} Base`;

        const setEl = (id, txt, cls) => { const el = document.getElementById(id); if (el) { el.textContent = txt; if (cls) el.className = cls; } };
        setEl('nw-kpi-net', fmtMoney(nw.netWorth), `fin-num text-xl font-bold ${nw.netWorth >= 0 ? 'text-emerald-400' : 'text-rose-400'}`);
        const prevSnap = [...state.netWorthSnapshots].sort((a, b) => a.date.localeCompare(b.date)).slice(-2)[0];
        if (prevSnap && state.netWorthSnapshots.length >= 2) {
            const delta = nw.netWorth - prevSnap.netWorth;
            setEl('nw-kpi-net-delta', `${delta >= 0 ? '+' : ''}${fmtMoney(delta)} vs ${prevSnap.date}`);
        } else {
            setEl('nw-kpi-net-delta', 'Assets − Debts');
        }
        setEl('nw-kpi-assets', fmtMoney(nw.assetsTotal));
        setEl('nw-kpi-liquid', `Liquid: ${fmtMoney(nw.liquidTotal)}`);
        setEl('nw-kpi-debts', fmtMoney(nw.debtsTotal));
        setEl('nw-kpi-util', nw.utilization !== null ? `Credit Util: ${nw.utilization.toFixed(1)}%` : 'Credit Util: N/A');
        setEl('nw-kpi-ratio', `${nw.ratio.toFixed(1)}%`, `fin-num text-xl font-bold ${nw.ratio < 35 ? 'text-emerald-400' : (nw.ratio < 65 ? 'text-amber-300' : 'text-rose-400')}`);
        setEl('nw-kpi-minpay', fmtMoney(nw.minPayTotal));
        setEl('nw-kpi-wavg-apr', `Weighted APR: ${nw.weightedApr.toFixed(2)}%`);

        renderAssetsList();
        renderDebtsList();
        renderSnapshotsTable();
        await renderNetWorthCharts();
        await window.finRenderPayoffPlanner();
    }

    function renderAssetsList() {
        const el = document.getElementById('nw-assets-list');
        if (!el) return;
        if (!state.assets.length) {
            el.innerHTML = `<div class="p-6 rounded-xl fin-surface text-center text-xs text-slate-400">No assets listed yet. Add cash accounts, retirement funds (403b/IRA), stocks, CDs, real estate, or vehicles.</div>`;
            return;
        }
        const groups = {};
        state.assets.forEach(a => {
            const g = a.category || 'Other';
            if (!groups[g]) groups[g] = [];
            groups[g].push(a);
        });
        el.innerHTML = Object.entries(groups).map(([cat, items]) => {
            const sub = items.reduce((s, a) => s + convertToBase(a.balance, a.currency), 0);
            return `<div class="space-y-1.5">
                <div class="flex items-center justify-between text-[11px] uppercase tracking-wider text-slate-400 px-1">
                    <span>${esc(cat)}</span>
                    <span class="fin-num font-bold text-emerald-400">${fmtMoney(sub)}</span>
                </div>
                ${items.map(a => {
                    const isForeign = (a.currency || state.baseCurrency) !== state.baseCurrency;
                    return `<div class="p-3 rounded-xl fin-surface flex items-center justify-between gap-3 text-xs">
                        <div class="min-w-0">
                            <div class="font-bold text-white flex flex-wrap items-center gap-1.5">
                                ${esc(a.name)}
                                ${a.liquid ? '<span class="px-1.5 py-0.2 rounded text-[9px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">Liquid</span>' : ''}
                                ${a.apy ? `<span class="px-1.5 py-0.2 rounded text-[9px] bg-sky-500/15 text-sky-300 font-mono">${Number(a.apy).toFixed(2)}% APY</span>` : ''}
                            </div>
                            <div class="text-[11px] text-slate-400">${esc(a.institution || '—')}${a.notes ? ` • ${esc(a.notes)}` : ''}</div>
                        </div>
                        <div class="flex items-center gap-3 flex-shrink-0">
                            <div class="text-right">
                                <div class="fin-num text-sm font-bold text-emerald-400">${fmtMoney(a.balance, a.currency)}</div>
                                ${isForeign ? `<div class="fin-num text-[10px] text-slate-500">≈ ${fmtMoney(convertToBase(a.balance, a.currency))}</div>` : ''}
                            </div>
                            <div class="flex flex-col gap-1">
                                <button type="button" onclick="window.finOpenAssetModal('${esc(a.id)}')" class="text-slate-400 hover:text-sky-300 text-[11px]"><i class="fas fa-pen"></i></button>
                                <button type="button" onclick="window.finDeleteAsset('${esc(a.id)}')" class="text-slate-400 hover:text-rose-400 text-[11px]"><i class="fas fa-trash"></i></button>
                            </div>
                        </div>
                    </div>`;
                }).join('')}
            </div>`;
        }).join('');
    }

    function renderDebtsList() {
        const el = document.getElementById('nw-debts-list');
        if (!el) return;
        if (!state.debts.length) {
            el.innerHTML = `<div class="p-6 rounded-xl fin-surface text-center text-xs text-slate-400">No debts listed yet. Add credit cards, student/auto/personal loans, or mortgages to track payoff &amp; APR.</div>`;
            return;
        }
        const groups = {};
        state.debts.forEach(d => {
            const g = d.category || 'Other';
            if (!groups[g]) groups[g] = [];
            groups[g].push(d);
        });
        el.innerHTML = Object.entries(groups).map(([cat, items]) => {
            const sub = items.reduce((s, d) => s + convertToBase(d.balance, d.currency), 0);
            return `<div class="space-y-1.5">
                <div class="flex items-center justify-between text-[11px] uppercase tracking-wider text-slate-400 px-1">
                    <span>${esc(cat)}</span>
                    <span class="fin-num font-bold text-rose-400">${fmtMoney(sub)}</span>
                </div>
                ${items.map(d => {
                    const isForeign = (d.currency || state.baseCurrency) !== state.baseCurrency;
                    const orig = Number(d.originalBalance) || 0;
                    const lim = Number(d.creditLimit) || 0;
                    const paidPct = orig > 0 ? Math.max(0, Math.min(100, ((orig - d.balance) / orig) * 100)) : null;
                    const utilPct = lim > 0 ? Math.max(0, Math.min(100, (d.balance / lim) * 100)) : null;
                    return `<div class="p-3 rounded-xl fin-surface space-y-2 text-xs">
                        <div class="flex items-center justify-between gap-3">
                            <div class="min-w-0">
                                <div class="font-bold text-white flex flex-wrap items-center gap-1.5">
                                    ${esc(d.name)}
                                    ${d.apr ? `<span class="px-1.5 py-0.2 rounded text-[9px] bg-rose-500/15 text-rose-300 font-mono">${Number(d.apr).toFixed(2)}% APR</span>` : ''}
                                    ${d.dueDay ? `<span class="px-1.5 py-0.2 rounded text-[9px] bg-slate-800 text-slate-300">Due ${d.dueDay}th</span>` : ''}
                                </div>
                                <div class="text-[11px] text-slate-400">${esc(d.institution || '—')}${d.minPayment ? ` • Min ${fmtMoney(d.minPayment, d.currency)}/mo` : ''}${d.notes ? ` • ${esc(d.notes)}` : ''}</div>
                            </div>
                            <div class="flex items-center gap-3 flex-shrink-0">
                                <div class="text-right">
                                    <div class="fin-num text-sm font-bold text-rose-400">${fmtMoney(d.balance, d.currency)}</div>
                                    ${isForeign ? `<div class="fin-num text-[10px] text-slate-500">≈ ${fmtMoney(convertToBase(d.balance, d.currency))}</div>` : ''}
                                </div>
                                <div class="flex flex-col gap-1">
                                    <button type="button" onclick="window.finOpenDebtModal('${esc(d.id)}')" class="text-slate-400 hover:text-sky-300 text-[11px]"><i class="fas fa-pen"></i></button>
                                    <button type="button" onclick="window.finDeleteDebt('${esc(d.id)}')" class="text-slate-400 hover:text-rose-400 text-[11px]"><i class="fas fa-trash"></i></button>
                                </div>
                            </div>
                        </div>
                        ${paidPct !== null ? `<div class="space-y-0.5"><div class="flex justify-between text-[10px] text-slate-400"><span>Payoff Progress</span><span class="text-emerald-300 font-mono">${paidPct.toFixed(0)}% paid of ${fmtMoney(orig, d.currency)}</span></div><div class="h-1.5 rounded-full bg-slate-800 overflow-hidden"><div class="h-full rounded-full bg-emerald-500" style="width:${paidPct.toFixed(1)}%"></div></div></div>` : ''}
                        ${utilPct !== null ? `<div class="space-y-0.5"><div class="flex justify-between text-[10px] text-slate-400"><span>Credit Utilization</span><span class="font-mono ${utilPct > 30 ? 'text-amber-300' : 'text-sky-300'}">${utilPct.toFixed(1)}% of ${fmtMoney(lim, d.currency)}</span></div><div class="h-1.5 rounded-full bg-slate-800 overflow-hidden"><div class="h-full rounded-full ${utilPct > 50 ? 'bg-rose-500' : (utilPct > 30 ? 'bg-amber-400' : 'bg-sky-400')}" style="width:${utilPct.toFixed(1)}%"></div></div></div>` : ''}
                    </div>`;
                }).join('')}
            </div>`;
        }).join('');
    }

    async function renderNetWorthCharts() {
        const ChartLib = await ensureChartJs();
        if (!ChartLib) return;

        // 1. Net Worth History
        destroyChart('nw-chart-history');
        const hCanvas = document.getElementById('nw-chart-history');
        if (hCanvas) {
            const snaps = [...state.netWorthSnapshots].sort((a, b) => a.date.localeCompare(b.date));
            const cur = computeNetWorthTotals();
            const plotSnaps = snaps.length ? snaps : [{ date: todayISO(), assets: cur.assetsTotal, debts: cur.debtsTotal, netWorth: cur.netWorth }];
            charts['nw-chart-history'] = new ChartLib(hCanvas, {
                type: 'line',
                data: {
                    labels: plotSnaps.map(s => s.date),
                    datasets: [
                        { label: 'Net Worth', data: plotSnaps.map(s => round2(s.netWorth)), borderColor: '#38bdf8', backgroundColor: 'rgba(56,189,248,0.12)', fill: true, tension: 0.3, borderWidth: 2.5 },
                        { label: 'Assets', data: plotSnaps.map(s => round2(s.assets)), borderColor: '#10b981', borderDash: [4, 3], tension: 0.3, borderWidth: 1.8 },
                        { label: 'Debts', data: plotSnaps.map(s => round2(s.debts)), borderColor: '#f43f5e', borderDash: [4, 3], tension: 0.3, borderWidth: 1.8 },
                    ],
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    interaction: { mode: 'index', intersect: false },
                    scales: {
                        x: { grid: { display: false } },
                        y: { grid: { color: 'rgba(255,255,255,0.06)' }, ticks: { callback: v => fmtCompact(v) } },
                    },
                    plugins: {
                        legend: { position: 'top', labels: { boxWidth: 12, font: { size: 11 } } },
                        tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${fmtMoney(ctx.parsed.y)}` } },
                    },
                },
            });
        }

        // 2. Asset Allocation Doughnut
        const paletteAssets = ['#10b981', '#0ea5e9', '#14b8a6', '#34d399', '#6366f1', '#f59e0b', '#8b5cf6', '#64748b'];
        const aByCat = {};
        state.assets.forEach(a => { aByCat[a.category || 'Other'] = (aByCat[a.category || 'Other'] || 0) + convertToBase(a.balance, a.currency); });
        const aEntries = Object.entries(aByCat).sort((a, b) => b[1] - a[1]);
        destroyChart('nw-chart-assets');
        const aCanvas = document.getElementById('nw-chart-assets');
        if (aCanvas) {
            charts['nw-chart-assets'] = new ChartLib(aCanvas, {
                type: 'doughnut',
                data: {
                    labels: aEntries.length ? aEntries.map(([k]) => k) : ['No Assets'],
                    datasets: [{ data: aEntries.length ? aEntries.map(([, v]) => round2(v)) : [1], backgroundColor: aEntries.length ? paletteAssets : ['#353942'], borderColor: '#222428', borderWidth: 2 }],
                },
                options: {
                    responsive: true, maintainAspectRatio: false, cutout: '60%',
                    plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } }, tooltip: { callbacks: { label: ctx => `${ctx.label}: ${fmtMoney(ctx.parsed)}` } } },
                },
            });
        }

        // 3. Debt Composition Doughnut
        const paletteDebts = ['#f43f5e', '#fb923c', '#eab308', '#ec4899', '#ef4444', '#a855f7', '#64748b'];
        const dByCat = {};
        state.debts.forEach(d => { dByCat[d.category || 'Other'] = (dByCat[d.category || 'Other'] || 0) + convertToBase(d.balance, d.currency); });
        const dEntries = Object.entries(dByCat).sort((a, b) => b[1] - a[1]);
        destroyChart('nw-chart-debts');
        const dCanvas = document.getElementById('nw-chart-debts');
        if (dCanvas) {
            charts['nw-chart-debts'] = new ChartLib(dCanvas, {
                type: 'doughnut',
                data: {
                    labels: dEntries.length ? dEntries.map(([k]) => k) : ['Debt Free!'],
                    datasets: [{ data: dEntries.length ? dEntries.map(([, v]) => round2(v)) : [1], backgroundColor: dEntries.length ? paletteDebts : ['#10b981'], borderColor: '#222428', borderWidth: 2 }],
                },
                options: {
                    responsive: true, maintainAspectRatio: false, cutout: '60%',
                    plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } }, tooltip: { callbacks: { label: ctx => `${ctx.label}: ${fmtMoney(ctx.parsed)}` } } },
                },
            });
        }
    }

    function simulateDebtPayoff(debts, extraMonthly, strategy) {
        const items = debts
            .filter(d => convertToBase(d.balance, d.currency) > 0.01)
            .map(d => {
                const bal = convertToBase(d.balance, d.currency);
                const apr = Number(d.apr) || 0;
                const minP = Math.max(convertToBase(d.minPayment || 0, d.currency), bal * 0.01, 10);
                return { id: d.id, name: d.name, apr, balance: bal, minPayment: minP, payoffMonth: null, interestPaid: 0 };
            });

        if (!items.length) return { months: 0, totalInterest: 0, timeline: [0], order: [] };

        const timeline = [items.reduce((s, d) => s + d.balance, 0)];
        let totalInterest = 0;
        const maxMonths = 360;
        const monthlyBudget = items.reduce((s, d) => s + d.minPayment, 0) + Math.max(0, Number(extraMonthly) || 0);
        let month = 0;

        while (month < maxMonths && items.some(d => d.balance > 0.01)) {
            month++;
            // 1. Accrue monthly interest
            items.forEach(d => {
                if (d.balance <= 0.01) return;
                const interest = d.balance * (d.apr / 100 / 12);
                d.balance += interest;
                d.interestPaid += interest;
                totalInterest += interest;
            });

            // 2. Pay minimums first
            let remainingBudget = monthlyBudget;
            items.forEach(d => {
                if (d.balance <= 0.01) return;
                const pay = Math.min(d.balance, d.minPayment, remainingBudget);
                d.balance -= pay;
                remainingBudget -= pay;
                if (d.balance <= 0.01 && d.payoffMonth === null) { d.balance = 0; d.payoffMonth = month; }
            });

            // 3. Apply leftover budget to target debt (Avalanche or Snowball)
            const active = items.filter(d => d.balance > 0.01);
            if (strategy === 'avalanche') active.sort((a, b) => b.apr - a.apr || a.balance - b.balance);
            else active.sort((a, b) => a.balance - b.balance || b.apr - a.apr);

            for (const d of active) {
                if (remainingBudget <= 0.01) break;
                const pay = Math.min(d.balance, remainingBudget);
                d.balance -= pay;
                remainingBudget -= pay;
                if (d.balance <= 0.01 && d.payoffMonth === null) { d.balance = 0; d.payoffMonth = month; }
            }

            const totalBal = items.reduce((s, d) => s + Math.max(0, d.balance), 0);
            timeline.push(round2(totalBal));
            if (totalBal <= 0.01) break;
        }

        const order = [...items].sort((a, b) => (a.payoffMonth || 999) - (b.payoffMonth || 999));
        return { months: month, totalInterest, timeline, order };
    }

    window.finSetPayoffStrategy = function (strat) {
        payoffStrategy = strat;
        const av = document.getElementById('nw-strat-avalanche');
        const sn = document.getElementById('nw-strat-snowball');
        if (av && sn) {
            av.className = strat === 'avalanche' ? 'px-3 py-1.5 bg-sky-600 text-white font-semibold' : 'px-3 py-1.5 fin-surface text-slate-300 font-semibold';
            sn.className = strat === 'snowball' ? 'px-3 py-1.5 bg-sky-600 text-white font-semibold' : 'px-3 py-1.5 fin-surface text-slate-300 font-semibold';
        }
        window.finRenderPayoffPlanner();
    };

    window.finRenderPayoffPlanner = async function () {
        const sumEl = document.getElementById('nw-payoff-summary');
        const ordEl = document.getElementById('nw-payoff-order');
        const extra = parseFloat(document.getElementById('nw-extra-payment')?.value) || 0;
        const activeSim = simulateDebtPayoff(state.debts, extra, payoffStrategy);
        const minSim = simulateDebtPayoff(state.debts, 0, payoffStrategy);

        if (!state.debts.length || activeSim.months === 0) {
            if (sumEl) sumEl.innerHTML = `<div class="col-span-full p-4 rounded-xl fin-surface text-xs text-slate-400 text-center">Add debts above to run Avalanche / Snowball payoff simulations.</div>`;
            if (ordEl) ordEl.innerHTML = '';
            destroyChart('nw-chart-payoff');
            return;
        }

        const debtFreeDate = new Date();
        debtFreeDate.setMonth(debtFreeDate.getMonth() + activeSim.months);
        const interestSaved = Math.max(0, minSim.totalInterest - activeSim.totalInterest);

        if (sumEl) {
            sumEl.innerHTML = `
                <div class="p-3 rounded-xl fin-surface"><div class="text-[10px] text-slate-400 uppercase">Debt-Free In</div><div class="fin-num text-sm font-bold text-white">${activeSim.months} mo</div><div class="text-[10px] text-slate-500">${debtFreeDate.toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}</div></div>
                <div class="p-3 rounded-xl fin-surface"><div class="text-[10px] text-slate-400 uppercase">Total Interest</div><div class="fin-num text-sm font-bold text-rose-400">${fmtMoney(activeSim.totalInterest)}</div></div>
                <div class="p-3 rounded-xl fin-surface"><div class="text-[10px] text-slate-400 uppercase">Interest Saved</div><div class="fin-num text-sm font-bold text-emerald-400">${fmtMoney(interestSaved)}</div></div>
                <div class="p-3 rounded-xl fin-surface"><div class="text-[10px] text-slate-400 uppercase">Time Saved</div><div class="fin-num text-sm font-bold text-sky-300">${Math.max(0, minSim.months - activeSim.months)} mo</div></div>`;
        }

        if (ordEl) {
            ordEl.innerHTML = `<table class="w-full text-xs">
                <thead class="text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-700/70">
                    <tr><th class="text-left py-2 pr-2">#</th><th class="text-left py-2 pr-2">Debt</th><th class="text-right py-2 pr-2">APR</th><th class="text-right py-2 pr-2">Interest</th><th class="text-right py-2">Paid Off</th></tr>
                </thead>
                <tbody class="divide-y divide-slate-800/70">
                    ${activeSim.order.map((d, i) => `<tr>
                        <td class="py-2 pr-2 font-mono text-slate-500">${i + 1}</td>
                        <td class="py-2 pr-2 font-semibold text-white">${esc(d.name)}</td>
                        <td class="py-2 pr-2 text-right font-mono text-rose-300">${d.apr.toFixed(2)}%</td>
                        <td class="py-2 pr-2 text-right fin-num text-slate-300">${fmtMoney(d.interestPaid)}</td>
                        <td class="py-2 text-right font-mono text-emerald-400">${d.payoffMonth ? `Mo ${d.payoffMonth}` : '360+'}</td>
                    </tr>`).join('')}
                </tbody>
            </table>`;
        }

        const ChartLib = await ensureChartJs();
        if (!ChartLib) return;
        destroyChart('nw-chart-payoff');
        const pCanvas = document.getElementById('nw-chart-payoff');
        if (pCanvas) {
            const len = Math.max(activeSim.timeline.length, minSim.timeline.length);
            const labels = Array.from({ length: len }, (_, i) => `M${i}`);
            charts['nw-chart-payoff'] = new ChartLib(pCanvas, {
                type: 'line',
                data: {
                    labels,
                    datasets: [
                        { label: 'Minimums Only', data: minSim.timeline, borderColor: '#64748b', borderDash: [4, 4], tension: 0.2, pointRadius: 0, borderWidth: 1.8 },
                        { label: `${payoffStrategy === 'avalanche' ? 'Avalanche' : 'Snowball'} (+${fmtMoney(extra)}/mo)`, data: activeSim.timeline, borderColor: '#10b981', backgroundColor: 'rgba(16,185,129,0.14)', fill: true, tension: 0.2, pointRadius: 0, borderWidth: 2.5 },
                    ],
                },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    scales: {
                        x: { grid: { display: false }, ticks: { maxTicksLimit: 10 } },
                        y: { grid: { color: 'rgba(255,255,255,0.06)' }, ticks: { callback: v => fmtCompact(v) } },
                    },
                    plugins: {
                        legend: { position: 'top', labels: { boxWidth: 12, font: { size: 11 } } },
                        tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${fmtMoney(ctx.parsed.y)}` } },
                    },
                },
            });
        }
    };

    function renderSnapshotsTable() {
        const el = document.getElementById('nw-snapshots-table');
        if (!el) return;
        const snaps = [...state.netWorthSnapshots].sort((a, b) => b.date.localeCompare(a.date));
        if (!snaps.length) {
            el.innerHTML = `<div class="text-xs text-slate-500 py-4 text-center">No snapshots saved yet. Click "Save Snapshot" to log today's net worth checkpoint.</div>`;
            return;
        }
        el.innerHTML = `<table class="w-full text-xs">
            <thead class="text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-700/70">
                <tr><th class="text-left py-2 pr-3">Date</th><th class="text-right py-2 pr-3">Assets</th><th class="text-right py-2 pr-3">Debts</th><th class="text-right py-2 pr-3">Net Worth</th><th class="text-right py-2">Action</th></tr>
            </thead>
            <tbody class="divide-y divide-slate-800/70">
                ${snaps.map(s => `<tr>
                    <td class="py-2 pr-3 font-mono text-slate-300">${esc(s.date)}</td>
                    <td class="py-2 pr-3 text-right fin-num text-emerald-400">${fmtMoney(s.assets)}</td>
                    <td class="py-2 pr-3 text-right fin-num text-rose-400">${fmtMoney(s.debts)}</td>
                    <td class="py-2 pr-3 text-right fin-num font-bold ${s.netWorth >= 0 ? 'text-white' : 'text-rose-400'}">${fmtMoney(s.netWorth)}</td>
                    <td class="py-2 text-right"><button type="button" onclick="window.finDeleteSnapshot('${esc(s.date)}')" class="text-rose-400 hover:text-rose-300"><i class="fas fa-trash"></i></button></td>
                </tr>`).join('')}
            </tbody>
        </table>`;
    }

    // Asset & Debt Modals
    window.finOpenAssetModal = function (id) {
        const a = id ? state.assets.find(x => x.id === id) : null;
        document.getElementById('fin-asset-modal-title').textContent = a ? 'Edit Asset' : 'Add Asset';
        document.getElementById('fin-asset-id').value = a ? a.id : '';
        document.getElementById('fin-asset-name').value = a ? a.name : '';
        document.getElementById('fin-asset-category').value = a ? a.category : 'Cash & Bank';
        document.getElementById('fin-asset-inst').value = a ? (a.institution || '') : '';
        document.getElementById('fin-asset-balance').value = a ? a.balance : '';
        document.getElementById('fin-asset-currency').value = a ? (a.currency || state.baseCurrency) : state.baseCurrency;
        document.getElementById('fin-asset-apy').value = a ? (a.apy || '') : '';
        document.getElementById('fin-asset-liquid').checked = a ? Boolean(a.liquid) : true;
        document.getElementById('fin-asset-notes').value = a ? (a.notes || '') : '';
        document.getElementById('fin-asset-modal').classList.remove('hidden');
    };
    window.finSaveAssetForm = function (e) {
        e.preventDefault();
        const id = document.getElementById('fin-asset-id').value;
        const data = {
            name: document.getElementById('fin-asset-name').value.trim(),
            category: document.getElementById('fin-asset-category').value,
            institution: document.getElementById('fin-asset-inst').value.trim(),
            balance: parseFloat(document.getElementById('fin-asset-balance').value) || 0,
            currency: document.getElementById('fin-asset-currency').value,
            apy: parseFloat(document.getElementById('fin-asset-apy').value) || 0,
            liquid: document.getElementById('fin-asset-liquid').checked,
            notes: document.getElementById('fin-asset-notes').value.trim(),
            updatedAt: new Date().toISOString(),
        };
        if (id) {
            const idx = state.assets.findIndex(x => x.id === id);
            if (idx !== -1) state.assets[idx] = Object.assign({}, state.assets[idx], data);
        } else {
            state.assets.push(Object.assign({ id: uid('ast') }, data));
        }
        window.finCloseModal('fin-asset-modal');
        saveState();
        renderNetWorthTab();
        renderOverview();
        toast(id ? 'Asset updated.' : 'Asset added.');
    };
    window.finDeleteAsset = function (id) {
        if (!confirm('Delete this asset?')) return;
        state.assets = state.assets.filter(a => a.id !== id);
        saveState();
        renderNetWorthTab();
        renderOverview();
    };

    window.finOpenDebtModal = function (id) {
        const d = id ? state.debts.find(x => x.id === id) : null;
        document.getElementById('fin-debt-modal-title').textContent = d ? 'Edit Debt / Liability' : 'Add Debt / Liability';
        document.getElementById('fin-debt-id').value = d ? d.id : '';
        document.getElementById('fin-debt-name').value = d ? d.name : '';
        document.getElementById('fin-debt-category').value = d ? d.category : 'Credit Card';
        document.getElementById('fin-debt-inst').value = d ? (d.institution || '') : '';
        document.getElementById('fin-debt-balance').value = d ? d.balance : '';
        document.getElementById('fin-debt-currency').value = d ? (d.currency || state.baseCurrency) : state.baseCurrency;
        document.getElementById('fin-debt-apr').value = d ? (d.apr || '') : '';
        document.getElementById('fin-debt-minpay').value = d ? (d.minPayment || '') : '';
        document.getElementById('fin-debt-dueday').value = d ? (d.dueDay || '') : '';
        document.getElementById('fin-debt-orig').value = d ? (d.originalBalance || '') : '';
        document.getElementById('fin-debt-limit').value = d ? (d.creditLimit || '') : '';
        document.getElementById('fin-debt-notes').value = d ? (d.notes || '') : '';
        document.getElementById('fin-debt-modal').classList.remove('hidden');
    };
    window.finSaveDebtForm = function (e) {
        e.preventDefault();
        const id = document.getElementById('fin-debt-id').value;
        const data = {
            name: document.getElementById('fin-debt-name').value.trim(),
            category: document.getElementById('fin-debt-category').value,
            institution: document.getElementById('fin-debt-inst').value.trim(),
            balance: parseFloat(document.getElementById('fin-debt-balance').value) || 0,
            currency: document.getElementById('fin-debt-currency').value,
            apr: parseFloat(document.getElementById('fin-debt-apr').value) || 0,
            minPayment: parseFloat(document.getElementById('fin-debt-minpay').value) || 0,
            dueDay: parseInt(document.getElementById('fin-debt-dueday').value, 10) || null,
            originalBalance: parseFloat(document.getElementById('fin-debt-orig').value) || 0,
            creditLimit: parseFloat(document.getElementById('fin-debt-limit').value) || 0,
            notes: document.getElementById('fin-debt-notes').value.trim(),
            updatedAt: new Date().toISOString(),
        };
        if (id) {
            const idx = state.debts.findIndex(x => x.id === id);
            if (idx !== -1) state.debts[idx] = Object.assign({}, state.debts[idx], data);
        } else {
            state.debts.push(Object.assign({ id: uid('dbt') }, data));
        }
        window.finCloseModal('fin-debt-modal');
        saveState();
        renderNetWorthTab();
        renderOverview();
        toast(id ? 'Debt updated.' : 'Debt added.');
    };
    window.finDeleteDebt = function (id) {
        if (!confirm('Delete this debt?')) return;
        state.debts = state.debts.filter(d => d.id !== id);
        saveState();
        renderNetWorthTab();
        renderOverview();
    };

    window.finRecordSnapshotNow = function () {
        const nw = computeNetWorthTotals();
        const date = todayISO();
        state.netWorthSnapshots = state.netWorthSnapshots.filter(s => s.date !== date);
        state.netWorthSnapshots.push({ date, assets: round2(nw.assetsTotal), debts: round2(nw.debtsTotal), netWorth: round2(nw.netWorth) });
        saveState();
        renderNetWorthTab();
        toast(`Saved net worth snapshot for ${date}: ${fmtMoney(nw.netWorth)}`);
    };
    window.finOpenSnapshotModal = function () {
        const nw = computeNetWorthTotals();
        document.getElementById('fin-snap-date').value = todayISO();
        document.getElementById('fin-snap-assets').value = round2(nw.assetsTotal);
        document.getElementById('fin-snap-debts').value = round2(nw.debtsTotal);
        document.getElementById('fin-snapshot-modal').classList.remove('hidden');
    };
    window.finSaveSnapshotForm = function (e) {
        e.preventDefault();
        const date = document.getElementById('fin-snap-date').value;
        const assets = parseFloat(document.getElementById('fin-snap-assets').value) || 0;
        const debts = parseFloat(document.getElementById('fin-snap-debts').value) || 0;
        state.netWorthSnapshots = state.netWorthSnapshots.filter(s => s.date !== date);
        state.netWorthSnapshots.push({ date, assets: round2(assets), debts: round2(debts), netWorth: round2(assets - debts) });
        window.finCloseModal('fin-snapshot-modal');
        saveState();
        renderNetWorthTab();
    };
    window.finDeleteSnapshot = function (date) {
        state.netWorthSnapshots = state.netWorthSnapshots.filter(s => s.date !== date);
        saveState();
        renderNetWorthTab();
    };

    // -------------------------------------------------------------------------
    // 13. EXPORTS, ENCRYPTED BACKUP & SAMPLE DATA
    // -------------------------------------------------------------------------
    function downloadBlob(content, filename, mime) {
        const blob = new Blob([content], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    function csvCell(v) {
        const s = String(v == null ? '' : v);
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }

    window.finExportTransactionsCsv = function () {
        const txs = getLedgerFilteredTxs();
        const header = ['Date', 'Merchant', 'Original Description', 'Account', 'Category', 'Labels', 'Type', 'Amount', 'Currency', 'Reviewed', 'Notes', 'Source File'];
        const rows = txs.map(t => {
            const acc = getAccountById(t.accountId);
            return [t.date, t.merchant, t.originalDescription, acc ? acc.name : '', t.category, (t.labels || []).join(';'), t.type, t.amount, t.currency, t.reviewed ? 'Yes' : 'No', t.notes || '', t.sourceFile || ''];
        });
        const csv = [header, ...rows].map(r => r.map(csvCell).join(',')).join('\n');
        downloadBlob(csv, `finance_transactions_${todayISO()}.csv`, 'text/csv;charset=utf-8');
        toast(`Exported ${txs.length} transaction(s) to CSV.`);
    };

    window.finExportBalanceSheetCsv = function () {
        const header = ['Kind', 'Name', 'Category', 'Institution', 'Balance', 'Currency', 'APY/APR %', 'Min Payment / Liquid', 'Notes'];
        const rows = [
            ...state.assets.map(a => ['Asset', a.name, a.category, a.institution, a.balance, a.currency, a.apy || '', a.liquid ? 'Liquid' : 'Illiquid', a.notes || '']),
            ...state.debts.map(d => ['Debt', d.name, d.category, d.institution, -Math.abs(d.balance), d.currency, d.apr || '', d.minPayment || '', d.notes || '']),
        ];
        const csv = [header, ...rows].map(r => r.map(csvCell).join(',')).join('\n');
        downloadBlob(csv, `debts_and_assets_${todayISO()}.csv`, 'text/csv;charset=utf-8');
        toast('Exported balance sheet CSV.');
    };

    async function encryptJson(obj, pass) {
        const enc = new TextEncoder();
        const salt = crypto.getRandomValues(new Uint8Array(16));
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const keyMat = await crypto.subtle.importKey('raw', enc.encode(pass), { name: 'PBKDF2' }, false, ['deriveKey']);
        const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, keyMat, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
        const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
        const b64 = u => btoa(String.fromCharCode(...new Uint8Array(u)));
        return { _format: 'portal_finance_encrypted_v1', algorithm: 'AES-256-GCM', kdf: 'PBKDF2-SHA256', iterations: 100000, salt: b64(salt), nonce: b64(iv), ciphertext: b64(ct), exportedAt: new Date().toISOString() };
    }

    async function decryptJson(env, pass) {
        const dec = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
        const keyMat = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), { name: 'PBKDF2' }, false, ['deriveKey']);
        const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: dec(env.salt), iterations: env.iterations || 100000, hash: 'SHA-256' }, keyMat, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
        const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: dec(env.nonce) }, key, dec(env.ciphertext));
        return JSON.parse(new TextDecoder().decode(pt));
    }

    window.finOpenBackupModal = function () { document.getElementById('fin-backup-modal').classList.remove('hidden'); };
    window.finCloseModal = function (id) { const el = document.getElementById(id); if (el) el.classList.add('hidden'); };

    window.finExportBackup = async function () {
        const pass = document.getElementById('fin-backup-pass')?.value.trim() || '';
        const payload = Object.assign({ _format: 'portal_finance_backup_v1', exportedAt: new Date().toISOString() }, state);
        if (pass) {
            const encrypted = await encryptJson(payload, pass);
            downloadBlob(JSON.stringify(encrypted, null, 2), `portal_finance_encrypted_${todayISO()}.json`, 'application/json');
            toast('Downloaded AES-256-GCM encrypted finance backup!');
        } else {
            downloadBlob(JSON.stringify(payload, null, 2), `portal_finance_backup_${todayISO()}.json`, 'application/json');
            toast('Downloaded JSON finance backup.');
        }
    };

    window.finImportBackupFile = async function (event) {
        const f = event.target.files?.[0];
        event.target.value = '';
        if (!f) return;
        const text = await f.text();
        await handleJsonRestoreText(text);
    };

    async function handleJsonRestoreText(text) {
        try {
            let data = JSON.parse(text);
            if (data._format === 'portal_finance_encrypted_v1') {
                const pass = document.getElementById('fin-backup-pass')?.value.trim() || prompt('Enter backup passphrase to decrypt:');
                if (!pass) return;
                data = await decryptJson(data, pass);
            }
            if (!Array.isArray(data.transactions) && !Array.isArray(data.assets) && !Array.isArray(data.debts)) {
                throw new Error('Unrecognized finance backup format.');
            }
            state = Object.assign(createEmptyState(), data, { fxRates: Object.assign({}, DEFAULT_FX_TO_USD, data.fxRates || {}) });
            saveState();
            renderAllFinance();
            renderNetWorthTab();
            window.finCloseModal('fin-backup-modal');
            toast(`Restored ${state.transactions.length} tx, ${state.assets.length} assets, ${state.debts.length} debts.`);
        } catch (err) {
            toast(`Backup restore failed: ${err.message || err}`, 'error');
        }
    }

    window.finLoadSampleData = function () {
        if (state.transactions.length && !confirm('Add realistic sample transactions, accounts, budgets, assets, and debts alongside your existing data?')) return;
        const accChk = { id: 'sample_acc_chk', name: 'Chase Checking (Sample)', institution: 'Chase', type: 'checking', currency: 'USD', last4: '4821', invertSign: false, isSample: true };
        const accCC = { id: 'sample_acc_cc', name: 'Capital One Savor (Sample)', institution: 'Capital One', type: 'credit', currency: 'USD', last4: '9032', invertSign: false, isSample: true };
        const accNBE = { id: 'sample_acc_nbe', name: 'NBE Savings (Sample)', institution: 'NBE', type: 'savings', currency: 'EGP', last4: '1104', invertSign: false, isSample: true };

        [accChk, accCC, accNBE].forEach(a => { if (!state.accounts.some(x => x.id === a.id)) state.accounts.push(a); });

        const now = new Date();
        const mkDate = (monthsAgo, day) => {
            const d = new Date(now.getFullYear(), now.getMonth() - monthsAgo, Math.min(day, 28));
            return d.toISOString().slice(0, 10);
        };

        const addSample = (date, rawDesc, amount, accId, cur) => {
            const acc = getAccountById(accId);
            const auto = autoResolveTransaction({ date, amount, originalDescription: rawDesc, description: rawDesc, merchant: '', category: '', labels: [] }, acc ? acc.name : '');
            state.transactions.push({
                id: uid('stx'), isSample: true, fingerprint: `sample|${date}|${amount}|${rawDesc}`,
                date, amount, currency: cur || 'USD', accountId: accId,
                merchant: auto.merchant, description: auto.merchant, originalDescription: rawDesc,
                category: auto.category, type: auto.type, labels: auto.labels, reviewed: Math.random() > 0.2,
                notes: '', sourceFile: 'sample_demo', createdAt: new Date().toISOString(),
            });
        };

        for (let m = 5; m >= 0; m--) {
            addSample(mkDate(m, 1), 'TWU PAYROLL DIRECT DEP', 5850, accChk.id);
            addSample(mkDate(m, 2), 'BREEZE LEASING RENT #412', -1680, accChk.id);
            addSample(mkDate(m, 4), 'TXU ENERGY ELECTRIC TX', -(118 + (m % 3) * 24), accChk.id);
            addSample(mkDate(m, 5), 'FRONTIER FIBER INTERNET', -64.99, accChk.id);
            addSample(mkDate(m, 6), 'T-MOBILE WIRELESS AUTOPAY', -75.00, accCC.id);
            addSample(mkDate(m, 7), 'NETFLIX.COM SUBSCRIPTION', -15.49, accCC.id);
            addSample(mkDate(m, 8), 'SPOTIFY USA *PREMIUM', -11.99, accCC.id);
            addSample(mkDate(m, 9), 'OPENAI *CHATGPT SUBSCR', -20.00, accCC.id);
            addSample(mkDate(m, 10), 'WHOLEFDS MKT #10421 DENTON TX', -(142 + (m * 7) % 35), accCC.id);
            addSample(mkDate(m, 12), 'TRADER JOE S #412 TX', -(96 + (m * 11) % 28), accCC.id);
            addSample(mkDate(m, 14), 'AMZN MKTP US*2K9L1 SEATTLE WA', -(64 + (m * 23) % 110), accCC.id);
            addSample(mkDate(m, 15), 'STARBUCKS STORE 04821 TX', -(18.50 + (m % 4) * 3.25), accCC.id);
            addSample(mkDate(m, 16), 'SHELL OIL 57442819 TX', -(48.40 + (m % 3) * 6), accCC.id);
            addSample(mkDate(m, 18), 'CHIPOTLE 1923 DENTON TX', -(24.80 + (m % 2) * 8.4), accCC.id);
            addSample(mkDate(m, 20), 'CAPITAL ONE MOBILE PMT', -650, accChk.id);
            addSample(mkDate(m, 20), 'PAYMENT THANK YOU - AUTOPAY', 650, accCC.id);
            addSample(mkDate(m, 22), 'GEICO *AUTO INSURANCE', -132.00, accChk.id);
            addSample(mkDate(m, 25), 'FIDELITY 403B CONTRIB', -500, accChk.id);
            if (m % 2 === 0) addSample(mkDate(m, 21), 'CARREFOUR HYPERMARKET EGP', -2450, accNBE.id, 'EGP');
            if (m === 1) addSample(mkDate(m, 19), 'AMERICAN AIRLINES DFW-CAI', -1140, accCC.id);
            if (m === 3) addSample(mkDate(m, 11), 'CONSULTING HONORARIUM STRIPE', 900, accChk.id);
        }

        if (!Object.keys(state.budgets).length) {
            state.budgets = {
                'Groceries': 500, 'Dining & Coffee': 220, 'Shopping & Retail': 250,
                'Gas & Fuel': 120, 'Subscriptions & Software': 75, 'Utilities & Internet': 250,
            };
        }

        if (!state.assets.length) {
            state.assets = [
                { id: 'sample_a1', isSample: true, name: 'High-Yield Savings (Sample)', category: 'Cash & Bank', institution: 'Capital One 360', balance: 18500, currency: 'USD', apy: 4.10, liquid: true, notes: 'Emergency fund' },
                { id: 'sample_a2', isSample: true, name: 'Checking Cash (Sample)', category: 'Cash & Bank', institution: 'Chase', balance: 6200, currency: 'USD', apy: 0.05, liquid: true, notes: '' },
                { id: 'sample_a3', isSample: true, name: 'NBE Platinum CD (Sample)', category: 'CD & Treasury', institution: 'National Bank of Egypt', balance: 350000, currency: 'EGP', apy: 23.5, liquid: false, notes: '3-year certificate' },
                { id: 'sample_a4', isSample: true, name: 'TIAA 403(b) Retirement (Sample)', category: 'Retirement', institution: 'TIAA', balance: 44500, currency: 'USD', apy: 8.0, liquid: false, notes: '' },
                { id: 'sample_a5', isSample: true, name: 'Brokerage Index ETFs (Sample)', category: 'Brokerage & Stocks', institution: 'Fidelity', balance: 12800, currency: 'USD', apy: 7.5, liquid: true, notes: 'VTI / VXUS' },
                { id: 'sample_a6', isSample: true, name: 'Paid-Off Sedan (Sample)', category: 'Vehicle', institution: 'Private', balance: 14500, currency: 'USD', apy: 0, liquid: false, notes: 'Est. market value' },
            ];
        }
        if (!state.debts.length) {
            state.debts = [
                { id: 'sample_d1', isSample: true, name: 'Capital One Savor (Sample)', category: 'Credit Card', institution: 'Capital One', balance: 2850, originalBalance: 4200, creditLimit: 12000, currency: 'USD', apr: 22.99, minPayment: 95, dueDay: 18, notes: 'Pay down first' },
                { id: 'sample_d2', isSample: true, name: 'Upstart Consolidation (Sample)', category: 'Personal Loan', institution: 'Upstart', balance: 6400, originalBalance: 12000, creditLimit: 0, currency: 'USD', apr: 11.40, minPayment: 265, dueDay: 10, notes: '' },
                { id: 'sample_d3', isSample: true, name: 'Student Loan (Sample)', category: 'Student Loan', institution: 'MOHELA', balance: 11200, originalBalance: 18000, creditLimit: 0, currency: 'USD', apr: 4.95, minPayment: 140, dueDay: 24, notes: 'Fixed rate' },
            ];
        }
        if (!state.netWorthSnapshots.length) {
            for (let m = 5; m >= 0; m--) {
                const d = mkDate(m, 28);
                const assets = 94000 + (5 - m) * 1950;
                const debts = 24800 - (5 - m) * 870;
                state.netWorthSnapshots.push({ date: d, assets, debts, netWorth: assets - debts, isSample: true });
            }
        }

        saveState();
        renderAllFinance();
        renderNetWorthTab();
        toast('Loaded sample statements, budgets, assets, debts & net worth history!');
    };

    window.finClearSampleData = function () {
        if (!confirm('Remove all sample/demo transactions, accounts, assets, debts, and snapshots?')) return;
        state.transactions = state.transactions.filter(t => !t.isSample);
        state.accounts = state.accounts.filter(a => !a.isSample);
        state.assets = state.assets.filter(a => !a.isSample);
        state.debts = state.debts.filter(d => !d.isSample);
        state.netWorthSnapshots = state.netWorthSnapshots.filter(s => !s.isSample);
        saveState();
        renderAllFinance();
        renderNetWorthTab();
        toast('Cleared sample data.');
    };

    window.finResetAllFinanceData = function () {
        if (!confirm('PERMANENTLY wipe ALL finance transactions, rules, budgets, debts, and assets from this browser? Export a backup first!')) return;
        state = createEmptyState();
        saveState();
        renderAllFinance();
        renderNetWorthTab();
        window.finCloseModal('fin-backup-modal');
        toast('All finance data wiped.');
    };

    // -------------------------------------------------------------------------
    // 14. NAVIGATION, SELECTS, DROPZONE & PORTAL HOOKS
    // -------------------------------------------------------------------------
    function populateSelects() {
        const catOpts = CATEGORIES.map(c => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join('');
        ['fin-tx-category', 'fin-rule-category', 'fin-bulk-cat'].forEach(id => {
            const el = document.getElementById(id);
            if (el) { const prev = el.value; el.innerHTML = catOpts; if (prev) el.value = prev; }
        });
        const txCatFilter = document.getElementById('fin-tx-cat-filter');
        if (txCatFilter) {
            const prev = txCatFilter.value || 'all';
            txCatFilter.innerHTML = `<option value="all">All Categories</option>` + catOpts;
            txCatFilter.value = prev;
        }
        const accFilter = document.getElementById('fin-account-filter');
        if (accFilter) {
            const prev = accFilter.value || 'all';
            accFilter.innerHTML = `<option value="all">All Accounts</option>` + state.accounts.map(a => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('');
            accFilter.value = prev;
        }
        const txAcc = document.getElementById('fin-tx-account');
        if (txAcc) {
            const prev = txAcc.value;
            txAcc.innerHTML = state.accounts.length
                ? state.accounts.map(a => `<option value="${esc(a.id)}">${esc(a.name)} (${esc(a.currency)})</option>`).join('')
                : `<option value="">Default Manual Account</option>`;
            if (prev) txAcc.value = prev;
        }
        const lblFilter = document.getElementById('fin-tx-label-filter');
        if (lblFilter) {
            const prev = lblFilter.value || 'all';
            const allLabels = Array.from(new Set(state.transactions.flatMap(t => t.labels || []))).sort();
            lblFilter.innerHTML = `<option value="all">All Labels</option>` + allLabels.map(l => `<option value="${esc(l)}">#${esc(l)}</option>`).join('');
            lblFilter.value = prev;
        }
    }

    function updateNavBadges() {
        const unrev = state.transactions.filter(t => !t.reviewed).length;
        const navBadge = document.getElementById('nav-fin-review-count');
        if (navBadge) {
            navBadge.textContent = unrev;
            navBadge.classList.toggle('hidden', unrev === 0);
        }
        const txCount = document.getElementById('fin-subtab-tx-count');
        if (txCount) txCount.textContent = state.transactions.length;
        const pill = document.getElementById('fin-data-summary-pill');
        if (pill) pill.textContent = `${state.transactions.length} tx • ${state.accounts.length} acct • ${state.assets.length} asset • ${state.debts.length} debt`;
        const curBadge = document.getElementById('fin-base-currency-badge');
        if (curBadge) curBadge.textContent = `${state.baseCurrency} Base`;
        const entCount = buildConsolidatedEntities(true).length;
        const acctBadge = document.getElementById('nav-accounts-count');
        if (acctBadge) {
            acctBadge.textContent = entCount;
            acctBadge.classList.toggle('hidden', entCount === 0);
        }
        const entSubBadge = document.getElementById('fin-subtab-entities-count');
        if (entSubBadge) {
            entSubBadge.textContent = entCount;
            entSubBadge.classList.toggle('hidden', entCount === 0);
        }
        const emptyEl = document.getElementById('fin-empty-state');
        if (emptyEl) emptyEl.classList.toggle('hidden', state.transactions.length > 0 || activeSubtab === 'import' || activeSubtab === 'entities' || activeSubtab === 'networth');
        const sampleBtn = document.getElementById('fin-load-sample-btn');
        if (sampleBtn) sampleBtn.classList.toggle('hidden', state.transactions.some(t => t.isSample));
    }

    window.finSwitchSubtab = function (sub) {
        activeSubtab = sub;
        document.querySelectorAll('#tab-finance .fin-subtab').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-fin-subtab') === sub);
        });
        ['overview', 'transactions', 'import', 'budgets', 'entities', 'networth', 'accounts'].forEach(p => {
            const el = document.getElementById(`fin-pane-${p}`);
            if (el) el.classList.toggle('hidden', p !== sub);
        });
        const filters = document.getElementById('fin-global-filters');
        if (filters) filters.classList.toggle('hidden', !(sub === 'overview' || sub === 'transactions'));
        updateNavBadges();
        if (sub === 'overview') renderOverview();
        else if (sub === 'transactions') window.finRenderTransactions();
        else if (sub === 'import') { renderImportPreview(); renderImportHistory(); }
        else if (sub === 'budgets') renderBudgetsAndRules();
        else if (sub === 'entities' && typeof window.finRenderAccountsTab === 'function') window.finRenderAccountsTab();
        else if (sub === 'networth') renderNetWorthTab();
        else if (sub === 'accounts') renderAccountsAndRecurring();
    };

    window.finOnFilterChange = function () {
        const p = document.getElementById('fin-period-filter')?.value;
        const wrap = document.getElementById('fin-custom-date-wrap');
        if (wrap) wrap.classList.toggle('hidden', p !== 'custom');
        txPage = 1;
        if (activeSubtab === 'overview') renderOverview();
        else if (activeSubtab === 'transactions') window.finRenderTransactions();
    };

    function renderAllFinance() {
        populateSelects();
        updateNavBadges();
        renderImportHistory();
        if (activeSubtab === 'overview') renderOverview();
        else if (activeSubtab === 'transactions') window.finRenderTransactions();
        else if (activeSubtab === 'budgets') renderBudgetsAndRules();
        else if (activeSubtab === 'entities' && typeof window.finRenderAccountsTab === 'function') window.finRenderAccountsTab();
        else if (activeSubtab === 'networth') renderNetWorthTab();
        else if (activeSubtab === 'accounts') renderAccountsAndRecurring();
    }

    function bindDropzone() {
        const dz = document.getElementById('fin-dropzone');
        if (!dz || dz.getAttribute('data-fin-bound') === '1') return;
        dz.setAttribute('data-fin-bound', '1');
        ['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); e.stopPropagation(); dz.classList.add('drag-over'); }));
        ['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); e.stopPropagation(); dz.classList.remove('drag-over'); }));
        dz.addEventListener('drop', e => {
            const files = Array.from(e.dataTransfer?.files || []);
            if (files.length) ingestFiles(files);
        });
    }

    // -------------------------------------------------------------------------
    // 14.5 ACCOUNTS & ENTITIES (CORPORATE ACCOUNTS DEPT / AP & AR LEDGER)
    // -------------------------------------------------------------------------
    const ENTITY_ROLE_META = {
        vendor: { label: 'Vendor', color: '#f43f5e', icon: 'fa-store' },
        employer: { label: 'Employer / Income', color: '#10b981', icon: 'fa-briefcase' },
        utility: { label: 'Utility / Sub', color: '#38bdf8', icon: 'fa-bolt' },
        bank: { label: 'Bank / Financial', color: '#a855f7', icon: 'fa-university' },
        client: { label: 'Client / Customer', color: '#2dd4bf', icon: 'fa-user-tie' },
        person: { label: 'Person / Family', color: '#f59e0b', icon: 'fa-user' },
        government: { label: 'Gov / Tax', color: '#6366f1', icon: 'fa-landmark' },
        other: { label: 'Other', color: '#94a3b8', icon: 'fa-building' },
    };

    const ENTITY_STATUS_META = {
        active: { label: 'Active', cls: 'bg-slate-800 text-slate-300 border-slate-700' },
        vip: { label: 'VIP / Key', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/40' },
        watch: { label: 'Watch', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/40' },
        archived: { label: 'Archived', cls: 'bg-slate-900 text-slate-500 border-slate-800' },
    };

    const ENTITY_NOISE_TOKENS = new Set([
        'the', 'of', 'and', 'inc', 'llc', 'ltd', 'corp', 'co', 'company', 'services', 'service',
        'payroll', 'direct', 'dep', 'deposit', 'payment', 'pmt', 'autopay', 'epay', 'epayment', 'bill',
        'online', 'mobile', 'web', 'pos', 'ach', 'debit', 'credit', 'purchase', 'recurring', 'card',
        'transfer', 'xfer', 'withdraw', 'withdrawal', 'fee', 'refund', 'return', 'bursar', 'parking',
        'bookstore', 'store', 'branch', 'mkt', 'market', 'shop', 'checkcard', 'visa', 'mastercard',
        'denton', 'dallas', 'austin', 'houston', 'seattle', 'tx', 'ca', 'ny', 'fl', 'il', 'wa', 'us', 'usa',
        's', 'u', 'n', 'e', 'w', 'com', 'net', 'org', 'www', 'des', 'id', 'indn', 'ccd', 'ppd', 'tel',
    ]);

    const ENTITY_TOKEN_ABBR = {
        univ: 'university',
        uni: 'university',
        tx: 'texas',
        womans: 'woman',
        womens: 'women',
        dept: 'department',
        mgmt: 'management',
        natl: 'national',
        intl: 'international',
        mkt: 'market',
        st: 'saint',
        comm: 'communications',
        ins: 'insurance',
        insur: 'insurance',
        elec: 'electric',
        util: 'utility',
        pharm: 'pharmacy',
        med: 'medical',
        hosp: 'hospital',
        hlth: 'health',
        acad: 'academic',
        assoc: 'association',
        govt: 'government',
        tech: 'technology',
        sys: 'systems',
        svcs: 'services',
        grp: 'group',
        fin: 'financial',
        bk: 'bank',
    };

    function extractEntityTokens(rawName) {
        const cleaned = String(rawName || '')
            .replace(/['’`]/g, '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, ' ')
            .trim();
        if (!cleaned) return [];
        const out = [];
        const seen = new Set();
        cleaned.split(/\s+/).forEach(tok => {
            if (!tok || /^\d+$/.test(tok)) return;
            const expanded = ENTITY_TOKEN_ABBR[tok] || tok;
            if (ENTITY_NOISE_TOKENS.has(expanded) || ENTITY_NOISE_TOKENS.has(tok)) return;
            if (expanded.length < 2) return;
            if (!seen.has(expanded)) { seen.add(expanded); out.push(expanded); }
        });
        return out;
    }

    function slugifyEntityKey(name) {
        const canon = cleanMerchantName(name);
        const tokens = extractEntityTokens(canon);
        if (tokens.length) return tokens.slice(0, 4).join('_');
        const s = normalizeForFingerprint(canon).replace(/\s+/g, '_');
        return s || 'unknown_entity';
    }

    function entityTokenSimilarity(toksA, toksB) {
        if (!toksA.length || !toksB.length) return 0;
        const setA = new Set(toksA);
        const setB = new Set(toksB);
        let inter = 0;
        setA.forEach(t => { if (setB.has(t)) inter++; });
        if (inter === 0) return 0;
        const union = setA.size + setB.size - inter;
        const jaccard = inter / union;
        const minLen = Math.min(setA.size, setB.size);
        const subsetRatio = inter / minLen;
        // Exact subset with 2+ meaningful words (e.g. "texas woman university" ⊂ "texas woman university tuition")
        if (inter >= 2 && subsetRatio === 1) return Math.max(jaccard, 0.85);
        // Shared leading brand prefix (e.g. same first 2 tokens)
        if (inter >= 2 && toksA[0] === toksB[0] && toksA[1] === toksB[1]) return Math.max(jaccard, 0.82);
        return jaccard;
    }

    function pickBestEntityName(names) {
        const clean = names.filter(Boolean).map(n => n.trim()).filter(Boolean);
        if (!clean.length) return 'Unknown Entity';
        // Prefer canonical known names with no ALL-CAPS and shortest clean length >= 4
        clean.sort((a, b) => {
            const score = s => {
                let sc = 0;
                if (s === s.toUpperCase() && /[A-Z]{3}/.test(s)) sc += 20; // penalize ALL CAPS
                if (/\d{3,}/.test(s)) sc += 15; // penalize long numbers
                if (/[*#]/.test(s)) sc += 10;
                sc += s.length * 0.2;
                return sc;
            };
            return score(a) - score(b);
        });
        return clean[0];
    }

    function inferEntityRole(rec) {
        const cats = Array.from(rec.categories);
        const hay = `${rec.name} ${cats.join(' ')}`.toLowerCase();
        if (cats.some(c => c === 'Salary & Payroll') || /payroll|direct dep|university|twu/.test(hay)) return 'employer';
        if (cats.some(c => c === 'Taxes') || /\birs\b|treasury|city of |dmv|tax/.test(hay)) return 'government';
        if (cats.some(c => c === 'Transfers & Card Payments' || c === 'Investments & Savings' || c === 'Loan & Debt Payments') || /chase|capital one|bank of america|citi|amex|discover|wells fargo|fidelity|robinhood|tiaa|upstart|nbe|alahly|autopay/.test(hay)) return 'bank';
        if (cats.some(c => c === 'Utilities & Internet' || c === 'Phone & Mobile' || c === 'Subscriptions & Software' || c === 'Insurance')) return 'utility';
        if (cats.some(c => c === 'Freelance & Consulting')) return 'client';
        if (/zelle|venmo|cash app|remit/.test(hay) && rec.received > 0 && rec.spent > 0) return 'person';
        if (rec.received > 0 && rec.spent === 0) return 'employer';
        return 'vendor';
    }

    function matchTxToEntityKey(tx, aliasIndex, clusterTokens) {
        const canonMerch = cleanMerchantName(tx.merchant || tx.originalDescription || tx.description || '');
        const merchNorm = normalizeForFingerprint(tx.merchant || '');
        const canonNorm = normalizeForFingerprint(canonMerch);
        const descNorm = normalizeForFingerprint(tx.originalDescription || tx.description || '');

        // 1. Exact alias hit on saved profiles (highest priority)
        if (merchNorm && aliasIndex.exact.has(merchNorm)) return { key: aliasIndex.exact.get(merchNorm), canonMerch };
        if (canonNorm && aliasIndex.exact.has(canonNorm)) return { key: aliasIndex.exact.get(canonNorm), canonMerch };
        if (descNorm && aliasIndex.exact.has(descNorm)) return { key: aliasIndex.exact.get(descNorm), canonMerch };

        // 2. Substring alias match for manually configured aliases / entity names (longest wins)
        for (const entry of aliasIndex.substrings) {
            if ((merchNorm && merchNorm.includes(entry.aliasNorm)) || (canonNorm && canonNorm.includes(entry.aliasNorm)) || (descNorm && descNorm.includes(entry.aliasNorm))) {
                return { key: entry.key, canonMerch };
            }
        }

        // 3. Canonical slug hit on existing cluster
        const slug = slugifyEntityKey(canonMerch);
        if (clusterTokens.has(slug)) return { key: slug, canonMerch };

        // 4. Automatic fuzzy token clustering (groups variants like "Texas Womans Univ" + "Texas Woman's University")
        const toks = extractEntityTokens(canonMerch);
        if (toks.length >= 1) {
            let bestKey = null;
            let bestSim = 0;
            clusterTokens.forEach((existingToks, existingKey) => {
                const sim = entityTokenSimilarity(toks, existingToks);
                if (sim >= 0.65 && sim > bestSim) {
                    bestSim = sim;
                    bestKey = existingKey;
                }
            });
            if (bestKey) return { key: bestKey, canonMerch };
        }

        clusterTokens.set(slug, toks);
        return { key: slug, canonMerch };
    }

    function buildConsolidatedEntities(includeTransfers) {
        const profiles = state.entities || {};
        const aliasIndex = { exact: new Map(), substrings: [] };
        const clusterTokens = new Map();

        Object.entries(profiles).forEach(([key, prof]) => {
            if (!prof) return;
            const nameNorm = normalizeForFingerprint(prof.name || key);
            if (nameNorm) {
                aliasIndex.exact.set(nameNorm, key);
                if (nameNorm.length >= 4) aliasIndex.substrings.push({ aliasNorm: nameNorm, key });
            }
            aliasIndex.exact.set(key.replace(/_/g, ' '), key);
            clusterTokens.set(key, extractEntityTokens(prof.name || key));
            (prof.aliases || []).forEach(a => {
                const norm = normalizeForFingerprint(a);
                if (!norm) return;
                aliasIndex.exact.set(norm, key);
                if (norm.length >= 3) {
                    aliasIndex.substrings.push({ aliasNorm: norm, key });
                }
            });
        });
        aliasIndex.substrings.sort((a, b) => b.aliasNorm.length - a.aliasNorm.length);

        const map = new Map();
        const ensureRecord = (key, fallbackName) => {
            if (map.has(key)) return map.get(key);
            const prof = profiles[key] || null;
            const rec = {
                key,
                name: (prof && prof.name) ? prof.name : (fallbackName || key.replace(/_/g, ' ')),
                profile: prof,
                role: (prof && prof.role) ? prof.role : null,
                status: (prof && prof.status) ? prof.status : 'active',
                refNumber: (prof && prof.refNumber) || '',
                contact: (prof && prof.contact) || '',
                website: (prof && prof.website) || '',
                tags: (prof && Array.isArray(prof.tags)) ? [...prof.tags] : [],
                notes: (prof && prof.notes) || '',
                notesLog: (prof && Array.isArray(prof.notesLog)) ? [...prof.notesLog] : [],
                manualAliases: (prof && Array.isArray(prof.aliases)) ? [...prof.aliases] : [],
                rawAliases: new Set(),
                cleanNamesSeen: new Set(),
                spent: 0,
                received: 0,
                net: 0,
                volume: 0,
                count: 0,
                firstDate: '',
                lastDate: '',
                months: new Set(),
                bankAccounts: new Set(),
                categories: new Set(),
                labels: new Set(),
                monthly: {},
                txs: [],
                isManualOnly: Boolean(prof),
            };
            map.set(key, rec);
            return rec;
        };

        // Seed manually created / annotated entities even if 0 transactions yet
        Object.entries(profiles).forEach(([key, prof]) => {
            if (prof && !prof._deleted) ensureRecord(key, prof.name);
        });

        // Consolidate ALL transactions into entities automatically (canonical + fuzzy token clustering)
        state.transactions.forEach(tx => {
            if (!includeTransfers && tx.type === 'transfer') return;
            const { key, canonMerch } = matchTxToEntityKey(tx, aliasIndex, clusterTokens);
            const rec = ensureRecord(key, canonMerch);
            rec.isManualOnly = false;
            const amt = convertToBase(tx.amount, tx.currency);
            if (amt < 0) rec.spent += Math.abs(amt);
            else rec.received += amt;
            rec.net += amt;
            rec.volume += Math.abs(amt);
            rec.count += 1;
            if (!rec.firstDate || tx.date < rec.firstDate) rec.firstDate = tx.date;
            if (!rec.lastDate || tx.date > rec.lastDate) rec.lastDate = tx.date;
            const ym = tx.date.slice(0, 7);
            rec.months.add(ym);
            if (!rec.monthly[ym]) rec.monthly[ym] = { in: 0, out: 0 };
            if (amt < 0) rec.monthly[ym].out += Math.abs(amt);
            else rec.monthly[ym].in += amt;
            const acc = getAccountById(tx.accountId);
            if (acc) rec.bankAccounts.add(acc.name);
            if (tx.category) rec.categories.add(tx.category);
            (tx.labels || []).forEach(l => rec.labels.add(l));
            if (tx.merchant) rec.rawAliases.add(tx.merchant);
            if (canonMerch) rec.cleanNamesSeen.add(canonMerch);
            rec.txs.push(tx);
        });

        const list = Array.from(map.values()).map(rec => {
            if (!rec.profile && rec.cleanNamesSeen.size > 0) {
                rec.name = pickBestEntityName(Array.from(rec.cleanNamesSeen));
            }
            if (!rec.role) rec.role = inferEntityRole(rec);
            rec.avg = rec.count > 0 ? rec.volume / rec.count : 0;
            rec.isRecurring = rec.months.size >= 2;
            rec.hasNotes = Boolean((rec.notes && rec.notes.trim()) || rec.notesLog.length > 0);
            rec.allAliases = Array.from(new Set([...rec.manualAliases, ...rec.rawAliases].filter(Boolean)));
            rec.txs.sort((a, b) => b.date.localeCompare(a.date));
            return rec;
        });

        return list;
    }

    window.finAutoConsolidateEntities = function () {
        const beforeCount = new Set(state.transactions.map(t => normalizeForFingerprint(t.merchant || ''))).size;
        let updatedTx = 0;
        state.transactions.forEach(tx => {
            const clean = cleanMerchantName(tx.originalDescription || tx.description || tx.merchant);
            if (clean && clean !== tx.merchant) {
                tx.merchant = clean;
                tx.description = clean;
                updatedTx++;
            }
        });
        const entities = buildConsolidatedEntities(true);
        // Save canonical profiles & aliases only for entities with 2+ variants (preserves all existing notes!)
        let mergedGroups = 0;
        entities.forEach(ent => {
            if (ent.allAliases.length > 1) {
                const prof = ensureEntityProfile(ent.key, ent);
                if (!prof.name) prof.name = ent.name;
                prof.aliases = Array.from(new Set([...(prof.aliases || []), ...ent.allAliases]));
                prof.updatedAt = new Date().toISOString();
                mergedGroups++;
            }
        });
        saveState();
        renderAllFinance();
        window.finRenderAccountsTab();
        toast(`Auto-consolidated ${beforeCount} raw merchant name(s) → ${entities.length} clean entities (${updatedTx} tx updated, ${mergedGroups} multi-alias group(s) locked in)!`);
    };

    function ensureEntityProfile(key, fallbackRec) {
        if (!state.entities || typeof state.entities !== 'object') state.entities = {};
        if (!state.entities[key]) {
            state.entities[key] = {
                name: fallbackRec ? fallbackRec.name : key,
                role: fallbackRec ? fallbackRec.role : 'vendor',
                status: 'active',
                refNumber: '',
                contact: '',
                website: '',
                aliases: fallbackRec ? Array.from(fallbackRec.rawAliases || []) : [],
                tags: [],
                notes: '',
                notesLog: [],
                updatedAt: new Date().toISOString(),
            };
        }
        return state.entities[key];
    }

    window.finRenderAccountsTab = async function () {
        const badge = document.getElementById('acct-currency-badge');
        if (badge) badge.textContent = `${state.baseCurrency} Base`;

        const incTransfers = document.getElementById('acct-include-transfers')?.checked ?? true;
        const allEntities = buildConsolidatedEntities(incTransfers);

        // Top KPIs
        const totalOut = allEntities.reduce((s, e) => s + e.spent, 0);
        const totalIn = allEntities.reduce((s, e) => s + e.received, 0);
        const vendorsCnt = allEntities.filter(e => e.spent > 0).length;
        const payersCnt = allEntities.filter(e => e.received > 0).length;
        const withNotesCnt = allEntities.filter(e => e.hasNotes).length;
        const recurringCnt = allEntities.filter(e => e.isRecurring).length;
        const multiAliasCnt = allEntities.filter(e => e.allAliases.length > 1).length;
        const topSpender = [...allEntities].sort((a, b) => b.spent - a.spent)[0];

        const setEl = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
        setEl('acct-summary-pill', `${allEntities.length} entities resolved`);
        setEl('acct-kpi-total', String(allEntities.length));
        setEl('acct-kpi-merged', `${multiAliasCnt} consolidated multi-alias`);
        setEl('acct-kpi-vendors', String(vendorsCnt));
        setEl('acct-kpi-outflow', `Total paid: ${fmtMoney(totalOut)}`);
        setEl('acct-kpi-payers', String(payersCnt));
        setEl('acct-kpi-inflow', `Total received: ${fmtMoney(totalIn)}`);
        setEl('acct-kpi-top-name', topSpender && topSpender.spent > 0 ? topSpender.name : '—');
        setEl('acct-kpi-top-val', topSpender && topSpender.spent > 0 ? fmtMoney(topSpender.spent) : fmtMoney(0));
        setEl('acct-kpi-notes', String(withNotesCnt));
        setEl('acct-kpi-recurring', `${recurringCnt} recurring account${recurringCnt === 1 ? '' : 's'}`);

        // Filters & Sort
        const q = (document.getElementById('acct-search')?.value || '').trim().toLowerCase();
        const roleFilter = document.getElementById('acct-role-filter')?.value || 'all';
        const flagFilter = document.getElementById('acct-flag-filter')?.value || 'all';
        const sortBy = document.getElementById('acct-sort')?.value || 'volume';
        const cutoff90 = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);

        let filtered = allEntities.filter(e => {
            if (roleFilter !== 'all' && e.role !== roleFilter) return false;
            if (flagFilter === 'notes' && !e.hasNotes) return false;
            if (flagFilter === 'recurring' && !e.isRecurring) return false;
            if (flagFilter === 'active90' && (!e.lastDate || e.lastDate < cutoff90)) return false;
            if (flagFilter === 'vip' && e.status !== 'vip') return false;
            if (flagFilter === 'watch' && e.status !== 'watch') return false;
            if (q) {
                const hay = `${e.name} ${e.refNumber} ${e.contact} ${e.notes} ${e.allAliases.join(' ')} ${e.tags.join(' ')} ${e.notesLog.map(n => n.text).join(' ')}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });

        filtered.sort((a, b) => {
            if (sortBy === 'spent') return b.spent - a.spent;
            if (sortBy === 'received') return b.received - a.received;
            if (sortBy === 'net') return a.net - b.net;
            if (sortBy === 'count') return b.count - a.count;
            if (sortBy === 'recent') return (b.lastDate || '').localeCompare(a.lastDate || '');
            if (sortBy === 'name') return a.name.localeCompare(b.name);
            return b.volume - a.volume;
        });

        setEl('acct-list-count', `${filtered.length} shown`);

        // Ensure valid selection
        if (selectedEntityKey && !allEntities.some(e => e.key === selectedEntityKey)) {
            selectedEntityKey = null;
        }
        if (!selectedEntityKey && filtered.length) {
            selectedEntityKey = filtered[0].key;
        }

        // Render left directory
        const dirEl = document.getElementById('acct-directory-list');
        if (dirEl) {
            if (!filtered.length) {
                dirEl.innerHTML = `<div class="p-6 text-center text-xs text-slate-500">No entities match. Upload bank statements in Finance Hub or click <button type="button" onclick="window.finOpenEntityModal()" class="text-amber-300 underline">+ New Entity</button>.</div>`;
            } else {
                dirEl.innerHTML = filtered.map(e => {
                    const rm = ENTITY_ROLE_META[e.role] || ENTITY_ROLE_META.other;
                    const active = e.key === selectedEntityKey;
                    const displayAmt = e.spent > 0 && e.received > 0 ? e.net : (e.received > 0 ? e.received : -e.spent);
                    return `<button type="button" onclick="window.finSelectEntity('${esc(e.key)}')" class="acct-row ${active ? 'active' : ''} w-full text-left p-2.5 rounded-xl flex items-center justify-between gap-2">
                        <div class="flex items-center gap-2.5 min-w-0">
                            <div class="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 text-xs" style="background:${rm.color}1f;color:${rm.color};border:1px solid ${rm.color}44">
                                <i class="fas ${rm.icon}"></i>
                            </div>
                            <div class="min-w-0">
                                <div class="text-xs font-bold text-white truncate flex items-center gap-1.5">
                                    <span>${esc(e.name)}</span>
                                    ${e.status === 'vip' ? '<i class="fas fa-star text-amber-400 text-[9px]" title="VIP"></i>' : ''}
                                    ${e.status === 'watch' ? '<i class="fas fa-flag text-rose-400 text-[9px]" title="Watch"></i>' : ''}
                                    ${e.hasNotes ? '<i class="fas fa-sticky-note text-sky-400 text-[9px]" title="Has notes"></i>' : ''}
                                </div>
                                <div class="text-[10px] text-slate-400 truncate">
                                    ${e.count} tx${e.isRecurring ? ' • Recurring' : ''}${e.lastDate ? ` • ${esc(e.lastDate)}` : ''}
                                </div>
                            </div>
                        </div>
                        <div class="text-right flex-shrink-0">
                            <div class="fin-num text-xs font-bold ${displayAmt > 0 ? 'text-emerald-400' : (displayAmt < 0 ? 'text-rose-400' : 'text-slate-400')}">${fmtMoney(displayAmt, null, true)}</div>
                            <div class="text-[9px] text-slate-500 uppercase">${esc(rm.label)}</div>
                        </div>
                    </button>`;
                }).join('');
            }
        }

        // Render right dossier
        const selected = allEntities.find(e => e.key === selectedEntityKey) || null;
        await renderEntityDossier(selected, allEntities);
    };

    window.finSelectEntity = function (key) {
        selectedEntityKey = key;
        window.finRenderAccountsTab();
    };

    async function renderEntityDossier(ent, allEntities) {
        const host = document.getElementById('acct-dossier');
        if (!host) return;
        if (!ent) {
            destroyChart('acct-chart-monthly');
            host.innerHTML = `<div class="py-16 text-center text-slate-400 space-y-2">
                <i class="fas fa-building text-3xl text-slate-600"></i>
                <div class="text-sm font-semibold text-slate-300">No entity selected</div>
                <div class="text-xs text-slate-500">Pick a company from the directory, upload bank statements, or create a manual entity account.</div>
            </div>`;
            return;
        }

        const rm = ENTITY_ROLE_META[ent.role] || ENTITY_ROLE_META.other;
        const sm = ENTITY_STATUS_META[ent.status] || ENTITY_STATUS_META.active;
        const bankList = Array.from(ent.bankAccounts);
        const catList = Array.from(ent.categories);
        const sortedLog = [...ent.notesLog].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

        host.innerHTML = `
            <!-- Dossier Header -->
            <div class="flex flex-col md:flex-row md:items-start justify-between gap-3 pb-4 border-b border-slate-700/70">
                <div class="flex items-start gap-3 min-w-0">
                    <div class="w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0 text-base" style="background:${rm.color}22;color:${rm.color};border:1px solid ${rm.color}55">
                        <i class="fas ${rm.icon}"></i>
                    </div>
                    <div class="min-w-0 space-y-1">
                        <div class="flex flex-wrap items-center gap-2">
                            <h3 class="text-lg font-bold text-white">${esc(ent.name)}</h3>
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold" style="background:${rm.color}22;color:${rm.color};border:1px solid ${rm.color}44">${esc(rm.label)}</span>
                            <span class="px-2 py-0.5 rounded-full text-[10px] border ${sm.cls}">${esc(sm.label)}</span>
                            ${ent.isRecurring ? '<span class="px-2 py-0.5 rounded-full text-[10px] bg-sky-500/15 text-sky-300 border border-sky-500/30">Recurring</span>' : ''}
                        </div>
                        <div class="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                            ${ent.refNumber ? `<span class="font-mono text-amber-300"><i class="fas fa-hashtag mr-1"></i>${esc(ent.refNumber)}</span>` : ''}
                            ${ent.contact ? `<span><i class="fas fa-address-card mr-1"></i>${esc(ent.contact)}</span>` : ''}
                            ${ent.website ? `<a href="${esc(ent.website)}" target="_blank" rel="noopener noreferrer" class="text-sky-400 hover:underline"><i class="fas fa-external-link-alt mr-1"></i>Billing Portal</a>` : ''}
                            ${ent.firstDate ? `<span><i class="far fa-calendar mr-1"></i>${esc(ent.firstDate)} → ${esc(ent.lastDate)}</span>` : ''}
                        </div>
                        ${ent.tags.length ? `<div class="flex flex-wrap gap-1 pt-0.5">${ent.tags.map(t => `<span class="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">#${esc(t)}</span>`).join('')}</div>` : ''}
                    </div>
                </div>
                <div class="flex flex-wrap items-center gap-2 flex-shrink-0">
                    <button type="button" onclick="window.finOpenEntityModal('${esc(ent.key)}')" class="px-3 py-1.5 rounded-lg fin-surface hover:bg-slate-700 text-xs text-sky-300 font-semibold"><i class="fas fa-pen mr-1"></i>Edit Profile</button>
                    <button type="button" onclick="window.finOpenMergeEntitiesModal('${esc(ent.key)}')" class="px-3 py-1.5 rounded-lg fin-surface hover:bg-slate-700 text-xs text-purple-300 font-semibold"><i class="fas fa-code-branch mr-1"></i>Merge</button>
                    ${ent.profile ? `<button type="button" onclick="window.finDeleteEntityProfile('${esc(ent.key)}')" class="px-2.5 py-1.5 rounded-lg fin-surface hover:bg-rose-500/20 text-xs text-rose-400" title="Clear custom profile"><i class="fas fa-trash"></i></button>` : ''}
                </div>
            </div>

            <!-- Accumulated KPIs -->
            <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div class="fin-surface rounded-xl p-3">
                    <div class="text-[10px] uppercase tracking-wider text-slate-400">Total Paid Out</div>
                    <div class="fin-num text-base font-bold text-rose-400">${fmtMoney(ent.spent)}</div>
                    <div class="text-[10px] text-slate-500">${ent.txs.filter(t => t.amount < 0).length} outflows</div>
                </div>
                <div class="fin-surface rounded-xl p-3">
                    <div class="text-[10px] uppercase tracking-wider text-slate-400">Total Received</div>
                    <div class="fin-num text-base font-bold text-emerald-400">${fmtMoney(ent.received)}</div>
                    <div class="text-[10px] text-slate-500">${ent.txs.filter(t => t.amount >= 0).length} inflows</div>
                </div>
                <div class="fin-surface rounded-xl p-3">
                    <div class="text-[10px] uppercase tracking-wider text-slate-400">Net Balance</div>
                    <div class="fin-num text-base font-bold ${ent.net >= 0 ? 'text-emerald-400' : 'text-white'}">${fmtMoney(ent.net, null, true)}</div>
                    <div class="text-[10px] text-slate-500">Avg tx: ${fmtMoney(ent.avg)}</div>
                </div>
                <div class="fin-surface rounded-xl p-3">
                    <div class="text-[10px] uppercase tracking-wider text-slate-400">Activity Span</div>
                    <div class="fin-num text-base font-bold text-sky-300">${ent.count} tx</div>
                    <div class="text-[10px] text-slate-500">${ent.months.size} active month${ent.months.size === 1 ? '' : 's'}</div>
                </div>
            </div>

            <!-- Monthly Chart + Linked Aliases / Bank Accounts -->
            <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div class="fin-surface rounded-xl p-4 lg:col-span-7 space-y-2">
                    <div class="flex items-center justify-between">
                        <h4 class="text-xs font-bold text-white uppercase tracking-wider">Monthly Activity with ${esc(ent.name)}</h4>
                        <span class="text-[10px] text-slate-400">${ent.months.size} mo</span>
                    </div>
                    <div class="fin-chart-box h-[170px]">
                        <canvas id="acct-chart-monthly"></canvas>
                    </div>
                </div>
                <div class="fin-surface rounded-xl p-4 lg:col-span-5 space-y-3 text-xs">
                    <div class="space-y-1.5">
                        <div class="flex items-center justify-between">
                            <span class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Consolidated Aliases (${ent.allAliases.length})</span>
                            <button type="button" onclick="window.finAddEntityAlias('${esc(ent.key)}')" class="text-[10px] text-sky-400 hover:text-sky-300 font-semibold">+ Add Alias</button>
                        </div>
                        <div class="flex flex-wrap gap-1">
                            ${ent.allAliases.length
                                ? ent.allAliases.map(a => `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px] font-mono">${esc(a)}${ent.manualAliases.includes(a) ? `<button type="button" onclick="window.finRemoveEntityAlias('${esc(ent.key)}', '${esc(a)}')" class="text-slate-500 hover:text-rose-400 ml-0.5" title="Split alias">×</button>` : ''}</span>`).join('')
                                : '<span class="text-[11px] text-slate-500">None yet</span>'}
                        </div>
                    </div>
                    <div class="space-y-1 pt-2 border-t border-slate-700/60">
                        <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Bank Accounts Used</div>
                        <div class="flex flex-wrap gap-1">${bankList.length ? bankList.map(b => `<span class="px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-300 text-[10px]">${esc(b)}</span>`).join('') : '<span class="text-[11px] text-slate-500">—</span>'}</div>
                    </div>
                    <div class="space-y-1 pt-2 border-t border-slate-700/60">
                        <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Categories</div>
                        <div class="flex flex-wrap gap-1">${catList.length ? catList.map(c => { const cm = getCategoryMeta(c); return `<span class="px-2 py-0.5 rounded-full text-[10px]" style="background:${cm.color}22;color:${cm.color}">${esc(c)}</span>`; }).join('') : '<span class="text-[11px] text-slate-500">—</span>'}</div>
                    </div>
                </div>
            </div>

            <!-- Account Notes & Dated Activity Log -->
            <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div class="fin-surface rounded-xl p-4 lg:col-span-6 space-y-2">
                    <div class="flex items-center justify-between">
                        <h4 class="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-1.5"><i class="fas fa-sticky-note text-amber-300"></i> Pinned Account Note</h4>
                        <span id="acct-note-saved-badge" class="text-[10px] text-emerald-400 hidden">Saved ✓</span>
                    </div>
                    <textarea id="acct-pinned-note" rows="4" placeholder="Contract terms, billing cycle, renewal reminders, support PIN, dispute notes..." class="fin-input w-full px-3 py-2 text-xs resize-y">${esc(ent.notes)}</textarea>
                    <div class="flex items-center justify-between">
                        <span class="text-[10px] text-slate-500">Persisted with your finance backup &amp; portal state</span>
                        <button type="button" onclick="window.finSaveEntityPinnedNote('${esc(ent.key)}')" class="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold">Save Note</button>
                    </div>
                </div>

                <div class="fin-surface rounded-xl p-4 lg:col-span-6 space-y-2.5">
                    <h4 class="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-1.5"><i class="fas fa-history text-sky-400"></i> Activity &amp; Notes Log (${sortedLog.length})</h4>
                    <form onsubmit="window.finAddEntityLogNote(event, '${esc(ent.key)}')" class="flex gap-2">
                        <input type="text" id="acct-log-input" placeholder="Add dated note (e.g. Called billing, waived $15 fee)..." class="fin-input flex-1 px-2.5 py-1.5 text-xs" />
                        <button type="submit" class="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold flex-shrink-0">+ Log</button>
                    </form>
                    <div class="space-y-1.5 max-h-[155px] overflow-y-auto pr-1">
                        ${sortedLog.length
                            ? sortedLog.map(item => `<div class="p-2 rounded-lg bg-slate-900/60 border border-slate-700/50 flex items-start justify-between gap-2 text-xs">
                                <div class="min-w-0">
                                    <div class="text-slate-200 break-words">${esc(item.text)}</div>
                                    <div class="text-[10px] font-mono text-slate-500 mt-0.5">${esc((item.createdAt || '').slice(0, 16).replace('T', ' '))}</div>
                                </div>
                                <button type="button" onclick="window.finDeleteEntityLogNote('${esc(ent.key)}', '${esc(item.id)}')" class="text-slate-500 hover:text-rose-400 text-[10px] flex-shrink-0"><i class="fas fa-times"></i></button>
                            </div>`).join('')
                            : '<div class="text-[11px] text-slate-500 py-3 text-center">No dated log entries yet.</div>'}
                    </div>
                </div>
            </div>

            <!-- Consolidated Transactions Ledger -->
            <div class="space-y-2.5">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <h4 class="text-xs font-bold text-white uppercase tracking-wider">Consolidated Transactions (${ent.txs.length})</h4>
                    <span class="text-[11px] text-slate-400">New statement uploads matching this entity accumulate here automatically.</span>
                </div>
                ${ent.txs.length === 0
                    ? '<div class="p-6 rounded-xl fin-surface text-center text-xs text-slate-500">No transactions recorded for this entity yet.</div>'
                    : `<div class="overflow-x-auto max-h-[340px] overflow-y-auto border border-slate-700/60 rounded-xl">
                        <table class="w-full text-xs">
                            <thead class="bg-slate-900/85 text-[10px] uppercase tracking-wider text-slate-400 sticky top-0">
                                <tr>
                                    <th class="text-left p-2.5">Date</th>
                                    <th class="text-left p-2.5">Bank Description</th>
                                    <th class="text-left p-2.5">Account / Source</th>
                                    <th class="text-left p-2.5">Category</th>
                                    <th class="text-right p-2.5">Amount</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-slate-800/70">
                                ${ent.txs.map(t => {
                                    const acc = getAccountById(t.accountId);
                                    const cm = getCategoryMeta(t.category);
                                    return `<tr class="hover:bg-slate-800/40 cursor-pointer" onclick="window.finOpenTxModal('${esc(t.id)}')">
                                        <td class="p-2.5 font-mono text-[11px] text-slate-300 whitespace-nowrap">${esc(t.date)}</td>
                                        <td class="p-2.5"><div class="text-white font-semibold">${esc(t.merchant)}</div><div class="text-[10px] text-slate-500 truncate max-w-[260px]">${esc(t.originalDescription)}</div></td>
                                        <td class="p-2.5 text-[11px] text-slate-400 whitespace-nowrap">${esc(acc ? acc.name : '—')}<div class="text-[9px] text-slate-600">${esc(t.sourceFile || '')}</div></td>
                                        <td class="p-2.5 whitespace-nowrap"><span class="px-2 py-0.5 rounded-full text-[10px]" style="background:${cm.color}22;color:${cm.color}">${esc(t.category)}</span></td>
                                        <td class="p-2.5 text-right fin-num font-bold whitespace-nowrap ${t.type === 'transfer' ? 'text-slate-400' : (t.amount < 0 ? 'text-rose-400' : 'text-emerald-400')}">${fmtMoney(t.amount, t.currency, true)}</td>
                                    </tr>`;
                                }).join('')}
                            </tbody>
                        </table>
                    </div>`}
            </div>`;

        // Render Entity Monthly Chart
        const ChartLib = await ensureChartJs();
        if (!ChartLib) return;
        destroyChart('acct-chart-monthly');
        const cv = document.getElementById('acct-chart-monthly');
        if (cv) {
            const months = Object.keys(ent.monthly).sort();
            charts['acct-chart-monthly'] = new ChartLib(cv, {
                type: 'bar',
                data: {
                    labels: months.length ? months.map(fmtMonthLabel) : ['No Data'],
                    datasets: [
                        { label: 'Paid Out', data: months.length ? months.map(m => round2(ent.monthly[m].out)) : [0], backgroundColor: 'rgba(244,63,94,0.75)', borderRadius: 4 },
                        { label: 'Received', data: months.length ? months.map(m => round2(ent.monthly[m].in)) : [0], backgroundColor: 'rgba(16,185,129,0.75)', borderRadius: 4 },
                    ],
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    scales: {
                        x: { grid: { display: false } },
                        y: { grid: { color: 'rgba(255,255,255,0.06)' }, ticks: { callback: v => fmtCompact(v) } },
                    },
                    plugins: {
                        legend: { position: 'top', labels: { boxWidth: 10, font: { size: 10 } } },
                        tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${fmtMoney(ctx.parsed.y)}` } },
                    },
                },
            });
        }
    }

    window.finSaveEntityPinnedNote = function (key) {
        const list = buildConsolidatedEntities(true);
        const rec = list.find(e => e.key === key);
        const prof = ensureEntityProfile(key, rec);
        prof.notes = document.getElementById('acct-pinned-note')?.value || '';
        prof.updatedAt = new Date().toISOString();
        saveState();
        const badge = document.getElementById('acct-note-saved-badge');
        if (badge) { badge.classList.remove('hidden'); setTimeout(() => badge.classList.add('hidden'), 1800); }
        toast(`Saved note for ${prof.name}.`);
        window.finRenderAccountsTab();
    };

    window.finAddEntityLogNote = function (e, key) {
        e.preventDefault();
        const input = document.getElementById('acct-log-input');
        const text = (input?.value || '').trim();
        if (!text) return;
        const list = buildConsolidatedEntities(true);
        const rec = list.find(x => x.key === key);
        const prof = ensureEntityProfile(key, rec);
        if (!Array.isArray(prof.notesLog)) prof.notesLog = [];
        prof.notesLog.unshift({ id: uid('note'), createdAt: new Date().toISOString(), text });
        prof.updatedAt = new Date().toISOString();
        saveState();
        window.finRenderAccountsTab();
        toast(`Added log entry for ${prof.name}.`);
    };

    window.finDeleteEntityLogNote = function (key, noteId) {
        const prof = state.entities && state.entities[key];
        if (!prof || !Array.isArray(prof.notesLog)) return;
        prof.notesLog = prof.notesLog.filter(n => n.id !== noteId);
        prof.updatedAt = new Date().toISOString();
        saveState();
        window.finRenderAccountsTab();
    };

    window.finAddEntityAlias = function (key) {
        const alias = prompt('Enter an alias / merchant keyword to auto-consolidate into this entity (e.g. "AMZN MKTP" or "Whole Foods Market"):');
        if (!alias || !alias.trim()) return;
        const list = buildConsolidatedEntities(true);
        const rec = list.find(x => x.key === key);
        const prof = ensureEntityProfile(key, rec);
        prof.aliases = Array.from(new Set([...(prof.aliases || []), alias.trim()]));
        prof.updatedAt = new Date().toISOString();
        saveState();
        window.finRenderAccountsTab();
        toast(`Added alias "${alias.trim()}" to ${prof.name}.`);
    };

    window.finRemoveEntityAlias = function (key, alias) {
        const prof = state.entities && state.entities[key];
        if (!prof) return;
        prof.aliases = (prof.aliases || []).filter(a => a !== alias);
        prof.updatedAt = new Date().toISOString();
        saveState();
        window.finRenderAccountsTab();
    };

    window.finOpenEntityModal = function (key) {
        const list = buildConsolidatedEntities(true);
        const rec = key ? list.find(e => e.key === key) : null;
        document.getElementById('fin-entity-modal-title').textContent = rec ? `Edit Entity: ${rec.name}` : 'New Entity Account';
        document.getElementById('fin-ent-key').value = rec ? rec.key : '';
        document.getElementById('fin-ent-name').value = rec ? rec.name : '';
        document.getElementById('fin-ent-role').value = rec ? rec.role : 'vendor';
        document.getElementById('fin-ent-ref').value = rec ? rec.refNumber : '';
        document.getElementById('fin-ent-status').value = rec ? rec.status : 'active';
        document.getElementById('fin-ent-contact').value = rec ? rec.contact : '';
        document.getElementById('fin-ent-website').value = rec ? rec.website : '';
        document.getElementById('fin-ent-aliases').value = rec ? rec.allAliases.join(', ') : '';
        document.getElementById('fin-ent-tags').value = rec ? rec.tags.join(', ') : '';
        document.getElementById('fin-ent-notes').value = rec ? rec.notes : '';
        document.getElementById('fin-entity-modal').classList.remove('hidden');
    };

    window.finSaveEntityForm = function (e) {
        e.preventDefault();
        const existingKey = document.getElementById('fin-ent-key').value.trim();
        const name = document.getElementById('fin-ent-name').value.trim();
        const key = existingKey || slugifyEntityKey(name);
        if (!state.entities || typeof state.entities !== 'object') state.entities = {};
        const prev = state.entities[key] || {};
        const aliases = document.getElementById('fin-ent-aliases').value.split(',').map(s => s.trim()).filter(Boolean);
        const tags = document.getElementById('fin-ent-tags').value.split(',').map(s => s.trim().toLowerCase().replace(/^#/, '')).filter(Boolean);
        state.entities[key] = Object.assign({}, prev, {
            name,
            role: document.getElementById('fin-ent-role').value,
            refNumber: document.getElementById('fin-ent-ref').value.trim(),
            status: document.getElementById('fin-ent-status').value,
            contact: document.getElementById('fin-ent-contact').value.trim(),
            website: document.getElementById('fin-ent-website').value.trim(),
            aliases: Array.from(new Set(aliases)),
            tags: Array.from(new Set(tags)),
            notes: document.getElementById('fin-ent-notes').value,
            notesLog: Array.isArray(prev.notesLog) ? prev.notesLog : [],
            updatedAt: new Date().toISOString(),
        });
        selectedEntityKey = key;
        window.finCloseModal('fin-entity-modal');
        saveState();
        window.finRenderAccountsTab();
        toast(`Saved entity account "${name}".`);
    };

    window.finDeleteEntityProfile = function (key) {
        const prof = state.entities && state.entities[key];
        if (!prof) return;
        if (!confirm(`Remove custom profile, aliases, and notes for "${prof.name}"? (Transactions are NOT deleted.)`)) return;
        delete state.entities[key];
        saveState();
        window.finRenderAccountsTab();
        toast('Cleared entity profile.');
    };

    window.finOpenMergeEntitiesModal = function (preselectTargetKey) {
        const entities = buildConsolidatedEntities(true).sort((a, b) => a.name.localeCompare(b.name));
        if (entities.length < 2) {
            toast('Need at least 2 entities to merge.', 'warn');
            return;
        }
        const opts = entities.map(e => `<option value="${esc(e.key)}">${esc(e.name)} (${e.count} tx)</option>`).join('');
        const tSel = document.getElementById('fin-merge-target');
        const sSel = document.getElementById('fin-merge-source');
        if (tSel && sSel) {
            tSel.innerHTML = opts;
            sSel.innerHTML = opts;
            if (preselectTargetKey) tSel.value = preselectTargetKey;
            if (sSel.value === tSel.value) {
                const other = entities.find(e => e.key !== tSel.value);
                if (other) sSel.value = other.key;
            }
        }
        document.getElementById('fin-merge-modal').classList.remove('hidden');
    };

    window.finExecuteEntityMerge = function (e) {
        e.preventDefault();
        const targetKey = document.getElementById('fin-merge-target').value;
        const sourceKey = document.getElementById('fin-merge-source').value;
        if (!targetKey || !sourceKey || targetKey === sourceKey) {
            toast('Choose two different entities to merge.', 'warn');
            return;
        }
        const list = buildConsolidatedEntities(true);
        const tRec = list.find(x => x.key === targetKey);
        const sRec = list.find(x => x.key === sourceKey);
        if (!tRec || !sRec) return;

        const targetProf = ensureEntityProfile(targetKey, tRec);
        const mergedAliases = new Set([
            ...(targetProf.aliases || []),
            ...Array.from(tRec.rawAliases || []),
            sRec.name,
            ...(sRec.allAliases || []),
        ]);
        targetProf.aliases = Array.from(mergedAliases).filter(Boolean);
        targetProf.tags = Array.from(new Set([...(targetProf.tags || []), ...(sRec.tags || [])]));
        if (sRec.notes && sRec.notes.trim()) {
            targetProf.notes = targetProf.notes
                ? `${targetProf.notes}\n\n[Merged from ${sRec.name}]\n${sRec.notes}`
                : `[Merged from ${sRec.name}]\n${sRec.notes}`;
        }
        if (sRec.notesLog && sRec.notesLog.length) {
            targetProf.notesLog = [...(targetProf.notesLog || []), ...sRec.notesLog];
        }
        if (!targetProf.refNumber && sRec.refNumber) targetProf.refNumber = sRec.refNumber;
        if (!targetProf.contact && sRec.contact) targetProf.contact = sRec.contact;
        if (!targetProf.website && sRec.website) targetProf.website = sRec.website;
        targetProf.updatedAt = new Date().toISOString();

        // Remove source entity profile so it doesn't show up standalone anymore
        if (state.entities && state.entities[sourceKey]) delete state.entities[sourceKey];

        selectedEntityKey = targetKey;
        window.finCloseModal('fin-merge-modal');
        saveState();
        window.finRenderAccountsTab();
        toast(`Merged "${sRec.name}" into "${targetProf.name}" — all past & future transactions consolidated!`);
    };

    window.finExportEntitiesCsv = function () {
        const list = buildConsolidatedEntities(true);
        const header = ['Entity', 'Relationship', 'Status', 'Ref / Account #', 'Contact', 'Website', 'Transactions', 'Total Paid Out', 'Total Received', 'Net Balance', 'First Date', 'Last Date', 'Aliases', 'Notes'];
        const rows = list.map(e => [
            e.name, e.role, e.status, e.refNumber, e.contact, e.website,
            e.count, round2(e.spent), round2(e.received), round2(e.net),
            e.firstDate, e.lastDate, e.allAliases.join('; '), e.notes.replace(/\r?\n/g, ' | '),
        ]);
        const csv = [header, ...rows].map(r => r.map(csvCell).join(',')).join('\n');
        downloadBlob(csv, `accounts_entities_${todayISO()}.csv`, 'text/csv;charset=utf-8');
        toast(`Exported ${list.length} entity account(s) to CSV.`);
    };

    window.__onFinanceTabShown = function () {
        bindDropzone();
        renderAllFinance();
    };

    window.__onAccountsTabShown = function () {
        updateNavBadges();
        window.finRenderAccountsTab();
    };

    window.__onNetWorthTabShown = function () {
        updateNavBadges();
        renderNetWorthTab();
    };

    // Integration hooks for Portal's Full State Export/Import
    window.__getPortalFinanceState = function () {
        return JSON.parse(JSON.stringify(state));
    };
    window.__setPortalFinanceState = function (incoming) {
        if (!incoming || typeof incoming !== 'object') return;
        state = Object.assign(createEmptyState(), incoming, { fxRates: Object.assign({}, DEFAULT_FX_TO_USD, incoming.fxRates || {}) });
        saveState();
        renderAllFinance();
        renderNetWorthTab();
    };

    // Initialize badges once DOM is ready
    document.addEventListener('DOMContentLoaded', () => {
        setTimeout(() => { updateNavBadges(); bindDropzone(); }, 400);
    });
})();
