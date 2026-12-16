
'use strict';

const cheerio = require('cheerio');

const BASE = 'https://philgeps.gov.ph';
const SEARCH_URL = `${BASE}/Indexes/getAwardNotices`;
const USER_AGENT = 'Mozilla/5.0 (compatible; CyxhunterSupplierPulse/1.5)';

// --------------------------------------------------
// GENERAL UTILITIES
// --------------------------------------------------

function cleanText(value) {
  return String(value ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function normalizeLabel(value) {
  return cleanText(value)
    .replace(/:$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function isDisclaimer(value) {
  const text = cleanText(value).toLowerCase();

  return !text ||
    text.includes('philgeps team is not responsible') ||
    text.includes('typographical error or misinformation') ||
    text === 'status' ||
    text === 'published date' ||
    text === 'view bid award notice';
}

function absoluteUrl(href) {
  try {
    return new URL(href, BASE).toString();
  } catch {
    return '';
  }
}

function cookieHeader(headers) {
  let values = [];

  if (headers && typeof headers.getSetCookie === 'function') {
    values = headers.getSetCookie();
  } else if (headers) {
    const value = headers.get('set-cookie');
    if (value) values = [value];
  }

  return values
    .map(value => String(value).split(';')[0])
    .filter(Boolean)
    .join('; ');
}

// --------------------------------------------------
// HTTP REQUEST
// --------------------------------------------------

async function request(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);

  try {
    return await fetch(url, {
      ...options,
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        ...(options.headers || {})
      }
    });
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new Error(`PhilGEPS request timed out: ${url}`);
    }

    throw new Error(`PhilGEPS request failed: ${error.message}`);
  } finally {
    clearTimeout(timeout);
  }
}

// --------------------------------------------------
// CSRF TOKEN
// --------------------------------------------------

function parseToken(html) {
  const $ = cheerio.load(html);

  let token =
    $('input[name="_csrfToken"]').attr('value') ||
    $('input[name="csrfToken"]').attr('value') ||
    '';

  if (!token) {
    const match = String(html).match(
      /(?:_csrfToken|csrfToken)["']?\s*[:=]\s*["']([^"']+)/i
    );

    token = match?.[1] || '';
  }

  return token;
}

// --------------------------------------------------
// SEARCH RESULTS PARSER
// --------------------------------------------------

function parseResults(html) {
  const $ = cheerio.load(html);

  const records = [];
  const seen = new Set();

  $('a[href*="viewAwardNotice"]').each((_, anchor) => {
    const href = $(anchor).attr('href') || '';

    const match = href.match(/viewAwardNotice\/(\d+)/i);
    if (!match) return;

    const awardNumber = match[1];

    if (seen.has(awardNumber)) return;

    const row = $(anchor).closest('tr');
    const cells = row.find('td').toArray();

    if (cells.length < 4) return;

    const values = cells.map(cell =>
      cleanText($(cell).text())
    );

    const linkIndex = cells.findIndex(cell =>
      $(cell).find(`a[href*="${awardNumber}"]`).length > 0
    );

    if (linkIndex < 0) return;

    const referenceNumber = values[linkIndex + 1] || '';
    const projectTitle = values[linkIndex + 2] || '';
    const awardeeName = values[linkIndex + 3] || '';
    const awardDate = values[linkIndex + 4] || '';

    if (
      isDisclaimer(projectTitle) ||
      isDisclaimer(awardeeName) ||
      !projectTitle ||
      !awardeeName
    ) {
      return;
    }

    seen.add(awardNumber);

    records.push({
      award_number: awardNumber,
      philgeps_award_id: awardNumber,
      bid_reference_number: referenceNumber,
      project_title: projectTitle,
      awardee_name: awardeeName,
      award_date: parsePhilGEPSDate(awardDate),
      source_url: absoluteUrl(href)
    });
  });

  return records;
}

// --------------------------------------------------
// LABEL-BASED FIELD EXTRACTION
// --------------------------------------------------

function findLabelValue($, labels) {
  const wanted = labels.map(normalizeLabel);

  let result = '';

  $('tr').each((_, row) => {
    if (result) return;

    const cells = $(row).children('th,td').toArray();

    if (cells.length < 2) return;

    for (let i = 0; i < cells.length - 1; i++) {
      const label = normalizeLabel($(cells[i]).text());

      if (wanted.includes(label)) {
        const value = cleanText($(cells[i + 1]).text());

        if (value && !isDisclaimer(value)) {
          result = value;
        }

        return;
      }
    }
  });

  if (result) return result;

  $('label,strong,b,th,td,span,div,p').each((_, element) => {
    if (result) return;

    const node = $(element);

    const ownText = cleanText(
      node.clone().children().remove().end().text()
    );

    if (!wanted.includes(normalizeLabel(ownText))) return;

    const candidates = [
      node.next(),
      node.parent().next(),
      node.parent().children().eq(node.index() + 1)
    ];

    for (const candidate of candidates) {
      const value = cleanText(candidate.text());

      if (
        value &&
        !isDisclaimer(value) &&
        !wanted.includes(normalizeLabel(value))
      ) {
        result = value;
        return;
      }
    }
  });

  return result;
}

// --------------------------------------------------
// FLATTENED PAGE TEXT EXTRACTION
// --------------------------------------------------

function valueAfterText(bodyText, label, stopLabels = []) {
  const escape = value =>
    value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const commonStops = [
    'Award Notice Number',
    'Award Title',
    'Project Title',
    'Procuring Entity',
    'Procuring Agency',
    'Awardee',
    'Address',
    'Awardee Contact Person',
    'Contract Amount',
    'Award Date',
    'Approved Budget for the Contract',
    'Mode Of Procurement',
    'Classification',
    'Business Category',
    'Source of Fund',
    'Delivery/Project Location',
    'Brand Name',
    'Model',
    'Status',
    'Published Date'
  ];

  const stops = [...new Set([...stopLabels, ...commonStops])]
    .filter(item => normalizeLabel(item) !== normalizeLabel(label));

  const stopPattern = stops.map(escape).join('|');

  const regex = new RegExp(
    `${escape(label)}\\s*:\\s*([\\s\\S]*?)(?=\\s+(?:${stopPattern})\\s*:|$)`,
    'i'
  );

  const match = bodyText.match(regex);

  return cleanText(match?.[1] || '');
}

function getField($, bodyText, labels, stops = []) {
  for (const label of labels) {
    const value = valueAfterText(bodyText, label, stops);

    if (value && !isDisclaimer(value)) {
      return value;
    }
  }

  for (const label of labels) {
    const value = findLabelValue($, [label]);

    if (value && !isDisclaimer(value)) {
      return value;
    }
  }

  return '';
}

// --------------------------------------------------
// PROCURING ENTITY HEADING DETECTION
// --------------------------------------------------

function extractProcuringEntity($, bodyText) {
  // First try standard labelled fields.
  const labelled = findLabelValue($, [
    'Procuring Entity',
    'Procuring Agency',
    'Procuring Office'
  ]);

  if (
    labelled &&
    !isDisclaimer(labelled) &&
    !/^procuring entity$/i.test(labelled)
  ) {
    return labelled;
  }

  // Detect agency names in page headings.
  const candidates = [];

  $('h1,h2,h3,h4,h5,strong,b').each((_, element) => {
    const value = cleanText($(element).text());

    if (
      value.length >= 8 &&
      value.length <= 250 &&
      !/PS-PhilGEPS View|View Bid Award Notice/i.test(value)
    ) {
      candidates.push(value);
    }
  });

  const agencyPattern =
    /\b(PROCUREMENT CENTER|PROCUREMENT SERVICE|DEPARTMENT|OFFICE OF|BUREAU OF|CITY GOVERNMENT|MUNICIPAL GOVERNMENT|PROVINCIAL GOVERNMENT|UNIVERSITY|POLYTECHNIC|AUTHORITY|COMMISSION|HOSPITAL|ARMED FORCES|PHILIPPINE [A-Z ]+)\b/i;

  // Prefer the longest matching heading because agency names
  // can be split across two lines in the page design.
  const heading = candidates
    .filter(value => agencyPattern.test(value))
    .sort((a, b) => b.length - a.length)[0];

  if (heading) {
    return heading;
  }

  // Search visible text for an agency name if headings are unavailable.
  const textMatch = bodyText.match(
    /((?:DEPARTMENT|OFFICE|BUREAU|PHILIPPINE|CITY GOVERNMENT|MUNICIPAL GOVERNMENT|PROVINCIAL GOVERNMENT)[A-Z0-9 ,.'&()-]{5,180}(?:CENTER|SERVICE|OFFICE|AGENCY|GOVERNMENT|PHILIPPINES|PROCUREMENT SERVICE))/i
  );

  if (textMatch) {
    return cleanText(textMatch[1]);
  }

  return '';
}

// --------------------------------------------------
// AMOUNT AND DATE PARSING
// --------------------------------------------------

function parsePhpAmount(text) {
  const value = cleanText(text).replace(/,/g, '');

  const match = value.match(
    /(?:PHP|Php|₱)?\s*([0-9]+(?:\.[0-9]{1,2})?)/i
  );

  if (!match) return null;

  const amount = Number(match[1]);

  return Number.isFinite(amount) && amount > 0
    ? amount
    : null;
}

function parsePhilGEPSDate(text) {
  const value = cleanText(text);

  if (!value) return null;

  // DD-MMM-YYYY
  let match = value.match(
    /(\d{1,2})-([A-Za-z]{3})-(\d{4})/
  );

  if (match) {
    const months = {
      jan: '01',
      feb: '02',
      mar: '03',
      apr: '04',
      may: '05',
      jun: '06',
      jul: '07',
      aug: '08',
      sep: '09',
      oct: '10',
      nov: '11',
      dec: '12'
    };

    const month = months[match[2].toLowerCase()];

    return month
      ? `${match[3]}-${month}-${match[1].padStart(2, '0')}`
      : null;
  }

  // YYYY-MM-DD
  match = value.match(/(\d{4})-(\d{2})-(\d{2})/);

  if (match) {
    return `${match[1]}-${match[2]}-${match[3]}`;
  }

  // DD/MM/YYYY
  match = value.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);

  if (match) {
    return `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
  }

  return null;
}

// --------------------------------------------------
// LINE ITEM EXTRACTION
// --------------------------------------------------

function parseLineItems($) {
  const items = [];

  $('table tr').each((_, row) => {
    const cells = $(row)
      .find('th,td')
      .toArray()
      .map(cell => cleanText($(cell).text()));

    if (cells.length < 6) return;

    if (!/^\d+$/.test(cells[0])) return;
    if (!/^\d{6,}$/.test(cells[1])) return;

    items.push({
      item_no: cells[0],
      unspsc_code: cells[1],
      lot_name: cells[2] || '',
      lot_description: cells[3] || '',
      quantity: cells[4] || '',
      unit_of_measure: cells[5] || ''
    });
  });

  return items;
}

// --------------------------------------------------
// AWARD DETAIL PARSER
// --------------------------------------------------

function parseDetail(html, baseRecord = {}) {
  const $ = cheerio.load(html);

  const bodyText = cleanText($('body').text());

  const awardNumber =
    bodyText.match(/Award Notice Number\s*:?\s*(\d+)/i)?.[1] ||
    String(
      baseRecord.award_number ||
      baseRecord.philgeps_award_id ||
      ''
    );

  const procuringEntity =
    extractProcuringEntity($, bodyText);

  const awardee = getField(
    $,
    bodyText,
    ['Awardee', 'Awardee Name'],
    ['Address', 'Awardee Contact Person']
  ) || baseRecord.awardee_name || '';

  const address = getField(
    $,
    bodyText,
    ['Address', 'Awardee Address'],
    ['Awardee Contact Person', 'Corporate Title']
  );

  const contactPerson = getField(
    $,
    bodyText,
    ['Awardee Contact Person', 'Contact Person'],
    ['Corporate Title', 'Line Item Details']
  );

  const contractRaw = getField(
    $,
    bodyText,
    ['Contract Amount', 'Award Amount'],
    ['Award Date', 'Approved Budget for the Contract']
  );

  const budgetRaw = getField(
    $,
    bodyText,
    ['Approved Budget for the Contract', 'ABC'],
    ['Mode Of Procurement', 'Classification']
  );

  const awardDateRaw = getField(
    $,
    bodyText,
    ['Award Date'],
    ['Published Date', 'Date Last Updated']
  );

  const contractAmount = parsePhpAmount(contractRaw);
  const approvedBudget = parsePhpAmount(budgetRaw);
  const awardDate = parsePhilGEPSDate(awardDateRaw);

  const brand = getField(
    $,
    bodyText,
    ['Brand Name'],
    ['Model', 'Contact Person']
  );

  const model = getField(
    $,
    bodyText,
    ['Model'],
    ['Contact Person', 'Created By']
  );

  const explicitTitle = getField(
    $,
    bodyText,
    ['Award Title', 'Project Title'],
    ['Awardee', 'Contract Amount']
  );

  let projectTitle =
    explicitTitle ||
    brand ||
    model ||
    baseRecord.project_title ||
    '';

  // Do not let an amount become the project title.
  if (/^(PHP|Php|₱)\s*[\d,.]+$/i.test(projectTitle)) {
    projectTitle = brand || model || '';
  }

  const lineItems = parseLineItems($);

  if (!projectTitle && lineItems.length) {
    projectTitle = lineItems
      .map(item => item.lot_description || item.lot_name)
      .filter(Boolean)
      .join('; ');
  }

  const status = getField(
    $,
    bodyText,
    ['Status'],
    ['Notice Reference Number', 'Control Number', 'Approved Budget']
  );

  const procurementMode = getField(
    $,
    bodyText,
    ['Mode Of Procurement', 'Mode of Procurement'],
    ['Classification']
  );

  const classification = getField(
    $,
    bodyText,
    ['Classification'],
    ['Business Category']
  );

  const businessCategory = getField(
    $,
    bodyText,
    ['Business Category'],
    ['Applicable Procurement Rules']
  );

  const sourceOfFund = getField(
    $,
    bodyText,
    ['Source of Fund'],
    ['Delivery/Project Location']
  );

  const deliveryLocation = getField(
    $,
    bodyText,
    ['Delivery/Project Location'],
    ['Period of Contract']
  );

  const sourceUrl =
    baseRecord.source_url ||
    `${BASE}/Indexes/viewAwardNotice/${encodeURIComponent(awardNumber)}`;

  return {
    ...baseRecord,

    philgeps_award_id: awardNumber,
    award_number: awardNumber,

    project_title: projectTitle,
    procuring_entity: procuringEntity,
    awardee_name: awardee,

    supplier_address: address,
    supplier_contact_person: contactPerson,

    contract_amount: contractAmount,
    approved_budget: approvedBudget,
    currency: 'PHP',

    award_date: awardDate,
    status: status || 'Published',

    procurement_mode: procurementMode,
    classification,
    business_category: businessCategory,
    source_of_fund: sourceOfFund,
    delivery_location: deliveryLocation,

    brand,
    model,

    line_items: lineItems,

    source_url: sourceUrl,

    raw_record: {
      extracted_from: sourceUrl,
      line_items: lineItems
    }
  };
}

// --------------------------------------------------
// SEARCH PHILGEPS AWARD NOTICES
// --------------------------------------------------

async function searchAwardNotices(filters = {}) {
  const first = await request(SEARCH_URL);

  if (!first.ok) {
    throw new Error(
      `PhilGEPS search page returned HTTP ${first.status}`
    );
  }

  const html = await first.text();

  const token = parseToken(html);

  if (!token) {
    throw new Error(
      'Could not locate the PhilGEPS CSRF token. The portal page may have changed.'
    );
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
      Origin: BASE,
      Referer: SEARCH_URL,
      ...(cookies ? { Cookie: cookies } : {})
    },

    body: form.toString()
  });

  if (!result.ok) {
    throw new Error(
      `PhilGEPS award search returned HTTP ${result.status}`
    );
  }

  const resultHtml = await result.text();

  const records = parseResults(resultHtml);

  return {
    records,
    total:
      resultHtml.match(/of\s+([\d,]+)\s+total/i)?.[1] || null,
    html: resultHtml
  };
}

// --------------------------------------------------
// GET INDIVIDUAL AWARD DETAIL
// --------------------------------------------------

async function getAwardDetail(awardNumber, sourceUrl) {
  if (!awardNumber && !sourceUrl) {
    throw new Error(
      'An award number or source URL is required.'
    );
  }

  const url = sourceUrl ||
    `${BASE}/Indexes/viewAwardNotice/${encodeURIComponent(awardNumber)}`;

  const response = await request(url, {
    headers: {
      Referer: SEARCH_URL
    }
  });

  if (!response.ok) {
    throw new Error(
      `Award detail ${awardNumber} returned HTTP ${response.status}`
    );
  }

  const html = await response.text();

  return parseDetail(html, {
    award_number: String(awardNumber || ''),
    source_url: url
  });
}

// --------------------------------------------------
// MODULE EXPORTS
// --------------------------------------------------

module.exports = {
  searchAwardNotices,
  getAwardDetail
};
