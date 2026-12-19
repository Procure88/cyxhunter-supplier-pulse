
'use strict';

const cheerio = require('cheerio');

const BASE = 'https://philgeps.gov.ph';
const SEARCH_URL = `${BASE}/Indexes/getAwardNotices`;
const USER_AGENT = 'Mozilla/5.0 (compatible; CyxhunterSupplierPulse/2.6.2)';

function cleanText(value) {
  return String(value ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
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

async function request(url, options = {}) {
  let lastError = null;

  for (let attempt = 1; attempt <= 3; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);

    try {
      const response = await fetch(url, {
        ...options,
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          ...(options.headers || {})
        }
      });

      if (![502, 503, 504].includes(response.status) || attempt === 3) {
        return response;
      }

      lastError = new Error(`PhilGEPS returned HTTP ${response.status}`);

    } catch (error) {
      lastError = error.name === 'AbortError'
        ? new Error(`PhilGEPS request timed out: ${url}`)
        : new Error(`PhilGEPS request failed: ${error.message}`);

    } finally {
      clearTimeout(timeout);
    }

    if (attempt < 3) {
      await new Promise(resolve => setTimeout(resolve, attempt * 1000));
    }
  }

  throw lastError || new Error(`PhilGEPS request failed after retries: ${url}`);
}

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

    const values = cells.map(cell => cleanText($(cell).text()));

    const linkIndex = cells.findIndex(cell =>
      $(cell).find(`a[href*="${awardNumber}"]`).length > 0
    );

    if (linkIndex < 0) return;

    const referenceNumber = values[linkIndex + 1] || '';
    const projectTitle = values[linkIndex + 2] || '';
    const awardeeName = values[linkIndex + 3] || '';
    const awardDate = values[linkIndex + 4] || '';

    if (isDisclaimer(projectTitle) || isDisclaimer(awardeeName)) return;
    if (/typographical error|misinformation/i.test(projectTitle)) return;
    if (!projectTitle || !awardeeName) return;

    seen.add(awardNumber);

    records.push({
      award_number: awardNumber,
      philgeps_award_id: awardNumber,
      bid_reference_number: referenceNumber,
      project_title: projectTitle,
      awardee_name: awardeeName,
      award_date: awardDate || null,
      source_url: absoluteUrl(href)
    });
  });

  return records;
}

function normalizeLabel(value) {
  return cleanText(value)
    .replace(/:$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function isCleanContactField(value) {
  const text = cleanText(value);

  if (!text) return false;

  const contamination =
    /\b(?:award\s*type|contract\s*amount|award\s*date|published\s*date|date\s*last\s*updated|contract\s*no\.?|contract\s*number|contract\s*effectivity\s*date|contract\s*end\s*date|created\s*by|date\s*created|approver\s*name|approved\s*budget|procurement\s*mode|classification|business\s*category|delivery\s*location|view\s*document)\s*:/i;

  if (contamination.test(text)) return false;
  if (text.length > 240) return false;

  return true;
}

function findExactFieldValue($, labels) {
  const wanted = new Set(labels.map(normalizeLabel));
  let result = '';

  // First: exact two-column label/value rows.
  $('tr').each((_, row) => {
    if (result) return;

    const cells = $(row).children('th,td').toArray();

    if (cells.length < 2) return;

    for (let i = 0; i < cells.length - 1; i++) {
      const label = normalizeLabel($(cells[i]).text());

      if (!wanted.has(label)) continue;

      const value = cleanText($(cells[i + 1]).text());

      if (isCleanContactField(value)) {
        result = value;
        return;
      }
    }
  });

  if (result) return result;

  // Second: exact standalone labels and immediate value siblings.
  $('label,strong,b,th,td,span,p').each((_, element) => {
    if (result) return;

    const node = $(element);

    const ownText = cleanText(
      node.clone().children().remove().end().text()
    );

    if (!wanted.has(normalizeLabel(ownText))) return;

    const candidates = [
      node.next(),
      node.parent().next(),
      node.parent().children().eq(node.index() + 1)
    ];

    for (const candidate of candidates) {
      if (!candidate || !candidate.length) continue;

      const value = cleanText(candidate.text());

      if (
        isCleanContactField(value) &&
        !wanted.has(normalizeLabel(value))
      ) {
        result = value;
        return;
      }
    }
  });

  return result;
}

function findLabelValue($, labels) {
  const wanted = labels.map(normalizeLabel);
  let result = '';

  // Conventional two-cell label/value rows.
  $('tr').each((_, row) => {
    if (result) return;

    const cells = $(row).children('th,td').toArray();

    if (cells.length < 2) return;

    for (let i = 0; i < cells.length - 1; i++) {
      if (wanted.includes(normalizeLabel($(cells[i]).text()))) {
        const value = cleanText($(cells[i + 1]).text());

        if (value && !isDisclaimer(value)) {
          result = value;
        }

        return;
      }
    }
  });

  if (result) return result;

  // Label and value in adjacent elements.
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

function valueAfterText(bodyText, label, stopLabels = []) {
  const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const stop = stopLabels.length
    ? `(?=\\s*(?:${stopLabels.map(item =>
        item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      ).join('|')})\\s*:)`
    : '(?=\\s+[A-Z][A-Za-z /()-]{2,45}\\s*:|$)';

  const regex = new RegExp(
    `${escapedLabel}\\s*:\\s*([\\s\\S]*?)${stop}`,
    'i'
  );

  const match = bodyText.match(regex);

  return cleanText(match?.[1] || '');
}

function parsePhpAmount(text) {
  const value = cleanText(text).replace(/,/g, '');

  const match = value.match(
    /(?:PHP|Php|₱)?\s*([0-9]+(?:\.[0-9]{1,2})?)/i
  );

  if (!match) return null;

  const amount = Number(match[1]);

  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

function parsePhilGEPSDate(text) {
  const value = cleanText(text);

  if (!value) return null;

  let match = value.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);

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

  match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);

  return match
    ? `${match[1]}-${match[2]}-${match[3]}`
    : null;
}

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

function extractLastBetweenLabels(bodyText, startLabel, endLabel) {
  const escapedStart = startLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedEnd = endLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(
    `${escapedStart}\\s*:\\s*([\\s\\S]*?)\\s+${escapedEnd}\\s*:`,
    'gi'
  );

  let match;
  let value = '';

  while ((match = regex.exec(bodyText)) !== null) {
    value = cleanText(match[1]);
  }

  return value;
}

function isValidSupplierField(value) {
  const text = cleanText(value);

  if (!text || text.length > 240) return false;
  if (/^(?:none|null|undefined|not stated|not stated \/ not extracted|n\/a)$/i.test(text)) return false;
  if (/\b(?:award\s*type|contract\s*amount|award\s*date|published\s*date|approved\s*budget|procurement\s*mode|classification|business\s*category|delivery\s*location|view\s*document)\s*:/i.test(text)) return false;

  return true;
}

function extractAwardeeSectionFields(bodyText) {
  // The official PhilGEPS notice has a separate supplier information section.
  // Use the final occurrence of the labels to avoid the upper metadata section.
  const awardee = extractLastBetweenLabels(bodyText, 'Awardee', 'Address');
  const address = extractLastBetweenLabels(bodyText, 'Address', 'Awardee Contact Person');
  const contactPerson = extractLastBetweenLabels(bodyText, 'Awardee Contact Person', 'Corporate Title');

  return {
    awardee_name: isValidSupplierField(awardee) ? awardee : '',
    supplier_address: isValidSupplierField(address) ? address : '',
    supplier_contact_person: isValidSupplierField(contactPerson) ? contactPerson : ''
  };
}

function parseDetail(html, baseRecord = {}) {
  const $ = cheerio.load(html);
  const bodyText = cleanText($('body').text());

  const awardNumber =
    bodyText.match(/Award Notice Number\s*:?\s*(\d+)/i)?.[1] ||
    String(baseRecord.award_number || baseRecord.philgeps_award_id || '');

  const get = (labels, stops = []) => {
    for (const label of labels) {
      const found = findLabelValue($, [label]);

      if (found) return found;
    }

    for (const label of labels) {
      const found = valueAfterText(bodyText, label, stops);

      if (found) return found;
    }

    return '';
  };

  const budgetRaw =
    bodyText.match(
      /Approved Budget for the Contract\s*:\s*(PHP\s*[\d,]+(?:\.\d{1,2})?)/i
    )?.[1] ||
    get(
      ['Approved Budget for the Contract', 'ABC'],
      ['Mode Of Procurement', 'Classification']
    );

  const contractRaw =
    bodyText.match(
      /Contract Amount\s*:\s*(PHP\s*[\d,]+(?:\.\d{1,2})?)/i
    )?.[1] ||
    get(
      ['Contract Amount', 'Award Amount'],
      ['Award Date', 'Published Date']
    );

  const awardDateRaw =
    bodyText.match(
      /Award Date\s*:\s*(\d{1,2}-[A-Za-z]{3}-\d{4}|\d{4}-\d{2}-\d{2})/i
    )?.[1] ||
    get(
      ['Award Date'],
      ['Published Date', 'Date Last Updated']
    );

  const budget = parsePhpAmount(budgetRaw);
  const contractAmount = parsePhpAmount(contractRaw);
  const awardDate = parsePhilGEPSDate(awardDateRaw);

  const procuringEntity =
    get(
      ['Procuring Entity', 'Procuring Agency'],
      ['Awardee', 'Address']
    ) ||
    (() => {
      const candidates = $('body')
        .find('strong,b,h3,h4')
        .toArray()
        .map(el => cleanText($(el).text()))
        .filter(text =>
          text.length > 8 &&
          text.length < 180 &&
          /PROCUREMENT|OFFICE|DEPARTMENT|CITY|MUNICIPAL|UNIVERSITY|HOSPITAL|AUTHORITY|BUREAU|CENTER|CENTRE/i.test(text) &&
          !/PHILGEPS|STATUS|AWARD NOTICE NUMBER/i.test(text)
        );

      return candidates[0] || '';
    })();

  const brand = get(
    ['Brand Name'],
    ['Model', 'Contact Person']
  );

  const model = get(
    ['Model'],
    ['Contact Person', 'Created By']
  );

  const explicitTitle = get(
    ['Award Title', 'Project Title'],
    ['Awardee', 'Contract Amount']
  );

  const projectTitle =
    explicitTitle ||
    brand ||
    model ||
    baseRecord.project_title ||
    '';

  // Extract the supplier block using the exact sequence of labels
  // shown in the official PhilGEPS award notice.
  const awardeeFields = extractAwardeeSectionFields(bodyText);

  const awardee =
    awardeeFields.awardee_name ||
    (isValidSupplierField(baseRecord.awardee_name) ? cleanText(baseRecord.awardee_name) : '');

  const address = awardeeFields.supplier_address;
  const contactPerson = awardeeFields.supplier_contact_person;

  const lineItems = parseLineItems($);

  return {
    ...baseRecord,

    philgeps_award_id: awardNumber,
    award_number: awardNumber,

    project_title: isDisclaimer(projectTitle)
      ? ''
      : projectTitle,

    procuring_entity: procuringEntity,

    awardee_name: isDisclaimer(awardee)
      ? ''
      : awardee,

    supplier_address: address,
    supplier_contact_person: contactPerson,

    contract_amount: contractAmount,
    approved_budget: budget,
    currency: 'PHP',
    award_date: awardDate,

    status:
      get(
        ['Status'],
        ['Notice Reference Number', 'Control Number', 'Approved Budget']
      ) || 'Published',

    procurement_mode: get(
      ['Mode Of Procurement', 'Mode of Procurement'],
      ['Classification']
    ),

    classification: get(
      ['Classification'],
      ['Business Category']
    ),

    business_category: get(
      ['Business Category'],
      ['Applicable Procurement Rules']
    ),

    source_of_fund: get(
      ['Source of Fund'],
      ['Delivery/Project Location']
    ),

    delivery_location: get(
      ['Delivery/Project Location'],
      ['Period of Contract']
    ),

    brand,
    model,
    line_items: lineItems,

    source_url:
      baseRecord.source_url ||
      `${BASE}/Indexes/viewAwardNotice/${encodeURIComponent(awardNumber)}`,

    raw_record: {
      extracted_from:
        baseRecord.source_url ||
        `${BASE}/Indexes/viewAwardNotice/${encodeURIComponent(awardNumber)}`,

      line_items: lineItems
    }
  };
}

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
    total: resultHtml.match(/of\s+([\d,]+)\s+total/i)?.[1] || null,
    html: resultHtml
  };
}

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

module.exports = {
  searchAwardNotices,
  getAwardDetail
};
