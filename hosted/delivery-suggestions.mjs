import {LEHMANNS_DELIVERY_SENDER,parseLehmannsDelivery} from './lehmanns-delivery-parser.mjs';

const mailbox = 'tiferesjudaica@gmail.com';
const query = 'newer_than:14d from:'+LEHMANNS_DELIVERY_SENDER+' subject:"has been delivered"';
const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase()
  .replace(/[\u0591-\u05bd\u05bf-\u05c2\u05c4\u05c5\u05c7\u200b-\u200f\u202a-\u202e\u2060-\u206f]/gu, '')
  .replace(/["'‘’“”׳״]/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const open = new Set(['new','ordered','dispatched','partial']);
export {normalize as normalizeLehmannsTitle};
const shopDay = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Brussels',year:'numeric',month:'2-digit',day:'2-digit'});

function looksSimilar(a,b) {
  // Only a review hint: an adjacent transposition or substantial word overlap.
  if (a.length === b.length && a.length >= 6) {
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    if (i + 1 < a.length && a[i] === b[i+1] && a[i+1] === b[i] && a.slice(i+2) === b.slice(i+2)) return true;
  }
  const left = new Set(a.split(' ').filter(w => w.length >= 3));
  const right = new Set(b.split(' ').filter(w => w.length >= 3));
  const common = [...left].filter(w => right.has(w)).length;
  return common >= 3 && common >= Math.min(left.size,right.size) * 0.8;
}

export function compareDeliveries(scan, orders) {
  const books = orders.filter(o => o.kind === 'Customer' && (o.productType || 'book') === 'book' &&
    ['lehmanns','lehmans'].includes(normalize(o.supplier)) && normalize(o.book))
    .map(order => ({order, title:normalize(order.book)}));
  const byDay = new Map();
  for (const shipment of scan.deliveries) {
    const date = Number.isFinite(shipment.receivedAt) ? shopDay.format(shipment.receivedAt) : '';
    if (!byDay.has(date)) byDay.set(date,{date,mailCount:0,lineCount:0,unitCount:0,items:[],unmatchedCount:0,unreadableCount:0});
    const day = byDay.get(date);
    day.mailCount++;
    if (!shipment.complete) day.unreadableCount++;
    for (const line of shipment.lines) {
      day.lineCount++;
      day.unitCount += line.quantity;
      const title = normalize(line.title);
      const credited = orders.find(o=>{
        const receipt=o.lehmanns;
        return receipt?.stage==='delivered' && receipt.reference===shipment.reference &&
          receipt.title===title && receipt.quantity===line.quantity && (receipt.messageId===shipment.messageId ||
          (!!receipt.tracking && receipt.tracking===shipment.tracking));
      });
      if (credited) {
        day.items.push({reference:credited.reference,title:credited.book,deliveredTitle:line.title,supplierOrder:shipment.reference,
          quantity:line.quantity,orderedQuantity:credited.quantity,status:credited.status,confidence:'applied',reason:''});
        continue;
      }
      const available = books.filter(({order}) => !(Date.parse(order.createdAt) > shipment.receivedAt || Date.parse(order.orderedAt) > shipment.receivedAt));
      const exact = available.filter(book => book.title === title);
      const candidates = (exact.length ? exact : available.filter(book => looksSimilar(title,book.title)))
        .filter(({order}) => open.has(order.status) && Number(order.quantity) > Number(order.received ?? 0));
      if (!candidates.length) day.unmatchedCount++;
      for (const {order} of candidates) {
        let reason = '';
        if (!shipment.complete) reason = 'Check the incomplete delivery notice.';
        else if (!exact.length) reason = 'Check the spelling, edition or set.';
        else if (exact.length > 1) reason = 'The title appears on several shop orders.';
        else if (Number(order.received) > 0 || Number(order.damaged) > 0) reason = 'This order already has received or damaged copies.';
        else if (line.quantity !== Number(order.quantity)) reason = 'The delivered and ordered quantities differ.';
        day.items.push({reference:order.reference,title:order.book,deliveredTitle:line.title,supplierOrder:shipment.reference,
          quantity:line.quantity,orderedQuantity:order.quantity,status:order.status,confidence:reason?'possible':'exact',reason});
      }
    }
  }
  const days = [...byDay.values()].sort((a,b)=>b.date.localeCompare(a.date));
  const items = days.flatMap(d=>d.items);
  const exactCounts = new Map();
  for (const item of items.filter(i => i.confidence==='exact'))
    exactCounts.set(item.reference,(exactCounts.get(item.reference) || 0)+1);
  for (const item of items) {
    if (item.confidence==='exact' && exactCounts.get(item.reference)>1) {
      item.confidence='possible'; item.reason='Several delivery lines match the same shop order.';
    }
  }
  const total = key => days.reduce((n,day)=>n+day[key],0);
  return {checkedAt:scan.checkedAt,mailCount:scan.deliveries.length,lineCount:total('lineCount'),unitCount:total('unitCount'),
    items,days,unmatchedCount:total('unmatchedCount'),unreadableCount:total('unreadableCount'),truncated:scan.truncated};
}

function addDelivery(shipments,parsed) {
  const key = parsed.reference + ':' + (parsed.tracking || parsed.messageId);
  const previous = shipments.get(key);
  if (!previous) shipments.set(key,parsed);
  else if (previous.complete !== parsed.complete || JSON.stringify(previous.lines) !== JSON.stringify(parsed.lines))
    shipments.set(key,{...previous,complete:false,lines:[]});
}

export function deliverySnapshotFromEvents(scan) {
  const shipments=new Map();
  for (const event of scan.events) {
    if (event.stage!=='delivered') continue;
    const {reference,tracking,lines,complete,messageId,receivedAt}=event;
    addDelivery(shipments,{reference,tracking,lines,complete,messageId,receivedAt});
  }
  return {checkedAt:scan.checkedAt,truncated:scan.truncated,deliveries:[...shipments.values()]};
}

export async function scanDeliveries(gmail, previousScan=null) {
  const seenIds = new Set(), shipments = new Map();
  const previousById = new Map((previousScan?.deliveries||[]).filter(d=>d.complete&&d.messageId).map(d=>[d.messageId,d]));
  let pageToken;
  do {
    const page = await gmail.listMessages(mailbox,{query,pageToken});
    const ids = [...new Set(page.messages.map(m=>m.id))].filter(id=>!seenIds.has(id));
    const deliveries = await Promise.all(ids.map(async id=>{
      if (previousById.has(id)) return previousById.get(id);
      const message = await gmail.getDeliveryMessage(mailbox,id);
      const parsed = parseLehmannsDelivery(message);
      return parsed && {...parsed,messageId:id,receivedAt:message.receivedAt};
    }));
    deliveries.forEach((parsed,i)=>{
      seenIds.add(ids[i]);
      if (!parsed) return;
      // Distinct LB orders can share one tracking number. Duplicate notices for
      // the same order and shipment describe its contents a second time.
      addDelivery(shipments,parsed);
    });
    pageToken=page.nextPageToken;
    if (!ids.length && pageToken) break;
  } while(pageToken && seenIds.size < 50);
  return {deliveries:[...shipments.values()],truncated:!!pageToken,checkedAt:new Date().toISOString()};
}

export function createDeliveryScan() {
  let cached, pending;
  return async gmail => {
    if (cached && Date.now() - Date.parse(cached.checkedAt) < 5 * 60_000) return cached;
    pending ??= scanDeliveries(gmail,cached).then(result => cached=result).finally(()=>{pending=null;});
    return pending;
  };
}
