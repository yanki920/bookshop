'use strict';
// A single order can contain multiple independently fulfilled books. Older records are singletons.
function orderKey(o){return o.groupId || o.id;}
function groupReference(o){return o.groupReference || o.reference;}
function orderGroups(rows) {
  const groups=new Map();
  for (const row of rows) {
    const key=orderKey(row);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(row);
  }
  return [...groups.values()].map(lines=>lines.sort((a,b)=>(a.lineNumber||1)-(b.lineNumber||1)));
}
function siblingsOf(o){return orderGroups(orders.filter(row=>orderKey(row)===orderKey(o)))[0]||[o];}
function isBook(o){return (o.productType||'book')==='book';}
function isAutomatic(o){return isBook(o)&&o.kind==='Customer'&&/^(lehmans|lehmanns)$/i.test(o.supplier?.trim());}
function queueLabel(o){
  const step=supplierStep(o);if(step)return step.label;
  if(o.kind==='Stock'&&o.status==='collected')return 'Shelved';
  if(o.status==='partial')return `${o.received} of ${o.quantity} received`;
  return labels[o.status]||o.status;
}
function invoiceIssue(o){return DeliveryChain.invoiceWarning?.(o)||'';}
function statusExplanation(o){
  if(invoiceIssue(o))return invoiceIssue(o);
  const auto=isAutomatic(o);
  if(o.status==='collected')return o.kind==='Stock'?'Stock put away.':'This book has been collected.'.replace('book',isBook(o)?'book':'item');
  if(o.status==='partial')return `${o.received} of ${o.quantity} received. Check the remaining items with the supplier.`;
  if(o.status==='notified')return 'Customer notified. Record collection when the item is handed over.';
  if(o.status==='received')return o.kind==='Stock'?'Put this item on the shelf.':'Ready for collection. Contact the customer when you choose.';
  if(o.status==='new')return auto?'No matching order confirmation from Lehmanns yet. Check the book code before ordering again.':'No order placed with a supplier yet.';
  if(o.status==='ordered'){
    if(o.supplierReadyAt)return 'Ready at the supplier. Arrange delivery.';
    return (o.orderedAt?'Ordered '+date(o.orderedAt)+'. ':'')+(auto?'No matching dispatch email from Lehmanns yet.':'No dispatch recorded yet.');
  }
  if(o.status==='dispatched')return auto?'Waiting for the delivery email from Lehmanns.':'Dispatched. Check the delivery when it arrives.';
  return '';
}
const shopIcons={
  custom:'M4 20l1-5L17 3l4 4L9 19z M14 6l4 4 M12 20h9',
  home:'M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z',
  orders:'M5 3h14v18H5z M9 7h6 M9 11h6 M9 15h3',
  new:'M4 3h2l2 12h10l2-8H7 M11 19a1 1 0 1 1-2 0 1 1 0 1 1 2 0 M19 19a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
  dispatched:'M2 6h12v11H8m-4 0H2V6 M14 10h4l4 4v3h-2m-4 0h-2 M8 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M20 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  ready:'M3 10l2-6h14l2 6 Q19 14 16 10 Q12 14 8 10 Q5 14 3 10 M5 12v8h14v-8 M10 20v-5h4v5',
  collected:'M3 10a9 9 0 1 1 2 8 M3 4v6h6 M12 7v5l4 2',
  deliveries:'M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M8 4l9 5',
  staff:'M4 6l2 2 4-4 M13 7h7 M4 13l2 2 4-4 M13 14h7 M4 20h16',
  chat:'M4 4h16v13H9l-5 4z M8 9h8 M8 13h5',
  inbox:'M3 5h18v14H3z M3 6l9 7 9-7',
  reports:'M4 3v17h17 M9 15V9 M14 15V5 M19 15v-4',
  accounts:'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M4 21a8 8 0 0 1 16 0',
  tasks:'M12 9v4 M12 17v.1 M12 3L2 21h20z',
  search:'M17 10A7 7 0 1 1 3 10a7 7 0 1 1 14 0 M15 15l6 6',
  menu:'M3 5h18 M3 12h18 M3 19h18'
};
function shopIcon(key){return `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${shopIcons[key]}"/></svg>`;}
const shopQueues={home:'Today',open:'Orders',new:'To order',ordered:'Ordered',dispatched:'On the way',ready:'In the shop',collected:'History',attention:'Follow up'};
const isDesk=()=>view==='home'||!!productViews[view];
function shopNavigation(){
  const person=authUser||{name:'Shop team',role:'shared'},manager=person.role==='manager';
  const current=view==='home'?'home':productViews[view]?(['open','attention','ordered'].includes(tab)?'open':tab):view;
  const link=(key,name,icon=key)=>`<button type="button" data-space="${key}" class="${key===current?'active':''}" ${key===current?'aria-current="page"':''}>${shopIcon(icon)}${esc(name)}${key==='chat'?'<b id="team-unread"></b>':''}</button>`;
  document.body.classList.remove('area-home','menu-visible');
  document.body.dataset.area=areaFor(view);
  $('#nav').innerHTML=link('home','Today')+link('open','Orders','orders')+link('custom','Custom orders')+link('new','To order')+link('dispatched','On the way')+link('ready','In the shop')+link('collected','History')+
    '<div class="nav-section">Shop</div>'+link('deliveries','Deliveries')+link('tasks','Follow-ups')+(manager?link('inbox','Supplier inbox'):'')+link('reports','Reports')+
    '<div class="nav-section">Team</div>'+link('staff','Staff tasks')+link('chat','Messages')+(manager?link('accounts','Workers & PINs'):'');
  document.querySelectorAll('[data-space]').forEach(b=>b.onclick=()=>openShopSpace(b.dataset.space));
  $('.brand').onclick=e=>{e.preventDefault();openShopSpace('home');};
  $('#menu-toggle').onclick=()=>{const on=document.body.classList.toggle('menu-visible');$('#menu-toggle').setAttribute('aria-expanded',String(on));};
  $('#menu-toggle').setAttribute('aria-expanded','false');
  $('#menu-toggle').innerHTML=shopIcon('menu');
  $('#menu-shade').onclick=()=>$('#menu-toggle').click();
  $('.profile').innerHTML=`<span class="avatar">${esc(person.name.slice(0,2).toUpperCase())}</span><div>${esc(person.name)}<small>${manager?'Manager':authUser?'Staff':'Shared workspace'}</small></div>`;
  $('#connections-button').hidden=!manager;
  $('#connections-button').textContent='Settings & connections';
  renderSessionButton();
}
let deskCategory='all',lastShopDay=CustomOrders.shopDay(new Date());
async function openShopSpace(key) {
  document.body.classList.remove('menu-visible');
  if(!Object.hasOwn(shopQueues,key))return go(key);
  const dest=key==='home'?'home':'orders';
  deskCategory='all';query='';supplier='';payment='';selected.clear();
  view=dest;tab=key==='home'?'open':key;
  history.replaceState(null,'','#'+(key==='open'?'orders':key));
  render();
  try{await load();if(view===dest&&!document.querySelector('dialog[open]'))render();}
  catch{toast('Could not refresh orders. Please try again.');}
}
function renderToday(){
  document.body.classList.add('order-workspace');
  shopNavigation();
  $('.notice').hidden=true;$('#stats').hidden=true;
  $('#new-order').hidden=false;$('#new-order').textContent='＋ New order';
  $('#page-title').textContent='Today';$('#breadcrumb').textContent='Today';
  $('#page-description').textContent='';renderOrders();
}
function deskRows(){
  if(view==='home'||view==='orders'&&deskCategory==='all')return orders;
  return listOrders();
}
function deskGroups(rows){
  const groups=tab==='new'&&view!=='home'? [...new Set(rows.map(o=>o.supplier))].flatMap(name=>orderGroups(rows.filter(o=>o.supplier===name))) : orderGroups(rows);
  if(view==='home'&&!query) {
    const priority=o=>alertFor(o)?.level==='red'?-1:alertFor(o)?0:o.status==='received'?1:o.status==='new'?2:3;
    const rank=lines=>Math.min(...lines.map(priority));
    groups.sort((a,b)=>rank(a)-rank(b)||a[0].createdAt.localeCompare(b[0].createdAt));
  }
  if(tab==='new'&&view!=='home')groups.sort((a,b)=>(a[0].supplier||'').localeCompare(b[0].supplier||''));
  return groups;
}
function orderSlices(){
  const today=view==='home',keys=today?['new','dispatched','ready','attention']:['open','new','ordered','dispatched','ready','collected'];
  const base=deskRows();
  return `<div class="${today?'today-cards':'desk-tabs'}">${keys.map(id=>{
    const count=base.filter(o=>inOrderTab(o,id)).length;
    return `<button class="queue-${id}" type="button" data-queue="${id}" ${!today&&tab===id?'aria-current="page"':''}>${today?shopIcon(id==='attention'?'tasks':id):''}<span>${id==='open'?'All open':shopQueues[id]}</span><b>${count}</b></button>`;
  }).join('')}</div>`;
}
function lineRow(o){
  const code=(isBook(o)?[o.erplyCode,o.isbn]:[o.custom?.number1,o.custom?.number2,o.custom?.bagType,o.custom?.styleCode]).filter(Boolean).filter((v,i,a)=>a.indexOf(v)===i).join(' · ');
  const issue=alertFor(o),manual=o.manualStatus?.status===o.status;
  const step=supplierStep(o);
  const below=step?shortDue(step)+' · '+step.task:issue?.task||(manual?'Set by staff':o.lehmanns?.stage==='delivered'?'Delivered · '+date(o.lehmanns.at):o.status==='ordered'?'Awaiting dispatch'+(o.orderedAt?' · '+days(o.orderedAt)+'d':''):o.neededBy?'Needed '+date(o.neededBy):'');
  const button=o.status==='collected'?'View':o.status==='received'&&o.kind==='Customer'?'Contact':o.status==='notified'?'Collection':issue?'Review':'Open';
  return `<div class="desk-line ${step?'work-'+step.level:''}">
    <input type="checkbox" data-select="${esc(o.id)}" aria-label="Select ${esc(o.reference)}" ${selected.has(o.id)?'checked':''}>
    <button class="desk-title" data-open="${esc(o.id)}"><b dir="auto">${esc(o.book)}</b><small>${esc([o.quantity+' ×',code||'No item code',o.supplier||CustomOrders.suppliers[o.productType]||'No supplier'].join('  ·  '))}</small></button>
    <div class="desk-status"><button type="button" class="stage-select stage-${esc(o.status)}" data-change-status="${esc(o.id)}" aria-label="Change status of ${esc(o.reference)}" title="Change status">${esc(queueLabel(o))} <span>⌄</span></button>${below?`<small class="${issue?'attention-text':''}">${esc(below)}</small>`:''}</div>
    <span class="desk-pay ${esc(o.payment)}">${esc(paymentText(o))}</span>
    <button class="desk-open" data-open="${esc(o.id)}" aria-label="Open ${esc(o.reference)}">${button} ›</button>
  </div>`;
}
function deskList(groups){
  if(!groups.length)return `<div class="empty-desk"><h3>${query||supplier||payment?'No matching items':view==='home'?'All caught up':'No items here'}</h3><button type="button" class="secondary" data-reset-list>See all open orders</button></div>`;
  let lastSupplier=null;
  return groups.map(lines=>{
    const o=lines[0],siblings=siblingsOf(o),multiple=siblings.length>1;
    const supplierGroup=tab==='new'&&view!=='home'&&o.supplier!==lastSupplier;
    lastSupplier=o.supplier;
    return (supplierGroup?`<h3 class="desk-supplier" dir="auto">${esc(o.supplier||'No supplier chosen')}</h3>`:'')+`<section class="desk-group">
      <header><button data-open="${esc(o.id)}"><b>${esc(groupReference(o))}</b> <strong dir="auto">${esc(o.customer||'Shop stock')}</strong></button><span dir="ltr">${esc(o.phone)}</span>
      <span>${esc(o.location)}</span>${multiple?`<button class="group-size" data-open="${esc(o.id)}">${lines.length===siblings.length?siblings.length:lines.length+' of '+siblings.length} books</button>`:''}
      <time>${esc(date(o.createdAt))}</time></header>
      ${lines.map(lineRow).join('')}</section>`;
  }).join('');
}
function renderDesk(){
  const today=view==='home',rows=filtered(),groups=deskGroups(rows);
  const category=today?'all':view==='orders'?deskCategory:productViews[view];
  const title=today?'Today':shopQueues[tab]||'Orders';
  $('#page-title').textContent=title;$('#breadcrumb').textContent=title;
  $('#new-order').textContent=category==='all'||category==='book'?'＋ New order':'＋ New '+CustomOrders.types[category].toLowerCase();
  $('#content').innerHTML=orderSlices()+(today?workSummary():'')+`<section class="desk">
    <div class="desk-heading"><h2>${today?(query?'Search results':'Needs attention'):(tab==='collected'?'Completed orders':'Customer orders')}</h2><span>${groups.length} order${groups.length!==1?'s':''} · ${rows.length} item${rows.length!==1?'s':''}</span><span class="unit-hint">Counts above are per item</span></div>
    <div class="desk-tools">
      <label class="desk-search">${shopIcon('search')}<input id="search" type="search" aria-label="Search orders" placeholder="Customer, phone, title, code or TF number" value="${esc(query)}"></label>
      ${today?'':`<select id="desk-category" aria-label="Product type">${[['all','All items'],['book','Books'],['bag','Tefillin bags'],['stamp','Stamps'],['plate','Door plates']].map(([v,n])=>`<option value="${v}" ${v===category?'selected':''}>${n}</option>`).join('')}</select>`}
      <select id="supplier-filter" aria-label="Filter supplier"><option value="">All suppliers</option>${[...new Set([...supplierNames(),...deskRows().map(o=>o.supplier).filter(Boolean)])].sort().map(n=>`<option ${supplier===n?'selected':''}>${esc(n)}</option>`).join('')}</select>
      <select id="payment-filter" aria-label="Filter payment"><option value="">All payments</option>${['Paid','Deposit','Unpaid'].map(n=>`<option ${payment===n?'selected':''}>${n}</option>`).join('')}</select>
      <details class="order-tools"><summary>Tools</summary><div><button class="secondary" id="supplier-excel">Supplier Excel list</button><button class="secondary" data-add-supplier-list>Add supplier</button><button class="secondary" id="export">Backup export</button></div></details>
    </div>
    ${rows.length?`<div class="desk-caption"><label><input type="checkbox" id="select-all" aria-label="Select visible orders" ${rows.every(o=>selected.has(o.id))?'checked':''}> Select all</label>${selected.size?`<button id="print-selected" class="secondary">Print labels (${selected.size})</button>`:'<span>Click a status to change it</span>'}</div>`:''}
    ${deskList(groups)}</section>`;
  bindTable(rows);
  if(today){$('[data-custom-desk]').onclick=()=>go('custom');loadReminders();}
  $('#supplier-excel').onclick=openSupplierExport;
  $('[data-add-supplier-list]').onclick=()=>addSupplierDialog(()=>renderOrders());
  const categoryFilter=$('#desk-category');
  if(categoryFilter)categoryFilter.onchange=()=>{
    deskCategory=categoryFilter.value;
    view=Object.keys(productViews).find(v=>productViews[v]===deskCategory)||'orders';
    selected.clear();history.replaceState(null,'','#'+view);render();
  };
  document.querySelectorAll('[data-queue]').forEach(b=>b.onclick=()=>{
    if(today)return openShopSpace(b.dataset.queue);
    tab=b.dataset.queue;selected.clear();
    history.replaceState(null,'','#'+(tab==='open'?view:tab));render();
  });
  const reset=$('[data-reset-list]');if(reset)reset.onclick=()=>openShopSpace('open');
}


function openBookForm(anchor=null) {
  const dialog=$('#order-dialog'),form=$('#order-form');
  if(!anchor&&productViews[view]&&productViews[view]!=='book')return openCustomSheet(productViews[view]);
  dialog.dir='ltr';
  form.innerHTML=`<div class="modal-heading"><h2>${anchor?'Add books · '+esc(groupReference(anchor)):'New order'}</h2>
    <button type="button" class="close" data-close="order-dialog" aria-label="Close">×</button></div>
    <div class="form-body">
      ${anchor?`<p class="order-person"><strong dir="auto">${esc(anchor.customer)}</strong> · ${esc(anchor.location)}</p>`:`
      <div class="form-grid buyer-fields">
        <label>Order type<select id="product-type" name="productType"><option value="book">Books</option><option value="bag">Tefillin bag</option><option value="stamp">Stamp</option><option value="plate">Door plate</option></select></label>
        <label>Pickup location${pickupSelect('')}</label>
        <label>Phone<input name="phone" type="tel" placeholder="Find a customer by phone"></label>
        <label>Customer name<input name="customer" required placeholder="Find or enter a name"></label>
        <label>Email<input name="email" type="email" placeholder="Optional"></label>
        <label>Preferred contact<select name="channel"><option>SMS</option><option>WhatsApp</option><option>Email</option><option>None</option></select></label>
        <label>Staff member<select name="owner" required>${orderWorkers.map(w=>`<option ${w.name===authUser?.name?'selected':''}>${esc(w.name)}</option>`).join('')}</select></label>
        <label>Needed by<input name="neededBy" type="date"></label><label>Jewish date<input name="neededByJewish" dir="auto"></label>
      </div>`}
      <h3>Books</h3><datalist id="supplier-names"></datalist><div id="book-lines"></div>
      <button type="button" class="secondary" id="another-book">＋ Add another book</button>
      ${paymentBox({payment:'Unpaid'})}
      <p class="hint" id="deposit-help" hidden>A deposit is recorded once, against the first book. Paid in full covers all books added here.</p>
      <label class="field-label">Notes<textarea class="note-input" name="notes" rows="2" placeholder="Edition, customer request or instructions"></textarea></label>
      <p class="hint">Each book starts as To order. Saving does not contact the supplier or customer.</p>
      <p id="form-error" class="error" role="alert"></p>
    </div>
    <div class="modal-footer"><button type="button" class="secondary" data-close="order-dialog">Cancel</button>
      <button type="submit" class="primary">${anchor?'Add books':'Create order'}</button></div>`;
  bindClose();
  if(!anchor){
    bindOrderSuggestions(form.querySelector('.buyer-fields'));
    $('#product-type').onchange=e=>{
      if(e.target.value==='book')return;
      if([...form.querySelectorAll('input:not([type=radio]):not([type=hidden]),textarea')].some(el=>el.value&&el.name!=='quantity')&&
         !confirm('Discard this unsaved book order and open the custom order form?')){e.target.value='book';return;}
      dialog.close();openCustomSheet(e.target.value);
    };
  }
  bindPaymentBox(form);bookTextDirection(form);
  const lines=$('#book-lines');
  function renumber(){
    $('#deposit-help').hidden=lines.children.length<2;
    [...lines.children].forEach((row,i)=>{
      row.querySelector('strong').textContent='Book '+(i+1);
      row.querySelector('[data-remove]').hidden=lines.children.length===1;
    });
  }
  function appendBook(focus){
    const row=document.createElement('section');row.className='book-entry';
    row.innerHTML=`<div><strong></strong><button type="button" class="order-delete-link" data-remove>Remove book</button></div>
      <div class="form-grid">
        <label>ISBN / item code<input name="isbn" placeholder="Scan or type a code"></label>
        <label>Title<input name="book" required placeholder="Find or enter a book"></label>
        <label>Supplier<input name="supplier" list="supplier-names" placeholder="Choose or enter a supplier"></label>
        <label>Quantity<input name="quantity" type="number" min="1" max="10000" value="1" required></label>
      </div>`;
    lines.append(row);renumber();
    row.querySelector('[data-remove]').onclick=()=>{row.remove();renumber();};
    bindOrderSuggestions(row);attachSupplierAdders(row);bookTextDirection(row);
    if(focus)row.querySelector('[name=isbn]').focus();
  }
  $('#another-book').onclick=()=>appendBook(true);
  appendBook(false);refreshSupplierInputs();
  form.onsubmit=async e=>{
    e.preventDefault();
    const submit=form.querySelector('[type=submit]');if(submit.disabled)return;
    const data=Object.fromEntries(new FormData(form));
    for(const key of ['book','isbn','erplyCode','supplier','quantity'])delete data[key];
    data.kind='Customer';data.depositAmount=Number(data.depositAmount||0);
    data.books=[...lines.children].map(row=>Object.fromEntries(['book','isbn','erplyCode','supplier','quantity'].map(key=>{
      const value=row.querySelector('[name='+key+']')?.value.trim()||'';
      return [key,key==='quantity'?Number(value):value];
    })));
    if(anchor)Object.assign(data,{action:'add-books',version:anchor.version});
    submit.disabled=true;
    let saved;
    try{saved=await api(anchor?'/api/orders/'+encodeURIComponent(anchor.id):'/api/orders',data);}
    catch(error){$('#form-error').textContent=error.message;submit.disabled=false;return;}
    dialog.close();
    if($('#detail-dialog').open)$('#detail-dialog').close();
    const changed=new Map((saved.books||[saved]).map(row=>[row.id,row]));
    orders=[...changed.values(),...orders.filter(o=>!changed.has(o.id))];
    await openShopSpace('open');showDetail(saved.id);
    toast('Order '+groupReference(saved)+' saved');
  };
  dialog.showModal();dialog.scrollTop=0;
}
function bookSwitcher(o,all) {
  if(!isBook(o)||o.kind!=='Customer')return '';
  return `<section class="book-switch">
    <div><strong>${esc(o.customer)} · ${all.length} book${all.length===1?'':'s'}</strong>
    <button type="button" class="text-button" id="add-books">＋ Add book</button></div>
    ${all.length>1?`<div class="book-choices">${all.map(row=>`<button type="button" data-book="${esc(row.id)}" ${row.id===o.id?'aria-current="true"':''}><span><b dir="auto">${esc(row.book)}</b><small>${esc(row.reference)} · ${esc(row.erplyCode||row.isbn||'No item code')} · Qty ${row.quantity}</small></span><span class="stage-${esc(row.status)}">${esc(queueLabel(row))}</span></button>`).join('')}</div>`:''}
  </section>`;
}
function bindBookSwitcher(o,all){
  const container=$('#detail-content');
  container.querySelectorAll('[data-book]').forEach(b=>b.onclick=()=>showDetail(b.dataset.book));
  const add=$('#add-books');if(add)add.onclick=()=>openBookForm(o);
  const remove=$('#delete-entire-order');if(remove)remove.onclick=()=>confirmDeleteOrder(o,all);
}
function quickStatus(o){
  const ready=['received','notified'].includes(o.status);
  const steps=[['new','To order'],['ordered','Ordered'],['dispatched','On the way'],['received','In the shop']];
  if(o.kind==='Customer')steps.push(['notified','Notified']);
  steps.push(['collected',o.kind==='Stock'?'Shelved':'Collected']);
  return `<div class="status-track" role="group" aria-label="Change status">${steps.map(([key,name],i)=>{
    const locked=key==='notified'&&!ready||key==='collected'&&(!ready||needsCollectionPayment(o));
    return `<button type="button" data-status="${key}" ${key===o.status?'aria-current="step" disabled':locked?'disabled':''}><span>${i+1}</span>${name}</button>`;
  }).join('')}</div>`;
}
function wireStatus(o){
  const actions=[...$('#detail-content').querySelectorAll('[data-status]')];
  for(const button of actions)button.onclick=async()=>{
    const status=button.dataset.status;
    const live=actions.filter(x=>!x.disabled);
    live.forEach(x=>x.disabled=true);
    const ok=status==='collected'?await update(o,'collect'):await update(o,'status',{status,worker:authUser?.name||'Shop counter'});
    if(!ok)live.forEach(x=>x.disabled=false);
  };
}
