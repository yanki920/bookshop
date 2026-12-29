'use strict';
let orderWorkers=[];
const productViews={orders:'book',bags:'bag',stamps:'stamp',plates:'plate'};
function orderView(order){return Object.keys(productViews).find(v=>productViews[v]===(order.productType||'book'))||'orders';}
function listOrders(){const type=productViews[view];return type?orders.filter(o=>(o.productType||'book')===type):orders;}
function listSuppliers(){const type=productViews[view];return [...new Set([...supplierCatalog.filter(s=>!type||s.productTypes.includes(type)).map(s=>s.name),...listOrders().map(o=>o.supplier).filter(Boolean)])];}
function bookTextDirection(root){if(!root)return;root.querySelectorAll('input,textarea').forEach(input=>{input.dir=['tel','email','number','date','time'].includes(input.type)||['phone','email','isbn','depositAmount'].includes(input.name)?'ltr':'auto';});root.querySelectorAll('.order-link strong,.customer-name,h2').forEach(node=>node.dir='auto');}
function bookPageDirection(){document.body.dir='ltr';document.body.classList.remove('book-rtl');}
function supplierNames(){return [...new Set(supplierCatalog.map(s=>s.name))];}
function paymentText(order){return order.payment==='Deposit'?(Number(order.depositAmount)>0?'Deposit paid · '+new Intl.NumberFormat('en-BE',{style:'currency',currency:'EUR'}).format(order.depositAmount):'Deposit paid · amount not recorded'):order.payment==='Paid'?'Paid in full':'Not paid';}
function paymentBox(order){return `<fieldset class="payment-box wide"><legend>Payment</legend><div class="payment-options">${[['Unpaid','Not paid'],['Deposit','Deposit paid'],['Paid','Paid in full']].map(([value,label])=>`<label><input type="radio" name="payment" value="${value}" ${order.payment===value?'checked':''}> ${label}</label>`).join('')}</div><label class="deposit-field" ${order.payment==='Deposit'?'':'hidden'}>Deposit amount (€)<input name="depositAmount" type="number" step="0.01" min="0.01" max="1000000" value="${Number(order.depositAmount)>0?order.depositAmount:''}"></label></fieldset>`;}
function bindPaymentBox(form){bindCombinedDeadline(form);const refresh=()=>{const field=form.querySelector('.deposit-field'),input=field?.querySelector('input');if(!field)return;const deposit=form.querySelector('[name=payment]:checked')?.value==='Deposit';field.hidden=!deposit;input.required=deposit;input.disabled=!deposit;};form.querySelectorAll('[name=payment]').forEach(input=>input.addEventListener('change',refresh));refresh();}
function customFields(type,values={}){return (CustomOrders.specs[type]||[]).map(([key,label])=>`<label class="${key==='inscription'&&type!=='bag'?'wide':''}">${esc(label)}${key==='fontNumber'?' (optional)':''}${key==='bagType'?`<select name="custom_${key}" required>${['BMX','TXL','TBXL'].map(v=>`<option ${values[key]===v?'selected':''}>${v}</option>`).join('')}</select>`:key==='inscription'&&type!=='bag'?`<textarea name="custom_${key}" required maxlength="500" rows="3">${esc(values[key]||'')}</textarea>`:`<input name="custom_${key}" value="${esc(values[key]||'')}" ${key==='fontNumber'?'':'required'} maxlength="500">`}</label>`).join('');}


function readCustomForm(form,data){const type=data.productType||form.querySelector('[name=productType]')?.value||'book';data.productType=type;data.custom=Object.fromEntries((CustomOrders.specs[type]||[]).map(([key])=>[key,new FormData(form).get('custom_'+key)]));Object.assign(data,CustomOrders.normalize(data));}
function customEditFields(o){if(!o.productType||o.productType==='book')return `<label>Customer needs it by<input type="date" name="neededBy" value="${esc(o.neededBy||'')}"></label><label>Customer needs it by — Jewish date<input name="neededByJewish" dir="auto" maxlength="120" value="${esc(o.neededByJewish||'')}"></label>`;return `<input type="hidden" name="productType" value="${esc(o.productType)}"><label>Customer needs it by<input type="date" name="neededBy" value="${esc(o.neededBy)}" ${o.productType==='bag'?'required':''}></label>${customFields(o.productType,o.custom)}`;}
function customSummary(o){const product=CustomOrders.details(o),info=[...(o.productType==='bag'?[['Customer price',bagPriceText(o)]]:[]),['Phone number',o.phone],['Shop location',o.location],['Responsible employee',o.owner]];if(o.neededByJewish)info.push(['Customer needs it by — Jewish date',o.neededByJewish]);if(o.productType==='bag')info.push(['Customer needs it by',date(o.neededBy)]);if(o.productType!=='plate')info.push(['Payment',paymentText(o)],['Notes',o.notes||'—']);const group=rows=>'<div class="detail-summary">'+rows.map(([key,value])=>`<div><small>${esc(key)}</small><strong dir="auto">${esc(value)}</strong></div>`).join('')+'</div>';return `<section class="card custom-specs"><h3>${esc(CustomOrders.types[o.productType])}</h3>${group(product)}<h3>Customer information</h3>${group(info)}<p>Supplier: ${esc(o.supplier)} · Linked task assigned to ${esc(o.owner)}.</p>${o.productType!=='plate'?`<p>Confirmation: ${o.confirmedAt?timestamp(o.confirmedAt):'Awaiting supplier'} · Ready at supplier: ${o.supplierReadyAt?timestamp(o.supplierReadyAt):'Not yet recorded'}</p>`:''}</section>`;}

function customDraft(o){prepareCustomDraft(o);}
function openSupplierExport(){const productType=view==='orders'&&deskCategory==='all'?null:productViews[view],source=productType?listOrders():orders;let dialog=$('#supplier-export-dialog');if(!dialog){dialog=document.createElement('dialog');dialog.id='supplier-export-dialog';document.body.append(dialog);}dialog.innerHTML=`<div class="modal-heading"><h2>Supplier Excel order list</h2><button type="button" class="close" aria-label="Close">×</button></div><form id="supplier-export-form"><div class="form-body"><label class="field-label">Supplier<select name="supplier" required><option value="">Choose supplier</option>${listSuppliers().map(n=>`<option>${esc(n)}</option>`).join('')}</select></label><label class="review-checkbox"><input type="checkbox" name="today"> Only requests entered today</label><p>Includes unplaced orders only. Leave today unchecked to include the backlog. Exporting does not mark orders placed or email the supplier. Customer phone numbers, deadlines and payment details are excluded.</p><div id="supplier-export-preview"></div></div><div class="modal-footer"><button class="primary">Download Excel (.xlsx)</button></div></form>`;dialog.querySelector('.close').onclick=()=>dialog.close();const form=$('#supplier-export-form');const selectedRows=()=>source.filter(o=>o.status==='new'&&o.supplier===form.querySelector('[name=supplier]').value&&(!form.querySelector('[name=today]').checked||CustomOrders.shopDay(o.createdAt)===CustomOrders.shopDay(new Date())));form.onchange=()=>{const rows=selectedRows();$('#supplier-export-preview').innerHTML='<h3>'+rows.length+' orders to place</h3>'+rows.map(o=>`<p>${esc(o.reference)} · ${esc(o.book)} · ${o.quantity}</p>`).join('');};form.onsubmit=e=>{e.preventDefault();const supplier=form.querySelector('[name=supplier]').value,result=SupplierExcel.exportOrders(source,supplier,{todayOnly:form.querySelector('[name=today]').checked});if(!result.count)return toast('No unplaced orders match this supplier and date.');const url=URL.createObjectURL(new Blob([result.data],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})),a=document.createElement('a');a.href=url;a.download=supplier.replace(/[^a-z0-9_-]/gi,'-')+'-orders-'+CustomOrders.shopDay(new Date())+'.xlsx';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};attachSupplierAdders(dialog);dialog.showModal();}


function openCustomSheet(type,existing=null){let dialog=$('#custom-order-dialog');if(!dialog){dialog=document.createElement('dialog');dialog.id='custom-order-dialog';document.body.append(dialog);}const editing=!!existing,pay=existing||{payment:'Unpaid',depositAmount:0};dialog.dir='ltr';dialog.innerHTML=`<div class="modal-heading"><h2>${editing?'Edit':'New'} ${esc(CustomOrders.types[type].toLowerCase())}</h2><button type="button" class="close" aria-label="Close">×</button></div><form id="custom-sheet-form"><div class="form-body"><p class="supplier-banner">${esc(existing?.supplier||CustomOrders.suppliers[type])} · ${esc(contactAddress(existing||{productType:type})||"Check supplier email")}</p><div class="section-title">01 <span>${esc(type==='bag'?'Bag details':type==='stamp'?'Stamp details':'Door plate details')}</span></div><div class="form-grid">${customFields(type,existing?.custom)}</div><div class="section-title">02 <span>Customer information</span></div><div class="form-grid"><label>Phone number<input name="phone" type="tel" dir="ltr" value="${esc(existing?.phone||'')}" required></label><label>Shop location${pickupSelect(existing?.location||'')}</label><label>Responsible employee<select name="owner" required><option value="">Choose employee</option>${orderWorkers.map(w=>`<option value="${esc(w.name)}" ${existing?.owner===w.name||existing?.owner===w.id||(!editing&&authUser?.name===w.name)?'selected':''}>${esc(w.name)}</option>`).join('')}</select></label>${type==='bag'?`<label>Customer price (€) · optional for now<input type="number" name="customerPrice" min="0" max="1000000" step="0.01" dir="ltr" value="${existing?.custom?.customerPrice??''}" placeholder="Set the price later"></label><label>Customer needs it by<input type="date" name="neededBy" value="${esc(existing?.neededBy||'')}" required></label><label>Customer needs it by — Jewish date<input name="neededByJewish" dir="auto" maxlength="120" value="${esc(existing?.neededByJewish||'')}"></label>`:''}${type!=='plate'?paymentBox(pay)+`<label class="wide">Notes<textarea name="notes" dir="auto">${esc(existing?.notes||'')}</textarea></label>`:''}</div><p id="custom-sheet-error" class="error" role="alert"></p></div><div class="modal-footer"><button type="button" class="secondary" id="cancel-custom-sheet">Cancel</button><button class="primary" type="submit">${editing?'Save changes':'Create order'}</button></div></form>`;dialog.querySelector('.close').onclick=$('#cancel-custom-sheet').onclick=()=>dialog.close();const form=$('#custom-sheet-form');bindPaymentBox(form);form.querySelectorAll('[name^=custom_]').forEach(input=>input.dir=input.name==='custom_inscription'?'auto':'ltr');form.onsubmit=async e=>{e.preventDefault();const f=new FormData(form),button=form.querySelector('[type=submit]');button.disabled=true;try{const custom={...(existing?.custom||{})};for(const [key] of CustomOrders.specs[type])custom[key]=f.get('custom_'+key);if(type==='bag')custom.customerPrice=f.get('customerPrice');const input={kind:existing?.kind||'Customer',customer:existing?.customer||'',book:existing?.book||'',quantity:existing?.quantity||1,channel:existing?.channel||'None',email:existing?.email||'',isbn:existing?.isbn||'',supplier:existing?.supplier||CustomOrders.suppliers[type],phone:f.get('phone'),owner:f.get('owner'),location:f.get('location'),neededBy:type==='bag'?f.get('neededBy'):existing?.neededBy||'',neededByJewish:type==='bag'?f.get('neededByJewish'):existing?.neededByJewish||'',productType:type,custom,payment:type==='plate'?existing?.payment||'Unpaid':f.get('payment'),depositAmount:type==='plate'?Number(existing?.depositAmount||0):Number(f.get('depositAmount')||(f.get('payment')==='Paid'?existing?.depositAmount:0)||0),notes:type==='plate'?existing?.notes||'':f.get('notes')};Object.assign(input,CustomOrders.normalize(input),CustomOrders.normalizePayment(input));const order=await api(editing?'/api/orders/'+existing.id:'/api/orders',editing?{...input,action:'edit',version:existing.version}:input);await load();await go(orderView(order));dialog.close();showDetail(order.id);toast(editing?'Order and worker task updated':'Order saved and worker task created');}catch(err){$('#custom-sheet-error').textContent=err.message;}finally{if(button.isConnected)button.disabled=false;}};dialog.showModal();}

function bagPriceText(o){return o.custom?.customerPrice==null?'Price not set':'€'+Number(o.custom.customerPrice).toFixed(2);}
function setBagPrice(o){$('#detail-work').innerHTML=`<form id="bag-price-form" class="card"><h3>Customer price</h3><label class="field-label">Price to charge (€)<input type="number" name="customerPrice" min="0" max="1000000" step="0.01" required dir="ltr" value="${o.custom?.customerPrice??''}" placeholder="Enter the calculated price"></label><p>Visible to shop staff. This price is not included in the supplier email.</p><button class="primary">Save customer price</button><p class="error" role="alert"></p></form>`;$('#bag-price-form').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);try{const custom={...o.custom,customerPrice:f.get('customerPrice')};CustomOrders.normalize({...o,custom});await update(o,'price',{customerPrice:custom.customerPrice});}catch(err){e.target.querySelector('.error').textContent=err.message;}};$('#bag-price-form input').focus();}

function bindCombinedDeadline(form){
 const dateInput=form?.querySelector('[name=neededBy]'),jewish=form?.querySelector('[name=neededByJewish]');if(!dateInput||!jewish||dateInput.dataset.combinedDeadline)return;dateInput.dataset.combinedDeadline='true';const holder=dateInput.closest('label'),oldLabel=jewish.closest('label');jewish.type='hidden';holder.append(jewish);if(oldLabel&&oldLabel!==holder)oldLabel.remove();const preview=document.createElement('span');preview.className='deadline-jewish-preview';preview.dir='rtl';preview.lang='he';preview.setAttribute('aria-live','polite');holder.append(preview);
 const paint=changed=>{const derived=CustomOrders.hebrewDeadline(dateInput.value);if(changed)jewish.value=derived;preview.textContent=dateInput.value?(jewish.value||derived):'';preview.hidden=!preview.textContent;};dateInput.addEventListener('input',()=>paint(true));dateInput.addEventListener('change',()=>paint(true));form.addEventListener('reset',()=>queueMicrotask(()=>paint(true)));paint(false);
}


// Custom work is a supplier stage on the same order. Stock receipt stays a separate step.
const workTypes=['stamp','plate','bag'];
const workNames={stamp:'Stamps',plate:'Door plates',bag:'Tefillin bags'};
const workView={stamp:'stamps',plate:'plates',bag:'bags'};
let mailReminders={rows:[],review:[]},remindersLoaded=false,reminderProblem=false,reminderTimestamp=0;
function supplierStep(o){return CustomOrders.nextStep(o);}
function shortDue(step){
  if(!step)return '';
  const today=CustomOrders.shopDay(new Date());
  if(step.due===today)return 'Today';
  return (step.due<today?'Overdue · ':'Due ')+date(step.due+'T12:00:00Z');
}
function contactAddress(o){
  const type=o.productType;
  const registered=supplierCatalog.find(s=>s.name.toLowerCase()===String(o.supplier||'').toLowerCase())?.email;
  const address=CustomOrders.supplierEmails[type];
  if(registered&&registered.toLowerCase()!==address)return '';
  const names={bag:['mefoar','mefoarjudaica'],stamp:['fego','fstassen','fegofstassen','fstassenfego'],plate:['chaimbsilberman','chaimsilberman','chaimbzilberman','chaimzilberman','silberman','zilberman']};
  const normalized=String(o.supplier||'').toLowerCase().replace(/[\s.'’_-]/g,'');
  return !normalized||registered||o.supplier===address||names[type]?.includes(normalized)?address:'';
}
function gmailOrderLink(m,label){
  if(!m?.mailbox||!/^[a-zA-Z0-9_-]{6,100}$/.test(m.threadId||''))return '';
  const href='https://mail.google.com/mail/u/?authuser='+encodeURIComponent(m.mailbox)+'#all/'+encodeURIComponent(m.threadId);
  return `<a class="secondary mail-open" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(label)} ↗</a>`;
}
function customStagePanel(o){
  const step=supplierStep(o);if(!step)return '';
  const isProof=step.key==='approval',sent=step.key==='order',evidence=o.customMail;
  const history=[...(o.history||[])].reverse().find(h=>h.transport);
  const quick=[];
  if(o.status==='ordered'&&!o.supplierReadyAt){
    if(o.productType==='stamp'||o.productType==='bag'){
      if(isProof)quick.push(['proof-approved','I already approved by email']);
      else {
        if(o.productType==='bag'&&!o.confirmedAt&&!o.approvedAt)quick.push(['supplier-confirmed','Record confirmation']);
        quick.push(['proof-received',o.proofAt?'New proof received':'Record proof']);
      }
    }
    quick.push(['supplier-ready','Ready at supplier']);
  }
  const address=contactAddress(o);
  return `<div class="supplier-step work-${step.level}" data-actions>
    <div><strong>${esc(step.task)}</strong><b>${esc(shortDue(step))}</b></div>
    <p>${esc(step.text)}</p>
    ${evidence?.at?`<small>Last matched email · ${esc(timestamp(evidence.at))}${evidence.supplierReference?' · Ref '+esc(evidence.supplierReference):''}</small>`:''}
    ${history?`<p class="transport-note" dir="auto">${esc(history.text)}</p>`:''}
    <div class="supplier-buttons">
      ${gmailOrderLink(evidence,isProof?'Open proof in Gmail':'Open email in Gmail')}
      ${sent?'<button type="button" class="primary" id="draft-email">Prepare supplier email</button>':''}
      ${quick.map(([action,label])=>`<button class="secondary" type="button" data-custom-action="${action}">${label}</button>`).join('')}
      ${o.supplierReadyAt||o.status==='dispatched'?`<button type="button" class="secondary" id="transport-details">${o.status==='dispatched'?'Update transport':'Record pickup or dispatch'}</button>`:''}
    </div>
    ${isProof?'<p>Review the latest proof and reply in Gmail. Recording an approval here sends nothing.</p>':''}
    ${address?`<small>${esc(address)}</small>`:'<small>Check the supplier address before ordering.</small>'}
  </div>`;
}
function transportForm(o){
  $('#detail-work').innerHTML=`<form id="transport-form" class="card"><h3>${o.status==='dispatched'?'Transport update':'Leaving the supplier'}</h3>
    <label class="field-label">Who is bringing it, tracking number or expected date
      <input required maxlength="500" class="note-input" name="transport" placeholder="Courier, staff member or tracking reference" dir="auto"></label>
    <p>Only record dispatch once the item is on its way. Mark In the shop when it arrives.</p>
    <button class="primary">${o.status==='dispatched'?'Save transport note':'Save and mark on the way'}</button></form>`;
  $('#transport-form').onsubmit=async e=>{e.preventDefault();const b=e.target.querySelector('button');b.disabled=true;
    if(!await update(o,'transport',{transport:new FormData(e.target).get('transport')}))b.disabled=false;};
}
function prepareCustomDraft(o){
  const subject=o.reference+' · '+CustomOrders.types[o.productType],address=contactAddress(o);
  const body=['Hello,','','Please make the following order:',o.reference,CustomOrders.supplierText(o),'Quantity: '+o.quantity,'',
    o.productType==='stamp'?'Please send a proof for approval before making the stamp.':o.productType==='bag'?'Please confirm the order and let us know when it is ready to ship.':'Please let us know when it can be picked up.',
    '','Thank you,','Tiferes Judaica'].join('\n');
  $('#detail-work').innerHTML=`<section class="card"><h3>Supplier email</h3>
    <p>Keep the TF number so the replies match this order. No email is sent here.</p>
    <label class="field-label">To<input type="email" class="note-input" id="custom-draft-to" value="${esc(address)}" placeholder="Check the supplier email"></label>
    <label class="field-label">Subject<input id="custom-draft-subject" class="note-input" value="${esc(subject)}"></label>
    <label class="field-label">Message<textarea id="custom-draft-body" class="note-input" dir="auto" rows="10">${esc(body)}</textarea></label>
    <div class="supplier-buttons"><button class="primary" id="open-custom-draft">Open in Gmail ↗</button>
    <button class="secondary" id="copy-custom-draft">Copy text</button></div>
    <small>Send it yourself from a connected shop mailbox. The next mail check records the order.</small><p id="custom-draft-alert" role="alert"></p></section>`;
  $('#open-custom-draft').onclick=()=>{
    const to=$('#custom-draft-to');
    if(!to.value||!to.checkValidity()){$('#custom-draft-alert').textContent='Check the recipient address.';to.focus();return;}
    const params=new URLSearchParams({view:'cm',fs:'1',to:to.value,su:$('#custom-draft-subject').value,body:$('#custom-draft-body').value});
    window.open('https://mail.google.com/mail/?'+params.toString(),'_blank','noopener,noreferrer');
  };
  $('#copy-custom-draft').onclick=async()=>{
    try{await navigator.clipboard.writeText($('#custom-draft-subject').value+'\n\n'+$('#custom-draft-body').value);$('#custom-draft-alert').textContent='Copied. No email sent.';}
    catch{$('#custom-draft-alert').textContent='Select the text to copy it.';}
  };
}
function workTotals(rows){
  const items=rows.map(o=>({o,step:supplierStep(o)})).filter(x=>x.step);
  return {items,due:items.filter(x=>x.step.level!=='normal'),red:items.filter(x=>x.step.level==='red'),
    ready:items.filter(x=>['pickup','transport'].includes(x.step.key)),proofs:items.filter(x=>x.step.key==='approval')};
}
function workSummary(){
  const {due,red,ready,proofs}=workTotals(orders),unknown=workTotals(mailReminders.rows);
  const total=due.length+unknown.due.length,overdue=red.length+unknown.red.length;
  const picks=ready.filter(x=>x.o.productType==='stamp').length;
  const text=[proofs.length?proofs.length+' proofs to review':'',picks?picks+' ready at FEGO':'',
    ready.length>picks?(ready.length-picks)+' awaiting pickup or shipping':'',
    unknown.due.length?unknown.due.length+' unlinked email reminders':'',
    overdue?overdue+' overdue':''].filter(Boolean).join(' · ');
  return `<button type="button" class="work-summary ${overdue?'work-red':total?'work-orange':''}" data-custom-desk>
    <span><b>Custom orders</b><small>${esc(text||'Stamps, door plates and tefillin bags')}</small></span>
    <strong>${total?total+' due · ':''}View tasks ›</strong></button>`;
}
function workDate(o){return o.supplierReadyAt||o.approvedAt||o.proofAt||o.confirmedAt||o.orderedAt||o.createdAt;}
function customMailState(){
  if(!hostedStorage)return '';
  let note='';
  if(reminderProblem)note='Could not load supplier reminders. Check the connection.';
  else if(!remindersLoaded)note='Loading mail check…';
  else if(!mailReminders.checkedAt)note='Waiting for the first automatic Gmail check.';
  else if(!mailReminders.mailboxes)note='No active mailboxes. Sign in as Shop owner and reconnect Gmail.';
  else if(mailReminders.errors)note='Mail check '+timestamp(mailReminders.checkedAt)+' · '+mailReminders.errors+' of '+mailReminders.mailboxes+' need a retry. '+(mailReminders.issues||[]).map(i=>i.account+' · '+i.action).join(' / ')+' · Retrying every 3 minutes.';
  else if(mailReminders.pending)note='The mail scan is still in progress. It will resume within 3 minutes.';
  else if(mailReminders.readOnly&&!mailReminders.verifiedAt)note='Waiting for all mailboxes to complete the read-only check.';
  else if(mailReminders.readOnly)note='Read-only Gmail check passed '+timestamp(mailReminders.verifiedAt)+' · '+mailReminders.mailboxes+' mailboxes. No orders or tasks changed.';
  else note='Gmail checked '+timestamp(mailReminders.lastSuccessAt||mailReminders.checkedAt)+' · '+mailReminders.mailboxes+' mailboxes';
  if(!reminderProblem&&remindersLoaded&&mailReminders.checks?.length){
    const labels={info:'Info',books:'Books',yossi:'Yossi',tiferesjudaica:'Gmail'};
    note+=' · '+mailReminders.checks.map(c=>(labels[c.account]||c.account)+' '+(c.stage==='ok'?
      (c.listed?c.listed+' match'+(c.listed===1?'':'es'):'OK (no matches)'):c.stage)).join(' · ')+'.';
  }
  const reconnect=mailReminders.paused||mailReminders.issues?.some(i=>i.action==='Reconnect Gmail');
  if(mailReminders.paused&&mailReminders.mailboxes)note+=' · '+mailReminders.paused+' need reconnection.';
  return `<p class="work-check">${esc(note)} ${reconnect?'<button class="text-button" id="custom-mailboxes">Shop mailboxes ↗</button> ':''}Mail is checked every 15 minutes. Messages are never sent automatically.</p>`;
}
function workCompare(a,b){return a.step.due.localeCompare(b.step.due)||String(workDate(a.o)).localeCompare(String(workDate(b.o)));}
function renderCustomDesk(){
  const {items,red}=workTotals(orders),unlinked=workTotals(mailReminders.rows).items;
  const today=CustomOrders.shopDay(new Date());
  const future=items.filter(x=>x.step.due>today);
  const rows=items.filter(x=>x.step.due<=today);
  const rowHTML=({o,step},mail=false)=>{
    const key=step.key,detail=mail?[o.supplierReference?'Ref '+o.supplierReference:'',o.itemCode,'Email '+timestamp(o.at)].filter(Boolean).join(' · '):[o.reference,o.owner,o.location].filter(Boolean).join(' · ');
    return `<article class="work-item work-${step.level}">
      <div><b>${esc(step.task)}</b><small dir="auto">${mail?esc(workNames[o.productType]):esc(o.book)}</small>
      <small>${esc(detail)}</small><p>${esc(step.text)}</p></div>
      <span class="work-due">${esc(shortDue(step))}</span>
      <div class="supplier-buttons">${mail?gmailOrderLink(o,key==='approval'?'Review proof':'Open email')+
        (mailReminders.manager?`<button type="button" class="order-delete-link" data-dismiss-mail="${esc(o.id)}">Clear reminder</button>`:'<small>Owner sign-in for email</small>'):
        `<button type="button" class="secondary" data-open="${esc(o.id)}">${key==='approval'?'Review proof':'Open order'} ›</button>`}</div>
    </article>`;
  };
  const section=(title,list,mail=false)=>`<section class="work-section"><h2>${esc(title)} <small>${list.length}</small></h2>
    ${mail?'<p>These emails have no unique order match. Verify the latest message before acting. A pickup notice does not confirm that the item is still waiting.</p>':''}
    ${list.sort(workCompare).map(x=>rowHTML(x,mail)).join('')||'<p>Nothing due for linked orders.</p>'}</section>`;
  $('#content').innerHTML=`<div class="supplier-grid">${workTypes.map(type=>{
    const list=items.filter(x=>x.o.productType===type);
    const pick=list.filter(x=>['pickup','transport'].includes(x.step.key)).length;
    const review=list.filter(x=>x.step.key==='approval').length;
    const extra=unlinked.filter(x=>x.o.productType===type);
    const notices=extra.filter(x=>['pickup','transport'].includes(x.step.key)).length;
    const proofs=extra.filter(x=>x.step.key==='approval').length;
    const checks=[notices?notices+(type==='stamp'?' pickup':' ready'):'',proofs?proofs+' proof':'',
      extra.length>notices+proofs?(extra.length-notices-proofs)+' other':''].filter(Boolean);
    return `<section class="supplier-tile"><h2>${workNames[type]}</h2><small>${esc(CustomOrders.suppliers[type])} · ${esc(CustomOrders.supplierEmails[type])}</small>
      <p>${type==='stamp'?review+' to approve · '+pick+' ready for pickup':type==='plate'?'Check after 2 days · '+pick+' ready':pick+' ready to ship · '+list.filter(x=>x.step.key==='track').length+' on the way'}</p>
      ${extra.length?`<small>Unlinked emails to check · ${esc(checks.join(' · '))}</small>`:''}
      <div><button class="text-button" data-show-type="${type}">${list.length} open ›</button><button class="secondary" data-new-type="${type}">＋ New ${type==='bag'?'bag':type==='stamp'?'stamp':'plate'}</button></div></section>`;
  }).join('')}</div>
  ${customMailState()}
  ${section('Due now',rows)}
  ${unlinked.length?section('Check unlinked emails',unlinked,true):''}
  ${(mailReminders.review||[]).length?`<p class="work-check">Conflicting references · check ${esc([...new Set(mailReminders.review.flatMap(r=>r.references||[]))].join(', ')||'supplier correspondence')} in Gmail.</p>`:''}
  ${future.length?section('Coming up',future):''}`;
  const reconnect=$('#custom-mailboxes');
  if(reconnect)reconnect.onclick=async()=>{
    if(!authUser&&!await ensureSignedIn())return;
    if(authUser?.role!=='manager')return toast('Sign in as Shop owner to manage Gmail.');
    await go('inbox');await refreshMailboxes();
  };
  bindOpen();
  document.querySelectorAll('[data-new-type]').forEach(b=>b.onclick=()=>openCustomSheet(b.dataset.newType));
  document.querySelectorAll('[data-show-type]').forEach(b=>b.onclick=()=>go(workView[b.dataset.showType]));
  document.querySelectorAll('[data-dismiss-mail]').forEach(b=>b.onclick=async()=>{
    const row=mailReminders.rows.find(r=>r.id===b.dataset.dismissMail);
    if(!row||!confirm('Remove this '+CustomOrders.suppliers[row.productType]+' reminder from the shop? Gmail and order statuses will stay unchanged.'))return;
    b.disabled=true;
    try{await api('/api/auth/custom-followups',{id:row.id,at:row.at});
      mailReminders.rows=mailReminders.rows.filter(r=>r.id!==row.id);if(view==='custom')renderCustomDesk();}
    catch(error){b.disabled=false;toast(error.message);}
  });
  loadReminders();
}
let reminderRequest=null;
async function loadReminders(){
  if(!hostedStorage||reminderRequest||Date.now()-reminderTimestamp<45000)return;
  const actor=authUser?.id;
  reminderTimestamp=Date.now();
  reminderRequest=api('/api/auth/custom-followups');
  try{
    const state=await reminderRequest;if(actor!==authUser?.id)return;
    mailReminders=state;remindersLoaded=true;reminderProblem=false;
  }catch{reminderProblem=true;}
  finally{reminderRequest=null;}
  if(view==='custom')renderCustomDesk();
  else if(view==='home'&&$('[data-custom-desk]')){
    $('[data-custom-desk]').outerHTML=workSummary();
    $('[data-custom-desk]').onclick=()=>go('custom');
  }
}
