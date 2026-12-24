import {createHash} from 'node:crypto';
import {normalizeLehmannsTitle as normalized} from './delivery-suggestions.mjs';
import {transposedTitle,setSpecification,sameSeriesBook,setGroup} from './lehmanns-title-matches.mjs';
import {codeComparison,mergeCodes} from './lehmanns-item-codes.mjs';

const statuses = {ordered:'ordered',dispatched:'dispatched',delivered:'received'};
const rank = {new:0,ordered:1,dispatched:2,received:3};
const claimKey = (ref,title) => 'lehmanns-line:'+createHash('sha256').update(ref+'\n'+title).digest('hex');

function groupLines(events) {
  const groups=new Map(), incomplete=new Set();
  for (const event of events) {
    if (!/^LB\d+$/.test(event.reference) || !Object.hasOwn(statuses,event.stage)) continue;
    if (!event.complete || !event.messageId || !Number.isFinite(event.receivedAt) || event.receivedAt<=0 ||
        !Array.isArray(event.lines) || !event.lines.length) {
      incomplete.add(event.reference);
      continue;
    }
    const seen=new Set();
    for (const line of event.lines) {
      const title=normalized(line.title), key=claimKey(event.reference,title);
      if (!title || !Number.isSafeInteger(line.quantity) || line.quantity<=0) {
        incomplete.add(event.reference);
        continue;
      }
      if (!groups.has(key)) groups.set(key,{key,title,reference:event.reference,quantity:line.quantity,codes:{},events:[],reason:''});
      const group=groups.get(key);
      if (!mergeCodes(group.codes,line.codes)) group.reason='The supplier item codes disagree between notices.';
      if (line.codeHistory) group.codeHistory=line.codeHistory;
      if (seen.has(key) || line.quantity!==group.quantity) group.reason='Conflicting quantities or repeated item.';
      seen.add(key);
      group.events.push(event);
    }
  }
  for (const group of groups.values()) {
    group.events.sort((a,b)=>a.receivedAt-b.receivedAt || rank[statuses[a.stage]]-rank[statuses[b.stage]]);
    const refs=new Set(group.events.map(e=>e.shopReference).filter(Boolean));
    const tracking=new Set(group.events.filter(e=>e.stage!=='ordered').map(e=>e.tracking).filter(Boolean));
    const untrackedDeliveries=group.events.filter(e=>e.stage==='delivered'&&!e.tracking);
    if (untrackedDeliveries.length && new Set(group.events.filter(e=>e.stage==='delivered').map(e=>e.messageId)).size>1)
      group.reason='Several delivery notices cannot be identified as one shipment.';
    if (incomplete.has(group.reference) || refs.size>1 || tracking.size>1) group.reason='Incomplete or conflicting supplier notices.';
    group.shopReference=[...refs][0];
  }
  return [...groups.values()];
}

function sameOrder(order,g) {
  return order.kind==='Customer' && (order.productType||'book')==='book' &&
    ['lehmans','lehmanns'].includes(normalized(order.supplier)) &&
    (!g.shopReference || order.reference===g.shopReference) &&
    (!order.lehmanns || order.lehmanns.reference===g.reference) &&
    g.events.some(e=>Date.parse(order.createdAt)<=e.receivedAt);
}

function matchingPlans(groups,orders,tx) {
  const plans=[];
  const titles=new Map(orders.map(o=>[o.id,normalized(o.book)]));
  const sets=new Map();
  for (const title of titles.values()) {
    const spec=setSpecification(title);
    if (spec) sets.set(title,spec);
  }
  function plan(group,parts,candidates) {
    const claims=parts.map(p=>tx.get('meta',p.key)).filter(Boolean);
    plans.push({group,parts,claims,candidates:candidates.filter(o=>claims.every(c=>c.orderId===o.id))});
  }
  for (const group of groups) {
    const eligible=orders.filter(o=>sameOrder(o,group));
    const identified=eligible.filter(o=>codeComparison(group.codes,o)==='match');
    const candidates=identified.length?identified:eligible.filter(o=>codeComparison(group.codes,o)!=='conflict' &&
      (titles.get(o.id)===group.title || transposedTitle(titles.get(o.id),group.title)));
    plan(group,[group],candidates);
  }
  for (const [title,spec] of sets) {
    const byReference=new Map();
    for (const g of groups.filter(g=>sameSeriesBook(g.title,spec.book))) {
      if (!byReference.has(g.reference)) byReference.set(g.reference,[]);
      byReference.get(g.reference).push(g);
    }
    for (const parts of byReference.values()) {
      if (!parts.some(p=>/\b(?:vol|volume) [1-9]\b/.test(p.title))) continue;
      const group=setGroup(parts,spec,title);
      const candidates=orders.filter(o=>titles.get(o.id)===title && parts.some(p=>sameOrder(o,p)));
      // An abbreviated individual-volume or competing edition order is also
      // evidence of ambiguity even when it is not an exact supplier title.
      if (orders.some(o=>titles.get(o.id)!==title && sameSeriesBook(titles.get(o.id),spec.book) &&
          parts.some(p=>sameOrder(o,p)))) group.reason='Another shop order requests this series and book.';
      plan(group,parts,candidates);
    }
  }
  return plans;
}

function isProtected(order,event,verifiedCode) {
  const t=event.receivedAt;
  return !['new','ordered','dispatched'].includes(order.status) || (order.received??0)!==0 ||
    (order.damaged??0)!==0 || Object.keys(order.deliveryReceipts||{}).length>0 ||
    [order.createdAt,order.orderedAt,order.dispatchedAt,order.manualStatus?.at].some(date=>Date.parse(date)>t) ||
    (order.history||[]).some(h=>Date.parse(h.at)>t &&
      (h.text==='Order details updated' || (h.text==='Order item code updated' && !verifiedCode)));
}

// Call only for a complete scan. The revision-checked transaction repeats the
// match against current orders, allocations and durable supplier-line claims.
export async function reconcileLehmanns(store,events) {
  const groups=groupLines(events);
  if (!groups.length) return {applied:[],review:[]};
  return store.transaction(['orders','allocations','meta'],tx=>{
    const orders=tx.list('orders'), allocations=tx.list('allocations');
    const applied=[],review=[],competing=new Map(),lineOrders=new Map();
    const plans=matchingPlans(groups,orders,tx);
    for (const {parts,candidates} of plans) {
      for (const order of candidates) competing.set(order.id,(competing.get(order.id)||0)+1);
      for (const part of parts) {
        if (!lineOrders.has(part.key)) lineOrders.set(part.key,new Set());
        for (const order of candidates) lineOrders.get(part.key).add(order.id);
      }
    }
    for (const {group,parts,candidates,claims} of plans) {
      if (!candidates.length) continue;
      const [order]=candidates;
      let reason=group.reason;
      if (candidates.length!==1 || competing.get(order.id)!==1 || parts.some(p=>lineOrders.get(p.key).size!==1))
        reason='Several shop orders or supplier orders match.';
      else if (order.quantity!==group.quantity) reason='Quantity differs from the shop order.';
      if (reason) {
        review.push({supplierOrder:group.reference,references:candidates.map(o=>o.reference),reason});
        continue;
      }
      // A linked invoice owns its reserved copies; finish its checklist.
      if (allocations.some(a=>a.rows?.some(r=>r.orderId===order.id || r.orderReference===order.reference))) continue;
      const verifiedCode=parts.length===1 && codeComparison(group.codes,order)==='match';
      for (const event of group.events) {
        const status=statuses[event.stage];
        if (isProtected(order,event,verifiedCode) || rank[order.status]>=rank[status] ||
            claims.some(claim=>rank[claim.status]>=rank[status])) continue;
        const at=new Date(event.receivedAt).toISOString();
        const evidence={reference:group.reference,stage:event.stage,at,messageId:event.messageId,
          tracking:event.tracking||'',title:group.title,quantity:group.quantity};
        if (verifiedCode) {
          evidence.codes={...group.codes};
          if (group.codeHistory) evidence.codeHistory=group.codeHistory;
        }
        if (parts.length>1) evidence.lines=parts.map(p=>({title:p.title,quantity:p.quantity}));
        order.status=status;
        if (status==='ordered') order.orderedAt??=at;
        if (status==='dispatched') order.dispatchedAt??=at;
        if (status==='received') {
          order.received=group.quantity;
          order.receivedAt=at;
        }
        order.lehmanns=evidence;
        order.version++;
        order.history??=[];
        order.history.push({at,by:'Lehmanns',text:'Supplier email · '+group.reference+' · '+status,
          source:{supplier:'Lehmanns',reference:group.reference,messageId:event.messageId,stage:event.stage}});
        tx.put('orders',order.id,order);
        for (const part of parts) tx.put('meta',part.key,{id:part.key,orderId:order.id,status});
        applied.push({reference:order.reference,title:order.book,status,supplierOrder:group.reference,at});
      }
    }
    return {applied,review};
  },{meta:groups.map(g=>g.key)});
}
