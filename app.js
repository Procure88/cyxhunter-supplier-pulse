const $=id=>document.getElementById(id);
async function loadDashboard(){try{const d=await api('/api/dashboard');$('dashboardStats').innerHTML=`<div class="metric"><span>Saved suppliers <b>${d.supplier_count}</b></span><span>Saved awards <b>${d.award_count}</b></span><span>Price references <b>${d.price_count}</b></span><span>Recorded award value <b>${money(d.recorded_contract_value)}</b></span></div><p class="meta">Statistics reflect saved records only, not all Philippine government procurement activity.</p>`;}catch(e){$('dashboardStats').innerHTML=`<p class="notice">${esc(e.message)}</p>`;}}

let currentAwards=[];
let editingSupplierId=null;
function money(n){return n==null?'Not stated':'₱'+Number(n).toLocaleString('en-PH',{maximumFractionDigits:2});}
async function api(path,opts={}){const r=await fetch(path,{...opts,headers:{'Content-Type':'application/json',...(opts.headers||{})}});const j=await r.json();if(!r.ok)throw new Error(j.error||'Request failed');return j;}
document.querySelectorAll('.tab').forEach(b=>b.addEventListener('click',()=>{document.querySelectorAll('.tab').forEach(x=>x.classList.remove('active'));b.classList.add('active');['discover','pool','prices'].forEach(x=>$(x).classList.toggle('hidden',x!==b.dataset.tab));if(b.dataset.tab==='pool')loadPool();}));
$('file').addEventListener('change',()=>{$('filemsg').textContent=$('file').files[0]?.name||'No file selected';});
$('extract').onclick=async()=>{const f=$('file').files[0];if(!f)return alert('Choose a file first.');const fd=new FormData();fd.append('file',f);$('filemsg').textContent='Reading document...';try{const r=await fetch('/api/extract',{method:'POST',body:fd});const j=await r.json();if(!r.ok)throw Error(j.error);$('specs').value=j.text;$('query').value=$('query').value||j.suggestedName;$('filemsg').textContent='Extraction complete. Review the text before searching.';}catch(e){$('filemsg').textContent=e.message;}};
$('query').addEventListener('input',()=>{$('externalSearch').href='https://www.google.com/search?q='+encodeURIComponent($('query').value+' Philippines supplier contact email phone');});
$('search').onclick=async()=>{const q=$('query').value.trim();if(!q)return alert('Enter an item keyword.');$('results').innerHTML='<p class="muted">Searching published PhilGEPS award records...</p>';try{const r=await api('/api/search-awards',{method:'POST',body:JSON.stringify({query:q,limit:50})});currentAwards=r.awards;try{await api('/api/save-awards',{method:'POST',body:JSON.stringify({awards:r.awards})});}catch(saveError){console.warn('Award records were not saved:',saveError.message);}loadDashboard();$('results').innerHTML=`<h3>${r.count} published award record(s)</h3><p class="meta">${r.note}</p><p><a class="quiet" href="/api/export/awards.csv">Export saved award history CSV ↓</a></p>`+(r.awards.length?r.awards.map((a,i)=>`<article class="result-card"><h3>${esc(a.project_title||'Untitled award')}</h3><div><b>${esc(a.awardee_name)}</b></div><div class="meta">${esc(a.procuring_entity||'Agency not stated')} · ${a.award_date?new Date(a.award_date).toLocaleDateString():'Date not stated'}</div><p class="amount">${money(a.contract_amount)} <span class="meta">total contract amount</span></p><div class="result-actions"><button class="smallbtn" onclick="saveAwardSupplier(${i})">Add awardee to supplier pool</button><a class="quiet" target="_blank" rel="noreferrer" href="https://www.google.com/search?q=${encodeURIComponent(a.awardee_name+' official website email contact address Philippines')}">Find public contact details ↗</a></div></article>`).join(''):'<div class="empty">No published matching awards found. Try shorter or alternate keywords. This is not proof that no government project history exists.</div>');}catch(e){$('results').innerHTML=`<p class="notice">${esc(e.message)} <a href="https://philgeps.ebizolution.net/open-data" target="_blank">Open PhilGEPS Open Data</a></p>`;}};
window.saveAwardSupplier=async i=>{const a=currentAwards[i];$('sname').value=a.awardee_name;$('scategory').value='From PhilGEPS award search';$('snotes').value='Matched award: '+a.project_title+' | Agency: '+a.procuring_entity+' | Amount: '+money(a.contract_amount);document.querySelector('[data-tab="pool"]').click();};
function supplierFormBody(){return {business_name:$('sname').value,business_category:$('scategory').value,email:$('semail').value,phone:$('sphone').value,address:$('saddress').value,website:$('swebsite').value,contact_person:$('scontact').value,contact_source_url:$('ssource').value,notes:$('snotes').value,verification_status:$('sstatus').value,verification_date:$('sdate').value,verified_by:$('sverifier').value,verification_method:$('smethod').value,verification_reference:$('sreference').value};}
function resetSupplierForm(){editingSupplierId=null;['sname','scategory','semail','sphone','saddress','swebsite','scontact','ssource','snotes','sdate','sverifier','smethod','sreference'].forEach(id=>$(id).value='');$('sstatus').value='Unverified';$('saveSupplier').textContent='Save supplier';$('cancelEdit').classList.add('hidden');$('editMode').textContent='';}
$('cancelEdit').onclick=resetSupplierForm;
$('saveSupplier').onclick=async()=>{const body=supplierFormBody();try{await api(editingSupplierId?'/api/suppliers/'+encodeURIComponent(editingSupplierId):'/api/suppliers',{method:editingSupplierId?'PUT':'POST',body:JSON.stringify(body)});alert(editingSupplierId?'Supplier updated.':'Supplier saved.');resetSupplierForm();loadPool();}catch(e){alert(e.message);}};

async function loadPool(){
  try {
    const rows = await api('/api/suppliers');

    $('poolList').innerHTML = rows.length
      ? rows.map(s => `
        <article class="supplier-card">
          <h3>${esc(s.business_name)}</h3>
          <div class="meta">
            ${esc(s.business_category || 'Uncategorized')}
            · ${esc(s.verification_status || (s.contact_verified ? 'Independently Verified' : 'Unverified'))}
          </div>
          <p>
            ${esc(s.address || 'Address not recorded')}<br>
            ${esc(s.email || 'No email')} · ${esc(s.phone || 'No phone')}
          </p>
          ${s.website ? `<a href="${safeUrl(s.website)}" target="_blank">Website ↗</a>` : ''}
          ${s.contact_source_url ? `<a href="${safeUrl(s.contact_source_url)}" target="_blank">Contact source ↗</a>` : ''}
          <p class="meta">Verified: ${esc(s.verification_date || 'Date not recorded')} · By: ${esc(s.verified_by || 'Not recorded')} · Method: ${esc(s.verification_method || 'Not recorded')}</p>
          <button class="smallbtn" onclick="editSupplier('${esc(s.id)}')">Edit supplier / verification</button> <button class="smallbtn" onclick="discoverSupplierContacts('${esc(s.id)}')">Find public contacts</button>
          <p><button class="smallbtn" onclick="viewSupplierProfile('${esc(s.id)}')">View award history</button></p>
          <p>
            <button class="smallbtn" onclick="deleteSupplier('${esc(s.id)}')">
              Delete Supplier
            </button>
          </p>
        </article>
      `).join('')
      : '<div class="empty">No suppliers saved yet.</div>';

  } catch(e) {
    $('poolList').innerHTML = `<p class="notice">${esc(e.message)}</p>`;
  }
}

window.discoverSupplierContacts = async function(id) {
  try {
    const s=await api('/api/suppliers/'+encodeURIComponent(id));
    const found=await api('/api/contact-discovery',{method:'POST',body:JSON.stringify({business_name:s.business_name})});
    const emails=found.candidates.emails.join('\n')||'None found';
    const phones=found.candidates.phones.join('\n')||'None found';
    const addresses=(found.candidates.addresses||[]).join('\n')||'None found';
    const sites=found.candidates.websites.join('\n')||'None found';
    const people=(found.candidates.contact_people||[]).join('\n')||'None found';
    const sources=(found.sources||found.results||[]).map((r,i)=>`${i+1}. ${r.title||'Source'}\n${r.url}`).join('\n\n')||'No source links returned';
    const accept=confirm(`PUBLIC CONTACT SUGGESTIONS — ${s.business_name}\n\nEmails:\n${emails}\n\nPhones:\n${phones}\n\nAddresses:\n${addresses}\n\nWebsite domains:\n${sites}\n\nContact persons (PhilGEPS):\n${people}\n\nSources:\n${sources}\n\nRetrieved: ${new Date(found.retrieved_at).toLocaleString()}\n\nThese are UNVERIFIED suggestions. Click OK to review them in the supplier editor. Nothing is saved automatically.`);
    if(accept){await editSupplier(id); if(!s.email && found.candidates.emails[0])$('semail').value=found.candidates.emails[0]; if(!s.phone && found.candidates.phones[0])$('sphone').value=found.candidates.phones[0]; if(!s.address && found.candidates.addresses?.[0])$('saddress').value=found.candidates.addresses[0]; if(!s.website && found.candidates.websites[0])$('swebsite').value=found.candidates.websites[0]; if(!s.contact_person && found.candidates.contact_people?.[0])$('scontact').value=found.candidates.contact_people[0]; if(found.sources?.[0]?.url || found.results?.[0]?.url)$('ssource').value=(found.sources?.[0]?.url||found.results?.[0]?.url); $('sstatus').value='Unverified'; $('snotes').value=(s.notes||'')+`\nPublic contact search retrieved ${found.retrieved_at}. Candidates require manual confirmation.\n${sources}`;}
  } catch(e) { alert(e.message); }
};

window.editSupplier = async function(id) {try {const s=await api('/api/suppliers/'+encodeURIComponent(id));editingSupplierId=id;const fields={sname:'business_name',scategory:'business_category',semail:'email',sphone:'phone',saddress:'address',swebsite:'website',scontact:'contact_person',ssource:'contact_source_url',snotes:'notes',sstatus:'verification_status',sdate:'verification_date',sverifier:'verified_by',smethod:'verification_method',sreference:'verification_reference'};for(const [el,key] of Object.entries(fields))$(el).value=s[key]|| (key==='verification_status'?'Unverified':'');$('saveSupplier').textContent='Update supplier';$('cancelEdit').classList.remove('hidden');$('editMode').textContent='Editing '+s.business_name;window.scrollTo({top:document.querySelector('#pool').offsetTop,behavior:'smooth'});}catch(e){alert('Could not load supplier: '+e.message);}};

window.deleteSupplier = async function(id) {
  if (!confirm('Are you sure you want to delete this supplier?')) return;

  try {
    await api('/api/suppliers/' + encodeURIComponent(id), {
      method: 'DELETE'
    });

    alert('Supplier deleted successfully.');
    loadPool();
  } catch(e) {
    alert('Delete failed: ' + e.message);
  }
};

window.viewSupplierProfile=async function(id){try{const p=await api('/api/suppliers/'+encodeURIComponent(id)+'/profile');const lines=p.awards.map(a=>`<article class="price-card"><b>${esc(a.project_title||'Untitled award')}</b><div>${esc(a.procuring_entity||'Agency not stated')}</div><div class="meta">${esc(a.award_date||'Date not stated')} · ${money(a.contract_amount)} · <a href="${safeUrl(a.source_url)}" target="_blank">Official source ↗</a></div></article>`).join('');alert(`${p.supplier.business_name}\nRecorded awards: ${p.award_count}\nTotal recorded contract value: ${money(p.total_contract_value)}\nAgencies: ${p.agencies.join(', ')||'Not recorded'}`);if(lines){const w=window.open('','_blank');if(w){w.document.write('<title>Supplier award history</title><h1>'+esc(p.supplier.business_name)+'</h1><p>Recorded awards: '+p.award_count+' | Total value: '+money(p.total_contract_value)+'</p>'+lines);w.document.close();}}}catch(e){alert(e.message);}};
$('refreshPool').onclick=loadPool;
$('savePrice').onclick=async()=>{const body={item_name:$('pitem').value,specifications:$('pspec').value,unit:$('punit').value,unit_price:$('pprice').value,price_type:$('ptype').value,source_name:$('psource').value,source_url:$('purl').value,observed_at:$('pdate').value};try{await api('/api/prices',{method:'POST',body:JSON.stringify(body)});alert('Price reference saved.');loadPrices();}catch(e){alert(e.message);}};
$('loadPrices').onclick=loadPrices;
async function loadPrices(){try{const r=await api('/api/prices?q='+encodeURIComponent($('priceQuery').value));$('priceResults').innerHTML=(r.summary?`<div class="metric"><span>Records: <b>${r.summary.count}</b></span><span>Lowest: <b>${money(r.summary.low)}</b></span><span>Median: <b>${money(r.summary.median)}</b></span><span>Highest: <b>${money(r.summary.high)}</b></span></div>`:'<div class="empty">No saved comparable prices yet.</div>')+(r.records||[]).map(p=>`<article class="price-card"><b>${esc(p.item_name)}</b> — <span class="amount">${money(p.unit_price)}</span> / ${esc(p.unit||'unit')}<div class="meta">${esc(p.specifications||'')} · ${esc(p.price_type)} · ${esc(p.source_name||'Source not stated')} · ${p.observed_at||''}</div>${p.source_url?`<a target="_blank" href="${safeUrl(p.source_url)}">Evidence source ↗</a>`:''}</article>`).join('')+`<p class="notice">${r.note}</p>`;}catch(e){$('priceResults').innerHTML=`<p class="notice">${esc(e.message)}</p>`;}}
function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function safeUrl(u){try{const x=new URL(u);return ['http:','https:'].includes(x.protocol)?x.href:'#';}catch{return '#';}}
$('pdate').value=new Date().toISOString().slice(0,10);

loadDashboard();
