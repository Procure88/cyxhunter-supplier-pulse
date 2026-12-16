const cheerio = require('cheerio');
const BASE = 'https://philgeps.gov.ph';
const SEARCH_URL = `${BASE}/Indexes/getAwardNotices`;

function cookieHeader(headers) {
  const values = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [headers.get('set-cookie') || ''];
  return values.map(v => String(v).split(';')[0]).filter(Boolean).join('; ');
}
async function request(url, options = {}) {
  return fetch(url, { ...options, redirect: 'follow', signal: AbortSignal.timeout(30000), headers: {
    'User-Agent': 'Mozilla/5.0 (compatible; CyxhunterSupplierPulse/1.1)',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    ...(options.headers || {})
  }});
}
function parseToken(html) {
  const $ = cheerio.load(html);
  let token = $('input[name="_csrfToken"]').val() || $('input[name="csrfToken"]').val();
  if (!token) {
    const m = html.match(/(?:_csrfToken|csrfToken)["']?\s*[:=]\s*["']([^"']+)/i);
    token = m?.[1];
  }
  return token;
}
function text(el) { return String(el || '').replace(/\s+/g, ' ').trim(); }
function parseResults(html) {
  const $ = cheerio.load(html);
  const records = [];
  $('table tr').each((_, tr) => {
    const cells = $(tr).find('td');
    if (cells.length < 5) return;
    const link = $(cells[0]).find('a').first();
    const href = link.attr('href') || '';
    const awardNumber = text(link.text() || $(cells[0]).text());
    if (!awardNumber || !/^\d+$/.test(awardNumber)) return;
    const detailUrl = href ? new URL(href, BASE).toString() : `${BASE}/Indexes/viewAwardNotice/${encodeURIComponent(awardNumber)}`;
    records.push({
      award_number: awardNumber,
      bid_reference_number: text($(cells[1]).text()),
      project_title: text($(cells[2]).text()),
      awardee_name: text($(cells[3]).text()),
      award_date: text($(cells[4]).text()),
      source_url: detailUrl
    });
  });
  return records;
}
function findValue($, label) {
  const wanted = label.toLowerCase().replace(/[^a-z0-9]/g, '');
  let value = '';
  $('body *').each((_, el) => {
    if (value || $(el).children().length) return;
    const t = text($(el).text()).replace(/:$/, '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (t === wanted) {
      const parent = $(el).parent();
      const candidates = parent.find('span, p, div, td').toArray().map(x => text($(x).text())).filter(x => x && x.toLowerCase() !== label.toLowerCase());
      value = candidates[candidates.length - 1] || text(parent.text()).replace(new RegExp(label, 'i'), '').trim();
    }
  });
  return value;
}
function parseDetail(html, baseRecord) {
  const $ = cheerio.load(html);
  const bodyText = text($('body').text());
  const pick = (...labels) => {
    for (const label of labels) { const v = findValue($, label); if (v) return v; }
    return '';
  };
  const amountText = pick('Contract Amount');
  const budgetText = pick('Approved Budget for the Contract');
  const number = bodyText.match(/Award Notice Number\s*:?\s*(\d+)/i)?.[1] || baseRecord.award_number;
  const title = $('body').text().match(/(?:Award Notice Number\s*:?\s*\d+)[\s\S]{0,600}?\n\s*([^\n]{4,160})/i)?.[1]?.trim();
  const rows = [];
  $('table tr').each((_, tr) => {
    const cells = $(tr).find('th,td').toArray().map(c => text($(c).text()));
    if (cells.length >= 4 && cells.some(x => /UNSPSC|Quantity|UOM|Lot Name/i.test(x))) rows.push(cells);
  });
  const lineItems = [];
  $('table tr').each((_, tr) => {
    const c = $(tr).find('td').toArray().map(x => text($(x).text()));
    if (c.length >= 5 && /^\d+$/.test(c[0]) && c.length >= 6) lineItems.push({ item_no:c[0], unspsc_code:c[1], lot_name:c[2], lot_description:c[3], quantity:c[4], unit_of_measure:c[5] });
  });
  const numeric = s => { const n = Number(String(s || '').replace(/[^0-9.]/g,'')); return Number.isFinite(n) && n > 0 ? n : null; };
  return {
    ...baseRecord,
    philgeps_award_id: String(number),
    award_number: String(number),
    project_title: pick('Award Title') || baseRecord.project_title || title || '',
    procuring_entity: pick('Procuring Entity') || pick('Procuring Agency') || '',
    awardee_name: pick('Awardee') || baseRecord.awardee_name || '',
    supplier_address: pick('Address'),
    supplier_contact_person: pick('Awardee Contact Person'),
    contract_amount: numeric(amountText),
    approved_budget: numeric(budgetText),
    currency: 'PHP',
    award_date: pick('Award Date') || baseRecord.award_date || null,
    status: pick('Status') || 'Published',
    procurement_mode: pick('Mode of Procurement'),
    classification: pick('Classification'),
    business_category: pick('Business Category'),
    source_of_fund: pick('Source of Fund'),
    delivery_location: pick('Delivery/Project Location'),
    brand: pick('Brand Name'),
    model: pick('Model'),
    line_items: lineItems,
    source_url: baseRecord.source_url,
    raw_record: { extracted_from: baseRecord.source_url, line_items: lineItems }
  };
}
async function searchAwardNotices(filters = {}) {
  const first = await request(SEARCH_URL);
  if (!first.ok) throw new Error(`PhilGEPS search page returned HTTP ${first.status}`);
  const html = await first.text();
  const token = parseToken(html);
  if (!token) throw new Error('Could not locate the PhilGEPS CSRF token. The portal page may have changed.');
  const cookies = cookieHeader(first.headers);
  const form = new URLSearchParams({
    _csrfToken: token,
    searchAwardNoticeNo: filters.awardNoticeNumber || '',
    searchRefNo: filters.referenceNumber || '',
    searchLineItem: filters.query || '',
    searchAwardee: filters.awardee || '',
    searchAwardDateFrom: filters.dateFrom || '',
    searchAwardDateTo: filters.dateTo || ''
  });
  const result = await request(SEARCH_URL, { method:'POST', headers: {
    'Content-Type':'application/x-www-form-urlencoded; charset=UTF-8',
    'Origin':BASE, 'Referer':SEARCH_URL, ...(cookies ? { Cookie:cookies } : {})
  }, body:form.toString() });
  if (!result.ok) throw new Error(`PhilGEPS award search returned HTTP ${result.status}`);
  const resultHtml = await result.text();
  const records = parseResults(resultHtml);
  return { records, total: resultHtml.match(/of\s+([\d,]+)\s+total/i)?.[1] || null, html:resultHtml };
}
async function getAwardDetail(awardNumber, sourceUrl) {
  const url = sourceUrl || `${BASE}/Indexes/viewAwardNotice/${encodeURIComponent(awardNumber)}`;
  const r = await request(url, { headers:{ 'Referer':SEARCH_URL } });
  if (!r.ok) throw new Error(`Award detail ${awardNumber} returned HTTP ${r.status}`);
  return parseDetail(await r.text(), { award_number:String(awardNumber), source_url:url });
}
module.exports = { searchAwardNotices, getAwardDetail };
