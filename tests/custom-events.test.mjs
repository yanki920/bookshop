import test from 'node:test';
import assert from 'node:assert/strict';
import {customEventKey,reconcileCustomMail} from '../hosted/custom-events.mjs';
import {parseCustomMail} from '../hosted/custom-mail.mjs';
import {MemoryStore} from './helpers/hosted-store.mjs';
import Team from '../team-model.js';

const start=Date.parse('2026-12-01T10:00:00Z');
const iso=i=>new Date(start+i*60000).toISOString();
const stamp={id:'s',reference:'TF-5001',supplier:'FS Tassen',kind:'Customer',productType:'stamp',
  owner:'Sarah',phone:'',customer:'Test customer',quantity:1,received:0,damaged:0,status:'new',
  createdAt:iso(0),version:1,history:[],custom:{number1:'4913',number2:'13-11',inscription:'Sample inscription'}};
const bag={...stamp,id:'b',reference:'TF-5002',productType:'bag',supplier:'Mefoar',
  custom:{bagType:'BMX',styleCode:'496b4',inscription:'שם לדוגמה'}};
const plate={...stamp,id:'p',reference:'TF-5003',productType:'plate',supplier:'Chaim B Silberman',
  custom:{styleCode:'23',inscription:'Family Example'}};
const event=(n,stage,details={})=>({id:'m'+n,mailbox:'shop@example.test',threadId:'th',
  receivedAt:start+n*60000,direction:['sent','approved'].includes(stage)?'sent':'received',
  supplierEmail:'fs@fego.be',stage,productType:'stamp',shopReference:'',text:'',...details});
const sent=event(1,'sent',{text:'4913 13-11 Sample inscription',rfcMessageId:'<abc@sample.test>'});
const proof=event(2,'proof',{text:'Ter goedkeuring'});
const ready=event(5,'ready',{text:'Klaar'});
const bagEvent=(n,stage,fields={})=>event(n,stage,{productType:'bag',
  supplierEmail:'orders@mefoarjudaica.com',...fields});
async function setup(items=[stamp]){
  const store=new MemoryStore();
  const team=Team.samples();
  team.workers.push({id:'sample-worker',name:'Sarah'});
  await store.transaction([],tx=>{
    tx.put('team','workspace',team);
    for(const o of items)tx.put('orders',o.id,o);
  });
  return store;
}
const apply=async(store,events)=>reconcileCustomMail(store,events);
const read=(store,o=stamp)=>store.get('orders',o.id);

test('a staff-sent stamp order binds a proof, a human approval and a revised proof, not a collection',async()=>{
  const store=await setup();
  const approved=event(3,'approved');
  const revision=event(4,'proof');
  const events=[revision,approved,proof,sent];
  store.conflicts=1;
  const result=await apply(store,events);
  assert.deepEqual(result.applied.map(x=>x.stage),['sent','proof','approved','proof']);
  const o=await read(store);
  assert.equal(o.status,'ordered');
  assert.equal(o.orderedAt,iso(1));
  assert.equal(o.proofAt,iso(4));
  assert.ok(!o.approvedAt);
  assert.ok(!o.supplierReadyAt);
  assert.equal(o.history.length,4);
  assert.equal(o.customMail.id,'m4');
  assert.equal((await store.get('team','workspace')).tasks.filter(t=>t.id==='custom-s').length,1);
  const rev=store.revision;
  const replay=await apply(store,events);
  assert.equal(store.revision,rev);
  assert.deepEqual(replay.applied,[]);
  assert.deepEqual(replay.matchedIds,['m1','m2','m3','m4']);
  await apply(store,[ready]);
  const done=await read(store);
  assert.equal(done.supplierReadyAt,iso(5));
  assert.equal(done.status,'ordered');
  assert.equal(done.received,0);
  assert.ok(!done.approvedAt);
  assert.ok(!JSON.stringify(await store.list('meta')).includes('Sample inscription'));
});
test('only a sent human reply after a proof can record approval; untrusted sender is ignored',async()=>{
  const store=await setup();
  await apply(store,[event(1,'approved',{shopReference:stamp.reference}),{...ready,supplierEmail:'bad@example.test',shopReference:stamp.reference}]);
  assert.deepEqual(await read(store),stamp);
  await apply(store,[{...proof,shopReference:stamp.reference},event(3,'approved',{direction:'received'})]);
  assert.equal((await read(store)).proofAt,iso(2));
  assert.ok(!(await read(store)).approvedAt);
  await apply(store,[event(4,'approved')]);
  assert.equal((await read(store)).approvedAt,iso(4));
});
test('reply headers can resolve a separate Gmail thread, but not a different shop mailbox',async()=>{
  const store=await setup();
  await apply(store,[sent]);
  const reply={...proof,threadId:'other',inReplyTo:'abc@sample.test'};
  await apply(store,[{...reply,mailbox:'other@example.test'}]);
  assert.ok(!(await read(store)).proofAt);
  await apply(store,[reply]);
  assert.equal((await read(store)).proofAt,iso(2));
});
test('a custom bag can match exact artwork and a new ready thread using one supplier reference',async()=>{
  const store=await setup([bag]);
  const events=[bagEvent(1,'sent',{text:'bmx 496B4 שם לדוגמה + MEFOR'}),
    bagEvent(2,'confirmed',{supplierReference:'158737'}),
    bagEvent(3,'ready',{supplierEmail:'no-reply@mefoarjudaica.com',itemCode:'BMX496B4',
      supplierReference:'158737',threadId:'separate',text:'Ready to be shipped'})];
  assert.equal((await apply(store,events)).applied.length,3);
  const o=await read(store,bag);
  assert.equal(o.confirmedAt,iso(2));
  assert.equal(o.supplierReadyAt,iso(3));
  assert.equal(o.status,'ordered');
  assert.equal(o.customMail.supplierReference,'158737');
  assert.equal(o.customMail.itemCode,'BMX496B4');
  await apply(store,[bagEvent(4,'dispatched',{supplierReference:'158737'})]);
  assert.equal((await read(store,bag)).status,'dispatched');
});
test('a ready notice can resolve a unique exact inscription and code, never PO phone or a code alone',async()=>{
  const store=await setup([bag]);
  const itemCode='BMX496B4';
  await apply(store,[bagEvent(1,'ready',{itemCode,text:'PO # 0400000000, item # BMX496B4'})]);
  assert.deepEqual(await read(store,bag),bag);
  await apply(store,[bagEvent(2,'ready',{itemCode,text:'item # BMX496B4 - שם לדוגמה'})]);
  assert.equal((await read(store,bag)).supplierReadyAt,iso(2));
});
test('a sent door plate order starts its timer, no confirmation or auto-ready from time or incoming mail',async()=>{
  const store=await setup([plate]);
  const details={productType:'plate',supplierEmail:'chaimbs@gmail.com',text:'sample 23 Family Example'};
  await apply(store,[event(1,'sent',details),event(2,'confirmed',details),event(3,'ready',details)]);
  const o=await read(store,plate);
  assert.equal(o.orderedAt,iso(1));
  assert.equal(o.status,'ordered');
  assert.ok(!o.confirmedAt&&!o.supplierReadyAt);
});
test('two identical orders, conflicting TFs, item codes, suppliers or shared threads never silently guess',async()=>{
  const other={...stamp,id:'another',reference:'TF-5004'};
  const store=await setup([stamp,other,bag]);
  const ambiguous=await apply(store,[sent]);
  assert.equal(ambiguous.review.length,2);
  assert.deepEqual(ambiguous.applied,[]);
  await apply(store,[{...sent,shopReference:stamp.reference}, {...proof,shopReference:other.reference},
    {...ready,text:'TF-5001 and TF-5004'},
    bagEvent(6,'ready',{shopReference:bag.reference,itemCode:'TBXL0000'})]);
  assert.equal((await read(store)).status,'ordered');
  assert.ok(!(await read(store)).supplierReadyAt);
  assert.deepEqual(await read(store,other),other);
  assert.deepEqual(await read(store,bag),bag);
  const wrong=await setup([{...stamp,supplier:'Other printing shop'}]);
  assert.deepEqual((await apply(wrong,[{...sent,shopReference:stamp.reference}])).applied,[]);
});
test('staff corrections and physical arrival win; previously claimed events stay suppressed',async()=>{
  for(const fields of [{status:'received'},{status:'collected'},{status:'notified'},{status:'partial'},
    {manualStatus:{status:'new',at:iso(3)}},{history:[{at:iso(3),text:'Order details updated'}]}]){
    const original={...stamp,...fields};
    const store=await setup([original]);
    const events=[sent,proof];
    const {matchedIds}=await apply(store,events);
    assert.deepEqual(matchedIds,['m1','m2']);
    assert.deepEqual(await read(store),original);
    assert.equal((await store.get('meta',customEventKey(sent))).orderId,stamp.id);
  }
  const store=await setup();
  await apply(store,[sent]);
  await store.transaction([],tx=>{
    tx.put('orders',stamp.id,{id:stamp.id,deleted:true});
    tx.put('orders','other',{...stamp,id:'other',reference:'TF-5007'});
  });
  const result=await apply(store,[sent,{...ready,text:sent.text}]);
  assert.deepEqual(result.applied,[]);
  assert.deepEqual(result.matchedIds,['m1','m5']);
});
test('the verified message format drives the full stamp workflow without retaining mail content',async()=>{
  const store=await setup();
  const events=[sent,{...proof,text:'Zie proefdruk in bijlage.\n> Quoted message'},
    event(3,'approved',{text:'Goedgekeurd!'}),{...ready,text:'Uw bestelling ligt klaar voor afhaling.'}]
    .map(m=>parseCustomMail({...m,subject:'Shipment'}));
  assert.deepEqual(events.map(e=>e?.stage),['sent','proof','approved','ready']);
  const result=await apply(store,events);
  assert.deepEqual(result.applied.map(e=>e.stage),['sent','proof','approved','ready']);
  const order=await read(store);
  assert.equal(order.approvedAt,iso(3));
  assert.equal(order.status,'ordered');
  assert.equal(order.supplierReadyAt,iso(5));
  assert.ok(!JSON.stringify(order).includes('Quoted message'));
});
test('a corrected design is not automatically approved or marked ready by a previous thread',async()=>{
  const store=await setup();
  await apply(store,[sent,proof]);
  const changed=await read(store);
  changed.custom.inscription='Corrected inscription';
  await store.transaction([],tx=>tx.put('orders',stamp.id,changed));
  const result=await apply(store,[event(3,'approved'),ready]);
  assert.ok(result.review.length);
  assert.deepEqual(await read(store),changed);
});
test('dispatch after a manual ready date must be explicit, more recent and for the same product',async()=>{
  const manual={...bag,status:'ordered',orderedAt:iso(1),supplierReadyAt:iso(3)};
  const store=await setup([manual]);
  const dispatch=(n,itemCode)=>bagEvent(n,'dispatched',{shopReference:bag.reference,itemCode});
  await apply(store,[dispatch(2,'BMX496B4'),dispatch(4,'BMX0000')]);
  assert.deepEqual(await read(store,bag),manual);
  await apply(store,[dispatch(5,'BMX496B4')]);
  const o=await read(store,bag);
  assert.equal(o.status,'dispatched');
  assert.equal(o.dispatchedAt,iso(5));
  assert.equal(o.supplierReadyAt,iso(3));
  assert.equal(o.received,0);
});
