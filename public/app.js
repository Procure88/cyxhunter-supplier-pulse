
/* ============================================================
   CYXHUNTER SUPPLIER PULSE
   Frontend Application Script
   Version: 2.6.3
   Purpose: Supplier discovery, supplier pool and price references

   Search fix:
   - Sends product keyword as "query"
   - Sends supplier name as "awardee"
   - Allows product-only, supplier-only or combined searches
   - Preserves existing API routes and database workflows
   ============================================================ */

const $ = id => document.getElementById(id);

let currentAwards = [];
let searches = 0;

function money(n) {
  if (n == null || n === '') return 'Not stated';

  const value = Number(n);

  if (!Number.isFinite(value)) return 'Not stated';

  return '₱' + value.toLocaleString('en-PH', {
    maximumFractionDigits: 2
  });
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

function safeUrl(u) {
  try {
    const x = new URL(u, window.location.origin);

    return ['http:', 'https:'].includes(x.protocol)
      ? x.href
      : '#';
  } catch {
    return '#';
  }
}

async function api(path, opts = {}) {
  const r = await fetch(path, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...(opts.headers || {})
    }
  });

  let j;

  try {
    j = await r.json();
  } catch {
    throw new Error('The server returned an invalid response.');
  }

  if (!r.ok) {
    throw new Error(j.error || 'Request failed.');
  }

  return j;
}

/* ============================================================
   TAB NAVIGATION
   ============================================================ */

function showTab(id, clicked) {
  ['discover', 'pool', 'prices', 'projects', 'reports', 'settings']
    .forEach(x => {
      $(x)?.classList.toggle('hidden', x !== id);
    });

  document.querySelectorAll('.nav').forEach(x => {
    x.classList.toggle('active', x === clicked);
  });

  if (id === 'pool') loadPool();
  if (id === 'prices') loadPrices();
}

document.querySelectorAll('.nav').forEach(b => {
  b.addEventListener('click', () => {
    showTab(b.dataset.tab, b);
  });
});

document.querySelectorAll('[data-goto]').forEach(b => {
  b.addEventListener('click', () => {
    showTab(
      b.dataset.goto,
      document.querySelector(
        '.nav[data-tab="' + b.dataset.goto + '"]'
      )
    );
  });
});

/* ============================================================
   DOCUMENT UPLOAD AND TEXT EXTRACTION
   ============================================================ */

$('uploadMode')?.addEventListener('click', () => {
  document.querySelectorAll('.switches button')
    .forEach(x => x.classList.remove('selected'));

  $('uploadMode').classList.add('selected');
});

$('detailsMode')?.addEventListener('click', () => {
  document.querySelectorAll('.switches button')
    .forEach(x => x.classList.remove('selected'));

  $('detailsMode').classList.add('selected');
  $('query')?.focus();
});

$('pasteMode')?.addEventListener('click', () => {
  document.querySelectorAll('.switches button')
    .forEach(x => x.classList.remove('selected'));

  $('pasteMode').classList.add('selected');
  $('specs')?.focus();
});

$('file')?.addEventListener('change', () => {
  if ($('filemsg')) {
    $('filemsg').textContent =
      $('file').files[0]?.name || 'No file selected';
  }
});

$('extract')?.addEventListener('click', async () => {
  const f = $('file')?.files[0];

  if (!f) {
    alert('Choose a file first.');
    return;
  }

  const fd = new FormData();
  fd.append('file', f);

  $('filemsg').textContent = 'Reading document...';

  try {
    const r = await fetch('/api/extract', {
      method: 'POST',
      body: fd
    });

    const j = await r.json();

    if (!r.ok) {
      throw new Error(j.error || 'Document extraction failed.');
    }

    $('specs').value = j.text || '';

    if (!$('query').value.trim() && j.suggestedName) {
      $('query').value = j.suggestedName;
    }

    $('filemsg').textContent =
      'Extraction complete. Review the text before searching.';

  } catch (e) {
    $('filemsg').textContent = e.message;
  }
});

/* ============================================================
   PHILGEPS GOVERNMENT AWARD SEARCH
   VERSION 2.6.3 SEARCH REQUEST CORRECTION
   ============================================================ */

$('search')?.addEventListener('click', async () => {

  const q = $('query')?.value.trim() || '';

  const awardee =
    $('supplierName')?.value.trim() || '';

  const specs =
    $('specs')?.value.trim() || '';

  // Allow item-only, supplier-only or combined searches.
  if (!q && !awardee) {
    alert('Enter an item keyword or supplier name.');
    $('query')?.focus();
    return;
  }

  searches++;

  if ($('searchCount')) {
    $('searchCount').textContent = searches;
  }

  const output = $('results');
  const button = $('search');

  output.innerHTML =
    '<p class="muted">Searching published PhilGEPS award records...</p>';

  button.disabled = true;
  button.textContent = 'Searching...';

  try {

    // IMPORTANT:
    // The backend supplier filter expects the property "awardee".
    const requestBody = {
      query: q,
      awardee: awardee,
      specifications: specs,
      limit: 50
    };

    const r = await api('/api/search-awards', {
      method: 'POST',
      body: JSON.stringify(requestBody)
    });

    currentAwards = Array.isArray(r.awards)
      ? r.awards
      : [];

    const count = Number(r.count ?? currentAwards.length);

    let html = `
      <h3>${count} published award record(s)</h3>
      <p class="meta">${esc(r.note || '')}</p>
    `;

    if (currentAwards.length) {

      html += currentAwards.map((a, i) => `
        <article class="result-card">

          <h3>${esc(a.project_title || 'Untitled award')}</h3>

          <div>
            <b>${esc(a.awardee_name || 'Awardee not stated')}</b>
          </div>

          <div class="meta">
            ${esc(a.procuring_entity || 'Agency not stated')}
            ·
            ${a.award_date
              ? new Date(a.award_date).toLocaleDateString()
              : 'Date not stated'}
          </div>

          <p class="amount">
            ${money(a.contract_amount)}
            <span class="meta">total contract amount</span>
          </p>

          <div class="result-actions">

            <button
              class="smallbtn"
              type="button"
              onclick="saveAwardSupplier(${i})">
              Add awardee to supplier pool
            </button>

            <a
              class="quiet"
              target="_blank"
              rel="noopener noreferrer"
              href="${safeUrl(a.source_url)}">
              View official PhilGEPS award ↗
            </a>

          </div>

        </article>
      `).join('');

    } else {

      html += `
        <div class="empty">
          No published matching awards found.

          Try another keyword or check the official source.

          A missing result does not prove that a supplier
          has no government project history.
        </div>
      `;
    }

    output.innerHTML = html;

  } catch (e) {

    output.innerHTML = `
      <p class="notice">
        ${esc(e.message)}
        <br>
        <a
          href="https://philgeps.gov.ph/Indexes/getAwardNotices"
          target="_blank"
          rel="noopener noreferrer">
          Open PhilGEPS Open Data
        </a>
      </p>
    `;

  } finally {

    button.disabled = false;
    button.textContent = 'Search Government Awards';

  }
});

/* ============================================================
   TRANSFER AWARDEE TO SUPPLIER POOL
   ============================================================ */

window.saveAwardSupplier = async i => {

  const a = currentAwards[i];

  if (!a) {
    alert('Award record not found.');
    return;
  }

  $('sname').value = a.awardee_name || '';

  $('scategory').value =
    'From PhilGEPS award search';

  $('snotes').value =
    'Matched award: ' + (a.project_title || 'Not stated') +
    ' | Agency: ' + (a.procuring_entity || 'Not stated') +
    ' | Amount: ' + money(a.contract_amount) +
    ' | Source: ' + (a.source_url || '');

  showTab(
    'pool',
    document.querySelector('.nav[data-tab="pool"]')
  );
};

/* ============================================================
   SUPPLIER DATABASE
   ============================================================ */

$('saveSupplier')?.addEventListener('click', async () => {

  const body = {
    business_name: $('sname').value,
    business_category: $('scategory').value,
    email: $('semail').value,
    phone: $('sphone').value,
    address: $('saddress').value,
    website: $('swebsite').value,
    contact_person: $('scontact').value,
    contact_source_url: $('ssource').value,
    notes: $('snotes').value,
    contact_verified: $('sverified')?.checked || false
  };

  try {

    await api('/api/suppliers', {
      method: 'POST',
      body: JSON.stringify(body)
    });

    alert('Supplier saved.');
    loadPool();

  } catch (e) {
    alert(e.message);
  }
});

async function loadPool() {

  try {

    const rows = await api('/api/suppliers');

    $('poolList').innerHTML = rows.length
      ? rows.map(s => `
        <article class="supplier-card">

          <h3>${esc(s.business_name)}</h3>

          <div class="meta">
            ${esc(s.business_category || 'Uncategorized')}
            ·
            ${s.contact_verified
              ? 'Verified contact'
              : 'Contact not verified'}
          </div>

          <p>
            ${esc(s.address || 'Address not recorded')}
            <br>
            ${esc(s.email || 'No email')}
            ·
            ${esc(s.phone || 'No phone')}
          </p>

          ${s.website
            ? `<a href="${safeUrl(s.website)}" target="_blank" rel="noopener noreferrer">Website ↗</a>`
            : ''}

          ${s.contact_source_url
            ? `<a href="${safeUrl(s.contact_source_url)}" target="_blank" rel="noopener noreferrer">Contact source ↗</a>`
            : ''}

          <p>
            <button
              class="smallbtn"
              type="button"
              onclick="deleteSupplier('${esc(s.id)}')">
              Delete supplier
            </button>
          </p>

        </article>
      `).join('')
      : '<div class="empty">No suppliers saved yet.</div>';

  } catch (e) {

    $('poolList').innerHTML =
      `<p class="notice">${esc(e.message)}</p>`;

  }
}

window.deleteSupplier = async id => {

  if (!confirm('Delete this supplier from your pool?')) {
    return;
  }

  try {

    await api(
      '/api/suppliers/' + encodeURIComponent(id),
      { method: 'DELETE' }
    );

    loadPool();

  } catch (e) {
    alert(e.message);
  }
};

$('refreshPool')?.addEventListener('click', loadPool);

/* ============================================================
   PRICE REFERENCE DATABASE
   ============================================================ */

$('savePrice')?.addEventListener('click', async () => {

  const body = {
    item_name: $('pitem').value,
    specifications: $('pspec').value,
    unit: $('punit').value,
    unit_price: $('pprice').value,
    price_type: $('ptype').value,
    source_name: $('psource').value,
    source_url: $('purl').value,
    observed_at: $('pdate').value
  };

  try {

    await api('/api/prices', {
      method: 'POST',
      body: JSON.stringify(body)
    });

    alert('Price reference saved.');
    loadPrices();

  } catch (e) {
    alert(e.message);
  }
});

$('loadPrices')?.addEventListener('click', loadPrices);

async function loadPrices() {

  try {

    const r = await api(
      '/api/prices?q=' +
      encodeURIComponent($('priceQuery')?.value || '')
    );

    $('priceResults').innerHTML =

      (r.summary
        ? `
          <div class="metric">
            <span>Records: <b>${r.summary.count}</b></span>
            <span>Lowest: <b>${money(r.summary.low)}</b></span>
            <span>Median: <b>${money(r.summary.median)}</b></span>
            <span>Highest: <b>${money(r.summary.high)}</b></span>
          </div>
        `
        : '<div class="empty">No saved comparable prices yet.</div>'
      ) +

      (r.records || []).map(p => `
        <article class="price-card">

          <b>${esc(p.item_name)}</b>
          —
          <span class="amount">${money(p.unit_price)}</span>
          /
          ${esc(p.unit || 'unit')}

          <div class="meta">
            ${esc(p.specifications || '')}
            ·
            ${esc(p.price_type || '')}
            ·
            ${esc(p.source_name || 'Source not stated')}
            ·
            ${esc(p.observed_at || '')}
          </div>

          ${p.source_url
            ? `<a target="_blank" rel="noopener noreferrer" href="${safeUrl(p.source_url)}">Evidence source ↗</a>`
            : ''}

        </article>
      `).join('') +

      `<p class="notice">${esc(r.note || '')}</p>`;

  } catch (e) {

    $('priceResults').innerHTML =
      `<p class="notice">${esc(e.message)}</p>`;

  }
}

/* ============================================================
   DASHBOARD
   ============================================================ */

async function loadDashboard() {

  try {

    const h = await api('/api/health');

    if ($('dbStatus')) {
      $('dbStatus').textContent = h.database
        ? '✓ Database connected'
        : '! Database not configured';
    }

  } catch {

    if ($('dbStatus')) {
      $('dbStatus').textContent =
        '! Server status unavailable';
    }

  }

  try {

    const s = await api('/api/suppliers');

    if ($('supplierCount')) {
      $('supplierCount').textContent =
        s.length.toLocaleString();
    }

  } catch {

    if ($('supplierCount')) {
      $('supplierCount').textContent = '—';
    }

  }

  try {

    const a = await api('/api/awards');

    if ($('awardCount')) {
      $('awardCount').textContent =
        a.length.toLocaleString();
    }

  } catch {

    if ($('awardCount')) {
      $('awardCount').textContent = '—';
    }

  }

  try {

    const p = await api('/api/prices');

    if ($('priceCount')) {
      $('priceCount').textContent =
        (p.records || []).length.toLocaleString();
    }

  } catch {

    if ($('priceCount')) {
      $('priceCount').textContent = '—';
    }

  }
}

/* ============================================================
   EXPORT AWARD SEARCH RESULTS
   ============================================================ */

$('exportResults')?.addEventListener('click', () => {

  if (!currentAwards.length) {
    alert('Search for award records first.');
    return;
  }

  const cols = [
    'awardee_name',
    'project_title',
    'procuring_entity',
    'contract_amount',
    'currency',
    'award_date',
    'source_url'
  ];

  const csv = [
    cols.join(','),

    ...currentAwards.map(a =>
      cols.map(k =>
        '"' + String(a[k] ?? '').replace(/"/g, '""') + '"'
      ).join(',')
    )

  ].join('\n');

  const blob = new Blob(
    ['\uFEFF' + csv],
    { type: 'text/csv;charset=utf-8;' }
  );

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');

  a.href = url;
  a.download = 'supplier-pulse-award-results.csv';

  document.body.appendChild(a);
  a.click();
  a.remove();

  URL.revokeObjectURL(url);
});

/* ============================================================
   INITIALIZATION
   ============================================================ */

if ($('pdate')) {
  $('pdate').value = new Date().toISOString().slice(0, 10);
}

loadDashboard();
