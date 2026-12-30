(function(root){
'use strict';
const copy=x=>JSON.parse(JSON.stringify(x));
const norm=x=>String(x||'').normalize('NFKD').replace(/[\u0591-\u05bd\u05bf-\u05c2\u05c4-\u05c5\u05c7]/g,'').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const supplier=x=>norm(x)==='lehmans'?'lehmanns':norm(x);
const eligible=o=>o.kind==='Customer'&&!['new','collected'].includes(o.status);
const itemCode=value=>String(value??'').trim().toUpperCase();

function matches(line,order) {
  const code=itemCode(line.code), isbn=itemCode(order.isbn), sku=itemCode(order.erplyCode);
  // The supplier may print a short article number even when the order also
  // has an ISBN. Never drop SKU punctuation or leading zeroes.
  if (code && (isbn || sku)) return code===sku || code===isbn ||
    (/^[\d -]{8,20}[\dX]$/.test(code) && /^[\d -]{8,20}[\dX]$/.test(isbn) && norm(code)===norm(isbn));
  const title=norm(line.title);
  return !!title && title===norm(order.book);
}

// An authenticated delivery notice and the physical check refer to the same
// copies. Use the former for availability, the latter for labels and shortages.
const mailCopies=o=>o.lehmanns?.stage==='delivered' && Number.isSafeInteger(o.lehmanns.quantity)
  ? o.lehmanns.quantity : 0;
const sum=(rows,key)=>rows.reduce((n,r)=>n+r[key],0);
const receipts=o=>Object.values(o.deliveryReceipts||{});
function baseReceived(order) {
  return order.deliveryBaseReceived ?? (mailCopies(order)?0:Math.max(0,(order.received||0)-sum(receipts(order),'good')));
}
function invoiceWarning(order) {
  if (!mailCopies(order)) return '';
  const checked=receipts(order), good=sum(checked,'good'), expected=Math.min(order.quantity,sum(checked,'reserved'));
  return good<expected ? 'Invoice check found '+good+' of '+expected+' copies in good condition. Check the delivery before contacting the customer.' : '';
}

const brusselsDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Brussels',year:'numeric',month:'2-digit',day:'2-digit'});
function orderedBy(order,day) {
  const dates=[order.createdAt,order.orderedAt].filter(Boolean);
  return dates.length>0&&dates.every(value=>{
    const time=Date.parse(value);
    return Number.isFinite(time)&&brusselsDay.format(time)<=day;
  });
}

// The Gmail reconciler sets codes only on a verified single-book line.
// Never fall back to its title, or reuse old evidence after an item edit.
function verifiedCodes(order) {
  const mail=order.lehmanns;
  if (!mail?.codes||!mail.messageId||!/^LB\d+$/.test(mail.reference)||mail.lines||mail.codeHistory||
      !Number.isFinite(Date.parse(mail.at))||
      (order.history||[]).some(h=>Date.parse(h.at)>Date.parse(mail.at)&&
        ['Order details updated','Order item code updated'].includes(h.text))) return null;
  const sku=itemCode(mail.codes.sku);
  if (sku&&itemCode(order.erplyCode)&&sku!==itemCode(order.erplyCode)) return null;
  return {erplyCode:sku,isbn:String(mail.codes.barcode||'').replace(/^local:/,'')};
}

function reserveImportedBooks(invoice,orders,allocation,available) {
  if (supplier(invoice.supplier)!=='lehmanns'||!/^\d{4}-\d{2}-\d{2}$/.test(invoice.invoiceDate)) return;
  const groups=new Map();
  for (const line of invoice.lines) {
    const code=itemCode(line.code);
    if (!code) continue;
    if (!groups.has(code)) groups.set(code,{code,lines:[],candidates:[]});
    groups.get(code).lines.push(line);
  }
  for (const order of orders) {
    if (!eligible(order)||(order.productType||'book')!=='book'||supplier(order.supplier)!=='lehmanns'||
        !orderedBy(order,invoice.invoiceDate)) continue;
    const ref=order.lehmanns?.reference;
    if (ref&&invoice.supplierReferences?.length&&!invoice.supplierReferences.includes(ref)) continue;
    const need=available(order);
    if (!need) continue;
    const verified=verifiedCodes(order);
    // These groups have codes and deliberately have no title.
    const choices=[...groups.values()].filter(g=>matches(g,order)||(verified&&matches(g,verified)));
    if (choices.length===1) choices[0].candidates.push({order,need});
    else for (const group of choices) group.ambiguous=true;
  }
  for (const {lines,candidates,ambiguous} of groups.values()) {
    // Identical codes can be split over several invoice rows. Decide whether
    // there is enough for everyone before reserving any particular copy.
    if (ambiguous||!candidates.length||
        (candidates.length>1&&sum(candidates,'need')>sum(lines,'quantity'))) continue;
    const rows=[];
    let index=0;
    for (const line of lines) {
      let room=line.quantity;
      while (room>0&&index<candidates.length) {
        const candidate=candidates[index],order=candidate.order,reserved=Math.min(room,candidate.need);
        rows.push({id:'linked-'+line.id+'-'+order.id,lineId:line.id,orderId:order.id,
          customer:order.customer,orderReference:order.reference,reserved,ready:0,location:order.location||''});
        room-=reserved;
        candidate.need-=reserved;
        if (!candidate.need) index++;
      }
    }
    // The packing list accepts up to 200 reservations. Never save half
    // of a competing group that would make the list impossible to print.
    if (allocation.rows.length+rows.length<=200) allocation.rows.push(...rows);
  }
}

function plan(invoice,existing,orders,others=[]) {
  orders=orders.filter(o=>!o.deleted);
  const allocation=copy(existing||{invoiceId:invoice.id,version:0,rows:[]});
  allocation.rows=allocation.rows.map(r=>{
    const order=orders.find(o=>r.orderId?o.id===r.orderId:r.orderReference&&o.reference===r.orderReference);
    if (r.orderId&&!order) throw Error('A linked customer order no longer exists.');
    if (!order) return r;
    if (order.kind!=='Customer'||supplier(order.supplier)!==supplier(invoice.supplier))
      throw Error('Customer order supplier does not match the invoice.');
    return {...r,orderId:order.id,customer:order.customer,orderReference:order.reference,location:order.location||'',ready:r.ready||0};
  });

  // A pending reservation uses up the physical capacity for this book. A
  // corrected checklist replaces its earlier receipt rather than adding to it.
  function available(order) {
    const linked=order.deliveryReceipts||{};
    const checked=sum(receipts(order),'good')-(linked[invoice.id]?.good||0);
    const pending=others.filter(a=>a.invoiceId!==invoice.id&&!a.completed).reduce((total,a)=>{
      const reserved=sum(a.rows.filter(r=>r.orderId===order.id),'reserved');
      return total+Math.max(0,reserved-(linked[a.invoiceId]?.good||0));
    },0);
    return Math.max(0,order.quantity-baseReceived(order)-checked-pending);
  }
  if (invoice.source==='lehmanns-gmail') {
    // Persist even an empty result at import. Later views, staff links and
    // removals must not generate unsaved reservations for other orders.
    if (!existing&&invoice.status!=='checked') reserveImportedBooks(invoice,orders,allocation,available);
  } else if (invoice.status!=='checked') for (const line of invoice.lines) {
    let room=line.quantity-sum(allocation.rows.filter(r=>r.lineId===line.id),'reserved');
    if (room<=0) continue;
    const candidates=orders.filter(o=>eligible(o)&&supplier(o.supplier)===supplier(invoice.supplier)&&
      matches(line,o)&&invoice.lines.filter(l=>matches(l,o)).length===1)
      .sort((a,b)=>String(a.orderedAt||a.createdAt).localeCompare(String(b.orderedAt||b.createdAt))||a.id.localeCompare(b.id));
    for (const order of candidates) {
      if (allocation.removedOrderIds?.includes(order.id)) continue;
      if (allocation.rows.some(r=>r.orderId===order.id)) continue;
      const reserved=Math.min(room,available(order));
      if (!reserved) continue;
      allocation.rows.push({id:'linked-'+line.id+'-'+order.id,lineId:line.id,orderId:order.id,
        customer:order.customer,orderReference:order.reference,reserved,ready:0,location:order.location||''});
      room-=reserved;
      if (!room) break;
    }
  }
  if (!allocation.completed) for (const order of orders) {
    const own=allocation.rows.filter(r=>r.orderId===order.id);
    if (own.length && sum(own,'reserved')>available(order))
      throw Error('Linked quantities exceed the outstanding customer order '+order.reference+'.');
  }
  return allocation;
}

function reconcile(invoice,allocation,orders,at,worker) {
  const result=copy(orders.filter(o=>!o.deleted)),assigned=copy(allocation),changed=[];
  if (invoice.status!=='checked') return {orders:result,allocation:assigned,changed};
  const available=Object.fromEntries(invoice.lines.map(l=>[l.id,l.checked?l.good:0]));
  for (const row of assigned.rows) {
    row.ready=Math.min(row.reserved,available[row.lineId]||0);
    available[row.lineId]-=row.ready;
  }
  for (const order of result) {
    const rows=assigned.rows.filter(r=>r.orderId===order.id);
    if (!rows.length && assigned.removedOrderIds?.includes(order.id)) continue;
    const previous=order.deliveryReceipts?.[invoice.id];
    if (!rows.length&&!previous) continue;
    const good=sum(rows,'ready'),reserved=sum(rows,'reserved');
    const byInvoice={...(order.deliveryReceipts||{})};
    const base=baseReceived(order);
    if (rows.length) byInvoice[invoice.id]={good,reserved,invoiceNumber:invoice.number,at};
    else delete byInvoice[invoice.id];
    const checked=base+sum(Object.values(byInvoice),'good');
    const received=Math.max(mailCopies(order),checked);
    if (received>order.quantity) throw Error('Invoice links exceed the customer order quantity for '+order.reference+'.');
    if (order.status==='collected'&&received<order.received)
      throw Error('Order '+order.reference+' was already collected. Resolve that order before reducing its delivery.');
    const same=previous?.good===good&&previous?.reserved===reserved;
    const manual=order.manualStatus?.status===order.status;
    if (manual && same) continue;
    const status=received===order.quantity?(['notified','collected'].includes(order.status)?order.status:'received'):
      received>0?'partial':order.dispatchedAt?'dispatched':'ordered';
    if (same && order.received===received && order.status===status) continue;
    // A staff correction made after an email cannot be undone just by
    // checking the same parcel. The counts are still recorded independently.
    if (!(manual && mailCopies(order))) {
      delete order.manualStatus;
      order.status=status;
    }
    order.deliveryBaseReceived=base;
    order.deliveryReceipts=byInvoice;
    order.received=received;
    order.damaged=Math.min(order.damaged||0,order.quantity-received);
    if (received&&!order.receivedAt) order.receivedAt=at;
    if (!received) order.receivedAt=null;
    order.version++;
    const detail=mailCopies(order)
      ? good+' / '+reserved+' good copies on this invoice · '+(invoiceWarning(order)||'Delivery already recorded by email')
      : received+' / '+order.quantity+' good items in shop'+(received===order.quantity?' · Ready to notify customer':' · Awaiting remaining items');
    order.history.push({at,by:worker,text:'Invoice '+invoice.number+' checked: '+detail});
    changed.push(order.id);
  }
  assigned.completed=true;
  assigned.version++;
  return {orders:result,allocation:assigned,changed};
}

function stage(o) {
  const labels={new:'To order',ordered:'Ordered',dispatched:'On the way',received:'In the shop',notified:'Customer notified',collected:'Collected'};
  const index={new:0,ordered:1,dispatched:2,received:3,notified:4,collected:5}[o.status]??0;
  if (o.manualStatus?.status===o.status && labels[o.status]) return {index,text:labels[o.status]+' · Manual'};
  if (['received','notified','collected'].includes(o.status)) return {index,text:labels[o.status]};
  if (o.status==='partial'||(receipts(o).length&&o.received<o.quantity))
    return {index:2,text:o.received+' / '+o.quantity+' here · Waiting for the rest'};
  if (o.status==='dispatched') return {index,text:labels.dispatched};
  if (o.supplierReadyAt) return {index:1,text:'Ready at supplier'};
  if (o.confirmedAt) return {index:1,text:'Supplier confirmed'};
  return {index,text:labels[o.status]||labels.new};
}
function supplierFollowup(o){const missing=Math.max(0,o.quantity-o.received-(o.damaged||0)),checked=Object.keys(o.deliveryReceipts||{}).length>0||o.received>0||o.damaged>0;let request;if(!o.orderedAt)request='Please supply '+o.quantity+' of this item.';else if(checked)request=[missing?'We ordered '+o.quantity+' and received only '+(o.received+(o.damaged||0))+'. Please send the '+missing+' missing '+(missing===1?'item.':'items.'):'',o.damaged?o.damaged+(o.damaged===1?' item arrived damaged.':' items arrived damaged.')+' Please arrange a replacement.':''].filter(Boolean).join('\n')||'Please advise on our order.';else request='Please confirm the dispatch date and expected arrival for our order of '+o.quantity+'.';return 'Dear '+(o.supplier||'supplier')+',\n\nOrder '+o.reference+'\n'+o.book+(o.isbn?'\nCode: '+o.isbn:'')+'\n\n'+request+'\n\nThank you,\nTiferes Judaica';}
const model={invoiceWarning,supplierFollowup,plan,reconcile,stage,matches};if(typeof module!=='undefined'&&module.exports)module.exports=model;else root.DeliveryChain=model;
})(globalThis);
