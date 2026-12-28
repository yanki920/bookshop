import {test} from 'node:test';
import assert from 'node:assert/strict';
import Custom from '../custom-orders.js';
import Team from '../team-model.js';

const start='2026-12-20T10:00:00Z';
const at=day=>'2026-12-'+day+'T10:00:00Z';
function order(type='stamp') {
  return {
    id:'fixture-1',reference:'TF-9911',kind:'Customer',productType:type,quantity:1,
    owner:'Sarah',customer:'Test',phone:'',supplier:Custom.suppliers[type],
    custom:{inscription:'Demo',styleCode:'1234',number1:'001',number2:'102',bagType:'BMX'},
    createdAt:start,status:'ordered',orderedAt:start,received:0
  };
}
const linked=state=>state.tasks.find(t=>t.id==='custom-fixture-1');

test('stamp proofs need human review on the day they arrive, including revisions after approval',()=>{
  const o=order();
  assert.equal(Custom.supplierEmails.stamp,'fs@fego.be');
  assert.equal(Custom.followup(o,at(21)),null);
  assert.equal(Custom.nextStep(o,at(21)).due,'2026-12-22');
  assert.equal(Custom.followup(o,at(22)).key,'proof');
  assert.equal(Custom.followup(o,at(23)).level,'red');
  assert.throws(()=>Custom.progress(o,'proof-approved',at(21)),/Record the proof/);
  Custom.progress(o,'proof-received',at(21));
  const proof=Custom.followup(o,at(21));
  assert.equal(proof.due,'2026-12-21');
  assert.equal(proof.level,'orange');
  assert.equal(proof.key,'approval');
  assert.match(proof.task,/FEGO/);
  assert.equal(o.approvedAt,undefined);
  assert.equal(Custom.followup(o,at(22)).level,'red');
  assert.throws(()=>Custom.progress(o,'proof-approved',at(20)),/predates/);
  Custom.progress(o,'proof-approved',at(22));
  assert.equal(Custom.followup(o,at(24)),null);
  assert.equal(Custom.followup(o,at(25)).key,'check-ready');
  assert.throws(()=>Custom.progress(o,'proof-received',at(21)),/already/);
  assert.throws(()=>Custom.progress(o,'proof-approved',at(23)),/already/);
  Custom.progress(o,'proof-received',at(26));
  assert.equal(o.approvedAt,undefined);
  assert.equal(Custom.followup(o,at(26)).key,'approval');
  Custom.progress(o,'proof-approved',at(26));
  Custom.progress(o,'supplier-ready',at(28));
  const pickup=Custom.followup(o,at(28));
  assert.equal(pickup.key,'pickup');
  assert.match(pickup.task,/Collect from FEGO/);
  assert.equal(Custom.followup(o,at(29)).level,'red');
  assert.throws(()=>Custom.progress(o,'proof-received',at(30)),/already/);
  assert.equal(o.status,'ordered');
  assert.equal(o.received,0);
});

test('door plates need a check after two Brussels calendar days, never a presumed arrival or approval',()=>{
  const o=order('plate');
  assert.equal(Custom.supplierEmails.plate,'chaimbs@gmail.com');
  o.orderedAt='2026-03-28T22:55:00Z'; // 23:55 Brussels, before the DST change.
  assert.equal(Custom.followup(o,'2026-03-29T21:59:59Z'),null);
  const reminder=Custom.followup(o,'2026-03-29T22:00:00Z');
  assert.equal(reminder.due,'2026-03-30');
  assert.match(reminder.task,/Chaim B Silberman/);
  assert.match(reminder.text,/No confirmation expected/);
  assert.equal(Custom.followup(o,'2026-03-30T22:00:00Z').level,'red');
  for(const action of ['supplier-confirmed','proof-received','proof-approved'])
    assert.throws(()=>Custom.progress(o,action,start),/Door plates/);
  assert.equal(o.supplierReadyAt,undefined);
  assert.equal(o.status,'ordered');
  Custom.progress(o,'supplier-ready',start);
  assert.equal(Custom.followup(o,start).key,'pickup');
});

test('bag confirmation and transport are independent from actual receipt',()=>{
  const o=order('bag');
  assert.equal(Custom.supplierEmails.bag,'orders@mefoarjudaica.com');
  assert.equal(Custom.followup(o,at(22)).key,'confirmation');
  Custom.progress(o,'supplier-confirmed',at(22));
  assert.equal(Custom.followup(o,at(26)),null);
  assert.equal(Custom.followup(o,at(27)).key,'check-ready');
  assert.throws(()=>Custom.recordTransport(o,{transport:'Courier'},at(27)),/readiness/);
  Custom.progress(o,'supplier-ready',at(28));
  assert.equal(Custom.followup(o,at(28)).key,'transport');
  assert.equal(o.status,'ordered');
  for(const invalid of ['   ',null,{},'x'.repeat(501)])
    assert.throws(()=>Custom.recordTransport(o,{transport:invalid},at(28)),/500/);
  assert.equal(o.status,'ordered');
  const text=Custom.recordTransport(o,{transport:'  Courier XYZ  '},at(28));
  assert.equal(text,'Transport: Courier XYZ');
  assert.ok(!JSON.stringify(o).includes('Courier XYZ'));
  assert.equal(o.status,'dispatched');
  assert.equal(o.dispatchedAt,at(28));
  assert.equal(Custom.followup(o,at(29)).key,'track');
  assert.equal(Custom.followup(o,at(30)).level,'red');
  Custom.recordTransport(o,{transport:'ETA Friday'},at(30));
  assert.equal(o.dispatchedAt,at(28));
  assert.equal(o.received,0);
  for(const status of ['received','notified','collected']){
    const handled={...o,status};
    assert.equal(Custom.nextStep(handled,at(31)),null);
    assert.throws(()=>Custom.progress(handled,'supplier-ready',at(31)),/Only ordered/);
    Custom.recordTransport(handled,{transport:'Courier update'},at(31));
    assert.equal(handled.status,status);
  }
  assert.throws(()=>Custom.recordTransport({...o,productType:'book'},{transport:'Courier'},at(31)),/custom/);
});

test('customer deadlines take precedence and preserve the actual supplier action',()=>{
  const o={...order('bag'),neededBy:'2026-12-21'};
  Custom.progress(o,'supplier-confirmed',at(20));
  assert.equal(Custom.nextStep(o,at(20)).due,'2026-12-21');
  const reminder=Custom.followup(o,at(22));
  assert.equal(reminder.level,'red');
  assert.match(reminder.text,/Customer deadline passed.*bag/);
  assert.match(reminder.task,/Mefoar/);
  assert.equal(Custom.nextStep({...o,productType:'book'},at(22)),null);
  assert.equal(Custom.nextStep({...o,deleted:true},at(22)),null);
});

test('one linked task follows the order, respects staff notes and deletion, and closes on shop receipt',()=>{
  const o=order();
  let s=Custom.syncTask(Team.samples(start),o,start);
  assert.equal(linked(s).due,'2026-12-22');
  linked(s).description+='\nHandle with care';
  linked(s).status='done';linked(s).completedAt=start;
  s=Custom.syncTask(s,o,at(21));
  assert.equal(linked(s).status,'done');
  Custom.progress(o,'proof-received',at(21));
  s=Custom.syncTask(s,o,at(21));
  assert.equal(linked(s).status,'todo');
  assert.equal(linked(s).due,'2026-12-21');
  assert.match(linked(s).title,/Review.*FEGO/);
  const today=Custom.refreshTasks(s,[o],at(22));
  assert.equal(linked(today).priority,'urgent');
  assert.equal(today.version,s.version);
  assert.equal(linked(s).priority,'high');
  assert.match(linked(today).description,/Handle with care/);
  Custom.progress(o,'proof-approved',at(22));
  s=Custom.syncTask(s,o,at(22));
  assert.equal(linked(s).due,'2026-12-25');
  Custom.progress(o,'supplier-ready',at(24));
  s=Custom.syncTask(s,o,at(24));
  assert.equal(linked(s).due,'2026-12-24');
  assert.equal(s.tasks.filter(t=>t.link?.id===o.id).length,1);
  Custom.changeStatus(o,'received','Sarah',at(25));
  s=Custom.syncTask(s,o,at(25));
  assert.equal(linked(s).status,'done');
  assert.equal(linked(s).completedAt,at(25));
  Custom.changeStatus(o,'ordered','Sarah',at(26));
  for(const k of ['supplierReadyAt','confirmedAt','proofAt','approvedAt'])assert.equal(o[k],undefined);
  s=Custom.syncTask(s,o,at(26));
  assert.equal(linked(s).status,'todo');
  assert.equal(linked(s).assignee,'sarah');
  assert.equal(linked(s).description.split('Handle with care').length,2);
  const removed={...s,tasks:s.tasks.filter(t=>t.id!==linked(s).id),deletedOrderTasks:[linked(s).id]};
  assert.equal(Custom.syncTask(removed,o,at(27)),removed);
  assert.equal(linked(Custom.refreshTasks(removed,[o],at(27))),undefined);
});
