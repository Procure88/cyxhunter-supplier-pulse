
const cheerio = require('cheerio');

const BASE = 'https://philgeps.gov.ph';
const SEARCH_URL = `${BASE}/Indexes/getAwardNotices`;

function cookieHeader(headers) {
  const values = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [headers.get('set-cookie') || ''];
  return values.map(v => String(v).split(';')[0]).filter(Boolean).join('; ');
}

async function request(url, options = {}) {
  return fetch(url, {
    ...options,
    redirect: 'follow',
    signal: AbortSignal.timeout(30000),
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; CyxhunterSupplierPulse/1.2)',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      ...(options.headers || {})
    }
  });
}

function cleanText(value) {
  return String(value || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseToken(html) {
  const $ = cheerio.load(html);
  let token = $('input[name="_csrfToken"]').val() || $('input[name="csrfToken"]').val();
  if (!token) {
    const match = html.match(/(?:_csrfToken|csrfToken)["']?\s*[:=]\s*["']([^"']+)/i);
    token = match?.[1];
  }
  return token;
}

function isDisclaimer(value) {
  const s = cleanText(value).toLowerCase();
  return !s || s.includes('philgeps team is not responsible') ||
    s.includes('any typographical error or misinformation') ||
    s === 'status' || s === 'published date' || s === 'view bid award notice';
}

function parseResults(html) {
  const $ = cheerio.load(html);
  const records = [];

  $('a[href*="viewAwardNotice"]').each((_, anchor) => {
    const href = $(anchor).attr('href') || '';
    const match = href.match(/viewAwardNotice\/(\d+)/i);
    if (!match) return;

    const awardNumber = match[1];
    const row = $(anchor).closest('tr');
    const cells = row.find('td');
    if (cells.length < 5) return;

    const values = cells.toArray().map(cell => cleanText($(cell).text()));
    const linkIndex = cells.toArray().findIndex(cell =>
      $(cell).find(`a[href*="${awardNumber}"]`).length > 0
    );

    const title = values[linkIndex + 2] || '';
    const awardee = values[linkIndex + 3] || '';
    const awardDate = values[linkIndex + 4] || '';

    if (isDisclaimer(title) || isDisclaimer(awardee)) return;
    if (/typographical error|misinformation/i.test(title)) return;
    if (records.some(record => record.award_number === awardNumber)) return;

    records.push({
      award_number: awardNumber,
      bid_reference_number: values[linkIndex + 1] || '',
      project_title: title,
      awardee_name: awardee,
      award_date: awardDate,
      source_url: new URL(href, BASE).toString()
    });
  });

  return records;
}

function findLabelValue($, labels) {
  const wanted = labels.map(label =>
    label.toLowerCase().replace(/[^a-z0-9]/g, '')
  );

  let found = '';

  $('label, strong, b, th, td, span, div, p').each((_, element) => {
    if (found) return;

    const node = $(element);
    if (node.children().length > 2) return;

    const labelText = cleanText(node.clone().children().remove().end().text())
      .replace(/:$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');

    if (!wanted.includes(labelText)) return;

    const nextCell = node.closest('th,td').next('td,th');
    if (nextCell.length) {
      const candidate = cleanText(nextCell.text());
      if (candidate && !isDisclaimer(candidate)) {
        found = candidate;
        return;
      }
    }

    const siblings = node.parent().children().toArray();
    const index = siblings.indexOf(element);

    for (let i = index + 1; i < Math.min(siblings.length, index + 4); i++) {
      const candidate = cleanText($(siblings[i]).text());
      const normalized = candidate.toLowerCase().replace(/[^a-z0-9]/g, '');

      if (candidate && !wanted.includes(normalized) && !isDisclaimer(candidate)) {
        found = candidate;
        return;
      }
    }

    let parent = node.parent();

    for (let depth = 0; depth < 3 && parent.length; depth++, parent = parent.parent()) {
      const direct = parent.children().toArray();
      const ownIndex = direct.findIndex(child => child === node[0]);

      if (ownIndex >= 0 && ownIndex + 1 < direct.length) {
        const candidate = cleanText($(direct[ownIndex + 1]).text());
        if (candidate && !isDisclaimer(candidate)) {
          found = candidate;
          return;
        }
      }

      const pieces = direct.map(child => cleanText($(child).text())).filter(Boolean);

      if (pieces.length >= 2 && pieces.length <= 5) {
        const labelIndex = pieces.findIndex(piece =>
          wanted.includes(piece.replace(/:$/, '').toLowerCase().replace(/[^a-z0-9]/g, ''))
        );

        if (labelIndex >= 0 && pieces[labelIndex + 1] && !isDisclaimer(pieces[labelIndex + 1])) {
          found = pieces[labelIndex + 1];
          return;
        }
      }
    }
  });

  return found;
}

function parseDetail(html, baseRecord = {}) {
  const $ = cheerio.load(html);
  const bodyText = cleanText($('body').text());
  const pick = (...labels) => findLabelValue($, labels);

  const heading = cleanText(
    $('h1,h2,h3,h4').toArray().map(el => $(el).text()).join(' ')
  );

  const number =
    bodyText.match(/Award Notice Number\s*:?\s*(\d+)/i)?.[1] ||
    baseRecord.award_number || '';

  let procuringEntity = pick('Procuring Entity', 'Procuring Agency');

  if (!procuringEntity) {
    const candidates = $('body').find('strong,b,h3,h4').toArray()
      .map(el => cleanText($(el).text()))
      .filter(value =>
        value.length > 8 &&
        value.length < 180 &&
        /[A-Z]/.test(value) &&
        !/PHILGEPS|STATUS|AWARD NOTICE NUMBER|DISCLAIMER/i.test(value)
      );

    procuringEntity = candidates.find(value =>
      /PROCUREMENT|OFFICE|DEPARTMENT|CITY|MUNICIPAL|UNIVERSITY|HOSPITAL|AUTHORITY|BUREAU|CENTER|CENTRE/i.test(value)
    ) || '';
  }

  let projectTitle = pick('Award Title', 'Project Title');

  if (!projectTitle) {
    const titleMatch = bodyText.match(
      /(?:Award Type\s*:?\s*Award Notice)[\s\S]{0,500}?\b([A-Z0-9][^:]{8,150})\b(?:Awardee|Contract Amount|Award Date)/i
    );
    projectTitle = titleMatch?.[1] || '';
  }

  const amountText = pick('Contract Amount', 'Award Amount');
  const budgetText = pick('Approved Budget for the Contract', 'ABC');

  const numeric = value => {
    const match = String(value || '').replace(/,/g, '')
      .match(/(?:PHP|Php|₱)?\s*([0-9]+(?:\.[0-9]{1,2})?)/i);

    if (!match) return null;
    const amount = Number(match[1]);
    return Number.isFinite(amount) && amount > 0 ? amount : null;
  };

  const lineItems = [];

  $('table tr').each((_, tr) => {
    const cells = $(tr).find('th,td').toArray()
      .map(cell => cleanText($(cell).text()));

    if (cells.length >= 6 && /^\d+$/.test(cells[0]) && /\d/.test(cells[1])) {
      lineItems.push({
        item_no: cells[0],
        unspsc_code: cells[1],
        lot_name: cells[2],
        lot_description: cells[3],
        quantity: cells[4],
        unit_of_measure: cells[5]
      });
    }
  });

  const awardee = pick('Awardee', 'Awardee Name') || baseRecord.awardee_name || '';
  const title = cleanText(projectTitle || baseRecord.project_title || '');
  const safeTitle = isDisclaimer(title) ? '' : title;
  const awardDate = pick('Award Date') || baseRecord.award_date || null;

  return {
    ...baseRecord,
    philgeps_award_id: String(number),
    award_number: String(number),
    project_title: safeTitle,
    procuring_entity: procuringEntity,
    awardee_name: isDisclaimer(awardee) ? '' : awardee,
    supplier_address: pick('Address', 'Awardee Address'),
    supplier_contact_person: pick('Awardee Contact Person', 'Contact Person'),
    contract_amount: numeric(amountText),
    approved_budget: numeric(budgetText),
    currency: 'PHP',
    award_date: awardDate,
    status: pick('Status') || 'Published',
    procurement_mode: pick('Mode of Procurement'),
    classification: pick('Classification'),
    business_category: pick('Business Category'),
    source_of_fund: pick('Source of Fund'),
    delivery_location: pick('Delivery/Project Location'),
    brand: pick('Brand Name'),
    model: pick('Model'),
    line_items: lineItems,
    source_url: baseRecord.source_url ||
      `${BASE}/Indexes/viewAwardNotice/${encodeURIComponent(number)}`,
    raw_record: {
      extracted_from: baseRecord.source_url || '',
      heading,
      line_items: lineItems
    }
  };
}

async function searchAwardNotices(filters = {}) {
  const first = await request(SEARCH_URL);

  if (!first.ok) {
    throw new Error(`PhilGEPS search page returned HTTP ${first.status}`);
  }

  const html = await first.text();
  const token = parseToken(html);

  if (!token) {
    throw new Error('Could not locate the PhilGEPS CSRF token. The portal page may have changed.');
  }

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

  const result = await request(SEARCH_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'Origin': BASE,
      'Referer': SEARCH_URL,
      ...(cookies ? { Cookie: cookies } : {})
    },
    body: form.toString()
  });

  if (!result.ok) {
    throw new Error(`PhilGEPS award search returned HTTP ${result.status}`);
  }

  const resultHtml = await result.text();

  const records = parseResults(resultHtml).filter(record =>
    /^\d+$/.test(record.award_number) &&
    record.project_title &&
    record.awardee_name
  );

  return {
    records,
    total: resultHtml.match(/of\s+([\d,]+)\s+total/i)?.[1] || null,
    html: resultHtml
  };
}

async function getAwardDetail(awardNumber, sourceUrl) {
  const url = sourceUrl ||
    `${BASE}/Indexes/viewAwardNotice/${encodeURIComponent(awardNumber)}`;

  const response = await request(url, {
    headers: { Referer: SEARCH_URL }
  });

  if (!response.ok) {
    throw new Error(`Award detail ${awardNumber} returned HTTP ${response.status}`);
  }

  return parseDetail(await response.text(), {
    award_number: String(awardNumber),
    source_url: url
  });
}

module.exports = {
  searchAwardNotices,
  getAwardDetail
};
