const express = require('express');
const multer = require('multer');
const pdf = require('pdf-parse');
const mammoth = require('mammoth');
const XLSX = require('xlsx');
const Tesseract = require('tesseract.js');
const { createClient } = require('@supabase/supabase-js');

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });
app.use(express.json({ limit: '2mb' }));
app.use(express.static('public'));

const PHILGEPS = process.env.PHILGEPS_API_BASE || 'https://philgeps.ebizolution.net/api/v1';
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
async function philgepsAwards(q, limit=30) {
  const url = new URL(`${PHILGEPS}/awards`);
  url.searchParams.set('q', q);
  url.searchParams.set('limit', String(Math.min(Math.max(Number(limit)||30,1),100)));
  const r = await fetch(url, { headers: { 'Accept': 'application/json' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`PhilGEPS API returned ${r.status}`);
  const payload = await r.json();
  return Array.isArray(payload) ? payload : (payload.data || []);
}
function awardShape(a) {
  const awardee = a.awardee || a.suppliers?.map(s => s.name).filter(Boolean).join(', ') || a.supplier?.name || '';
  return {
    philgeps_award_id: a.id || null,
    award_number: a.awardNumber || a.award_number || null,
    project_title: a.title || a.description || '',
    procuring_entity: a.procuringEntity || a.procuring_entity || '',
    awardee_name: awardee,
    contract_amount: Number(a.contractAmount || a.value?.amount || a.amount || 0) || null,
    currency: a.currency || 'PHP',
    award_date: a.awardedAt || a.date || null,
    status: a.status || 'PUBLISHED',
    source_url: a.url || 'https://philgeps.ebizolution.net/open-data',
    raw_record: a
  };
}

app.get('/api/health', (_,res) => res.json({ok:true, app:'Cyxhunter Supplier Pulse', version:'1.0.0', database:!!supabase}));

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
  if (!q) return res.status(400).json({error:'Enter an item or supplier keyword.'});
  try {
    const records = await philgepsAwards(q, req.body.limit || 50);
    const awards = records.map(awardShape).filter(a => a.awardee_name);
    res.json({query:q, count:awards.length, awards, source:'PhilGEPS Public API', note:'Only published records are returned. A missing result does not prove that a supplier has no government project history.'});
  } catch(e) { res.status(502).json({error:'PhilGEPS search failed: '+e.message, fallbackUrl:`https://philgeps.ebizolution.net/open-data`}); }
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
app.delete('/api/suppliers/:id', async (req, res) => {
  if (!dbRequired(res)) return;

  const id = clean(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'Supplier ID is required.' });
  }

  const { data, error } = await supabase
    .from('suppliers')
    .delete()
    .eq('id', id)
    .select('id');

  if (error) {
    return res.status(500).json({ error: error.message });
  }

  if (!data || data.length === 0) {
    return res.status(404).json({ error: 'Supplier not found.' });
  }

  res.json({ success: true, message: 'Supplier deleted successfully.' });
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
