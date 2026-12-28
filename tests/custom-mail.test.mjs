import test from 'node:test';
import assert from 'node:assert/strict';
import {MemoryStore} from './helpers/hosted-store.mjs';
import {parseCustomMail as parse} from '../hosted/custom-mail.mjs';
import {refreshSupplierQueue,supplierFollowups,dismissFollowup} from '../hosted/custom-queue.mjs';
const stamp={id:'m',threadId:'group',mailbox:'owner@example.test',productType:'stamp',supplierEmail:'fs@fego.be',
  direction:'received',receivedAt:Date.now()-60000};
const bag={...stamp,productType:'bag',supplierEmail:'orders@mefoarjudaica.com'};
const plate={...stamp,direction:'sent',productType:'plate',supplierEmail:'chaimbs@gmail.com'};
test('Only a human reply can count as approval and quoted requests do not count',()=>{
  assert.equal(parse({...stamp,text:'Zie proefdruk in bijlage.'}).stage,'proof');
  for(const text of ['good.\nOn Mon, Example wrote:\n> Zie proefdruk in bijlage','*Approved*\n\n> old mail']){
    assert.equal(parse({...stamp,direction:'sent',text}).stage,'approved');
    assert.equal(parse({...stamp,text}),null);
  }
  assert.equal(parse({...stamp,text:'Thanks\n> Uw bestelling ligt klaar voor afhaling.'}),null);
  assert.equal(parse({...stamp,text:'Uw bestelling ligt klaar voor afhaling.'}).stage,'ready');
  assert.equal(parse({...stamp,text:'Uw bestelling ligt nog niet klaar voor afhaling.'}),null);
});
test('Door plate order vs question, correction and multiple TF refs',()=>{
  const text='Please make a plate, model 4. TF-1234';
  assert.equal(parse({...plate,text}).stage,'sent');
  for(const change of [{text:text+'?'},{text:text+' TF-1235'},{subject:'Re: old'},{direction:'received'}])
    assert.equal(parse({...plate,text,...change}),null);
});
test('The shop email template requests a readiness update while placing the order',()=>{
  for(const [item,note] of [[plate,'Please let us know when it can be picked up.'],
    [bag,'Please confirm the order and let us know when it is ready to ship.'],
    [stamp,'Please send a proof for approval before making the stamp.']]){
    const text='Hello,\n\nPlease make the following order:\nTF-1212\nStyle: B4\nQuantity: 1\n\n'+note;
    assert.equal(parse({...item,direction:'sent',text}).stage,'sent');
    assert.equal(parse({...item,direction:'sent',text:'When will TF-1212 be ready?'}),null);
  }
});
test('A Mefoar estimate or price is not a ready notification or dispatch',()=>{
  for(const text of ['We will have it ready in the next few days.','When it is ready to be shipped we will contact you.',
    'No order received','Order confirmed?','Total price is €40','Almost ready for shipping'])
    assert.equal(parse({...bag,text}),null);
  assert.equal(parse({...bag,text:'Order received.'}).stage,'confirmed');
  const ready=parse({...bag,supplierEmail:'no-reply@mefoarjudaica.com',text:'Your item is ready to be shipped. Reference # 34120 Item # ABC-123'});
  assert.deepEqual([ready.stage,ready.supplierReference,ready.itemCode],['ready','34120','ABC-123']);
  assert.equal(parse({...bag,text:'Your package was dispatched'}).stage,'dispatched');
});
test('Unmatched pickups are reminders only, private and clearable without reappearing on replay',async()=>{
  const store=new MemoryStore(),owner={role:'manager'};
  const proof=parse({...stamp,text:'De proefdruk in bijlage.'});
  const ready=parse({...stamp,id:'new',receivedAt:stamp.receivedAt+1,text:'Uw bestelling ligt klaar voor afhaling.'});
  const events=[ready,proof];
  await refreshSupplierQueue(store,events);
  const {rows}=await supplierFollowups(store,owner);
  assert.equal(rows.length,1);
  assert.equal(rows[0].stage,'ready');
  assert.equal((await supplierFollowups(store,{})).rows[0].mailbox,undefined);
  assert.equal((await store.snapshot(['orders'])).rows.length,0);
  await assert.rejects(dismissFollowup(store,{},rows[0]));
  await assert.rejects(dismissFollowup(store,owner,{...rows[0],at:'old'}));
  await dismissFollowup(store,owner,rows[0]);
  await refreshSupplierQueue(store,events);
  assert.equal((await supplierFollowups(store,owner)).rows.length,0);
});
