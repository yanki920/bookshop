import {createHash} from 'node:crypto';
import {normalizeLehmannsTitle as normalized} from './delivery-suggestions.mjs';
import {transposedTitle,setSpecification,sameSeriesBook,setGroup} from './lehmanns-title-matches.mjs';
import {codeComparison,mergeCodes} from './lehmanns-item-codes.mjs';

const statuses = {ordered:'ordered',dispatched:'dispatched',delivered:'received'};
const rank = {new:0,ordered:1,dispatched:2,received:3};
const claimKey = (ref,title) => 'lehmanns-line:'+createHash('sha256').update(ref+'\n'+title).digest('hex');

// A supplier may rename a book between confirmation and dispatch. Keep
// the original title claims for replay protection, plus typed code claims.
// Do not combine different lines from the same message or guess by title
// when a renamed item lacks a matching book code on the shop order.
function joinCodeMatches(groups) {
  const byCode=new Map(), result=[];
  for (const line of groups) {
    const keys=Object.entries(line.codes).map(([type,code])=>claimKey(line.reference,type+':'+code));
    const existing=[...new Set(keys.map(k=>byCode.get(k)).filter(Boolean))];
    const target=existing[0]||line;
    if (!existing.length) {
      result.push(line);
      line.claims=new Set([line.key]);
    } else {
      if (existing.length>1 || line.reason || target.quantity!==line.quantity ||
          line.events.some(e=>target.titles.has(e.messageId)) || !mergeCodes(target.codes,line.codes)) {
        for (const match of existing) match.reason='The same item code appears on conflicting supplier lines.';
      }
      target.claims.add(line.key);
      target.codeHistory??=line.codeHistory;
      target.renamed=true;
      target.events.push(...line.events);
      for (const [id,title] of line.titles) target.titles.set(id,title);
    }
    for (const key of keys) {
      byCode.set(key,target);
      target.claims.add(key);
    }
  }
  return result;
}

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
      if (!groups.has(key)) groups.set(key,{key,title,titles:new Map(),reference:event.reference,quantity:line.quantity,codes:{},events:[],reason:''});
      const group=groups.get(key);
      if (!mergeCodes(group.codes,line.codes)) group.reason='The supplier item codes disagree between notices.';
      if (line.codeHistory) group.codeHistory=line.codeHistory;
      if (seen.has(key) || line.quantity!==group.quantity) group.reason='Conflicting quantities or repeated item.';
      seen.add(key);
      group.events.push(event);
      group.titles.set(event.messageId,title);
    }
  }
  const combined=joinCodeMatches(groups.values());
  for (const group of combined) {
    group.events.sort((a,b)=>a.receivedAt-b.receivedAt || rank[statuses[a.stage]]-rank[statuses[b.stage]]);
    const refs=new Set(group.events.map(e=>e.shopReference).filter(Boolean));
    const tracking=new Set(group.events.filter(e=>e.stage!=='ordered').map(e=>e.tracking).filter(Boolean));
    const untrackedDeliveries=group.events.filter(e=>e.stage==='delivered'&&!e.tracking);
    if (untrackedDeliveries.length && new Set(group.events.filter(e=>e.stage==='delivered').map(e=>e.messageId)).size>1)
      group.reason='Several delivery notices cannot be identified as one shipment.';
    if (incomplete.has(group.reference) || refs.size>1 || tracking.size>1) group.reason='Incomplete or conflicting supplier notices.';
    group.shopReference=[...refs][0];
  }
  return combined;
}

function sameOrder(order,g) {
  return !order.deleted && order.kind==='Customer' && (order.productType||'book')==='book' &&
    ['lehmans','lehmanns'].includes(normalized(order.supplier)) &&
    // A customer's PO can cover the whole order or just one individual book.
    (!g.shopReference || order.reference===g.shopReference || order.groupReference===g.shopReference) &&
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
    const claims=parts.flatMap(p=>[...p.claims].map(key=>tx.get('meta',key))).filter(Boolean);
    plans.push({group,parts,claims,candidates:candidates.filter(o=>claims.every(c=>c.orderId===o.id))});
  }
  for (const group of groups) {
    const eligible=orders.filter(o=>sameOrder(o,group));
    const identified=eligible.filter(o=>codeComparison(group.codes,o)==='match');
    const candidates=identified.length||group.renamed?identified:eligible.filter(o=>codeComparison(group.codes,o)!=='conflict' &&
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
// match against current book lines and durable supplier-line claims.
export async function reconcileLehmanns(store,events) {
  const groups=groupLines(events);
  if (!groups.length) return {applied:[],review:[]};
  return store.transaction(['orders','meta'],tx=>{
    const orders=tx.list('orders');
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
      // An unchecked invoice reserves labels, not delivery status. A previous
      // physical receipt or manual correction is still protected below.
      const verifiedCode=parts.length===1 && codeComparison(group.codes,order)==='match';
      for (const event of group.events) {
        const status=statuses[event.stage];
        if (isProtected(order,event,verifiedCode) || rank[order.status]>=rank[status] ||
            claims.some(claim=>rank[claim.status]>=rank[status])) continue;
        const at=new Date(event.receivedAt).toISOString();
        const evidence={reference:group.reference,stage:event.stage,at,messageId:event.messageId,
          tracking:event.tracking||'',title:parts.length>1?group.title:group.titles.get(event.messageId),quantity:group.quantity};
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
        for (const part of parts) for (const key of part.claims) tx.put('meta',key,{id:key,orderId:order.id,status});
        applied.push({reference:order.reference,title:order.book,status,supplierOrder:group.reference,at});
      }
    }
    return {applied,review};
  },{meta:groups.flatMap(g=>[...g.claims])});
}
