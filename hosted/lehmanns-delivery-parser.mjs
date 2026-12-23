export const LEHMANNS_DELIVERY_SENDER = 'store+83901939997@t.shopifyemail.com';

function isPortalSender(from) {
  const value = String(from ?? '').trim().toLowerCase();
  const bracketed = value.match(/^[^<>]*<([^<>]+)>$/);
  return (bracketed?.[1] ?? value) === LEHMANNS_DELIVERY_SENDER;
}

function itemLine(value) {
  const compact = value.replace(/\s+/gu, ' ').trim();
  const match = compact.match(/^(.+?)\s+[×x]\s*(\d+)(?:\s+of\s+(\d+))?$/u);
  if (!match) return null;
  const quantity = Number(match[2]);
  if (match[1].length > 600 || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) return null;
  if (match[3] && (!Number.isSafeInteger(Number(match[3])) || Number(match[3]) < quantity)) return null;
  return {title: match[1], quantity};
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

function htmlText(value) {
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
    if (classes?.includes('order-list__item-title')) items.push(itemLine(htmlText(span[2])));
  }
  return {items, header: htmlText(ownHtml.slice(0,heading.index))};
}

const notices = [
  ['ordered', /^Order #(LB\d+) confirmed$/i, /\bThank you for your order\b/i],
  ['dispatched', /^A shipment from order #(LB\d+) is on the way$/i, /\b(?:Your order is|Some items in your order are) on the way\b/i],
  ['dispatched', /^A shipment from order #(LB\d+) is out for delivery$/i, /\b(?:Your order is|Some items in your order are) out for delivery\b/i],
  ['delivered', /^A shipment from order #(LB\d+) has been delivered$/i, /\b(?:Your order has|Some items in your order have) been delivered\b/i],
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
  for (const [parse, body] of [[parseText,text],[parseHtml,html]]) {
    if (!body) continue;
    const parsed = parse(body, stage === 'ordered');
    if (!parsed || !orderHeading.test(parsed.header) || !bodyHeading.test(parsed.header)) continue;
    // Only a standalone shop reference in the purchase-order field is explicit.
    const po = /^\s*PO number\s*#?\s*(TF-\d+)\s*$/im.exec(parsed.header);
    if (po) result.shopReference = po[1].toUpperCase();
    result.tracking = /\btracking number:\s*([\da-z][\da-z-]{5,39})\b/i.exec(parsed.header)?.[1] ?? result.tracking;
    if (parsed.items.length && parsed.items.every(Boolean)) return {...result, lines: parsed.items, complete:true};
  }
  return result;
}

// Existing delivery suggestions accept only the final delivery notice.
export function parseLehmannsDelivery(message) {
  const event = parseLehmannsEvent(message);
  if (event?.stage !== 'delivered') return null;
  const {reference, tracking, lines, complete} = event;
  return {reference, tracking, lines, complete};
}
