
/* ============================================================
   CYXHUNTER SUPPLIER PULSE
   Frontend Application Script
   Version: 2.6.8
   Compatible with existing 2.6.x HTML and API routes

   FIX:
   - Correct navigation selectors: .tabs .tab
   - Correct content selectors: .tab-panel
   - Supports Supplier Discovery, Supplier Pool and Prices
   - Fixes awardee transfer to Supplier Pool
   - Adds visible search loading status and spinner
   - Prevents duplicate searches
   - Preserves existing API routes and database workflows
   ============================================================ */

'use strict';

const $ = id => document.getElementById(id);

let currentAwards = [];
let searches = 0;
let editingSupplierId = null;
let adminCsrfToken = null;
let isAdmin = false;
let isSearchingAwards = false;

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
  const method = String(options.method || 'GET').toUpperCase();
  const headers = {
    ...(options.headers || {})
  };

  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) &&
      adminCsrfToken) {
    headers['x-csrf-token'] = adminCsrfToken;
  }

  const response = await fetch(path, {
    ...options,
    method,
    headers,
    credentials: 'same-origin'
  });

  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await response.json()
    : await response.text();

  if (!response.ok) {
    const message = typeof data === 'object'
      ? data.error || data.message
      : data;

    throw new Error(message || `Request failed (${response.status})`);
  }

  return data;
}

function notify(message, type = 'info') {
  const target = $('message') || $('statusMessage') || $('alert');

  if (target) {
    target.textContent = message;
    target.className = `message ${type}`;
    target.classList.remove('hidden');
    return;
  }

  console.log(`[${type}] ${message}`);
}

function setText(id, value) {
  const element = $(id);
  if (element) element.textContent = value ?? '';
}

function setValue(id, value) {
  const element = $(id);
  if (element) element.value = value ?? '';
}

function setVisible(element, visible) {
  if (!element) return;
  element.classList.toggle('hidden', !visible);
}

/* ============================================================
   NAVIGATION
   ============================================================ */

function showTab(id, clickedButton) {
  const panel = $(id);

  if (!panel || !panel.classList.contains('tab-panel')) {
    console.warn(`Tab panel not found: ${id}`);
    return;
  }

  document.querySelectorAll('.tab-panel').forEach(item => {
    item.classList.toggle('hidden', item !== panel);
  });

  document.querySelectorAll('.tabs .tab').forEach(button => {
    button.classList.toggle(
      'active',
      button.dataset.tab === id
    );
  });

  if (clickedButton) {
    clickedButton.classList.add('active');
  }

  if (id === 'pool') loadPool();
  if (id === 'prices') loadPrices();
  if (id === 'reports') loadDashboard();
}

document.querySelectorAll('.tabs .tab').forEach(button => {
  button.addEventListener('click', () => {
    showTab(button.dataset.tab, button);
  });
});

document.querySelectorAll('[data-goto]').forEach(button => {
  button.addEventListener('click', () => {
    showTab(button.dataset.goto);
  });
});

/* ============================================================
   ADMIN AUTHENTICATION
   ============================================================ */

function renderAdminAccess(authenticated, message = '') {
  isAdmin = Boolean(authenticated);

  setVisible($('adminLogin'), !isAdmin);
  setVisible($('adminLogout'), isAdmin);
  setVisible($('adminLoginForm'), false);

  document.querySelectorAll('[data-admin-only]').forEach(element => {
    setVisible(element, isAdmin);
  });

  document.querySelectorAll('.admin-only').forEach(element => {
    setVisible(element, isAdmin);
  });

  if ($('adminStatus')) {
    $('adminStatus').textContent = message ||
      (isAdmin ? 'Administrator access active.' : 'Public access.');
  }

  if (!isAdmin) {
    adminCsrfToken = null;
  }
}

async function refreshAdminStatus() {
  try {
    const result = await api('/api/admin/status');

    if (result.authenticated) {
      adminCsrfToken = result.csrfToken || null;
      renderAdminAccess(true, 'Administrator access active.');
    } else {
      adminCsrfToken = null;
      renderAdminAccess(false, 'Public access. Administrator login required for changes.');
    }
  } catch (error) {
    adminCsrfToken = null;
    renderAdminAccess(false, 'Unable to verify administrator access.');
    console.error('Admin status check failed:', error);
  }
}

$('adminLogin')?.addEventListener('click', () => {
  const form = $('adminLoginForm');

  if (!form) {
    console.error('Admin login form element not found.');
    return;
  }

  form.classList.remove('hidden');

  if ($('adminPassword')) {
    $('adminPassword').focus();
  }

  if ($('adminStatus')) {
    $('adminStatus').textContent = 'Enter administrator password.';
  }
});

$('adminSubmit')?.addEventListener('click', async () => {
  const button = $('adminSubmit');
  const password = $('adminPassword')?.value || '';

  if (!password.trim()) {
    if ($('adminStatus')) {
      $('adminStatus').textContent = 'Enter administrator password.';
    }
    $('adminPassword')?.focus();
    return;
  }

  button.disabled = true;
  button.textContent = 'Signing in...';

  try {
    const result = await api('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ password })
    });

    adminCsrfToken = result.csrfToken || null;

    if (!adminCsrfToken) {
      throw new Error('Login response did not include a security token.');
    }

    if ($('adminPassword')) $('adminPassword').value = '';

    renderAdminAccess(true, 'Administrator login successful.');

    await Promise.all([
      loadPool(),
      loadPrices(),
      loadDashboard()
    ]);

  } catch (error) {
    adminCsrfToken = null;

    if ($('adminStatus')) {
      $('adminStatus').textContent = error.message;
    }

    console.error('Administrator login failed:', error);

  } finally {
    button.disabled = false;
    button.textContent = 'Sign in';
  }
});

$('adminPassword')?.addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    $('adminSubmit')?.click();
  }
});

$('adminLogout')?.addEventListener('click', async () => {
  const button = $('adminLogout');
  button.disabled = true;

  try {
    await api('/api/admin/logout', {
      method: 'POST'
    });

    adminCsrfToken = null;

    renderAdminAccess(
      false,
      'You have been logged out. Public search remains available.'
    );

    await loadPool();
    await loadDashboard();

  } catch (error) {
    if ($('adminStatus')) {
      $('adminStatus').textContent = error.message;
    }

  } finally {
    button.disabled = false;
  }
});

/* ============================================================
   SUPPLIER DISCOVERY
   ============================================================ */

function getSearchValues() {
  const query =
    $('query')?.value ||
    $('searchQuery')?.value ||
    $('itemSearch')?.value ||
    '';

  const awardee =
    $('supplierName')?.value ||
    $('awardee')?.value ||
    '';

  const specifications =
    $('specs')?.value ||
    $('specifications')?.value ||
    '';

  return {
    query: [query, specifications].filter(Boolean).join(' ').trim(),
    awardee: awardee.trim(),
    specifications: specifications.trim()
  };
}

function renderSources(sources) {
  const target = $('sourceStatus') || $('sourcesStatus');
  if (!target || !sources) return;

  target.innerHTML = Object.entries(sources).map(([key, value]) => `
    <div class="source-status">
      <strong>${esc(key)}</strong>
      <span>${value.online ? 'Online' : 'Unavailable'}</span>
      <small>${esc(value.error || '')}</small>
    </div>
  `).join('');
}

function renderAwards(awards) {
  const target = $('results') || $('searchResults') || $('awardResults');
  if (!target) return;

  if (!Array.isArray(awards) || !awards.length) {
    target.innerHTML = '<p>No matching award records found.</p>';
    return;
  }

  target.innerHTML = awards.map((award, index) => {
    const name = award.awardee_name || award.awardee || 'Not stated';
    const title = award.project_title || award.title || 'Untitled award';
    const amount = money(award.contract_amount);
    const number = award.award_number || award.philgeps_award_id || 'Not stated';
    const source = safeUrl(award.source_url || '');

    return `
      <article class="award-card">
        <h3>${esc(title)}</h3>
        <p><strong>Supplier:</strong> ${esc(name)}</p>
        <p><strong>Award No.:</strong> ${esc(number)}</p>
        <p><strong>Procuring Entity:</strong>
          ${esc(award.procuring_entity || 'Not stated')}</p>
        <p><strong>Contract Amount:</strong> ${esc(amount)}</p>
        <p><strong>Award Date:</strong> ${esc(formatDate(award.award_date))}</p>
        <p><strong>Source:</strong>
          <a href="${esc(source)}" target="_blank" rel="noopener noreferrer">
            Official source
          </a>
        </p>
        <button type="button" class="btn"
          data-save-award="${index}">
          Save Supplier
        </button>
      </article>
    `;
  }).join('');

  target.querySelectorAll('[data-save-award]').forEach(button => {
    button.addEventListener('click', () => {
      const index = Number(button.dataset.saveAward);
      saveAwardSupplier(index);
    });
  });
}

/* ============================================================
   SEARCH LOADING STATUS
   ============================================================ */

function getSearchStatusElement(button) {
  let status = $('searchStatus');

  if (!status) {
    status = document.createElement('div');
    status.id = 'searchStatus';
    status.className = 'search-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.style.display = 'none';
    status.style.marginTop = '10px';
    status.style.padding = '10px 12px';
    status.style.borderRadius = '8px';
    status.style.fontSize = '14px';
    status.style.background = '#eaf3ff';
    status.style.color = '#174ea6';
    status.style.border = '1px solid #c9ddff';

    if (button?.parentNode) {
      button.insertAdjacentElement('afterend', status);
    } else {
      const results = $('results');
      if (results?.parentNode) {
        results.parentNode.insertBefore(status, results);
      }
    }
  }

  return status;
}

function setSearchStatus(message, state = 'loading') {
  const button =
    $('search') ||
    $('searchAwards') ||
    $('searchButton') ||
    $('searchBtn');

  const status = getSearchStatusElement(button);
  if (!status) return;

  status.style.display = 'block';
  status.textContent = message;

  if (state === 'success') {
    status.style.background = '#edf7ed';
    status.style.color = '#216e39';
    status.style.borderColor = '#c7e5ce';
  } else if (state === 'error') {
    status.style.background = '#fff0f0';
    status.style.color = '#a12622';
    status.style.borderColor = '#f0c7c5';
  } else {
    status.style.background = '#eaf3ff';
    status.style.color = '#174ea6';
    status.style.borderColor = '#c9ddff';
  }
}

/* ============================================================
   SEARCH GOVERNMENT AWARDS
   ============================================================ */

async function searchAwards() {
  if (isSearchingAwards) return;

  const values = getSearchValues();

  if (!values.query && !values.awardee) {
    notify('Enter an item, specification or supplier name.', 'warning');
    return;
  }

  const button =
    $('search') ||
    $('searchAwards') ||
    $('searchButton') ||
    $('searchBtn');

  isSearchingAwards = true;

  if (button) {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.dataset.originalText =
      button.textContent.trim() || 'Search Government Awards';

    button.innerHTML = `
      <span class="search-spinner"
        aria-hidden="true"
        style="
          display:inline-block;
          width:13px;
          height:13px;
          margin-right:8px;
          border:2px solid currentColor;
          border-right-color:transparent;
          border-radius:50%;
          vertical-align:-2px;
          animation:cyxSearchSpin .7s linear infinite">
      </span>
      Searching...
    `;
  }

  if (!$('cyxSearchSpinnerStyle')) {
    const style = document.createElement('style');
    style.id = 'cyxSearchSpinnerStyle';
    style.textContent = `
      @keyframes cyxSearchSpin {
        to { transform: rotate(360deg); }
      }
    `;
    document.head.appendChild(style);
  }

  setSearchStatus(
    'Searching government award records. Please wait. This may take a little while...',
    'loading'
  );

  try {
    const result = await api('/api/search-awards', {
      method: 'POST',
      body: JSON.stringify({
        query: values.query,
        awardee: values.awardee,
        specifications: values.specifications,
        limit: 50
      })
    });

    currentAwards = result.awards || [];
    searches++;

    renderAwards(currentAwards);
    renderSources(result.sources);

    setText('resultCount', currentAwards.length);
    setText('searchCount', searches);

    setSearchStatus(
      `Search completed. ${currentAwards.length} award record${currentAwards.length === 1 ? '' : 's'} found.`,
      'success'
    );

    if (!currentAwards.length) {
      notify('No matching award records found.', 'info');
    }

  } catch (error) {
    setSearchStatus(`Search failed: ${error.message}`, 'error');
    notify(error.message, 'error');
    console.error('Award search failed:', error);

  } finally {
    isSearchingAwards = false;

    if (button) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      button.textContent =
        button.dataset.originalText || 'Search Government Awards';

      delete button.dataset.originalText;
    }
  }
}

// The current HTML uses id="search" for this button.
$('search')?.addEventListener('click', searchAwards);
$('searchAwards')?.addEventListener('click', searchAwards);
$('searchButton')?.addEventListener('click', searchAwards);
$('searchBtn')?.addEventListener('click', searchAwards);

/* ============================================================
   TRANSFER AWARD TO SUPPLIER POOL
   ============================================================ */

function fillSupplierForm(award) {
  const supplierName =
    award.awardee_name ||
    award.awardee ||
    award.supplier_name ||
    '';

  setValue('sid', '');
  setValue('sname', supplierName);
  setValue('sbusiness', supplierName);
  setValue('scategory', award.business_category || '');
  setValue('saddress', award.supplier_address || award.address || '');
  setValue('semail', award.supplier_email || award.email || '');
  setValue('sphone', award.supplier_phone || award.phone || '');
  setValue('swebsite', award.website || '');
  setValue('scontact', award.supplier_contact_person ||
    award.awardee_contact_person || award.contact_person || '');

  setValue('sstatus', 'Unverified');
  setValue('sverifier', '');
  setValue('smethod', '');
  setValue('sreference', '');

  const notes = [
    `Project: ${award.project_title || ''}`,
    `Procuring Entity: ${award.procuring_entity || ''}`,
    `Award Number: ${award.award_number || award.philgeps_award_id || ''}`,
    `Contract Amount: ${award.contract_amount ?? ''}`,
    `Approved Budget: ${award.approved_budget ?? ''}`,
    `Award Date: ${award.award_date || ''}`,
    `Source: ${award.source_url || ''}`
  ].filter(Boolean).join('\n');

  setValue('snotes', notes);

  editingSupplierId = null;
}

function saveAwardSupplier(index) {
  const award = currentAwards[index];

  if (!award) {
    notify('Award record could not be found.', 'error');
    return;
  }

  const supplierName =
    award.awardee_name ||
    award.awardee ||
    award.supplier_name ||
    '';

  if (!supplierName.trim()) {
    notify('The award record has no supplier name. It cannot be transferred.', 'warning');
    return;
  }

  fillSupplierForm(award);
  showTab('pool');

  notify(
    `Award details transferred for ${supplierName}. Review the information and click Save Supplier.`,
    'success'
  );
}

/* ============================================================
   SUPPLIER FORM
   ============================================================ */

function supplierPayload() {
  return {
    business_name:
      $('sname')?.value ||
      $('sbusiness')?.value ||
      '',

    business_category: $('scategory')?.value || '',
    address: $('saddress')?.value || '',
    email: $('semail')?.value || '',
    phone: $('sphone')?.value || '',
    website: $('swebsite')?.value || '',
    contact_person: $('scontact')?.value || '',
    contact_source_url: $('scontactsource')?.value || '',
    notes: $('snotes')?.value || '',

    verification_status: $('sstatus')?.value || 'Unverified',
    verification_date: $('sdate')?.value || '',
    verified_by: $('sverifier')?.value || '',
    verification_method: $('smethod')?.value || '',
    verification_reference: $('sreference')?.value || ''
  };
}

function clearSupplierForm() {
  closeContactCopyWindow();
  [
    'sid', 'sname', 'sbusiness', 'scategory',
    'saddress', 'semail', 'sphone', 'swebsite',
    'scontact', 'scontactsource', 'snotes',
    'sdate', 'sverifier', 'smethod', 'sreference'
  ].forEach(id => setValue(id, ''));

  setValue('sstatus', 'Unverified');

  editingSupplierId = null;

  setText('supplierFormTitle', 'Add Supplier');
  setVisible($('editMode'), false);
}

async function saveSupplier() {
  if (!isAdmin || !adminCsrfToken) {
    notify('Administrator login is required to save suppliers.', 'warning');
    return;
  }

  const payload = supplierPayload();

  if (!payload.business_name.trim()) {
    notify('Supplier name is required.', 'warning');
    return;
  }

  const button = $('saveSupplier');

  if (button) {
    button.disabled = true;
    button.textContent = 'Saving...';
  }

  try {
    const editing = Boolean(editingSupplierId);

    const result = await api(
      editing
        ? `/api/suppliers/${encodeURIComponent(editingSupplierId)}`
        : '/api/suppliers',
      {
        method: editing ? 'PUT' : 'POST',
        body: JSON.stringify(payload)
      }
    );

    notify(
      editing ? 'Supplier record updated.' : 'Supplier saved successfully.',
      'success'
    );

    clearSupplierForm();
    await loadPool();
    await loadDashboard();

    return result;

  } catch (error) {
    notify(error.message, 'error');
    console.error('Save supplier failed:', error);

  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = 'Save Supplier';
    }
  }
}

$('saveSupplier')?.addEventListener('click', saveSupplier);
$('cancelSupplier')?.addEventListener('click', clearSupplierForm);
$('cancelEdit')?.addEventListener('click', clearSupplierForm);

/* ============================================================
   SUPPLIER POOL
   ============================================================ */

function renderSuppliers(suppliers) {
  const target = $('poolList') ||
    $('supplierList') ||
    $('suppliersList') ||
    $('supplierRecords');

  if (!target) return;

  if (!Array.isArray(suppliers) || !suppliers.length) {
    target.innerHTML = '<p>No suppliers saved yet.</p>';
    setText('supplierCount', '0');
    return;
  }

  setText('supplierCount', suppliers.length);

  target.innerHTML = suppliers.map(supplier => `
    <article class="supplier-card">
      <h3>${esc(supplier.business_name || 'Unnamed supplier')}</h3>
      <p><strong>Category:</strong> ${esc(supplier.business_category || 'Not stated')}</p>
      <p><strong>Address:</strong> ${esc(supplier.address || 'Not stated')}</p>
      <p><strong>Email:</strong> ${esc(supplier.email || 'Not stated')}</p>
      <p><strong>Phone:</strong> ${esc(supplier.phone || 'Not stated')}</p>
      <p><strong>Contact Person:</strong> ${esc(supplier.contact_person || 'Not stated')}</p>
      <p><strong>Verification:</strong>
        ${esc(supplier.verification_status || 'Unverified')}</p>
      <div class="supplier-actions">
        <button type="button" class="btn secondary"
          data-edit-supplier="${esc(supplier.id)}">
          Edit
        </button>
        <button type="button" class="btn danger"
          data-delete-supplier="${esc(supplier.id)}">
          Delete
        </button>
      </div>
    </article>
  `).join('');

  target.querySelectorAll('[data-edit-supplier]').forEach(button => {
    button.addEventListener('click', () => {
      editSupplier(button.dataset.editSupplier);
    });
  });

  target.querySelectorAll('[data-delete-supplier]').forEach(button => {
    button.addEventListener('click', () => {
      deleteSupplier(button.dataset.deleteSupplier);
    });
  });

  target.querySelectorAll('.supplier-actions button').forEach(button => {
    setVisible(button, isAdmin);
  });
}

async function loadPool() {
  const target = $('poolList') ||
    $('supplierList') ||
    $('suppliersList') ||
    $('supplierRecords');

  if (!target) return;

  try {
    const suppliers = await api('/api/suppliers');
    renderSuppliers(suppliers);
    await populateContactSupplierOptions();

  } catch (error) {
    target.innerHTML = `<p>${esc(error.message)}</p>`;
    console.error('Supplier list failed:', error);
  }
}

async function editSupplier(id) {
  if (!isAdmin) {
    notify('Administrator access is required.', 'warning');
    return;
  }

  try {
    const supplier = await api(`/api/suppliers/${encodeURIComponent(id)}`);

    editingSupplierId = supplier.id;

    setValue('sid', supplier.id);
    setValue('sname', supplier.business_name);
    setValue('sbusiness', supplier.business_name);
    setValue('scategory', supplier.business_category);
    setValue('saddress', supplier.address);
    setValue('semail', supplier.email);
    setValue('sphone', supplier.phone);
    setValue('swebsite', supplier.website);
    setValue('scontact', supplier.contact_person);
    setValue('scontactsource', supplier.contact_source_url);
    setValue('snotes', supplier.notes);
    setValue('sstatus', supplier.verification_status || 'Unverified');
    setValue('sdate', supplier.verification_date);
    setValue('sverifier', supplier.verified_by);
    setValue('smethod', supplier.verification_method);
    setValue('sreference', supplier.verification_reference);

    setText('supplierFormTitle', 'Edit Supplier');
    setVisible($('editMode'), true);
    renderContactCopyWindow();

    window.scrollTo({ top: 0, behavior: 'smooth' });

  } catch (error) {
    notify(error.message, 'error');
  }
}

async function deleteSupplier(id) {
  if (!isAdmin || !adminCsrfToken) {
    notify('Administrator access is required.', 'warning');
    return;
  }

  if (!confirm('Are you sure you want to delete this supplier?')) {
    return;
  }

  try {
    await api(`/api/suppliers/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    });

    notify('Supplier deleted.', 'success');
    await loadPool();
    await loadDashboard();

  } catch (error) {
    notify(error.message, 'error');
  }
}

$('refreshPool')?.addEventListener('click', loadPool);
$('refreshDatabase')?.addEventListener('click', loadPool);

/* ============================================================
   AUTO CONTACT SEARCH — 2.6.12
   Public read/search; no automatic database writes.
   ============================================================ */
let contactSearchData = null;
let lastContactSupplier = null;

function setContactStatus(message, type = 'info') {
  const el = $('contactSearchStatus');
  if (!el) return;
  el.textContent = message;
  el.dataset.status = type;
}

async function populateContactSupplierOptions() {
  const select = $('contactSupplierSelect');
  if (!select) return;
  try {
    const records = await api('/api/suppliers');
    const prior = select.value;
    select.innerHTML = '<option value="">Select a saved supplier...</option>' +
      (records || []).map(r => `<option value="${esc(r.id)}">${esc(r.business_name || 'Unnamed supplier')}</option>`).join('');
    if (prior && [...select.options].some(o => o.value === prior)) select.value = prior;
  } catch (error) {
    select.innerHTML = '<option value="">Unable to load suppliers</option>';
    setContactStatus(error.message, 'error');
  }
}

function contactRows() {
  if (!contactSearchData) return [];
  const c = contactSearchData.candidates || {};
  const rows = [];
  const add = (field, values, details) => {
    const list = details?.length ? details : (values || []).map(value => ({value, source:null}));
    list.forEach(item => rows.push({field, value:item.value, source:item.source || null, status:'Unverified'}));
  };
  add('Business email', c.emails, c.email_details);
  add('Telephone', c.telephone?.length ? c.telephone : (c.phones || []).filter(v => !/^(?:\+?63|0)?9\d{9}$/.test(String(v).replace(/[\s().-]/g,''))), c.telephone_details);
  add('Mobile', c.mobile?.length ? c.mobile : (c.phones || []).filter(v => /^(?:\+?63|0)?9\d{9}$/.test(String(v).replace(/[\s().-]/g,''))), c.mobile_details);
  add('Office address', c.addresses, c.address_details);
  add('Website', c.websites, c.website_details);
  add('Contact person', c.contact_people, c.contact_person_details);
  return rows;
}

function renderContactResults() {
  const target = $('contactSearchResults');
  if (!target || !contactSearchData) return;
  const rows = contactRows();
  const sources = contactSearchData.sources || [];
  const fieldHtml = rows.length ? rows.map(r => `<tr><td>${esc(r.field)}</td><td>${esc(r.value)}</td><td>${r.source?.url ? `<a href="${esc(safeUrl(r.source.url))}" target="_blank" rel="noopener noreferrer">${esc(r.source.title || new URL(r.source.url).hostname)}</a>` : '<span class="muted">Source not attached to extracted value</span>'}</td><td><span class="small">${r.status}</span></td></tr>`).join('') : '<tr><td colspan="4">No contact candidates found. Try Search Again later or check the saved supplier name.</td></tr>';
  const sourceHtml = sources.length ? sources.map((s,i) => `<li><a href="${esc(safeUrl(s.url))}" target="_blank" rel="noopener noreferrer">${esc(s.title || 'Public source ' + (i+1))}</a> <span class="small muted">(${esc(s.source_type || 'Public source')})</span></li>`).join('') : '<li>No source links returned.</li>';
  const warnings = (contactSearchData.warnings || []).map(x => `<li>${esc(x)}</li>`).join('');
  target.innerHTML = `<h4>Discovered Contact Details — ${esc(contactSearchData.supplier_name)}</h4>
    <p class="small muted">Retrieved ${esc(formatDate(contactSearchData.retrieved_at))}. Every candidate remains UNVERIFIED.</p>
    <div class="table-wrap"><table><thead><tr><th>Field</th><th>Candidate value</th><th>Source website</th><th>Match status</th></tr></thead><tbody>${fieldHtml}</tbody></table></div>
    <h4>Source Links (${sources.length})</h4><ol>${sourceHtml}</ol>
    ${warnings ? `<h4>Search warnings</h4><ul>${warnings}</ul>` : ''}
    <p class="small muted">PhilGEPS records opened: ${Number(contactSearchData.source_summary?.philgeps_notices_opened || 0)}; public results: ${Number(contactSearchData.source_summary?.public_web_results || 0)}.</p>
    ${isAdmin ? '<p class="small">Administrator: select “Use reviewed values in supplier form” to transfer candidates for manual review. Saving still requires the normal Save Supplier action.</p><button type="button" class="btn secondary" id="applyContactCandidates">Use reviewed values in supplier form</button>' : ''}`;
  if ($('downloadContactCsv')) $('downloadContactCsv').disabled = rows.length === 0;
  if ($('printContactReport')) $('printContactReport').disabled = false;
  if ($('repeatContactSearch')) $('repeatContactSearch').disabled = false;
  $('applyContactCandidates')?.addEventListener('click', applyContactCandidatesToForm);
}

function ensureContactCopyWindow() {
  let panel = $('contactCopyWindow');
  if (panel) return panel;
  panel = document.createElement('aside');
  panel.id = 'contactCopyWindow';
  panel.setAttribute('aria-label', 'Auto contact search copy window');
  panel.style.cssText = 'position:fixed;right:18px;bottom:18px;width:min(370px,calc(100vw - 28px));max-height:58vh;overflow:auto;z-index:9999;background:#fff;border:1px solid #cbd5e1;border-radius:12px;box-shadow:0 12px 36px rgba(15,23,42,.22);padding:12px;display:none;color:#172033;font:13px Arial,sans-serif';
  document.body.appendChild(panel);
  return panel;
}

function closeContactCopyWindow() {
  const panel = $('contactCopyWindow');
  if (panel) panel.style.display = 'none';
}

async function copyContactValue(value, button) {
  const text = String(value ?? '');
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const temp = document.createElement('textarea');
      temp.value = text;
      temp.style.position = 'fixed';
      temp.style.opacity = '0';
      document.body.appendChild(temp);
      temp.select();
      const ok = document.execCommand('copy');
      temp.remove();
      if (!ok) throw new Error('Clipboard copy was blocked by the browser.');
    }
    const old = button?.textContent;
    if (button) { button.textContent = 'Copied'; button.disabled = true; }
    setTimeout(() => { if (button) { button.textContent = old || 'Copy'; button.disabled = false; } }, 1200);
    notify('Contact detail copied. Paste it into the supplier form.', 'success');
  } catch (error) {
    notify('Unable to copy automatically. Select and copy the value manually.', 'warning');
  }
}

function renderContactCopyWindow() {
  if (!isAdmin || !editingSupplierId || !contactSearchData || !lastContactSupplier || String(editingSupplierId) !== String(lastContactSupplier.id)) {
    closeContactCopyWindow();
    return;
  }
  const panel = ensureContactCopyWindow();
  const rows = contactRows();
  const sources = contactSearchData.sources || [];
  const sourceLinks = sources.slice(0, 5).map((s, i) => `<li><a href="${esc(safeUrl(s.url))}" target="_blank" rel="noopener noreferrer">${esc(s.title || `Source ${i+1}`)}</a></li>`).join('');
  const rowsHtml = rows.map((r, i) => `<div style="padding:8px 0;border-top:1px solid #e5e7eb"><div style="font-weight:700;margin-bottom:4px">${esc(r.field)} <span style="font-weight:400;color:#a16207">· Unverified</span></div><div style="overflow-wrap:anywhere;margin-bottom:6px">${esc(r.value)}</div>${r.source?.url ? `<div style="font-size:11px;margin-bottom:6px"><a href="${esc(safeUrl(r.source.url))}" target="_blank" rel="noopener noreferrer">Source: ${esc(r.source.title || r.source.url)}</a></div>` : '<div style="font-size:11px;color:#64748b;margin-bottom:6px">Source not directly associated</div>'}<button type="button" class="btn secondary" data-copy-contact-index="${i}" style="padding:5px 9px;font-size:12px">Copy value</button></div>`).join('');
  panel.innerHTML = `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px"><strong style="font-size:14px">Contact Search Results</strong><button type="button" id="closeContactCopyWindow" aria-label="Close" style="border:0;background:transparent;font-size:20px;cursor:pointer">×</button></div><p style="margin:6px 0;color:#64748b;font-size:12px">${esc(contactSearchData.supplier_name)} · ${rows.length} candidate(s)</p><p style="margin:6px 0 10px;color:#92400e;font-size:12px">Unverified results. Check the source before updating the saved record.</p>${rows.length ? rowsHtml : '<p>No contact candidates are available to copy.</p>'}<div style="border-top:1px solid #e5e7eb;padding-top:8px;margin-top:8px"><strong>Source links</strong><ol style="padding-left:20px">${sourceLinks || '<li>No source links returned.</li>'}</ol></div>`;
  panel.style.display = 'block';
  panel.querySelector('#closeContactCopyWindow')?.addEventListener('click', closeContactCopyWindow);
  panel.querySelectorAll('[data-copy-contact-index]').forEach(button => button.addEventListener('click', () => {
    const index = Number(button.dataset.copyContactIndex);
    const row = rows[index];
    if (row) copyContactValue(row.value, button);
  }));
}

async function runContactSearch() {
  const select = $('contactSupplierSelect');
  const id = select?.value;
  if (!id) { setContactStatus('Select a saved supplier first.', 'warning'); return; }
  const button = $('runContactSearch');
  const repeat = $('repeatContactSearch');
  if (button) { button.disabled = true; button.textContent = 'Searching...'; }
  if (repeat) repeat.disabled = true;
  contactSearchData = null;
  $('contactSearchResults').innerHTML = '<p class="empty">Preparing supplier details and keyword searches...</p>';
  setContactStatus('Step 1 of 3: Loading the saved supplier business name...', 'info');
  try {
    const supplier = await api(`/api/suppliers/${encodeURIComponent(id)}`);
    lastContactSupplier = supplier;
    setContactStatus('Step 2 of 3: Searching PhilGEPS and public sources using the saved supplier name only...', 'info');
    const result = await api('/api/contact-discovery', {method:'POST', body:JSON.stringify({business_name:supplier.business_name})});
    contactSearchData = result;
    renderContactResults();
    renderContactCopyWindow();
    const count = contactRows().length;
    setContactStatus(`Step 3 of 3: Search complete. ${count} candidate contact detail(s) found. All remain unverified.`, 'success');
  } catch (error) {
    $('contactSearchResults').innerHTML = `<p class="empty">${esc(error.message)}</p>`;
    setContactStatus(error.message, 'error');
  } finally {
    if (button) { button.disabled = false; button.textContent = 'Search Now'; }
    if (repeat) repeat.disabled = !contactSearchData;
  }
}

function applyContactCandidatesToForm() {
  if (!isAdmin || !lastContactSupplier || !contactSearchData) {
    notify('Administrator login is required to transfer candidates.', 'warning'); return;
  }
  const c = contactSearchData.candidates || {};
  // Only fill blank fields; never overwrite existing saved values.
  if (!$('semail')?.value && c.emails?.[0]) setValue('semail', c.emails[0]);
  if (!$('sphone')?.value && c.phones?.[0]) setValue('sphone', c.phones[0]);
  if (!$('saddress')?.value && c.addresses?.[0]) setValue('saddress', c.addresses[0]);
  if (!$('swebsite')?.value && c.websites?.[0]) setValue('swebsite', c.websites[0]);
  if (!$('scontact')?.value && c.contact_people?.[0]) setValue('scontact', c.contact_people[0]);
  if (!$('ssource')?.value && contactSearchData.sources?.[0]?.url) setValue('ssource', contactSearchData.sources[0].url);
  editingSupplierId = lastContactSupplier.id;
  setValue('sid', lastContactSupplier.id);
  setValue('sname', lastContactSupplier.business_name);
  setValue('sbusiness', lastContactSupplier.business_name);
  setText('supplierFormTitle', 'Review Contact Discoveries — Edit Supplier');
  setText('editMode', 'Review each candidate carefully. Values are not verified until independently checked. Click Save Supplier only after review.');
  setVisible($('editMode'), true);
  notify('Candidates copied into blank supplier form fields only. Review before saving.', 'success');
  window.scrollTo({top:0, behavior:'smooth'});
}

function downloadContactCsv() {
  if (!contactSearchData) return;
  const rows = [['Supplier','Field','Candidate value','Match status','Retrieved at','Source URL']];
  const sources = contactSearchData.sources || [];
  contactRows().forEach(r => rows.push([contactSearchData.supplier_name,r.field,r.value,'Unverified',contactSearchData.retrieved_at,r.source?.url || '']));
  const csv = rows.map(row => row.map(v => '"' + String(v ?? '').replace(/"/g,'""') + '"').join(',')).join('\r\n');
  const blob = new Blob(['\ufeff' + csv], {type:'text/csv;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = 'cyxhunter-contact-discovery.csv'; a.click(); URL.revokeObjectURL(url);
}

function printContactReport() {
  if (!contactSearchData) return;
  const rows = contactRows().map(r => `<tr><td>${esc(r.field)}</td><td>${esc(r.value)}</td><td>${r.source?.url ? `<a href="${esc(safeUrl(r.source.url))}">${esc(r.source.title || r.source.url)}</a>` : 'Not directly associated'}</td><td>Unverified</td></tr>`).join('');
  const sources = (contactSearchData.sources || []).map(s => `<li><a href="${esc(safeUrl(s.url))}">${esc(s.title || s.url)}</a></li>`).join('');
  const w = window.open('', '_blank');
  if (!w) { notify('Allow pop-ups to open the printable report.', 'warning'); return; }
  w.document.write(`<!doctype html><html><head><title>Supplier Contact Search Report</title><style>body{font:14px Arial;padding:28px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:8px;text-align:left}h1{font-size:20px}</style></head><body><h1>Supplier Contact Search Report</h1><p><b>Supplier:</b> ${esc(contactSearchData.supplier_name)}</p><p><b>Retrieved:</b> ${esc(contactSearchData.retrieved_at)}</p><p>Searches used the saved supplier business name only. All discovered details are unverified candidates.</p><table><tr><th>Field</th><th>Candidate value</th><th>Source website</th><th>Status</th></tr>${rows}</table><h2>Sources</h2><ul>${sources}</ul><script>window.onload=()=>window.print()<\/script></body></html>`);
  w.document.close();
}

$('runContactSearch')?.addEventListener('click', runContactSearch);
$('repeatContactSearch')?.addEventListener('click', runContactSearch);
$('downloadContactCsv')?.addEventListener('click', downloadContactCsv);
$('printContactReport')?.addEventListener('click', printContactReport);
$('contactSupplierSelect')?.addEventListener('focus', populateContactSupplierOptions);

/* ============================================================
   PRICE REFERENCES
   ============================================================ */

function pricePayload() {
  return {
    item_name: $('pitem')?.value || $('pname')?.value || $('itemName')?.value || '',
    specifications: $('pspec')?.value || $('pspecs')?.value || $('priceSpecs')?.value || '',
    unit: $('punit')?.value || 'Unit',
    unit_price: Number($('pprice')?.value || $('unitPrice')?.value || 0),
    quantity: Number($('pquantity')?.value || 0) || null,
    price_type: $('ptype')?.value || 'Supplier quotation',
    source_name: $('psource')?.value || '',
    source_url: $('purl')?.value || '',
    observed_at: $('pdate')?.value || new Date().toISOString().slice(0, 10),
    notes: $('pnotes')?.value || ''
  };
}

async function savePrice() {
  if (!isAdmin || !adminCsrfToken) {
    notify('Administrator login is required to save price references.', 'warning');
    return;
  }

  const payload = pricePayload();

  if (!payload.item_name.trim() || !(payload.unit_price > 0)) {
    notify('Enter an item name and a valid unit price.', 'warning');
    return;
  }

  const button = $('savePrice') || $('savePriceReference');

  if (button) {
    button.disabled = true;
    button.textContent = 'Saving...';
  }

  try {
    await api('/api/prices', {
      method: 'POST',
      body: JSON.stringify(payload)
    });

    notify('Price reference saved successfully.', 'success');

    [
      'pitem', 'pname', 'itemName', 'pspec', 'pspecs', 'priceSpecs',
      'pprice', 'unitPrice', 'pquantity',
      'psource', 'purl', 'pnotes'
    ].forEach(id => setValue(id, ''));

    await loadPrices();
    await loadDashboard();

  } catch (error) {
    notify(error.message, 'error');
    console.error('Save price reference failed:', error);

  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = 'Save Price Reference';
    }
  }
}

$('savePrice')?.addEventListener('click', savePrice);
$('savePriceReference')?.addEventListener('click', savePrice);

function renderPrices(result) {
  const target = $('priceResults') ||
    $('priceList') ||
    $('pricesList') ||
    $('priceRecords');

  if (!target) return;

  const records = Array.isArray(result)
    ? result
    : (result.records || []);

  if (!records.length) {
    target.innerHTML = '<p>No price references saved yet.</p>';
  } else {
    target.innerHTML = records.map(record => `
      <article class="price-card">
        <h3>${esc(record.item_name)}</h3>
        <p><strong>Specifications:</strong>
          ${esc(record.specifications || 'Not stated')}</p>
        <p><strong>Unit:</strong> ${esc(record.unit || 'Unit')}</p>
        <p><strong>Unit Price:</strong> ${esc(money(record.unit_price))}</p>
        <p><strong>Source:</strong> ${esc(record.source_name || 'Not stated')}</p>
        <p><strong>Date:</strong> ${esc(formatDate(record.observed_at))}</p>
      </article>
    `).join('');
  }

  if (!Array.isArray(result) && result.summary) {
    setText('priceLow', money(result.summary.low));
    setText('priceMedian', money(result.summary.median));
    setText('priceHigh', money(result.summary.high));
  }
}

async function loadPrices() {
  const target = $('priceResults') ||
    $('priceList') ||
    $('pricesList') ||
    $('priceRecords');

  if (!target) return;

  try {
    const result = await api('/api/prices');
    renderPrices(result);

  } catch (error) {
    target.innerHTML = `<p>${esc(error.message)}</p>`;
    console.error('Price references failed to load:', error);
  }
}

$('refreshPrices')?.addEventListener('click', loadPrices);
$('loadPrices')?.addEventListener('click', loadPrices);

/* ============================================================
   DASHBOARD
   ============================================================ */

async function loadDashboard() {
  try {
    const result = await api('/api/dashboard');

    const supplierCount = Number(result.supplier_count ?? 0);
    const awardCount = Number(result.award_count ?? 0);
    const priceCount = Number(result.price_count ?? 0);
    const contractValue = money(result.recorded_contract_value);

    setText('totalSuppliers', supplierCount);
    setText('totalAwards', awardCount);
    setText('totalPrices', priceCount);
    setText('totalContractValue', contractValue);

    setText('supplierCount', supplierCount);
    setText('awardCount', awardCount);
    setText('priceCount', priceCount);

    // The 2.6.x page uses #dashboardStats as its dashboard container.
    const dashboard = $('dashboardStats');

    if (dashboard) {
      dashboard.innerHTML = `
        <div class="dashboard-stats">
          <div class="stat-card">
            <strong>${supplierCount.toLocaleString('en-PH')}</strong>
            <span>Saved Suppliers</span>
          </div>
          <div class="stat-card">
            <strong>${awardCount.toLocaleString('en-PH')}</strong>
            <span>Government Awards</span>
          </div>
          <div class="stat-card">
            <strong>${priceCount.toLocaleString('en-PH')}</strong>
            <span>Price References</span>
          </div>
          <div class="stat-card">
            <strong>${esc(contractValue)}</strong>
            <span>Recorded Contract Value</span>
          </div>
        </div>`;
    }

  } catch (error) {
    console.warn('Dashboard could not be loaded:', error.message);
  }
}

/* ============================================================
   CSV EXPORT
   ============================================================ */

function exportCsv(type) {
  const files = {
    suppliers: '/api/export/suppliers.csv',
    awards: '/api/export/awards.csv'
  };

  const url = files[type];

  if (!url) return;

  window.open(url, '_blank', 'noopener');
}

$('exportSuppliers')?.addEventListener('click', () => exportCsv('suppliers'));
$('exportAwards')?.addEventListener('click', () => exportCsv('awards'));

/* ============================================================
   DOCUMENT TEXT EXTRACTION
   ============================================================ */

async function extractDocument() {
  const fileInput = $('documentFile') ||
    $('uploadFile') ||
    $('fileInput');

  const output = $('extractedText') || $('documentText');

  if (!fileInput?.files?.length) {
    notify('Select a document first.', 'warning');
    return;
  }

  const file = fileInput.files[0];
  const formData = new FormData();

  formData.append('file', file);

  try {
    if (output) output.textContent = 'Extracting document text...';

    const response = await fetch('/api/extract-document', {
      method: 'POST',
      body: formData,
      credentials: 'same-origin'
    });

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || 'Document extraction failed.');
    }

    if (output) {
      output.textContent = result.text || result.extracted_text || '';
    }

  } catch (error) {
    if (output) output.textContent = error.message;
    notify(error.message, 'error');
  }
}

$('extractDocument')?.addEventListener('click', extractDocument);
$('extractText')?.addEventListener('click', extractDocument);

/* ============================================================
   SEARCH INPUT KEYBOARD SUPPORT
   ============================================================ */

[
  'query',
  'searchQuery',
  'itemSearch',
  'supplierName',
  'awardee'
].forEach(id => {
  $(id)?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      searchAwards();
    }
  });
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

// Load public supplier and price records.
loadPool();
loadPrices();

// Check administrator session on page load.
refreshAdminStatus();

// Expose tab function for compatibility with other page controls.
window.showTab = showTab;

console.log('Cyxhunter Supplier Pulse 2.6.8 initialized.');
