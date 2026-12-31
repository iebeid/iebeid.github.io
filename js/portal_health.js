/**
 * Executive Personal Portal — Private Health & Medical Records Engine
 *
 * 100% client-side, zero cloud upload. Stored in localStorage (`portal_health_state_v1`).
 * - Parses MyChart / Epic C-CDA XML, FHIR R4 JSON Bundles, ZIP archives (lazy JSZip),
 *   health CSVs (Omron/Apple/Withings/generic), PDF lab reports (lazy PDF.js),
 *   and prescription photos via local browser OCR (lazy Tesseract.js).
 * - Tracks Blood Pressure fluctuation (with AHA clinical zones), Weight & BMI, Heart Rate,
 *   Glucose, SpO2, Temperature, Sleep, Steps, Custom Metrics, Labs, Conditions, Allergies,
 *   Immunizations, Prescriptions/Refills, and Doctor Visits / Care Notes.
 */

(function () {
    'use strict';

    const STORAGE_KEY = 'portal_health_state_v1';
    const CHART_CDN = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js';
    const PDFJS_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
    const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    const JSZIP_CDN = 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js';
    const TESSERACT_CDN = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';

    const VITAL_META = {
        bp: { label: 'Blood Pressure', unit: 'mmHg', color: '#f43f5e', icon: 'fa-heartbeat' },
        weight: { label: 'Weight', unit: 'lb', color: '#10b981', icon: 'fa-weight' },
        pulse: { label: 'Heart Rate', unit: 'bpm', color: '#38bdf8', icon: 'fa-wave-square' },
        glucose: { label: 'Blood Glucose', unit: 'mg/dL', color: '#f59e0b', icon: 'fa-tint' },
        spo2: { label: 'SpO2', unit: '%', color: '#2dd4bf', icon: 'fa-lungs' },
        temp: { label: 'Temperature', unit: '°F', color: '#fb923c', icon: 'fa-thermometer-half' },
        sleep: { label: 'Sleep', unit: 'hrs', color: '#818cf8', icon: 'fa-moon' },
        steps: { label: 'Steps', unit: 'steps', color: '#34d399', icon: 'fa-walking' },
        custom: { label: 'Custom', unit: '', color: '#a855f7', icon: 'fa-ruler' },
    };

    const LOINC_TO_VITAL = {
        '8480-6': 'sys',
        '8462-4': 'dia',
        '8867-4': 'pulse',
        '29463-7': 'weight',
        '3141-9': 'weight',
        '8302-2': 'height',
        '8310-5': 'temp',
        '2708-6': 'spo2',
        '59408-5': 'spo2',
        '2339-0': 'glucose',
        '1558-6': 'glucose',
    };

    function createEmptyState() {
        return {
            version: 1,
            profile: {
                weightUnit: 'lb',
                heightInches: null,
                goalWeight: null,
                goalSys: 120,
                goalDia: 80,
                dob: '',
            },
            vitals: [],
            labs: [],
            meds: [],
            conditions: [],
            allergies: [],
            immunizations: [],
            visits: [],
            documents: [],
            updatedAt: new Date().toISOString(),
        };
    }

    let state = loadState();
    let activeSubtab = 'overview';
    const charts = {};
    const libPromises = {};

    function loadState() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return createEmptyState();
            const p = JSON.parse(raw);
            return Object.assign(createEmptyState(), p || {}, {
                profile: Object.assign(createEmptyState().profile, (p && p.profile) || {}),
                vitals: Array.isArray(p.vitals) ? p.vitals : [],
                labs: Array.isArray(p.labs) ? p.labs : [],
                meds: Array.isArray(p.meds) ? p.meds : [],
                conditions: Array.isArray(p.conditions) ? p.conditions : [],
                allergies: Array.isArray(p.allergies) ? p.allergies : [],
                immunizations: Array.isArray(p.immunizations) ? p.immunizations : [],
                visits: Array.isArray(p.visits) ? p.visits : [],
                documents: Array.isArray(p.documents) ? p.documents : [],
            });
        } catch (e) {
            return createEmptyState();
        }
    }

    function saveState() {
        state.updatedAt = new Date().toISOString();
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        } catch (e) {
            toast('Health storage quota reached! Export a backup and clear old scanned text/images.', 'error');
        }
        updateBadges();
    }

    function uid(prefix) { return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`; }
    function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
    function toast(msg, level) { if (typeof window.showPortalToast === 'function') window.showPortalToast(msg, level || 'info'); else console.log(`[Health:${level || 'info'}] ${msg}`); }
    function todayISO() { return new Date().toISOString().slice(0, 10); }
    function nowLocalDT() { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); }

    function loadScript(src) {
        if (libPromises[src]) return libPromises[src];
        libPromises[src] = new Promise((resolve, reject) => {
            const ex = document.querySelector(`script[src="${src}"]`);
            if (ex && ex.getAttribute('data-loaded') === '1') return resolve(true);
            const s = document.createElement('script');
            s.src = src; s.async = true;
            s.onload = () => { s.setAttribute('data-loaded', '1'); resolve(true); };
            s.onerror = () => { delete libPromises[src]; reject(new Error(`Failed to load ${src}`)); };
            document.head.appendChild(s);
        });
        return libPromises[src];
    }

    async function ensureChartJs() {
        if (window.Chart) return window.Chart;
        try { await loadScript(CHART_CDN); return window.Chart || null; } catch (e) { return null; }
    }
    async function ensurePdfJs() {
        if (window.pdfjsLib) return window.pdfjsLib;
        await loadScript(PDFJS_CDN);
        if (window.pdfjsLib) window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
        return window.pdfjsLib;
    }
    async function ensureJsZip() {
        if (window.JSZip) return window.JSZip;
        await loadScript(JSZIP_CDN);
        return window.JSZip;
    }
    async function ensureTesseract() {
        if (window.Tesseract) return window.Tesseract;
        await loadScript(TESSERACT_CDN);
        return window.Tesseract;
    }
    function destroyChart(id) { if (charts[id]) { try { charts[id].destroy(); } catch (e) { } delete charts[id]; } }

    // -------------------------------------------------------------------------
    // 1. CLINICAL CLASSIFIERS & UNIT CONVERSIONS
    // -------------------------------------------------------------------------
    function classifyBP(sys, dia) {
        const s = Number(sys), d = Number(dia);
        if (!s || !d) return { key: 'unknown', label: '—', color: '#6b7280' };
        if (s > 180 || d > 120) return { key: 'crisis', label: 'Crisis', color: '#be123c' };
        if (s >= 140 || d >= 90) return { key: 'stage2', label: 'Stage 2 HTN', color: '#f43f5e' };
        if ((s >= 130 && s <= 139) || (d >= 80 && d <= 89)) return { key: 'stage1', label: 'Stage 1 HTN', color: '#fb923c' };
        if (s >= 120 && s <= 129 && d < 80) return { key: 'elevated', label: 'Elevated', color: '#f59e0b' };
        return { key: 'normal', label: 'Normal', color: '#10b981' };
    }

    function toPreferredWeight(val, unit) {
        const n = Number(val);
        if (!Number.isFinite(n)) return null;
        const from = String(unit || 'lb').toLowerCase();
        const to = state.profile.weightUnit || 'lb';
        let lb = n;
        if (from.includes('kg')) lb = n * 2.20462262;
        else if (from.includes('g') && !from.includes('kg')) lb = n / 453.59237;
        return to === 'kg' ? Math.round((lb / 2.20462262) * 10) / 10 : Math.round(lb * 10) / 10;
    }

    function computeBMI(weightVal, weightUnit) {
        const hIn = Number(state.profile.heightInches);
        if (!hIn || hIn <= 0) return null;
        const lb = String(weightUnit || 'lb').toLowerCase().includes('kg') ? Number(weightVal) * 2.20462262 : Number(weightVal);
        if (!lb || lb <= 0) return null;
        const bmi = (lb / (hIn * hIn)) * 703;
        let label = 'Normal';
        if (bmi < 18.5) label = 'Underweight';
        else if (bmi >= 30) label = 'Obese';
        else if (bmi >= 25) label = 'Overweight';
        return { bmi: Math.round(bmi * 10) / 10, label };
    }

    function parseCcdaDate(raw) {
        const s = String(raw || '').trim();
        let m = s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?/);
        if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4] || '09'}:${m[5] || '00'}`;
        m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}))?/);
        if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4] || '09:00'}`;
        const d = new Date(s);
        if (!isNaN(d.getTime())) return d.toISOString().slice(0, 16);
        return nowLocalDT();
    }

    function getPeriodCutoff() {
        const p = document.getElementById('hl-period-filter')?.value || '365d';
        if (p === 'all') return '';
        const days = p === '30d' ? 30 : (p === '90d' ? 90 : (p === '180d' ? 180 : 365));
        return new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
    }

    function getFilteredVitals() {
        const cut = getPeriodCutoff();
        return state.vitals.filter(v => !cut || (v.date || '').slice(0, 10) >= cut).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    }

    // -------------------------------------------------------------------------
    // 2. MEDICAL RECORD PARSERS (MyChart C-CDA XML, FHIR JSON, ZIP, CSV, PDF, OCR)
    // -------------------------------------------------------------------------
    function parseCcdaXml(xmlText, fileName) {
        const parser = new DOMParser();
        const doc = parser.parseFromString(xmlText, 'application/xml');
        if (doc.querySelector('parsererror')) throw new Error('Invalid XML / C-CDA file.');

        const summary = { vitals: 0, labs: 0, meds: 0, conditions: 0, allergies: 0, immunizations: 0 };
        const bpBuckets = {}; // timestamp -> { sys, dia, pulse }

        const getSectionsByLoinc = (loinc) => Array.from(doc.getElementsByTagName('section')).filter(sec => {
            const code = sec.getElementsByTagName('code')[0];
            return code && code.getAttribute('code') === loinc;
        });

        const getObsName = (obs) => {
            const c = obs.getElementsByTagName('code')[0];
            if (!c) return 'Observation';
            const ot = c.getElementsByTagName('originalText')[0];
            return c.getAttribute('displayName') || (ot && ot.textContent.trim()) || c.getAttribute('code') || 'Observation';
        };

        // 1. Vitals Section (8716-3)
        getSectionsByLoinc('8716-3').forEach(sec => {
            Array.from(sec.getElementsByTagName('observation')).forEach(obs => {
                const c = obs.getElementsByTagName('code')[0];
                const v = obs.getElementsByTagName('value')[0];
                const t = obs.getElementsByTagName('effectiveTime')[0];
                if (!c || !v) return;
                const code = c.getAttribute('code') || '';
                const valNum = parseFloat(v.getAttribute('value'));
                if (!Number.isFinite(valNum)) return;
                const unit = v.getAttribute('unit') || '';
                const dt = parseCcdaDate((t && t.getAttribute('value')) || '');
                const kind = LOINC_TO_VITAL[code];

                if (kind === 'sys' || kind === 'dia') {
                    if (!bpBuckets[dt]) bpBuckets[dt] = { sys: null, dia: null };
                    bpBuckets[dt][kind] = Math.round(valNum);
                } else if (kind === 'height') {
                    let inches = valNum;
                    if (/cm/i.test(unit)) inches = valNum / 2.54;
                    else if (/^m$/i.test(unit)) inches = valNum * 39.3701;
                    if (!state.profile.heightInches && inches > 36 && inches < 96) {
                        state.profile.heightInches = Math.round(inches * 10) / 10;
                    }
                } else if (kind === 'weight') {
                    addVitalDedup({ type: 'weight', date: dt, value: Math.round(valNum * 10) / 10, unit: /kg/i.test(unit) ? 'kg' : 'lb', context: 'MyChart Import', source: fileName });
                    summary.vitals++;
                } else if (kind === 'pulse' || kind === 'spo2' || kind === 'temp' || kind === 'glucose') {
                    addVitalDedup({ type: kind, date: dt, value: Math.round(valNum * 10) / 10, unit: unit || VITAL_META[kind].unit, context: 'MyChart Import', source: fileName });
                    summary.vitals++;
                }
            });
        });

        Object.entries(bpBuckets).forEach(([dt, b]) => {
            if (b.sys && b.dia) {
                addVitalDedup({ type: 'bp', date: dt, sys: b.sys, dia: b.dia, context: 'MyChart Import', source: fileName });
                summary.vitals++;
            }
        });

        // 2. Results / Labs Section (30954-2)
        getSectionsByLoinc('30954-2').forEach(sec => {
            Array.from(sec.getElementsByTagName('observation')).forEach(obs => {
                const v = obs.getElementsByTagName('value')[0];
                const t = obs.getElementsByTagName('effectiveTime')[0];
                const name = getObsName(obs);
                if (!v) return;
                const val = v.getAttribute('value') || (v.textContent || '').trim();
                if (!val) return;
                const unit = v.getAttribute('unit') || '';
                const dt = parseCcdaDate((t && t.getAttribute('value')) || '').slice(0, 10);
                const interpEl = obs.getElementsByTagName('interpretationCode')[0];
                const ic = (interpEl && interpEl.getAttribute('code') || '').toUpperCase();
                let flag = 'normal';
                if (ic === 'H' || ic === 'HH' || ic === '>') flag = 'high';
                else if (ic === 'L' || ic === 'LL' || ic === '<') flag = 'low';
                else if (ic === 'A' || ic === 'AA') flag = 'abnormal';
                let range = '';
                const refEl = obs.getElementsByTagName('referenceRange')[0];
                if (refEl) {
                    const txtEl = refEl.getElementsByTagName('text')[0];
                    const loEl = refEl.getElementsByTagName('low')[0];
                    const hiEl = refEl.getElementsByTagName('high')[0];
                    if (txtEl && txtEl.textContent.trim()) range = txtEl.textContent.trim();
                    else if (loEl || hiEl) range = `${loEl?.getAttribute('value') || ''} - ${hiEl?.getAttribute('value') || ''}`.trim();
                }
                if (addLabDedup({ date: dt, name, value: val, unit, range, flag, source: fileName })) summary.labs++;
            });
        });

        // 3. Medications (10160-0)
        getSectionsByLoinc('10160-0').forEach(sec => {
            Array.from(sec.getElementsByTagName('substanceAdministration')).forEach(sa => {
                const mm = sa.getElementsByTagName('manufacturedMaterial')[0];
                const code = mm && mm.getElementsByTagName('code')[0];
                const name = (code && (code.getAttribute('displayName') || code.getElementsByTagName('originalText')[0]?.textContent?.trim())) || '';
                if (!name) return;
                const doseEl = sa.getElementsByTagName('doseQuantity')[0];
                const dose = doseEl ? `${doseEl.getAttribute('value') || ''} ${doseEl.getAttribute('unit') || ''}`.trim() : '';
                const st = sa.getElementsByTagName('statusCode')[0]?.getAttribute('code') || 'active';
                const effLow = sa.getElementsByTagName('low')[0]?.getAttribute('value') || '';
                if (addMedDedup({ name, dose, frequency: '', status: /complete|abort/i.test(st) ? 'completed' : 'active', startDate: effLow ? parseCcdaDate(effLow).slice(0, 10) : '', notes: `Imported from ${fileName}` })) summary.meds++;
            });
        });

        // 4. Problems / Conditions (11450-4)
        getSectionsByLoinc('11450-4').forEach(sec => {
            Array.from(sec.getElementsByTagName('observation')).forEach(obs => {
                const v = obs.getElementsByTagName('value')[0];
                const name = (v && (v.getAttribute('displayName') || v.getElementsByTagName('originalText')[0]?.textContent?.trim())) || '';
                if (!name) return;
                const dt = obs.getElementsByTagName('low')[0]?.getAttribute('value') || '';
                if (addSimpleRecordDedup('conditions', { name, date: dt ? parseCcdaDate(dt).slice(0, 10) : '', detail: 'MyChart Problem List', source: fileName })) summary.conditions++;
            });
        });

        // 5. Allergies (48765-2)
        getSectionsByLoinc('48765-2').forEach(sec => {
            Array.from(sec.getElementsByTagName('observation')).forEach(obs => {
                const part = obs.getElementsByTagName('playingEntity')[0];
                const code = part && part.getElementsByTagName('code')[0];
                const name = (code && (code.getAttribute('displayName') || part.getElementsByTagName('name')[0]?.textContent?.trim())) || '';
                if (!name) return;
                if (addSimpleRecordDedup('allergies', { name, date: todayISO(), detail: 'MyChart Allergy List', source: fileName })) summary.allergies++;
            });
        });

        // 6. Immunizations (11369-6)
        getSectionsByLoinc('11369-6').forEach(sec => {
            Array.from(sec.getElementsByTagName('substanceAdministration')).forEach(sa => {
                const mm = sa.getElementsByTagName('manufacturedMaterial')[0];
                const code = mm && mm.getElementsByTagName('code')[0];
                const name = (code && (code.getAttribute('displayName') || code.getElementsByTagName('originalText')[0]?.textContent?.trim())) || '';
                if (!name) return;
                const t = sa.getElementsByTagName('effectiveTime')[0]?.getAttribute('value') || '';
                if (addSimpleRecordDedup('immunizations', { name, date: t ? parseCcdaDate(t).slice(0, 10) : '', detail: 'MyChart Immunization', source: fileName })) summary.immunizations++;
            });
        });

        state.documents.unshift({ id: uid('doc'), fileName, kind: 'MyChart C-CDA XML', date: todayISO(), summary: `${summary.vitals} vitals, ${summary.labs} labs, ${summary.meds} meds, ${summary.conditions} conditions, ${summary.allergies} allergies, ${summary.immunizations} vaccines`, text: '' });
        return summary;
    }

    function parseFhirJson(jsonText, fileName) {
        const obj = JSON.parse(jsonText);
        if (obj._format === 'portal_health_backup_v1' || obj._format === 'portal_health_encrypted_v1') {
            handleJsonRestoreText(jsonText);
            return { restoredBackup: true };
        }
        const entries = obj.resourceType === 'Bundle' && Array.isArray(obj.entry) ? obj.entry.map(e => e.resource).filter(Boolean) : (obj.resourceType ? [obj] : []);
        if (!entries.length) throw new Error('Not a recognized FHIR JSON Bundle or Health backup.');

        const summary = { vitals: 0, labs: 0, meds: 0, conditions: 0, allergies: 0, immunizations: 0 };
        entries.forEach(r => {
            const rt = r.resourceType;
            if (rt === 'Observation') {
                const dt = parseCcdaDate(r.effectiveDateTime || r.issued || '');
                const coding = (r.code && r.code.coding) || [];
                const display = (r.code && r.code.text) || (coding[0] && coding[0].display) || 'Observation';
                const loinc = coding.find(c => /loinc/i.test(c.system || ''))?.code || coding[0]?.code || '';

                // BP component observation (85354-9)
                if (Array.isArray(r.component) && r.component.length) {
                    let sys = null, dia = null;
                    r.component.forEach(comp => {
                        const cc = (comp.code?.coding || [])[0]?.code || '';
                        const val = comp.valueQuantity?.value;
                        if (cc === '8480-6') sys = Math.round(val);
                        if (cc === '8462-4') dia = Math.round(val);
                    });
                    if (sys && dia) {
                        addVitalDedup({ type: 'bp', date: dt, sys, dia, context: 'FHIR Import', source: fileName });
                        summary.vitals++;
                        return;
                    }
                }

                const kind = LOINC_TO_VITAL[loinc];
                const vq = r.valueQuantity;
                if (vq && Number.isFinite(vq.value) && (kind === 'weight' || kind === 'pulse' || kind === 'spo2' || kind === 'temp' || kind === 'glucose')) {
                    addVitalDedup({ type: kind, date: dt, value: Math.round(vq.value * 10) / 10, unit: vq.unit || VITAL_META[kind].unit, context: 'FHIR Import', source: fileName });
                    summary.vitals++;
                } else {
                    const val = vq ? String(vq.value) : (r.valueString || '');
                    if (!val) return;
                    const rr = r.referenceRange?.[0];
                    const range = rr?.text || (rr?.low || rr?.high ? `${rr.low?.value ?? ''} - ${rr.high?.value ?? ''}` : '');
                    const ic = (r.interpretation?.[0]?.coding?.[0]?.code || '').toUpperCase();
                    const flag = ic === 'H' || ic === 'HH' ? 'high' : (ic === 'L' || ic === 'LL' ? 'low' : (ic === 'A' ? 'abnormal' : 'normal'));
                    if (addLabDedup({ date: dt.slice(0, 10), name: display, value: val, unit: vq?.unit || '', range, flag, source: fileName })) summary.labs++;
                }
            } else if (rt === 'MedicationRequest' || rt === 'MedicationStatement') {
                const name = r.medicationCodeableConcept?.text || r.medicationCodeableConcept?.coding?.[0]?.display || 'Medication';
                const dose = r.dosageInstruction?.[0]?.text || r.dosage?.[0]?.text || '';
                if (addMedDedup({ name, dose, frequency: '', status: r.status === 'active' ? 'active' : 'completed', startDate: (r.authoredOn || '').slice(0, 10), notes: `FHIR Import (${fileName})` })) summary.meds++;
            } else if (rt === 'Condition') {
                const name = r.code?.text || r.code?.coding?.[0]?.display || 'Condition';
                if (addSimpleRecordDedup('conditions', { name, date: (r.onsetDateTime || r.recordedDate || '').slice(0, 10), detail: r.clinicalStatus?.coding?.[0]?.code || 'active', source: fileName })) summary.conditions++;
            } else if (rt === 'AllergyIntolerance') {
                const name = r.code?.text || r.code?.coding?.[0]?.display || 'Allergy';
                if (addSimpleRecordDedup('allergies', { name, date: (r.recordedDate || '').slice(0, 10), detail: r.criticality || 'reported', source: fileName })) summary.allergies++;
            } else if (rt === 'Immunization') {
                const name = r.vaccineCode?.text || r.vaccineCode?.coding?.[0]?.display || 'Vaccine';
                if (addSimpleRecordDedup('immunizations', { name, date: (r.occurrenceDateTime || '').slice(0, 10), detail: r.status || 'completed', source: fileName })) summary.immunizations++;
            }
        });

        state.documents.unshift({ id: uid('doc'), fileName, kind: 'FHIR R4 JSON', date: todayISO(), summary: `${summary.vitals} vitals, ${summary.labs} labs, ${summary.meds} meds, ${summary.conditions} conditions, ${summary.allergies} allergies`, text: '' });
        return summary;
    }

    function parseVitalsCsv(text, fileName) {
        const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
        if (lines.length < 2) return { vitals: 0 };
        const splitCsv = l => l.match(/(".*?"|[^",\t]+)(?=\s*[,|\t]|\s*$)/g)?.map(s => s.replace(/^"|"$/g, '').trim()) || l.split(/[,\t]/).map(s => s.trim());
        const headers = splitCsv(lines[0]).map(h => h.toLowerCase());
        const idx = pats => headers.findIndex(h => pats.some(p => p.test(h)));
        const iDate = idx([/date|time/]);
        const iSys = idx([/sys/]);
        const iDia = idx([/dia/]);
        const iPulse = idx([/pulse|heart|hr\b/]);
        const iWt = idx([/weight|wt\b/]);
        const iGlu = idx([/glucose|sugar/]);
        const iSpo2 = idx([/spo2|oxygen|o2/]);
        let added = 0;

        lines.slice(1).forEach(line => {
            const cols = splitCsv(line);
            const dt = iDate >= 0 ? parseCcdaDate(cols[iDate]) : nowLocalDT();
            if (iSys >= 0 && iDia >= 0) {
                const s = parseFloat(cols[iSys]), d = parseFloat(cols[iDia]);
                const p = iPulse >= 0 ? parseFloat(cols[iPulse]) : null;
                if (s > 40 && d > 20) { addVitalDedup({ type: 'bp', date: dt, sys: Math.round(s), dia: Math.round(d), pulse: p ? Math.round(p) : null, context: 'CSV Import', source: fileName }); added++; }
            } else if (iPulse >= 0) {
                const p = parseFloat(cols[iPulse]);
                if (p > 25) { addVitalDedup({ type: 'pulse', date: dt, value: Math.round(p), unit: 'bpm', context: 'CSV Import', source: fileName }); added++; }
            }
            if (iWt >= 0) {
                const w = parseFloat(cols[iWt]);
                if (w > 20) { addVitalDedup({ type: 'weight', date: dt, value: Math.round(w * 10) / 10, unit: /kg/.test(headers[iWt]) ? 'kg' : (state.profile.weightUnit || 'lb'), context: 'CSV Import', source: fileName }); added++; }
            }
            if (iGlu >= 0) {
                const g = parseFloat(cols[iGlu]);
                if (g > 20) { addVitalDedup({ type: 'glucose', date: dt, value: Math.round(g), unit: 'mg/dL', context: 'CSV Import', source: fileName }); added++; }
            }
            if (iSpo2 >= 0) {
                const o = parseFloat(cols[iSpo2]);
                if (o > 50 && o <= 100) { addVitalDedup({ type: 'spo2', date: dt, value: Math.round(o), unit: '%', context: 'CSV Import', source: fileName }); added++; }
            }
        });
        state.documents.unshift({ id: uid('doc'), fileName, kind: 'Vitals CSV', date: todayISO(), summary: `${added} vital reading(s) imported`, text: '' });
        return { vitals: added };
    }

    function extractLabsFromText(text, fileName) {
        const patterns = [
            { name: 'Hemoglobin A1c', re: /(?:hemoglobin\s*a1c|hba1c|a1c)[^\d\n]{0,20}(\d{1,2}\.\d)/i, unit: '%', range: '4.0-5.6', hi: 5.7, lo: 4.0 },
            { name: 'Glucose', re: /\bglucose[^\d\n]{0,20}(\d{2,3}(?:\.\d)?)/i, unit: 'mg/dL', range: '70-99', hi: 100, lo: 70 },
            { name: 'LDL Cholesterol', re: /\bldl(?:\s*chol(?:esterol)?)?[^\d\n]{0,20}(\d{2,3})/i, unit: 'mg/dL', range: '<100', hi: 100, lo: 0 },
            { name: 'HDL Cholesterol', re: /\bhdl(?:\s*chol(?:esterol)?)?[^\d\n]{0,20}(\d{2,3})/i, unit: 'mg/dL', range: '>40', hi: 999, lo: 40 },
            { name: 'Total Cholesterol', re: /total\s*chol(?:esterol)?[^\d\n]{0,20}(\d{2,3})/i, unit: 'mg/dL', range: '<200', hi: 200, lo: 0 },
            { name: 'Triglycerides', re: /triglycerides[^\d\n]{0,20}(\d{2,4})/i, unit: 'mg/dL', range: '<150', hi: 150, lo: 0 },
            { name: 'TSH', re: /\btsh\b[^\d\n]{0,20}(\d{1,2}\.\d{1,2})/i, unit: 'mIU/L', range: '0.4-4.5', hi: 4.5, lo: 0.4 },
            { name: 'Vitamin D (25-OH)', re: /vitamin\s*d[^\d\n]{0,25}(\d{1,3}(?:\.\d)?)/i, unit: 'ng/mL', range: '30-100', hi: 100, lo: 30 },
            { name: 'Creatinine', re: /creatinine[^\d\n]{0,20}(\d\.\d{1,2})/i, unit: 'mg/dL', range: '0.6-1.3', hi: 1.3, lo: 0.6 },
        ];
        let count = 0;
        patterns.forEach(p => {
            const m = text.match(p.re);
            if (!m) return;
            const val = parseFloat(m[1]);
            const flag = val > p.hi ? 'high' : (val < p.lo ? 'low' : 'normal');
            if (addLabDedup({ date: todayISO(), name: p.name, value: String(val), unit: p.unit, range: p.range, flag, source: fileName })) count++;
        });
        const bpMatch = text.match(/(?:bp|blood\s*pressure)[:\s]+(\d{2,3})\s*\/\s*(\d{2,3})/i);
        if (bpMatch) {
            addVitalDedup({ type: 'bp', date: nowLocalDT(), sys: +bpMatch[1], dia: +bpMatch[2], context: `Extracted from ${fileName}`, source: fileName });
            count++;
        }
        return count;
    }

    function parseRxOcrText(text) {
        const lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l.length >= 2);
        const doseMatch = text.match(/\b(\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|units|%))\b/i);
        const freqMatch = text.match(/\b(once daily|twice daily|three times daily|every \d+ hours|at bedtime|as needed|q\d+h|bid|tid|qd|prn|take \d+ [^\n.,]{3,35})/i);
        const rxMatch = text.match(/\brx\s*#?[:\s]*([A-Z0-9-]{4,14})/i);
        const refillsMatch = text.match(/refill[s]?[:\s]*(\d{1,2})/i);
        const drMatch = text.match(/(?:dr\.?|prescriber[: \t]+)[ \t]*([A-Z][a-z]+(?:[ \t]+[A-Z][a-z]+){0,2})/i);
        // Heuristic medication name: line containing dose or uppercase word not matching boilerplate
        const stop = /pharmacy|cvs|walgreens|rx|refill|qty|date|phone|street|ave|blvd|patient|warning|take|keep|federal|dr\./i;
        let name = '';
        const doseLine = lines.find(l => doseMatch && l.includes(doseMatch[0]));
        if (doseLine) {
            name = doseLine.replace(doseMatch[0], '').replace(/[^A-Za-z0-9\s-]/g, '').trim();
        }
        if (!name) {
            name = lines.find(l => !stop.test(l) && /^[A-Za-z][A-Za-z0-9\s-]{3,30}$/.test(l)) || '';
        }
        return {
            name: name.slice(0, 48),
            dose: doseMatch ? doseMatch[1] : '',
            frequency: freqMatch ? freqMatch[1] : '',
            pharmacy: rxMatch ? `Rx #${rxMatch[1]}` : '',
            refills: refillsMatch ? refillsMatch[1] : '',
            prescriber: drMatch ? `Dr. ${drMatch[1]}` : '',
            rawText: text.trim().slice(0, 3000),
        };
    }

    function addVitalDedup(v) {
        const key = `${v.type}|${(v.date || '').slice(0, 16)}|${v.sys || v.value}|${v.dia || ''}`;
        if (state.vitals.some(x => `${x.type}|${(x.date || '').slice(0, 16)}|${x.sys || x.value}|${x.dia || ''}` === key)) return false;
        state.vitals.push(Object.assign({ id: uid('vit') }, v));
        return true;
    }
    function addLabDedup(l) {
        const key = `${(l.date || '').slice(0, 10)}|${String(l.name).toLowerCase()}|${l.value}`;
        if (state.labs.some(x => `${(x.date || '').slice(0, 10)}|${String(x.name).toLowerCase()}|${x.value}` === key)) return false;
        state.labs.push(Object.assign({ id: uid('lab') }, l));
        return true;
    }
    function addMedDedup(m) {
        const key = `${String(m.name).toLowerCase()}|${String(m.dose || '').toLowerCase()}`;
        if (state.meds.some(x => `${String(x.name).toLowerCase()}|${String(x.dose || '').toLowerCase()}` === key)) return false;
        state.meds.push(Object.assign({ id: uid('med') }, m));
        return true;
    }
    function addSimpleRecordDedup(bucket, r) {
        const key = `${String(r.name).toLowerCase()}|${(r.date || '').slice(0, 10)}`;
        if (state[bucket].some(x => `${String(x.name).toLowerCase()}|${(x.date || '').slice(0, 10)}` === key)) return false;
        state[bucket].push(Object.assign({ id: uid(bucket.slice(0, 3)) }, r));
        return true;
    }

    // -------------------------------------------------------------------------
    // 3. FILE INGESTION & OCR SCANNER
    // -------------------------------------------------------------------------
    window.hlHandleFileSelect = async function (event) {
        const files = Array.from(event.target.files || []);
        event.target.value = '';
        if (!files.length) return;
        await ingestHealthFiles(files, false);
    };

    window.hlQuickScanRx = async function (event) {
        const files = Array.from(event.target.files || []);
        event.target.value = '';
        if (!files.length) return;
        window.hlSwitchSubtab('records');
        await ingestHealthFiles(files, true);
    };

    async function ingestHealthFiles(files, forceRxModal) {
        const statusEl = document.getElementById('hl-import-status');
        const setStatus = (html) => { if (statusEl) { statusEl.classList.remove('hidden'); statusEl.innerHTML = html; } };
        setStatus(`<i class="fas fa-spinner fa-spin text-sky-400 mr-2"></i>Processing ${files.length} file(s) locally in your browser...`);
        const msgs = [];

        for (const f of files) {
            const name = f.name || 'record';
            const ext = (name.split('.').pop() || '').toLowerCase();
            try {
                if (ext === 'xml' || ext === 'ccd' || ext === 'ccda') {
                    const sum = parseCcdaXml(await f.text(), name);
                    msgs.push(`<span class="text-emerald-400">✓ ${esc(name)}</span>: ${sum.vitals} vitals, ${sum.labs} labs, ${sum.meds} meds, ${sum.conditions} conditions, ${sum.allergies} allergies, ${sum.immunizations} vaccines`);
                } else if (ext === 'json') {
                    const sum = parseFhirJson(await f.text(), name);
                    if (!sum.restoredBackup) msgs.push(`<span class="text-emerald-400">✓ ${esc(name)}</span>: ${sum.vitals} vitals, ${sum.labs} labs, ${sum.meds} meds, ${sum.conditions} conditions, ${sum.allergies} allergies`);
                } else if (ext === 'zip') {
                    const JSZip = await ensureJsZip();
                    const zip = await JSZip.loadAsync(await f.arrayBuffer());
                    let innerOk = 0;
                    for (const [path, entry] of Object.entries(zip.files)) {
                        if (entry.dir) continue;
                        const ie = (path.split('.').pop() || '').toLowerCase();
                        if (ie === 'xml' || ie === 'ccd' || ie === 'ccda') { parseCcdaXml(await entry.async('string'), path); innerOk++; }
                        else if (ie === 'json') { try { parseFhirJson(await entry.async('string'), path); innerOk++; } catch (e) { } }
                        else if (ie === 'csv') { parseVitalsCsv(await entry.async('string'), path); innerOk++; }
                    }
                    msgs.push(`<span class="text-emerald-400">✓ ${esc(name)}</span>: unpacked &amp; parsed ${innerOk} clinical file(s) from ZIP.`);
                } else if (ext === 'csv' || ext === 'tsv' || ext === 'txt') {
                    const txt = await f.text();
                    const s = ext === 'txt' ? { vitals: extractLabsFromText(txt, name) } : parseVitalsCsv(txt, name);
                    msgs.push(`<span class="text-emerald-400">✓ ${esc(name)}</span>: extracted ${s.vitals} reading(s).`);
                } else if (ext === 'pdf') {
                    setStatus(`<i class="fas fa-spinner fa-spin text-amber-400 mr-2"></i>Extracting text from PDF ${esc(name)}...`);
                    const pdfjs = await ensurePdfJs();
                    const pdf = await pdfjs.getDocument({ data: await f.arrayBuffer() }).promise;
                    let text = '';
                    for (let p = 1; p <= Math.min(pdf.numPages, 25); p++) {
                        const page = await pdf.getPage(p);
                        const tc = await page.getTextContent();
                        text += tc.items.map(i => i.str).join(' ') + '\n';
                    }
                    const found = extractLabsFromText(text, name);
                    state.documents.unshift({ id: uid('doc'), fileName: name, kind: `PDF Record (${pdf.numPages} pg)`, date: todayISO(), summary: found ? `Auto-extracted ${found} lab/vital value(s)` : 'Archived searchable PDF text', text: text.slice(0, 6000) });
                    msgs.push(`<span class="text-emerald-400">✓ ${esc(name)}</span>: archived PDF (${pdf.numPages} pg)${found ? `, auto-extracted ${found} value(s)` : ''}.`);
                } else if (/^(png|jpg|jpeg|webp)$/.test(ext)) {
                    setStatus(`<i class="fas fa-spinner fa-spin text-rose-400 mr-2"></i>Running local OCR scanner on ${esc(name)} (first run downloads English model once)...`);
                    const Tesseract = await ensureTesseract();
                    const res = await Tesseract.recognize(f, 'eng');
                    const text = (res && res.data && res.data.text) ? res.data.text : '';
                    const parsedRx = parseRxOcrText(text);
                    const foundLabs = extractLabsFromText(text, name);
                    state.documents.unshift({ id: uid('doc'), fileName: name, kind: 'OCR Scan (Image)', date: todayISO(), summary: foundLabs ? `OCR extracted ${foundLabs} lab/vital value(s)` : `OCR scanned (${text.length} chars)`, text: text.slice(0, 4000) });
                    msgs.push(`<span class="text-emerald-400">✓ ${esc(name)}</span>: OCR complete (${text.length} chars)${foundLabs ? `, found ${foundLabs} lab/vital(s)` : ''}. <button type="button" onclick="window.hlOpenMedFromScan(${JSON.stringify(parsedRx).replace(/"/g, '&quot;')})" class="text-purple-300 underline ml-1">Review as Prescription →</button>`);
                    if (forceRxModal || /rx|prescription|tablet|capsule|mg|refill|take/i.test(text)) {
                        window.hlOpenMedFromScan(parsedRx);
                    }
                } else {
                    msgs.push(`<span class="text-amber-300">Skipped unsupported file: ${esc(name)}</span>`);
                }
            } catch (err) {
                msgs.push(`<span class="text-rose-400">✗ ${esc(name)}: ${esc(err.message || err)}</span>`);
            }
        }

        saveState();
        renderAllHealth();
        setStatus(msgs.join('<br/>'));
    }

    window.hlOpenMedFromScan = function (parsed) {
        window.hlOpenMedModal();
        document.getElementById('hl-med-modal-title').textContent = 'Review Scanned Prescription (OCR)';
        document.getElementById('hl-med-name').value = parsed.name || '';
        document.getElementById('hl-med-dose').value = parsed.dose || '';
        document.getElementById('hl-med-freq').value = parsed.frequency || '';
        document.getElementById('hl-med-prescriber').value = parsed.prescriber || '';
        document.getElementById('hl-med-pharmacy').value = parsed.pharmacy || '';
        document.getElementById('hl-med-refills').value = parsed.refills || '';
        document.getElementById('hl-med-notes').value = parsed.rawText || '';
    };

    // -------------------------------------------------------------------------
    // 4. OVERVIEW & CHARTS
    // -------------------------------------------------------------------------
    async function renderOverview() {
        const vitals = getFilteredVitals();
        const bpReadings = vitals.filter(v => v.type === 'bp' && v.sys && v.dia);
        const weightReadings = vitals.filter(v => v.type === 'weight' && v.value);
        const pulseReadings = vitals.filter(v => (v.type === 'pulse' && v.value) || (v.type === 'bp' && v.pulse));
        const gluReadings = vitals.filter(v => v.type === 'glucose' && v.value);
        const spo2Readings = vitals.filter(v => v.type === 'spo2' && v.value);

        const setEl = (id, txt, cls) => { const el = document.getElementById(id); if (el) { el.textContent = txt; if (cls) el.className = cls; } };

        // BP KPI
        const lastBP = bpReadings[bpReadings.length - 1];
        if (lastBP) {
            const cls = classifyBP(lastBP.sys, lastBP.dia);
            setEl('hl-kpi-bp', `${lastBP.sys} / ${lastBP.dia}`);
            const sub = document.getElementById('hl-kpi-bp-sub');
            if (sub) sub.innerHTML = `<span style="color:${cls.color}" class="font-semibold">${esc(cls.label)}</span> • ${esc((lastBP.date || '').slice(0, 10))}`;
            const avgS = Math.round(bpReadings.reduce((s, r) => s + r.sys, 0) / bpReadings.length);
            const avgD = Math.round(bpReadings.reduce((s, r) => s + r.dia, 0) / bpReadings.length);
            setEl('hl-bp-avg-pill', `Avg: ${avgS}/${avgD} mmHg (${bpReadings.length})`);
        } else {
            setEl('hl-kpi-bp', '— / —');
            setEl('hl-kpi-bp-sub', 'Click to log BP');
            setEl('hl-bp-avg-pill', 'Avg: —');
        }

        // HR KPI
        const lastHR = pulseReadings[pulseReadings.length - 1];
        if (lastHR) {
            const val = lastHR.type === 'bp' ? lastHR.pulse : lastHR.value;
            const allHr = pulseReadings.map(r => r.type === 'bp' ? r.pulse : r.value);
            setEl('hl-kpi-hr', `${val} bpm`);
            setEl('hl-kpi-hr-sub', `Range: ${Math.min(...allHr)}–${Math.max(...allHr)} bpm`);
        } else {
            setEl('hl-kpi-hr', '— bpm');
            setEl('hl-kpi-hr-sub', 'No readings yet');
        }

        // Weight & BMI KPI
        const wUnit = state.profile.weightUnit || 'lb';
        const lastW = weightReadings[weightReadings.length - 1];
        if (lastW) {
            const wConv = toPreferredWeight(lastW.value, lastW.unit);
            setEl('hl-kpi-weight', `${wConv} ${wUnit}`);
            const bmi = computeBMI(lastW.value, lastW.unit);
            setEl('hl-kpi-bmi', bmi ? `BMI ${bmi.bmi} (${bmi.label})` : 'Set height in Vitals tab for BMI');
            if (weightReadings.length >= 2) {
                const firstW = toPreferredWeight(weightReadings[0].value, weightReadings[0].unit);
                const diff = Math.round((wConv - firstW) * 10) / 10;
                setEl('hl-weight-delta-caption', `Change in period: ${diff > 0 ? '+' : ''}${diff} ${wUnit}`);
            }
        } else {
            setEl('hl-kpi-weight', '—');
            setEl('hl-kpi-bmi', 'No readings yet');
        }
        setEl('hl-weight-goal-pill', state.profile.goalWeight ? `Goal: ${state.profile.goalWeight} ${wUnit}` : 'Goal: —');

        // Glucose / SpO2
        const lastG = gluReadings[gluReadings.length - 1];
        const lastO = spo2Readings[spo2Readings.length - 1];
        setEl('hl-kpi-glucose', lastG ? `${lastG.value} ${lastG.unit || 'mg/dL'}` : '—');
        setEl('hl-kpi-spo2', lastO ? `SpO2: ${lastO.value}%` : 'SpO2: —');

        // Active meds & refill alerts
        const activeMeds = state.meds.filter(m => m.status === 'active' || m.status === 'prn');
        const refillSoon = activeMeds.filter(m => m.refillDate && ((new Date(m.refillDate) - Date.now()) / 86400000) <= 14);
        setEl('hl-kpi-meds', String(activeMeds.length));
        setEl('hl-kpi-meds-sub', refillSoon.length ? `${refillSoon.length} refill${refillSoon.length === 1 ? '' : 's'} due soon` : 'All refills up to date');

        // Latest Labs overview
        const labBox = document.getElementById('hl-overview-labs');
        if (labBox) {
            const recentLabs = [...state.labs].sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 12);
            labBox.innerHTML = recentLabs.length
                ? recentLabs.map(l => {
                    const fCls = l.flag === 'high' || l.flag === 'abnormal' ? 'bg-rose-500/20 text-rose-300 border-rose-500/40' : (l.flag === 'low' ? 'bg-amber-500/20 text-amber-300 border-amber-500/40' : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30');
                    return `<div class="p-2 rounded-lg hl-surface flex items-center justify-between gap-2 text-xs">
                        <div class="min-w-0"><div class="font-semibold text-white truncate">${esc(l.name)}</div><div class="text-[10px] text-slate-400">${esc(l.date)}${l.range ? ` • Ref ${esc(l.range)}` : ''}</div></div>
                        <div class="flex items-center gap-2 flex-shrink-0"><span class="hl-num font-bold text-slate-100">${esc(l.value)} ${esc(l.unit)}</span><span class="px-1.5 py-0.5 rounded text-[9px] uppercase border ${fCls}">${esc(l.flag || 'normal')}</span></div>
                    </div>`;
                }).join('')
                : `<div class="text-xs text-slate-500 py-6 text-center">No lab results yet. Import a MyChart XML/FHIR/PDF file or add manually.</div>`;
        }

        // Snapshot (allergies, conditions, upcoming visits/refills)
        const snapEl = document.getElementById('hl-overview-snapshot');
        if (snapEl) {
            const upcoming = state.visits.filter(v => v.type === 'upcoming' && v.date >= todayISO()).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 3);
            snapEl.innerHTML = `
                <div>
                    <div class="text-[10px] uppercase tracking-wider text-rose-400 font-bold mb-1">Allergies (${state.allergies.length})</div>
                    <div class="flex flex-wrap gap-1">${state.allergies.length ? state.allergies.map(a => `<span class="px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/30 text-[11px]">${esc(a.name)}</span>`).join('') : '<span class="text-slate-500">None recorded</span>'}</div>
                </div>
                <div>
                    <div class="text-[10px] uppercase tracking-wider text-amber-300 font-bold mb-1">Active Conditions (${state.conditions.length})</div>
                    <div class="flex flex-wrap gap-1">${state.conditions.length ? state.conditions.map(c => `<span class="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[11px]">${esc(c.name)}</span>`).join('') : '<span class="text-slate-500">None recorded</span>'}</div>
                </div>
                <div>
                    <div class="text-[10px] uppercase tracking-wider text-sky-400 font-bold mb-1">Upcoming Appointments &amp; Refills</div>
                    <div class="space-y-1">${(upcoming.length || refillSoon.length) ? [
                        ...upcoming.map(v => `<div class="p-1.5 rounded hl-surface text-[11px] flex justify-between"><span><i class="far fa-calendar text-sky-400 mr-1"></i>${esc(v.title)}</span><span class="font-mono text-slate-400">${esc(v.date)}</span></div>`),
                        ...refillSoon.map(m => `<div class="p-1.5 rounded hl-surface text-[11px] flex justify-between"><span><i class="fas fa-pills text-rose-400 mr-1"></i>Refill: ${esc(m.name)}</span><span class="font-mono text-amber-300">${esc(m.refillDate)}</span></div>`),
                    ].join('') : '<span class="text-slate-500">Nothing urgent upcoming</span>'}</div>
                </div>`;
        }

        // Charts
        const ChartLib = await ensureChartJs();
        if (!ChartLib) return;
        ChartLib.defaults.color = '#9ca3af';

        // 1. Blood Pressure Fluctuation
        destroyChart('hl-chart-bp');
        const bpCanvas = document.getElementById('hl-chart-bp');
        if (bpCanvas) {
            const labels = bpReadings.map(r => (r.date || '').slice(0, 10));
            const datasets = [
                { label: 'Systolic', data: bpReadings.map(r => r.sys), borderColor: '#f43f5e', backgroundColor: 'rgba(244,63,94,0.12)', tension: 0.3, borderWidth: 2.4, pointRadius: 4 },
                { label: 'Diastolic', data: bpReadings.map(r => r.dia), borderColor: '#38bdf8', backgroundColor: 'rgba(56,189,248,0.12)', tension: 0.3, borderWidth: 2.4, pointRadius: 4 },
            ];
            if (bpReadings.length) {
                datasets.push({ label: `Target Sys (${state.profile.goalSys || 120})`, data: bpReadings.map(() => state.profile.goalSys || 120), borderColor: 'rgba(16,185,129,0.55)', borderDash: [5, 5], pointRadius: 0, borderWidth: 1.4 });
                datasets.push({ label: `Target Dia (${state.profile.goalDia || 80})`, data: bpReadings.map(() => state.profile.goalDia || 80), borderColor: 'rgba(16,185,129,0.35)', borderDash: [3, 5], pointRadius: 0, borderWidth: 1.2 });
            }
            charts['hl-chart-bp'] = new ChartLib(bpCanvas, {
                type: 'line',
                data: { labels, datasets },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    interaction: { mode: 'index', intersect: false },
                    scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 8 } }, y: { grid: { color: 'rgba(255,255,255,0.06)' }, suggestedMin: 55, suggestedMax: 150 } },
                    plugins: {
                        legend: { position: 'top', labels: { boxWidth: 10, font: { size: 10 } } },
                        tooltip: {
                            callbacks: {
                                afterBody: items => {
                                    const idx = items[0]?.dataIndex;
                                    const r = bpReadings[idx];
                                    if (!r) return '';
                                    const cls = classifyBP(r.sys, r.dia);
                                    return `Zone: ${cls.label}${r.pulse ? ` • Pulse: ${r.pulse} bpm` : ''}${r.context ? `\n${r.context}` : ''}`;
                                },
                            },
                        },
                    },
                },
            });
        }

        // 2. Weight Trend Chart
        destroyChart('hl-chart-weight');
        const wCanvas = document.getElementById('hl-chart-weight');
        if (wCanvas) {
            const wVals = weightReadings.map(r => toPreferredWeight(r.value, r.unit));
            const datasets = [{ label: `Weight (${wUnit})`, data: wVals, borderColor: '#10b981', backgroundColor: 'rgba(16,185,129,0.14)', fill: true, tension: 0.3, borderWidth: 2.3, pointRadius: 3.5 }];
            if (state.profile.goalWeight && weightReadings.length) {
                datasets.push({ label: `Goal (${state.profile.goalWeight} ${wUnit})`, data: weightReadings.map(() => Number(state.profile.goalWeight)), borderColor: 'rgba(245,158,11,0.75)', borderDash: [5, 5], pointRadius: 0, borderWidth: 1.5 });
            }
            charts['hl-chart-weight'] = new ChartLib(wCanvas, {
                type: 'line',
                data: { labels: weightReadings.map(r => (r.date || '').slice(0, 10)), datasets },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 7 } }, y: { grid: { color: 'rgba(255,255,255,0.06)' } } },
                    plugins: { legend: { position: 'top', labels: { boxWidth: 10, font: { size: 10 } } } },
                },
            });
        }

        // 3. BP Zones Doughnut
        const zones = { normal: 0, elevated: 0, stage1: 0, stage2: 0, crisis: 0 };
        bpReadings.forEach(r => { const z = classifyBP(r.sys, r.dia).key; if (zones[z] !== undefined) zones[z]++; });
        const zMeta = [
            ['normal', 'Normal (<120/80)', '#10b981'],
            ['elevated', 'Elevated (120–129/<80)', '#f59e0b'],
            ['stage1', 'Stage 1 (130–139/80–89)', '#fb923c'],
            ['stage2', 'Stage 2 (≥140/90)', '#f43f5e'],
            ['crisis', 'Crisis (>180/120)', '#be123c'],
        ];
        destroyChart('hl-chart-bp-zones');
        const zCanvas = document.getElementById('hl-chart-bp-zones');
        if (zCanvas) {
            const has = bpReadings.length > 0;
            charts['hl-chart-bp-zones'] = new ChartLib(zCanvas, {
                type: 'doughnut',
                data: {
                    labels: has ? zMeta.map(m => m[1]) : ['No Readings'],
                    datasets: [{ data: has ? zMeta.map(m => zones[m[0]]) : [1], backgroundColor: has ? zMeta.map(m => m[2]) : ['#353942'], borderColor: '#222428', borderWidth: 2 }],
                },
                options: { responsive: true, maintainAspectRatio: false, cutout: '62%', plugins: { legend: { display: false } } },
            });
        }
        const zLeg = document.getElementById('hl-bp-zones-legend');
        if (zLeg) {
            zLeg.innerHTML = zMeta.map(([k, lbl, col]) => {
                const cnt = zones[k];
                const pct = bpReadings.length ? Math.round((cnt / bpReadings.length) * 100) : 0;
                return `<div class="flex items-center justify-between gap-1 px-2 py-1 rounded hl-surface">
                    <span class="flex items-center gap-1.5 truncate"><span class="w-2 h-2 rounded-full flex-shrink-0" style="background:${col}"></span><span class="truncate text-slate-300">${lbl.split(' (')[0]}</span></span>
                    <span class="hl-num font-bold text-slate-200">${cnt} <span class="text-slate-500 text-[10px]">${pct}%</span></span>
                </div>`;
            }).join('');
        }

        await window.hlRenderMetricChart();
    }

    window.hlRenderMetricChart = async function () {
        const ChartLib = await ensureChartJs();
        if (!ChartLib) return;
        const metric = document.getElementById('hl-metric-chart-select')?.value || 'pulse';
        const vitals = getFilteredVitals();
        let rows = [];
        if (metric === 'pulse') {
            rows = vitals.filter(v => (v.type === 'pulse' && v.value) || (v.type === 'bp' && v.pulse)).map(v => ({ date: v.date, val: v.type === 'bp' ? v.pulse : v.value }));
        } else {
            rows = vitals.filter(v => v.type === metric && Number.isFinite(Number(v.value))).map(v => ({ date: v.date, val: Number(v.value) }));
        }
        const meta = VITAL_META[metric] || VITAL_META.custom;
        destroyChart('hl-chart-metric');
        const cv = document.getElementById('hl-chart-metric');
        if (!cv) return;
        charts['hl-chart-metric'] = new ChartLib(cv, {
            type: 'line',
            data: {
                labels: rows.map(r => (r.date || '').slice(0, 10)),
                datasets: [{ label: `${meta.label} (${meta.unit})`, data: rows.map(r => r.val), borderColor: meta.color, backgroundColor: `${meta.color}22`, fill: true, tension: 0.3, borderWidth: 2.2, pointRadius: 3.5 }],
            },
            options: {
                responsive: true, maintainAspectRatio: false,
                scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 8 } }, y: { grid: { color: 'rgba(255,255,255,0.06)' } } },
                plugins: { legend: { position: 'top', labels: { boxWidth: 10, font: { size: 10 } } } },
            },
        });
    };

    // -------------------------------------------------------------------------
    // 5. VITALS TABLE, RECORDS, MEDS & CARE LOG
    // -------------------------------------------------------------------------
    window.hlRenderVitalsTable = function () {
        document.getElementById('hl-prof-height').value = state.profile.heightInches || '';
        document.getElementById('hl-prof-goal-weight').value = state.profile.goalWeight || '';
        document.getElementById('hl-prof-goal-sys').value = state.profile.goalSys || 120;
        document.getElementById('hl-prof-goal-dia').value = state.profile.goalDia || 80;
        document.getElementById('hl-prof-dob').value = state.profile.dob || '';

        const typeF = document.getElementById('hl-vital-type-filter')?.value || 'all';
        const q = (document.getElementById('hl-vital-search')?.value || '').trim().toLowerCase();
        let list = getFilteredVitals().reverse().filter(v => {
            if (typeF !== 'all' && v.type !== typeF) return false;
            if (q && !`${v.customName || ''} ${v.context || ''} ${v.notes || ''} ${v.source || ''}`.toLowerCase().includes(q)) return false;
            return true;
        });
        const lbl = document.getElementById('hl-vitals-count-label');
        if (lbl) lbl.textContent = `${list.length} entries`;

        const tbody = document.getElementById('hl-vitals-tbody');
        if (!tbody) return;
        if (!list.length) {
            tbody.innerHTML = `<tr><td colspan="7" class="py-10 text-center text-slate-500">No measurements yet. Click <strong>+ Log Measurement</strong> or import a MyChart export.</td></tr>`;
            return;
        }
        tbody.innerHTML = list.map(v => {
            const meta = VITAL_META[v.type] || VITAL_META.custom;
            const name = v.type === 'custom' ? (v.customName || 'Custom') : meta.label;
            let valTxt = '', statusHtml = '<span class="text-slate-500">—</span>';
            if (v.type === 'bp') {
                const cls = classifyBP(v.sys, v.dia);
                valTxt = `${v.sys} / ${v.dia} mmHg${v.pulse ? ` • ${v.pulse} bpm` : ''}`;
                statusHtml = `<span class="px-2 py-0.5 rounded-full text-[10px]" style="background:${cls.color}22;color:${cls.color}">${esc(cls.label)}</span>`;
            } else if (v.type === 'weight') {
                valTxt = `${toPreferredWeight(v.value, v.unit)} ${state.profile.weightUnit || 'lb'}`;
                const bmi = computeBMI(v.value, v.unit);
                if (bmi) statusHtml = `<span class="text-slate-300 text-[11px]">BMI ${bmi.bmi}</span>`;
            } else {
                valTxt = `${v.value} ${v.unit || meta.unit}`;
            }
            return `<tr class="hover:bg-slate-800/40">
                <td class="py-2 pr-3 font-mono text-[11px] text-slate-300 whitespace-nowrap">${esc((v.date || '').replace('T', ' ').slice(0, 16))}</td>
                <td class="py-2 pr-3 font-semibold text-white whitespace-nowrap"><i class="fas ${meta.icon} mr-1.5" style="color:${meta.color}"></i>${esc(name)}</td>
                <td class="py-2 pr-3 hl-num font-bold text-slate-100 whitespace-nowrap">${esc(valTxt)}</td>
                <td class="py-2 pr-3 whitespace-nowrap">${statusHtml}</td>
                <td class="py-2 pr-3 text-slate-400 truncate max-w-[200px]">${esc([v.context, v.notes].filter(Boolean).join(' • ') || '—')}</td>
                <td class="py-2 pr-3 text-[10px] text-slate-500">${esc(v.source || 'manual')}</td>
                <td class="py-2 text-right whitespace-nowrap">
                    <button type="button" onclick="window.hlOpenVitalModal(null, '${esc(v.id)}')" class="px-1.5 text-slate-400 hover:text-sky-300"><i class="fas fa-pen"></i></button>
                    <button type="button" onclick="window.hlDeleteVital('${esc(v.id)}')" class="px-1.5 text-slate-400 hover:text-rose-400"><i class="fas fa-trash"></i></button>
                </td>
            </tr>`;
        }).join('');
    };

    window.hlRenderRecordsTab = function () {
        const q = (document.getElementById('hl-lab-search')?.value || '').trim().toLowerCase();
        const flagOnly = document.getElementById('hl-lab-flagged-only')?.checked;
        const labs = [...state.labs].sort((a, b) => (b.date || '').localeCompare(a.date || '')).filter(l => {
            if (flagOnly && (l.flag || 'normal') === 'normal') return false;
            if (q && !`${l.name} ${l.notes || ''} ${l.source || ''}`.toLowerCase().includes(q)) return false;
            return true;
        });

        const labEl = document.getElementById('hl-labs-table');
        if (labEl) {
            labEl.innerHTML = labs.length ? `<table class="w-full text-xs">
                <thead class="text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-700/70">
                    <tr><th class="text-left py-2 pr-3">Date</th><th class="text-left py-2 pr-3">Test</th><th class="text-right py-2 pr-3">Result</th><th class="text-left py-2 pr-3">Ref Range</th><th class="text-left py-2 pr-3">Flag</th><th class="text-left py-2 pr-3">Source</th><th class="text-right py-2">Del</th></tr>
                </thead>
                <tbody class="divide-y divide-slate-800/70">
                    ${labs.map(l => {
                        const fCls = l.flag === 'high' || l.flag === 'abnormal' ? 'bg-rose-500/20 text-rose-300' : (l.flag === 'low' ? 'bg-amber-500/20 text-amber-300' : 'bg-emerald-500/15 text-emerald-300');
                        return `<tr>
                            <td class="py-2 pr-3 font-mono text-[11px] text-slate-400">${esc(l.date)}</td>
                            <td class="py-2 pr-3 font-semibold text-white">${esc(l.name)}${l.notes ? `<div class="text-[10px] text-slate-500">${esc(l.notes)}</div>` : ''}</td>
                            <td class="py-2 pr-3 text-right hl-num font-bold text-slate-100">${esc(l.value)} ${esc(l.unit)}</td>
                            <td class="py-2 pr-3 font-mono text-[11px] text-slate-400">${esc(l.range || '—')}</td>
                            <td class="py-2 pr-3"><span class="px-2 py-0.5 rounded text-[9px] uppercase font-bold ${fCls}">${esc(l.flag || 'normal')}</span></td>
                            <td class="py-2 pr-3 text-[10px] text-slate-500">${esc(l.source || 'manual')}</td>
                            <td class="py-2 text-right"><button type="button" onclick="window.hlDeleteItem('labs', '${esc(l.id)}')" class="text-slate-500 hover:text-rose-400"><i class="fas fa-trash"></i></button></td>
                        </tr>`;
                    }).join('')}
                </tbody>
            </table>` : `<div class="text-xs text-slate-500 py-5 text-center">No lab results match. Upload a MyChart export or PDF report above.</div>`;
        }

        const renderMini = (bucket, elId, emptyTxt, colorCls) => {
            const el = document.getElementById(elId);
            if (!el) return;
            el.innerHTML = state[bucket].length ? state[bucket].map(r => `<div class="p-2 rounded-lg hl-surface flex items-start justify-between gap-2">
                <div class="min-w-0"><div class="font-semibold ${colorCls}">${esc(r.name)}</div><div class="text-[10px] text-slate-400">${esc([r.date, r.detail].filter(Boolean).join(' • '))}</div></div>
                <button type="button" onclick="window.hlDeleteItem('${bucket}', '${esc(r.id)}')" class="text-slate-500 hover:text-rose-400 text-[10px]"><i class="fas fa-times"></i></button>
            </div>`).join('') : `<div class="text-[11px] text-slate-500 py-2">${emptyTxt}</div>`;
        };
        renderMini('conditions', 'hl-conditions-list', 'No conditions recorded.', 'text-white');
        renderMini('allergies', 'hl-allergies-list', 'No allergies recorded.', 'text-rose-300');
        renderMini('immunizations', 'hl-immunizations-list', 'No vaccines recorded.', 'text-emerald-300');

        const docEl = document.getElementById('hl-docs-archive');
        if (docEl) {
            docEl.innerHTML = state.documents.length ? state.documents.map(d => `<details class="p-3 rounded-xl hl-surface text-xs">
                <summary class="cursor-pointer flex flex-wrap items-center justify-between gap-2">
                    <span class="font-bold text-white"><i class="fas fa-file-medical text-sky-400 mr-1.5"></i>${esc(d.fileName)} <span class="ml-1.5 text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-sky-300">${esc(d.kind)}</span></span>
                    <span class="text-[11px] text-slate-400">${esc(d.date)} • ${esc(d.summary)} <button type="button" onclick="event.preventDefault();window.hlDeleteItem('documents', '${esc(d.id)}')" class="text-rose-400 hover:text-rose-300 ml-2"><i class="fas fa-trash"></i></button></span>
                </summary>
                ${d.text ? `<pre class="mt-2 p-2.5 rounded-lg bg-slate-950/70 text-[10px] text-slate-300 whitespace-pre-wrap max-h-48 overflow-y-auto">${esc(d.text)}</pre>` : '<div class="mt-2 text-[11px] text-slate-500">Structured records extracted into Vitals, Labs, Meds &amp; Clinical lists.</div>'}
            </details>`).join('') : `<div class="text-xs text-slate-500 py-4 text-center">No uploaded records archived yet.</div>`;
        }
    };

    function renderMedsGrid() {
        const el = document.getElementById('hl-meds-grid');
        if (!el) return;
        if (!state.meds.length) {
            el.innerHTML = `<div class="col-span-full p-8 rounded-xl hl-surface text-center text-xs text-slate-400">No prescriptions added yet. Scan an Rx label with OCR or click <strong>+ Add Medication</strong>.</div>`;
            return;
        }
        el.innerHTML = state.meds.map(m => {
            const daysToRefill = m.refillDate ? Math.ceil((new Date(m.refillDate) - Date.now()) / 86400000) : null;
            const dueSoon = daysToRefill !== null && daysToRefill <= 14;
            const sCls = m.status === 'active' ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' : (m.status === 'prn' ? 'bg-sky-500/15 text-sky-300 border-sky-500/30' : 'bg-slate-800 text-slate-400 border-slate-700');
            return `<div class="p-4 rounded-xl hl-surface space-y-2 text-xs">
                <div class="flex items-start justify-between gap-2">
                    <div>
                        <div class="text-sm font-bold text-white">${esc(m.name)} ${m.dose ? `<span class="text-purple-300 font-normal">${esc(m.dose)}</span>` : ''}</div>
                        <div class="text-[11px] text-slate-400">${esc(m.frequency || 'Schedule not specified')}</div>
                    </div>
                    <span class="px-2 py-0.5 rounded-full text-[9px] uppercase border ${sCls}">${esc(m.status || 'active')}</span>
                </div>
                <div class="text-[11px] text-slate-300 space-y-0.5">
                    ${m.prescriber ? `<div><i class="fas fa-user-md text-slate-500 w-4"></i>${esc(m.prescriber)}</div>` : ''}
                    ${m.pharmacy ? `<div><i class="fas fa-clinic-medical text-slate-500 w-4"></i>${esc(m.pharmacy)}</div>` : ''}
                    ${m.refillDate ? `<div class="${dueSoon ? 'text-amber-300 font-semibold' : ''}"><i class="far fa-calendar-check text-slate-500 w-4"></i>Refill: ${esc(m.refillDate)}${daysToRefill !== null ? ` (${daysToRefill <= 0 ? 'DUE' : `${daysToRefill}d`})` : ''}${m.refills !== '' && m.refills != null ? ` • ${m.refills} left` : ''}</div>` : ''}
                </div>
                ${m.notes ? `<div class="text-[10px] text-slate-400 bg-slate-900/50 rounded p-2 line-clamp-3">${esc(m.notes)}</div>` : ''}
                <div class="flex justify-end gap-2 pt-2 border-t border-slate-700/60">
                    <button type="button" onclick="window.hlOpenMedModal('${esc(m.id)}')" class="text-sky-400 hover:text-sky-300 font-semibold">Edit</button>
                    <button type="button" onclick="window.hlDeleteItem('meds', '${esc(m.id)}')" class="text-rose-400 hover:text-rose-300 font-semibold">Delete</button>
                </div>
            </div>`;
        }).join('');
    }

    function renderVisitsList() {
        const el = document.getElementById('hl-visits-list');
        if (!el) return;
        const list = [...state.visits].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
        if (!list.length) {
            el.innerHTML = `<div class="p-8 rounded-xl hl-surface text-center text-xs text-slate-400">No visits or symptom notes yet. Click <strong>+ Add Visit / Note</strong> to track appointments and summaries.</div>`;
            return;
        }
        const tMeta = { visit: ['Visit', '#38bdf8'], upcoming: ['Upcoming', '#10b981'], symptom: ['Symptom', '#f59e0b'], note: ['Note', '#a855f7'] };
        el.innerHTML = list.map(v => {
            const [lbl, col] = tMeta[v.type] || tMeta.note;
            return `<div class="p-4 rounded-xl hl-surface space-y-1.5 text-xs">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex items-center gap-2">
                        <span class="px-2 py-0.5 rounded-full text-[9px] uppercase font-bold" style="background:${col}22;color:${col}">${lbl}</span>
                        <span class="font-bold text-white">${esc(v.title)}</span>
                        ${v.provider ? `<span class="text-slate-400">• ${esc(v.provider)}</span>` : ''}
                    </div>
                    <div class="flex items-center gap-2"><span class="font-mono text-[11px] text-slate-400">${esc(v.date)}</span><button type="button" onclick="window.hlDeleteItem('visits', '${esc(v.id)}')" class="text-slate-500 hover:text-rose-400"><i class="fas fa-trash"></i></button></div>
                </div>
                ${v.notes ? `<div class="text-slate-300 whitespace-pre-wrap leading-relaxed">${esc(v.notes)}</div>` : ''}
            </div>`;
        }).join('');
    }

    // -------------------------------------------------------------------------
    // 6. MODALS & CRUD HANDLERS
    // -------------------------------------------------------------------------
    window.hlCloseModal = (id) => document.getElementById(id)?.classList.add('hidden');

    window.hlUpdateVitalFormFields = function () {
        const t = document.getElementById('hl-vit-type').value;
        document.getElementById('hl-vit-bp-fields').classList.toggle('hidden', t !== 'bp');
        document.getElementById('hl-vit-single-fields').classList.toggle('hidden', t === 'bp');
        document.getElementById('hl-vit-custom-name-wrap').classList.toggle('hidden', t !== 'custom');
        const unitEl = document.getElementById('hl-vit-unit');
        if (unitEl && t !== 'bp' && t !== 'custom') {
            unitEl.value = t === 'weight' ? (state.profile.weightUnit || 'lb') : (VITAL_META[t]?.unit || '');
        }
    };

    window.hlOpenVitalModal = function (presetType, editId) {
        const v = editId ? state.vitals.find(x => x.id === editId) : null;
        document.getElementById('hl-vital-modal-title').textContent = v ? 'Edit Measurement' : 'Log Measurement';
        document.getElementById('hl-vit-id').value = v ? v.id : '';
        document.getElementById('hl-vit-type').value = v ? v.type : (presetType || 'bp');
        document.getElementById('hl-vit-dt').value = v ? (v.date || nowLocalDT()).slice(0, 16) : nowLocalDT();
        window.hlUpdateVitalFormFields();
        document.getElementById('hl-vit-sys').value = v && v.sys ? v.sys : '';
        document.getElementById('hl-vit-dia').value = v && v.dia ? v.dia : '';
        document.getElementById('hl-vit-bp-pulse').value = v && v.pulse ? v.pulse : '';
        document.getElementById('hl-vit-value').value = v && v.value != null ? v.value : '';
        document.getElementById('hl-vit-unit').value = v && v.unit ? v.unit : (document.getElementById('hl-vit-type').value === 'weight' ? (state.profile.weightUnit || 'lb') : (VITAL_META[document.getElementById('hl-vit-type').value]?.unit || ''));
        document.getElementById('hl-vit-custom-name').value = v && v.customName ? v.customName : '';
        document.getElementById('hl-vit-context').value = v ? (v.context || '') : '';
        document.getElementById('hl-vit-notes').value = v ? (v.notes || '') : '';
        document.getElementById('hl-vital-modal').classList.remove('hidden');
    };

    window.hlSaveVitalForm = function (e) {
        e.preventDefault();
        const id = document.getElementById('hl-vit-id').value;
        const type = document.getElementById('hl-vit-type').value;
        const entry = {
            type,
            date: document.getElementById('hl-vit-dt').value || nowLocalDT(),
            context: document.getElementById('hl-vit-context').value.trim(),
            notes: document.getElementById('hl-vit-notes').value.trim(),
            source: 'manual',
        };
        if (type === 'bp') {
            entry.sys = parseInt(document.getElementById('hl-vit-sys').value, 10);
            entry.dia = parseInt(document.getElementById('hl-vit-dia').value, 10);
            const p = parseInt(document.getElementById('hl-vit-bp-pulse').value, 10);
            if (p) entry.pulse = p;
            if (!entry.sys || !entry.dia) { toast('Enter both systolic and diastolic values.', 'warn'); return; }
        } else {
            entry.value = parseFloat(document.getElementById('hl-vit-value').value);
            entry.unit = document.getElementById('hl-vit-unit').value.trim();
            if (type === 'custom') entry.customName = document.getElementById('hl-vit-custom-name').value.trim() || 'Custom';
            if (!Number.isFinite(entry.value)) { toast('Enter a valid measurement value.', 'warn'); return; }
        }
        if (id) {
            const idx = state.vitals.findIndex(x => x.id === id);
            if (idx !== -1) state.vitals[idx] = Object.assign({}, state.vitals[idx], entry);
        } else {
            state.vitals.push(Object.assign({ id: uid('vit') }, entry));
        }
        window.hlCloseModal('hl-vital-modal');
        saveState();
        renderAllHealth();
        toast('Saved health measurement.');
    };

    window.hlDeleteVital = function (id) {
        if (!confirm('Delete this measurement?')) return;
        state.vitals = state.vitals.filter(v => v.id !== id);
        saveState();
        renderAllHealth();
    };

    window.hlOpenMedModal = function (editId) {
        const m = editId ? state.meds.find(x => x.id === editId) : null;
        document.getElementById('hl-med-modal-title').textContent = m ? 'Edit Medication' : 'Add Prescription / Medication';
        document.getElementById('hl-med-id').value = m ? m.id : '';
        document.getElementById('hl-med-name').value = m ? m.name : '';
        document.getElementById('hl-med-dose').value = m ? (m.dose || '') : '';
        document.getElementById('hl-med-freq').value = m ? (m.frequency || '') : '';
        document.getElementById('hl-med-status').value = m ? (m.status || 'active') : 'active';
        document.getElementById('hl-med-prescriber').value = m ? (m.prescriber || '') : '';
        document.getElementById('hl-med-pharmacy').value = m ? (m.pharmacy || '') : '';
        document.getElementById('hl-med-start').value = m ? (m.startDate || '') : '';
        document.getElementById('hl-med-refill-date').value = m ? (m.refillDate || '') : '';
        document.getElementById('hl-med-refills').value = m && m.refills != null ? m.refills : '';
        document.getElementById('hl-med-notes').value = m ? (m.notes || '') : '';
        document.getElementById('hl-med-modal').classList.remove('hidden');
    };
    window.hlSaveMedForm = function (e) {
        e.preventDefault();
        const id = document.getElementById('hl-med-id').value;
        const data = {
            name: document.getElementById('hl-med-name').value.trim(),
            dose: document.getElementById('hl-med-dose').value.trim(),
            frequency: document.getElementById('hl-med-freq').value.trim(),
            status: document.getElementById('hl-med-status').value,
            prescriber: document.getElementById('hl-med-prescriber').value.trim(),
            pharmacy: document.getElementById('hl-med-pharmacy').value.trim(),
            startDate: document.getElementById('hl-med-start').value,
            refillDate: document.getElementById('hl-med-refill-date').value,
            refills: document.getElementById('hl-med-refills').value,
            notes: document.getElementById('hl-med-notes').value.trim(),
        };
        if (id) {
            const idx = state.meds.findIndex(x => x.id === id);
            if (idx !== -1) state.meds[idx] = Object.assign({}, state.meds[idx], data);
        } else {
            state.meds.push(Object.assign({ id: uid('med') }, data));
        }
        window.hlCloseModal('hl-med-modal');
        saveState();
        renderAllHealth();
        toast('Saved medication.');
    };

    window.hlOpenLabModal = function () {
        document.getElementById('hl-lab-date').value = todayISO();
        document.getElementById('hl-lab-flag').value = 'normal';
        document.getElementById('hl-lab-name').value = '';
        document.getElementById('hl-lab-value').value = '';
        document.getElementById('hl-lab-unit').value = '';
        document.getElementById('hl-lab-range').value = '';
        document.getElementById('hl-lab-notes').value = '';
        document.getElementById('hl-lab-modal').classList.remove('hidden');
    };
    window.hlSaveLabForm = function (e) {
        e.preventDefault();
        state.labs.push({
            id: uid('lab'),
            date: document.getElementById('hl-lab-date').value,
            flag: document.getElementById('hl-lab-flag').value,
            name: document.getElementById('hl-lab-name').value.trim(),
            value: document.getElementById('hl-lab-value').value.trim(),
            unit: document.getElementById('hl-lab-unit').value.trim(),
            range: document.getElementById('hl-lab-range').value.trim(),
            notes: document.getElementById('hl-lab-notes').value.trim(),
            source: 'manual',
        });
        window.hlCloseModal('hl-lab-modal');
        saveState();
        renderAllHealth();
    };

    window.hlOpenRecordModal = function (kind) {
        document.getElementById('hl-rec-kind').value = kind || 'condition';
        document.getElementById('hl-rec-date').value = todayISO();
        document.getElementById('hl-rec-name').value = '';
        document.getElementById('hl-rec-detail').value = '';
        document.getElementById('hl-record-modal').classList.remove('hidden');
    };
    window.hlSaveRecordForm = function (e) {
        e.preventDefault();
        const k = document.getElementById('hl-rec-kind').value;
        const bucket = k === 'allergy' ? 'allergies' : (k === 'immunization' ? 'immunizations' : 'conditions');
        state[bucket].push({
            id: uid(bucket.slice(0, 3)),
            name: document.getElementById('hl-rec-name').value.trim(),
            date: document.getElementById('hl-rec-date').value,
            detail: document.getElementById('hl-rec-detail').value.trim(),
            source: 'manual',
        });
        window.hlCloseModal('hl-record-modal');
        saveState();
        renderAllHealth();
    };

    window.hlOpenVisitModal = function () {
        document.getElementById('hl-vis-date').value = todayISO();
        document.getElementById('hl-vis-type').value = 'visit';
        document.getElementById('hl-vis-title').value = '';
        document.getElementById('hl-vis-provider').value = '';
        document.getElementById('hl-vis-notes').value = '';
        document.getElementById('hl-visit-modal').classList.remove('hidden');
    };
    window.hlSaveVisitForm = function (e) {
        e.preventDefault();
        state.visits.push({
            id: uid('vis'),
            date: document.getElementById('hl-vis-date').value,
            type: document.getElementById('hl-vis-type').value,
            title: document.getElementById('hl-vis-title').value.trim(),
            provider: document.getElementById('hl-vis-provider').value.trim(),
            notes: document.getElementById('hl-vis-notes').value.trim(),
        });
        window.hlCloseModal('hl-visit-modal');
        saveState();
        renderAllHealth();
    };

    window.hlDeleteItem = function (bucket, id) {
        if (!Array.isArray(state[bucket]) || !confirm('Delete this entry?')) return;
        state[bucket] = state[bucket].filter(x => x.id !== id);
        saveState();
        renderAllHealth();
    };

    window.hlSaveProfile = function () {
        state.profile.heightInches = parseFloat(document.getElementById('hl-prof-height').value) || null;
        state.profile.goalWeight = parseFloat(document.getElementById('hl-prof-goal-weight').value) || null;
        state.profile.goalSys = parseInt(document.getElementById('hl-prof-goal-sys').value, 10) || 120;
        state.profile.goalDia = parseInt(document.getElementById('hl-prof-goal-dia').value, 10) || 80;
        state.profile.dob = document.getElementById('hl-prof-dob').value || '';
        saveState();
        renderOverview();
    };

    window.hlUpdateWeightUnit = function (u) {
        state.profile.weightUnit = u;
        saveState();
        renderAllHealth();
    };

    // -------------------------------------------------------------------------
    // 7. EXPORTS, ENCRYPTED BACKUP & SAMPLE DATA
    // -------------------------------------------------------------------------
    function downloadBlob(content, filename, mime) {
        const blob = new Blob([content], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a'); a.href = url; a.download = filename;
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    window.hlExportVitalsCsv = function () {
        const header = ['Date', 'Type', 'Systolic', 'Diastolic', 'Pulse', 'Value', 'Unit', 'Context', 'Notes', 'Source'];
        const escC = v => /[",\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? '');
        const rows = state.vitals.map(v => [v.date, v.type === 'custom' ? v.customName : v.type, v.sys || '', v.dia || '', v.pulse || '', v.value ?? '', v.unit || '', v.context || '', v.notes || '', v.source || '']);
        downloadBlob([header, ...rows].map(r => r.map(escC).join(',')).join('\n'), `health_vitals_${todayISO()}.csv`, 'text/csv;charset=utf-8');
        toast(`Exported ${state.vitals.length} vital reading(s).`);
    };

    async function encryptJson(obj, pass) {
        const enc = new TextEncoder();
        const salt = crypto.getRandomValues(new Uint8Array(16));
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const km = await crypto.subtle.importKey('raw', enc.encode(pass), { name: 'PBKDF2' }, false, ['deriveKey']);
        const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, km, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
        const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
        const b64 = u => btoa(String.fromCharCode(...new Uint8Array(u)));
        return { _format: 'portal_health_encrypted_v1', algorithm: 'AES-256-GCM', kdf: 'PBKDF2-SHA256', iterations: 100000, salt: b64(salt), nonce: b64(iv), ciphertext: b64(ct), exportedAt: new Date().toISOString() };
    }
    async function decryptJson(env, pass) {
        const dec = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
        const km = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), { name: 'PBKDF2' }, false, ['deriveKey']);
        const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: dec(env.salt), iterations: env.iterations || 100000, hash: 'SHA-256' }, km, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
        const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: dec(env.nonce) }, key, dec(env.ciphertext));
        return JSON.parse(new TextDecoder().decode(pt));
    }

    window.hlOpenBackupModal = () => document.getElementById('hl-backup-modal').classList.remove('hidden');
    window.hlExportBackup = async function () {
        const pass = document.getElementById('hl-backup-pass')?.value.trim() || '';
        const payload = Object.assign({ _format: 'portal_health_backup_v1', exportedAt: new Date().toISOString() }, state);
        if (pass) {
            downloadBlob(JSON.stringify(await encryptJson(payload, pass), null, 2), `portal_health_encrypted_${todayISO()}.json`, 'application/json');
            toast('Downloaded AES-256-GCM encrypted health backup!');
        } else {
            downloadBlob(JSON.stringify(payload, null, 2), `portal_health_backup_${todayISO()}.json`, 'application/json');
            toast('Downloaded JSON health backup.');
        }
    };
    window.hlImportBackupFile = async function (event) {
        const f = event.target.files?.[0]; event.target.value = '';
        if (!f) return;
        await handleJsonRestoreText(await f.text());
    };
    async function handleJsonRestoreText(text) {
        try {
            let data = JSON.parse(text);
            if (data._format === 'portal_health_encrypted_v1') {
                const pass = document.getElementById('hl-backup-pass')?.value.trim() || prompt('Enter backup passphrase to decrypt:');
                if (!pass) return;
                data = await decryptJson(data, pass);
            }
            state = Object.assign(createEmptyState(), data, { profile: Object.assign(createEmptyState().profile, data.profile || {}) });
            saveState(); renderAllHealth();
            window.hlCloseModal('hl-backup-modal');
            toast(`Restored health backup (${state.vitals.length} vitals, ${state.labs.length} labs, ${state.meds.length} meds).`);
        } catch (err) {
            toast(`Health restore failed: ${err.message || err}`, 'error');
        }
    }

    window.hlLoadSampleData = function () {
        if ((state.vitals.length || state.labs.length) && !confirm('Add sample vitals, labs, medications, and visit notes?')) return;
        state.profile = Object.assign(state.profile, { heightInches: 70, goalWeight: 175, goalSys: 120, goalDia: 80, weightUnit: 'lb' });
        const mkDt = (daysAgo, h) => {
            const d = new Date(Date.now() - daysAgo * 86400000);
            d.setHours(h || 8, 15, 0, 0);
            return d.toISOString().slice(0, 16);
        };
        const bpSamples = [
            [84, 134, 86, 74], [70, 130, 84, 72], [56, 126, 82, 70], [42, 128, 81, 69],
            [28, 122, 79, 68], [21, 119, 77, 66], [14, 121, 78, 67], [7, 118, 76, 65], [2, 117, 75, 64],
        ];
        bpSamples.forEach(([d, s, di, p]) => state.vitals.push({ id: uid('sv'), isSample: true, type: 'bp', date: mkDt(d, 8), sys: s, dia: di, pulse: p, context: 'Morning seated (Sample)', source: 'sample_demo' }));
        const wtSamples = [[84, 184.6], [70, 183.1], [56, 182.0], [42, 180.8], [28, 179.4], [14, 178.2], [2, 177.5]];
        wtSamples.forEach(([d, w]) => state.vitals.push({ id: uid('sv'), isSample: true, type: 'weight', date: mkDt(d, 7), value: w, unit: 'lb', context: 'Morning weigh-in (Sample)', source: 'sample_demo' }));
        state.vitals.push({ id: uid('sv'), isSample: true, type: 'glucose', date: mkDt(45, 7), value: 94, unit: 'mg/dL', context: 'Fasting (Sample)', source: 'sample_demo' });
        state.vitals.push({ id: uid('sv'), isSample: true, type: 'glucose', date: mkDt(10, 7), value: 91, unit: 'mg/dL', context: 'Fasting (Sample)', source: 'sample_demo' });
        state.vitals.push({ id: uid('sv'), isSample: true, type: 'spo2', date: mkDt(5, 20), value: 98, unit: '%', context: 'Evening (Sample)', source: 'sample_demo' });
        state.vitals.push({ id: uid('sv'), isSample: true, type: 'sleep', date: mkDt(3, 7), value: 7.4, unit: 'hrs', context: 'Restful (Sample)', source: 'sample_demo' });
        state.vitals.push({ id: uid('sv'), isSample: true, type: 'steps', date: mkDt(2, 21), value: 8420, unit: 'steps', context: 'Daily walk (Sample)', source: 'sample_demo' });

        state.labs.push(
            { id: uid('sl'), isSample: true, date: mkDt(20).slice(0, 10), name: 'Hemoglobin A1c', value: '5.4', unit: '%', range: '4.0-5.6', flag: 'normal', source: 'MyChart Sample' },
            { id: uid('sl'), isSample: true, date: mkDt(20).slice(0, 10), name: 'LDL Cholesterol', value: '112', unit: 'mg/dL', range: '<100', flag: 'high', source: 'MyChart Sample' },
            { id: uid('sl'), isSample: true, date: mkDt(20).slice(0, 10), name: 'Vitamin D (25-OH)', value: '27', unit: 'ng/mL', range: '30-100', flag: 'low', source: 'MyChart Sample' },
            { id: uid('sl'), isSample: true, date: mkDt(20).slice(0, 10), name: 'HDL Cholesterol', value: '56', unit: 'mg/dL', range: '>40', flag: 'normal', source: 'MyChart Sample' }
        );
        state.meds.push(
            { id: uid('sm'), isSample: true, name: 'Vitamin D3 (Sample)', dose: '2000 IU', frequency: 'Once daily with meal', status: 'active', prescriber: 'Dr. Carter', pharmacy: 'CVS Denton', refills: '3', refillDate: new Date(Date.now() + 9 * 86400000).toISOString().slice(0, 10), notes: 'Follow up labs in 3 months' },
            { id: uid('sm'), isSample: true, name: 'Lisinopril (Sample)', dose: '10 mg', frequency: 'Once daily morning', status: 'active', prescriber: 'Dr. Carter', pharmacy: 'CVS Denton', refills: '2', refillDate: new Date(Date.now() + 45 * 86400000).toISOString().slice(0, 10), notes: 'Monitor morning BP' }
        );
        state.conditions.push({ id: uid('sc'), isSample: true, name: 'Mild Elevated BP (Sample)', date: mkDt(90).slice(0, 10), detail: 'Monitoring at home' });
        state.allergies.push({ id: uid('sa'), isSample: true, name: 'Penicillin (Sample)', date: todayISO(), detail: 'Mild rash' });
        state.immunizations.push({ id: uid('si'), isSample: true, name: 'Influenza Vaccine (Sample)', date: mkDt(60).slice(0, 10), detail: 'Annual shot' });
        state.visits.push({ id: uid('svs'), isSample: true, date: new Date(Date.now() + 18 * 86400000).toISOString().slice(0, 10), type: 'upcoming', title: 'Primary Care Follow-Up (Sample)', provider: 'Dr. Carter', notes: 'Review home BP readings & Vitamin D repeat labs.' });
        saveState();
        renderAllHealth();
        toast('Loaded sample vitals, MyChart labs, prescriptions & visit notes!');
    };

    window.hlClearSampleData = function () {
        if (!confirm('Remove all sample/demo health records?')) return;
        ['vitals', 'labs', 'meds', 'conditions', 'allergies', 'immunizations', 'visits'].forEach(b => { state[b] = state[b].filter(x => !x.isSample); });
        saveState(); renderAllHealth(); toast('Cleared sample health data.');
    };
    window.hlResetAllData = function () {
        if (!confirm('PERMANENTLY wipe ALL health records, vitals, labs & prescriptions from this browser?')) return;
        state = createEmptyState();
        saveState(); renderAllHealth(); window.hlCloseModal('hl-backup-modal');
        toast('All health data wiped.');
    };

    // -------------------------------------------------------------------------
    // 8. NAVIGATION, BADGES & PORTAL HOOKS
    // -------------------------------------------------------------------------
    function updateBadges() {
        const wSel = document.getElementById('hl-weight-unit');
        if (wSel) wSel.value = state.profile.weightUnit || 'lb';
        const pill = document.getElementById('hl-summary-pill');
        if (pill) pill.textContent = `${state.vitals.length} vitals • ${state.labs.length} labs • ${state.meds.length} meds`;
        const vc = document.getElementById('hl-subtab-vitals-count');
        if (vc) vc.textContent = state.vitals.length;
        const mc = document.getElementById('hl-subtab-meds-count');
        if (mc) mc.textContent = state.meds.filter(m => m.status === 'active' || m.status === 'prn').length;

        const alerts = state.labs.filter(l => l.flag && l.flag !== 'normal').length +
            state.meds.filter(m => m.status === 'active' && m.refillDate && ((new Date(m.refillDate) - Date.now()) / 86400000) <= 14).length;
        const navBadge = document.getElementById('nav-health-alert-count');
        if (navBadge) { navBadge.textContent = alerts; navBadge.classList.toggle('hidden', alerts === 0); }

        const emptyEl = document.getElementById('hl-empty-state');
        const hasAny = state.vitals.length || state.labs.length || state.meds.length || state.conditions.length || state.visits.length;
        if (emptyEl) emptyEl.classList.toggle('hidden', Boolean(hasAny) || activeSubtab === 'records');
        const sBtn = document.getElementById('hl-load-sample-btn');
        if (sBtn) sBtn.classList.toggle('hidden', state.vitals.some(v => v.isSample));
    }

    window.hlSwitchSubtab = function (sub) {
        activeSubtab = sub;
        document.querySelectorAll('#tab-health .hl-subtab').forEach(btn => btn.classList.toggle('active', btn.getAttribute('data-hl-subtab') === sub));
        ['overview', 'vitals', 'records', 'meds', 'care'].forEach(p => document.getElementById(`hl-pane-${p}`)?.classList.toggle('hidden', p !== sub));
        updateBadges();
        if (sub === 'overview') renderOverview();
        else if (sub === 'vitals') window.hlRenderVitalsTable();
        else if (sub === 'records') window.hlRenderRecordsTab();
        else if (sub === 'meds') renderMedsGrid();
        else if (sub === 'care') renderVisitsList();
    };

    window.hlOnFilterChange = () => renderAllHealth();

    function renderAllHealth() {
        updateBadges();
        if (activeSubtab === 'overview') renderOverview();
        else if (activeSubtab === 'vitals') window.hlRenderVitalsTable();
        else if (activeSubtab === 'records') window.hlRenderRecordsTab();
        else if (activeSubtab === 'meds') renderMedsGrid();
        else if (activeSubtab === 'care') renderVisitsList();
    }

    function bindDropzone() {
        const dz = document.getElementById('hl-dropzone');
        if (!dz || dz.getAttribute('data-hl-bound') === '1') return;
        dz.setAttribute('data-hl-bound', '1');
        ['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); e.stopPropagation(); dz.classList.add('drag-over'); }));
        ['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); e.stopPropagation(); dz.classList.remove('drag-over'); }));
        dz.addEventListener('drop', e => {
            const files = Array.from(e.dataTransfer?.files || []);
            if (files.length) ingestHealthFiles(files, false);
        });
    }

    window.__onHealthTabShown = function () {
        bindDropzone();
        renderAllHealth();
    };
    window.__getPortalHealthState = () => JSON.parse(JSON.stringify(state));
    window.__setPortalHealthState = (incoming) => {
        if (!incoming || typeof incoming !== 'object') return;
        state = Object.assign(createEmptyState(), incoming, { profile: Object.assign(createEmptyState().profile, incoming.profile || {}) });
        saveState();
        renderAllHealth();
    };

    document.addEventListener('DOMContentLoaded', () => setTimeout(() => { updateBadges(); bindDropzone(); }, 450));
})();
