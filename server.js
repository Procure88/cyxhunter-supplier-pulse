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

app.get('/api/health', (_,res) => res.json({ok:true, app:'Cyxhunter Supplier Pulse', version:'1.1.0', database:!!supabase, philgepsSource:'PS-PhilGEPS official award notices'}));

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
  const rows = (req.body.awards || []).map(awardShape).filter(a => a.awardee_name);
  if (!rows.length) return res.status(400).json({error:'No award records to save.'});
  const {data,error} = await supabase.from('government_awards').upsert(rows, {onConflict:'philgeps_award_id'}).select();
  if (error) return res.status(500).json({error:error.message});
  res.json({saved:data?.length || rows.length});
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
  const row = Object.fromEntries(['business_name','business_category','address','email','phone','website','contact_person','contact_source_url','notes'].map(k=>[k,clean(b[k])||null]));
  row.contact_verified = !!b.contact_verified;
  row.contact_verified_at = row.contact_verified ? new Date().toISOString() : null;
  const {data:existing,error:lookupError} = await supabase.from('suppliers').select('id').ilike('business_name', row.business_name).limit(1).maybeSingle();
  if (lookupError) return res.status(500).json({error:lookupError.message});
  const result = existing
    ? await supabase.from('suppliers').update({...row, updated_at:new Date().toISOString()}).eq('id', existing.id).select().single()
    : await supabase.from('suppliers').insert(row).select().single();
  if (result.error) return res.status(500).json({error:result.error.message});
  res.json(result.data);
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
