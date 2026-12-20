const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const pdf = require('pdf-parse');
const mammoth = require('mammoth');
const XLSX = require('xlsx');
const Tesseract = require('tesseract.js');
const cheerio = require('cheerio');
const { createClient } = require('@supabase/supabase-js');
const { searchAwardNotices, getAwardDetail } = require('./philgeps');

const app = express();

// Parse JSON before routes that read req.body (including administrator login).
app.use(express.json({ limit: '2mb' }));

// Version 2.6 administrator authentication. No third-party auth service required.
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const ADMIN_COOKIE = 'cyx_admin';
const ADMIN_SESSION_SECONDS = 8 *  60 * 60;
const loginAttempts = new Map();
function safeEqual(a, b) {
  const aa = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function signSession(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return body + '.' + sig;
}
function readSession(req) {
  const raw = String(req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith(ADMIN_COOKIE + '='));
  if (!raw || !SESSION_SECRET) return null;
  const token = decodeURIComponent(raw.slice(ADMIN_COOKIE.length + 1));
  const parts = token.split('.'); if (parts.length !== 2) return null;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(parts[0]).digest('base64url');
  if (!safeEqual(parts[1], expected)) return null;
  try { const p = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); return p.exp > Date.now() ? p : null; } catch { return null; }
}
function adminStatus(req) { const s = readSession(req); return s ? { authenticated: true, csrfToken: s.csrf } : { authenticated: false, csrfToken: null }; }
function requireAdmin(req, res, next) {
  const session = readSession(req);
  if (!session) return res.status(401).json({ error: 'Administrator login required.' });
  if (!safeEqual(req.get('x-csrf-token'), session.csrf)) return res.status(403).json({ error: 'Security token missing or expired. Please log in again.' });
  next();
}
app.get('/api/admin/status', (req,res) => res.json(adminStatus(req)));
app.post('/api/admin/login', (req,res) => {
  if (!ADMIN_PASSWORD || !SESSION_SECRET) return res.status(503).json({ error: 'Administrator login is not configured. Set ADMIN_PASSWORD and SESSION_SECRET in Render.' });
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now(); const prior = loginAttempts.get(ip) || { count: 0, until: now };
  if (prior.until > now && prior.count >= 8) return res.status(429).json({ error: 'Too many login attempts. Try again in 15 minutes.' });
  if (prior.until <= now) { prior.count = 0; prior.until = now + 15 * 60 * 1000; }
  if (!safeEqual(req.body?.password, ADMIN_PASSWORD)) { prior.count++; loginAttempts.set(ip, prior); return res.status(401).json({ error: 'Incorrect administrator password.' }); }
  loginAttempts.delete(ip);
  const csrf = crypto.randomBytes(32).toString('base64url');
  const token = signSession({ exp: now + ADMIN_SESSION_SECONDS * 1000, csrf });
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${ADMIN_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${ADMIN_SESSION_SECONDS}${secure}`);
  res.json({ authenticated: true, csrfToken: csrf, expiresIn: ADMIN_SESSION_SECONDS });
});
app.post('/api/admin/logout', requireAdmin, (req,res) => {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${ADMIN_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`);
  res.json({ authenticated: false });
});

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });
app.use((req,res,next) => { res.setHeader('X-Content-Type-Options','nosniff'); res.setHeader('Referrer-Policy','strict-origin-when-cross-origin'); res.setHeader('X-Frame-Options','DENY'); next(); });
app.use(express.static('public'));

const supabase = process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
  ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
  : null;

function dbRequired(res) {
  if (!supabase) { res.status(503).json({ error: 'Database is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.' }); return false; }
  return true;
}
function clean(v) { return String(v || '').trim(); }
function makeSearchTerms(text) {
  const lines = String(text || '').split(/\n|;|,/).map(x => x.trim()).filter(Boolean);
  const stop = new Set(['the','and','with','for','unit','units','supply','delivery','item','specification','specifications','brand','model','qty','quantity']);
  const tokens = String(text || '').toLowerCase().match(/[a-z0-9][a-z0-9./-]{2,}/g) || [];
  const useful = [...new Set(tokens.filter(t => !stop.has(t)))].slice(0, 8);
  return { suggestedName: lines[0]?.slice(0,120) || useful.slice(0,3).join(' '), keywords: useful };
}
function awardShape(a) {
  const awardee = a.awardee_name || a.awardee || a.suppliers?.map(s => s.name).filter(Boolean).join(', ') || a.supplier?.name || '';
  const number = a.award_number || a.awardNumber || a.id || a.philgeps_award_id || null;
  return {
    philgeps_award_id: number ? String(number) : null,
    award_number: number ? String(number) : null,
    project_title: a.project_title || a.title || a.description || '',
    procuring_entity: a.procuring_entity || a.procuringEntity || '',
    awardee_name: awardee,
    contract_amount: Number(a.contract_amount || a.contractAmount || a.value?.amount || a.amount || 0) || null,
    currency: a.currency || 'PHP',
    award_date: a.award_date || a.awardedAt || a.date || null,
    status: a.status || 'Published',
    source_url: a.source_url || a.url || (number ? `https://philgeps.gov.ph/Indexes/viewAwardNotice/${number}` : 'https://philgeps.gov.ph/Indexes/getAwardNotices'),
    raw_record: { ...a, ...(a.raw_record || {}) }
  };
}

app.get('/api/health', (_,res) => res.json({ok:true, app:'Cyxhunter Supplier Pulse', version:'2.6.0', database:!!supabase, philgepsSource:'Dual official sources: PhilGEPS and PS-PhilGEPS Notice of Award'}));

// Dual-source monitoring. Each official source has an independent cache,
// timestamp and in-flight check. A source failure never blocks the other source.
const PHILGEPS_STATUS_TTL_MS = 20 * 60 * 1000;
const SOURCE1_URL = 'https://philgeps.gov.ph/Indexes/getAwardNotices';
const SOURCE2_URL = 'https://ps-philgeps.gov.ph/home/index.php/bid-opportunities/notice-of-award-2';
const sourceStatus = {
  source1: { cache: null, checkedAt: 0, inFlight: null },
  source2: { cache: null, checkedAt: 0, inFlight: null }
};

async function fetchOfficialHtml(url, label) {
  let lastReason = `${label} did not return a usable response.`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, {
        method: 'GET', redirect: 'follow', signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; CyxhunterSupplierPulse/2.6.0)',
          'Accept': 'text/html,application/xhtml+xml'
        }
      });
      const html = await response.text();
      if (response.ok) return { response, html };
      lastReason = `${label} returned HTTP ${response.status}.`;
      if (![502, 503, 504].includes(response.status)) break;
    } catch (error) {
      lastReason = error.name === 'AbortError'
        ? `${label} source check timed out.`
        : `${label} source could not be reached: ${error.message}`;
    } finally { clearTimeout(timeout); }
    if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
  }
  throw new Error(lastReason);
}

async function checkPhilGEPSSource() {
  const { response, html } = await fetchOfficialHtml(SOURCE1_URL, 'PhilGEPS');
  const looksLikePhilGEPS = /philgeps|award notice/i.test(html) && /<html|<!doctype/i.test(html);
  const hasExpectedForm = /searchAwardNoticeNo|searchLineItem|csrfToken|_csrfToken/i.test(html);
  if (!looksLikePhilGEPS || !hasExpectedForm) throw new Error('PhilGEPS returned a page that could not be verified.');
  return { id: 'source1', name: 'PhilGEPS Award Notices', status: 'online', online: true,
    message: 'PhilGEPS source is available.', checked_at: new Date().toISOString(),
    http_status: response.status, source_url: SOURCE1_URL };
}

async function checkPSPhilGEPSSource() {
  const { response, html } = await fetchOfficialHtml(SOURCE2_URL, 'PS-PhilGEPS');
  const hasNoticePage = /notice of award/i.test(html) &&
    (/Page\s+\d+\s+of\s+\d+/i.test(html) || /bid-opportunities\/notice-of-award-2/i.test(html)) &&
    /<a\b/i.test(html);
  if (!hasNoticePage) throw new Error('PS-PhilGEPS returned a page that could not be verified as its Notice of Award listing.');
  return { id: 'source2', name: 'PS-PhilGEPS Notice of Award', status: 'online', online: true,
    message: 'PS-PhilGEPS Notice of Award source is available.', checked_at: new Date().toISOString(),
    http_status: response.status, source_url: SOURCE2_URL };
}

async function getSourceStatus(key, checker) {
  const state = sourceStatus[key];
  if (state.inFlight) return state.inFlight;
  if (state.cache && Date.now() - state.checkedAt < PHILGEPS_STATUS_TTL_MS) return state.cache;
  state.inFlight = (async () => {
    try {
      state.cache = await checker();
    } catch (error) {
      state.cache = { id: key, name: key === 'source1' ? 'PhilGEPS Award Notices' : 'PS-PhilGEPS Notice of Award',
        status: 'offline', online: false, message: 'Source data is offline. Check later.',
        detail: error.message, checked_at: new Date().toISOString(),
        source_url: key === 'source1' ? SOURCE1_URL : SOURCE2_URL };
    }
    state.checkedAt = Date.now();
    return state.cache;
  })();
  try { return await state.inFlight; }
  finally { state.inFlight = null; }
}

app.get('/api/philgeps/status', async (_req, res) => {
  const [source1, source2] = await Promise.all([
    getSourceStatus('source1', checkPhilGEPSSource),
    getSourceStatus('source2', checkPSPhilGEPSSource)
  ]);
  const remaining = key => Math.max(0, Math.ceil((PHILGEPS_STATUS_TTL_MS - (Date.now() - sourceStatus[key].checkedAt)) / 1000));
  res.set('Cache-Control', 'no-store');
  // Keep the original top-level fields for compatibility with the v2.4.3 dashboard.
  res.json({
    ...source1,
    online: source1.online || source2.online,
    status: source1.online || source2.online ? 'online' : 'offline',
    message: source1.online || source2.online
      ? 'At least one official PhilGEPS source is available.'
      : 'Both official sources are currently unavailable.',
    sources: { source1, source2 },
    next_check_after_seconds: Math.min(remaining('source1'), remaining('source2'))
  });
});

app.post('/api/extract', upload.single('file'), async (req,res) => {
  try {
    if (!req.file) return res.status(400).json({error:'Please upload a file.'});
    const name = req.file.originalname.toLowerCase();
    let text = '';
    if (name.endsWith('.pdf')) text = (await pdf(req.file.buffer)).text;
    else if (name.endsWith('.docx')) text = (await mammoth.extractRawText({buffer:req.file.buffer})).value;
    else if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
      const wb = XLSX.read(req.file.buffer, {type:'buffer'});
      text = wb.SheetNames.map(s => XLSX.utils.sheet_to_csv(wb.Sheets[s])).join('\n');
    } else if (/\.(png|jpg|jpeg|webp|tif|tiff)$/.test(name)) {
      const result = await Tesseract.recognize(req.file.buffer, 'eng');
      text = result.data.text;
    } else if (name.endsWith('.txt') || name.endsWith('.csv')) text = req.file.buffer.toString('utf8');
    else return res.status(415).json({error:'Supported formats: PDF, DOCX, XLSX, XLS, TXT, CSV, PNG, JPG, WEBP.'});
    const parsed = makeSearchTerms(text);
    res.json({text: text.slice(0,30000), ...parsed});
  } catch(e) { res.status(500).json({error:'Could not read the file: '+e.message}); }
});

// Decode common HTML entities without adding a scraping dependency.
function psDecodeHtml(value) {
  return String(value || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)));
}
function psStripHtml(value) {
  return psDecodeHtml(String(value || '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).trim();
}
function psNormalize(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
function psParseListing(html, pageUrl = SOURCE2_URL) {
  const records = [];
  const rows = String(html || '').match(/<tr\b[\s\S]*?<\/tr>/gi) || [];
  for (const row of rows) {
    const anchor = row.match(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
    if (!anchor) continue;
    const title = psStripHtml(anchor[2]);
    if (!title || !/notice|award|framework agreement/i.test(title)) continue;
    let url;
    try { url = new URL(psDecodeHtml(anchor[1]), pageUrl).toString(); } catch { continue; }
    if (!/^https:\/\/ps-philgeps\.gov\.ph\//i.test(url)) continue;
    const cells = (row.match(/<td\b[^>]*>[\s\S]*?<\/td>/gi) || []).map(psStripHtml);
    const dateText = cells.find(x => /\b\d{1,2}\s+[A-Za-z]+\s+\d{4}\b|\b\d{4}-\d{2}-\d{2}\b/.test(x)) || '';
    const dateMatch = dateText.match(/\b\d{1,2}\s+[A-Za-z]+\s+\d{4}\b|\b\d{4}-\d{2}-\d{2}\b/);
    const slug = url.split('/').filter(Boolean).pop() || title;
    records.push({
      award_number: (title.match(/\b(?:IBAC-NOA|PB|SVP|APC)[-\s]?[A-Z0-9-]{3,}\b/i) || [])[0] || null,
      philgeps_award_id: 'PSDBM:' + slug,
      project_title: title,
      procuring_entity: /procurement service|ps-dbm/i.test(title) ? 'Procurement Service - Department of Budget and Management (PS-DBM)' : '',
      awardee_name: '',
      contract_amount: null,
      currency: 'PHP',
      award_date: dateMatch ? dateMatch[0] : null,
      status: 'Published',
      source_url: url,
      source_name: 'PS-PhilGEPS Notice of Award',
      source_checked_at: new Date().toISOString(),
      extraction_note: 'Listing title and created date extracted from the official PS-PhilGEPS Notice of Award index. Awardee and contract amount are not assumed when not displayed in the listing.'
    });
  }
  return records;
}
function psLabelValue($, labels) {
  const wanted = labels.map(psNormalize);
  let found = '';
  $('tr').each((_, row) => {
    if (found) return;
    const cells = $(row).children('th,td').toArray();
    for (let i = 0; i < cells.length - 1; i++) {
      if (wanted.includes(psNormalize($(cells[i]).text()))) {
        const value = psStripHtml($(cells[i + 1]).html() || $(cells[i + 1]).text());
        if (value && !wanted.includes(psNormalize(value))) found = value;
        return;
      }
    }
  });
  if (found) return found;
  $('label,strong,b,th,td,span,div,p').each((_, element) => {
    if (found) return;
    const node = $(element);
    const own = psStripHtml(node.clone().children().remove().end().text()).replace(/:$/, '');
    if (!wanted.includes(psNormalize(own))) return;
    const candidates = [node.next(), node.parent().next(), node.parent().children().eq(node.index() + 1)];
    for (const candidate of candidates) {
      const value = psStripHtml(candidate.text());
      if (value && !wanted.includes(psNormalize(value))) { found = value; return; }
    }
  });
  return found;
}
function psAmount(value) {
  const match = String(value || '').replace(/,/g, '').match(/(?:PHP|Php|₱)?\s*([0-9]+(?:\.[0-9]{1,2})?)/i);
  return match ? Number(match[1]) : null;
}
function psDate(value) {
  const v = String(value || '').trim();
  let m = v.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (m) {
    const months = {jan:'01',feb:'02',mar:'03',apr:'04',may:'05',jun:'06',jul:'07',aug:'08',sep:'09',oct:'10',nov:'11',dec:'12'};
    return months[m[2].toLowerCase()] ? `${m[3]}-${months[m[2].toLowerCase()]}-${m[1].padStart(2,'0')}` : v;
  }
  m = v.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : (v || null);
}
function psParseAwardDetail(html, base) {
  const $ = cheerio.load(html);
  const body = psStripHtml($('body').text());
  const get = (...labels) => psLabelValue($, labels);
  const awardNo = body.match(/Award Notice Number\s*:?\s*(\d+)/i)?.[1] || base.award_number || '';
  const lineItems = [];
  $('table tr').each((_, row) => {
    const c = $(row).find('th,td').toArray().map(el => psStripHtml($(el).text()));
    if (c.length >= 6 && /^\d+$/.test(c[0]) && /^\d{6,}$/.test(c[1])) lineItems.push({item_no:c[0],unspsc_code:c[1],lot_name:c[2]||'',lot_description:c[3]||'',quantity:c[4]||'',unit_of_measure:c[5]||''});
  });
  const amountRaw = get('Contract Amount','Award Amount') || body.match(/Contract Amount\s*:\s*((?:PHP|Php|₱)\s*[\d,]+(?:\.\d{1,2})?)/i)?.[1] || '';
  const budgetRaw = get('Approved Budget for the Contract','Approved Budget','ABC') || body.match(/Approved Budget for the Contract\s*:\s*((?:PHP|Php|₱)\s*[\d,]+(?:\.\d{1,2})?)/i)?.[1] || '';
  const awardee = get('Awardee','Awardee Name');
  const detail = {
    ...base,
    award_number: awardNo || null,
    philgeps_award_id: awardNo ? `PSDBM:${awardNo}` : base.philgeps_award_id,
    notice_reference_number: get('Notice Reference Number') || null,
    control_number: get('Control Number') || null,
    project_title: get('Award Title','Project Title') || base.project_title,
    procuring_entity: get('Procuring Entity','Procuring Agency') || base.procuring_entity,
    awardee_name: awardee || '',
    supplier_address: get('Address','Awardee Address') || '',
    supplier_contact_person: get('Awardee Contact Person') || '',
    corporate_title: get('Corporate Title') || '',
    contract_amount: psAmount(amountRaw),
    approved_budget: psAmount(budgetRaw),
    currency: 'PHP',
    award_date: psDate(get('Award Date') || body.match(/Award Date\s*:\s*(\d{1,2}-[A-Za-z]{3}-\d{4}|\d{4}-\d{2}-\d{2})/i)?.[1]),
    published_date: psDate(get('Published Date')),
    date_last_updated: psDate(get('Date Last Updated')),
    procurement_mode: get('Mode of Procurement','Mode Of Procurement') || '',
    classification: get('Classification') || '',
    business_category: get('Business Category') || '',
    applicable_procurement_rules: get('Applicable Procurement Rules') || '',
    source_of_fund: get('Source of Fund') || '',
    delivery_location: get('Delivery/Project Location') || '',
    period_of_contract: get('Period of Contract') || '',
    brand: get('Brand Name') || '',
    model: get('Model') || '',
    line_items: lineItems,
    source_name: 'PS-PhilGEPS Notice of Award',
    source_checked_at: new Date().toISOString(),
    detail_extracted: true,
    extraction_note: 'Fields extracted from the official PS-PhilGEPS award notice detail page. Blank fields were not present or could not be reliably identified.'
  };
  return detail;
}
async function searchPSPhilGEPS(query, awardee, maxPages = 3) {
  const all = [];
  const seenPages = new Set();
  for (let page = 0; page < maxPages; page++) {
    const pageUrl = page === 0 ? SOURCE2_URL : `${SOURCE2_URL}?start=${page * 20}`;
    if (seenPages.has(pageUrl)) break;
    seenPages.add(pageUrl);
    const { html } = await fetchOfficialHtml(pageUrl, 'PS-PhilGEPS');
    const records = psParseListing(html, pageUrl);
    all.push(...records);
    if (!records.length || !new RegExp(`(?:start=|/)(?:${(page + 2) * 20})(?:["'&?]|$)`, 'i').test(html)) break;
  }
  const q = psNormalize(query), a = psNormalize(awardee);
  const listingMatches = all.filter(r => {
    const hay = psNormalize(r.project_title + ' ' + r.procuring_entity);
    const queryTokens = q.split(' ').filter(Boolean);
    return !q || queryTokens.every(token => hay.includes(token));
  });
  // Open a limited number of official detail pages so supplier and award fields
  // are taken from the notice itself, not guessed from the listing title.
  const detailed = [];
  for (let i = 0; i < Math.min(listingMatches.length, 30); i += 5) {
    const batch = listingMatches.slice(i, i + 5);
    const results = await Promise.all(batch.map(async record => {
      try {
        const { html } = await fetchOfficialHtml(record.source_url, 'PS-PhilGEPS award detail');
        return psParseAwardDetail(html, record);
      } catch (error) {
        return {...record, detail_error:error.message, detail_extracted:false};
      }
    }));
    detailed.push(...results);
  }
  return a ? detailed.filter(r => psNormalize(r.awardee_name).includes(a)) : detailed;
}
function dedupeAwardRecords(records) {
  const map = new Map();
  for (const record of records) {
    const officialNo = psNormalize(record.award_number || record.philgeps_award_id);
    const composite = [
      psNormalize(record.project_title), psNormalize(record.procuring_entity),
      psNormalize(record.awardee_name), psNormalize(record.award_date)
    ].join('|');
    const key = officialNo && !officialNo.startsWith('psdbm ')
      ? 'number:' + officialNo
      : 'composite:' + composite;
    if (!map.has(key)) map.set(key, record);
    else {
      const old = map.get(key);
      map.set(key, { ...old, ...Object.fromEntries(Object.entries(record).filter(([,v]) => v !== null && v !== '' && v !== undefined)) });
    }
  }
  return [...map.values()];
}

app.post('/api/search-awards', async (req,res) => {
  const q = clean(req.body.query);
  const awardee = clean(req.body.awardee);
  if (!q && !awardee && !clean(req.body.awardNoticeNumber) && !clean(req.body.referenceNumber))
    return res.status(400).json({error:'Enter an item, supplier, award number, or reference number.'});
  const maxDetails = Math.min(Math.max(Number(req.body.detailLimit)||20, 0), 30);
  const sourceResults = { source1: { online: false, count: 0, error: null }, source2: { online: false, count: 0, error: null } };
  const gathered = [];

  // Search each source independently. An outage in one never prevents results from the other.
  try {
    const status = await getSourceStatus('source1', checkPhilGEPSSource);
    sourceResults.source1.online = status.online;
    if (status.online) {
      const result = await searchAwardNotices({
        query:q, awardee,
        awardNoticeNumber:clean(req.body.awardNoticeNumber),
        referenceNumber:clean(req.body.referenceNumber),
        dateFrom:clean(req.body.dateFrom), dateTo:clean(req.body.dateTo)
      });
      const selected = (result.records || []).slice(0, maxDetails);
      const detailed = await Promise.all(selected.map(async a => {
        try { return await getAwardDetail(a.award_number, a.source_url); }
        catch (e) { return {...a, detail_error:e.message}; }
      }));
      const source1Rows = [...detailed, ...(result.records || []).slice(maxDetails)]
        .map(a => ({ ...a, source_name: 'PhilGEPS Award Notices', source_checked_at: new Date().toISOString() }));
      gathered.push(...source1Rows);
      sourceResults.source1.count = source1Rows.length;
    } else sourceResults.source1.error = status.detail || status.message;
  } catch (error) { sourceResults.source1.error = error.message; }

  try {
    const status = await getSourceStatus('source2', checkPSPhilGEPSSource);
    sourceResults.source2.online = status.online;
    if (status.online) {
      const rows = await searchPSPhilGEPS(q, awardee, 3);
      gathered.push(...rows);
      sourceResults.source2.count = rows.length;
    } else sourceResults.source2.error = status.detail || status.message;
  } catch (error) { sourceResults.source2.error = error.message; }

  const awards = dedupeAwardRecords(gathered);
  if (!awards.length && !sourceResults.source1.online && !sourceResults.source2.online) {
    return res.status(502).json({
      error:'Both official award-notice sources are currently unavailable.',
      sources:sourceResults,
      source1Url:SOURCE1_URL, source2Url:SOURCE2_URL
    });
  }
  res.json({
    query:q || awardee, count:awards.length, total:awards.length, awards,
    sources:sourceResults,
    source:'Official PhilGEPS and PS-PhilGEPS Notice of Award pages',
    deduplication:'Records are consolidated by award number where available; otherwise by normalized project title, procuring entity, awardee and award date. Source URL and source name are retained.',
    note:'PS-PhilGEPS listing records may provide only a title and created date. Awardee and contract amount remain blank unless explicitly extracted from a source record. Missing results do not prove that a supplier has no government project history. Contract amounts are total award values, not unit prices.'
  });
});

app.get('/api/award-detail/:awardNumber', async (req,res) => {
  if (!/^\d+$/.test(req.params.awardNumber)) return res.status(400).json({error:'Invalid award notice number.'});
  try { res.json(await getAwardDetail(req.params.awardNumber)); }
  catch(e) { res.status(502).json({error:'Could not retrieve PhilGEPS award detail: '+e.message}); }
});

app.post('/api/save-awards', async (req,res) => {
  if (!readSession(req)) return res.status(401).json({error:'Administrator login required.'});
  if (!safeEqual(req.get('x-csrf-token'), readSession(req).csrf)) return res.status(403).json({error:'Security token missing or expired. Please log in again.'});
  if (!dbRequired(res)) return;
  const rows = (req.body.awards || []).map(awardShape).filter(a => a.awardee_name && a.philgeps_award_id);
  if (!rows.length) return res.status(400).json({error:'No identifiable PhilGEPS award records to save.'});
  const {data,error} = await supabase.from('government_awards').upsert(rows, {onConflict:'philgeps_award_id'}).select();
  if (error) return res.status(500).json({error:error.message});
  // Link already-known suppliers to their award records without creating duplicate supplier entries.
  let linked = 0;
  for (const award of rows) {
    const {data: supplier} = await supabase.from('suppliers').select('id').ilike('business_name', award.awardee_name).limit(1).maybeSingle();
    if (supplier?.id) {
      const result = await supabase.from('government_awards').update({supplier_id:supplier.id}).eq('philgeps_award_id', award.philgeps_award_id);
      if (!result.error) linked++;
    }
  }
  res.json({saved:data?.length || rows.length, linked});
});

// Dashboard metrics are calculated from saved records only.
app.get('/api/dashboard', async (_req,res) => {
  if (!dbRequired(res)) return;
  const [suppliers, awards, prices] = await Promise.all([
    supabase.from('suppliers').select('id', {count:'exact', head:true}),
    supabase.from('government_awards').select('id,contract_amount,award_date', {count:'exact'}).limit(5000),
    supabase.from('price_references').select('id', {count:'exact', head:true})
  ]);
  const error = suppliers.error || awards.error || prices.error;
  if (error) return res.status(500).json({error:error.message});
  const awardRows = awards.data || [];
  const totalValue = awardRows.reduce((sum, row) => sum + (Number(row.contract_amount) || 0), 0);
  res.json({supplier_count:suppliers.count || 0, award_count:awards.count || 0, price_count:prices.count || 0, recorded_contract_value:totalValue, recent_awards:awardRows.filter(a=>a.award_date).sort((a,b)=>new Date(b.award_date)-new Date(a.award_date)).slice(0,5)});
});

// Public contact discovery v2.6.10: use saved supplier business name only; return candidates for manual review.
function unique(values, limit=20) { return [...new Set(values.map(x=>String(x||'').trim()).filter(Boolean))].slice(0,limit); }
function decodeHtml(value) { return String(value||'').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#x27;|&#39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim(); }
function safePublicHttpUrl(value) {
  try {
    const u = new URL(value);
    if (!['http:', 'https:'].includes(u.protocol)) return null;
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') ||
        h === '0.0.0.0' || h === '::' || h === '::1' || /^127\./.test(h) ||
        /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(h) || h === 'metadata.google.internal') return null;
    return u.toString();
  } catch { return null; }
}
function extractContactCandidates(text) {
  const t=String(text||'').replace(/\[at\]|\(at\)/gi,'@').replace(/\[dot\]|\(dot\)/gi,'.');
  const emails=t.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)||[];
  const phones=t.match(/(?:\+63|0063|0)\s?(?:\(?\d{1,3}\)?[\s.-]?)?(?:\d[\s.-]?){6,10}\d/g)||[];
  const addresses=[]; const re=/(?:address|office address|business address|registered address|location)\s*[:\-]\s*([^\n|;]{12,220})/gi; let m; while((m=re.exec(t)))addresses.push(m[1].trim());
  return {emails,phones,addresses};
}
// Public contact-discovery rate limit: maximum 5 searches per IP per 15 minutes (v2.6.10).
const contactSearchLimits = new Map();
let contactDiscoveryRequestCounter = 0;
app.use('/api/contact-discovery', (req,res,next) => {
  const startedAt = Date.now();
  const requestId = `CD-${Date.now()}-${++contactDiscoveryRequestCounter}`;
  req.contactDiscoveryRequestId = requestId;
  console.info(`[contact-discovery:${requestId}] HTTP ${req.method} request received`);
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const entry = contactSearchLimits.get(ip);
  if (!entry || entry.resetAt <= now) contactSearchLimits.set(ip, {count:1, resetAt:now + 15*60*1000});
  else if (entry.count >= 5) {
    console.warn(`[contact-discovery:${requestId}] rate limited`);
    return res.status(429).json({error:'Contact search limit reached. Please try again after 15 minutes.'});
  }
  else entry.count++;
  if (contactSearchLimits.size > 5000) for (const [key,value] of contactSearchLimits) if (value.resetAt <= now) contactSearchLimits.delete(key);
  res.on('finish', () => console.info(`[contact-discovery:${requestId}] HTTP ${res.statusCode} finished in ${Date.now()-startedAt}ms`));
  next();
});

app.post('/api/contact-discovery', async (req,res) => {
  const requestId = req.contactDiscoveryRequestId || 'CD-unknown';
  const requestStartedAt = Date.now();
  const name=clean(req.body.business_name).slice(0,160);
  console.info(`[contact-discovery:${requestId}] handler started; supplier_name_present=${Boolean(name)}`);
  if(!name)return res.status(400).json({error:'Supplier name is required.'});
  const retrievedAt=new Date().toISOString(), supplier={emails:[],phones:[],addresses:[],contact_people:[],sources:[]}, agency={names:[],emails:[],phones:[],addresses:[],contact_people:[],sources:[]}, web={emails:[],phones:[],addresses:[],websites:[],contact_people:[],results:[]}, warnings=[];
  const add=(arr,v)=>{if(v&&String(v).trim())arr.push(String(v).trim());};
  try {
    let awards=[];
    if(supabase){
      // Match historical PhilGEPS notices using the saved supplier name only.
      const dbStartedAt = Date.now();
      console.info(`[contact-discovery:${requestId}] PhilGEPS database lookup started`);
      const r=await supabase.from('government_awards').select('*').ilike('awardee_name',name).order('award_date',{ascending:false}).limit(20);
      console.info(`[contact-discovery:${requestId}] PhilGEPS database lookup finished in ${Date.now()-dbStartedAt}ms; rows=${r.data?.length || 0}; error=${Boolean(r.error)}`);
      if(r.error)warnings.push(r.error.message);else awards=r.data||[];
    } else {
      console.warn(`[contact-discovery:${requestId}] Supabase client unavailable; skipping PhilGEPS database lookup`);
    }
    const detailRows=[];
    for(const a of awards.slice(0,15)){
      const num=a.award_number||a.philgeps_award_id; let d=null;
      try{
        if(num||a.source_url){
          const detailStartedAt = Date.now();
          console.info(`[contact-discovery:${requestId}] PhilGEPS notice detail fetch started; notice=${String(num||'unknown')}`);
          d=await getAwardDetail(num,a.source_url);
          console.info(`[contact-discovery:${requestId}] PhilGEPS notice detail fetch finished in ${Date.now()-detailStartedAt}ms; notice=${String(num||'unknown')}; found=${Boolean(d)}`);
        }
      }catch(e){
        console.warn(`[contact-discovery:${requestId}] PhilGEPS notice detail fetch failed; notice=${String(num||'unknown')}; error=${e.message}`);
        warnings.push(`Award notice ${num||''}: ${e.message}`);
      }
      const r={...(a.raw_record||{}),...a,...(d||{})}; detailRows.push(r);
      add(supplier.addresses,r.supplier_address||r.address||r.awardee_address); add(supplier.emails,r.supplier_email||r.awardee_email||r.email); add(supplier.phones,r.supplier_phone||r.awardee_phone||r.phone); add(supplier.contact_people,r.supplier_contact_person||r.awardee_contact_person||r.contact_person);
      add(agency.names,r.procuring_entity||r.agency_name); add(agency.addresses,r.procuring_entity_address||r.agency_address); add(agency.emails,r.procuring_entity_email||r.agency_email); add(agency.phones,r.procuring_entity_phone||r.agency_phone); add(agency.contact_people,r.procuring_entity_contact_person||r.agency_contact_person);
      const url=r.source_url||a.source_url;if(url){supplier.sources.push({title:`PhilGEPS award notice ${num||''}`,url,source_type:'PhilGEPS'});agency.sources.push({title:`PhilGEPS procuring entity ${num||''}`,url,source_type:'PhilGEPS'});}
    }
    // The saved supplier business name is the ONLY supplier-specific search input.
    // Field descriptors refine the search; saved address, contact names and agency names
    // are deliberately excluded so every supplier is searched consistently.
    const queries=[
      {field:'Business email',q:`"${name}" email`},
      {field:'Telephone',q:`"${name}" telephone OR landline`},
      {field:'Mobile',q:`"${name}" mobile OR cellphone`},
      {field:'Office address',q:`"${name}" office address OR business address`},
      {field:'Website',q:`"${name}" official website`},
      {field:'Contact person',q:`"${name}" contact person OR owner OR manager`}
    ];
    // Multi-source fallback: Google and Yahoo public search pages are attempted independently.
    const querySources=[];
    const parseGoogle = (html, field) => {
      const $ = cheerio.load(html);
      const found = [];
      $('a').each((_, el) => {
        const a=$(el), h=a.find('h3').first();
        if(!h.length) return;
        let url=a.attr('href')||'';
        try {
          const u=new URL(url,'https://www.google.com');
          if(u.hostname==='www.google.com' && u.pathname==='/url') url=u.searchParams.get('q')||u.searchParams.get('url')||'';
          else if(!/^https?:$/.test(u.protocol)) return;
        } catch { return; }
        const parent=a.closest('div.MjjYud').length?a.closest('div.MjjYud'):a.parent().parent();
        const snippet=parent.find('div.VwiC3b, div[data-sncf], span').filter((i,n)=>$(n).text().trim().length>35).first().text();
        const safeUrl=safePublicHttpUrl(url);
        if(safeUrl) found.push({title:decodeHtml(h.text()),url:safeUrl,snippet:decodeHtml(snippet),source_type:'Google public search',search_field:field});
      });
      const seen=new Set();
      return found.filter(x=>x.title&&!seen.has(x.url)&&seen.add(x.url)).slice(0,5);
    };
    const parseYahoo = (html, field) => {
      const $ = cheerio.load(html);
      const found = [];
      $('a').each((_, el) => {
        const a=$(el), h=a.find('h3').first();
        if(!h.length) return;
        let url=a.attr('href')||'';
        try {
          const u=new URL(url,'https://search.yahoo.com');
          if(u.hostname.endsWith('search.yahoo.com')) {
            const redirected=u.searchParams.get('url')||u.searchParams.get('RU')||'';
            if(redirected) url=redirected;
            else return;
          }
        } catch { return; }
        const safeUrl=safePublicHttpUrl(url);
        if(safeUrl) {
          const parent=a.closest('div.algo').length?a.closest('div.algo'):a.parent().parent();
          const snippet=parent.text();
          found.push({title:decodeHtml(h.text()),url:safeUrl,snippet:decodeHtml(snippet),source_type:'Yahoo public search',search_field:field});
        }
      });
      const seen=new Set();
      return found.filter(x=>x.title&&!seen.has(x.url)&&seen.add(x.url)).slice(0,5);
    };
    for (const item of queries) {
      const tasks = [
        (async()=>{
          const u='https://www.google.com/search?gbv=1&num=5&q='+encodeURIComponent(item.q);
          const r=await fetch(u,{headers:{'User-Agent':'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36','Accept':'text/html,application/xhtml+xml'},signal:AbortSignal.timeout(5500)});
          if(!r.ok) throw new Error('Google Search HTTP '+r.status);
          const html=(await r.text()).slice(0,500000);
          if(/unusual traffic|captcha|consent.google.com/i.test(html)) throw new Error('Google returned a consent, CAPTCHA, or automated-traffic challenge');
          return parseGoogle(html,item.field);
        })().catch(e=>{warnings.push('Google public search unavailable for '+item.field+': '+e.message);console.warn(`[contact-discovery:${requestId}] Google fallback failed; field="${item.field}"; ${e.message}`);return []; }),
        (async()=>{
          const u='https://search.yahoo.com/search?p='+encodeURIComponent(item.q);
          const r=await fetch(u,{headers:{'User-Agent':'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36','Accept':'text/html,application/xhtml+xml'},signal:AbortSignal.timeout(5500)});
          if(!r.ok) throw new Error('Yahoo Search HTTP '+r.status);
          const html=(await r.text()).slice(0,500000);
          if(/captcha|robot check|unusual traffic/i.test(html)) throw new Error('Yahoo returned an automated-traffic challenge');
          return parseYahoo(html,item.field);
        })().catch(e=>{warnings.push('Yahoo public search unavailable for '+item.field+': '+e.message);console.warn(`[contact-discovery:${requestId}] Yahoo fallback failed; field="${item.field}"; ${e.message}`);return []; })
      ];
      const results=(await Promise.all(tasks)).flat();
      let added=0;
      for(const r of results){
        const existing=web.results.find(x=>x.url===r.url);
        if(existing){ if(!existing.search_fields.includes(item.field)) existing.search_fields.push(item.field); continue; }
        r.search_fields=[item.field]; web.results.push(r); querySources.push({field:item.field,url:r.url}); added++;
      }
      console.info(`[contact-discovery:${requestId}] multi-source search completed; field="${item.field}"; results=${results.length}; new_links=${added}`);
    }
    // Inspect a small bounded set of public result pages. Timeouts are per page,
    // and failures are recorded while the remaining sources continue.
    await Promise.all(web.results.slice(0,8).map(async r=>{
      const pageStartedAt=Date.now(); let host='unknown';
      try { host=new URL(r.url).hostname; } catch {}
      try {
        const page=await fetch(r.url,{headers:{'User-Agent':'Mozilla/5.0 (compatible; CyxhunterSupplierPulse/2.6.18)'},signal:AbortSignal.timeout(4500),redirect:'follow'});
        if(!page.ok||!/(text\/html|application\/xhtml\+xml)/i.test(page.headers.get('content-type')||'')){
          r.page_check_note='Page unavailable, blocked, or not HTML.'; return;
        }
        const html=(await page.text()).slice(0,500000);
        const txt=decodeHtml(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi,' ').replace(/<[^>]+>/g,' '));
        const c=extractContactCandidates(txt);
        const cleanHost=host.replace(/^www\./,'');
        const source={title:r.title,url:r.url,source_type:r.source_type,search_field:r.search_field};
        const pushWithSource=(field,values)=>values.forEach(value=>web[field].push({value,source}));
        pushWithSource('emails',c.emails); pushWithSource('phones',c.phones); pushWithSource('addresses',c.addresses);
        const people=[]; const personRe=/(?:contact person|contact name|sales contact|account manager|owner|proprietor)\s*[:：-]\s*([A-Z][A-Za-z.'’-]+(?:\s+[A-Z][A-Za-z.'’-]+){1,3})/g; let personMatch;
        while((personMatch=personRe.exec(txt))!==null) people.push(personMatch[1].trim());
        pushWithSource('contact_people',people);
        if(/unusual traffic|captcha|consent\\.google\\.com/i.test(html)) throw new Error('Public page returned a consent, CAPTCHA, or automated-traffic challenge');
        r.page_checked=true;
        console.info(`[contact-discovery:${requestId}] public page checked; host=${host}; elapsed=${Date.now()-pageStartedAt}ms; emails=${c.emails.length}; phones=${c.phones.length}; addresses=${c.addresses.length}`);
      } catch(e) {
        r.page_check_note='Public page timed out or blocked.';
        console.warn(`[contact-discovery:${requestId}] public page failed; host=${host}; ${e.name}: ${e.message}`);
      }
    }));
    const snippet=extractContactCandidates(web.results.map(x=>x.title+' '+x.snippet).join('\n'));
    // Google Maps is provided as a direct supplier-name search link.
    // Do not scrape Maps pages: listings and contact details must be checked by an administrator.
    const googleSearchUrl='https://www.google.com/search?q='+encodeURIComponent('"'+name+'" supplier Philippines contact email telephone address website');
    const googleSearchSource={title:`Google.com search for ${name}`,url:googleSearchUrl,source_type:'Google.com search link',search_field:'Manual Google web search'};
    const googleMapsUrl='https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(name);
    const mapsSource={title:`Google Maps search for ${name}`,url:googleMapsUrl,source_type:'Google Maps search link',search_field:'Business location and public listing'};
    const publicDirectorySources = [
      {title:`Philippine Business Databank search for ${name}`,url:'https://www.google.com/search?q='+encodeURIComponent('site:databank.business.gov.ph "'+name+'"'),source_type:'Philippine Business Databank search link',search_field:'Business identity'},
      {title:`DTI NegosyoKonek search for ${name}`,url:'https://www.google.com/search?q='+encodeURIComponent('site:negosyokonek.dti.gov.ph "'+name+'"'),source_type:'DTI NegosyoKonek search link',search_field:'Business identity'},
      {title:`DTI BNRS search for ${name}`,url:'https://www.google.com/search?q='+encodeURIComponent('site:bnrs.dti.gov.ph "'+name+'"'),source_type:'DTI BNRS search link',search_field:'Business name'},
      {title:`Yellow Pages Philippines search for ${name}`,url:'https://www.google.com/search?q='+encodeURIComponent('site:yellow-pages.ph "'+name+'"'),source_type:'Yellow Pages Philippines search link',search_field:'Business contact details'},
      {title:`BusinessList Philippines search for ${name}`,url:'https://www.google.com/search?q='+encodeURIComponent('site:businesslist.ph "'+name+'"'),source_type:'BusinessList Philippines search link',search_field:'Business contact details'},
      {title:`Public Facebook business-page search for ${name}`,url:'https://www.google.com/search?q='+encodeURIComponent('site:facebook.com "'+name+'"'),source_type:'Public Facebook search link',search_field:'Public business page'},
      {title:`Public LinkedIn company search for ${name}`,url:'https://www.google.com/search?q='+encodeURIComponent('site:linkedin.com/company "'+name+'"'),source_type:'Public LinkedIn search link',search_field:'Company profile'},
      {title:`Alibaba supplier search for ${name}`,url:'https://www.alibaba.com/trade/search?SearchText='+encodeURIComponent(name),source_type:'Alibaba search link',search_field:'Supplier directory'},
      {title:`Global Sources supplier search for ${name}`,url:'https://www.globalsources.com/searchList?query='+encodeURIComponent(name),source_type:'Global Sources search link',search_field:'Supplier directory'}
    ];
    const philgepsAwardSearchSource={title:`PhilGEPS Award Notices search for ${name}`,url:'https://philgeps.gov.ph/Indexes/getAmpAwardNotices',source_type:'Official PhilGEPS Award Notices',search_field:'Government award notices'};
    const sources=[...supplier.sources,...agency.sources,...web.results.map(r=>({title:r.title||'Public web result',url:r.url,source_type:r.source_type,search_field:r.search_field})),philgepsAwardSearchSource,googleSearchSource,mapsSource,...publicDirectorySources];
    const normaliseFound=(items)=>{const seen=new Set();return items.filter(x=>{const key=String(x.value||'').toLowerCase();if(!key||seen.has(key))return false;seen.add(key);return true;}).map(x=>({value:x.value,source:x.source||null}));};
    const allPhoneItems=normaliseFound([...supplier.phones.map(value=>({value,source:supplier.sources[0]||null})),...web.phones]);
    const mobileItems=allPhoneItems.filter(x=>/^(?:\+?63|0)?9\d{9}$/.test(String(x.value).replace(/[\s().-]/g,'')));
    const telephoneItems=allPhoneItems.filter(x=>!mobileItems.includes(x));
    const emailItems=normaliseFound([...supplier.emails.map(value=>({value,source:supplier.sources[0]||null})),...web.emails,...snippet.emails.map(value=>({value,source:null}))]);
    const addressItems=normaliseFound([...supplier.addresses.map(value=>({value,source:supplier.sources[0]||null})),...web.addresses,...snippet.addresses.map(value=>({value,source:null}))]);
    const websiteItems=normaliseFound(web.websites);
    const candidates={emails:emailItems.map(x=>x.value),email_details:emailItems,phones:allPhoneItems.map(x=>x.value),telephone:telephoneItems.map(x=>x.value),telephone_details:telephoneItems,mobile:mobileItems.map(x=>x.value),mobile_details:mobileItems,addresses:addressItems.map(x=>x.value),address_details:addressItems,websites:websiteItems.map(x=>x.value),website_details:websiteItems,contact_people:unique([...supplier.contact_people,...web.contact_people.map(x=>x.value)]),contact_person_details:normaliseFound([...supplier.contact_people.map(value=>({value,source:supplier.sources[0]||null})),...web.contact_people]),agencies:unique(agency.names),agency_emails:unique(agency.emails),agency_phones:unique(agency.phones),agency_addresses:unique(agency.addresses),agency_contact_people:unique(agency.contact_people)};
    // Do not write discovered details to the database here. The frontend presents
    // candidates to the user, who can review and save them manually in the supplier editor.
    console.info(`[contact-discovery:${requestId}] completed in ${Date.now()-requestStartedAt}ms; philgeps_rows=${awards.length}; notices_opened=${detailRows.length}; queries=${queries.length}; web_results=${web.results.length}; emails=${candidates.emails.length}; telephones=${candidates.telephone.length}; mobiles=${candidates.mobile.length}; addresses=${candidates.addresses.length}; websites=${candidates.websites.length}; contact_people=${candidates.contact_people.length}; warnings=${warnings.length}`);
    res.json({supplier_name:name,retrieved_at:retrievedAt,source_summary:{philgeps_award_records:awards.length,philgeps_notices_opened:detailRows.length,public_search_queries:queries.length,search_engines:['Google public search (best effort)','Yahoo public search (best effort)','Google.com direct search link','Google Maps search link','PhilGEPS','Philippine public directory search links'],public_web_results:web.results.length},candidates,results:web.results,sources,warnings,notice:'Public-source contact details are candidate information only. Nothing is saved automatically; review and confirm each value before saving it in the supplier editor.'});
  }catch(e){
    console.error(`[contact-discovery:${requestId}] fatal error after ${Date.now()-requestStartedAt}ms; name=${e.name}; error=${e.stack||e.message}`);
    res.status(500).json({error:'Contact discovery failed: '+e.message,warnings});
  }
});

// Public supplier submissions are isolated from the approved Supplier Pool.
const submissionFields=['business_name','business_category','address','email','phone','website','contact_person','contact_source_url','notes'];
function submissionPayload(body={}) {
  const out={}; for(const k of submissionFields) out[k]=clean(body[k]).slice(0,k==='notes'?3000:500)||null;
  return out;
}
app.post('/api/supplier-submissions', async (req,res) => {
  if(!dbRequired(res)) return;
  const row=submissionPayload(req.body||{});
  if(!row.business_name) return res.status(400).json({error:'Supplier name is required.'});
  row.status='Pending'; row.submitted_at=new Date().toISOString(); row.submission_type=clean(req.body?.submission_type)==='update'?'update':'new';
  const {data,error}=await supabase.from('supplier_submissions').insert(row).select('id,business_name,status,submitted_at').single();
  if(error) return res.status(500).json({error:'Could not submit supplier record. Confirm the Version 2.6.18 staging database migration was applied. '+error.message});
  res.status(201).json(data);
});
app.get('/api/supplier-submissions', requireAdmin, async (_req,res) => {
  if(!dbRequired(res)) return;
  const {data,error}=await supabase.from('supplier_submissions').select('*').eq('status','Pending').order('submitted_at',{ascending:true}).limit(200);
  if(error) return res.status(500).json({error:error.message}); res.json(data||[]);
});
app.post('/api/supplier-submissions/:id/review', requireAdmin, async (req,res) => {
  if(!dbRequired(res)) return;
  const decision=clean(req.body?.decision);
  if(!['approve','reject'].includes(decision)) return res.status(400).json({error:'Decision must be approve or reject.'});
  const {data:sub,error:loadError}=await supabase.from('supplier_submissions').select('*').eq('id',req.params.id).eq('status','Pending').single();
  if(loadError||!sub) return res.status(404).json({error:'Pending submission not found or already reviewed.'});
  if(decision==='reject') {
    const {data,error}=await supabase.from('supplier_submissions').update({status:'Rejected',reviewed_at:new Date().toISOString(),reviewer_note:clean(req.body?.reviewer_note)||null}).eq('id',sub.id).select().single();
    if(error) return res.status(500).json({error:error.message}); return res.json({status:'Rejected',submission:data});
  }
  const row={}; for(const k of submissionFields) if(sub[k]!==undefined && sub[k]!==null && String(sub[k]).trim()!=='') row[k]=sub[k];
  row.verification_status='Unverified'; row.verified_by=null; row.verification_method=null; row.verification_reference=null; row.verification_date=null;
  const {data:existing,error:findError}=await supabase.from('suppliers').select('id').ilike('business_name',sub.business_name).limit(1).maybeSingle();
  if(findError) return res.status(500).json({error:findError.message});
  const saved=existing ? await supabase.from('suppliers').update({...row,updated_at:new Date().toISOString()}).eq('id',existing.id).select().single() : await supabase.from('suppliers').insert(row).select().single();
  if(saved.error) return res.status(500).json({error:saved.error.message});
  const {error:reviewError}=await supabase.from('supplier_submissions').update({status:'Approved',reviewed_at:new Date().toISOString(),reviewer_note:clean(req.body?.reviewer_note)||null,approved_supplier_id:saved.data.id}).eq('id',sub.id);
  if(reviewError) return res.status(500).json({error:'Supplier was saved, but submission status update failed: '+reviewError.message});
  res.json({status:'Approved',supplier:saved.data});
});

// Supplier profile combines the saved supplier record with its recorded PhilGEPS awards.
app.get('/api/suppliers/:id/profile', async (req,res) => {
  if (!dbRequired(res)) return;
  const {data:supplier,error} = await supabase.from('suppliers').select('*').eq('id',req.params.id).single();
  if (error) return res.status(404).json({error:error.message});
  const {data:awards,error:awardError} = await supabase.from('government_awards').select('*').ilike('awardee_name',supplier.business_name).order('award_date',{ascending:false}).limit(500);
  if (awardError) return res.status(500).json({error:awardError.message});
  const rows=awards||[];
  res.json({supplier,awards:rows,award_count:rows.length,total_contract_value:rows.reduce((n,a)=>n+(Number(a.contract_amount)||0),0),agencies:[...new Set(rows.map(a=>a.procuring_entity).filter(Boolean))]});
});

// CSV exports use only records already saved in this application's database.
function csvCell(value) { const s=String(value ?? ''); return '"'+s.replace(/"/g,'""')+'"'; }
app.get('/api/export/suppliers.csv', async (_req,res) => {
  if (!dbRequired(res)) return;
  const {data,error}=await supabase.from('suppliers').select('*').order('business_name').limit(5000);
  if(error)return res.status(500).json({error:error.message});
  const cols=['business_name','business_category','address','email','phone','website','contact_person','contact_source_url','contact_verified','notes'];
  const csv=[cols.join(','),...(data||[]).map(r=>cols.map(c=>csvCell(r[c])).join(','))].join('\r\n');
  res.setHeader('Content-Type','text/csv; charset=utf-8');res.setHeader('Content-Disposition','attachment; filename="cyxhunter-suppliers.csv"');res.send('\ufeff'+csv);
});
app.get('/api/export/awards.csv', async (_req,res) => {
  if (!dbRequired(res)) return;
  const {data,error}=await supabase.from('government_awards').select('*').order('award_date',{ascending:false}).limit(5000);
  if(error)return res.status(500).json({error:error.message});
  const cols=['award_number','project_title','awardee_name','procuring_entity','contract_amount','currency','award_date','status','source_url'];
  const csv=[cols.join(','),...(data||[]).map(r=>cols.map(c=>csvCell(r[c])).join(','))].join('\r\n');
  res.setHeader('Content-Type','text/csv; charset=utf-8');res.setHeader('Content-Disposition','attachment; filename="cyxhunter-government-awards.csv"');res.send('\ufeff'+csv);
});

app.get('/api/suppliers', async (req,res) => {
  if (!dbRequired(res)) return;
  const q = clean(req.query.q);
  let query = supabase.from('suppliers').select('*').order('business_name').limit(500);
  if (q) query = query.ilike('business_name', `%${q}%`);
  const {data,error} = await query;
  if (error) return res.status(500).json({error:error.message});
  res.json(data);
});
app.post('/api/suppliers', async (req,res) => {
  if (!readSession(req)) return res.status(401).json({error:'Administrator login required.'});
  if (!safeEqual(req.get('x-csrf-token'), readSession(req).csrf)) return res.status(403).json({error:'Security token missing or expired. Please log in again.'});
  if (!dbRequired(res)) return;
  const b = req.body;
  if (!clean(b.business_name)) return res.status(400).json({error:'Business name is required.'});
  const row = Object.fromEntries(['business_name','business_category','address','email','phone','website','contact_person','contact_source_url','notes','verification_status','verified_by','verification_method','verification_reference'].map(k=>[k,clean(b[k])||null]));
  row.verification_status = ['Independently Verified','Source Verified','Partially Verified','Unverified'].includes(row.verification_status) ? row.verification_status : 'Unverified';
  row.verification_date = clean(b.verification_date) || null;
  row.contact_verified = row.verification_status === 'Independently Verified';
  row.contact_verified_at = row.contact_verified ? new Date().toISOString() : null;
  const {data:existing,error:lookupError} = await supabase.from('suppliers').select('id').ilike('business_name', row.business_name).limit(1).maybeSingle();
  if (lookupError) return res.status(500).json({error:lookupError.message});
  const result = existing
    ? await supabase.from('suppliers').update({...row, updated_at:new Date().toISOString()}).eq('id', existing.id).select().single()
    : await supabase.from('suppliers').insert(row).select().single();
  if (result.error) return res.status(500).json({error:result.error.message});
  res.json(result.data);
});
app.get('/api/suppliers/:id', async (req,res) => {
  if (!dbRequired(res)) return;
  const {data,error} = await supabase.from('suppliers').select('*').eq('id',req.params.id).single();
  if (error) return res.status(404).json({error:error.message});
  res.json(data);
});

app.put('/api/suppliers/:id', async (req,res) => {
  if (!readSession(req)) return res.status(401).json({error:'Administrator login required.'});
  if (!safeEqual(req.get('x-csrf-token'), readSession(req).csrf)) return res.status(403).json({error:'Security token missing or expired. Please log in again.'});
  if (!dbRequired(res)) return;
  const b = req.body || {};
  if (!clean(b.business_name)) return res.status(400).json({error:'Business name is required.'});
  const status = clean(b.verification_status) || 'Unverified';
  if (!['Independently Verified','Source Verified','Partially Verified','Unverified'].includes(status)) return res.status(400).json({error:'Invalid verification status.'});
  const row = Object.fromEntries(['business_name','business_category','address','email','phone','website','contact_person','contact_source_url','notes','verified_by','verification_method','verification_reference'].map(k=>[k,clean(b[k])||null]));
  row.verification_status = status;
  row.verification_date = clean(b.verification_date) || null;
  row.contact_verified = status === 'Independently Verified';
  row.contact_verified_at = row.contact_verified ? new Date().toISOString() : null;
  row.updated_at = new Date().toISOString();
  const {data,error} = await supabase.from('suppliers').update(row).eq('id',req.params.id).select().single();
  if (error) return res.status(500).json({error:error.message});
  res.json(data);
});

app.delete('/api/suppliers/:id', async (req,res) => {
  if (!readSession(req)) return res.status(401).json({error:'Administrator login required.'});
  if (!safeEqual(req.get('x-csrf-token'), readSession(req).csrf)) return res.status(403).json({error:'Security token missing or expired. Please log in again.'});
  if (!dbRequired(res)) return;
  const { error } = await supabase.from('suppliers').delete().eq('id', req.params.id);
  if (error) return res.status(500).json({error:error.message});
  res.json({deleted:true});
});
app.post('/api/prices', async (req,res) => {
  if (!readSession(req)) return res.status(401).json({error:'Administrator login required.'});
  if (!safeEqual(req.get('x-csrf-token'), readSession(req).csrf)) return res.status(403).json({error:'Security token missing or expired. Please log in again.'});
  if (!dbRequired(res)) return;
  const b=req.body;
  if (!clean(b.item_name) || !(Number(b.unit_price)>0)) return res.status(400).json({error:'Item name and positive unit price are required.'});
  const row={item_name:clean(b.item_name),specifications:clean(b.specifications),unit:clean(b.unit),unit_price:Number(b.unit_price),quantity:Number(b.quantity)||null,price_type:clean(b.price_type)||'Supplier quotation',source_name:clean(b.source_name),source_url:clean(b.source_url),observed_at:b.observed_at||new Date().toISOString().slice(0,10),notes:clean(b.notes)};
  const {data,error}=await supabase.from('price_references').insert(row).select().single();
  if(error)return res.status(500).json({error:error.message});
  res.json(data);
});
app.get('/api/prices', async (req,res) => {
  if(!dbRequired(res))return;
  const q=clean(req.query.q);
  let query=supabase.from('price_references').select('*').order('observed_at',{ascending:false}).limit(500);
  if(q)query=query.ilike('item_name',`%${q}%`);
  const {data,error}=await query;
  if(error)return res.status(500).json({error:error.message});
  const prices=(data||[]).map(x=>Number(x.unit_price)).filter(x=>x>0).sort((a,b)=>a-b);
  const median=prices.length ? (prices.length%2 ? prices[(prices.length-1)/2] : (prices[prices.length/2-1]+prices[prices.length/2])/2) : null;
  res.json({records:data||[],summary:prices.length?{count:prices.length,low:prices[0],median,high:prices[prices.length-1]}:null,note:'Estimates use saved comparable unit-price evidence only. Check specifications, unit of measure, VAT, delivery and date before using in an official estimate.'});
});
app.get('/api/awards', async (req,res) => {
  if(!dbRequired(res))return;
  const q=clean(req.query.q);
  let query=supabase.from('government_awards').select('*').order('award_date',{ascending:false}).limit(500);
  if(q)query=query.ilike('awardee_name',`%${q}%`);
  const {data,error}=await query;
  if(error)return res.status(500).json({error:error.message});
  res.json(data||[]);
});


// Free public-web price discovery v2.4.1: Philippine-first search, verified price evidence, and transparent 20% estimate adjustment.
function priceDecodeHtml(value) {
  return String(value || '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}
function priceSafeUrl(value) {
  try {
    const u = new URL(value);
    if (!['http:', 'https:'].includes(u.protocol)) return null;
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') ||
        h === '0.0.0.0' || h === '::1' || /^127\./.test(h) || /^10\./.test(h) ||
        /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)) return null;
    return u.toString();
  } catch { return null; }
}
const PRICE_CURRENCIES = new Set(['PHP','USD','EUR','GBP','JPY','CNY','HKD','SGD','AUD','CAD','CHF','KRW','INR','IDR','MYR','THB','VND','TWD','AED','SAR','NZD','BRL','MXN','ZAR','SEK','NOK','DKK','PLN','TRY','RUB']);
function priceAmount(value) {
  if (typeof value === 'number') return value;
  let s = String(value || '').replace(/[^0-9,.-]/g, '').trim();
  if (!s) return NaN;
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s=s.replace(/,/g,'');
  else if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s=s.replace(/\./g,'').replace(',','.');
  else if (s.includes(',') && !s.includes('.')) s=s.replace(',', '.');
  else s=s.replace(/,/g,'');
  return Number(s);
}
function priceCurrencyFromText(text) {
  const s=String(text||'');
  const code=s.match(/\b(PHP|PhP|USD|US\s*Dollars?|EUR|GBP|JPY|CNY|RMB|HKD|SGD|AUD|CAD|CHF|KRW|INR|IDR|MYR|THB|VND|TWD|AED|SAR|NZD|BRL|MXN|ZAR|SEK|NOK|DKK|PLN|TRY|RUB)\b/i);
  if(code){const c=code[1].toUpperCase().replace(/\s+/g,'');return c==='RMB'?'CNY':c.startsWith('US')?'USD':c;}
  if(/₱/.test(s))return 'PHP'; if(/€/.test(s))return 'EUR'; if(/£/.test(s))return 'GBP';
  if(/₩/.test(s))return 'KRW'; if(/₹/.test(s))return 'INR'; if(/฿/.test(s))return 'THB';
  if(/₫/.test(s))return 'VND'; if(/د\.إ/.test(s))return 'AED';
  if(/¥/.test(s))return 'JPY';
  if(/\$/.test(s))return 'USD';
  return null;
}
function priceNormalizeWords(value) {
  return String(value || '').toLowerCase().replace(/&amp;/g,' and ').match(/[a-z0-9]+/g) || [];
}
function priceTitleMatches(item, title) {
  const wanted=[...new Set(priceNormalizeWords(item))].filter(t=>t.length>1);
  const actual=new Set(priceNormalizeWords(title));
  if (!wanted.length || !actual.size) return false;
  // Model/part-number tokens containing digits are mandatory: this prevents a
  // different product or a generic home page from being treated as a match.
  const modelTokens=wanted.filter(t=>/\d/.test(t));
  if (modelTokens.some(t=>!actual.has(t))) return false;
  const matched=wanted.filter(t=>actual.has(t)).length;
  const score=matched/wanted.length;
  return score >= (modelTokens.length ? 0.5 : 0.6) && matched >= Math.min(2,wanted.length);
}
function priceExtractJsonProducts(html) {
  const found=[];
  const scripts=String(html||'').match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi)||[];
  function visit(x){
    if(!x)return;
    if(Array.isArray(x))return x.forEach(visit);
    if(typeof x!=='object')return;
    const types=Array.isArray(x['@type'])?x['@type']:[x['@type']];
    if(types.some(t=>String(t).toLowerCase()==='product')){
      const offers=Array.isArray(x.offers)?x.offers:[x.offers||{}];
      for(const offer of offers){
        const price=priceAmount(offer.price??offer.lowPrice??offer.priceSpecification?.price);
        const currency=String(offer.priceCurrency||offer.priceSpecification?.priceCurrency||'').toUpperCase();
        const availability=String(offer.availability||'').toLowerCase();
        if(price>0&&price<100000000&&PRICE_CURRENCIES.has(currency)&&(!availability||/instock|limitedavailability|available/.test(availability)))
          found.push({name:x.name||'',price,currency,seller:offer.seller?.name||'',evidence_type:'Product structured data (schema.org)'});
      }
    }
    if(x['@graph'])visit(x['@graph']); if(x.itemListElement)visit(x.itemListElement);
  }
  for(const block of scripts){const raw=block.replace(/^<script[^>]*>/i,'').replace(/<\/script>$/i,'');try{visit(JSON.parse(raw));}catch{}}
  return found;
}
function priceExtractMeta(html){
  const tags=String(html||'').match(/<meta\b[^>]*>/gi)||[],meta={};
  for(const tag of tags){const key=(tag.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i)||[])[1];const value=(tag.match(/\bcontent\s*=\s*["']([^"']+)["']/i)||[])[1];if(key&&value)meta[key.toLowerCase()]=priceDecodeHtml(value);}
  const amount=priceAmount(meta['product:price:amount']||meta['og:price:amount']||meta['price']);
  const currency=String(meta['product:price:currency']||meta['og:price:currency']||meta['pricecurrency']||'').toUpperCase();
  const availability=String(meta['product:availability']||meta['og:availability']||'').toLowerCase();
  return amount>0&&amount<100000000&&PRICE_CURRENCIES.has(currency)&&(!availability||/instock|available/.test(availability))
    ?[{name:meta['og:title']||meta['twitter:title']||'',price:amount,currency,seller:'',evidence_type:'Open Graph product price metadata'}]:[];
}
function priceExtractVisibleText(html){
  const text=priceDecodeHtml(String(html||'').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi,' ').replace(/<[^>]+>/g,' '));
  const found=[];
  const re=/(PHP|PhP|USD|EUR|GBP|JPY|CNY|RMB|HKD|SGD|AUD|CAD|CHF|KRW|INR|IDR|MYR|THB|VND|TWD|AED|SAR|NZD|BRL|MXN|ZAR|SEK|NOK|DKK|PLN|TRY|RUB|₱|€|£|¥|₹|₩|฿|₫|\$)\s*([0-9][0-9,.]*(?:\.[0-9]{1,2})?)|([0-9][0-9,.]*(?:\.[0-9]{1,2})?)\s*(PHP|PhP|USD|EUR|GBP|JPY|CNY|RMB|HKD|SGD|AUD|CAD|CHF|KRW|INR|IDR|MYR|THB|VND|TWD|AED|SAR|NZD|BRL|MXN|ZAR|SEK|NOK|DKK|PLN|TRY|RUB)\b/gi;
  let m;while((m=re.exec(text))!==null&&found.length<4){const token=m[1]||m[4];const currency=priceCurrencyFromText(token);const amount=priceAmount(m[2]||m[3]);if(currency&&amount>0&&amount<100000000)found.push({name:'',price:amount,currency,seller:'',evidence_type:'Explicit currency and amount in visible page text'});}
  return found;
}
async function priceFetchPublicPage(startUrl){
  let url=priceSafeUrl(startUrl);if(!url)return null;
  for(let hop=0;hop<4;hop++){
    const response=await fetch(url,{redirect:'manual',headers:{'User-Agent':'Mozilla/5.0 (compatible; CyxhunterSupplierPulse/2.3.2)','Accept':'text/html'},signal:AbortSignal.timeout(8000)});
    if([301,302,303,307,308].includes(response.status)){const next=response.headers.get('location');if(!next)return null;url=priceSafeUrl(new URL(next,url).toString());if(!url)return null;continue;}
    if(!response.ok||!(response.headers.get('content-type')||'').toLowerCase().includes('text/html'))return null;
    return {html:(await response.text()).slice(0,1200000),url};
  }return null;
}
function parsePriceSearchLinks(html,engine){
  const $=cheerio.load(String(html||''));
  const out=[];
  $('a').each((_,el)=>{
    const a=$(el), h=a.find('h3').first();
    if(!h.length)return;
    let url=a.attr('href')||'';
    try{
      const u=new URL(url,engine==='yahoo'?'https://search.yahoo.com':'https://www.google.com');
      if(engine==='yahoo' && u.hostname.endsWith('search.yahoo.com')){
        url=u.searchParams.get('url')||u.searchParams.get('RU')||'';
      }else if(engine==='google' && u.hostname==='www.google.com' && u.pathname==='/url'){
        url=u.searchParams.get('q')||u.searchParams.get('url')||'';
      }else if(!/^https?:$/.test(u.protocol))return;
    }catch{return;}
    url=priceSafeUrl(url);
    const title=priceDecodeHtml(h.text());
    if(url&&title&&!out.some(x=>x.url===url))out.push({url,title,engine});
  });
  return out.slice(0,8);
}
async function priceSearchEngine(engine,query){
  const base=engine==='yahoo'?'https://search.yahoo.com/search?p=':'https://www.google.com/search?gbv=1&num=8&q=';
  const url=base+encodeURIComponent(query);
  const r=await fetch(url,{headers:{'User-Agent':'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36','Accept':'text/html,application/xhtml+xml'},signal:AbortSignal.timeout(10000)});
  if(!r.ok)throw new Error(engine+' HTTP '+r.status);
  const html=await r.text();
  if(/captcha|robot check|unusual traffic|consent\.google\.com/i.test(html))throw new Error(engine+' returned a CAPTCHA or automated-traffic challenge');
  return parsePriceSearchLinks(html,engine);
}
async function getPhpRate(currency){
  if(currency==='PHP')return {rate:1,date:new Date().toISOString().slice(0,10),source:'No conversion needed'};
  const url=`https://api.frankfurter.dev/v2/rate/${encodeURIComponent(currency)}/PHP`;
  const r=await fetch(url,{headers:{'Accept':'application/json'},signal:AbortSignal.timeout(8000)});
  if(!r.ok)throw new Error('No published '+currency+'/PHP reference rate available');
  const d=await r.json();if(!(Number(d.rate)>0)||!d.date)throw new Error('Invalid exchange-rate response');
  return {rate:Number(d.rate),date:d.date,source:'Frankfurter reference exchange rates',url};
}
app.post('/api/price-search',async(req,res)=>{
  const item=clean(req.body.item).slice(0,180),specifications=clean(req.body.specifications).slice(0,500),unit=clean(req.body.unit).slice(0,40);
  if(!item)return res.status(400).json({error:'Enter an item name to search.'});
  const base=[item,specifications].filter(Boolean).join(' ');
  const queries=[
    {q:`${base} Philippines price PHP supplier distributor`,region:'Philippines',priority:1},
    {q:`${base} site:.ph price PHP`,region:'Philippines',priority:1},
    {q:`${base} price manufacturer distributor international`,region:'International',priority:2},
    {q:`${base} price USD EUR GBP JPY CNY`,region:'International',priority:2}
  ];
  const warnings=[],candidates=[];
  for(const query of queries){
    for(const engine of ['google','yahoo']){
      try{const found=await priceSearchEngine(engine,query.q);for(const f of found){if(!candidates.some(x=>x.url===f.url))candidates.push({...f,search_region:query.region,priority:query.priority});}}
      catch(e){warnings.push(`${engine}: ${e.message}`);}
    }
  }
  const results=[],rateCache={};
  for(const candidate of candidates.sort((a,b)=>a.priority-b.priority).slice(0,16)){
    try{
      const page=await priceFetchPublicPage(candidate.url);if(!page)continue;
      const html=page.html;
      const pageTitle=priceDecodeHtml((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)||[])[1]||'');
      const structured=priceExtractJsonProducts(html);
      const metadata=priceExtractMeta(html);
      const visible=priceExtractVisibleText(html);
      const pageProducts=[...structured,...metadata,...visible];
      for(const product of pageProducts){
        const productTitle=priceDecodeHtml(product.name||'');
        const matchTitle=productTitle||pageTitle;
        // Never substitute a search-result snippet or the user's query as a product title.
        // A page must identify the requested item/model before any price is accepted.
        if(!priceTitleMatches(item,matchTitle))continue;
        if(!(product.price>0)||product.price>=100000000||!PRICE_CURRENCIES.has(product.currency))continue;
        if(results.some(x=>x.source_url===page.url&&x.original_price===product.price&&x.original_currency===product.currency))continue;
        let fx=null,phpPrice=null,conversionNote='';
        try{if(!rateCache[product.currency])rateCache[product.currency]=await getPhpRate(product.currency);fx=rateCache[product.currency];phpPrice=Number((product.price*fx.rate).toFixed(2));}
        catch(e){conversionNote=e.message;}
        const isPhp=product.currency==='PHP';
        results.push({
          item_name:matchTitle,original_price:product.price,original_currency:product.currency,
          unit_price:isPhp?product.price:phpPrice,currency:isPhp||phpPrice!==null?'PHP':product.currency,
          php_price:isPhp?product.price:phpPrice,exchange_rate:fx?.rate??null,
          exchange_rate_date:fx?.date??null,exchange_rate_source:fx?.source??null,
          exchange_rate_url:fx?.url??null,conversion_note:conversionNote,unit:unit||null,
          seller:product.seller||null,source_name:new URL(page.url).hostname.replace(/^www\./,''),
          source_url:page.url,observed_at:new Date().toISOString(),source_region:candidate.search_region,
          search_engine:candidate.engine,evidence_type:product.evidence_type,price_type:'Public online listing',
          verification_status:'Unverified listing — review source before use'
        });
      }
    }catch(e){warnings.push('A product page could not be checked: '+e.message);}
  }
  // Google Shopping is a best-effort final fallback only when the other public sources
  // produce no verifiable listings. It is a public search page, not an official API.
  const googleShoppingUrl='https://www.google.com/search?tbm=shop&q='+encodeURIComponent(base+' Philippines price');
  const googleShopping={attempted:false,status:'not_needed',url:googleShoppingUrl,details:'Google Shopping fallback was not needed because earlier sources returned verifiable listings.'};
  if(results.length===0){
    googleShopping.attempted=true;
    try{
      const response=await fetch(googleShoppingUrl,{headers:{'User-Agent':'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36','Accept':'text/html,application/xhtml+xml'},signal:AbortSignal.timeout(10000)});
      if(!response.ok){googleShopping.status='unavailable';googleShopping.details='Google Shopping did not permit retrieval (HTTP '+response.status+'). Open the search link to review results manually.';}
      else{
        const html=(await response.text()).slice(0,1500000);
        const title=priceDecodeHtml((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)||[])[1]||'');
        const products=[...priceExtractJsonProducts(html),...priceExtractMeta(html)];
        let extracted=0;
        for(const product of products){
          const productTitle=priceDecodeHtml(product.name||'');
          if(!productTitle||!priceTitleMatches(item,productTitle)||!(product.price>0)||!PRICE_CURRENCIES.has(product.currency))continue;
          let fx=null,phpPrice=null,conversionNote='';
          try{if(product.currency==='PHP'){fx={rate:1,date:new Date().toISOString().slice(0,10),source:'No conversion needed'};}else{fx=await getPhpRate(product.currency);}phpPrice=Number((product.price*fx.rate).toFixed(2));}
          catch(e){conversionNote=e.message;}
          const isPhp=product.currency==='PHP';
          results.push({item_name:productTitle,original_price:product.price,original_currency:product.currency,unit_price:isPhp?product.price:phpPrice,currency:isPhp||phpPrice!==null?'PHP':product.currency,php_price:isPhp?product.price:phpPrice,exchange_rate:fx?.rate??null,exchange_rate_date:fx?.date??null,exchange_rate_source:fx?.source??null,exchange_rate_url:fx?.url??null,conversion_note:conversionNote,unit:unit||null,seller:product.seller||null,source_name:'Google Shopping',source_url:googleShoppingUrl,observed_at:new Date().toISOString(),source_region:'Google Shopping fallback',search_engine:'Google Shopping public page',evidence_type:product.evidence_type+' (Google Shopping fallback)',price_type:'Public online listing',verification_status:'Unverified listing — review source before use'});
          extracted++;
        }
        if(extracted){googleShopping.status='results_extracted';googleShopping.details='Google Shopping fallback returned '+extracted+' structured product price record(s). Verify each merchant listing before use.';}
        else{googleShopping.status='no_verifiable_data';googleShopping.details='Google Shopping page was reached, but no product price with a matching product title and explicit currency could be verified automatically. Open the search link to review results manually.';}
        if(title.toLowerCase().includes('before you continue')||/unusual traffic|not a robot|captcha/i.test(html.slice(0,30000))){googleShopping.status='blocked';googleShopping.details='Google presented an access or verification page. Open the search link to review results manually.';}
      }
    }catch(e){googleShopping.status='unavailable';googleShopping.details='Google Shopping could not be retrieved automatically: '+e.message+'. Open the search link to review results manually.';}
  }
  results.sort((a,b)=>(a.php_price??Number.MAX_SAFE_INTEGER)-(b.php_price??Number.MAX_SAFE_INTEGER));
  const converted=results.filter(x=>Number.isFinite(x.php_price)).map(x=>x.php_price).sort((a,b)=>a-b);
  const median=converted.length?(converted.length%2?converted[(converted.length-1)/2]:(converted[converted.length/2-1]+converted[converted.length/2])/2):null;
  // The 20% uplift is an estimate-only layer. Original captured prices remain unchanged
  // and are the values transferred to the saved price-reference form.
  const adjusted=converted.map(value=>Number((value*1.20).toFixed(2))).sort((a,b)=>a-b);
  const adjustedMedian=adjusted.length?(adjusted.length%2?adjusted[(adjusted.length-1)/2]:(adjusted[adjusted.length/2-1]+adjusted[adjusted.length/2])/2):null;
  const resultsWithEstimate=results.map(result=>({...result,adjustment_rate:0.20,adjustment_amount_php:Number.isFinite(result.php_price)?Number((result.php_price*0.20).toFixed(2)):null,final_estimated_price_php:Number.isFinite(result.php_price)?Number((result.php_price*1.20).toFixed(2)):null}));

  // Public price search is read-only in v2.6.0. Saving a selected price is a separate admin-only action.
  const autoSave={enabled:false,attempted:0,saved:0,duplicates:0,skipped_unconverted:0,errors:[]};
  res.json({query:base,count:resultsWithEstimate.length,results:resultsWithEstimate,auto_save:autoSave,adjustment:{rate:0.20,label:'20% estimate adjustment',method:'Captured PHP-equivalent market price × 1.20',applies_to:'Final estimates only; original saved price references remain unchanged'},summary:converted.length?{low:converted[0],median,high:converted[converted.length-1],sample_count:converted.length}:null,adjusted_summary:adjusted.length?{low:adjusted[0],median:adjustedMedian,high:adjusted[adjusted.length-1],sample_count:adjusted.length}:null,confidence:converted.length>=5?'Moderate':converted.length>=2?'Low':'Insufficient evidence',sources_searched:['Google public search','Yahoo public search','Public supplier/product pages',...(googleShopping.attempted?['Google Shopping public-page fallback']:[])],google_shopping_fallback:googleShopping,exchange_rate_provider:'Frankfurter',warnings:[...new Set(warnings)].slice(0,8),source:'Free public web search and publicly accessible supplier/product pages',note:'Search prioritizes Philippine suppliers, followed by international sources. Google Shopping is attempted only when earlier sources return no verifiable listings; it is a best-effort public-page fallback, not an official API, and Google may block automated access or change its page structure. A listing is included only when its product title matches the requested item; model-number tokens must match exactly. Prices must have explicit currency evidence. Foreign prices are converted using the latest available published Frankfurter reference rate. If conversion is unavailable, the original amount and currency are retained and no PHP equivalent or adjusted PHP estimate is supplied. Rates are reference rates, not bank or remittance quotes. Public price searches do not write to the database. Administrators may save selected price references separately after reviewing the evidence. Original captured prices are saved, never the 20% adjusted estimate. Verify exact specifications, seller identity, stock, VAT, shipping, warranty and quotation validity. Online listings are indicative only and are not supplier quotations or official procurement estimates.'});
});

const port=process.env.PORT||3000;
app.listen(port,()=>console.log(`Cyxhunter Supplier Pulse listening on ${port}`));
