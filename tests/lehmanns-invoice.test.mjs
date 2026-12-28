import test from 'node:test';
import assert from 'node:assert/strict';
import chain from '../delivery-chain.js';
import {MemoryStore} from './helpers/hosted-store.mjs';
import {reconcileLehmanns} from '../hosted/lehmanns-reconcile.mjs';
import {compareDeliveries,deliverySnapshotFromEvents} from '../hosted/delivery-suggestions.mjs';
import {parseLehmannsEvent,LEHMANNS_DELIVERY_SENDER} from '../hosted/lehmanns-delivery-parser.mjs';

const at='2026-12-08T10:00:00.000Z';
const base={reference:'TF-1',groupId:'g1',groupReference:'TF-1',id:'a',lineNumber:1,customer:'Fixture',
  kind:'Customer',book:'First title',productType:'book',supplier:'Lehmanns',isbn:'9781578191345',
  erplyCode:'A-001',quantity:2,received:0,damaged:0,status:'ordered',orderedAt:at,createdAt:at,version:1,history:[]};
const first={title:'Supplier description A',codes:{sku:'A-001'},quantity:2};
const second={title:'Supplier description B',codes:{sku:'A-002'},quantity:1};
const delivery={reference:'LB23',shopReference:'TF-1',stage:'delivered',messageId:'example',receivedAt:Date.parse(at)+1000,
  lines:[first],complete:true,tracking:'TRACK11111'};
const invoice={id:'i1',number:'INV-1',supplier:'lehmans',status:'checking',
  lines:[{id:'line-1',title:'Invoice description',quantity:2,code:'A-001'}]};
const finish=good=>({...invoice,status:'checked',lines:invoice.lines.map(l=>({...l,checked:true,good}))});
async function setup(orders=[base],allocation=null) {
  const store=new MemoryStore();
  await store.transaction([],tx=>{
    for (const o of orders) tx.put('orders',o.id,o);
    if (allocation) tx.put('allocations',allocation.invoiceId,allocation);
  });
  return store;
}

test('the common PO and the SKU identify the right book on a split shipment',async()=>{
  const b={...base,id:'b',reference:'TF-2',lineNumber:2,book:'Second title',erplyCode:'A-002',isbn:'',quantity:1};
  const another={...b,id:'c',reference:'TF-3',groupReference:'TF-3',groupId:'g2'};
  const store=await setup([base,b,another]);
  const dispatched={...delivery,messageId:'dispatch',stage:'dispatched',receivedAt:Date.parse(at)+500,lines:[first,second]};
  const parcel={...delivery,lines:[second]};
  const scan={events:[dispatched,parcel]};
  const snapshot=deliverySnapshotFromEvents(scan);
  assert.deepEqual(compareDeliveries(snapshot,await store.list('orders')).items.map(i=>i.reference),['TF-2']);
  const result=await reconcileLehmanns(store,scan.events);
  assert.equal(result.applied.length,3);
  assert.equal((await store.get('orders','a')).status,'dispatched');
  assert.equal((await store.get('orders','b')).status,'received');
  assert.equal((await store.get('orders','c')).status,'ordered');
  assert.equal((await reconcileLehmanns(store,scan.events)).applied.length,0);
});

test('a renamed book still progresses by code and cannot be credited to a different customer on replay',async()=>{
  const store=await setup();
  const original={...delivery,messageId:'original',stage:'ordered',receivedAt:Date.parse(at)+100,
    lines:[{...first,title:'Pre-publication name'}]};
  await reconcileLehmanns(store,[original]);
  const outcome=await reconcileLehmanns(store,[original,delivery]);
  assert.deepEqual(outcome.applied.map(item=>item.status),['received']);
  const report=compareDeliveries(deliverySnapshotFromEvents({events:[original,delivery]}),await store.list('orders'));
  assert.equal(report.items[0].confidence,'applied');
  await store.transaction([],tx=>{
    tx.delete('orders','a');
    tx.put('orders','b',{...base,id:'b',reference:'TF-2'});
  });
  const replay={...delivery,lines:[{...first,title:'A new label on the same SKU'}]};
  assert.equal((await reconcileLehmanns(store,[replay])).applied.length,0);
  const repeated={...delivery,lines:[first,{...first,title:'A different title in the same message'}]};
  assert.equal((await reconcileLehmanns(await setup(),[repeated])).applied.length,0);
  const conflicting={...delivery,lines:[{...first,quantity:1}]};
  assert.equal((await reconcileLehmanns(await setup(),[original,conflicting])).applied.length,0);
});

for (const invoiceFirst of [false,true]) {
  test('invoice and email are the same copies, '+(invoiceFirst?'invoice':'email')+' first',async()=>{
    const reservation=invoiceFirst?chain.plan(invoice,null,[base]):null;
    const store=await setup([base],reservation);
    await reconcileLehmanns(store,[delivery]);
    const order=await store.get('orders','a');
    assert.equal(order.received,2);
    assert.equal(chain.stage(order).text,'In the shop');
    const allocation=chain.plan(invoice,reservation,[order]);
    assert.equal(allocation.rows.length,1);
    assert.equal(allocation.rows[0].reserved,2);
    assert.equal(allocation.rows[0].ready,0);
    assert.equal(chain.plan({...invoice,id:'i2'},null,[order],[allocation]).rows.length,0);
    const done=chain.reconcile(finish(2),allocation,[order],at,'Checker');
    assert.equal(done.allocation.rows[0].ready,2);
    assert.equal(done.orders[0].received,2);
    assert.equal(done.orders[0].deliveryReceipts.i1.good,2);
    assert.equal(chain.invoiceWarning(done.orders[0]),'');
    assert.deepEqual(chain.reconcile(finish(2),done.allocation,done.orders,at,'Checker').changed,[]);
    assert.equal(chain.plan({...invoice,id:'i2'},null,done.orders,[done.allocation]).rows.length,0);
  });
}

test('a physical discrepancy stays visible without reversing mail, notification or collection',async()=>{
  const store=await setup();
  await reconcileLehmanns(store,[delivery]);
  const order=await store.get('orders','a'),allocation=chain.plan(invoice,null,[order]);
  for (const status of ['received','notified','collected']) {
    const shortage=chain.reconcile(finish(1),allocation,[{...order,status}],at,'Checker');
    const [checked]=shortage.orders;
    assert.equal(checked.status,status);
    assert.equal(checked.received,2);
    assert.equal(checked.deliveryReceipts.i1.good,1);
    assert.match(chain.invoiceWarning(checked),/1 of 2/);
    assert.equal(shortage.allocation.rows[0].ready,1);
    const corrected=chain.reconcile(finish(2),shortage.allocation,[checked],at,'Checker');
    assert.equal(chain.invoiceWarning(corrected.orders[0]),'');
    assert.equal(corrected.orders[0].status,status);
  }
});

test('manual corrections survive a checklist and later stale message',async()=>{
  const store=await setup();
  await reconcileLehmanns(store,[delivery]);
  const order=await store.get('orders','a');
  order.status='ordered';
  order.manualStatus={status:'ordered',at:new Date(delivery.receivedAt+1).toISOString()};
  const result=chain.reconcile(finish(2),chain.plan(invoice,null,[order]),[order],at,'Checker');
  assert.equal(result.orders[0].status,'ordered');
  assert.equal((await reconcileLehmanns(await setup(result.orders),[delivery])).applied.length,0);
});

test('a signed portal template can say delivered today, but forecasts never mean delivered',()=>{
  const mail={from:LEHMANNS_DELIVERY_SENDER,subject:'A shipment from order #LB12 was delivered today',
    text:'Order #LB12\nYour order was delivered today\nItems in this shipment\nA book × 1'};
  assert.equal(parseLehmannsEvent(mail).complete,true);
  assert.equal(parseLehmannsEvent({...mail,subject:mail.subject.replace('was','will be')}),null);
  assert.equal(parseLehmannsEvent({...mail,text:mail.text.replace('was','should be')}).complete,false);
});
