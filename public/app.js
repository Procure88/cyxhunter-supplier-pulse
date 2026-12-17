
const $ = id => document.getElementById(id);

async function api(path, opts = {}) {
  const response = await fetch(path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }
  });

  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error(`Server returned an unreadable response (${response.status}).`);
  }

  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }

  return data;
}

function money(value) {
  return value == null || value === ''
    ? 'Not stated'
    : '₱' + Number(value).toLocaleString('en-PH', {
        maximumFractionDigits: 2
      });
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));
}

function safeUrl(value) {
  try {
    const parsed = new URL(value);
    return ['http:', 'https:'].includes(parsed.protocol)
      ? parsed.href
      : '#';
  } catch {
    return '#';
  }
}

let currentAwards = [];
let editingSupplierId = null;

// --------------------------------------------------
// DASHBOARD
// --------------------------------------------------

async function loadDashboard() {
  try {
    const data = await api('/api/dashboard');

    $('dashboardStats').innerHTML = `
      <div class="metric">
        <span>Saved suppliers <b>${data.supplier_count}</b></span>
        <span>Saved awards <b>${data.award_count}</b></span>
        <span>Price references <b>${data.price_count}</b></span>
        <span>Recorded award value <b>${money(data.recorded_contract_value)}</b></span>
      </div>
      <p class="meta">
        Statistics reflect saved records only, not all Philippine government procurement activity.
      </p>
    `;
  } catch (error) {
    $('dashboardStats').innerHTML =
      `<p class="notice">${esc(error.message)}</p>`;
  }
}

// --------------------------------------------------
// TAB NAVIGATION
// --------------------------------------------------

function showTab(tabName) {
  document.querySelectorAll('.tab').forEach(button => {
    button.classList.toggle(
      'active',
      button.dataset.tab === tabName
    );
  });

  ['discover', 'pool', 'prices'].forEach(id => {
    const panel = $(id);
    if (panel) {
      panel.classList.toggle('hidden', id !== tabName);
    }
  });

  if (tabName === 'pool') loadPool();
  if (tabName === 'prices') loadPrices();
}

document.querySelectorAll('.tab').forEach(button => {
  button.addEventListener('click', () => {
    showTab(button.dataset.tab);
  });
});

// --------------------------------------------------
// DOCUMENT UPLOAD AND EXTRACTION
// --------------------------------------------------

if ($('file')) {
  $('file').addEventListener('change', () => {
    $('filemsg').textContent =
      $('file').files[0]?.name || 'No file selected';
  });
}

if ($('extract')) {
  $('extract').onclick = async () => {
    const file = $('file')?.files?.[0];

    if (!file) {
      return alert('Choose a file first.');
    }

    const form = new FormData();
    form.append('file', file);

    $('filemsg').textContent = 'Reading document...';

    try {
      const response = await fetch('/api/extract', {
        method: 'POST',
        body: form
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(
          data.error || 'Document extraction failed.'
        );
      }

      $('specs').value = data.text || '';

      if (!$('query').value.trim()) {
        $('query').value = data.suggestedName || '';
      }

      updateExternalSearch();

      $('filemsg').textContent =
        'Extraction complete. Review the text before searching.';

    } catch (error) {
      $('filemsg').textContent = error.message;
    }
  };
}

// --------------------------------------------------
// PUBLIC WEB SEARCH LINK
// --------------------------------------------------

function updateExternalSearch() {
  const item = $('query')?.value.trim() || '';
  const supplier = $('supplierName')?.value.trim() || '';

  const searchTerms = [
    item,
    supplier,
    'Philippines supplier contact email phone address'
  ].filter(Boolean).join(' ');

  if ($('externalSearch')) {
    $('externalSearch').href =
      'https://www.google.com/search?q=' +
      encodeURIComponent(searchTerms);
  }
}

if ($('query')) {
  $('query').addEventListener('input', updateExternalSearch);
}

if ($('supplierName')) {
  $('supplierName').addEventListener('input', updateExternalSearch);
}

// --------------------------------------------------
// PHILGEPS AWARD SEARCH - VERSION 1.8
// --------------------------------------------------

if ($('search')) {
  $('search').onclick = async () => {

    const query = $('query').value.trim();

    const awardee = $('supplierName')
      ? $('supplierName').value.trim()
      : '';

    // Require at least one search field.
    if (!query && !awardee) {
      return alert(
        'Enter an item keyword, supplier name, or both.'
      );
    }

    const searchDescription = [
      query ? `Item: ${query}` : '',
      awardee ? `Supplier: ${awardee}` : ''
    ].filter(Boolean).join(' | ');

    $('results').innerHTML = `
      <p class="muted">
        Searching official PhilGEPS award notices...
      </p>
      <p class="small">${esc(searchDescription)}</p>
    `;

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

      // Save retrieved award records to the database.
      try {
        await api('/api/save-awards', {
          method: 'POST',
          body: JSON.stringify({
            awards: currentAwards
          })
        });
      } catch (saveError) {
        console.warn(
          'Award records were not saved:',
          saveError.message
        );
      }

      loadDashboard();

      const criteria = [
        query ? `Item search: ${esc(query)}` : '',
        awardee ? `Supplier search: ${esc(awardee)}` : ''
      ].filter(Boolean).join(' | ');

      $('results').innerHTML = `
        <h3>
          ${result.count ?? currentAwards.length}
          published award record(s)
        </h3>

        <p class="meta">${criteria}</p>

        <p class="meta">
          Source: ${esc(result.source || 'PS-PhilGEPS official Award Notices')}
        </p>

        <p class="meta">
          ${esc(result.note || '')}
        </p>

        <p>
          <a class="quiet" href="/api/export/awards.csv">
            Export saved award history CSV ↓
          </a>
        </p>
      ` + (

        currentAwards.length

          ? currentAwards.map((award, index) => `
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
                ${award.award_date
                  ? new Date(award.award_date).toLocaleDateString()
                  : 'Date not stated'}
              </div>

              <p class="amount">
                ${money(award.contract_amount)}
                <span class="meta">total contract amount</span>
              </p>

              ${award.award_number
                ? `<p class="small">
                    Award Notice No.: ${esc(award.award_number)}
                  </p>`
                : ''}

              ${award.supplier_address
                ? `<p class="small">
                    Supplier address: ${esc(award.supplier_address)}
                  </p>`
                : ''}

              ${award.supplier_contact_person
                ? `<p class="small">
                    Contact person: ${esc(award.supplier_contact_person)}
                  </p>`
                : ''}

              <div class="result-actions">

                <button
                  class="smallbtn"
                  onclick="saveAwardSupplier(${index})">
                  Add Awardee to Supplier Pool
                </button>

                <a
                  class="quiet"
                  target="_blank"
                  rel="noreferrer"
                  href="${safeUrl(award.source_url)}">
                  View Official Award Notice ↗
                </a>

                <a
                  class="quiet"
                  target="_blank"
                  rel="noreferrer"
                  href="https://www.google.com/search?q=${encodeURIComponent(
                    (award.awardee_name || '') +
                    ' official website email contact address Philippines'
                  )}">
                  Search Public Contact Details ↗
                </a>

              </div>
            </article>
          `).join('')

          : `
            <div class="empty">
              No published matching awards found.
              <br><br>
              Try shorter or alternate keywords, check the supplier
              spelling, or search using only one field.
              <br><br>
              This is not proof that the supplier has no government
              project history.
            </div>
          `
      );

      if (result.pagination) {
        $('results').innerHTML += `
          <p class="small muted">
            ${esc(result.pagination)}
          </p>
        `;
      }

    } catch (error) {

      $('results').innerHTML = `
        <p class="notice">
          ${esc(error.message)}
          <br>
          <a
            href="https://philgeps.gov.ph/"
            target="_blank"
            rel="noreferrer">
            Open Official PhilGEPS Portal
          </a>
        </p>
      `;
    }
  };
}

// --------------------------------------------------
// ADD AWARDEE TO SUPPLIER POOL
// --------------------------------------------------

window.saveAwardSupplier = index => {

  const award = currentAwards[index];

  if (!award) return;

  $('sname').value = award.awardee_name || '';

  $('scategory').value =
    'From PhilGEPS award search';

  $('saddress').value =
    award.supplier_address || '';

  $('scontact').value =
    award.supplier_contact_person || '';

  $('sstatus').value = 'Source Verified';

  $('snotes').value = `
Matched PhilGEPS award:
${award.project_title || 'Not stated'}

Award Number:
${award.award_number || 'Not stated'}

Agency:
${award.procuring_entity || 'Not stated'}

Total Contract Amount:
${money(award.contract_amount)}

Award Date:
${award.award_date || 'Not stated'}

Official Source:
${award.source_url || 'Not stated'}

Note: Contact details and other information must be independently reviewed.
  `.trim();

  $('ssource').value = award.source_url || '';

  showTab('pool');

  window.scrollTo({
    top: $('pool').offsetTop,
    behavior: 'smooth'
  });
};

// --------------------------------------------------
// SUPPLIER FORM
// --------------------------------------------------

function supplierFormBody() {
  return {
    business_name: $('sname').value,
    business_category: $('scategory').value,
    email: $('semail').value,
    phone: $('sphone').value,
    address: $('saddress').value,
    website: $('swebsite').value,
    contact_person: $('scontact').value,
    contact_source_url: $('ssource').value,
    notes: $('snotes').value,
    verification_status: $('sstatus').value,
    verification_date: $('sdate').value,
    verified_by: $('sverifier').value,
    verification_method: $('smethod').value,
    verification_reference: $('sreference').value
  };
}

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

  if ($('saveSupplier')) {
    $('saveSupplier').textContent = 'Save Supplier';
  }

  if ($('cancelEdit')) {
    $('cancelEdit').classList.add('hidden');
  }

  if ($('editMode')) {
    $('editMode').textContent = '';
  }
}

if ($('cancelEdit')) {
  $('cancelEdit').onclick = resetSupplierForm;
}

// --------------------------------------------------
// SAVE OR UPDATE SUPPLIER
// --------------------------------------------------

if ($('saveSupplier')) {

  $('saveSupplier').onclick = async () => {

    const body = supplierFormBody();

    if (!body.business_name.trim()) {
      return alert('Enter the supplier business name.');
    }

    try {

      await api(
        editingSupplierId
          ? '/api/suppliers/' + encodeURIComponent(editingSupplierId)
          : '/api/suppliers',
        {
          method: editingSupplierId ? 'PUT' : 'POST',
          body: JSON.stringify(body)
        }
      );

      alert(
        editingSupplierId
          ? 'Supplier updated successfully.'
          : 'Supplier saved successfully.'
      );

      resetSupplierForm();

      loadPool();
      loadDashboard();

    } catch (error) {
      alert(error.message);
    }
  };
}

// --------------------------------------------------
// LOAD SUPPLIER DATABASE
// --------------------------------------------------

async function loadPool() {

  try {

    const rows = await api('/api/suppliers');

    $('poolList').innerHTML = rows.length

      ? rows.map(supplier => `
        <article class="supplier-card">

          <h3>${esc(supplier.business_name)}</h3>

          <div class="meta">
            ${esc(supplier.business_category || 'Uncategorized')}
            ·
            ${esc(
              supplier.verification_status ||
              (supplier.contact_verified
                ? 'Independently Verified'
                : 'Unverified')
            )}
          </div>

          <p>
            ${esc(supplier.address || 'Address not recorded')}
            <br>
            ${esc(supplier.email || 'No email')}
            ·
            ${esc(supplier.phone || 'No phone')}
          </p>

          ${supplier.website
            ? `<p>
                <a
                  href="${safeUrl(supplier.website)}"
                  target="_blank"
                  rel="noreferrer">
                  Website ↗
                </a>
              </p>`
            : ''}

          ${supplier.contact_source_url
            ? `<p>
                <a
                  href="${safeUrl(supplier.contact_source_url)}"
                  target="_blank"
                  rel="noreferrer">
                  Contact Source ↗
                </a>
              </p>`
            : ''}

          <p class="meta">
            Verified: ${esc(supplier.verification_date || 'Date not recorded')}
            · By: ${esc(supplier.verified_by || 'Not recorded')}
            · Method: ${esc(supplier.verification_method || 'Not recorded')}
          </p>

          <button
            class="smallbtn"
            onclick="editSupplier('${esc(supplier.id)}')">
            Edit Supplier / Verification
          </button>

          <button
            class="smallbtn"
            onclick="discoverSupplierContacts('${esc(supplier.id)}')">
            Find Public Contacts
          </button>

          <p>
            <button
              class="smallbtn"
              onclick="viewSupplierProfile('${esc(supplier.id)}')">
              View Award History
            </button>
          </p>

          <p>
            <button
              class="smallbtn"
              onclick="deleteSupplier('${esc(supplier.id)}')">
              Delete Supplier
            </button>
          </p>

        </article>
      `).join('')

      : '<div class="empty">No suppliers saved yet.</div>';

  } catch (error) {

    $('poolList').innerHTML =
      `<p class="notice">${esc(error.message)}</p>`;
  }
}

// --------------------------------------------------
// PUBLIC CONTACT DISCOVERY
// --------------------------------------------------

window.discoverSupplierContacts = async id => {

  try {

    const supplier = await api(
      '/api/suppliers/' + encodeURIComponent(id)
    );

    const found = await api('/api/contact-discovery', {
      method: 'POST',
      body: JSON.stringify({
        business_name: supplier.business_name
      })
    });

    const candidates = found.candidates || {};

    const emails =
      (candidates.emails || []).join('\n') || 'None found';

    const phones =
      (candidates.phones || []).join('\n') || 'None found';

    const websites =
      (candidates.websites || []).join('\n') || 'None found';

    const sources = (found.results || []).map((result, index) =>
      `${index + 1}. ${result.title || 'Source'}\n${result.url || ''}\n${result.snippet || ''}`
    ).join('\n\n') || 'No source results returned.';

    const accepted = confirm(`
PUBLIC CONTACT SUGGESTIONS

Supplier: ${supplier.business_name}

EMAILS:
${emails}

PHONES:
${phones}

WEBSITES:
${websites}

Retrieved:
${found.retrieved_at
  ? new Date(found.retrieved_at).toLocaleString()
  : 'Date not supplied'}

IMPORTANT:
These are UNVERIFIED public contact suggestions.
Review the sources and confirm details yourself.
Nothing is saved automatically.

SOURCES:
${sources}

Click OK to open the supplier editor.
    `.trim());

    if (accepted) {

      await window.editSupplier(id);

      if (!supplier.email && candidates.emails?.[0]) {
        $('semail').value = candidates.emails[0];
      }

      if (!supplier.phone && candidates.phones?.[0]) {
        $('sphone').value = candidates.phones[0];
      }

      if (!supplier.website && candidates.websites?.[0]) {
        $('swebsite').value = candidates.websites[0];
      }

      if (found.results?.[0]?.url) {
        $('ssource').value = found.results[0].url;
      }

      $('sstatus').value = 'Unverified';

      $('snotes').value =
        (supplier.notes || '') +
        `\nPublic contact search retrieved ${found.retrieved_at || 'an undated result'}. Candidates require manual confirmation.\n${sources}`;
    }

  } catch (error) {

    alert('Contact discovery failed: ' + error.message);
  }
};

// --------------------------------------------------
// EDIT SUPPLIER
// --------------------------------------------------

window.editSupplier = async id => {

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

    for (const [elementId, key] of Object.entries(fields)) {

      if ($(elementId)) {
        $(elementId).value =
          supplier[key] ||
          (key === 'verification_status' ? 'Unverified' : '');
      }
    }

    $('saveSupplier').textContent = 'Update Supplier';

    $('cancelEdit').classList.remove('hidden');

    $('editMode').textContent =
      'Editing ' + supplier.business_name;

    showTab('pool');

    window.scrollTo({
      top: $('pool').offsetTop,
      behavior: 'smooth'
    });

  } catch (error) {

    alert('Could not load supplier: ' + error.message);
  }
};

// --------------------------------------------------
// DELETE SUPPLIER
// --------------------------------------------------

window.deleteSupplier = async id => {

  if (!confirm('Are you sure you want to delete this supplier?')) {
    return;
  }

  try {

    await api(
      '/api/suppliers/' + encodeURIComponent(id),
      { method: 'DELETE' }
    );

    alert('Supplier deleted successfully.');

    loadPool();
    loadDashboard();

  } catch (error) {

    alert('Delete failed: ' + error.message);
  }
};

// --------------------------------------------------
// SUPPLIER PROFILE AND AWARD HISTORY
// --------------------------------------------------

window.viewSupplierProfile = async id => {

  try {

    const profile = await api(
      '/api/suppliers/' + encodeURIComponent(id) + '/profile'
    );

    const awards = (profile.awards || []).map(award => `
      <article class="price-card">

        <b>
          ${esc(award.project_title || 'Untitled award')}
        </b>

        <div>
          ${esc(award.procuring_entity || 'Agency not stated')}
        </div>

        <div class="meta">
          ${esc(award.award_date || 'Date not stated')}
          ·
          ${money(award.contract_amount)}
          ·
          <a
            href="${safeUrl(award.source_url)}"
            target="_blank"
            rel="noreferrer">
            Official Source ↗
          </a>
        </div>

      </article>
    `).join('');

    alert(`
${profile.supplier.business_name}

Recorded awards: ${profile.award_count}

Total recorded contract value:
${money(profile.total_contract_value)}

Agencies:
${(profile.agencies || []).join(', ') || 'Not recorded'}
    `.trim());

    if (awards) {

      const popup = window.open('', '_blank');

      if (popup) {

        popup.document.write(`
          <!DOCTYPE html>
          <html>
          <head>
            <title>Supplier Award History</title>
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <style>
              body {
                font-family: Arial, sans-serif;
                max-width: 900px;
                margin: 30px auto;
                padding: 15px;
                color: #172b45;
              }
              .price-card {
                border: 1px solid #ddd;
                border-radius: 10px;
                padding: 15px;
                margin: 12px 0;
              }
              .meta {
                color: #68788c;
                font-size: 13px;
                margin-top: 8px;
              }
              a { color: #1457a6; }
            </style>
          </head>
          <body>
            <h1>${esc(profile.supplier.business_name)}</h1>
            <p>
              Recorded awards: ${profile.award_count}
              |
              Total value: ${money(profile.total_contract_value)}
            </p>
            ${awards}
          </body>
          </html>
        `);

        popup.document.close();
      }
    }

  } catch (error) {

    alert(error.message);
  }
};

// --------------------------------------------------
// REFRESH SUPPLIER POOL
// --------------------------------------------------

if ($('refreshPool')) {
  $('refreshPool').onclick = loadPool;
}

// --------------------------------------------------
// SAVE PRICE REFERENCE
// --------------------------------------------------

if ($('savePrice')) {

  $('savePrice').onclick = async () => {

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

    if (!body.item_name.trim()) {
      return alert('Enter the item name.');
    }

    if (!(Number(body.unit_price) > 0)) {
      return alert('Enter a valid positive unit price.');
    }

    try {

      await api('/api/prices', {
        method: 'POST',
        body: JSON.stringify(body)
      });

      alert('Price reference saved.');

      loadPrices();
      loadDashboard();

    } catch (error) {

      alert(error.message);
    }
  };
}

// --------------------------------------------------
// LOAD PRICE REFERENCES
// --------------------------------------------------

if ($('loadPrices')) {
  $('loadPrices').onclick = loadPrices;
}

async function loadPrices() {

  try {

    const result = await api(
      '/api/prices?q=' +
      encodeURIComponent($('priceQuery').value)
    );

    $('priceResults').innerHTML = (

      result.summary

        ? `
          <div class="metric">
            <span>Records: <b>${result.summary.count}</b></span>
            <span>Lowest: <b>${money(result.summary.low)}</b></span>
            <span>Median: <b>${money(result.summary.median)}</b></span>
            <span>Highest: <b>${money(result.summary.high)}</b></span>
          </div>
        `

        : '<div class="empty">No saved comparable prices yet.</div>'

    ) +

    (result.records || []).map(price => `
      <article class="price-card">

        <b>${esc(price.item_name)}</b>
        —
        <span class="amount">${money(price.unit_price)}</span>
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

        ${price.source_url
          ? `<a
              target="_blank"
              rel="noreferrer"
              href="${safeUrl(price.source_url)}">
              Evidence Source ↗
            </a>`
          : ''}

      </article>
    `).join('') +

    `<p class="notice">${esc(result.note || '')}</p>`;

  } catch (error) {

    $('priceResults').innerHTML =
      `<p class="notice">${esc(error.message)}</p>`;
  }
}

// --------------------------------------------------
// INITIALIZE APPLICATION
// --------------------------------------------------

if ($('pdate')) {
  $('pdate').value = new Date().toISOString().slice(0, 10);
}

updateExternalSearch();
loadDashboard();
