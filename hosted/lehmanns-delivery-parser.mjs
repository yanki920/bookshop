export const LEHMANNS_DELIVERY_SENDER = 'store+83901939997@t.shopifyemail.com';

function isPortalSender(from) {
  const value = String(from ?? '').trim().toLowerCase();
  const bracketed = value.match(/^[^<>]*<([^<>]+)>$/);
  return (bracketed?.[1] ?? value) === LEHMANNS_DELIVERY_SENDER;
}

function itemLine(value) {
  const compact = value.replace(/\s+/gu, ' ').trim();
  const match = compact.match(/^(.+?)\s+[×x]\s*(\d+)$/u);
  if (!match) return null;
  const quantity = Number(match[2]);
  if (match[1].length > 600 || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) return null;
  return {title: match[1], quantity};
}

function parseText(text) {
  const ownText = text.replace(/\r/g, '').split(/^(?:>|On .+ wrote:\s*$|-{2,}\s*(?:Forwarded message|Original Message))/im)[0];
  const heading = /^\s*Items in this shipment\s*$/im.exec(ownText);
  if (!heading) return null;
  const section = ownText.slice(heading.index + heading[0].length)
    .split(/^\s*If you have any questions\b/im)[0]
    .replace(/^\s*-{2,}\s*/, '').trim();
  const items = section ? section.split(/\n[ \t]*\n+/).map(itemLine) : [];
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

function parseHtml(html) {
  const ownHtml = html.split(/<blockquote\b|<div\b[^>]*class=["'][^"']*gmail_quote/i)[0];
  const heading = /<h[1-6]\b[^>]*>\s*Items in this shipment\s*<\/h[1-6]>/i.exec(ownHtml);
  if (!heading) return null;
  const section = ownHtml.slice(heading.index + heading[0].length);
  const items = [];
  for (const span of section.matchAll(/<span\b([^>]*)>([\s\S]*?)<\/span>/gi)) {
    const classes = /\bclass=["']([^"']*)["']/i.exec(span[1])?.[1].split(/\s+/);
    if (classes?.includes('order-list__item-title')) items.push(itemLine(htmlText(span[2])));
  }
  return {items, header: htmlText(ownHtml.slice(0,heading.index))};
}

export function parseLehmannsDelivery({subject, from, text = '', html = ''}) {
  if (!isPortalSender(from)) return null;
  const match = /^A shipment from order #(LB\d+) has been delivered$/i.exec(String(subject ?? '').trim());
  if (!match) return null;
  const reference = match[1].toUpperCase();
  const orderHeading = new RegExp('\\bOrder\\s+#' + reference + '\\b', 'i');
  const result = {reference, tracking: '', lines: [], complete: false};
  for (const [parse, body] of [[parseText,text],[parseHtml,html]]) {
    if (!body) continue;
    const parsed = parse(body);
    if (!parsed || !orderHeading.test(parsed.header) || !/\bYour order has been delivered\b/i.test(parsed.header)) continue;
    result.tracking = /\btracking number:\s*([\da-z][\da-z-]{5,39})\b/i.exec(parsed.header)?.[1] ?? result.tracking;
    if (parsed.items.length && parsed.items.every(Boolean)) return {...result, lines: parsed.items, complete:true};
  }
  return result;
}
