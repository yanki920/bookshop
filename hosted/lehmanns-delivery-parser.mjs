import {barcode,localBarcode,mergeCodes,sku} from './lehmanns-item-codes.mjs';

export const LEHMANNS_DELIVERY_SENDER = 'store+83901939997@t.shopifyemail.com';

function isPortalSender(from) {
  const value = String(from ?? '').trim().toLowerCase();
  const bracketed = value.match(/^[^<>]*<([^<>]+)>$/);
  return (bracketed?.[1] ?? value) === LEHMANNS_DELIVERY_SENDER;
}

function itemLine(value) {
  const codes={}, titles=[];
  for (const row of value.trim().split(/\r?\n/)) {
    const labelled=/^\s*(SKU|item (?:code|number|no\.?)|product code|ISBN(?:[- ]1[03])?|EAN(?:-13)?|UPC|GTIN|barcode)\s*[:#]\s*(.+?)\s*$/i.exec(row);
    if (!labelled) { titles.push(row); continue; }
    if (!addCode(codes,labelled[1],labelled[2])) return null;
  }
  const compact = titles.join(' ').replace(/\s+/gu, ' ').trim();
  const match = compact.match(/^(.+?)\s+[×x]\s*(\d+)(?:\s+of\s+(\d+))?$/u);
  if (!match) return null;
  const quantity = Number(match[2]);
  if (match[1].length > 600 || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) return null;
  if (match[3] && (!Number.isSafeInteger(Number(match[3])) || Number(match[3]) < quantity)) return null;
  let title=match[1];
  const labelled=/\s+\((SKU|item code|product code|ISBN(?:[- ]1[03])?|EAN|UPC|GTIN|barcode)\s*[:#]\s*([^()]+)\)$/i.exec(title);
  if (labelled) {
    if (!addCode(codes,labelled[1],labelled[2])) return null;
    title=title.slice(0,labelled.index).trim();
  }
  return {title, quantity,...(Object.keys(codes).length?{codes}:{})};
}

function addCode(codes,label,value) {
  const type=/^(sku|item|product)/i.test(label)?'sku':'barcode';
  const id=type==='sku'?sku(value):barcode(value)||(/^barcode$/i.test(label)?localBarcode(value):'');
  return !!id && mergeCodes(codes,{[type]:id});
}

function parseText(text, isOrder) {
  const ownText = text.replace(/\r/g, '').split(/^(?:>|On .+ wrote:\s*$|-{2,}\s*(?:Forwarded message|Original Message))/im)[0];
  const heading = (isOrder ? /^\s*Order summary\s*$/im : /^\s*Items in this shipment\s*$/im).exec(ownText);
  if (!heading) return null;
  const section = ownText.slice(heading.index + heading[0].length)
    .split(isOrder ? /^\s*Subtotal\s*$/im : /^\s*If you have any questions\b/im)[0]
    .replace(/^\s*-{2,}\s*/, '').trim();
  const paragraphs = section ? section.split(/\n[ \t]*\n+/) : [];
  const items = paragraphs.filter(row => !isOrder || !/^[£€$]\s*[\d,.]+(?:\s+[A-Z]{3})?$/u.test(row.trim())).map(itemLine);
  return {items, header: ownText.slice(0, heading.index)};
}

export function htmlText(value) {
  const entities = {amp:'&', apos:"'", quot:'"', lt:'<', gt:'>', nbsp:' ', times:'×', ndash:'–', mdash:'—', trade:'™'};
  return value.replace(/<[^>]+>/g, ' ').replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (original, entity) => {
    if (!entity.startsWith('#')) return entities[entity.toLowerCase()] ?? original;
    const hexadecimal = entity[1].toLowerCase() === 'x';
    const code = Number.parseInt(entity.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : original;
  }).replace(/\s+/gu,' ').trim();
}

function parseHtml(html, isOrder) {
  const ownHtml = html.split(/<blockquote\b|<div\b[^>]*class=["'][^"']*gmail_quote/i)[0];
  const heading = (isOrder ? /<h[1-6]\b[^>]*>\s*Order summary\s*<\/h[1-6]>/i : /<h[1-6]\b[^>]*>\s*Items in this shipment\s*<\/h[1-6]>/i).exec(ownHtml);
  if (!heading) return null;
  const section = ownHtml.slice(heading.index + heading[0].length);
  const items = [];
  for (const span of section.matchAll(/<span\b([^>]*)>([\s\S]*?)<\/span>/gi)) {
    const classes = /\bclass=["']([^"']*)["']/i.exec(span[1])?.[1].split(/\s+/);
    if (!classes?.includes('order-list__item-title')) continue;
    let item=itemLine(htmlText(span[2]));
    if (item) {
      const codes={...item.codes};
      // Only the item's own description cell. A tracking link, catalog
      // image filename, neighbouring row or parcel number is not an SKU.
      const rest=section.slice(span.index+span[0].length).split(/<\/?(?:td|tr)\b|<span\b[^>]*order-list__item-title/i,1)[0];
      const metadata=[...rest.matchAll(/<(?:span|p|div)\b[^>]*>([^<>]+)<\/(?:span|p|div)>/gi)].map(m=>htmlText(m[1]));
      for(const attr of span[1].matchAll(/\sdata-(sku|isbn|barcode|ean|upc|gtin)=["']([^"']+)["']/gi)) metadata.push(attr[1]+': '+attr[2]);
      for(const text of metadata) {
        const tag=/^(SKU|item (?:code|number)|product code|ISBN(?:[- ]1[03])?|EAN|UPC|GTIN|barcode)\s*[:#]\s*(.+)$/i.exec(text);
        if(tag && !addCode(codes,tag[1],tag[2])) {item=null;break;}
      }
      if(item && Object.keys(codes).length) item.codes=codes;
    }
    items.push(item);
  }
  return {items, header: htmlText(ownHtml.slice(0,heading.index))};
}

const notices = [
  ['ordered', /^Order #(LB\d+) confirmed$/i, /\bThank you for your order\b/i],
  ['dispatched', /^A shipment from order #(LB\d+) is on the way$/i, /\b(?:Your order is|Some items in your order are) on the way\b/i],
  ['dispatched', /^A shipment from order #(LB\d+) is out for delivery$/i, /\b(?:Your order is|Some items in your order are) out for delivery\b/i],
  ['delivered', /^A shipment from order #(LB\d+) (?:has been|was) delivered(?: today)?[.!]?$/i,
    /\b(?:Your order (?:has been|was)|Some items in your order (?:have been|were)) delivered\b/i],
];

export function parseLehmannsEvent({subject, from, text = '', html = ''}) {
  if (!isPortalSender(from)) return null;
  const title = String(subject ?? '').trim();
  const notice = notices.find(([,pattern]) => pattern.test(title));
  if (!notice) return null;
  const [stage, pattern, bodyHeading] = notice;
  const reference = pattern.exec(title)[1].toUpperCase();
  const orderHeading = new RegExp('\\bOrder\\s+#' + reference + '\\b', 'i');
  const result = {reference, stage, tracking: '', lines: [], complete: false};
  let lines=null;
  for (const [parse, body] of [[parseText,text],[parseHtml,html]]) {
    if (!body) continue;
    const parsed = parse(body, stage === 'ordered');
    if (!parsed || !orderHeading.test(parsed.header) || !bodyHeading.test(parsed.header)) continue;
    // Only a standalone shop reference in the purchase-order field is explicit.
    const po = /^\s*PO number\s*#?\s*(TF-\d+)\s*$/im.exec(parsed.header);
    if (po) result.shopReference = po[1].toUpperCase();
    result.tracking = /\btracking number:\s*([\da-z][\da-z-]{5,39})\b/i.exec(parsed.header)?.[1] ?? result.tracking;
    if (!parsed.items.length || !parsed.items.every(Boolean)) continue;
    if (!lines) {lines=parsed.items;continue;}
    if (lines.length!==parsed.items.length || lines.some((l,i)=>l.title!==parsed.items[i].title || l.quantity!==parsed.items[i].quantity)) {
      if (lines.some(l=>l.codes) || parsed.items.some(l=>l.codes)) return result;
      continue;
    }
    for (const [i,item] of parsed.items.entries()) {
      if (!item.codes) continue;
      if (!mergeCodes(lines[i].codes??={},item.codes)) return result;
    }
  }
  return lines?{...result,lines,complete:true}:result;
}

// Existing delivery suggestions accept only the final delivery notice.
export function parseLehmannsDelivery(message) {
  const event = parseLehmannsEvent(message);
  if (event?.stage !== 'delivered') return null;
  const {reference, tracking, lines, complete, shopReference} = event;
  return {reference, tracking, lines, complete, ...(shopReference ? {shopReference} : {})};
}
