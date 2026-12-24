import test from 'node:test';
import assert from 'node:assert/strict';
import {LEHMANNS_DELIVERY_SENDER,parseLehmannsEvent} from '../hosted/lehmanns-delivery-parser.mjs';
import {attachArchivedSkus} from '../hosted/lehmanns-sku-history.mjs';
import {barcode} from '../hosted/lehmanns-item-codes.mjs';
import {reconcileLehmanns} from '../hosted/lehmanns-reconcile.mjs';
import {compareDeliveries,deliverySnapshotFromEvents} from '../hosted/delivery-suggestions.mjs';
import {scanLehmannsStatusEvents} from '../hosted/lehmanns-order-events.mjs';
import {MemoryStore} from './helpers/hosted-store.mjs';

const title='A supplier title', trade='9781578191345', code='AB-0017';
const line={title,quantity:1,codes:{sku:code,barcode:barcode(trade)}};
const timestamp=Date.parse('2026-12-20T15:00:00Z');
const event={reference:'LB12345',stage:'delivered',messageId:'abc',tracking:'TRACK67890',complete:true,receivedAt:timestamp,lines:[line]};
const header='Order #LB12345\nYour order has been delivered';
const message={from:LEHMANNS_DELIVERY_SENDER,subject:'A shipment from order #LB12345 has been delivered',
  text:header+'\nItems in this shipment\n\n'+title+' × 1'};
const order={id:'a',reference:'TF-1',book:'Shop shorthand',kind:'Customer',supplier:'Lehmanns',status:'new',
  quantity:1,received:0,damaged:0,version:1,createdAt:new Date(timestamp-80000).toISOString(),history:[],isbn:trade,erplyCode:code};

function shipmentHtml(after) {
  return '<p>Order #LB12345</p><h2>Your order has been delivered</h2><h3>Items in this shipment</h3><tr>'+
    '<td><img src="https://cdn.shopify.com/123456_compact.jpg"></td><td><span class="order-list__item-title">'+title+
    ' × 1</span>'+after+'</td><td><span>SKU: WRONG-900</span></td></tr>';
}
test('reads only identifiers in the individual item and combines consistent plain and HTML alternatives',()=>{
  const html=shipmentHtml('<p>SKU: '+code+'</p><span>ISBN: '+trade+'</span>');
  assert.deepEqual(parseLehmannsEvent({...message,html}).lines,[line]);
  const text=message.text+'\nSKU: '+code;
  assert.deepEqual(parseLehmannsEvent({...message,text}).lines,[{title,quantity:1,codes:{sku:code}}]);
  assert.equal(parseLehmannsEvent({...message,text:text.replace(code,'AB-0018'),html}).complete,false);
  assert.deepEqual(parseLehmannsEvent({...message,html:shipmentHtml('')}).lines,[{title,quantity:1}]);
  assert.equal(barcode('0-306-40615-2'),barcode('978-0-306-40615-7'));
  assert.equal(barcode('978-0-306-40615-8'),'');
  const internal=parseLehmannsEvent({...message,html:shipmentHtml('<p>Barcode: 20000005486832</p>')});
  assert.equal(internal.lines[0].codes.barcode,'local:20000005486832');
});

async function applied(orders,mail=event) {
  const store=new MemoryStore();
  await store.transaction([],tx=>orders.forEach(o=>tx.put('orders',o.id,o)));
  const result=await reconcileLehmanns(store,[mail]);
  return {orders:await store.list('orders'),changed:result.applied.length};
}
test('a unique item code takes precedence over wording, but disagreements, duplicate codes and short shipments stay open',async()=>{
  const other={...order,id:'b',reference:'TF-2',book:title,erplyCode:'AB-0188',isbn:''};
  const linked=await applied([order,other]);
  assert.equal(linked.changed,1);
  assert.equal(linked.orders.find(o=>o.id==='a').status,'received');
  const report=compareDeliveries(deliverySnapshotFromEvents({events:[event]}),linked.orders);
  assert.equal(report.items[0].confidence,'applied');
  assert.equal((await applied([order,{...other,erplyCode:code}])).changed,0);
  assert.equal((await applied([{...order,book:title,erplyCode:'AB-0199'}])).changed,0);
  assert.equal((await applied([{...order,quantity:2}])).changed,0);
  assert.equal((await applied([{...order,supplier:'Other'}])).changed,0);
  assert.equal((await applied([{...order,status:'collected'}])).changed,0);
  const old={...order,isbn:code,erplyCode:undefined};
  assert.equal((await applied([old])).changed,1);
  const codeEdit={text:'Order item code updated',at:new Date(timestamp+12000).toISOString()};
  assert.equal((await applied([{...order,history:[codeEdit]}])).changed,1);
  assert.equal((await applied([{...order,history:[{...codeEdit,text:'Order details updated'},codeEdit]}])).changed,0);
  assert.equal((await applied([{...order,book:title,history:[codeEdit]}],{...event,lines:[{title,quantity:1}]})).changed,0);
});

const legacy=(n,article=title)=>({from:'Lehmanns <weborders@lehmanns.co.uk>',subject:'LEHMANNS: New Order #'+n,
  authenticationResults:'mx.google.com; spf=pass (sender) smtp.mailfrom=weborders@lehmanns.co.uk',
  html:'<tr><td class="item-info"><p class="product-name">'+article+'</p><p class="sku">SKU: '+code+'</p></td></tr>'});
const bare={...event,lines:[{title,quantity:1}]};
test('two authenticated historical order references can supply an SKU for the current exact supplier title; replay uses the cache',async()=>{
  let lookups=0;
  const gmail={openStatusMailbox:async()=>({list:async()=>{lookups++;return {ids:['1','2']};},message:async id=>legacy(id)})};
  const found=await attachArchivedSkus(gmail,[bare],[order]);
  assert.deepEqual(found.events[0].lines[0].codes,{sku:code});
  assert.equal(found.events[0].receivedAt,bare.receivedAt);
  assert.equal((await applied([order],found.events[0])).changed,1);
  await attachArchivedSkus(gmail,[bare],[order],found.cache);
  assert.equal(lookups,1);
  for(const [a,b] of [[legacy('1'),legacy('1')],[legacy('1'),legacy('2','Different edition')],
    [legacy('1'),{...legacy('2'),authenticationResults:'untrusted.example; spf=pass smtp.mailfrom=weborders@lehmanns.co.uk'}]]) {
    const source={openStatusMailbox:async()=>({list:async()=>({ids:['1','2']}),message:async id=>id==='1'?a:b})};
    assert.equal((await attachArchivedSkus(source,[bare],[order])).events[0].lines[0].codes,undefined);
  }
});
test('a cache written by the title-only scanner is reparsed once for item codes',async()=>{
  let reads=0;
  const gmail={openStatusMailbox:async()=>({list:async()=>({ids:['abc']}),message:async()=>{
    reads++;return {...message,receivedAt:timestamp,html:shipmentHtml('<p>SKU: '+code+'</p>'),
      authenticationResults:'mx.google.com; dkim=pass header.i=@t.shopifyemail.com; dmarc=pass header.from=t.shopifyemail.com'};
  }})};
  const scan=await scanLehmannsStatusEvents(gmail,{events:[bare],ignoredIds:[],truncated:false});
  assert.deepEqual(scan.events[0].lines[0].codes,{sku:code});
  await scanLehmannsStatusEvents(gmail,scan);
  assert.equal(reads,1);
});
