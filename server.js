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
  if (!supabase) { res.status(503).json({ error: 'Database is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.' }); return false; }
  return true;
}
function clean(v) { return String(v || '').trim(); }
function makeSearchTerms(text) {
  const lines = String(text || '').split(/\n|;|,/).map(x => x.trim()).filter(Boolean);
  const stop = new Set(['the','and','with','for','unit','units','supply','delivery','item','specification','specifications','brand','model','qty','quantity']);
  const tokens = String(text || '').toLowerCase().match(/[a-z0-9][a-z0-9./-]{2,}/g) || [];
  const useful = [...new Set(tokens.filter(t => !stop.has(t)))].slice(0, 8);
  return { suggestedName: lines[0]?.slice(0,120) || useful.slice(0,3).join(' '), keywords: useful };
}
function awardShape(a) {
  const awardee = a.awardee_name || a.awardee || a.suppliers?.map(s => s.name).filter(Boolean).join(', ') || a.supplier?.name || '';
  const number = a.award_number || a.awardNumber || a.id || null;
  return {
    philgeps_award_id: number ? String(number) : null,
    award_number: number ? String(number) : null,
    project_title: a.project_title || a.title || a.description || '',
    procuring_entity: a.procuring_entity || a.procuringEntity || '',
    awardee_name: awardee,
    contract_amount: Number(a.contract_amount || a.contractAmount || a.value?.amount || a.amount || 0) || null,
    currency: a.currency || 'PHP',
    award_date: a.award_date || a.awardedAt || a.date || null,
    status: a.status || 'Published',
    source_url: a.source_url || a.url || (number ? `https://philgeps.gov.ph/Indexes/viewAwardNotice/${number}` : 'https://philgeps.gov.ph/Indexes/getAwardNotices'),
    raw_record: a.raw_record || a
  };
}

app.get('/api/health', (_,res) => res.json({ok:true, app:'Cyxhunter Supplier Pulse', version:'1.7.0', database:!!supabase, philgepsSource:'PS-PhilGEPS official award notices'}));

app.post('/api/extract', upload.single('file'), async (req,res) => {
  try {
    if (!req.file) return res.status(400).json({error:'Please upload a file.'});
    const name = req.file.originalname.toLowerCase();
    let text = '';
    if (name.endsWith('.pdf')) text = (await pdf(req.file.buffer)).text;
    else if (name.endsWith('.docx')) text = (await mammoth.extractRawText({buffer:req.file.buffer})).value;
    else if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
      const wb = XLSX.read(req.file.buffer, {type:'buffer'});
      text = wb.SheetNames.map(s => XLSX.utils.sheet_to_csv(wb.Sheets[s])).join('\n');
    } else if (/\.(png|jpg|jpeg|webp|tif|tiff)$/.test(name)) {
      const result = await Tesseract.recognize(req.file.buffer, 'eng');
      text = result.data.text;
    } else if (name.endsWith('.txt') || name.endsWith('.csv')) text = req.file.buffer.toString('utf8');
    else return res.status(415).json({error:'Supported formats: PDF, DOCX, XLSX, XLS, TXT, CSV, PNG, JPG, WEBP.'});
    const parsed = makeSearchTerms(text);
    res.json({text: text.slice(0,30000), ...parsed});
  } catch(e) { res.status(500).json({error:'Could not read the file: '+e.message}); }
});

app.post('/api/search-awards', async (req,res) => {
  const q = clean(req.body.query);
  const awardee = clean(req.body.awardee);
  if (!q && !awardee && !clean(req.body.awardNoticeNumber) && !clean(req.body.referenceNumber)) return res.status(400).json({error:'Enter an item, supplier, award number, or reference number.'});
  try {
    const result = await searchAwardNotices({
      query:q, awardee,
      awardNoticeNumber:clean(req.body.awardNoticeNumber),
      referenceNumber:clean(req.body.referenceNumber),
      dateFrom:clean(req.body.dateFrom), dateTo:clean(req.body.dateTo)
    });
    const maxDetails = Math.min(Math.max(Number(req.body.detailLimit)||20, 0), 30);
    const selected = result.records.slice(0, maxDetails);
    const detailed = await Promise.all(selected.map(async a => {
      try { return await getAwardDetail(a.award_number, a.source_url); }
      catch (e) { return {...a, detail_error:e.message}; }
    }));
    const awards = [...detailed, ...result.records.slice(maxDetails)];
    res.json({query:q || awardee, count:awards.length, total:result.total, awards,
      source:'PS-PhilGEPS official Award Notices',
      pagination:'The portal displays paginated results. This version retrieves the first filtered result page; further-page retrieval will be added after the portal pagination behavior is verified.',
      note:'Only records returned by the public portal are shown. Missing results do not prove that a supplier has no government project history. Contract amounts are total award values, not unit prices.'});
  } catch(e) {
    res.status(502).json({error:'PhilGEPS search failed: '+e.message, fallbackUrl:'https://philgeps.gov.ph/Indexes/getAwardNotices'});
  }
});

app.get('/api/award-detail/:awardNumber', async (req,res) => {
  if (!/^\d+$/.test(req.params.awardNumber)) return res.status(400).json({error:'Invalid award notice number.'});
  try { res.json(await getAwardDetail(req.params.awardNumber)); }
  catch(e) { res.status(502).json({error:'Could not retrieve PhilGEPS award detail: '+e.message}); }
});

app.post('/api/save-awards', async (req,res) => {
  if (!dbRequired(res)) return;
  const rows = (req.body.awards || []).map(awardShape).filter(a => a.awardee_name && a.philgeps_award_id);
  if (!rows.length) return res.status(400).json({error:'No identifiable PhilGEPS award records to save.'});
  const {data,error} = await supabase.from('government_awards').upsert(rows, {onConflict:'philgeps_award_id'}).select();
  if (error) return res.status(500).json({error:error.message});
  // Link already-known suppliers to their award records without creating duplicate supplier entries.
  let linked = 0;
  for (const award of rows) {
    const {data: supplier} = await supabase.from('suppliers').select('id').ilike('business_name', award.awardee_name).limit(1).maybeSingle();
    if (supplier?.id) {
      const result = await supabase.from('government_awards').update({supplier_id:supplier.id}).eq('philgeps_award_id', award.philgeps_award_id);
      if (!result.error) linked++;
    }
  }
  res.json({saved:data?.length || rows.length, linked});
});

// Dashboard metrics are calculated from saved records only.
app.get('/api/dashboard', async (_req,res) => {
  if (!dbRequired(res)) return;
  const [suppliers, awards, prices] = await Promise.all([
    supabase.from('suppliers').select('id', {count:'exact', head:true}),
    supabase.from('government_awards').select('id,contract_amount,award_date', {count:'exact'}).limit(5000),
    supabase.from('price_references').select('id', {count:'exact', head:true})
  ]);
  const error = suppliers.error || awards.error || prices.error;
  if (error) return res.status(500).json({error:error.message});
  const awardRows = awards.data || [];
  const totalValue = awardRows.reduce((sum, row) => sum + (Number(row.contract_amount) || 0), 0);
  res.json({supplier_count:suppliers.count || 0, award_count:awards.count || 0, price_count:prices.count || 0, recorded_contract_value:totalValue, recent_awards:awardRows.filter(a=>a.award_date).sort((a,b)=>new Date(b.award_date)-new Date(a.award_date)).slice(0,5)});
});

// Public contact discovery v1.7.1: combine saved PhilGEPS award details with
// publicly accessible search snippets and a small number of public supplier pages.
// Results are suggestions only; never auto-verified or auto-saved.
function decodeHtml(value) {
  return String(value || '').replace(/&amp;/g,'&').replace(/&quot;/g,'"')
    .replace(/&#x27;|&#39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>')
    .replace(/&#x2F;/g,'/').replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim();
}
function unique(values, limit=10) { return [...new Set(values.map(x=>String(x||'').trim()).filter(Boolean))].slice(0,limit); }
function safePublicHttpUrl(value) {
  try {
    const u=new URL(value);
    if (!['http:','https:'].includes(u.protocol)) return null;
    const host=u.hostname.toLowerCase();
    if (host==='localhost' || host==='127.0.0.1' || host==='0.0.0.0' || host.endsWith('.local') || /^10\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\./.test(host)) return null;
    return u.toString();
  } catch { return null; }
}
function extractContactCandidates(text) {
  const t=String(text||'').replace(/\[at\]|\(at\)/gi,'@').replace(/\[dot\]|\(dot\)/gi,'.');
  const emails=t.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)||[];
  const phones=t.match(/(?:\+63|0063|0)\s?(?:\(?\d{1,3}\)?[\s.-]?)?(?:\d[\s.-]?){6,10}\d/g)||[];
  // Address extraction is deliberately conservative: only capture text adjacent to explicit labels.
  const addresses=[];
  const addressRe=/(?:address|office address|business address|registered address|location)\s*[:\-]\s*([^\n|;]{12,180})/gi;
  let m; while((m=addressRe.exec(t))!==null) addresses.push(m[1].trim());
  return {emails,phones,addresses};
}
app.post('/api/contact-discovery', async (req,res) => {
  const name=clean(req.body.business_name).slice(0,160);
  const supplierId=clean(req.body.supplier_id);
  if(!name) return res.status(400).json({error:'Supplier name is required.'});
  const retrievedAt=new Date().toISOString();
  const philgeps={emails:[],phones:[],addresses:[],contact_people:[],sources:[]};
  const web={emails:[],phones:[],addresses:[],websites:[],results:[]};
  const warnings=[];
  try {
    // First reuse saved official award details; the earlier award parser stores the full source record in raw_record.
    if(supabase){
      let q=supabase.from('government_awards').select('award_number,project_title,awardee_name,source_url,raw_record').ilike('awardee_name',name).order('award_date',{ascending:false}).limit(12);
      const {data,error}=await q;
      if(error) warnings.push('Saved PhilGEPS award lookup: '+error.message);
      for(const a of (data||[])){
        const raw=a.raw_record||{};
        const address=raw.supplier_address||raw.address||raw.awardee_address||'';
        const email=raw.supplier_email||raw.email||raw.awardee_email||'';
        const phone=raw.supplier_phone||raw.phone||raw.awardee_phone||'';
        const person=raw.supplier_contact_person||raw.contact_person||raw.awardee_contact_person||'';
        if(address)philgeps.addresses.push(address);
        if(email)philgeps.emails.push(email);
        if(phone)philgeps.phones.push(phone);
        if(person)philgeps.contact_people.push(person);
        if(a.source_url)philgeps.sources.push({title:'PhilGEPS award notice '+(a.award_number||''),url:a.source_url,source_type:'PhilGEPS'});
      }
    }
    const query=`"${name}" Philippines (contact OR email OR telephone OR address OR website)`;
    const searchUrl='https://html.duckduckgo.com/html/?q='+encodeURIComponent(query);
    const response=await fetch(searchUrl,{headers:{'User-Agent':'Mozilla/5.0 (compatible; CyxhunterSupplierPulse/1.7.1; contact-research)','Accept':'text/html'},signal:AbortSignal.timeout(12000)});
    if(!response.ok) throw new Error(`Public search returned HTTP ${response.status}`);
    const html=await response.text();
    const blocks=html.match(/<div class="result[^>]*>[\s\S]*?(?=<div class="result|$)/gi)||[];
    for(const block of blocks.slice(0,8)){
      const lm=block.match(/<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
      const sm=block.match(/<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>|<div[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/div>/i);
      if(!lm)continue;
      let href=decodeHtml(lm[1]);
      try{const u=new URL(href);if(u.hostname.includes('duckduckgo.com')&&u.searchParams.has('uddg'))href=decodeURIComponent(u.searchParams.get('uddg'));}catch{}
      href=safePublicHttpUrl(href); if(!href)continue;
      const title=decodeHtml(lm[2]); const snippet=decodeHtml(sm?.[1]||sm?.[2]||'');
      web.results.push({title,snippet,url:href,source_type:'Public web search'});
    }
    const snippetCorpus=web.results.map(r=>r.title+' '+r.snippet).join('\n');
    let c=extractContactCandidates(snippetCorpus); web.emails.push(...c.emails);web.phones.push(...c.phones);web.addresses.push(...c.addresses);
    // Visit only the first few search-result pages, with per-page timeouts and no login/CAPTCHA bypass.
    for(const result of web.results.slice(0,4)){
      try{
        const page=await fetch(result.url,{headers:{'User-Agent':'Mozilla/5.0 (compatible; CyxhunterSupplierPulse/1.7.1)','Accept':'text/html'},signal:AbortSignal.timeout(7000)});
        if(!page.ok)continue;
        const type=page.headers.get('content-type')||''; if(!type.includes('text/html'))continue;
        const pageHtml=(await page.text()).slice(0,700000);
        const textOnly=pageHtml.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi,' ').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
        const pc=extractContactCandidates(decodeHtml(textOnly));
        web.emails.push(...pc.emails);web.phones.push(...pc.phones);web.addresses.push(...pc.addresses);
        // Only use the result's own domain as a website candidate; ignore search engines/social directories as official-site claims.
        const host=new URL(result.url).hostname.replace(/^www\./,'');
        if(!/(duckduckgo|google|bing|facebook|linkedin|instagram|youtube|yellowpages|yelp)\./i.test(host))web.websites.push(new URL(result.url).origin);
        result.page_checked=true;
      }catch(e){result.page_check_note='Page could not be read publicly (blocked, timed out, or unavailable).';}
    }
    const candidates={
      emails:unique([...philgeps.emails,...web.emails]),
      phones:unique([...philgeps.phones,...web.phones]),
      addresses:unique([...philgeps.addresses,...web.addresses]),
      websites:unique(web.websites),
      contact_people:unique(philgeps.contact_people)
    };
    const sources=[...philgeps.sources,...web.results.map(r=>({title:r.title,url:r.url,source_type:r.source_type}))];
    res.json({supplier_name:name,retrieved_at:retrievedAt,source_summary:{philgeps_award_records:philgeps.sources.length,public_web_results:web.results.length},candidates,results:web.results,sources,warnings,notice:'Unverified suggestions only. Search results and public pages may be incomplete, outdated, or refer to a similarly named business. Confirm supplier identity and each detail before saving. No result does not prove that contact information does not exist.'});
  }catch(e){
    res.json({supplier_name:name,retrieved_at:retrievedAt,candidates:{emails:unique(philgeps.emails),phones:unique(philgeps.phones),addresses:unique(philgeps.addresses),websites:[],contact_people:unique(philgeps.contact_people)},results:web.results,sources:philgeps.sources,warnings:[...warnings,'Public web search unavailable: '+e.message],notice:'Only saved PhilGEPS details could be checked. Public web discovery was unavailable.',fallback_url:'https://www.google.com/search?q='+encodeURIComponent(name+' Philippines official contact email phone address')});
  }
});

// Supplier profile combines the saved supplier record with its recorded PhilGEPS awards.
app.get('/api/suppliers/:id/profile', async (req,res) => {
  if (!dbRequired(res)) return;
  const {data:supplier,error} = await supabase.from('suppliers').select('*').eq('id',req.params.id).single();
  if (error) return res.status(404).json({error:error.message});
  const {data:awards,error:awardError} = await supabase.from('government_awards').select('*').ilike('awardee_name',supplier.business_name).order('award_date',{ascending:false}).limit(500);
  if (awardError) return res.status(500).json({error:awardError.message});
  const rows=awards||[];
  res.json({supplier,awards:rows,award_count:rows.length,total_contract_value:rows.reduce((n,a)=>n+(Number(a.contract_amount)||0),0),agencies:[...new Set(rows.map(a=>a.procuring_entity).filter(Boolean))]});
});

// CSV exports use only records already saved in this application's database.
function csvCell(value) { const s=String(value ?? ''); return '"'+s.replace(/"/g,'""')+'"'; }
app.get('/api/export/suppliers.csv', async (_req,res) => {
  if (!dbRequired(res)) return;
  const {data,error}=await supabase.from('suppliers').select('*').order('business_name').limit(5000);
  if(error)return res.status(500).json({error:error.message});
  const cols=['business_name','business_category','address','email','phone','website','contact_person','contact_source_url','contact_verified','notes'];
  const csv=[cols.join(','),...(data||[]).map(r=>cols.map(c=>csvCell(r[c])).join(','))].join('\r\n');
  res.setHeader('Content-Type','text/csv; charset=utf-8');res.setHeader('Content-Disposition','attachment; filename="cyxhunter-suppliers.csv"');res.send('\ufeff'+csv);
});
app.get('/api/export/awards.csv', async (_req,res) => {
  if (!dbRequired(res)) return;
  const {data,error}=await supabase.from('government_awards').select('*').order('award_date',{ascending:false}).limit(5000);
  if(error)return res.status(500).json({error:error.message});
  const cols=['award_number','project_title','awardee_name','procuring_entity','contract_amount','currency','award_date','status','source_url'];
  const csv=[cols.join(','),...(data||[]).map(r=>cols.map(c=>csvCell(r[c])).join(','))].join('\r\n');
  res.setHeader('Content-Type','text/csv; charset=utf-8');res.setHeader('Content-Disposition','attachment; filename="cyxhunter-government-awards.csv"');res.send('\ufeff'+csv);
});

app.get('/api/suppliers', async (req,res) => {
  if (!dbRequired(res)) return;
  const q = clean(req.query.q);
  let query = supabase.from('suppliers').select('*').order('business_name').limit(500);
  if (q) query = query.ilike('business_name', `%${q}%`);
  const {data,error} = await query;
  if (error) return res.status(500).json({error:error.message});
  res.json(data);
});
app.post('/api/suppliers', async (req,res) => {
  if (!dbRequired(res)) return;
  const b = req.body;
  if (!clean(b.business_name)) return res.status(400).json({error:'Business name is required.'});
  const row = Object.fromEntries(['business_name','business_category','address','email','phone','website','contact_person','contact_source_url','notes','verification_status','verified_by','verification_method','verification_reference'].map(k=>[k,clean(b[k])||null]));
  row.verification_status = ['Independently Verified','Source Verified','Partially Verified','Unverified'].includes(row.verification_status) ? row.verification_status : 'Unverified';
  row.verification_date = clean(b.verification_date) || null;
  row.contact_verified = row.verification_status === 'Independently Verified';
  row.contact_verified_at = row.contact_verified ? new Date().toISOString() : null;
  const {data:existing,error:lookupError} = await supabase.from('suppliers').select('id').ilike('business_name', row.business_name).limit(1).maybeSingle();
  if (lookupError) return res.status(500).json({error:lookupError.message});
  const result = existing
    ? await supabase.from('suppliers').update({...row, updated_at:new Date().toISOString()}).eq('id', existing.id).select().single()
    : await supabase.from('suppliers').insert(row).select().single();
  if (result.error) return res.status(500).json({error:result.error.message});
  res.json(result.data);
});
app.get('/api/suppliers/:id', async (req,res) => {
  if (!dbRequired(res)) return;
  const {data,error} = await supabase.from('suppliers').select('*').eq('id',req.params.id).single();
  if (error) return res.status(404).json({error:error.message});
  res.json(data);
});

app.put('/api/suppliers/:id', async (req,res) => {
  if (!dbRequired(res)) return;
  const b = req.body || {};
  if (!clean(b.business_name)) return res.status(400).json({error:'Business name is required.'});
  const status = clean(b.verification_status) || 'Unverified';
  if (!['Independently Verified','Source Verified','Partially Verified','Unverified'].includes(status)) return res.status(400).json({error:'Invalid verification status.'});
  const row = Object.fromEntries(['business_name','business_category','address','email','phone','website','contact_person','contact_source_url','notes','verified_by','verification_method','verification_reference'].map(k=>[k,clean(b[k])||null]));
  row.verification_status = status;
  row.verification_date = clean(b.verification_date) || null;
  row.contact_verified = status === 'Independently Verified';
  row.contact_verified_at = row.contact_verified ? new Date().toISOString() : null;
  row.updated_at = new Date().toISOString();
  const {data,error} = await supabase.from('suppliers').update(row).eq('id',req.params.id).select().single();
  if (error) return res.status(500).json({error:error.message});
  res.json(data);
});

app.delete('/api/suppliers/:id', async (req,res) => {
  if (!dbRequired(res)) return;
  const { error } = await supabase.from('suppliers').delete().eq('id', req.params.id);
  if (error) return res.status(500).json({error:error.message});
  res.json({deleted:true});
});
app.post('/api/prices', async (req,res) => {
  if (!dbRequired(res)) return;
  const b=req.body;
  if (!clean(b.item_name) || !(Number(b.unit_price)>0)) return res.status(400).json({error:'Item name and positive unit price are required.'});
  const row={item_name:clean(b.item_name),specifications:clean(b.specifications),unit:clean(b.unit),unit_price:Number(b.unit_price),quantity:Number(b.quantity)||null,price_type:clean(b.price_type)||'Supplier quotation',source_name:clean(b.source_name),source_url:clean(b.source_url),observed_at:b.observed_at||new Date().toISOString().slice(0,10),notes:clean(b.notes)};
  const {data,error}=await supabase.from('price_references').insert(row).select().single();
  if(error)return res.status(500).json({error:error.message});
  res.json(data);
});
app.get('/api/prices', async (req,res) => {
  if(!dbRequired(res))return;
  const q=clean(req.query.q);
  let query=supabase.from('price_references').select('*').order('observed_at',{ascending:false}).limit(500);
  if(q)query=query.ilike('item_name',`%${q}%`);
  const {data,error}=await query;
  if(error)return res.status(500).json({error:error.message});
  const prices=(data||[]).map(x=>Number(x.unit_price)).filter(x=>x>0).sort((a,b)=>a-b);
  const median=prices.length ? (prices.length%2 ? prices[(prices.length-1)/2] : (prices[prices.length/2-1]+prices[prices.length/2])/2) : null;
  res.json({records:data||[],summary:prices.length?{count:prices.length,low:prices[0],median,high:prices[prices.length-1]}:null,note:'Estimates use saved comparable unit-price evidence only. Check specifications, unit of measure, VAT, delivery and date before using in an official estimate.'});
});
app.get('/api/awards', async (req,res) => {
  if(!dbRequired(res))return;
  const q=clean(req.query.q);
  let query=supabase.from('government_awards').select('*').order('award_date',{ascending:false}).limit(500);
  if(q)query=query.ilike('awardee_name',`%${q}%`);
  const {data,error}=await query;
  if(error)return res.status(500).json({error:error.message});
  res.json(data||[]);
});

const port=process.env.PORT||3000;
app.listen(port,()=>console.log(`Cyxhunter Supplier Pulse listening on ${port}`));
