'use strict';
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money={Paid:'Paid',Unpaid:'Unpaid',Deposit:'Deposit paid'};
const labels={new:'To order',ordered:'Ordered',dispatched:'On the way',partial:'Part received',received:'Here in the shop',notified:'Notified · sample',collected:'Complete'};
let gmailStatus=null,gmailResults=[];
let hostedStorage=false,sharedRevision=-1,hostedInvoicesRevision=null;
let orders=[],view=['home','orders','bags','stamps','plates','deliveries','staff','chat','accounts','tasks','inbox','reports'].includes(location.hash.slice(1))?location.hash.slice(1):'home',tab='open',query='',supplier='',payment='',selected=new Set(),currentId=null,pollBusy=false;
let loadNumber=0;
const days=date=>date?Math.max(0,Math.floor((Date.now()-new Date(date))/86400000)):0;
const date=s=>s?new Date(s).toLocaleDateString('en-GB',{day:'numeric',month:'short'}):'—';
const timestamp=s=>new Date(s).toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'Europe/Brussels'});
const active=o=>o.status!=='collected';
function lehmannsEvent(order) {
  const source = order.lehmanns;
  const event = {ordered:'Order confirmed', dispatched:'Shipment dispatched', delivered:'Delivery confirmed'}[source?.stage];
  if (!event) return '';
  const details = ['Lehmanns email', event, source.reference];
  if (Number.isFinite(Date.parse(source.at))) details.push(timestamp(source.at));
  return '<span class="subtext" dir="auto">' + details.filter(Boolean).map(esc).join(' · ') + '</span>';
}
function alertFor(o){const customAlert=CustomOrders.followup(o);if(customAlert)return customAlert;if(o.productType&&o.productType!=='book')return null;
if(o.supplier==='Lehmanns'&&o.status==='ordered'&&o.orderedAt&&days(o.orderedAt)>=3)return {level:days(o.orderedAt)>=6?'red':'orange',text:`${days(o.orderedAt)} days · no dispatch`,task:days(o.orderedAt)>=6?'Chase dispatch confirmation':'Check dispatch confirmation'};
if(o.status==='partial')return {level:'orange',text:o.damaged?'Damage / shortage':'Partial delivery',task:'Resolve delivery discrepancy'};
return null;
}
function badge(o){const a=alertFor(o);return `<span class="badge ${a?.level||(['received','notified'].includes(o.status)?'green':o.status==='partial'?'orange':'blue')}">${esc(o.kind==='Stock'&&o.status==='collected'?'Shelved':DeliveryChain.stage(o).text)}</span>`;}
function needsCollectionPayment(o) {
  return o.kind==='Customer' && o.productType!=='plate' && o.payment!=='Paid';
}
async function openOrderDelivery(o){await refreshInvoices();const found=invoices.filter(i=>i.supplier.toLowerCase()===o.supplier.toLowerCase()&&i.lines.some(l=>DeliveryChain.matches(l,o)));$('#detail-dialog').close();await go('deliveries');if(found.length===1)openInvoice(found[0].id);else toast(found.length?'Choose the invoice that contains this order.':'Upload the supplier invoice, then check it here.');}

async function api(url,body){const r=await fetch(url,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:undefined);const contentType=r.headers.get('content-type')||'';if(!contentType.includes('application/json')){await r.text();throw Error([502,504].includes(r.status)?'The website could not finish this request. Try searching one mailbox at a time.':'The website returned a web page instead of data (HTTP '+r.status+'). Check whether your internet filter blocked the request.');}let data;try{data=await r.json();}catch{throw Error('The website returned an incomplete response. Please try again.');}if(!r.ok)throw Object.assign(Error(data.error||'Request failed'),{status:r.status});if(body&&hostedStorage)hostedInvoicesRevision=null;return data;}
function toast(text){$('#toast').textContent=text;$('#toast').hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>$('#toast').hidden=true,4500);}
async function load(){
  const number=++loadNumber;
  if(hostedStorage){
    const since=sharedRevision;
    const state=await api('/api/state?since='+since);
    if(number!==loadNumber)return;
    const merge=(old,updates)=>[...new Map([...old,...updates].map(row=>[row.id,row])).values()];
    const removed=new Set(state.deletedOrderIds||[]);
    orders=(since<0?state.orders:merge(orders,state.orders)).filter(o=>!removed.has(o.id));
    supplierCatalog=since<0?state.suppliers:merge(supplierCatalog,state.suppliers);
    if(state.workersChanged||since<0)orderWorkers=state.workers;
    sharedRevision=state.revision;
  }else{
    const [suppliers,workers,rows]=await Promise.all([api('/api/suppliers'),api('/api/order-workers'),allowedArea('orders')?api('/api/orders'):[]]);
    if(number!==loadNumber)return;
    supplierCatalog=suppliers;orderWorkers=workers;orders=rows;
  }
  selected=new Set([...selected].filter(id=>orders.some(o=>o.id===id && inOrderTab(o))));
  $('#save-status').textContent='Saved to this workspace';
}
function statHTML(){const source=listOrders(),open=source.filter(active),needs=open.filter(alertFor),ready=open.filter(o=>['received','notified'].includes(o.status));const month=new Date().toISOString().slice(0,7),completed=source.filter(o=>o.status==='collected'&&o.history.some(h=>h.at.startsWith(month)&&/collected|shelved/.test(h.text)));
return [[open.length,'Open orders','Across all suppliers','▦',''],[needs.length,'Need attention','Follow up before they fall behind','◷','attention'],[ready.length,'Ready for collection','Received & waiting in the shop','▣','ready'],[completed.length,'Completed this month','A little progress, every day','✓','']].map(([n,t,sub,i,c])=>`<div class="stat ${c}"><div class="stat-top">${t}<span class="stat-icon">${i}</span></div><div class="stat-value">${n}</div><small>${sub}</small></div>`).join('');}
function inOrderTab(o,id=tab){
  if(id==='open')return active(o);
  if(id==='attention')return needsOrderAction(o);
  if(id==='ready')return ['received','notified'].includes(o.status);
  if(id==='overweek')return active(o)&&days(o.createdAt)>7;
  return o.status===id;
}
function filtered(){return listOrders().filter(o=>inOrderTab(o) && (!query||ShopCatalog.orderMatches(o,query)) &&
  (!supplier||o.supplier===supplier) && (!payment||o.payment===payment));}
function needsOrderAction(o){return o.status!=='collected'&&(!!alertFor(o)||o.status==='new'||o.status==='received'||o.status==='partial'||(o.productType==='bag'&&o.custom?.customerPrice==null));}
function nextOrderAction(o){if(o.status==='collected')return 'Finished';if(['received','notified'].includes(o.status))return needsCollectionPayment(o)?'Record payment':o.kind==='Stock'?'Mark shelved':'Mark collected';if(o.status==='ordered'&&(o.productType||'book')==='book')return 'Record dispatch';if(alertFor(o))return 'Follow up with supplier';if(!o.manualStatus&&Object.keys(o.deliveryReceipts||{}).length&&o.received<o.quantity)return 'Chase remaining items';if(o.productType==='bag'&&o.custom?.customerPrice==null)return 'Set customer price';return ({new:'Send order to supplier',ordered:o.supplierReadyAt?'Arrange delivery':o.confirmedAt?'Wait for supplier readiness':'Wait for supplier confirmation',dispatched:'Await delivery',partial:'Check missing items'})[o.status]||'Open order';}
function table(rows,delivery=false){return `<div class="table-wrap"><table class="order-list"><thead><tr><th><input type="checkbox" id="select-all" aria-label="Select visible orders" ${rows.length&&rows.every(o=>selected.has(o.id))?'checked':''}></th><th>Book / item</th><th>Customer / phone</th><th class="supplier-column">Supplier</th><th>Status</th><th>Next action</th><th>${view==='bags'?'Customer price / payment':'Payment'}</th><th></th></tr></thead><tbody>${rows.map(o=>`<tr><td><input type="checkbox" data-select="${o.id}" aria-label="Select ${esc(o.reference)}" ${selected.has(o.id)?'checked':''}></td><td><button class="order-link" data-open="${o.id}"><strong dir="auto">${esc(o.book)}</strong><span class="subtext">${esc(o.reference)}${o.neededBy?' · Needed '+esc(date(o.neededBy)):''}${o.neededByJewish?' · '+esc(o.neededByJewish):''}</span></button></td><td>${o.phone?`<strong class="customer-phone" dir="ltr">${esc(o.phone)}</strong>`:''}<span class="customer-name" dir="auto">${esc(o.customer)}</span></td><td class="supplier-column">${esc(o.supplier||'Not ordered')}</td><td>${badge(o)} <button type="button" class="list-change-status" data-change-status="${esc(o.id)}" aria-label="Change status of ${esc(o.reference)}">Change status</button>${lehmannsEvent(o)}</td><td><button class="next-order-action" data-open="${o.id}">${esc(nextOrderAction(o))}</button><small class="subtext">${esc(o.owner)}</small></td><td>${o.productType==='bag'?`<strong class="bag-price">${esc(bagPriceText(o))}</strong>`:''}<span class="payment ${esc(o.payment)}">${esc(o.payment==='Deposit'&&!o.depositAmount?'Deposit paid':paymentText(o))}</span></td><td><button class="row-arrow" data-open="${o.id}" aria-label="Open ${esc(o.reference)}">›</button></td></tr>`).join('')||'<tr><td colspan="8" class="empty">No orders in this list.</td></tr>'}</tbody></table></div>`;}
function followCard(){const list=listOrders().filter(o=>active(o)&&alertFor(o)).sort((a,b)=>days(b.orderedAt)-days(a.orderedAt));return `<div class="card"><div class="card-heading"><h3>Needs a little attention</h3><button data-go="tasks">All follow-ups ↗</button></div>${list.slice(0,3).map(o=>`<div class="follow-item"><span class="follow-icon ${alertFor(o).level}">!</span><div><strong>${esc(o.supplier)} · ${esc(alertFor(o).task)}</strong><small>${esc(o.reference)} · ${esc(o.customer)} · ${esc(o.owner)}</small></div><button data-open="${o.id}">Review →</button></div>`).join('')||'<p>Everything is up to date.</p>'}</div>`;}
function supplierCard(){const names=listSuppliers();return `<div class="card"><div class="card-heading"><h3>Your supplier desk</h3><button type="button" data-add-supplier-list>Add supplier</button><button data-go="deliveries">Delivery desk ↗</button></div>${names.map(n=>{const nopen=listOrders().filter(o=>active(o)&&o.supplier===n).length;return `<div class="supplier-row"><span class="supplier-mark">${n[0]}</span><div>${n}<small>${productViews[view]==='book'?(n==='Sifrei'?'Israel · fallback supplier':'Book supplier'):esc(CustomOrders.types[productViews[view]])}</small></div><b>${nopen} open orders</b></div><progress class="bar" max="100" value="${Math.max(8,nopen/Math.max(1,listOrders().filter(active).length)*100)}"></progress>`;}).join('')}</div>`;}
function renderOrders(){const tabs=[['open','Open orders'],['attention','Needs action'],['new','To order'],['ready','Ready for collection'],['collected','Completed']];const rows=filtered();$('#content').innerHTML=`<section class="panel"><div class="tabs">${tabs.map(([id,name])=>`<button data-tab="${id}" class="${tab===id?'active':''}">${name}<b>${listOrders().filter(o=>inOrderTab(o,id)).length}</b></button>`).join('')}</div><div class="toolbar"><label class="search"><span>⌕</span><input id="search" placeholder="Search by phone number, customer or book…" aria-label="Search orders" value="${esc(query)}"></label><select id="supplier-filter" aria-label="Filter supplier"><option value="">All suppliers</option>${listSuppliers().map(n=>`<option ${supplier===n?'selected':''}>${esc(n)}</option>`).join('')}</select><select id="payment-filter" aria-label="Filter payment"><option value="">All payments</option>${['Paid','Deposit','Unpaid'].map(n=>`<option ${payment===n?'selected':''}>${n}</option>`).join('')}</select><details class="order-tools"><summary>More options</summary><div><button class="secondary" id="supplier-excel">Supplier Excel order list</button><button class="secondary" id="export">Backup export</button></div></details></div>${selected.size?`<div class="bulk-bar"><span>${selected.size} selected</span><button class="secondary" id="print-selected">Print labels</button><button class="primary" id="notify-selected">Try batch notification</button></div>`:''}${table(rows)}<div class="table-foot"><span>Showing ${rows.length} of ${listOrders().filter(o=>inOrderTab(o)).length} orders</span><span>Open an order for details</span></div></section>`;bindTable(rows);$('#supplier-excel').onclick=openSupplierExport;attachSupplierAdders($('#content'));document.querySelectorAll('[data-add-supplier-list]').forEach(b=>b.onclick=()=>addSupplierDialog(()=>renderOrders()));bindSuggestions($('#search'),'order',o=>{query=o.reference;renderOrders();showDetail(o.id);});if(view==='orders')bookTextDirection($('#content'));}
function renderDeliveries(){renderInvoiceDesk();}

let deliverySuggestions = null;
let deliverySuggestionError = '';
let deliverySuggestionRequest = null;
let nextDeliverySuggestionCheck = 0;
let selectedDeliveryDay = '';

function suggestionsTable(items, heading) {
  if (!items.length) return '';
  const rows = items.map(item => {
    const mailedTitle = item.deliveredTitle && item.deliveredTitle !== item.title
      ? '<span class="subtext">Delivery email: ' + esc(item.deliveredTitle) + '</span>' : '';
    const matchReason = item.confidence === 'possible' && item.reason
      ? '<span class="subtext">' + esc(item.reason) + '</span>' : '';
    return '<tr><td>' + esc(item.reference) + '</td><td>' + esc(item.title) + mailedTitle + matchReason +
      '</td><td>' + esc(item.supplierOrder) + '</td><td>' + esc(item.quantity) + ' / ' + esc(item.orderedQuantity) +
      '</td><td>' + esc(labels[item.status] || item.status) + '</td></tr>';
  });
  return '<h3>' + heading + '</h3><div class="table-wrap"><table><thead><tr>' +
    '<th>Shop order</th><th>Title</th><th>Lehmanns order</th><th>Delivered / ordered</th><th>Shop status</th>' +
    '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
}

function unmatchedDeliveriesTable(lines) {
  if (!lines.length) return '';
  const rows = lines.map(line => {
    const candidates = line.candidates.map(candidate =>
      '<div><strong>' + esc(candidate.reference) + '</strong> · ' + esc(labels[candidate.status] || candidate.status) +
      ' · ' + esc(candidate.orderedQuantity) + ' ordered' +
      (candidate.title !== line.title ? '<span class="subtext" dir="auto">' + esc(candidate.title) + '</span>' : '') +
      '<span class="subtext">' + esc(candidate.reason) + '</span></div>').join('');
    return '<tr><td>' + esc(line.supplierOrder) + '</td><td dir="auto">' + esc(line.title) +
      '</td><td>' + esc(line.quantity) + '</td><td>' + (candidates || esc(line.reason)) + '</td></tr>';
  });
  return '<div class="table-wrap"><table><thead><tr><th>Lehmanns order</th><th>Delivered item</th>' +
    '<th>Quantity</th><th>Why it was not linked</th></tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
}

function paintDeliverySuggestions() {
  const panel = $('#delivery-suggestions');
  if (!panel) return;
  if (!panel.querySelector('.suggestion-results')) {
    panel.innerHTML = '<h2>Lehmanns delivery emails</h2><div class="suggestion-dates"></div><div class="suggestion-results"></div>';
  }
  const dates = panel.querySelector('.suggestion-dates');
  let body, dateControl = '';
  if (authUser?.role !== 'manager') {
    body = '<p>Lehmanns emails are checked every 15 minutes, even when the shop is closed. Matched deliveries appear on the customer order.</p>' +
      '<p><a href="/api/device/deliveries">View current order statuses</a></p>' +
      '<p>Sign in as Shop owner to review unmatched delivery items.</p>';
  } else if (deliverySuggestionError) {
    body = '<p role="status">' + esc(deliverySuggestionError) + '</p>';
  } else if (!deliverySuggestions) {
    body = '<p role="status">Checking Lehmanns delivery emails…</p>';
  } else {
    const days = deliverySuggestions.days || [];
    const report = days.find(day => day.date === selectedDeliveryDay) || days[0] || deliverySuggestions;
    if (selectedDeliveryDay && report.date !== selectedDeliveryDay) selectedDeliveryDay = '';
    if (days.length > 1) {
      dateControl = '<label>Email date <select aria-label="Delivery email date">' +
        days.map(day => '<option value="' + esc(day.date) + '">' + esc(day.date) + '</option>').join('') +
        '</select></label>';
    } else if (report.date) {
      dateControl = '<p>Email date: ' + esc(report.date) + '</p>';
    }
    const applied = report.items.filter(item => item.confidence === 'applied');
    const exact = report.items.filter(item => item.confidence === 'exact');
    const possible = report.items.filter(item => item.confidence === 'possible');
    const unmatched = report.unmatched || [];
    body = '<p>' + esc(report.mailCount) + ' delivery emails · ' + esc(report.lineCount) +
      ' item lines · ' + esc(report.unitCount) + ' units · Checked ' + esc(timestamp(deliverySuggestions.checkedAt)) + '</p>';
    if (deliverySuggestions.truncated) body += '<p>Only part of the mailbox search could be checked.</p>';
    if (report.unreadableCount) body += '<p>Emails with missing or unreadable item details: ' + esc(report.unreadableCount) + '.</p>';
    body += suggestionsTable(exact, 'Exact delivery matches awaiting a status update');
    if (possible.length || unmatched.length) {
      body += '<details data-section="review-' + esc(report.date || '') + '"><summary>Review delivery matches</summary>' +
        suggestionsTable(possible, 'Possible shop orders') + unmatchedDeliveriesTable(unmatched) + '</details>';
    }
    if (applied.length) {
      body += '<details data-section="recorded-' + esc(report.date || '') + '"><summary>Recorded items (' +
        esc(applied.length) + ')</summary>' + suggestionsTable(applied, 'Deliveries recorded automatically') + '</details>';
    }
    if (!report.lineCount && !applied.length && !exact.length && !possible.length) {
      body += report.mailCount ? '<p>No customer order matches to show for these delivery emails.</p>' :
        '<p>No Lehmanns delivery confirmations were found in the search period.</p>';
    }
    if (!unmatched.length && report.unmatchedCount) body += '<p>Delivery lines without a matching customer order: ' + esc(report.unmatchedCount) + '.</p>';
  }
  if (dates.innerHTML !== dateControl && (!dateControl || !dates.contains(document.activeElement))) dates.innerHTML = dateControl;
  const select = dates.querySelector('select');
  if (select && dateControl) {
    select.value = selectedDeliveryDay || deliverySuggestions.days[0].date;
    select.onchange = () => {
      selectedDeliveryDay = select.value;
      paintDeliverySuggestions();
    };
  }
  const results = panel.querySelector('.suggestion-results');
  if (results.deliveryMarkup !== body) {
    const openSections = new Set([...results.querySelectorAll('details[open]')].map(detail => detail.dataset.section));
    results.innerHTML = body;
    results.deliveryMarkup = body;
    for (const detail of results.querySelectorAll('details')) {
      detail.open = openSections.has(detail.dataset.section);
    }
  }
}

async function checkDeliverySuggestions() {
  paintDeliverySuggestions();
  if (!hostedStorage || view !== 'deliveries' || authUser?.role !== 'manager' ||
      document.hidden || deliverySuggestionRequest || Date.now() < nextDeliverySuggestionCheck) return;
  deliverySuggestionRequest = api('/api/delivery-suggestions');
  try {
    const report = await deliverySuggestionRequest;
    if (!Array.isArray(report.items)) throw Error('Unexpected delivery email response.');
    deliverySuggestions = report;
    deliverySuggestionError = '';
    nextDeliverySuggestionCheck = Date.now() + 60000;
  } catch (error) {
    deliverySuggestions = null;
    deliverySuggestionError = 'Delivery email check unavailable. ' + error.message;
    nextDeliverySuggestionCheck = Date.now() + 30000;
  } finally {
    deliverySuggestionRequest = null;
    paintDeliverySuggestions();
  }
}
function renderTasks(){const rows=orders.filter(o=>active(o)&&alertFor(o));$('#content').innerHTML=`<section class="card task-list"><div class="card-heading"><h3>Follow-ups assigned to your team</h3><span class="badge orange">${rows.length} open</span></div>${rows.map(o=>`<div class="follow-item"><span class="follow-icon ${alertFor(o).level}">!</span><div><strong>${esc(alertFor(o).task)} · ${esc(o.reference)}</strong><small>${esc(o.customer)} · ${esc(o.book)}<br>Assigned to ${esc(o.owner)} · ${esc(alertFor(o).text)}</small></div><button data-open="${o.id}">Open order →</button></div>`).join('')||'<div class="empty">No outstanding follow-ups.</div>'}<p class="hint">Orders needing supplier follow-up appear here with their responsible employee.</p></section>`;bindOpen();}
function renderReports(){const month=new Date().toISOString().slice(0,7);const completed=orders.filter(o=>o.receivedAt&&o.receivedAt.startsWith(month));const avg=rows=>rows.length?(rows.reduce((sum,o)=>sum+(new Date(o.receivedAt)-new Date(o.createdAt))/86400000,0)/rows.length).toFixed(1)+' days':'—';const old=orders.filter(o=>active(o)&&days(o.createdAt)>7);$('#content').innerHTML=`<div class="bottom-grid"><div class="card"><div class="eyebrow">REQUEST → FIRST ARRIVAL · THIS MONTH</div><h1>${avg(completed)}</h1><p>Across ${completed.length} orders with an arrival recorded this month. Partial arrivals count as first arrival.</p></div><div class="card"><div class="eyebrow">OUTSTANDING MORE THAN A WEEK</div><h1>${old.length}</h1><p>Customer and stock requests still open after 7 calendar days.</p></div></div><section class="panel report-table"><table><thead><tr><th>Supplier</th><th>Arrived this month</th><th>Average request → arrival</th><th>Open orders</th></tr></thead><tbody>${supplierNames().map(s=>`<tr><td>${s}</td><td>${completed.filter(o=>o.supplier===s).length}</td><td>${avg(completed.filter(o=>o.supplier===s))}</td><td>${orders.filter(o=>active(o)&&o.supplier===s).length}</td></tr>`).join('')}</tbody></table></section><section class="panel report-table"><div class="card-heading card"><h3>Open more than a week</h3></div>${table(old)}</section>`;bindTable(old);}
function areaFor(v){return ['staff','chat','accounts'].includes(v)?'team':v==='deliveries'?'deliveries':'orders';}
function render(){bookPageDirection();if(view==='accounts'&&authUser?.role!=='manager')view='staff';if(view!=='home'&&!allowedArea(areaFor(view)))view=allowedArea('team')?'staff':'home';if(view==='home'){renderHome();return;}$('#new-order').hidden=view==='accounts';$('.notice').hidden=true;renderAreaNavigation(areaFor(view));const titles={staff:['My tasks','Your work, one clear next step at a time.'],chat:['Messages','Send a message or assign a task in a conversation.'],accounts:['Workers & passwords','Personal access for your team.'],inbox:['Supplier inbox','Supplier messages for customer ordering.'],orders:['Book orders','Book requests, ordering and collection.'],bags:['Tefillin bag orders','Custom bag requests.'],stamps:['Stamp orders','Custom stamp requests.'],plates:['Door plate orders','Custom door plate requests.'],deliveries:['Deliveries','Check complete supplier invoices. Stock and customer labels stay separate.'],tasks:['Supplier follow-ups','Customer-order delays that need attention.'],reports:['Customer-order reports','Processing times and outstanding customer orders.']};$('#new-order').textContent=['staff','chat'].includes(view)?'＋ New task':view==='deliveries'?'＋ Upload invoice':productViews[view]?'＋ New '+({book:'book order',bag:'tefillin bag order',stamp:'stamp order',plate:'door plate order'}[productViews[view]]):'＋ New order';$('#page-title').textContent=titles[view][0];$('#page-description').textContent=titles[view][1];$('#breadcrumb').textContent=titles[view][0];$('#stats').hidden=true;$('#stats').innerHTML='';document.body.classList.toggle('order-workspace',!!productViews[view]);({staff:renderStaffTasks,chat:renderTeamChat,accounts:renderAccounts,inbox:renderInbox,orders:renderOrders,bags:renderOrders,stamps:renderOrders,plates:renderOrders,deliveries:renderDeliveries,tasks:renderTasks,reports:renderReports}[view])();document.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>go(b.dataset.go));}
async function go(v){if(areaFor(v)==='team'&&!authUser){if(!await ensureSignedIn())v='home';}if(v!==view){tab='open';query='';supplier='';payment='';}view=v;if(areaFor(v)==='orders')await load();selected.clear();history.replaceState(null,'','#'+v);render();}
window.addEventListener('hashchange',()=>{const target=location.hash.slice(1);go(['home','orders','bags','stamps','plates','deliveries','staff','chat','accounts','tasks','inbox','reports'].includes(target)?target:'home');});
function bindOpen(){document.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>showDetail(b.dataset.open));}
function bindTable(rows){bindOpen();document.querySelectorAll('[data-change-status]').forEach(b=>b.onclick=()=>{showDetail(b.dataset.changeStatus);$('#change-order-status')?.click();});const all=$('#select-all');if(all)all.onchange=()=>{rows.forEach(o=>all.checked?selected.add(o.id):selected.delete(o.id));render();};document.querySelectorAll('[data-select]').forEach(c=>c.onchange=()=>{c.checked?selected.add(c.dataset.select):selected.delete(c.dataset.select);render();});document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{tab=b.dataset.tab;selected.clear();render();});if($('#search'))$('#search').oninput=e=>{const cursor=e.target.selectionStart;query=e.target.value;renderOrders();$('#search').focus();$('#search').setSelectionRange(cursor,cursor);};if($('#supplier-filter'))$('#supplier-filter').onchange=e=>{supplier=e.target.value;selected.clear();render();};if($('#payment-filter'))$('#payment-filter').onchange=e=>{payment=e.target.value;selected.clear();render();};if($('#export'))$('#export').onclick=()=>location.assign('/api/export');if($('#print-selected'))$('#print-selected').onclick=()=>printLabels(orders.filter(o=>selected.has(o.id)));if($('#notify-selected'))$('#notify-selected').onclick=batchNotify;}
function detailFacts(rows) {
  return rows.filter(([,value])=>value!==undefined && value!==null && value!=='').map(([label,value])=>
    `<div><dt>${esc(label)}</dt><dd dir="auto">${esc(value)}</dd></div>`
  ).join('');
}

function detailSummary(o) {
  const fields=[['Supplier',o.supplier || 'Not chosen'],['Assigned to',o.owner],['Phone',o.phone],
    ['Email',o.email],['Preferred contact',o.channel],['ISBN / product code',o.isbn],
    ['Erply article code',o.erplyCode!==o.isbn?o.erplyCode:''],['Received quantity',o.received],
    ['Ordered on',o.orderedAt && date(o.orderedAt)],['Needed by',o.neededBy && date(o.neededBy)],['Jewish date',o.neededByJewish]];
  return `<dl class="order-facts">${detailFacts(fields)}</dl>${o.notes?`<p class="order-notes" dir="auto">${esc(o.notes)}</p>`:''}`;
}

function detailActions(o) {
  const ready=['received','notified'].includes(o.status);
  const manualSupplier = !['lehmanns','lehmans'].includes((o.supplier||'').trim().toLowerCase()) ||
    (o.productType||'book')!=='book' || o.kind!=='Customer';
  const actions=[];
  if (ready) {
    if (needsCollectionPayment(o)) actions.push(['mark-paid','Mark paid in full']);
    else actions.push(['collect',o.kind==='Stock'?'Mark shelved':'Mark collected']);
  }
  if (o.productType==='bag') actions.push(['set-bag-price',o.custom?.customerPrice==null?'Set customer price':'Change customer price']);
  if (o.status==='new') actions.push(['place-order','Record placed order']);
  if (o.status==='ordered') actions.push(['dispatch',o.supplier==='Friedman'?'Record invoice / dispatch':'Record dispatch']);
  if (['ordered','dispatched','partial','received'].includes(o.status)) actions.push(['receive','Open delivery checklist']);
  let primary='';
  if (ready) primary=actions[0][0];
  else if (o.status!=='collected' && o.productType==='bag' && o.custom?.customerPrice==null) primary='set-bag-price';
  else if (o.status==='new') primary='place-order';
  else if (o.status==='partial' || (o.status==='dispatched' && manualSupplier)) primary='receive';
  else if (o.status==='ordered') primary='dispatch';
  const button=([id,label])=>`<button type="button" class="${id===primary?'primary':'secondary'}" id="${id}">${esc(label)}</button>`;
  const next=actions.find(([id])=>id===primary);
  return {primary:next?button(next):'',other:actions.filter(([id])=>id!==primary).map(button).join('')};
}

function customerContact(o) {
  if (o.kind!=='Customer') return '';
  const channels=['SMS','WhatsApp','Email'];
  return `<details class="order-disclosure"><summary>Contact customer</summary><div class="order-section-content" data-actions><div class="contact-buttons">${channels.map(c=>`<button type="button" class="secondary" data-customer-channel="${c}" aria-pressed="false">${c}</button>`).join('')}</div>${channels.includes(o.channel)?`<p class="order-caption">Preferred channel · ${esc(o.channel)}</p>`:''}</div></details>`;
}

function showDetail(id) {
  currentId=id;
  const o=orders.find(order=>order.id===id);
  if (!o) return;
  const dialog=$('#detail-dialog');
  dialog.dir='ltr';
  dialog.setAttribute('aria-labelledby','order-detail-title');
  const ready=['received','notified'].includes(o.status);
  const closed=o.status==='collected';
  const stage=closed && o.kind==='Stock'?'Shelved':o.status==='notified'?'Ready for collection':DeliveryChain.stage(o).text;
  const actions=detailActions(o);
  const alert=closed?null:alertFor(o);
  const fields=[[o.kind==='Stock'?'Stock order':'Customer',o.customer],['Quantity',o.quantity],
    ['Pickup location',o.location||'Not assigned'],['Payment',paymentText(o)]];
  const help=ready
    ? (needsCollectionPayment(o)?'Record full payment first. Then mark the order collected.':o.kind==='Stock'?'Mark shelved after putting the items on the shelf.':'Mark collected when the customer takes the order.')
    : alert?alert.task:o.status==='ordered' && !o.dispatchedAt?'No dispatch has been recorded yet.':'';
  const contact=customerContact(o);
  const custom=o.productType && o.productType!=='book';
  const supplierEvidence=lehmannsEvent(o);
  const stageFromEmail=({ordered:'ordered',dispatched:'dispatched',delivered:'received'})[o.lehmanns?.stage]===o.status &&
    o.manualStatus?.status!==o.status;
  $('#detail-content').innerHTML=`
    <div class="order-detail">
      <header class="order-detail-heading">
        <div><p class="order-ref">${esc(o.reference)} · ${o.kind==='Stock'?'Stock order':'Customer order'}</p><h2 id="order-detail-title" dir="auto">${esc(o.book)}</h2></div>
        <div class="order-heading-actions"><button type="button" class="order-delete-link" id="delete-order">Delete order</button>
          <button type="button" class="close" data-close="detail-dialog" aria-label="Close order" autofocus>×</button></div>
      </header>
      <div class="order-detail-body">
        <section class="order-stage ${ready||closed?'order-stage-ready':''}" aria-label="Order status" data-actions>
          <div class="order-stage-row"><div><span class="order-caption">Status</span><h3>${esc(stage)}</h3></div>
            <div class="order-stage-buttons"><button type="button" class="secondary" id="change-order-status" aria-expanded="false" aria-controls="status-options">Change status</button>${actions.primary}</div></div>
          ${help?`<p>${esc(help)}</p>`:''}${stageFromEmail?supplierEvidence:''}
          <div id="status-options" hidden></div>
        </section>
        <dl class="order-facts order-counter-facts">${detailFacts(fields)}</dl>
        ${closed?'':contact}
        <details class="order-disclosure"><summary>Order details</summary><div class="order-section-content" data-actions>
          ${custom?customSummary(o):detailSummary(o)}
          <button type="button" class="secondary" id="edit-order">Edit details</button>
        </div></details>
        <details class="order-disclosure"><summary>History &amp; notes</summary><div class="order-section-content">
          ${stageFromEmail?'':supplierEvidence}
          <div class="timeline">${[...(o.history||[])].reverse().map(h=>`<div class="event"><p dir="auto">${esc(h.text)}</p><small>${esc(timestamp(h.at))} · ${esc(h.by)}</small></div>`).join('')}</div>
          <form id="note-form"><label class="field-label">Add a note<textarea class="note-input" dir="auto" name="note" required></textarea></label><button class="secondary" type="submit">Save note</button></form>
        </div></details>
        <details class="order-disclosure"><summary>More actions</summary><div class="order-section-content" data-actions><div class="order-secondary-actions">
          ${actions.other}${customActions(o)}
          <button type="button" class="secondary" id="print-one">Print stickers</button>
          <button type="button" class="secondary" id="draft-email">Draft supplier email</button>
        </div>${closed?contact:''}</div></details>
        <div id="detail-work"></div>
      </div>
    </div>`;
  if (!dialog.open) dialog.showModal();
  bindClose();
  function bindWork(selector, open) {
    const button=dialog.querySelector(selector);
    if (!button) return;
    button.onclick=()=>{
      const work=$('#detail-work');
      button.closest('[data-actions]').append(work);
      work.replaceChildren();
      open();
      if (work.firstElementChild && document.activeElement===button) {
        work.firstElementChild.tabIndex=-1;
        work.firstElementChild.focus();
      }
    };
  }
  dialog.querySelectorAll('[data-customer-channel]').forEach(button=>
    bindWork('[data-customer-channel="'+button.dataset.customerChannel+'"]',()=>customerMessage(o,button.dataset.customerChannel)));
  const bind=(selector,handler)=>{const button=dialog.querySelector(selector);if(button) button.onclick=handler;};
  bindWork('#place-order',()=>{
    $('#detail-work').innerHTML=`<form id="place-form" class="card"><label class="field-label">Supplier<select class="note-input" name="supplier" required><option value="">Choose supplier</option>${supplierNames().map(s=>`<option ${o.supplier===s?'selected':''}>${esc(s)}</option>`).join('')}</select></label><p>Record the order after placing it with your supplier.</p><button class="primary">Save as ordered</button></form>`;
    attachSupplierAdders($('#place-form'));
    $('#place-form').onsubmit=async e=>{e.preventDefault();await update(o,'order',{supplier:new FormData(e.target).get('supplier')});};
  });
  dialog.querySelectorAll('[data-custom-action]').forEach(b=>b.onclick=()=>update(o,b.dataset.customAction));
  bind('#dispatch',()=>update(o,'dispatch'));
  bind('#receive',()=>openOrderDelivery(o));
  bind('#mark-paid',()=>update(o,'edit',{payment:'Paid'}));
  bind('#collect',()=>update(o,'collect'));
  bind('#print-one',()=>printLabels([o]));
  bind('#change-order-status',()=>manualStatusForm(o));
  bind('#delete-order',()=>confirmDeleteOrder(o));
  bindWork('#set-bag-price',()=>setBagPrice(o));
  bindWork('#edit-order',()=>editForm(o));
  bindWork('#draft-email',()=>draftForm(o));
  $('#note-form').onsubmit=async e=>{e.preventDefault();await update(o,'note',{note:new FormData(e.target).get('note')});};
}
function forgetOrder(id) {
  ++loadNumber;
  orders=orders.filter(row=>row.id!==id);
  selected.delete(id);
  if(currentId===id){
    currentId=null;
    if($('#detail-dialog').open)$('#detail-dialog').close();
  }
  hostedInvoicesRevision=null;
  render();
}

function confirmDeleteOrder(o){
  const confirmDialog=document.createElement('dialog');
  confirmDialog.className='order-delete-dialog';
  confirmDialog.dir='ltr';
  confirmDialog.setAttribute('aria-labelledby','delete-order-title');
  confirmDialog.setAttribute('aria-describedby','delete-order-item');
  confirmDialog.innerHTML=`<h2 id="delete-order-title">Delete order ${esc(o.reference)}?</h2>
    <p id="delete-order-item" dir="auto">${esc(o.book)}</p>
    <p>This removes the entire order from the shop.</p>
    <p role="alert" class="error" hidden></p><div class="order-confirm-actions">
    <button type="button" class="secondary" data-cancel autofocus>Cancel</button>
    <button type="button" class="order-delete-confirm" data-delete>Delete order</button></div>`;
  document.body.append(confirmDialog);
  const cancel=confirmDialog.querySelector('[data-cancel]'), remove=confirmDialog.querySelector('[data-delete]');
  cancel.onclick=()=>confirmDialog.close();
  confirmDialog.oncancel=e=>{if(remove.disabled)e.preventDefault();};
  confirmDialog.onclose=()=>confirmDialog.remove();
  remove.onclick=async()=>{
    remove.disabled=cancel.disabled=true;
    try{
      const result=await api('/api/orders/'+encodeURIComponent(o.id),{action:'delete',version:o.version});
      if(!result.deleted||result.id!==o.id)throw Error('Deletion could not be confirmed. Refresh the order before retrying.');
      confirmDialog.close();
      forgetOrder(o.id);
      toast(o.reference+' deleted');
    }catch(error){
      if(error.status===404){
        confirmDialog.close();
        forgetOrder(o.id);
        toast('This order has already been removed.');
      }else if(error.status===409){
        confirmDialog.close();
        await refreshStaleOrder(o);
        toast('This order changed. Review it before deleting.');
      }else{
        const message=confirmDialog.querySelector('[role=alert]');
        message.textContent=error.message;
        message.hidden=false;
        remove.disabled=cancel.disabled=false;
        cancel.focus();
      }
    }
  };
  confirmDialog.showModal();
  cancel.focus();
}

async function refreshStaleOrder(o){
  try{
    await load();
    render();
    if(orders.some(row=>row.id===o.id))showDetail(o.id);
    else forgetOrder(o.id);
  }catch(error){toast(error.message);}
}

async function update(o,action,extra={}){
  let updated;
  try{updated=await api('/api/orders/'+encodeURIComponent(o.id),{action,version:o.version,...extra});}
  catch(error){
    if(error.status===404)forgetOrder(o.id);
    if(error.status===409)await refreshStaleOrder(o);
    toast(error.message);
    return false;
  }
  ++loadNumber;
  orders=orders.map(row=>row.id===updated.id?updated:row);
  if(!inOrderTab(updated))selected.delete(updated.id);
  render();
  if(action==='collect' && tab!=='collected'){
    currentId=null;
    if($('#detail-dialog').open)$('#detail-dialog').close();
    toast(updated.reference+' moved to Completed');
  }else{
    showDetail(updated.id);
    toast('Order saved');
  }
  return true;
}
function editForm(o){if(o.productType&&o.productType!=='book')return openCustomSheet(o.productType,o);$('#detail-work').innerHTML=`<form id="edit-form" class="card"><h3>Edit order details</h3><div class="form-grid">${['customer','book','phone','email','owner','isbn'].map(k=>`<label>${k[0].toUpperCase()+k.slice(1)}<input name="${k}" value="${esc(o[k])}" ${['customer','book','owner'].includes(k)?'required':''} ${k==='email'?'type="email"':''}></label>`).join('')}<label>Pickup location${pickupSelect(o.location)}</label><label>Quantity<input name="quantity" type="number" min="1" max="10000" value="${o.quantity}" required></label>${paymentBox(o)}<label>Notify by<select name="channel">${['SMS','WhatsApp','Email','None'].map(c=>`<option ${c===o.channel?'selected':''}>${c}</option>`).join('')}</select></label>${customEditFields(o)}<label class="wide">Notes<textarea name="notes">${esc(o.notes)}</textarea></label></div><button class="primary">Save changes</button></form>`;if((o.productType||'book')==='book')bookTextDirection($('#edit-form'));bindPaymentBox($('#edit-form'));bindOrderSuggestions($('#edit-form'));$('#edit-form').onsubmit=async e=>{e.preventDefault();const data=Object.fromEntries(new FormData(e.target));data.quantity=Number(data.quantity);data.depositAmount=Number(data.depositAmount||(data.payment==='Paid'?o.depositAmount:0)||0);if(o.productType&&o.productType!=='book')readCustomForm(e.target,data);await update(o,'edit',data);};}
function manualStatusForm(o){
  const pane=$('#status-options'),trigger=$('#change-order-status');
  const opening=pane.hidden;
  pane.hidden=!opening;
  trigger.setAttribute('aria-expanded',String(opening));
  if(!opening)return;
  const stages=[['new','To order'],['ordered','Ordered'],['dispatched','On the way'],['received','In the shop']];
  const ready=['received','notified'].includes(o.status);
  if(o.kind==='Customer' && ready)stages.push(['notified','Customer notified']);
  if(o.status==='collected' || (ready && !needsCollectionPayment(o)))stages.push(['collected',o.kind==='Stock'?'Shelved':'Collected']);
  pane.innerHTML=`<div class="quick-status-options" role="group" aria-label="Set order status">
    ${stages.map(([stage,label])=>`<button type="button" class="secondary" data-status="${stage}" ${stage===o.status?'disabled aria-current="step"':''}>${esc(label)}</button>`).join('')}
    </div>${ready&&needsCollectionPayment(o)?'<p>Mark paid in full to enable collection.</p>':''}`;
  const buttons=[...pane.querySelectorAll('[data-status]')];
  for(const b of buttons)b.onclick=async()=>{
    buttons.forEach(button=>button.disabled=true);
    const saved= b.dataset.status==='collected' ? await update(o,'collect') :
      await update(o,'status',{status:b.dataset.status,worker:authUser?.name||'Shop counter'});
    if(!saved && pane.isConnected)buttons.forEach(button=>button.disabled=button.dataset.status===o.status);
  };
  buttons.find(button=>!button.disabled)?.focus();
}
function draftForm(o){if(o.productType&&o.productType!=='book')return customDraft(o);const subject=o.reference+' — Supplier follow-up';const text=DeliveryChain.supplierFollowup(o);
$('#detail-work').innerHTML=`<section class="card"><h3>Supplier email draft</h3><p>Copy this draft if you want to email the supplier.</p><label class="field-label">Subject<input class="note-input" dir="ltr" id="draft-subject" value="${esc(subject)}"></label><label class="field-label">Message<textarea class="note-input" dir="ltr" id="draft-body" rows="12">${esc(text)}</textarea></label><label class="field-label">Damage photo (optional)<input id="damage-photo" type="file" accept="image/*" capture="environment"></label><img id="photo-preview" class="photo-preview" alt="Damage photo preview" hidden><p class="photo-note">Photo preview only: not uploaded, saved or attached to Gmail in this version.</p><button class="secondary" id="copy-draft">Copy draft</button></section>`;$('#copy-draft').onclick=async()=>{try{await navigator.clipboard.writeText($('#draft-subject').value+'\n\n'+$('#draft-body').value);toast('Draft copied. Attach the photo yourself when sending.');}catch{toast('Select the draft text to copy it.');}};let objectUrl;$('#damage-photo').onchange=e=>{const file=e.target.files[0];if(!file)return;if(!file.type.startsWith('image/'))return toast('Choose an image file.');if(objectUrl)URL.revokeObjectURL(objectUrl);objectUrl=URL.createObjectURL(file);$('#photo-preview').src=objectUrl;$('#photo-preview').hidden=false;};}
function customerMessagingUrl(channel, recipient, message) {
  let phone = recipient.trim().replace(/[\s().-]/g, '');
  if (phone.startsWith('00')) phone = '+' + phone.slice(2);
  else if (/^0[1-9]\d{7,8}$/.test(phone)) phone = '+32' + phone.slice(1);
  if (!/^\+[1-9]\d{7,14}$/.test(phone) || !message.trim()) return '';
  const body = encodeURIComponent(message);
  if (channel === 'WhatsApp') return 'https://wa.me/' + phone.slice(1) + '?text=' + body;
  if (channel === 'SMS') return 'sms:' + phone + '?body=' + body;
  return '';
}
function customerMessage(o,channel){const directSms=hostedStorage&&channel==='SMS';document.querySelectorAll('[data-customer-channel]').forEach(button=>{const chosen=button.dataset.customerChannel===channel;button.className=chosen?'primary':'secondary';button.setAttribute('aria-pressed',String(chosen));});const ready=['received','notified'].includes(o.status),message=ready?`Hello, your order ${o.reference} (${o.book}) is ready for collection at ${o.location||'the shop'}. Thank you!`:`Hello, an update on your order ${o.reference} (${o.book}): ${DeliveryChain.stage(o).text.replace(' · Manual','')}. Thank you!`;$('#detail-work').innerHTML=`<section class="card" id="customer-message"><h3>${esc(channel)} to customer</h3><p class="hint">${channel==='Email'?'Copy this draft into your email app.':directSms?'Review the recipient and message. Press Verzenden to send one SMS via Textmagic.':'Review the number and message, then press Send in your messaging app. Use +country code for international numbers.'}</p><label class="field-label">${channel==='Email'?'Customer email':'Customer phone number'}<input class="note-input" name="recipient" type="${channel==='Email'?'email':'tel'}" dir="ltr" value="${esc(channel==='Email'?o.email||'':o.phone||'')}" placeholder="${channel==='Email'?'Enter customer email':'Enter customer phone number'}"></label>${channel==='Email'?`<label class="field-label">Subject<input class="note-input" id="customer-message-subject" dir="auto" value="${esc('Your order '+o.reference)}"></label>`:''}<label class="field-label">Message<textarea class="note-input" id="customer-message-body" rows="5" dir="auto">${esc(message)}</textarea></label><button class="primary" id="copy-customer-message">Copy message</button>${channel==='Email'?'':'<button class="primary" id="open-customer-message">'+(directSms?'Verzenden via Textmagic':channel==='SMS'?'Open text message':'Open WhatsApp')+'</button><p role="alert" id="customer-contact-error"></p>'}</section>`;const openMessage=$('#open-customer-message');
if(openMessage)openMessage.onclick=async()=>{
  const url=customerMessagingUrl(channel,$('#customer-message [name="recipient"]').value,$('#customer-message-body').value);
  const error=$('#customer-contact-error');
  if(!url){error.textContent='Enter a valid phone number and a message. For example, use +32 followed by the number without its leading zero.';return;}
  error.textContent='';
  if(directSms){
    const text=$('#customer-message-body').value;
    if(text.length>918){error.textContent='Use up to 918 characters.';return;}
    openMessage.disabled=true;
    const requestId=openMessage.dataset.requestId ||= crypto.randomUUID();
    try{
      await api('/api/textmagic/send',{orderId:o.id,recipient:url.slice(4,url.indexOf('?')),text,requestId});
      error.textContent='Accepted by Textmagic for sending.';
    }catch(problem){error.textContent=problem.message;openMessage.disabled=false;}
    return;
  }
  if(channel==='WhatsApp')window.open(url,'_blank','noopener,noreferrer');
  else window.location.href=url;
};
$('#copy-customer-message').onclick=async()=>{const subject=$('#customer-message-subject')?.value;try{await navigator.clipboard.writeText((subject?'Subject: '+subject+'\n\n':'')+$('#customer-message-body').value);toast('Message copied. No message sent; order status unchanged.');}catch{toast('Select and copy the message text.');}};$('#customer-message').scrollIntoView({block:'nearest',behavior:'smooth'});}
function notificationPreview(rows){const ready=rows.filter(o=>o.status==='received'&&o.kind==='Customer');const destination=$('#detail-dialog').open?$('#detail-work'):null;const html=`<section class="card"><h3>Batch notification · simulation</h3><p>${ready.length} ready customer order(s). ${rows.length-ready.length} selected order(s) not eligible.</p><p class="hint">No SMS, WhatsApp or email will be sent. This tests the workflow only; missing contact details do not block this simulation.</p>${ready.map(o=>`<div class="follow-item"><div><strong>${esc(o.customer)} · ${esc(o.channel)}</strong><small>Hi ${esc(o.customer)}, your order ${esc(o.reference)} is ready for collection at ${esc(o.location||'the shop')}. Thank you!</small></div></div>`).join('')}<button class="primary" id="confirm-simulation" ${!ready.length?'disabled':''}>Record ${ready.length} sample notification(s)</button></section>`;
if(destination)destination.innerHTML=html;else{$('#detail-content').innerHTML=`<div class="modal-heading"><h2 id="order-detail-title">Notify customers</h2><button class="close" data-close="detail-dialog" aria-label="Close">×</button></div><div class="detail-body">${html}</div>`;$('#detail-dialog').showModal();bindClose();}
$('#confirm-simulation').onclick=async e=>{e.target.disabled=true;let n=0;try{for(const o of ready){await api('/api/orders/'+o.id,{action:'notify',version:o.version});n++;}await load();selected.clear();render();$('#detail-dialog').close();toast(`${n} sample notifications recorded. No messages were sent.`);}catch(err){await load();render();$('#detail-dialog').close();toast(`${n} recorded. ${err.message}`);}};
}
function batchNotify(){notificationPreview(orders.filter(o=>selected.has(o.id)));}
const pickupLocations=['Judaica Plus','Tiferes'];
function pickupSelect(value,label='Pickup location'){return `<select name="location" aria-label="${esc(label)}" required><option value="">Choose location</option>${pickupLocations.map(name=>`<option value="${name}" ${value===name?'selected':''}>${name}</option>`).join('')}</select>`;}
function customerSticker(book,customer,location){return `<div class="label"><h2 dir="auto">${esc(customer)}</h2><p dir="auto">${esc(book)}</p><p class="sticker-location" dir="auto">${esc(location)}</p></div>`;}
function printLabels(rows){if(!rows.length)return toast('Select orders to print stickers.');if(rows.some(o=>!pickupLocations.includes(o.location)))return toast('Edit each order and choose Judeicapelos or Tiferes as the pickup location before printing.');const count=rows.reduce((n,o)=>n+o.quantity,0);if(count>500)return toast('Print at most 500 stickers at a time.');$('#print-area').innerHTML=rows.flatMap(o=>Array.from({length:o.quantity},()=>customerSticker(o.book,o.customer,o.location))).join('');showPrintPreview();}
function bindClose(){document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>$('#'+b.dataset.close).close());}
$('#today').textContent=new Date().toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'long',timeZone:'Europe/Brussels'});
document.querySelectorAll('#nav button').forEach(b=>b.onclick=()=>go(b.dataset.view));
$('#new-order').onclick=()=>{if(['staff','chat'].includes(view))return newTeamTask();if(view==='deliveries')return uploadInvoice();if(productViews[view]&&productViews[view]!=='book')return openCustomSheet(productViews[view]);$('#order-form').reset();$('#product-type').value=productViews[view]||'book';$('#product-type').parentElement.hidden=true;$('#order-dialog').dir='rtl';$('#order-dialog h2').textContent=$('#new-order').textContent.replace('＋ ','');setCustomFields();refreshSupplierInputs();attachSupplierAdders($('#order-form'));bindOrderSuggestions($('#order-form'));if($('#product-type').value==='book')bookTextDirection($('#order-form'));$('#form-error').textContent='';$('#order-dialog').showModal();};
$('#connections-button').onclick=$('#notice-connections').onclick=()=>openConnections();bindClose();
$('#order-form').onsubmit=async e=>{e.preventDefault();const submit=e.target.querySelector('[type=submit]');submit.disabled=true;const data=Object.fromEntries(new FormData(e.target));data.quantity=Number(data.quantity);data.depositAmount=Number(data.depositAmount||0);try{readCustomForm(e.target,data);const o=await api('/api/orders',data);await load();view=orderView(o);history.replaceState(null,'','#'+view);tab='open';query='';supplier='';payment='';render();$('#order-dialog').close();showDetail(o.id);toast('New order saved');}catch(err){$('#form-error').textContent=err.message;}finally{submit.disabled=false;}};
(async()=>{try{if(window.shopReady)await window.shopReady;const status=await api('/api/auth/status');hostedStorage=status.storage==='supabase';authIsDemo=!!status.demo;$('.sample-pill').textContent=authIsDemo?'SAMPLE DATA':'SHARED SHOP';if(status.user)setIdentity(status);await load();await go(view);}catch(e){$('#content').innerHTML='<div class="card"><h3>Could not load your orders</h3><p>Check that the app server is running, then refresh. Your records have not been changed.</p></div>';$('#save-status').textContent='Connection unavailable';}})();
setInterval(async()=>{if(pollBusy||document.body.classList.contains('auth-locked')||document.hidden||document.querySelector('dialog[open]')||document.activeElement?.matches('input,textarea,select'))return;pollBusy=true;try{await load();render();}catch{$('#save-status').textContent='Reconnecting…';}finally{pollBusy=false;}},15000);

function renderInbox(){
 const st=gmailStatus;$('#content').innerHTML=`<section class="card"><div class="card-heading"><h3>Shop mailboxes</h3><button class="secondary" id="refresh-mailboxes">Refresh status</button><button class="primary" id="check-supplier-mail">Check supplier updates</button></div><p>Read supplier emails and create reply drafts in the receiving account. This app has no send-email function.</p>${st?.configured?`<p class="hint">${st.scheduled?(st.lastScheduledCheck?'Last scheduled check: '+esc(timestamp(st.lastScheduledCheck))+(st.lastScheduledErrors?' · review needed':''):'Scheduled checks enabled; no completed run recorded yet.'):'Automatic checks are off. Use Check supplier updates to scan.'}</p>`:''}<p class="hint" id="supplier-mail-review" role="status"></p>${!st?'<p>Loading connection status…</p>':''}${st&&!st.configured?'<p class="hint">Google app setup is required: an OAuth client ID, client secret and registered callback address. Your Gmail chat plugin is separate. These mailboxes are not connected yet.</p>':''}<div class="mailbox-grid">${(st?.accounts||[]).map(a=>`<div class="integration"><b>${esc(a.email)}</b><span>${a.connected?'Authorised':'Not connected'}</span><p>${a.connected?'Google permission saved for this mailbox.':'Approve this Google account once to enable reading and draft creation.'}</p><button class="secondary" data-gmail-connect="${esc(a.email)}" ${!st?.configured?'disabled':''}>${a.connected?'Reconnect Google account':'Connect Google account'}</button></div>`).join('')}${st&&!st.accounts?.length?'<p>No mailbox list is configured on this server yet.</p>':''}</div></section><section class="card inbox-search"><h3>Find a supplier email</h3><form id="gmail-search" class="toolbar"><label class="search"><input name="query" aria-label="Supplier email search" required placeholder="Supplier name, email or order reference"></label><select name="email" aria-label="Search mailbox"><option value="">All authorised mailboxes</option>${(st?.accounts||[]).filter(a=>a.connected).map(a=>`<option>${esc(a.email)}</option>`).join('')}</select><button class="primary" ${!st?.accounts?.some(a=>a.connected)?'disabled':''}>Search emails</button></form><p class="hint">Searching does not mark messages read. Email content is shown as plain text. Order-reference matches are suggestions for staff to review.</p><div id="gmail-results">${gmailResults.map((m,i)=>{const refs=(m.subject+' '+m.text).match(/\bTF-\d+\b/g)||[];const matches=orders.filter(o=>refs.includes(o.reference));return `<div class="follow-item"><span class="follow-icon">✉</span><div><strong>${esc(m.subject||'(No subject)')}</strong><small>${esc(m.mailbox)} · ${esc(m.from)}<br>${matches.length?'Possible order: '+matches.map(o=>esc(o.reference)).join(', '):'No exact order reference matched — review manually'}</small></div><button data-gmail-message="${i}">Read & draft →</button></div>`;}).join('')}</div></section>`;
 $('#check-supplier-mail').onclick=async()=>{const button=$('#check-supplier-mail');button.disabled=true;try{const result=await api('/api/gmail/sync',{});await load();const review=$('#supplier-mail-review');if(review)review.textContent=result.reviewOrders?.length?'Orders to review: '+result.reviewOrders.join(', ')+'. Uncertain links did not change order status.':'';toast(result.notice||`${result.updated} order(s) updated · ${result.review} email match(es) for review${result.errors.length?' · '+result.errors[0].error:''}`);}catch(error){toast(error.message);}finally{button.disabled=false;}};
 $('#refresh-mailboxes').onclick=refreshMailboxes;
 document.querySelectorAll('[data-gmail-connect]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{const r=await api('/api/gmail/connect?email='+encodeURIComponent(b.dataset.gmailConnect));location.assign(r.url);}catch(e){toast(e.message);b.disabled=false;}});
 $('#gmail-search').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target),mailboxes=f.get('email')?[f.get('email')]:(gmailStatus?.accounts||[]).filter(a=>a.connected).map(a=>a.email);const button=e.target.querySelector('button');button.disabled=true;try{const results=await Promise.allSettled(mailboxes.map(email=>hostedStorage?api('/api/gmail/messages',{email,query:f.get('query')}):api('/api/gmail/messages?'+new URLSearchParams({email,query:f.get('query')}))));gmailResults=results.filter(r=>r.status==='fulfilled').flatMap(r=>r.value.messages);renderInbox();const failed=results.filter(r=>r.status==='rejected');if(failed.length)toast(failed[0].reason.message);else if(!gmailResults.length)toast('No matching emails found.');else toast('Showing up to '+(hostedStorage?5:20)+' matching emails per mailbox.');}catch(err){toast(err.message);}finally{if(button.isConnected)button.disabled=false;}};
 document.querySelectorAll('[data-gmail-message]').forEach(b=>b.onclick=()=>showGmailMessage(gmailResults[Number(b.dataset.gmailMessage)]));
 if(!st)refreshMailboxes();
}
async function refreshMailboxes(){try{gmailStatus=await api('/api/gmail/status');if(view==='inbox')renderInbox();}catch(e){if(view==='inbox'){$('#content').innerHTML='<section class="card"><h3>Mailbox access is not available here</h3><p>'+esc(e.message)+'</p><p>Use the server version after Google setup; the public trial cannot access email.</p></section>';}}}
async function showGmailMessage(m){if(hostedStorage&&m.preview){try{m=await api('/api/gmail/message?'+new URLSearchParams({email:m.mailbox,id:m.id}));}catch(error){toast(error.message);return;}}$('#gmail-detail').innerHTML=`<div class="modal-heading"><div><div class="eyebrow">${esc(m.mailbox)}</div><h2>${esc(m.subject||'Supplier email')}</h2></div><button class="close" data-close="gmail-dialog" aria-label="Close">×</button></div><div class="form-body"><p>From: ${esc(m.from)}</p><pre class="draft mail-body">${esc(m.text||m.snippet||'No plain-text content. Open this email in Gmail to view its attachments or formatting.')}</pre>${(m.invoiceAttachments||[]).map((a,i)=>`<button type="button" class="secondary" data-mail-invoice="${i}">Read invoice: ${esc(a.name)}</button>`).join('')}<form id="gmail-draft"><label class="field-label">Draft reply<textarea class="note-input" name="body" required rows="7" placeholder="Write the follow-up you want to save in Gmail…"></textarea></label><p class="hint">Creates a real draft in ${esc(m.mailbox)}, attached to this email thread. It will not send the email.</p><button class="primary">Save draft in Gmail</button></form></div>`;$('#gmail-dialog').showModal();bindClose();document.querySelectorAll('[data-mail-invoice]').forEach(button=>button.onclick=async()=>{const part=m.invoiceAttachments[Number(button.dataset.mailInvoice)];if(!part)return;button.disabled=true;try{const res=await api('/api/gmail/invoice-attachment?'+new URLSearchParams({email:m.mailbox,id:m.id,part:part.partId}));const base64=res.data.replace(/-/g,'+').replace(/_/g,'/');const file=new File([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],res.name,{type:res.mimeType});$('#gmail-dialog').close();uploadInvoice(file);}catch(e){toast(e.message);button.disabled=false;}});$('#gmail-draft').onsubmit=async e=>{e.preventDefault();const b=e.target.querySelector('button');b.disabled=true;try{await api('/api/gmail/drafts',{email:m.mailbox,messageId:m.id,body:new FormData(e.target).get('body')});$('#gmail-dialog').close();toast('Draft saved in '+m.mailbox+'. No email sent.');}catch(err){toast(err.message);b.disabled=false;}};}

let invoices=[],invoiceFilter='all',invoiceSearch='',invoiceWorker='Shop team';
async function refreshInvoices(){if(hostedStorage&&hostedInvoicesRevision===sharedRevision)return;invoices=await api('/api/invoices');if(hostedStorage)hostedInvoicesRevision=sharedRevision;}
async function renderInvoiceDesk(){try{await refreshInvoices();if(view!=='deliveries')return;const rows=invoices.filter(o=>(invoiceFilter==='all'||invoiceFilter==='open'&&o.status!=='checked'||invoiceFilter==='issues'&&o.status==='checked'&&(DeliveryModel.totals(o).missing||DeliveryModel.totals(o).damaged))&&`${o.number} ${o.supplier}`.toLowerCase().includes(invoiceSearch.toLowerCase()));$('#content').innerHTML=`${hostedStorage?'<section id="delivery-suggestions" class="panel"></section>':''}<div class="notice"><span>▣</span><span><strong>Invoice check-in · supplier records only.</strong> Check the complete invoice, including shop stock. Good items from a finished check update linked customer orders. Supplier drafts contain no customer details.</span></div><section class="panel"><div class="tabs">${[['all','All invoices'],['open','Waiting / in progress'],['issues','Checked with issues']].map(([id,label])=>`<button data-invoice-filter="${id}" class="${invoiceFilter===id?'active':''}">${label}</button>`).join('')}</div><div class="toolbar"><label class="search"><span>⌕</span><input id="invoice-search" aria-label="Find invoice" placeholder="Find invoice number or supplier…" value="${esc(invoiceSearch)}"></label>${authIsDemo?'<span class="hint compact-hint">Sample invoices are ready to try.</span>':''}</div><div class="table-wrap"><table><thead><tr><th>Invoice</th><th>Supplier</th><th>Expected</th><th>Invoiced</th><th>Progress</th><th>Result</th><th></th></tr></thead><tbody>${rows.map(o=>{const t=DeliveryModel.totals(o);return `<tr><td><button class="order-link" data-invoice="${o.id}"><strong>${esc(o.number)}</strong><span class="subtext">${o.lines.length} invoice lines</span></button></td><td>${esc(o.supplier)}</td><td>${date(o.expectedDate)}</td><td>${t.invoiced} units</td><td>${o.lines.length-t.unchecked} / ${o.lines.length} lines checked</td><td><span class="badge ${o.status==='checked'?(t.missing||t.damaged?'orange':'green'):o.status==='checking'?'blue':''}">${o.status==='checked'?(t.missing||t.damaged?'Checked · discrepancies':'Checked · complete'):o.status==='checking'?'Unpacking':'Awaiting delivery'}</span></td><td><button class="secondary" data-invoice-labels="${o.id}">Customer labels</button> <button class="secondary" data-invoice="${o.id}">${o.status==='checked'?'Review check-in':'Open invoice →'}</button></td></tr>`;}).join('')||'<tr><td colspan="7" class="empty">No invoices match. Use New invoice to enter one.</td></tr>'}</tbody></table></div></section><p class="hint">Finish the delivery check once. Linked customer orders update automatically; then notify customers from their orders.</p>`;
if (hostedStorage) void checkDeliverySuggestions();
document.querySelectorAll('[data-invoice-labels]').forEach(b=>b.onclick=()=>openInvoiceLabels(b.dataset.invoiceLabels));document.querySelectorAll('[data-invoice]').forEach(b=>b.onclick=()=>openInvoice(b.dataset.invoice));document.querySelectorAll('[data-invoice-filter]').forEach(b=>b.onclick=()=>{invoiceFilter=b.dataset.invoiceFilter;renderInvoiceDesk();});$('#invoice-search').oninput=e=>{invoiceSearch=e.target.value;const cursor=e.target.selectionStart;renderInvoiceDesk().then(()=>{if($('#invoice-search')){$('#invoice-search').focus();$('#invoice-search').setSelectionRange(cursor,cursor);}});};}catch(e){toast(e.message);}}
function showInvoiceDialog(html){$('#invoice-content').innerHTML=html;if(!$('#invoice-dialog').open)$('#invoice-dialog').showModal();bindClose();}
function invoiceHeader(title,subtitle='SUPPLIER DELIVERY CHECK-IN'){return `<div class="modal-heading"><div><div class="eyebrow">${esc(subtitle)}</div><h2>${esc(title)}</h2></div><button class="close" data-close="invoice-dialog" aria-label="Close">×</button></div>`;}
async function readEvidence(file,pdf=false,context={scope:'shop'}){if(!file)return null;if(file.size>(pdf?4000000:1000000))throw Error(pdf?'Choose an invoice smaller than 4 MB.':'Choose an image smaller than 1 MB.');if(!['image/jpeg','image/png','image/webp',...(pdf?['application/pdf']:[])].includes(file.type))throw Error('Choose a JPG, PNG, WebP image'+(pdf?' or PDF':'')+'.');if(hostedStorage){const upload=await api('/api/uploads',{name:file.name,type:file.type,size:file.size,...context});const response=await fetch(upload.url,{method:'PUT',headers:{'Content-Type':file.type},body:file});if(!response.ok)throw Error('Could not upload this file. Please try again.');return api('/api/uploads/'+upload.id+'/complete',{});}return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve({name:file.name,data:r.result});r.onerror=()=>reject(Error('Could not read this file.'));r.readAsDataURL(file);});}
function newInvoice(){showInvoiceDialog(invoiceHeader('Register a supplier invoice')+`<form id="invoice-new-form"><div class="form-body"><p>Enter every invoiced item, including stock-only goods. Nothing is copied from customer orders.</p><div class="form-grid"><label>Supplier<input name="supplier" required placeholder="Supplier name"></label><label>Invoice number<input name="number" required placeholder="Supplier invoice reference"></label><label>Invoice date<input name="invoiceDate" type="date" value="${new Date().toISOString().slice(0,10)}" required></label><label>Expected arrival<input name="expectedDate" type="date" value="${new Date().toISOString().slice(0,10)}" required></label><label>Worker<input name="worker" value="${esc(invoiceWorker)}" required></label><label>Original invoice (optional)<input name="original" type="file" accept="application/pdf,image/jpeg,image/png,image/webp"></label></div><h3>Invoice contents</h3><p>Quantity means units shown on the invoice, not customer reservations.</p><div id="invoice-new-lines"></div><button type="button" id="invoice-add-line" class="secondary">＋ Add invoice item</button><p class="error" id="invoice-new-error" role="alert"></p></div><div class="modal-footer"><button class="primary">Save invoice</button></div></form>`);attachSupplierAdders($('#invoice-new-form'));const add=()=>{const row=document.createElement('div');row.className='invoice-entry';row.innerHTML='<label>Code<input name="code" placeholder="SKU / ISBN"></label><label>Item title<input name="title" placeholder="Book or product" required></label><label>Qty<input name="quantity" type="number" min="1" max="10000" value="1" required></label><button type="button" class="close" aria-label="Remove item">×</button>';row.querySelector('button').onclick=()=>row.remove();$('#invoice-new-lines').append(row);};add();$('#invoice-add-line').onclick=add;$('#invoice-new-form').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);const button=e.target.querySelector('.primary');button.disabled=true;try{const originalFile=await readEvidence(f.get('original')?.size?f.get('original'):null,true);const lines=[...document.querySelectorAll('.invoice-entry')].map(row=>({code:row.querySelector('[name=code]').value,title:row.querySelector('[name=title]').value,quantity:Number(row.querySelector('[name=quantity]').value)}));const o=await api('/api/invoices',{number:f.get('number'),supplier:f.get('supplier'),invoiceDate:f.get('invoiceDate'),expectedDate:f.get('expectedDate'),worker:f.get('worker'),originalFile,lines});invoiceWorker=f.get('worker');await refreshInvoices();openInvoice(o.id);if(view==='deliveries')renderInvoiceDesk();toast('Invoice saved separately from customer orders');}catch(err){$('#invoice-new-error').textContent=err.message;}finally{if(button.isConnected)button.disabled=false;}};}
async function changeInvoice(o,action,extra={}){try{const result=await api('/api/invoices/'+o.id,{action,version:o.version,worker:invoiceWorker,...extra});await refreshInvoices();if(view==='deliveries')renderInvoiceDesk();openInvoice(result.id);await load();toast(action==='finish'?'Delivery checked · '+(result.linkedOrdersUpdated||0)+' customer order(s) updated':'Invoice saved');return true;}catch(e){toast(e.message);return false;}}
function openInvoice(id){const o=invoices.find(x=>x.id===id);if(!o)return;const t=DeliveryModel.totals(o),editing=o.status==='checking';let evidence=new Map(o.lines.map(l=>[l.id,[...l.photos]]));showInvoiceDialog(invoiceHeader(o.number,o.supplier+' · INVOICE CHECKLIST · NO CUSTOMER DATA')+`<div class="detail-body"><div class="invoice-summary"><div><small>Invoiced</small><strong>${t.invoiced}</strong></div><div><small>Good received</small><strong>${t.good}</strong></div><div><small>Damaged</small><strong>${t.damaged}</strong></div><div><small>Missing · checked lines</small><strong>${t.missing}</strong></div><div><small>Unchecked lines</small><strong>${t.unchecked}</strong></div></div><div class="detail-actions"><button type="button" class="primary" id="invoice-customer-labels">Customer packing list & labels →</button></div><div class="invoice-meta"><span>Invoice date: ${date(o.invoiceDate)} · Expected: ${date(o.expectedDate)}</span><label>Checking worker <input id="invoice-worker" value="${esc(invoiceWorker)}" required></label>${o.originalFile?`<a class="secondary" href="${esc(o.originalFile.data)}" download="${esc(o.originalFile.name)}">Download original invoice</a>`:''}</div>${o.status==='awaiting'?'<p class="hint">Start when this delivery arrives. Every invoice line must be checked before completion.</p><button id="start-invoice" class="primary">Start unpacking this invoice →</button>':''}${o.status==='checked'?`<p class="hint">Completed ${timestamp(o.completedAt)}. This result is saved; later reviews preserve every previous completed check.</p><div class="detail-actions"><button class="secondary" id="review-invoice">Reopen for a correction / replacement</button><button class="secondary" id="print-checklist">Print check-in report</button></div>`:''}<form id="invoice-check-form"><div class="table-wrap"><table class="invoice-check"><thead><tr><th>Checked</th><th>Item / code</th><th>Expected quantity</th><th>Good received</th><th>Damaged</th><th>Result</th><th>Notes & evidence</th></tr></thead><tbody>${o.lines.map(l=>`<tr data-invoice-line="${l.id}"><td><input type="checkbox" name="checked" aria-label="Checked ${esc(l.title)}" ${l.checked?'checked':''} ${!editing?'disabled':''}></td><td><strong dir="auto">${esc(l.title)}</strong><small class="subtext">${esc(l.code)}</small>${editing?'<button type="button" class="text-button" data-full="'+l.id+'">All received ✓</button>':''}</td><td>${l.quantity}</td><td><input name="good" aria-label="Good received ${esc(l.title)}" type="number" min="0" max="${l.quantity}" value="${l.good}" ${!editing?'disabled':''}></td><td><input name="damaged" aria-label="Damaged ${esc(l.title)}" type="number" min="0" max="${l.quantity}" value="${l.damaged}" ${!editing?'disabled':''}></td><td class="invoice-missing">${!l.checked?'Unchecked':l.quantity-l.good-l.damaged>0?(l.quantity-l.good-l.damaged)+' missing':l.damaged?l.damaged+' damaged':'Complete ✓'}</td><td><textarea name="notes" aria-label="Notes ${esc(l.title)}" ${!editing?'disabled':''} placeholder="Condition, shortage…">${esc(l.notes)}</textarea><div class="invoice-photos">${l.photos.map(p=>`<img src="${esc(p.data)}" alt="${esc(p.name)}" class="evidence-photo">`).join('')}</div>${editing?`<input type="file" name="photo" aria-label="Damage photo ${esc(l.title)}" accept="image/jpeg,image/png,image/webp" capture="environment"><small class="subtext">${l.photos.length} saved photo(s) · max 3</small>`:''}</td></tr>`).join('')}</tbody></table></div>${editing?'<p class="hint">Enter the number of good items you counted, then tick Checked. Expected 25 and received 24 means 1 missing; received 25 means Complete. Record damaged items separately. Unchecked is not missing. “All received” fills the complete good quantity for that line.</p><div class="detail-actions"><button type="button" class="secondary" id="mark-unchecked-missing">Mark remaining unchecked lines as missing</button><button type="submit" class="secondary" id="save-invoice-progress">Save progress</button><button type="button" class="primary" id="finish-invoice">Finish invoice check-in →</button></div>':''}</form><div id="invoice-review-form"></div>${o.status==='checked'?`<p class="chain-saved">✓ Delivery check saved. ${o.linkedOrderCount?o.linkedOrderCount+' linked customer order(s) now reflect this check.':'No linked customer orders. Use Customer packing list & labels if any items are for customers.'}</p>`+invoiceDraftPanel(o):''}<h3>Saved check-in history</h3><div class="timeline">${[...o.history].reverse().map(h=>`<div class="event"><p>${esc(h.text)}</p><small>${timestamp(h.at)} · ${esc(h.by)}</small></div>`).join('')}</div>${o.reviews.length?`<details><summary>Review previous completed checks (${o.reviews.length})</summary>${o.reviews.map((r,i)=>`<div class="card saved-review"><strong>Check ${i+1} · ${timestamp(r.at)} · ${esc(r.by)}</strong><p>${r.totals.good} good · ${r.totals.missing} missing · ${r.totals.damaged} damaged</p>${r.lines.map(l=>`<p>${esc(l.code)} ${esc(l.title)} — good ${l.good}, damaged ${l.damaged}, missing ${l.quantity-l.good-l.damaged}${l.notes?' · '+esc(l.notes):''}</p>${l.photos.map(p=>`<img class="evidence-photo" src="${esc(p.data)}" alt="${esc(p.name)}">`).join('')}`).join('')}</div>`).join('')}</details>`:''}<form id="invoice-note-form"><label class="field-label">Supplier follow-up / resolution<textarea class="note-input" name="note" placeholder="Supplier promised replacements, credit received…" required></textarea></label><button class="secondary">Save follow-up note</button></form></div>`);
$('#invoice-customer-labels').onclick=()=>openInvoiceLabels(o.id);
$('#invoice-worker').onchange=e=>invoiceWorker=e.target.value;const collect=()=>o.lines.map(l=>{const row=document.querySelector(`[data-invoice-line="${l.id}"]`);return {id:l.id,checked:row.querySelector('[name=checked]').checked,good:Number(row.querySelector('[name=good]').value),damaged:Number(row.querySelector('[name=damaged]').value),notes:row.querySelector('[name=notes]').value,photos:evidence.get(l.id)};});
if($('#start-invoice'))$('#start-invoice').onclick=()=>changeInvoice(o,'start');
if(editing){const recalc=row=>{const l=o.lines.find(l=>l.id===row.dataset.invoiceLine),good=Number(row.querySelector('[name=good]').value),damaged=Number(row.querySelector('[name=damaged]').value);const missing=l.quantity-good-damaged;row.querySelector('.invoice-missing').textContent=!row.querySelector('[name=checked]').checked?'Unchecked':missing<0?'Check quantities':missing>0?missing+' missing':damaged?damaged+' damaged':'Complete ✓';};document.querySelectorAll('[data-invoice-line]').forEach(row=>{row.querySelectorAll('input[type=number],input[type=checkbox]').forEach(input=>input.oninput=()=>recalc(row));const input=row.querySelector('[name=photo]');input.onchange=async()=>{try{const photo=await readEvidence(input.files[0]);const photos=evidence.get(row.dataset.invoiceLine);if(photos.length>=3)throw Error('At most three photos per line.');if(photo)photos.push(photo);const img=document.createElement('img');img.className='evidence-photo';img.alt=photo.name;img.src=photo.data;row.querySelector('.invoice-photos').append(img);toast('Photo ready. Save progress to keep it.');}catch(err){toast(err.message);}};});document.querySelectorAll('[data-full]').forEach(b=>b.onclick=()=>{const row=b.closest('tr'),l=o.lines.find(x=>x.id===b.dataset.full);row.querySelector('[name=good]').value=l.quantity;row.querySelector('[name=damaged]').value=0;row.querySelector('[name=checked]').checked=true;recalc(row);});$('#mark-unchecked-missing').onclick=()=>{const rows=[...document.querySelectorAll('[data-invoice-line]')].filter(row=>!row.querySelector('[name=checked]').checked);if(rows.some(row=>Number(row.querySelector('[name=good]').value)||Number(row.querySelector('[name=damaged]').value)))return toast('Some unchecked lines contain quantities. Check those lines first.');if(rows.length&&!confirm(`Mark ${rows.length} unchecked line(s) as entirely missing?`))return;rows.forEach(row=>{row.querySelector('[name=checked]').checked=true;recalc(row);});};$('#invoice-check-form').onsubmit=async e=>{e.preventDefault();await changeInvoice(o,'save',{lines:collect()});};$('#finish-invoice').onclick=async()=>{const lines=collect();if(lines.some(l=>!l.checked))return toast('Some lines are unchecked. Check them or explicitly mark them missing first.');await changeInvoice(o,'finish',{lines});};}
if($('#review-invoice'))$('#review-invoice').onclick=()=>{$('#invoice-review-form').innerHTML='<form id="reopen-invoice-form" class="card"><label class="field-label">Why are you reopening this check?<textarea class="note-input" name="reason" required placeholder="Replacement arrived, counting correction…"></textarea></label><button class="primary">Reopen and keep previous check</button></form>';$('#reopen-invoice-form').onsubmit=async e=>{e.preventDefault();await changeInvoice(o,'reopen',{reason:new FormData(e.target).get('reason')});};};$('#invoice-note-form').onsubmit=async e=>{e.preventDefault();await changeInvoice(o,'note',{note:new FormData(e.target).get('note')});};
if($('#invoice-copy-draft'))$('#invoice-copy-draft').onclick=async()=>{try{await navigator.clipboard.writeText($('#invoice-draft-text').value);toast('Supplier draft copied. Nothing sent.');}catch{toast('Select the supplier draft text and copy it.');}};
if($('#print-checklist'))$('#print-checklist').onclick=()=>{const area=$('#print-area');area.innerHTML=`<article class="invoice-print"><h2>${esc(o.supplier)} · Invoice ${esc(o.number)}</h2><p>Checked ${timestamp(o.completedAt)} · ${t.good} good, ${t.missing} missing, ${t.damaged} damaged</p><table><thead><tr><th>Code / item</th><th>Invoiced</th><th>Good</th><th>Damaged</th><th>Missing</th></tr></thead><tbody>${o.lines.map(l=>`<tr><td>${esc(l.code)} ${esc(l.title)}</td><td>${l.quantity}</td><td>${l.good}</td><td>${l.damaged}</td><td>${l.quantity-l.good-l.damaged}</td></tr>`).join('')}</tbody></table></article>`;showPrintPreview();};
}
function invoiceDraftPanel(o){const draft=DeliveryModel.draft(o);return `<section class="card invoice-draft"><h3>${draft?'Supplier shortage / damage draft':'Invoice checked · no shortages or damage'}</h3>${draft?`<p>One draft for this entire invoice. No customer names or allocations are included. Gmail is not connected here; copy and review before sending. Saved photos and the original invoice are retained in this check-in, not automatically attached to email.</p><textarea class="note-input" id="invoice-draft-text" rows="12">${esc(draft)}</textarea><button class="secondary" id="invoice-copy-draft">Copy supplier draft</button>`:'<p>All invoiced quantities were received in good condition. No supplier complaint is needed.</p>'}</section>`;}

async function openInvoiceLabels(id){try{await refreshInvoices();await load();const o=invoices.find(x=>x.id===id),allocation=await api('/api/invoice-allocations/'+id);const candidates=orders.filter(order=>order.kind==='Customer'&&order.status!=='collected'&&order.status!=='new'&&order.supplier.toLowerCase()===o.supplier.toLowerCase());showInvoiceDialog(invoiceHeader('Customer items · '+o.number,'LINKED TO CUSTOMER ORDERS')+`<div class="detail-body"><div class="detail-actions"><button class="secondary" id="back-to-supplier">← Delivery checklist</button><button class="primary" id="print-invoice-labels">Print customer stickers</button></div><p>These customer items are linked to this invoice. Print stickers before unpacking. Finishing the delivery checklist updates the customer orders automatically. Good items are assigned in the order shown below.</p><table class="packing-table"><thead><tr><th>Item</th><th>Customer / order</th><th>Reserved</th><th>Here in shop</th><th>Location</th></tr></thead><tbody>${allocation.rows.map(r=>`<tr><td dir="auto">${esc(o.lines.find(l=>l.id===r.lineId)?.title||'')}</td><td>${esc(r.customer)}<small class="subtext">${esc(r.orderReference)}${!r.orderId?' · Labels only · not linked':''}</small></td><td>${r.reserved}</td><td>${r.ready}</td><td>${esc(r.location||'Set location in customer order')}</td></tr>`).join('')||'<tr><td colspan="5">No clear customer match. Link an order below if these goods are for a customer.</td></tr>'}</tbody></table><details class="manual-order-link"><summary>Link a customer order</summary><p>Use this when the invoice names the item differently. Supplier must match. Shop location comes from the customer order.</p><form id="link-order-form" class="form-grid"><label>Invoice item<select name="lineId">${o.lines.map(l=>`<option value="${l.id}">${esc(l.title)}</option>`).join('')}</select></label><label>Customer order<select name="orderId" required><option value="">Choose customer order</option>${candidates.map(order=>`<option value="${order.id}">${esc(order.reference+' · '+order.customer+' · '+order.book)}</option>`).join('')}</select></label><label>Quantity for this customer<input type="number" name="reserved" min="1" value="1" required></label><button class="primary">Save link</button><p class="error" role="alert"></p></form></details><p class="hint">Unreserved units are for shop stock or await matching. No customer is marked ready from an email alone. Only good items in a finished delivery check count.</p></div>`);$('#back-to-supplier').onclick=()=>openInvoice(id);$('#link-order-form').onsubmit=async e=>{e.preventDefault();try{const f=new FormData(e.target),order=orders.find(x=>x.id===f.get('orderId'));const row={id:'manual-'+Date.now(),lineId:f.get('lineId'),orderId:order.id,customer:order.customer,orderReference:order.reference,reserved:Number(f.get('reserved')),ready:0,location:order.location};await api('/api/invoice-allocations/'+id,{version:allocation.version,rows:[...allocation.rows,row],worker:invoiceWorker});await openInvoiceLabels(id);}catch(err){e.target.querySelector('.error').textContent=err.message;}};$('#print-invoice-labels').onclick=()=>{try{const labels=DeliveryModel.allocationLabels(o,allocation),count=labels.reduce((n,r)=>n+r.reserved,0);if(!count)return toast('No customer stickers. Link a customer order first.');if(count>500)return toast('Print at most 500 stickers at a time.');if(labels.some(r=>!pickupLocations.includes(r.location)))return toast('Set the shop location in the customer order before printing.');$('#print-area').innerHTML=labels.flatMap(r=>Array.from({length:r.reserved},()=>customerSticker(r.title,r.customer,r.location))).join('');showPrintPreview();}catch(err){toast(err.message);}};}catch(err){toast(err.message);}}

let printReturnDialogs=[];
function showPrintPreview(){
 const markup=$('#print-area').innerHTML;if(!markup.trim())return toast('No labels or report are ready to print.');
 let pageStyle=$('#sticker-page-size');if(!pageStyle){pageStyle=document.createElement('style');pageStyle.id='sticker-page-size';document.head.append(pageStyle);}
 const stickers=$('#print-area .label')!==null;pageStyle.textContent=stickers?'@page{size:60mm 30mm;margin:0}':'';
 printReturnDialogs=[...document.querySelectorAll('dialog[open]')].map(d=>d.id);for(const id of printReturnDialogs)$('#'+id).close();
 $('#print-preview').innerHTML=`<div class="print-preview-controls"><div><h1>Print preview</h1><p>${stickers?'Stickers: 6 cm wide × 3 cm high. Select 60 × 30 mm paper, scale 100% (actual size), and turn off headers and footers.':'Choose your printer and paper size in the print dialog.'} If it does not open, press Ctrl+P (Mac: Cmd+P).</p></div><button class="secondary" id="close-print-preview">← Back</button><button class="primary" id="confirm-print">Print / Save PDF</button></div><div class="print-preview-paper">${markup}</div>`;
 $('#print-preview').hidden=false;document.body.classList.add('printing-preview');
 // Fit screen and printed text independently without increasing the sticker dimensions.
 document.querySelectorAll('.print-preview-paper .label').forEach((label,index)=>{let size=9;label.style.fontSize=size+'pt';while(label.scrollHeight>label.clientHeight+1&&size>6){size-=.25;label.style.fontSize=size+'pt';}document.querySelectorAll('#print-area .label')[index].style.fontSize=size+'pt';});
 $('#confirm-print').onclick=()=>window.print();$('#close-print-preview').onclick=()=>{$('#print-preview').hidden=true;document.body.classList.remove('printing-preview');pageStyle.textContent='';for(const id of printReturnDialogs)if(!$('#'+id).open)$('#'+id).showModal();};window.scrollTo(0,0);
}

async function openConnections(){
 $('#connections-dialog').showModal();if(!hostedStorage)return;const mailPanel=[...document.querySelectorAll('#connections-dialog .integration')].find(el=>el.querySelector('b')?.textContent.startsWith('Gmail'));if(mailPanel){try{const state=await api('/api/gmail/status');mailPanel.querySelector('span').textContent=state.configured?state.accounts.filter(a=>a.connected).length+' of '+state.accounts.length+' accounts authorised':'Google settings missing';}catch(error){mailPanel.querySelector('span').textContent=error.message;}}const panel=[...document.querySelectorAll('#connections-dialog .integration')].find(el=>el.querySelector('b')?.textContent==='Erply');if(!panel)return;panel.innerHTML='<b>Erply</b><span>Checking settings…</span><p>Read-only customer and product lookup. Erply records, stock and payments are never changed.</p><button type="button" class="secondary" id="check-erply-connection">Check Erply connection</button>';const status=panel.querySelector('span'),button=panel.querySelector('button');try{const state=await api('/api/erply/status');status.textContent=state.configured?'Settings present · check connection':'Not connected · add Erply settings in Netlify';button.disabled=!state.configured;}catch(error){status.textContent=error.message;button.disabled=true;}button.onclick=async()=>{button.disabled=true;try{await api('/api/erply/check',{});status.textContent='Connected · read-only';}catch(error){status.textContent=error.message;}finally{button.disabled=false;}};
}
