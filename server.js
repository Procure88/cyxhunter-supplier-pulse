const express = require('express');
const multer = require('multer');
const pdf = require('pdf-parse');
const mammoth = require('mammoth');
const XLSX = require('xlsx');
const Tesseract = require('tesseract.js');
const { createClient } = require('@supabase/supabase-js');
const { searchAwardNotices, getAwardDetail } = require('./philgeps');

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });
app.use(express.json({ limit: '2mb' }));
app.use(express.static('public'));

const supabase = process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
  ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
  : null;

function dbRequired(res) {
  if (!supabase) {
    res.status(503).json({ error: 'Database is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.' });
    return false;
  }
  return true;
}

function clean(v) {
  return String(v || '').trim();
}

function makeSearchTerms(text) {
  const lines = String(text || '').split(/\n|;|,/).map(x => x.trim()).filter(Boolean);
  const stop = new Set([
    'the', 'and', 'with', 'for', 'unit', 'units', 'supply', 'delivery',
    'item', 'specification', 'specifications', 'brand', 'model', 'qty', 'quantity'
  ]);
  const tokens = String(text || '').toLowerCase().match(/[a-z0-9][a-z0-9./-]{2,}/g) || [];
  const useful = [...new Set(tokens.filter(t => !stop.has(t)))].slice(0, 8);

  return {
    suggestedName: lines[0]?.slice(0, 120) || useful.slice(0, 3).join(' '),
    keywords: useful
  };
}

function awardShape(a) {
  const awardee = a.awardee_name || a.awardee ||
    a.suppliers?.map(s => s.name).filter(Boolean).join(', ') ||
    a.supplier?.name || '';

  const number = a.award_number || a.awardNumber || a.id || null;

  return {
    philgeps_award_id: number ? String(number) : null,
    award_number: number ? String(number) : null,
    project_title: a.project_title || a.title || a.description || '',
    procuring_entity: a.procuring_entity || a.procuringEntity || '',
    awardee_name: awardee,
    contract_amount: Number(
      a.contract_amount || a.contractAmount || a.value?.amount || a.amount || 0
    ) || null,
    currency: a.currency || 'PHP',
    award_date: a.award_date || a.awardedAt || a.date || null,
    status: a.status || 'Published',
    source_url: a.source_url || a.url ||
      (number
        ? `https://philgeps.gov.ph/Indexes/viewAwardNotice/${number}`
        : 'https://philgeps.gov.ph/Indexes/getAwardNotices'),
    raw_record: { ...a, ...(a.raw_record || {}) }
  };
}

// --------------------------------------------------
// HEALTH CHECK
// --------------------------------------------------

app.get('/api/health', (_, res) => {
  res.json({
    ok: true,
    app: 'Cyxhunter Supplier Pulse',
    version: '2.3.0',
    database: !!supabase,
    philgepsSource: 'PS-PhilGEPS official award notices'
  });
});

// --------------------------------------------------
// DOCUMENT EXTRACTION
// --------------------------------------------------

app.post('/api/extract', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Please upload a file.' });
    }

    const name = req.file.originalname.toLowerCase();
    let text = '';

    if (name.endsWith('.pdf')) {
      text = (await pdf(req.file.buffer)).text;
    } else if (name.endsWith('.docx')) {
      text = (await mammoth.extractRawText({ buffer: req.file.buffer })).value;
    } else if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
      const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
      text = wb.SheetNames.map(s => XLSX.utils.sheet_to_csv(wb.Sheets[s])).join('\n');
    } else if (/\.(png|jpg|jpeg|webp|tif|tiff)$/.test(name)) {
      const result = await Tesseract.recognize(req.file.buffer, 'eng');
      text = result.data.text;
    } else if (name.endsWith('.txt') || name.endsWith('.csv')) {
      text = req.file.buffer.toString('utf8');
    } else {
      return res.status(415).json({
        error: 'Supported formats: PDF, DOCX, XLSX, XLS, TXT, CSV, PNG, JPG, WEBP.'
      });
    }

    const parsed = makeSearchTerms(text);
    res.json({ text: text.slice(0, 30000), ...parsed });
  } catch (e) {
    res.status(500).json({ error: 'Could not read the file: ' + e.message });
  }
});

// --------------------------------------------------
// PHILGEPS AWARD SEARCH
// --------------------------------------------------

app.post('/api/search-awards', async (req, res) => {
  const q = clean(req.body.query);
  const awardee = clean(req.body.awardee);

  if (!q && !awardee &&
      !clean(req.body.awardNoticeNumber) &&
      !clean(req.body.referenceNumber)) {
    return res.status(400).json({
      error: 'Enter an item, supplier, award number, or reference number.'
    });
  }

  try {
    const result = await searchAwardNotices({
      query: q,
      awardee,
      awardNoticeNumber: clean(req.body.awardNoticeNumber),
      referenceNumber: clean(req.body.referenceNumber),
      dateFrom: clean(req.body.dateFrom),
      dateTo: clean(req.body.dateTo)
    });

    const maxDetails = Math.min(Math.max(Number(req.body.detailLimit) || 20, 0), 30);
    const selected = result.records.slice(0, maxDetails);

    const detailed = await Promise.all(selected.map(async a => {
      try {
        return await getAwardDetail(a.award_number, a.source_url);
      } catch (e) {
        return { ...a, detail_error: e.message };
      }
    }));

    const awards = [...detailed, ...result.records.slice(maxDetails)];

    res.json({
      query: q || awardee,
      count: awards.length,
      total: result.total,
      awards,
      source: 'PS-PhilGEPS official Award Notices',
      pagination: 'The portal displays paginated results. This version retrieves the first filtered result page; further-page retrieval will be added after the portal pagination behavior is verified.',
      note: 'Only records returned by the public portal are shown. Missing results do not prove that a supplier has no government project history. Contract amounts are total award values, not unit prices.'
    });
  } catch (e) {
    res.status(502).json({
      error: 'PhilGEPS search failed: ' + e.message,
      fallbackUrl: 'https://philgeps.gov.ph/Indexes/getAwardNotices'
    });
  }
});

app.get('/api/award-detail/:awardNumber', async (req, res) => {
  if (!/^\d+$/.test(req.params.awardNumber)) {
    return res.status(400).json({ error: 'Invalid award notice number.' });
  }

  try {
    res.json(await getAwardDetail(req.params.awardNumber));
  } catch (e) {
    res.status(502).json({
      error: 'Could not retrieve PhilGEPS award detail: ' + e.message
    });
  }
});

// --------------------------------------------------
// SAVE PHILGEPS AWARDS
// --------------------------------------------------

app.post('/api/save-awards', async (req, res) => {
  if (!dbRequired(res)) return;

  const rows = (req.body.awards || [])
    .map(awardShape)
    .filter(a => a.awardee_name && a.philgeps_award_id);

  if (!rows.length) {
    return res.status(400).json({
      error: 'No identifiable PhilGEPS award records to save.'
    });
  }

  const { data, error } = await supabase
    .from('government_awards')
    .upsert(rows, { onConflict: 'philgeps_award_id' })
    .select();

  if (error) {
    return res.status(500).json({ error: error.message });
  }

  // Link already-known suppliers to their award records without creating duplicates.
  let linked = 0;

  for (const award of rows) {
    const { data: supplier } = await supabase
      .from('suppliers')
      .select('id')
      .ilike('business_name', award.awardee_name)
      .limit(1)
      .maybeSingle();

    if (supplier?.id) {
      const result = await supabase
        .from('government_awards')
        .update({ supplier_id: supplier.id })
        .eq('philgeps_award_id', award.philgeps_award_id);

      if (!result.error) linked++;
    }
  }

  res.json({ saved: data?.length || rows.length, linked });
});

// --------------------------------------------------
// DASHBOARD
// --------------------------------------------------

app.get('/api/dashboard', async (_req, res) => {
  if (!dbRequired(res)) return;

  const [suppliers, awards, prices] = await Promise.all([
    supabase.from('suppliers').select('id', { count: 'exact', head: true }),
    supabase.from('government_awards')
      .select('id,contract_amount,award_date', { count: 'exact' })
      .limit(5000),
    supabase.from('price_references').select('id', { count: 'exact', head: true })
  ]);

  const error = suppliers.error || awards.error || prices.error;

  if (error) {
    return res.status(500).json({ error: error.message });
  }

  const awardRows = awards.data || [];
  const totalValue = awardRows.reduce(
    (sum, row) => sum + (Number(row.contract_amount) || 0),
    0
  );

  res.json({
    supplier_count: suppliers.count || 0,
    award_count: awards.count || 0,
    price_count: prices.count || 0,
    recorded_contract_value: totalValue,
    recent_awards: awardRows
      .filter(a => a.award_date)
      .sort((a, b) => new Date(b.award_date) - new Date(a.award_date))
      .slice(0, 5)
  });
});

// --------------------------------------------------
// PUBLIC CONTACT DISCOVERY
// Returns candidate details for manual review.
// Does not automatically save discovered details.
// --------------------------------------------------

function unique(values, limit = 20) {
  return [...new Set(
    values.map(x => String(x || '').trim()).filter(Boolean)
  )].slice(0, limit);
}

function decodeHtml(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function safePublicHttpUrl(value) {
  try {
    const u = new URL(value);

    if (!['http:', 'https:'].includes(u.protocol)) return null;

    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');

    if (
      h === 'localhost' ||
      h.endsWith('.localhost') ||
      h.endsWith('.local') ||
      h === '0.0.0.0' ||
      h === '::' ||
      h === '::1' ||
      /^127\./.test(h) ||
      /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^169\.254\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
      h === 'metadata.google.internal'
    ) {
      return null;
    }

    return u.toString();
  } catch {
    return null;
  }
}

function extractContactCandidates(text) {
  const t = String(text || '')
    .replace(/\[at\]|\(at\)/gi, '@')
    .replace(/\[dot\]|\(dot\)/gi, '.');

  const emails = t.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];

  const phones = t.match(
    /(?:\+63|0063|0)\s?(?:\(?\d{1,3}\)?[\s.-]?)?(?:\d[\s.-]?){6,10}\d/g
  ) || [];

  const addresses = [];
  const re = /(?:address|office address|business address|registered address|location)\s*[:\-]\s*([^\n|;]{12,220})/gi;

  let m;
  while ((m = re.exec(t))) {
    addresses.push(m[1].trim());
  }

  return { emails, phones, addresses };
}

app.post('/api/contact-discovery', async (req, res) => {
  const name = clean(req.body.business_name).slice(0, 160);
  const supplierId = clean(req.body.supplier_id);

  if (!name) {
    return res.status(400).json({ error: 'Supplier name is required.' });
  }

  const retrievedAt = new Date().toISOString();

  const supplier = {
    emails: [],
    phones: [],
    addresses: [],
    contact_people: [],
    sources: []
  };

  const agency = {
    names: [],
    emails: [],
    phones: [],
    addresses: [],
    contact_people: [],
    sources: []
  };

  const web = {
    emails: [],
    phones: [],
    addresses: [],
    websites: [],
    results: []
  };

  const warnings = [];

  const add = (arr, v) => {
    if (v && String(v).trim()) arr.push(String(v).trim());
  };

  try {
    let awards = [];

    if (supabase) {
      if (supplierId) {
        const r = await supabase
          .from('government_awards')
          .select('*')
          .eq('supplier_id', supplierId)
          .order('award_date', { ascending: false })
          .limit(20);

        if (!r.error) awards = r.data || [];
        else warnings.push(r.error.message);
      }

      if (!awards.length) {
        const r = await supabase
          .from('government_awards')
          .select('*')
          .ilike('awardee_name', name)
          .order('award_date', { ascending: false })
          .limit(20);

        if (r.error) warnings.push(r.error.message);
        else awards = r.data || [];
      }
    }

    const detailRows = [];

    for (const a of awards.slice(0, 15)) {
      const num = a.award_number || a.philgeps_award_id;
      let d = null;

      try {
        if (num || a.source_url) {
          d = await getAwardDetail(num, a.source_url);
        }
      } catch (e) {
        warnings.push(`Award notice ${num || ''}: ${e.message}`);
      }

      const r = {
        ...(a.raw_record || {}),
        ...a,
        ...(d || {})
      };

      detailRows.push(r);

      add(supplier.addresses, r.supplier_address || r.address || r.awardee_address);
      add(supplier.emails, r.supplier_email || r.awardee_email || r.email);
      add(supplier.phones, r.supplier_phone || r.awardee_phone || r.phone);
      add(supplier.contact_people,
        r.supplier_contact_person || r.awardee_contact_person || r.contact_person
      );

      add(agency.names, r.procuring_entity || r.agency_name);
      add(agency.addresses, r.procuring_entity_address || r.agency_address);
      add(agency.emails, r.procuring_entity_email || r.agency_email);
      add(agency.phones, r.procuring_entity_phone || r.agency_phone);
      add(agency.contact_people,
        r.procuring_entity_contact_person || r.agency_contact_person
      );

      const url = r.source_url || a.source_url;

      if (url) {
        supplier.sources.push({
          title: `PhilGEPS award notice ${num || ''}`,
          url,
          source_type: 'PhilGEPS'
        });

        agency.sources.push({
          title: `PhilGEPS procuring entity ${num || ''}`,
          url,
          source_type: 'PhilGEPS'
        });
      }
    }

    const addrHint = unique(supplier.addresses, 1)[0] || '';
    const personHint = unique(supplier.contact_people, 1)[0] || '';

    const queries = [
      `"${name}" Philippines official contact email phone`,
      `"${name}" ${addrHint} contact email telephone`,
      ...(personHint ? [`"${name}" "${personHint}" contact`] : []),
      ...unique(agency.names, 3).map(
        x => `"${name}" "${x}" supplier Philippines contact`
      )
    ];

    for (const q of queries) {
      try {
        const rr = await fetch(
          'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q),
          {
            headers: {
              'User-Agent': 'Mozilla/5.0 (compatible; CyxhunterSupplierPulse/2.3.0)',
              'Accept': 'text/html'
            },
            signal: AbortSignal.timeout(10000)
          }
        );

        if (!rr.ok) {
          warnings.push('Public search HTTP ' + rr.status);
          continue;
        }

        const html = await rr.text();

        const blocks = html.match(
          /<div[^>]+class=["'][^"']*result[^"']*["'][^>]*>[\s\S]*?(?=<div[^>]+class=["'][^"']*result[^"']*["']|$)/gi
        ) || [];

        for (const b of blocks.slice(0, 6)) {
          const m =
            b.match(/<a[^>]+class=["'][^"']*(?:result__a|result-link)[^"']*["'][^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i) ||
            b.match(/<a[^>]+href=["']([^"']+)["'][^>]+class=["'][^"']*(?:result__a|result-link)[^"']*["'][^>]*>([\s\S]*?)<\/a>/i);

          if (!m) continue;

          let url = decodeHtml(m[1]);

          try {
            const u = new URL(url);

            if (u.hostname.includes('duckduckgo.com') && u.searchParams.has('uddg')) {
              url = decodeURIComponent(u.searchParams.get('uddg'));
            }
          } catch {}

          url = safePublicHttpUrl(url);

          if (url && !web.results.some(x => x.url === url)) {
            web.results.push({
              title: decodeHtml(m[2]),
              url,
              snippet: '',
              source_type: 'Public web search'
            });
          }
        }
      } catch (e) {
        warnings.push('Public search unavailable: ' + e.message);
      }
    }

    for (const r of web.results.slice(0, 6)) {
      try {
        const page = await fetch(r.url, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; CyxhunterSupplierPulse/2.3.0)'
          },
          signal: AbortSignal.timeout(7000)
        });

        if (!page.ok ||
            !(page.headers.get('content-type') || '').includes('text/html')) {
          continue;
        }

        const html = (await page.text()).slice(0, 700000);

        const txt = decodeHtml(
          html.replace(
            /<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi,
            ' '
          ).replace(/<[^>]+>/g, ' ')
        );

        const c = extractContactCandidates(txt);

        web.emails.push(...c.emails);
        web.phones.push(...c.phones);
        web.addresses.push(...c.addresses);

        const host = new URL(r.url).hostname.replace(/^www\./, '');

        if (!/(duckduckgo|google|bing|facebook|linkedin|instagram|youtube|yellowpages|yelp)\./i.test(host)) {
          web.websites.push(new URL(r.url).origin);
        }

        r.page_checked = true;
      } catch (e) {
        r.page_check_note = 'Public page blocked or unavailable.';
      }
    }

    const snippet = extractContactCandidates(
      web.results.map(x => x.title + ' ' + x.snippet).join('\n')
    );

    web.emails.push(...snippet.emails);
    web.phones.push(...snippet.phones);
    web.addresses.push(...snippet.addresses);

    const sources = [
      ...supplier.sources,
      ...agency.sources,
      ...web.results.map(r => ({
        title: r.title || 'Public web result',
        url: r.url,
        source_type: r.source_type
      }))
    ];

    const candidates = {
      emails: unique([...supplier.emails, ...web.emails]),
      phones: unique([...supplier.phones, ...web.phones]),
      addresses: unique([...supplier.addresses, ...web.addresses]),
      websites: unique(web.websites),
      contact_people: unique(supplier.contact_people),
      agencies: unique(agency.names),
      agency_emails: unique(agency.emails),
      agency_phones: unique(agency.phones),
      agency_addresses: unique(agency.addresses),
      agency_contact_people: unique(agency.contact_people)
    };

    // Do not write discovered details to the database here.
    // The frontend presents candidates to the user, who can review
    // and save them manually in the supplier editor.

    res.json({
      supplier_name: name,
      retrieved_at: retrievedAt,
      source_summary: {
        philgeps_award_records: awards.length,
        philgeps_notices_opened: detailRows.length,
        public_web_results: web.results.length
      },
      candidates,
      results: web.results,
      sources,
      warnings,
      notice: 'Public-source contact details are candidate information only. Nothing is saved automatically; review and confirm each value before saving it in the supplier editor.'
    });
  } catch (e) {
    res.status(500).json({
      error: 'Contact discovery failed: ' + e.message,
      warnings
    });
  }
});

// --------------------------------------------------
// SUPPLIER PROFILE
// --------------------------------------------------

app.get('/api/suppliers/:id/profile', async (req, res) => {
  if (!dbRequired(res)) return;

  const { data: supplier, error } = await supabase
    .from('suppliers')
    .select('*')
    .eq('id', req.params.id)
    .single();

  if (error) {
    return res.status(404).json({ error: error.message });
  }

  const { data: awards, error: awardError } = await supabase
    .from('government_awards')
    .select('*')
    .ilike('awardee_name', supplier.business_name)
    .order('award_date', { ascending: false })
    .limit(500);

  if (awardError) {
    return res.status(500).json({ error: awardError.message });
  }

  const rows = awards || [];

  res.json({
    supplier,
    awards: rows,
    award_count: rows.length,
    total_contract_value: rows.reduce(
      (n, a) => n + (Number(a.contract_amount) || 0),
      0
    ),
    agencies: [...new Set(rows.map(a => a.procuring_entity).filter(Boolean))]
  });
});

// --------------------------------------------------
// CSV EXPORTS
// --------------------------------------------------

function csvCell(value) {
  const s = String(value ?? '');
  return '"' + s.replace(/"/g, '""') + '"';
}

app.get('/api/export/suppliers.csv', async (_req, res) => {
  if (!dbRequired(res)) return;

  const { data, error } = await supabase
    .from('suppliers')
    .select('*')
    .order('business_name')
    .limit(5000);

  if (error) {
    return res.status(500).json({ error: error.message });
  }

  const cols = [
    'business_name',
    'business_category',
    'address',
    'email',
    'phone',
    'website',
    'contact_person',
    'contact_source_url',
    'contact_verified',
    'notes'
  ];

  const csv = [
    cols.join(','),
    ...(data || []).map(r => cols.map(c => csvCell(r[c])).join(','))
  ].join('\r\n');

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    'attachment; filename="cyxhunter-suppliers.csv"'
  );
  res.send('\ufeff' + csv);
});

app.get('/api/export/awards.csv', async (_req, res) => {
  if (!dbRequired(res)) return;

  const { data, error } = await supabase
    .from('government_awards')
    .select('*')
    .order('award_date', { ascending: false })
    .limit(5000);

  if (error) {
    return res.status(500).json({ error: error.message });
  }

  const cols = [
    'award_number',
    'project_title',
    'awardee_name',
    'procuring_entity',
    'contract_amount',
    'currency',
    'award_date',
    'status',
    'source_url'
  ];

  const csv = [
    cols.join(','),
    ...(data || []).map(r => cols.map(c => csvCell(r[c])).join(','))
  ].join('\r\n');

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    'attachment; filename="cyxhunter-government-awards.csv"'
  );
  res.send('\ufeff' + csv);
});

// --------------------------------------------------
// SUPPLIER MANAGEMENT
// --------------------------------------------------

app.get('/api/suppliers', async (req, res) => {
  if (!dbRequired(res)) return;

  const q = clean(req.query.q);

  let query = supabase
    .from('suppliers')
    .select('*')
    .order('business_name')
    .limit(500);

  if (q) {
    query = query.ilike('business_name', `%${q}%`);
  }

  const { data, error } = await query;

  if (error) {
    return res.status(500).json({ error: error.message });
  }

  res.json(data);
});

app.post('/api/suppliers', async (req, res) => {
  if (!dbRequired(res)) return;

  const b = req.body;

  if (!clean(b.business_name)) {
    return res.status(400).json({ error: 'Business name is required.' });
  }

  const row = Object.fromEntries(
    [
      'business_name',
      'business_category',
      'address',
      'email',
      'phone',
      'website',
      'contact_person',
      'contact_source_url',
      'notes',
      'verification_status',
      'verified_by',
      'verification_method',
      'verification_reference'
    ].map(k => [k, clean(b[k]) || null])
  );

  row.verification_status = [
    'Independently Verified',
    'Source Verified',
    'Partially Verified',
    'Unverified'
  ].includes(row.verification_status)
    ? row.verification_status
    : 'Unverified';

  row.verification_date = clean(b.verification_date) || null;
  row.contact_verified = row.verification_status === 'Independently Verified';
  row.contact_verified_at = row.contact_verified
    ? new Date().toISOString()
    : null;

  const { data: existing, error: lookupError } = await supabase
    .from('suppliers')
    .select('id')
    .ilike('business_name', row.business_name)
    .limit(1)
    .maybeSingle();

  if (lookupError) {
    return res.status(500).json({ error: lookupError.message });
  }

  const result = existing
    ? await supabase
        .from('suppliers')
        .update({ ...row, updated_at: new Date().toISOString() })
        .eq('id', existing.id)
        .select()
        .single()
    : await supabase
        .from('suppliers')
        .insert(row)
        .select()
        .single();

  if (result.error) {
    return res.status(500).json({ error: result.error.message });
  }

  res.json(result.data);
});

app.get('/api/suppliers/:id', async (req, res) => {
  if (!dbRequired(res)) return;

  const { data, error } = await supabase
    .from('suppliers')
    .select('*')
    .eq('id', req.params.id)
    .single();

  if (error) {
    return res.status(404).json({ error: error.message });
  }

  res.json(data);
});

app.put('/api/suppliers/:id', async (req, res) => {
  if (!dbRequired(res)) return;

  const b = req.body || {};

  if (!clean(b.business_name)) {
    return res.status(400).json({ error: 'Business name is required.' });
  }

  const status = clean(b.verification_status) || 'Unverified';

  if (![
    'Independently Verified',
    'Source Verified',
    'Partially Verified',
    'Unverified'
  ].includes(status)) {
    return res.status(400).json({ error: 'Invalid verification status.' });
  }

  const row = Object.fromEntries(
    [
      'business_name',
      'business_category',
      'address',
      'email',
      'phone',
      'website',
      'contact_person',
      'contact_source_url',
      'notes',
      'verified_by',
      'verification_method',
      'verification_reference'
    ].map(k => [k, clean(b[k]) || null])
  );

  row.verification_status = status;
  row.verification_date = clean(b.verification_date) || null;
  row.contact_verified = status === 'Independently Verified';
  row.contact_verified_at = row.contact_verified
    ? new Date().toISOString()
    : null;
  row.updated_at = new Date().toISOString();

  const { data, error } = await supabase
    .from('suppliers')
    .update(row)
    .eq('id', req.params.id)
    .select()
    .single();

  if (error) {
    return res.status(500).json({ error: error.message });
  }

  res.json(data);
});

app.delete('/api/suppliers/:id', async (req, res) => {
  if (!dbRequired(res)) return;

  const { error } = await supabase
    .from('suppliers')
    .delete()
    .eq('id', req.params.id);

  if (error) {
    return res.status(500).json({ error: error.message });
  }

  res.json({ deleted: true });
});

// --------------------------------------------------
// PRICE REFERENCES
// --------------------------------------------------

app.post('/api/prices', async (req, res) => {
  if (!dbRequired(res)) return;

  const b = req.body;

  if (!clean(b.item_name) || !(Number(b.unit_price) > 0)) {
    return res.status(400).json({
      error: 'Item name and positive unit price are required.'
    });
  }

  const row = {
    item_name: clean(b.item_name),
    specifications: clean(b.specifications),
    unit: clean(b.unit),
    unit_price: Number(b.unit_price),
    quantity: Number(b.quantity) || null,
    price_type: clean(b.price_type) || 'Supplier quotation',
    source_name: clean(b.source_name),
    source_url: clean(b.source_url),
    observed_at: b.observed_at || new Date().toISOString().slice(0, 10),
    notes: clean(b.notes)
  };

  const { data, error } = await supabase
    .from('price_references')
    .insert(row)
    .select()
    .single();

  if (error) {
    return res.status(500).json({ error: error.message });
  }

  res.json(data);
});

app.get('/api/prices', async (req, res) => {
  if (!dbRequired(res)) return;

  const q = clean(req.query.q);

  let query = supabase
    .from('price_references')
    .select('*')
    .order('observed_at', { ascending: false })
    .limit(500);

  if (q) {
    query = query.ilike('item_name', `%${q}%`);
  }

  const { data, error } = await query;

  if (error) {
    return res.status(500).json({ error: error.message });
  }

  const prices = (data || [])
    .map(x => Number(x.unit_price))
    .filter(x => x > 0)
    .sort((a, b) => a - b);

  const median = prices.length
    ? (
        prices.length % 2
          ? prices[(prices.length - 1) / 2]
          : (prices[prices.length / 2 - 1] + prices[prices.length / 2]) / 2
      )
    : null;

  res.json({
    records: data || [],
    summary: prices.length
      ? {
          count: prices.length,
          low: prices[0],
          median,
          high: prices[prices.length - 1]
        }
      : null,
    note: 'Estimates use saved comparable unit-price evidence only. Check specifications, unit of measure, VAT, delivery and date before using in an official estimate.'
  });
});

app.get('/api/awards', async (req, res) => {
  if (!dbRequired(res)) return;

  const q = clean(req.query.q);

  let query = supabase
    .from('government_awards')
    .select('*')
    .order('award_date', { ascending: false })
    .limit(500);

  if (q) {
    query = query.ilike('awardee_name', `%${q}%`);
  }

  const { data, error } = await query;

  if (error) {
    return res.status(500).json({ error: error.message });
  }

  res.json(data || []);
});

// --------------------------------------------------
// FREE PUBLIC-WEB PRICE DISCOVERY
// These results are indicative and are not quotations.
// --------------------------------------------------

function priceDecodeHtml(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function priceSafeUrl(value) {
  try {
    const u = new URL(value);

    if (!['http:', 'https:'].includes(u.protocol)) return null;

    const h = u.hostname.toLowerCase();

    if (
      h === 'localhost' ||
      h.endsWith('.localhost') ||
      h.endsWith('.local') ||
      h === '0.0.0.0' ||
      h === '::1' ||
      /^127\./.test(h) ||
      /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^169\.254\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h)
    ) {
      return null;
    }

    return u.toString();
  } catch {
    return null;
  }
}

function priceExtractJsonProducts(html) {
  const found = [];

  const scripts = String(html || '').match(
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi
  ) || [];

  function visit(x) {
    if (!x) return;

    if (Array.isArray(x)) {
      return x.forEach(visit);
    }

    if (typeof x !== 'object') return;

    const types = Array.isArray(x['@type'])
      ? x['@type']
      : [x['@type']];

    if (types.some(t => String(t).toLowerCase() === 'product')) {
      const offers = Array.isArray(x.offers)
        ? x.offers
        : [x.offers || {}];

      for (const offer of offers) {
        const price = Number(
          offer.price ??
          offer.lowPrice ??
          offer.priceSpecification?.price
        );

        const currency = String(
          offer.priceCurrency ||
          offer.priceSpecification?.priceCurrency ||
          ''
        ).toUpperCase();

        const availability = String(
          offer.availability || ''
        ).toLowerCase();

        if (
          price > 0 &&
          currency === 'PHP' &&
          (!availability || /instock|limitedavailability/.test(availability))
        ) {
          found.push({
            name: x.name || '',
            price,
            currency,
            seller: offer.seller?.name || '',
            availability
          });
        }
      }
    }

    if (x['@graph']) visit(x['@graph']);
    if (x.itemListElement) visit(x.itemListElement);
  }

  for (const block of scripts) {
    const raw = block
      .replace(/^<script[^>]*>/i, '')
      .replace(/<\/script>$/i, '');

    try {
      visit(JSON.parse(raw));
    } catch {}
  }

  return found;
}

function priceExtractMeta(html) {
  const tags = String(html || '').match(/<meta\b[^>]*>/gi) || [];
  const meta = {};

  for (const tag of tags) {
    const key = (
      tag.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i) || []
    )[1];

    const value = (
      tag.match(/\bcontent\s*=\s*["']([^"']+)["']/i) || []
    )[1];

    if (key && value) {
      meta[key.toLowerCase()] = priceDecodeHtml(value);
    }
  }

  const amount = Number(
    meta['product:price:amount'] ||
    meta['og:price:amount'] ||
    meta['price']
  );

  const currency = String(
    meta['product:price:currency'] ||
    meta['og:price:currency'] ||
    meta['pricecurrency'] ||
    ''
  ).toUpperCase();

  const availability = String(
    meta['product:availability'] ||
    meta['og:availability'] ||
    ''
  ).toLowerCase();

  return amount > 0 &&
    currency === 'PHP' &&
    (!availability || /instock|available/.test(availability))
    ? [{
        name: meta['og:title'] || meta['twitter:title'] || '',
        price: amount,
        currency,
        seller: ''
      }]
    : [];
}

async function priceFetchPublicPage(startUrl) {
  let url = priceSafeUrl(startUrl);

  if (!url) return null;

  for (let hop = 0; hop < 4; hop++) {
    const response = await fetch(url, {
      redirect: 'manual',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; CyxhunterSupplierPulse/2.1)',
        'Accept': 'text/html'
      },
      signal: AbortSignal.timeout(8000)
    });

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const next = response.headers.get('location');

      if (!next) return null;

      url = priceSafeUrl(new URL(next, url).toString());

      if (!url) return null;

      continue;
    }

    if (
      !response.ok ||
      !(response.headers.get('content-type') || '')
        .toLowerCase()
        .includes('text/html')
    ) {
      return null;
    }

    return {
      html: (await response.text()).slice(0, 1200000),
      url
    };
  }

  return null;
}

app.post('/api/price-search', async (req, res) => {
  const item = clean(req.body.item).slice(0, 180);
  const specifications = clean(req.body.specifications).slice(0, 500);
  const unit = clean(req.body.unit).slice(0, 40);

  if (!item) {
    return res.status(400).json({ error: 'Enter an item name to search.' });
  }

  const query = [
    item,
    specifications,
    'Philippines price PHP'
  ].filter(Boolean).join(' ');

  try {
    const searchUrl =
      'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query);

    const searchResponse = await fetch(searchUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; CyxhunterSupplierPulse/2.1)',
        'Accept': 'text/html'
      },
      signal: AbortSignal.timeout(12000)
    });

    if (!searchResponse.ok) {
      return res.status(502).json({
        error: 'Public search provider returned HTTP ' + searchResponse.status,
        results: []
      });
    }

    const searchHtml = await searchResponse.text();

    const blocks = searchHtml.match(
      /<div[^>]+class=["'][^"']*\bresult\b[^"']*["'][^>]*>[\s\S]*?(?=<div[^>]+class=["'][^"']*\bresult\b[^"']*["']|$)/gi
    ) || [];

    const candidates = [];

    for (const block of blocks.slice(0, 12)) {
      const link =
        block.match(/<a[^>]+class=["'][^"']*result__a[^"']*["'][^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i) ||
        block.match(/<a[^>]+href=["']([^"']+)["'][^>]+class=["'][^"']*result__a[^"']*["'][^>]*>([\s\S]*?)<\/a>/i);

      if (!link) continue;

      let target = priceDecodeHtml(link[1]);

      try {
        const parsed = new URL(target);

        if (
          parsed.hostname.includes('duckduckgo.com') &&
          parsed.searchParams.has('uddg')
        ) {
          target = decodeURIComponent(parsed.searchParams.get('uddg'));
        }
      } catch {}

      target = priceSafeUrl(target);

      if (target && !candidates.some(x => x.url === target)) {
        candidates.push({
          url: target,
          title: priceDecodeHtml(link[2])
        });
      }
    }

    const results = [];

    for (const candidate of candidates.slice(0, 8)) {
      try {
        const page = await priceFetchPublicPage(candidate.url);

        if (!page) continue;

        const products = [
          ...priceExtractJsonProducts(page.html),
          ...priceExtractMeta(page.html)
        ];

        for (const product of products) {
          const title = product.name || candidate.title;

          if (!title || !(product.price > 0)) continue;

          if (
            results.some(
              r => r.source_url === page.url &&
                r.unit_price === product.price
            )
          ) {
            continue;
          }

          results.push({
            item_name: title,
            unit_price: product.price,
            currency: 'PHP',
            unit: unit || null,
            seller: product.seller || null,
            source_name: new URL(page.url).hostname.replace(/^www\./, ''),
            source_url: page.url,
            observed_at: new Date().toISOString(),
            price_type: 'Public online listing',
            evidence_type: product.seller
              ? 'Product structured data with seller'
              : 'Public product price metadata'
          });
        }
      } catch {}
    }

    results.sort((a, b) => a.unit_price - b.unit_price);

    const values = results.map(x => x.unit_price);

    const median = values.length
      ? (
          values.length % 2
            ? values[(values.length - 1) / 2]
            : (values[values.length / 2 - 1] + values[values.length / 2]) / 2
        )
      : null;

    res.json({
      query,
      count: results.length,
      results,
      summary: values.length
        ? {
            low: values[0],
            median,
            high: values[values.length - 1],
            sample_count: values.length
          }
        : null,
      confidence: values.length >= 5
        ? 'Moderate'
        : values.length >= 2
          ? 'Low'
          : 'Insufficient evidence',
      source: 'Free public web search and publicly accessible product pages',
      note: 'Only PHP prices found in product structured data or price metadata are shown. Search coverage is not exhaustive; some sites block automated access. Verify seller, exact specifications, unit, VAT, delivery, stock and date. These are indicative online listings, not supplier quotations or official procurement estimates. Results are not automatically saved.'
    });
  } catch (e) {
    res.status(502).json({
      error: 'Online price search is temporarily unavailable: ' + e.message,
      results: []
    });
  }
});

// --------------------------------------------------
// START SERVER
// --------------------------------------------------

const port = process.env.PORT || 3000;

app.listen(port, () => {
  console.log(`Cyxhunter Supplier Pulse listening on ${port}`);
});
