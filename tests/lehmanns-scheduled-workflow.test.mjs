import test from 'node:test';
import assert from 'node:assert/strict';
import {MemoryStore} from './helpers/hosted-store.mjs';
import {createHostedGmailService, HostedGmailStore, gmailEncryptionKey} from '../hosted/gmail.mjs';
import {updateOrder} from '../hosted/orders.mjs';
import {updateFromLehmannsMail} from '../netlify/shop-functions/lehmanns-delivery-check.mjs';

const mailbox = 'tiferesjudaica@gmail.com';
const sender = 'store+83901939997@t.shopifyemail.com';
const verified = 'mx.google.com; dkim=pass header.i=@t.shopifyemail.com; dmarc=pass header.from=shopifyemail.com';
const env = {GMAIL_CLIENT_ID:'test-client', GMAIL_CLIENT_SECRET:'test-secret', GMAIL_REDIRECT_URI:'https://shop.example/callback'};

function notice(id, at, subject, text, authentication = verified) {
  return {id, threadId:id, internalDate:String(at), payload:{
    headers:[
      {name:'From', value:'Lehmanns <' + sender + '>'},
      {name:'Authentication-Results', value:authentication},
      {name:'Subject', value:subject},
    ],
    mimeType:'text/plain',
    body:{data:Buffer.from(text).toString('base64url')},
  }};
}

test('scheduled scans advance verified Lehmanns lines in order and replay without a second receipt or outgoing mail', async () => {
  const store = new MemoryStore();
  const first = Date.now() - 60000;
  const order = {
    id:'target', reference:'TF-42', kind:'Customer', book:'Fixture Book', quantity:2,
    supplier:'Lehmanns', status:'new', received:0, damaged:0, version:1, history:[], payment:'Paid', owner:'Shop owner',
    createdAt:new Date(first - 60000).toISOString(),
  };
  const otherVendor = {...order, id:'other', reference:'TF-43', supplier:'Other supplier'};
  const unverifiedBook = {...order, id:'unsigned', reference:'TF-44', book:'Separate Fixture'};
  await store.transaction([], tx => {
    for (const record of [order, otherVendor, unverifiedBook]) tx.put('orders', record.id, record);
  });

  const credentials = new HostedGmailStore(store, gmailEncryptionKey(env));
  await credentials.set(mailbox, {accessToken:'fixture-access', expires:Date.now() + 3600000});
  const messages = new Map();
  const accessed = [];
  const gmail = createHostedGmailService({env, mailboxes:[mailbox], store:credentials, fetcher:async (address, options) => {
    const url = new URL(address);
    accessed.push([options.method || 'GET', url.origin, url.pathname]);
    assert.equal(url.origin, 'https://gmail.googleapis.com');
    assert.equal(options.method || 'GET', 'GET');
    assert.equal(options.headers.Authorization, 'Bearer fixture-access');
    if (url.pathname === '/gmail/v1/users/me/messages') {
      assert.ok(url.searchParams.get('q').includes('from:' + sender));
      return Response.json({messages:[...messages.keys()].reverse().map(id => ({id}))});
    }
    assert.equal(url.searchParams.get('format'), 'full');
    const message = messages.get(url.pathname.split('/').at(-1));
    assert.ok(message);
    return Response.json(message);
  }});

  const reference = 'Order #LB9001';
  const shipment = 'UPS tracking number: 1Z12345678\nItems in this shipment\nFixture Book × 2\n\nIf you have any questions';
  const ordered = notice('placed', first, reference + ' confirmed',
    reference + '\nThank you for your order!\nOrder summary\nFixture Book × 2\n\nSubtotal\n£18.00');
  const dispatched = notice('shipped', first + 1000, 'A shipment from order #LB9001 is on the way',
    reference + '\nYour order is on the way\n' + shipment);
  const delivered = notice('arrived', first + 2000, 'A shipment from order #LB9001 has been delivered',
    reference + '\nYour order has been delivered\n' + shipment);
  const unsigned = notice('untrusted', first, 'A shipment from order #LB9002 has been delivered',
    'Order #LB9002\nYour order has been delivered\nItems in this shipment\nSeparate Fixture × 2', 'mx.google.com; dkim=fail; dmarc=fail');
  messages.set(unsigned.id, unsigned);
  for (const [message, status, dateField] of [
    [ordered, 'ordered', 'orderedAt'], [dispatched, 'dispatched', 'dispatchedAt'], [delivered, 'received', 'receivedAt'],
  ]) {
    messages.set(message.id, message);
    const result = await updateFromLehmannsMail(store, gmail);
    assert.equal(result.pending, false);
    assert.equal(result.changedOrders, 1);
    const actual = await store.get('orders', order.id);
    assert.equal(actual.status, status);
    assert.equal(actual.received, status === 'received' ? 2 : 0);
    assert.equal(actual.damaged, 0);
    assert.equal(actual[dateField], new Date(Number(message.internalDate)).toISOString());
    assert.equal(actual.history.at(-1).source.messageId, message.id);
  }

  const beforeReplay = await store.get('orders', order.id);
  assert.equal(beforeReplay.history.length, 3);
  assert.equal(beforeReplay.quantity, 2);
  assert.equal((await updateFromLehmannsMail(store, gmail)).changedOrders, 0);
  assert.deepEqual(await store.get('orders', order.id), beforeReplay);

  // A second delivery notice may arrive after the shop staff records pickup.
  const collectedAt = new Date(first + 3000).toISOString();
  const collected = updateOrder(beforeReplay, {action:'collect', version:beforeReplay.version}, collectedAt);
  assert.equal(collected.status, 'collected');
  assert.equal(collected.history.at(-1).by, order.owner);
  await store.transaction([], tx => tx.put('orders', order.id, collected));
  const repeat = notice('repeat', first + 4000, 'A shipment from order #LB9001 has been delivered',
    reference + '\nYour order has been delivered\n' + shipment);
  messages.set(repeat.id, repeat);
  const afterCollection = await updateFromLehmannsMail(store, gmail);
  assert.equal(afterCollection.pending, false);
  assert.equal(afterCollection.changedOrders, 0);
  assert.deepEqual(await store.get('orders', order.id), collected);
  assert.deepEqual(await store.get('orders', otherVendor.id), otherVendor);
  assert.deepEqual(await store.get('orders', unverifiedBook.id), unverifiedBook);
  assert.deepEqual(await store.list('invoices'), []);
  assert.ok(accessed.every(([method, origin, path]) => method === 'GET' &&
    origin === 'https://gmail.googleapis.com' && /^\/gmail\/v1\/users\/me\/messages(?:\/[a-z]+)?$/.test(path)));
});
