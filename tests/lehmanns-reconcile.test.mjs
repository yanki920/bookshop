import test from 'node:test';
import assert from 'node:assert/strict';
import {MemoryStore} from './helpers/hosted-store.mjs';
import {reconcileLehmanns} from '../hosted/lehmanns-reconcile.mjs';
import {compareDeliveries,deliverySnapshotFromEvents} from '../hosted/delivery-suggestions.mjs';

const first=Date.parse('2026-12-20T15:00:00Z');
const book=(overrides={})=>({id:'a',reference:'TF-1',createdAt:new Date(first-1000).toISOString(),kind:'Customer',
  book:'The Book',supplier:'Lehmanns',status:'new',received:0,damaged:0,quantity:1,version:1,history:[],...overrides});
const event=(stage,overrides={})=>({reference:'LB123',stage,messageId:'gmail-'+stage,complete:true,tracking:'UPS12345678',
  lines:[{title:'The Book',quantity:1}],receivedAt:first+{ordered:0,dispatched:1000,delivered:2000}[stage],...overrides});
async function setup(orders=[book()]){
  const store=new MemoryStore();
  await store.transaction([],tx=>orders.forEach(o=>tx.put('orders',o.id,o)));
  return store;
}
test('commits chronological steps and occupied supplier line once even under concurrent/replayed scans',async()=>{
  const store=await setup(),events=[event('delivered'),event('ordered'),event('dispatched'),event('delivered')];
  store.conflicts=1;
  const runs=await Promise.all([reconcileLehmanns(store,events),reconcileLehmanns(store,events)]);
  assert.equal(runs.reduce((sum,r)=>sum+r.applied.length,0),3);
  const result=await store.get('orders','a');
  assert.equal(result.status,'received');
  assert.equal(result.received,1);
  assert.equal(result.version,4);
  assert.deepEqual(result.history.map(h=>h.source.stage),['ordered','dispatched','delivered']);
  assert.equal(result.orderedAt,new Date(first).toISOString());
  assert.equal(result.dispatchedAt,new Date(first+1000).toISOString());
  assert.equal(result.receivedAt,new Date(first+2000).toISOString());
  const originalRevision=store.revision;
  assert.equal((await reconcileLehmanns(store,events)).applied.length,0);
  assert.equal(store.revision,originalRevision);
  const snapshot=deliverySnapshotFromEvents({events,truncated:false,checkedAt:result.receivedAt});
  assert.equal(snapshot.deliveries.length,1);
  const report=compareDeliveries(snapshot,[{...result,status:'collected'}]);
  assert.equal(report.items[0].confidence,'applied');
  assert.equal(report.items[0].status,'collected');
  assert.equal(report.unmatchedCount,0);
  await store.transaction([],tx=>{tx.delete('orders','a');tx.put('orders','b',book({id:'b',reference:'TF-2'}));});
  assert.equal((await reconcileLehmanns(store,events)).applied.length,0);
});
test('quantity, duplicate shop orders including a received copy, competing LB and incomplete/contradictory shipments wait',async()=>{
  for (const [orders,events] of [
    [[book({quantity:2})],[event('delivered')]],
    [[book(),book({id:'b',reference:'TF-2',status:'received',received:1})],[event('delivered')]],
    [[book()],[event('delivered'),event('ordered',{reference:'LB999'})]],
    [[book()],[event('delivered'),event('ordered',{complete:false,lines:[]})]],
    [[book()],[event('delivered'),event('dispatched',{tracking:'UPS-DIFFERENT'})]],
    [[book()],[event('delivered',{lines:[{title:'The Book',quantity:1},{title:'The Book',quantity:1}]})]],
    [[book({book:'Similar Book'})],[event('delivered')]],
    [[book({createdAt:new Date(first+5000).toISOString()})],[event('delivered')]],
    [[book({received:1,status:'partial',quantity:2})],[event('delivered')]],
    [[book({damaged:1})],[event('delivered')]],
    [[book({supplier:'Another supplier'})],[event('delivered')]],
  ]) {
    const store=await setup(orders), before=store.revision;
    assert.equal((await reconcileLehmanns(store,events)).applied.length,0);
    assert.equal(store.revision,before);
  }
});
test('respects manual status date and explicit TF while an unchecked invoice can no longer block a delivery',async()=>{
  const store=await setup([book({status:'ordered',manualStatus:{status:'ordered',at:new Date(first+1500).toISOString()}})]);
  assert.equal((await reconcileLehmanns(store,[event('dispatched')])).applied.length,0);
  assert.equal((await reconcileLehmanns(store,[event('delivered')])).applied.length,1);
  const withRef=await setup([book(),book({id:'b',reference:'TF-2'})]);
  await reconcileLehmanns(withRef,[event('delivered',{shopReference:'TF-2'})]);
  assert.equal((await withRef.get('orders','a')).status,'new');
  assert.equal((await withRef.get('orders','b')).status,'received');
  const reserved=await setup();
  await reserved.transaction([],tx=>tx.put('allocations','inv',{invoiceId:'inv',rows:[{orderId:'a',reserved:1}]}));
  assert.equal((await reconcileLehmanns(reserved,[event('delivered')])).applied.length,1);
  assert.equal((await reserved.get('orders','a')).status,'received');
  assert.deepEqual((await reserved.get('allocations','inv')).rows,[{orderId:'a',reserved:1}]);
});
