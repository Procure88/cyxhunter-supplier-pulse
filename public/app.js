
/* =========================================================
   CYXHUNTER SUPPLIER PULSE
   Version 2.2 - Corrected Search and Loading Indicators
   Compatible with the supplied Version 2.1 index.html
   ========================================================= */

const $ = id => document.getElementById(id);

let currentAwards = [];
let searches = 0;
let onlineResults = [];

/* -------------------------
   GENERAL UTILITIES
------------------------- */

function money(n) {
  if (n == null || n === '') return 'Not stated';

  const value = Number(n);
  if (!Number.isFinite(value)) return 'Not stated';

  return '₱' + value.toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[c]);
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol)
      ? url.href
      : '#';
  } catch {
    return '#';
  }
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body instanceof FormData
        ? {}
        : { 'Content-Type': 'application/json' }),
      ...(options.headers || {})
    }
  });

  let data;

  try {
    data = await response.json();
  } catch {
    throw new Error(
      `Server returned an unreadable response (${response.status}).`
    );
  }

  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status}).`);
  }

  return data;
}

/* -------------------------
   TAB NAVIGATION
------------------------- */

function showTab(id, clickedButton) {
  document.querySelectorAll('.tab-panel').forEach(panel => {
    panel.classList.toggle('hidden', panel.id !== id);
  });

  document.querySelectorAll('.tabs .tab').forEach(button => {
    button.classList.toggle('active', button === clickedButton);
  });

  if (id === 'pool') loadPool();
  if (id === 'prices') loadPrices();
}

document.querySelectorAll('.tabs .tab').forEach(button => {
  button.addEventListener('click', () => {
    showTab(button.dataset.tab, button);
  });
});

/* -------------------------
   DOCUMENT TEXT EXTRACTION
------------------------- */

if ($('file')) {
  $('file').addEventListener('change', () => {
    $('filemsg').textContent =
      $('file').files[0]?.name || 'No file selected';
  });
}

if ($('extract')) {
  $('extract').onclick = async () => {
    const file = $('file')?.files[0];

    if (!file) {
      alert('Choose a file first.');
      return;
    }

    const formData = new FormData();
    formData.append('file', file);

    $('extract').disabled = true;
    $('filemsg').textContent = 'Reading document...';

    try {
      const response = await fetch('/api/extract', {
        method: 'POST',
        body: formData
      });

      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.error || 'Document extraction failed.');
      }

      $('specs').value = result.text || '';

      if (result.suggestedName && !$('query').value.trim()) {
        $('query').value = result.suggestedName;
      }

      $('filemsg').textContent =
        'Extraction complete. Review the text before searching.';

    } catch (error) {
      $('filemsg').textContent = error.message;

    } finally {
      $('extract').disabled = false;
    }
  };
}

/* -------------------------
   SEARCH LOADING INDICATOR
------------------------- */

function setSearchLoading(loading, message = '') {
  const button = $('search');
  const output = $('results');

  if (!button) return;

  if (loading) {
    button.disabled = true;
    button.classList.add('searching');
    button.setAttribute('aria-busy', 'true');

    button.innerHTML =
      '<span class="search-spinner" aria-hidden="true"></span>' +
      'Searching Government Awards...';

    output.innerHTML = `
      <div class="search-status" role="status">
        <span class="search-spinner" aria-hidden="true"></span>
        ${esc(message || 'Searching published PhilGEPS award notices. Please wait...')}
      </div>
    `;
  } else {
    button.disabled = false;
    button.classList.remove('searching');
    button.removeAttribute('aria-busy');
    button.textContent = 'Search Government Awards';
  }
}

/* -------------------------
   PHILGEPS AWARD SEARCH

   Supports:
   1. Item keywords only
   2. Supplier name only
   3. Both fields together
------------------------- */

if ($('search')) {
  $('search').onclick = async () => {
    const query = $('query').value.trim();
    const awardee = $('supplierName').value.trim();

    const button = $('search');

    if (!query && !awardee) {
      alert('Enter an item keyword, supplier name, or both.');
      return;
    }

    if (button.disabled) return;

    searches++;

    setSearchLoading(
      true,
      'Connecting to PhilGEPS and retrieving published award notices...'
    );

    try {
      const result = await api('/api/search-awards', {
        method: 'POST',
        body: JSON.stringify({
          query: query,
          awardee: awardee,
          detailLimit: 20
        })
      });

      currentAwards = Array.isArray(result.awards)
        ? result.awards
        : [];

      renderAwardResults(result);

    } catch (error) {
      currentAwards = [];

      $('results').innerHTML = `
        <p class="notice">
          ${esc(error.message)}
          <br>
          <a href="https://philgeps.gov.ph/Indexes/getAwardNotices"
             target="_blank"
             rel="noopener noreferrer">
            Open PhilGEPS Open Data
          </a>
        </p>
      `;

    } finally {
      setSearchLoading(false);
    }
  };
}

/* -------------------------
   DISPLAY AWARD RESULTS
------------------------- */

function renderAwardResults(result) {
  const output = $('results');

  const count = result.count ?? currentAwards.length;

  const heading = `
    <h3>${esc(count)} published award record(s)</h3>
    <p class="meta">${esc(result.note || '')}</p>
  `;

  if (!currentAwards.length) {
    output.innerHTML = heading + `
      <div class="empty">
        No published matching awards found.

        Try shorter or alternate keywords. You may also search
        using the supplier name alone.

        A missing result does not prove that a supplier has no
        government project history.
      </div>
    `;
    return;
  }

  const cards = currentAwards.map((award, index) => `
    <article class="result-card">

      <h3>${esc(award.project_title || 'Untitled award')}</h3>

      <div>
        <b>${esc(award.awardee_name || 'Supplier not stated')}</b>
      </div>

      <div class="meta">
        ${esc(award.procuring_entity || 'Agency not stated')}
        ·
        ${award.award_date
          ? esc(new Date(award.award_date).toLocaleDateString())
          : 'Date not stated'}
      </div>

      <p class="amount">
        ${money(award.contract_amount)}
        <span class="meta">total contract amount</span>
      </p>

      <div class="result-actions">

        <button
          type="button"
          class="smallbtn"
          data-save-award="${index}">
          Add awardee to supplier pool
        </button>

        <a
          class="quiet"
          target="_blank"
          rel="noopener noreferrer"
          href="${safeUrl(award.source_url)}">
          View official PhilGEPS award ↗
        </a>

      </div>
    </article>
  `).join('');

  output.innerHTML = heading + cards;

  output.querySelectorAll('[data-save-award]').forEach(button => {
    button.addEventListener('click', () => {
      saveAwardSupplier(Number(button.dataset.saveAward));
    });
  });
}

/* -------------------------
   TRANSFER AWARDEE TO POOL
------------------------- */

function saveAwardSupplier(index) {
  const award = currentAwards[index];

  if (!award) return;

  $('sname').value = award.awardee_name || '';

  $('scategory').value = 'From PhilGEPS award search';

  $('snotes').value =
    'Matched award: ' + (award.project_title || '') +
    ' | Agency: ' + (award.procuring_entity || '') +
    ' | Amount: ' + money(award.contract_amount) +
    ' | Award date: ' + (award.award_date || '') +
    ' | Source: ' + (award.source_url || '');

  const poolButton = document.querySelector(
    '.tabs .tab[data-tab="pool"]'
  );

  showTab('pool', poolButton);

  $('sname').focus();
}

/* -------------------------
   SAVE SUPPLIER
------------------------- */

if ($('saveSupplier')) {
  $('saveSupplier').onclick = async () => {
    const name = $('sname').value.trim();

    if (!name) {
      alert('Enter the supplier or business name.');
      $('sname').focus();
      return;
    }

    const body = {
      business_name: name,
      business_category: $('scategory').value,
      email: $('semail').value,
      phone: $('sphone').value,
      address: $('saddress').value,
      website: $('swebsite').value,
      contact_person: $('scontact').value,
      contact_source_url: $('ssource').value,
      notes: $('snotes').value,
      contact_verified: false
    };

    const button = $('saveSupplier');

    button.disabled = true;
    button.textContent = 'Saving Supplier...';

    try {
      await api('/api/suppliers', {
        method: 'POST',
        body: JSON.stringify(body)
      });

      alert('Supplier saved successfully.');

      [
        'sname',
        'scategory',
        'semail',
        'sphone',
        'saddress',
        'swebsite',
        'scontact',
        'ssource',
        'snotes'
      ].forEach(id => {
        if ($(id)) $(id).value = '';
      });

      if ($('sstatus')) $('sstatus').value = 'Unverified';

      await loadPool();

    } catch (error) {
      alert(error.message);

    } finally {
      button.disabled = false;
      button.textContent = 'Save Supplier';
    }
  };
}

/* -------------------------
   SUPPLIER DATABASE
------------------------- */

async function loadPool() {
  const output = $('poolList');

  if (!output) return;

  output.innerHTML = '<p class="muted">Loading supplier records...</p>';

  try {
    const suppliers = await api('/api/suppliers');

    if (!Array.isArray(suppliers) || !suppliers.length) {
      output.innerHTML = `
        <div class="empty">No suppliers saved yet.</div>
      `;
      return;
    }

    output.innerHTML = suppliers.map(supplier => `
      <article class="supplier-card">

        <h3>${esc(supplier.business_name)}</h3>

        <div class="meta">
          ${esc(supplier.business_category || 'Uncategorized')}
          ·
          ${supplier.contact_verified
            ? 'Verified contact'
            : 'Contact not verified'}
        </div>

        <p>
          ${esc(supplier.address || 'Address not recorded')}
          <br>
          ${esc(supplier.email || 'No email')}
          ·
          ${esc(supplier.phone || 'No phone')}
        </p>

        ${supplier.website ? `
          <a href="${safeUrl(supplier.website)}"
             target="_blank"
             rel="noopener noreferrer">
            Website ↗
          </a>
        ` : ''}

        ${supplier.contact_source_url ? `
          <a href="${safeUrl(supplier.contact_source_url)}"
             target="_blank"
             rel="noopener noreferrer">
            Contact source ↗
          </a>
        ` : ''}

        <p>
          <button
            type="button"
            class="smallbtn"
            data-delete-supplier="${esc(supplier.id)}">
            Delete supplier
          </button>
        </p>

      </article>
    `).join('');

    output.querySelectorAll('[data-delete-supplier]').forEach(button => {
      button.addEventListener('click', () => {
        deleteSupplier(button.dataset.deleteSupplier);
      });
    });

  } catch (error) {
    output.innerHTML = `
      <p class="notice">${esc(error.message)}</p>
    `;
  }
}

async function deleteSupplier(id) {
  if (!confirm('Delete this supplier from your pool?')) return;

  try {
    await api('/api/suppliers/' + encodeURIComponent(id), {
      method: 'DELETE'
    });

    await loadPool();

  } catch (error) {
    alert(error.message);
  }
}

if ($('refreshPool')) {
  $('refreshPool').onclick = loadPool;
}

/* -------------------------
   SAVE MANUAL PRICE REFERENCE
------------------------- */

if ($('savePrice')) {
  $('savePrice').onclick = async () => {
    const item = $('pitem').value.trim();
    const price = $('pprice').value;

    if (!item || price === '') {
      alert('Enter the item name and unit price.');
      return;
    }

    const body = {
      item_name: item,
      specifications: $('pspec').value,
      unit: $('punit').value,
      unit_price: price,
      price_type: $('ptype').value,
      source_name: $('psource').value,
      source_url: $('purl').value,
      observed_at: $('pdate').value
    };

    const button = $('savePrice');

    button.disabled = true;
    button.textContent = 'Saving Price...';

    try {
      await api('/api/prices', {
        method: 'POST',
        body: JSON.stringify(body)
      });

      alert('Price reference saved successfully.');

      await loadPrices();

    } catch (error) {
      alert(error.message);

    } finally {
      button.disabled = false;
      button.textContent = 'Save Price Reference';
    }
  };
}

/* -------------------------
   LOAD SAVED PRICE REFERENCES
------------------------- */

if ($('loadPrices')) {
  $('loadPrices').onclick = loadPrices;
}

async function loadPrices() {
  const output = $('priceResults');

  if (!output) return;

  output.innerHTML = '<p class="muted">Loading price references...</p>';

  try {
    const result = await api(
      '/api/prices?q=' + encodeURIComponent(
        $('priceQuery')?.value || ''
      )
    );

    const records = result.records || [];
    const summary = result.summary;

    const summaryHtml = summary ? `
      <div class="metric">
        <span>Records: <b>${esc(summary.count)}</b></span>
        <span>Lowest: <b>${money(summary.low)}</b></span>
        <span>Median: <b>${money(summary.median)}</b></span>
        <span>Highest: <b>${money(summary.high)}</b></span>
      </div>
    ` : `
      <div class="empty">No saved comparable prices yet.</div>
    `;

    const cards = records.map(price => `
      <article class="price-card">

        <b>${esc(price.item_name)}</b>
        —
        <span class="amount">${money(price.unit_price)}</span>
        / ${esc(price.unit || 'unit')}

        <div class="meta">
          ${esc(price.specifications || '')}
          · ${esc(price.price_type || '')}
          · ${esc(price.source_name || 'Source not stated')}
          · ${esc(price.observed_at || '')}
        </div>

        ${price.source_url ? `
          <a
            href="${safeUrl(price.source_url)}"
            target="_blank"
            rel="noopener noreferrer">
            Evidence source ↗
          </a>
        ` : ''}

      </article>
    `).join('');

    output.innerHTML =
      summaryHtml +
      cards +
      `<p class="notice">${esc(result.note || '')}</p>`;

  } catch (error) {
    output.innerHTML = `
      <p class="notice">${esc(error.message)}</p>
    `;
  }
}

/* -------------------------
   DATE DEFAULT
------------------------- */

if ($('pdate')) {
  $('pdate').value = new Date().toISOString().slice(0, 10);
}

/* -------------------------
   DASHBOARD
------------------------- */

async function loadDashboard() {
  const output = $('dashboardStats');

  if (!output) return;

  try {
    const data = await api('/api/dashboard');

    output.innerHTML = `
      <div class="metric">
        <span>
          Suppliers:
          <b>${Number(data.supplier_count || 0).toLocaleString('en-PH')}</b>
        </span>

        <span>
          Award records:
          <b>${Number(data.award_count || 0).toLocaleString('en-PH')}</b>
        </span>

        <span>
          Price references:
          <b>${Number(data.price_count || 0).toLocaleString('en-PH')}</b>
        </span>

        <span>
          Recorded contract value:
          <b>${money(data.recorded_contract_value || 0)}</b>
        </span>
      </div>
    `;

  } catch (error) {
    output.innerHTML = `
      <p class="notice">
        Unable to load dashboard: ${esc(error.message)}
      </p>
    `;
  }
}

/* -------------------------
   EXPORT SEARCH RESULTS
------------------------- */

if ($('exportResults')) {
  $('exportResults').onclick = () => {
    if (!currentAwards.length) {
      alert('Search for award records first.');
      return;
    }

    const columns = [
      'awardee_name',
      'project_title',
      'procuring_entity',
      'contract_amount',
      'currency',
      'award_date',
      'source_url'
    ];

    const csv = [
      columns.join(','),
      ...currentAwards.map(award =>
        columns.map(key =>
          '"' + String(award[key] ?? '').replace(/"/g, '""') + '"'
        ).join(',')
      )
    ].join('\n');

    const blob = new Blob([csv], {
      type: 'text/csv;charset=utf-8;'
    });

    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');

    link.href = url;
    link.download = 'supplier-pulse-award-results.csv';
    link.click();

    URL.revokeObjectURL(url);
  };
}

/* -------------------------
   INITIALIZE APPLICATION
------------------------- */

loadDashboard();
