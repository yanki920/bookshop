import {createHash, createHmac, randomBytes} from 'node:crypto';
import {cookies, hasShopAccess, identity} from './auth.mjs';

const path = '/api/device/deliveries';
const name = '__Secure-bookshop_delivery_reader';
const id = 'delivery-reader-device';
const lifetime = 30 * 24 * 60 * 60;
const css = 'body{font:1rem/1.5 system-ui,sans-serif;color:#202720;margin:1.5rem auto;padding:0 1rem;max-width:72rem}table{border-collapse:collapse;width:100%}td,th{text-align:start;vertical-align:top;padding:.45rem;border-bottom:1px solid #ccc;overflow-wrap:anywhere}th{background:#f4f6f3}button{padding:.5rem;margin:.25rem 0;font:inherit}';
const styleHash = createHash('sha256').update(css).digest('base64');
const headers = {
  'Cache-Control': 'private, no-store',
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'; style-src 'sha256-" + styleHash + "'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
};

function html(content, status = 200) {
  return new Response('<!doctype html><html lang="nl"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Tiferes · Leveringen</title><style>' + css + '</style><main><h1>Leveringen</h1>' + content + '</main></html>', {status, headers});
}

const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const digest = (token, secret) => createHmac('sha256', secret).update('delivery-reader-v1:' + token).digest('hex');
const cookie = (token, age) => name + '=' + token + '; Max-Age=' + age + '; Path=' + path + '; HttpOnly; Secure; SameSite=Strict';
const form = (action, label) => '<form method="post" action="' + path + '?action=' + action + '"><button>' + label + '</button></form>';

function table(caption, columns, rows) {
  if (!rows.length) return '<h2>' + caption + '</h2><p>Geen records.</p>';
  return '<h2>' + caption + '</h2><table><thead><tr>' + columns.map(c => '<th>' + c + '</th>').join('') +
    '</tr></thead><tbody>' + rows.map(row => '<tr>' + row.map(value => '<td>' + escape(value) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
}

export async function deliveryReader(request, store, shopPassword) {
  const url = new URL(request.url);
  const isManager = hasShopAccess(request, shopPassword) && (await identity(request, store))?.role === 'manager';
  if (request.method === 'POST') {
    if (url.protocol !== 'https:' || request.headers.get('origin') !== url.origin || !isManager)
      return html('<p>Open de winkel en meld je aan als Shop owner.</p>', 403);
    const action = url.searchParams.get('action');
    if (action !== 'enable' && action !== 'revoke') return html('<p>Onbekende actie.</p>', 400);
    const token = action === 'enable' ? randomBytes(32).toString('hex') : '';
    await store.transaction(['sessions'], tx => {
      if (token) tx.put('sessions', id, {id, userId:'manager', deviceDigest:digest(token, shopPassword), expires:Date.now() + lifetime * 1000});
      else tx.delete('sessions', id);
    }, {sessions:[id]});
    return new Response(null, {status:303, headers:{...headers, Location:path, 'Set-Cookie':cookie(token, token ? lifetime : 0)}});
  }
  if (request.method !== 'GET') return html('<p>Methode niet toegestaan.</p>', 405);
  const token = cookies(request)[name];
  const candidate = /^[a-f0-9]{64}$/.test(token ?? '');
  const device = (isManager || candidate) && await store.get('sessions', id);
  const active = device && device.expires > Date.now();
  const trusted = active && candidate && digest(token, shopPassword) === device.deviceDigest;
  if (!isManager && !trusted)
    return html('<p>Meld je eenmalig als Shop owner aan om deze browser te koppelen. Open daarna opnieuw deze pagina.</p><a href="/">Open de winkel</a>', 403);

  let manage = '';
  if (isManager) {
    if (!trusted) manage += '<p>Geef deze browser 30 dagen leestoegang tot factuurregels en boekbestellingen. Dit vervangt eventuele toegang van een eerder gekoppelde browser.</p>' + form('enable', 'Geef deze browser leestoegang');
    if (active) manage += form('revoke', 'Trek de leestoegang in');
  }
  const intro = trusted ? '<p>Deze browser heeft leestoegang tot ' + escape(new Date(device.expires).toISOString().slice(0,10)) + '.</p>' : '';
  const [invoices, orders] = await Promise.all([store.list('invoices'), store.list('orders')]);
  const invoiceStatuses = new Map([['awaiting','Te controleren'],['checking','Controle gestart'],['checked','Gecontroleerd']]);
  const orderStatuses = new Map([['new','Te bestellen'],['ordered','Besteld'],['dispatched','Onderweg'],['partial','Deels ontvangen'],['received','In de winkel'],['notified','Klantmelding geregistreerd'],['collected','Afgerond']]);
  const summaries = invoices.map(i => [i.number,i.supplier,invoiceStatuses.get(i.status) ?? i.status]);
  const lines = invoices.flatMap(i => (i.lines || []).map(l => [i.number,l.title,l.quantity,l.checked ? l.good : '',l.checked ? l.damaged : '']));
  const books = orders.filter(o => o.kind === 'Customer' && (o.productType || 'book') === 'book')
    .map(o => [o.reference,o.book,o.supplier,orderStatuses.get(o.status) ?? o.status]);
  return html(intro + manage + table('Facturen',['Nummer','Leverancier','Status'],summaries) +
    table('Factuurregels',['Factuur','Artikel','Aantal','Goed ontvangen','Beschadigd'],lines) +
    table('Boekbestellingen',['Referentie','Titel','Leverancier','Status'],books));
}
