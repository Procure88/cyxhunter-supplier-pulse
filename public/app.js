
/* ============================================================
   CYXHUNTER SUPPLIER PULSE
   Frontend Application Script
   Version: 2.6.4
   Compatible with existing 2.6.x HTML and API routes

   FIX:
   - Correct navigation selectors: .tabs .tab
   - Correct content selectors: .tab-panel
   - Supports Supplier Discovery, Supplier Pool and Prices
   - Fixes awardee transfer to Supplier Pool
   - Preserves existing API routes and database workflows
   ============================================================ */

'use strict';

const $ = id => document.getElementById(id);

let currentAwards = [];
let searches = 0;
let editingSupplierId = null;

/* ============================================================
   GENERAL UTILITIES
   ============================================================ */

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
    const url = new URL(value, window.location.origin);

    return ['http:', 'https:'].includes(url.protocol)
      ? url.href
      : '#';
  } catch {
    return '#';
  }
}

function formatDate(value) {
  if (!value) return 'Not stated';

  const date = new Date(value);

  return Number.isNaN(date.getTime())
    ? String(value)
    : date.toLocaleDateString('en-PH', {
        year: 'numeric',
        month: 'short',
        day: 'numeric'
      });
}

async function api(path, options = {}) {
  const headers = {
    ...(options.body instanceof FormData
      ? {}
      : { 'Content-Type': 'application/json' }),
    ...(options.headers || {})
  };

  const response = await fetch(path, {
    ...options,
    headers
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
    throw new Error(
      data.error || `Request failed (${response.status}).`
    );
  }

  return data;
}

/* ============================================================
   TAB NAVIGATION — CORRECTED
   HTML uses:
   .tabs .tab
   .tab-panel
   data-tab="discover", "pool", "prices"
   ============================================================ */

function showTab(id, clickedButton) {
  const target = $(id);

  if (!target || !target.classList.contains('tab-panel')) {
    console.warn('Supplier Pulse: Tab panel not found:', id);
    return;
  }

  // Show only the selected content panel.
  document.querySelectorAll('.tab-panel').forEach(panel => {
    panel.classList.toggle('hidden', panel.id !== id);
  });

  // Update the navigation button appearance.
  document.querySelectorAll('.tabs .tab').forEach(button => {
    button.classList.toggle(
      'active',
      button.dataset.tab === id
    );
  });

  // Load database records when opening their respective tabs.
  if (id === 'pool') {
    loadPool();
  }

  if (id === 'prices') {
    loadPrices();
  }

  // Scroll to the selected section on smaller screens.
  target.scrollIntoView({
    behavior: 'smooth',
    block: 'start'
  });
}

// Attach navigation listeners to the actual HTML buttons.
document.querySelectorAll('.tabs .tab').forEach(button => {
  button.addEventListener('click', event => {
    event.preventDefault();

    const tabId = button.dataset.tab;

    if (tabId) {
      showTab(tabId, button);
    }
  });
});

// Support links or buttons elsewhere in the page using data-goto.
document.querySelectorAll('[data-goto]').forEach(button => {
  button.addEventListener('click', event => {
    event.preventDefault();

    const tabId = button.dataset.goto;

    if (tabId) {
      showTab(tabId);
    }
  });
});

/* ============================================================
   DOCUMENT UPLOAD AND TEXT EXTRACTION
   ============================================================ */

$('uploadMode')?.addEventListener('click', () => {
  document.querySelectorAll('.switches button')
    .forEach(button => button.classList.remove('selected'));

  $('uploadMode')?.classList.add('selected');
});

$('detailsMode')?.addEventListener('click', () => {
  document.querySelectorAll('.switches button')
    .forEach(button => button.classList.remove('selected'));

  $('detailsMode')?.classList.add('selected');
  $('query')?.focus();
});

$('pasteMode')?.addEventListener('click', () => {
  document.querySelectorAll('.switches button')
    .forEach(button => button.classList.remove('selected'));

  $('pasteMode')?.classList.add('selected');
  $('specs')?.focus();
});

$('file')?.addEventListener('change', () => {
  if ($('filemsg')) {
    $('filemsg').textContent =
      $('file').files[0]?.name || 'No file selected';
  }
});

$('extract')?.addEventListener('click', async () => {
  const file = $('file')?.files[0];

  if (!file) {
    alert('Choose a file first.');
    return;
  }

  const formData = new FormData();
  formData.append('file', file);

  const button = $('extract');

  button.disabled = true;

  if ($('filemsg')) {
    $('filemsg').textContent = 'Reading document...';
  }

  try {
    const response = await fetch('/api/extract', {
      method: 'POST',
      body: formData
    });

    let result;

    try {
      result = await response.json();
    } catch {
      throw new Error('Document extraction returned an invalid response.');
    }

    if (!response.ok) {
      throw new Error(
        result.error || 'Document extraction failed.'
      );
    }

    if ($('specs')) {
      $('specs').value = result.text || '';
    }

    if (
      result.suggestedName &&
      $('query') &&
      !$('query').value.trim()
    ) {
      $('query').value = result.suggestedName;
    }

    if ($('filemsg')) {
      $('filemsg').textContent =
        'Extraction complete. Review the text before searching.';
    }

  } catch (error) {
    if ($('filemsg')) {
      $('filemsg').textContent = error.message;
    }

  } finally {
    button.disabled = false;
  }
});

/* ============================================================
   PHILGEPS GOVERNMENT AWARD SEARCH
   Supports:
   1. Item keyword only
   2. Supplier name only
   3. Item keyword and supplier name together
   ============================================================ */

$('search')?.addEventListener('click', async () => {
  const query = $('query')?.value.trim() || '';
  const awardee = $('supplierName')?.value.trim() || '';
  const specifications = $('specs')?.value.trim() || '';

  const button = $('search');
  const output = $('results');

  if (!query && !awardee) {
    alert('Enter an item keyword or supplier name.');
    $('query')?.focus();
    return;
  }

  if (button.disabled) return;

  searches++;

  if ($('searchCount')) {
    $('searchCount').textContent = searches;
  }

  button.disabled = true;
  button.textContent = 'Searching Government Awards...';

  if (output) {
    output.innerHTML =
      '<p class="muted">Searching published PhilGEPS award records. Please wait...</p>';
  }

  try {
    const requestBody = {
      query,
      awardee,
      specifications,
      limit: 50
    };

    const result = await api('/api/search-awards', {
      method: 'POST',
      body: JSON.stringify(requestBody)
    });

    currentAwards = Array.isArray(result.awards)
      ? result.awards
      : [];

    renderAwardResults(result);

  } catch (error) {
    currentAwards = [];

    if (output) {
      output.innerHTML = `
        <p class="notice">
          ${esc(error.message)}
          <br>
          <a
            href="https://philgeps.gov.ph/Indexes/getAwardNotices"
            target="_blank"
            rel="noopener noreferrer">
            Open PhilGEPS Open Data
          </a>
        </p>
      `;
    }

  } finally {
    button.disabled = false;
    button.textContent = 'Search Government Awards';
  }
});

/* ============================================================
   DISPLAY AWARD SEARCH RESULTS
   ============================================================ */

function renderAwardResults(result) {
  const output = $('results');

  if (!output) return;

  const count = Number(
    result.count ?? currentAwards.length
  );

  let html = `
    <h3>${count} published award record(s)</h3>
    <p class="meta">${esc(result.note || '')}</p>
  `;

  if (currentAwards.length) {
    html += currentAwards.map((award, index) => `
      <article class="result-card">

        <h3>
          ${esc(award.project_title || 'Untitled award')}
        </h3>

        <div>
          <b>
            ${esc(award.awardee_name || 'Awardee not stated')}
          </b>
        </div>

        <div class="meta">
          ${esc(award.procuring_entity || 'Agency not stated')}
          ·
          ${esc(formatDate(award.award_date))}
        </div>

        <p class="amount">
          ${money(award.contract_amount)}
          <span class="meta">total contract amount</span>
        </p>

        <div class="result-actions">

          <button
            class="smallbtn"
            type="button"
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

  // Attach transfer buttons after rendering.
  output.querySelectorAll('[data-save-award]').forEach(button => {
    button.addEventListener('click', () => {
      const index = Number(button.dataset.saveAward);
      saveAwardSupplier(index);
    });
  });
}

/* ============================================================
   TRANSFER AWARDEE TO SUPPLIER POOL
   ============================================================ */

function saveAwardSupplier(index) {
  const award = currentAwards[index];

  if (!award) {
    alert('Award record not found.');
    return;
  }

  if (!award.awardee_name) {
    alert(
      'The official award record has no extracted supplier name. Verify the official notice before saving.'
    );
    return;
  }

  // Populate supplier information.
  $('sname').value = award.awardee_name || '';

  if ($('scategory')) {
    $('scategory').value =
      award.business_category ||
      award.classification ||
      'From PhilGEPS award search';
  }

  if ($('saddress')) {
    $('saddress').value =
      award.supplier_address ||
      award.awardee_address ||
      '';
  }

  if ($('scontact')) {
    $('scontact').value =
      award.supplier_contact_person ||
      award.awardee_contact_person ||
      '';
  }

  if ($('ssource')) {
    $('ssource').value = award.source_url || '';
  }

  if ($('sstatus')) {
    $('sstatus').value = 'Source Verified';
  }

  if ($('sdate')) {
    $('sdate').value = new Date().toISOString().slice(0, 10);
  }

  if ($('smethod')) {
    $('smethod').value =
      'Official PhilGEPS / PS-PhilGEPS award notice';
  }

  if ($('sreference')) {
    $('sreference').value =
      award.award_number ||
      award.notice_reference_number ||
      '';
  }

  if ($('sverifier')) {
    $('sverifier').value = '';
  }

  $('snotes').value = [
    'Matched official award: ' + (award.project_title || 'Not stated'),
    'Agency: ' + (award.procuring_entity || 'Not stated'),
    'Contract amount: ' + money(award.contract_amount),
    'Approved budget: ' + money(award.approved_budget),
    'Award date: ' + (award.award_date || ''),
    'Award number: ' + (award.award_number || ''),
    'Procurement mode: ' + (award.procurement_mode || ''),
    'Source: ' + (award.source_url || ''),
    'Contact details are source-extracted and require review.'
  ].join('\n');

  // Prepare a new supplier record.
  editingSupplierId = null;

  if ($('editMode')) {
    $('editMode').textContent =
      'New supplier record from official award search.';
  }

  if ($('saveSupplier')) {
    $('saveSupplier').textContent = 'Save Supplier';
  }

  if ($('cancelEdit')) {
    $('cancelEdit').classList.add('hidden');
  }

  // CORRECTED NAVIGATION:
  // This now matches the actual HTML selector.
  showTab('pool');

  $('sname')?.focus();
}

/* ============================================================
   SUPPLIER DATABASE — SAVE
   ============================================================ */

$('saveSupplier')?.addEventListener('click', async () => {
  const name = $('sname')?.value.trim() || '';

  if (!name) {
    alert('Enter the supplier or business name.');
    $('sname')?.focus();
    return;
  }

  const body = {
    business_name: name,
    business_category: $('scategory')?.value || '',
    email: $('semail')?.value || '',
    phone: $('sphone')?.value || '',
    address: $('saddress')?.value || '',
    website: $('swebsite')?.value || '',
    contact_person: $('scontact')?.value || '',
    contact_source_url: $('ssource')?.value || '',
    notes: $('snotes')?.value || '',
    contact_verified: false,
    verification_status: $('sstatus')?.value || 'Unverified',
    verification_date: $('sdate')?.value || null,
    verified_by: $('sverifier')?.value || '',
    verification_method: $('smethod')?.value || '',
    verification_reference: $('sreference')?.value || ''
  };

  const button = $('saveSupplier');

  button.disabled = true;

  try {
    if (editingSupplierId) {
      await api(
        '/api/suppliers/' + encodeURIComponent(editingSupplierId),
        {
          method: 'PUT',
          body: JSON.stringify(body)
        }
      );

      alert('Supplier record updated successfully.');

    } else {
      await api('/api/suppliers', {
        method: 'POST',
        body: JSON.stringify(body)
      });

      alert('Supplier saved successfully.');
    }

    resetSupplierForm();
    await loadPool();
    await loadDashboard();

  } catch (error) {
    alert(error.message);

  } finally {
    button.disabled = false;
  }
});

/* ============================================================
   RESET SUPPLIER FORM
   ============================================================ */

function resetSupplierForm() {
  editingSupplierId = null;

  [
    'sname',
    'scategory',
    'semail',
    'sphone',
    'saddress',
    'swebsite',
    'scontact',
    'ssource',
    'snotes',
    'sdate',
    'sverifier',
    'smethod',
    'sreference'
  ].forEach(id => {
    if ($(id)) $(id).value = '';
  });

  if ($('sstatus')) {
    $('sstatus').value = 'Unverified';
  }

  if ($('editMode')) {
    $('editMode').textContent = '';
  }

  if ($('saveSupplier')) {
    $('saveSupplier').textContent = 'Save Supplier';
  }

  if ($('cancelEdit')) {
    $('cancelEdit').classList.add('hidden');
  }
}

$('cancelEdit')?.addEventListener('click', resetSupplierForm);

/* ============================================================
   LOAD SUPPLIER DATABASE
   ============================================================ */

async function loadPool() {
  const output = $('poolList');

  if (!output) return;

  output.innerHTML =
    '<p class="muted">Loading supplier records...</p>';

  try {
    const suppliers = await api('/api/suppliers');

    if (!Array.isArray(suppliers) || !suppliers.length) {
      output.innerHTML =
        '<div class="empty">No suppliers saved yet.</div>';
      return;
    }

    output.innerHTML = suppliers.map(supplier => `
      <article class="supplier-card">

        <h3>${esc(supplier.business_name)}</h3>

        <div class="meta">
          ${esc(supplier.business_category || 'Uncategorized')}
          ·
          ${esc(
            supplier.verification_status ||
            (supplier.contact_verified
              ? 'Verified contact'
              : 'Contact not verified')
          )}
        </div>

        <p>
          ${esc(supplier.address || 'Address not recorded')}
          <br>
          ${esc(supplier.email || 'No email')}
          ·
          ${esc(supplier.phone || 'No phone')}

          <br>
          <b>Contact person:</b>
          ${esc(supplier.contact_person || 'Not recorded')}

          <br>
          <b>Verified by:</b>
          ${esc(supplier.verified_by || 'Not recorded')}

          ${supplier.verification_date ? `
            <br>
            <b>Verification date:</b>
            ${esc(formatDate(supplier.verification_date))}
          ` : ''}

          ${supplier.verification_method ? `
            <br>
            <b>Method:</b>
            ${esc(supplier.verification_method)}
          ` : ''}

          ${supplier.verification_reference ? `
            <br>
            <b>Reference:</b>
            ${esc(supplier.verification_reference)}
          ` : ''}
        </p>

        ${supplier.notes ? `
          <p>${esc(supplier.notes)}</p>
        ` : ''}

        ${supplier.website ? `
          <a
            href="${safeUrl(supplier.website)}"
            target="_blank"
            rel="noopener noreferrer">
            Website ↗
          </a>
        ` : ''}

        ${supplier.contact_source_url ? `
          <a
            href="${safeUrl(supplier.contact_source_url)}"
            target="_blank"
            rel="noopener noreferrer">
            Contact source ↗
          </a>
        ` : ''}

        <p>
          <button
            type="button"
            class="smallbtn"
            data-edit-supplier="${esc(supplier.id)}">
            Edit supplier
          </button>

          <button
            type="button"
            class="smallbtn"
            data-delete-supplier="${esc(supplier.id)}">
            Delete supplier
          </button>
        </p>

      </article>
    `).join('');

    output.querySelectorAll('[data-edit-supplier]').forEach(button => {
      button.addEventListener('click', () => {
        editSupplier(button.dataset.editSupplier);
      });
    });

    output.querySelectorAll('[data-delete-supplier]').forEach(button => {
      button.addEventListener('click', () => {
        deleteSupplier(button.dataset.deleteSupplier);
      });
    });

  } catch (error) {
    output.innerHTML =
      `<p class="notice">${esc(error.message)}</p>`;
  }
}

/* ============================================================
   EDIT SUPPLIER
   ============================================================ */

async function editSupplier(id) {
  try {
    const supplier = await api(
      '/api/suppliers/' + encodeURIComponent(id)
    );

    editingSupplierId = id;

    const fields = {
      sname: 'business_name',
      scategory: 'business_category',
      semail: 'email',
      sphone: 'phone',
      saddress: 'address',
      swebsite: 'website',
      scontact: 'contact_person',
      ssource: 'contact_source_url',
      snotes: 'notes',
      sstatus: 'verification_status',
      sdate: 'verification_date',
      sverifier: 'verified_by',
      smethod: 'verification_method',
      sreference: 'verification_reference'
    };

    Object.entries(fields).forEach(([id, key]) => {
      if ($(id)) {
        $(id).value = supplier[key] || '';
      }
    });

    if ($('editMode')) {
      $('editMode').textContent =
        'Editing supplier record: ' +
        (supplier.business_name || '');
    }

    if ($('saveSupplier')) {
      $('saveSupplier').textContent = 'Update Supplier';
    }

    $('cancelEdit')?.classList.remove('hidden');

    window.scrollTo({
      top: 0,
      behavior: 'smooth'
    });

    $('sname')?.focus();

  } catch (error) {
    alert('Unable to load supplier record: ' + error.message);
  }
}

/* ============================================================
   DELETE SUPPLIER
   ============================================================ */

async function deleteSupplier(id) {
  if (!confirm('Delete this supplier from your pool?')) {
    return;
  }

  try {
    await api(
      '/api/suppliers/' + encodeURIComponent(id),
      { method: 'DELETE' }
    );

    await loadPool();
    await loadDashboard();

  } catch (error) {
    alert(error.message);
  }
}

$('refreshPool')?.addEventListener('click', loadPool);

// Preserve compatibility with any existing inline calls.
window.deleteSupplier = deleteSupplier;
window.saveAwardSupplier = saveAwardSupplier;

/* ============================================================
   PRICE REFERENCE DATABASE — SAVE
   ============================================================ */

$('savePrice')?.addEventListener('click', async () => {
  const item = $('pitem')?.value.trim() || '';
  const price = $('pprice')?.value;

  if (!item || price === '') {
    alert('Enter the item name and unit price.');
    return;
  }

  const body = {
    item_name: item,
    specifications: $('pspec')?.value || '',
    unit: $('punit')?.value || '',
    unit_price: price,
    price_type: $('ptype')?.value || '',
    source_name: $('psource')?.value || '',
    source_url: $('purl')?.value || '',
    observed_at: $('pdate')?.value || ''
  };

  const button = $('savePrice');
  button.disabled = true;

  try {
    await api('/api/prices', {
      method: 'POST',
      body: JSON.stringify(body)
    });

    alert('Price reference saved successfully.');

    await loadPrices();
    await loadDashboard();

  } catch (error) {
    alert(error.message);

  } finally {
    button.disabled = false;
  }
});

$('loadPrices')?.addEventListener('click', loadPrices);

/* ============================================================
   LOAD PRICE REFERENCES
   ============================================================ */

async function loadPrices() {
  const output = $('priceResults');

  if (!output) return;

  output.innerHTML =
    '<p class="muted">Loading price references...</p>';

  try {
    const result = await api(
      '/api/prices?q=' +
      encodeURIComponent($('priceQuery')?.value || '')
    );

    const records = Array.isArray(result.records)
      ? result.records
      : [];

    let html = '';

    if (result.summary) {
      html += `
        <div class="metric">
          <span>
            Records:
            <b>${esc(result.summary.count)}</b>
          </span>

          <span>
            Lowest:
            <b>${money(result.summary.low)}</b>
          </span>

          <span>
            Median:
            <b>${money(result.summary.median)}</b>
          </span>

          <span>
            Highest:
            <b>${money(result.summary.high)}</b>
          </span>
        </div>
      `;
    } else {
      html +=
        '<div class="empty">No saved comparable prices yet.</div>';
    }

    html += records.map(price => `
      <article class="price-card">

        <b>${esc(price.item_name)}</b>
        —
        <span class="amount">
          ${money(price.unit_price)}
        </span>
        /
        ${esc(price.unit || 'unit')}

        <div class="meta">
          ${esc(price.specifications || '')}
          ·
          ${esc(price.price_type || '')}
          ·
          ${esc(price.source_name || 'Source not stated')}
          ·
          ${esc(price.observed_at || '')}
        </div>

        ${price.source_url ? `
          <a
            target="_blank"
            rel="noopener noreferrer"
            href="${safeUrl(price.source_url)}">
            Evidence source ↗
          </a>
        ` : ''}

      </article>
    `).join('');

    html += `
      <p class="notice">${esc(result.note || '')}</p>
    `;

    output.innerHTML = html;

  } catch (error) {
    output.innerHTML =
      `<p class="notice">${esc(error.message)}</p>`;
  }
}

/* ============================================================
   DASHBOARD
   ============================================================ */

async function loadDashboard() {
  try {
    const health = await api('/api/health');

    if ($('dbStatus')) {
      $('dbStatus').textContent = health.database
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
    const suppliers = await api('/api/suppliers');

    if ($('supplierCount')) {
      $('supplierCount').textContent =
        suppliers.length.toLocaleString();
    }

  } catch {
    if ($('supplierCount')) {
      $('supplierCount').textContent = '—';
    }
  }

  try {
    const awards = await api('/api/awards');

    if ($('awardCount')) {
      $('awardCount').textContent =
        awards.length.toLocaleString();
    }

  } catch {
    if ($('awardCount')) {
      $('awardCount').textContent = '—';
    }
  }

  try {
    const prices = await api('/api/prices');

    if ($('priceCount')) {
      $('priceCount').textContent =
        (prices.records || []).length.toLocaleString();
    }

  } catch {
    if ($('priceCount')) {
      $('priceCount').textContent = '—';
    }
  }
}

/* ============================================================
   EXPORT AWARD SEARCH RESULTS TO CSV
   ============================================================ */

$('exportResults')?.addEventListener('click', () => {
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

  const blob = new Blob(
    ['\uFEFF' + csv],
    { type: 'text/csv;charset=utf-8;' }
  );

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');

  link.href = url;
  link.download = 'supplier-pulse-award-results.csv';

  document.body.appendChild(link);
  link.click();
  link.remove();

  URL.revokeObjectURL(url);
});

/* ============================================================
   INITIALIZATION
   ============================================================ */

// Set the default date for new price references.
if ($('pdate')) {
  $('pdate').value = new Date().toISOString().slice(0, 10);
}

// Initialize dashboard statistics.
loadDashboard();

// Expose tab function for compatibility with other page controls.
window.showTab = showTab;

console.log('Cyxhunter Supplier Pulse 2.6.4 initialized.');
