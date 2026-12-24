import {normalizeLehmannsTitle as normalize} from './delivery-suggestions.mjs';
import {htmlText} from './lehmanns-delivery-parser.mjs';
import {orderCodes,sku} from './lehmanns-item-codes.mjs';

const sender='weborders@lehmanns.co.uk';
const day=86400000;
const fromPortal=from=>/^(?:[^<>]*<weborders@lehmanns\.co\.uk>|weborders@lehmanns\.co\.uk)$/i.test(String(from||'').trim());

// The previous Lehmanns portal explicitly printed its SKU next to the product
// name. Its order date or quantity is never used as evidence of a new delivery.
function archivedOrder(message,code) {
  const subject=/^LEHMANNS:\s*New Order\s*#\s*(\d+)$/i.exec(String(message.subject??'').trim());
  const [receiver,...results]=String(message.authenticationResults??'').toLowerCase()
    .replace(/\([^()]*\)/g,' ').split(';').map(s=>s.trim());
  if (!subject || !fromPortal(message.from) || receiver!=='mx.google.com' || !results.some(r=>
    /^spf=pass\b/.test(r) && /\bsmtp\.mailfrom=weborders@lehmanns\.co\.uk(?:\s|$)/.test(r) ||
    /^dmarc=pass\b/.test(r) && /\bheader\.from=lehmanns\.co\.uk(?:\s|$)/.test(r))) return null;
  const titles=new Set();
  const html=String(message.html??'').split(/<blockquote\b|<div\b[^>]*class=["'][^"']*gmail_quote/i)[0];
  for (const match of html.matchAll(/<td\b[^>]*class=["']item-info["'][^>]*>([\s\S]*?)<\/td>/gi)) {
    const title=/<p\b[^>]*class=["']product-name["'][^>]*>([^<>]+)<\/p>/i.exec(match[1]);
    const item=/<p\b[^>]*class=["']sku["'][^>]*>\s*SKU:\s*([^<>]+)<\/p>/i.exec(match[1]);
    if (title && item && sku(htmlText(item[1]))===code) titles.add(normalize(htmlText(title[1])));
  }
  return {order:subject[1],titles};
}

async function findSku(source,code) {
  const page=await source.list('from:'+sender+' subject:"LEHMANNS: New Order" "'+code+'"',null);
  // Check the entire result or decline the association. A reused SKU with a
  // second edition must not be inferred from a sample of matching messages.
  if (page.nextPageToken || page.ids.length<2 || page.ids.length>10) return {};
  const ids=[...new Set(page.ids)], messages=await Promise.all(ids.map(id=>source.message(id)));
  const titles=new Set(), orders=new Set(), evidence=[];
  messages.forEach((message,i)=>{
    const record=archivedOrder(message,code);
    if (!record?.titles.size) return;
    for (const title of record.titles) titles.add(title);
    if (!orders.has(record.order)) evidence.push(ids[i]);
    orders.add(record.order);
  });
  return titles.size===1 && orders.size>=2 ? {title:[...titles][0],messages:evidence.slice(0,2)} : {};
}

export async function attachArchivedSkus(gmail,events,orders,previous=[]) {
  const time=Date.now(), recent=new Set(events.flatMap(event=>event.lines.map(line=>normalize(line.title))));
  const wanted=new Set(orders.filter(o=>o.kind==='Customer' && (o.productType||'book')==='book' &&
    ['new','ordered','dispatched'].includes(o.status) && ['lehmans','lehmanns'].includes(normalize(o.supplier)))
    .map(o=>orderCodes(o).sku).filter(Boolean));
  const cache=new Map((Array.isArray(previous)?previous:[]).filter(e=>wanted.has(e.sku)).map(e=>[e.sku,e]));
  const pending=[...wanted].filter(code=>!(cache.get(code)?.until>time)).slice(0,3);
  if (recent.size && pending.length) {
    try {
      const source=await gmail.openStatusMailbox('tiferesjudaica@gmail.com',AbortSignal.timeout(4000));
      const lookups=await Promise.allSettled(pending.map(code=>findSku(source,code)));
      lookups.forEach((lookup,i)=>{
        const code=pending[i];
        if(lookup.status==='fulfilled') cache.set(code,{sku:code,...lookup.value,until:time+(lookup.value.title?7*day:day)});
        else cache.set(code,{sku:code,until:time+900000});
      });
    } catch { /* The current, verified portal events can still be applied. */ }
  }
  const byTitle=new Map();
  for (const entry of cache.values()) {
    if (!entry.title || entry.until<=time) continue;
    byTitle.set(entry.title,byTitle.has(entry.title)?null:entry);
  }
  const enriched=events.map(event=>({...event,lines:event.lines.map(line=>{
    const entry=byTitle.get(normalize(line.title));
    if (!entry || line.codes?.sku) return line;
    return {...line,codes:{...line.codes,sku:entry.sku},codeHistory:entry.messages};
  })}));
  return {events:enriched,cache:[...cache.values()]};
}
