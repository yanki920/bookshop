import {test} from 'node:test';import assert from 'node:assert/strict';import model from '../delivery-model.js';
const at='2026-10-17T12:00:00.000Z';
function invoice(){return model.create({number:'INV-20',supplier:'Sample supplier',invoiceDate:'2026-10-17',worker:'Worker',lines:Array.from({length:20},(_,i)=>({code:'B'+i,title:'Book '+i,quantity:1}))},{id:'inv1',at});}
const change=(o,action,extra={})=>model.update(o,{version:o.version,worker:'Worker',action,...extra},at);
test('20-item invoice: 18 arrived, unchecked is not missing; complete with 2 explicitly missing',()=>{let o=invoice();o=change(o,'start');let lines=o.lines.map((l,i)=>({...l,checked:i<18,good:i<18?1:0}));o=change(o,'save',{lines});assert.equal(model.totals(o).unchecked,2);assert.equal(model.totals(o).missing,0);assert.throws(()=>change(o,'finish',{lines}),/Check every/);lines=lines.map(l=>({...l,checked:true}));o=change(o,'finish',{lines});assert.equal(o.status,'checked');assert.deepEqual(model.totals(o),{invoiced:20,good:18,damaged:0,missing:2,unchecked:0});assert.match(model.draft(o),/B18/);assert.match(model.draft(o),/B19/);assert.ok(!model.draft(o).includes('B17 —'));assert.equal(o.reviews.length,1);});
test('damage evidence and original check survive corrections; no customer fields in supplier records',()=>{let o=invoice();o=change(o,'start');o=change(o,'finish',{lines:o.lines.map((l,i)=>({...l,checked:true,good:i?1:0,damaged:i?0:1,photos:i?[]:[{name:'damage.jpg',data:'data:image/jpeg;base64,YWJj'}]}))});const old=JSON.stringify(o.reviews[0]);assert.match(model.draft(o),/1 item arrived damaged/);assert.throws(()=>change(o,'save',{lines:o.lines}),/reopen/);o=change(o,'reopen',{reason:'Replacement arrived'});o=change(o,'finish',{lines:o.lines.map(l=>({...l,good:1,damaged:0}))});assert.equal(o.reviews.length,2);assert.equal(JSON.stringify(o.reviews[0]),old);assert.equal(model.draft(o),'');assert.equal(o.originalLines[0].quantity,1);assert.ok(!JSON.stringify(o).includes('customer'));});
test('quantity validation, duplicate lines, stale revisions and duplicate ids are rejected',()=>{let o=change(invoice(),'start');assert.throws(()=>model.update(o,{version:1,worker:'W',action:'note',note:'test'},at),/Another worker/);assert.throws(()=>change(o,'save',{lines:o.lines.map(l=>({...l,good:2}))}),/cannot exceed/);const rows=o.lines.map(l=>({...l}));rows[1]=rows[0];assert.throws(()=>change(o,'save',{lines:rows}),/duplicate/);assert.throws(()=>change(o,'reopen',{reason:'x'}),/completed/);});
test('25 expected: 24 received reports one missing; 25 received completes without complaint',()=>{let o=model.create({number:'COUNT-25',supplier:'Sample supplier',invoiceDate:'2026-10-17',worker:'Worker',lines:[{code:'ITEM25',title:'Sample item',quantity:25}]},{id:'count25',at});o=change(o,'start');o=change(o,'finish',{lines:o.lines.map(l=>({...l,checked:true,good:24}))});assert.equal(model.totals(o).missing,1);assert.match(model.draft(o),/1 missing item/);o=change(o,'reopen',{reason:'Last item located'});o=change(o,'finish',{lines:o.lines.map(l=>({...l,good:25}))});assert.equal(model.totals(o).missing,0);assert.equal(model.draft(o),'');assert.equal(o.reviews[0].totals.missing,1);});

test('only a finished invoice with discrepancies prepares a single editable supplier email',()=>{
  const started=change(invoice(),'start');
  const lines=started.lines.map((l,i)=>({...l,checked:true,good:i<2?0:1,damaged:i===1?1:0,
    notes:'Private shop note',photos:i===1?[{name:'private.jpg',data:'data:image/jpeg;base64,YWJj'}]:[]}));
  const saved=change(started,'save',{lines});
  assert.equal(model.supplierEmail(saved),null);
  const result=change(saved,'finish',{lines});
  const message=model.supplierEmail(result);
  assert.equal(message.subject,'Invoice INV-20 — delivery issue');
  assert.match(message.body,/1 missing item/);
  assert.match(message.body,/1 item arrived damaged/);
  assert.doesNotMatch(message.body,/B2 —|Private shop note|private.jpg|base64/);
  assert.equal(result.lines[1].notes,'Private shop note');
  const url=new URL(model.composeSupplierEmail('delivery@example.invalid',message.subject,message.body+'\nA & B?'));
  assert.equal(url.origin,'https://mail.google.com');
  assert.equal(url.searchParams.get('view'),'cm');
  assert.equal(url.searchParams.get('to'),'delivery@example.invalid');
  assert.equal(url.searchParams.get('su'),message.subject);
  assert.equal(url.searchParams.get('body'),message.body+'\nA & B?');
  for(const address of ['','one@example.invalid,other@example.invalid','x@y.invalid\r\nBcc:a@b.invalid']){
    assert.throws(()=>model.composeSupplierEmail(address,message.subject,message.body));
  }
  assert.throws(()=>model.composeSupplierEmail('a@b.invalid','subject','A'.repeat(8500)),/Copy message/);
  const reopened=change(result,'reopen',{reason:'Replacement'});
  assert.equal(model.supplierEmail(reopened),null);
  assert.equal(model.supplierEmail(change(reopened,'finish',{lines:lines.map(l=>({...l,damaged:0,good:1}))})),null);
});

test('stickers use reserved copies before check-in and only good copies after finishing',()=>{
  const row={reserved:3,ready:1};
  assert.equal(model.stickerCount({status:'awaiting'},row),3);
  assert.equal(model.stickerCount({status:'checking'},row),3);
  assert.equal(model.stickerCount({status:'checked'},row),1);
  assert.equal(model.stickerCount({status:'checked'},{...row,ready:0}),0);
});
