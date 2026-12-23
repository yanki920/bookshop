import test from 'node:test';
import assert from 'node:assert/strict';
import {createDeliveryScan,scanDeliveries,compareDeliveries} from '../hosted/delivery-suggestions.mjs';
import {LEHMANNS_DELIVERY_SENDER} from '../hosted/lehmanns-delivery-parser.mjs';

const date=Date.parse('2026-12-21T10:00:00Z');
const message=(ref,title,quantity=1)=>({
  from:LEHMANNS_DELIVERY_SENDER,subject:'A shipment from order #'+ref+' has been delivered',receivedAt:date,
  text:'Order #'+ref+'\nYour order has been delivered\nUPS tracking number: 1Z777777\nItems in this shipment\n'+title+' × '+quantity,
});
function fakeGmail() {
  const messages={a:message('LB101','Permission to Receive'),b:message('LB102','Title B',2),c:message('LB101','Permission to Receive')};
  const reads=[];
  return {reads,async listMessages(email,{query,pageToken}){
    assert.equal(email,'tiferesjudaica@gmail.com');
    assert.ok(query.includes(LEHMANNS_DELIVERY_SENDER));
    const ids=pageToken?['b','c']:['a','a'];
    return {messages:ids.map(id=>({id})),nextPageToken:pageToken?null:'more'};
  }, async getDeliveryMessage(email,id){reads.push(id);return messages[id];}};
}
test('paginates, deduplicates repeats without merging different orders in one parcel, and reuses parsed IDs',async()=>{
  const gmail=fakeGmail();
  const first=await scanDeliveries(gmail);
  assert.equal(first.deliveries.length,2);
  assert.deepEqual(gmail.reads,['a','b','c']);
  assert.deepEqual(first.deliveries.map(d=>d.lines[0].quantity),[1,2]);
  gmail.reads.length=0;
  const second=await scanDeliveries(gmail,first);
  assert.equal(second.deliveries.length,2);
  assert.deepEqual(gmail.reads,['c']);
  assert.equal(second.truncated,false);
});
test('coalesces simultaneous scans; matching uses current quantity, status, date and supplier',async()=>{
  const gmail=fakeGmail(), load=createDeliveryScan();
  const [a,b]=await Promise.all([load(gmail),load(gmail)]);
  assert.equal(a,b);
  assert.deepEqual(gmail.reads,['a','b','c']);
  const book={kind:'Customer',book:'Title B',supplier:'Lehmanns',quantity:2,status:'new',received:0,reference:'TF-B'};
  const orders=[book,{...book,reference:'TF-LATE',createdAt:'2026-12-22'},{...book,reference:'TF-WRONG',supplier:'Other'},
    {...book,book:'Permission to Recieve',quantity:1,reference:'TF-A'}];
  const report=compareDeliveries(a,orders);
  assert.equal(report.lineCount,2); assert.equal(report.unitCount,3);
  assert.deepEqual(report.items.map(i=>[i.reference,i.confidence]),[['TF-A','possible'],['TF-B','exact']]);
  assert.equal(compareDeliveries(a,[{...book,status:'received'}]).items.length,0);
  for (const alternate of [[{...book,quantity:3}],[{...book,received:1}],[book,{...book,reference:'TF-2'}],
    [book,{...book,reference:'TF-2',status:'collected'}]]) {
    assert.ok(compareDeliveries(a,alternate).items.every(i=>i.confidence==='possible'));
  }
});
test('groups by Brussels arrival date while checking duplicate matches across days',()=>{
  const notice={complete:true,lines:[{title:'A book',quantity:1}]};
  const deliveries=[{...notice,reference:'LB1',receivedAt:Date.parse('2026-12-22T22:59:00Z')},
    {...notice,reference:'LB2',receivedAt:Date.parse('2026-12-22T23:01:00Z')},
    {...notice,reference:'LB3',lines:[{title:'Other item',quantity:4}],receivedAt:Date.parse('2026-12-23T03:00:00Z')}];
  const book={kind:'Customer',book:'A book',supplier:'Lehmanns',reference:'TF-1',quantity:1,status:'new'};
  const report=compareDeliveries({deliveries},[book]);
  assert.deepEqual(report.days.map(d=>[d.date,d.mailCount,d.unitCount,d.unmatchedCount]),
    [['2026-12-23',2,5,1],['2026-12-22',1,1,0]]);
  assert.deepEqual(report.days.map(d=>d.items[0].confidence),['possible','possible']);
  assert.equal(report.unitCount,6);
});

test('keeps unmatched lines and closed or later orders visible without crediting another receipt',()=>{
  const lines=[
    {title:'Already stocked',quantity:8},
    {title:'דגל מחנה אפרים עם פניני דגל מחנה אפרים פאר מקדושים',quantity:1},
    {title:'Kleinman Ed Midrash Rabbah Shemos Vol 1 Parshiyos Shemos',quantity:1},
    {title:'Permission to Receive',quantity:1},
    {title:'היו דברים מעולם עה״ת בראשית',quantity:6},
    {title:'Completely unrelated title',quantity:4},
  ];
  const delivery={reference:'LB20',messageId:'m20',complete:true,receivedAt:date,lines};
  const base={kind:'Customer',supplier:'Lehmanns',status:'new',quantity:1};
  const orders=[
    {...base,reference:'TF-A',book:'Already stocked',status:'collected',quantity:6,createdAt:'2026-12-23'},
    {...base,reference:'TF-B',book:'דגל פאר'},
    {...base,reference:'TF-C',book:'Kleinman Ed Midrash Rabbah: Shemos 2 vol'},
    {...base,reference:'TF-D',book:'Permission to Recieve'},
    {...base,reference:'TF-E',book:'היו דברים מעולם בראשית',quantity:4,createdAt:'2026-12-23'},
    {...base,reference:'TF-X',book:'Completely unrelated title',supplier:'Other'},
  ];
  const before=structuredClone(orders);
  const day=compareDeliveries({deliveries:[delivery]},orders).days[0];
  assert.deepEqual(day.items.map(i=>[i.reference,i.confidence]),[['TF-B','possible'],['TF-C','possible'],['TF-D','possible']]);
  assert.match(day.items[1].reason,/volume of the set/);
  assert.equal(day.unmatched.length,3);
  const [closed,late,none]=day.unmatched;
  assert.equal(closed.candidates[0].reference,'TF-A');
  assert.equal(closed.candidates[0].status,'collected');
  assert.match(closed.candidates[0].reason,/quantities differ.*Receipt is already recorded.*link.*unconfirmed/);
  assert.equal(late.candidates[0].reference,'TF-E');
  assert.match(late.candidates[0].reason,/quantities differ.*entered after/);
  assert.deepEqual([none.supplierOrder,none.title,none.quantity,none.candidates],['LB20','Completely unrelated title',4,[]]);
  assert.match(none.reason,/No matching title/);
  assert.deepEqual(orders,before);
});

test('shows both original supplier lines of a recorded set only for its own delivery',()=>{
  const lines=[{title:'Shemos Vol 1',quantity:1},{title:'Shemos Vol 2',quantity:1}];
  const shipment={reference:'LB20',messageId:'parcel20',tracking:'TRACK20',complete:true,receivedAt:date,lines};
  const order={kind:'Customer',book:'Shemos 2 vol',supplier:'Lehmanns',quantity:1,status:'received',reference:'TF-1',
    lehmanns:{stage:'delivered',reference:'LB20',messageId:'parcel20',tracking:'TRACK20',
      lines:lines.map(line=>({title:line.title.toLowerCase(),quantity:1}))}};
  const other={...shipment,reference:'LB21',messageId:'parcel21'};
  const {days:[day]}=compareDeliveries({deliveries:[shipment,other]},[order]);
  assert.deepEqual(day.items.map(i=>[i.reference,i.deliveredTitle,i.confidence]),
    [['TF-1','Shemos Vol 1','applied'],['TF-1','Shemos Vol 2','applied']]);
  assert.deepEqual(day.unmatched.map(i=>i.supplierOrder),['LB21','LB21']);
});
