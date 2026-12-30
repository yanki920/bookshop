import {test} from 'node:test';
import assert from 'node:assert/strict';
import Chain from '../delivery-chain.js';
import Delivery from '../delivery-model.js';

const at='2026-12-29T14:00:00Z';
function invoice(lines=[['0012',1]],patch={}){
  const row=Delivery.create({number:'INV510007',supplier:'Lehmanns',invoiceDate:'2026-12-29',worker:'Reader',
    lines:lines.map(([code,quantity])=>({code,quantity,title:'Same title'}))},{id:'i1',at});
  return {...row,source:'lehmanns-gmail',...patch};
}
function order(id,patch={}){
  return {id,reference:'TF-'+id,customer:'Customer '+id,kind:'Customer',productType:'book',book:'Same title',
    supplier:'Lehmanns',erplyCode:'0012',quantity:1,createdAt:at,orderedAt:at,status:'ordered',
    location:'Tiferes',version:1,history:[],received:0,damaged:0,...patch};
}
const ids=(i,orders)=>Chain.plan(i,null,orders).rows.map(row=>row.orderId);

test('automatic reservations require an eligible customer book placed by the Brussels invoice day',()=>{
  const i=invoice([['0012',30]]);
  const orders=[
    order('same-day',{orderedAt:'2026-12-29T22:59:59Z'}),
    order('tomorrow',{orderedAt:'2026-12-29T23:00:00Z'}),
    order('created-later',{createdAt:'2026-12-29T23:00:00Z'}),
    order('undated',{createdAt:null,orderedAt:null}),
    order('dispatched',{orderedAt:null,status:'dispatched'}),
    order('new',{status:'new'}),order('deleted',{deleted:true}),order('collected',{status:'collected'}),
    order('stamp',{productType:'stamp'}),order('stock',{kind:'Stock'}),order('other',{supplier:'Other'}),
  ];
  assert.deepEqual(ids(i,orders),['same-day','dispatched']);
  const summer=invoice([['0012',2]],{invoiceDate:'2026-06-29'});
  assert.deepEqual(ids(summer,[
    order('before',{createdAt:'2026-06-29T21:59:59Z',orderedAt:null}),
    order('after',{createdAt:'2026-06-29T22:00:00Z',orderedAt:null})
  ]),['before']);
});

test('no guess from title, different SKU, prior PO, or edited email evidence',()=>{
  const i=invoice([['0012',10],['',1],['978-0-306-40615-7',1]],{supplierReferences:['LB100']});
  const mail={messageId:'verified',at,reference:'LB100',stage:'dispatched',codes:{sku:'0012',barcode:'09780306406157'}};
  const verified={erplyCode:'',isbn:'09780306406157',lehmanns:mail};
  const rows=[
    order('sku',{book:'Different title',supplier:'Lehmans'}),
    order('short',{erplyCode:'12'}),order('title',{erplyCode:''}),
    order('isbn',{erplyCode:'',isbn:'9780306406157'}),
    order('prior',{lehmanns:{reference:'LB101'}}),
    order('verified',verified),order('conflict',{...verified,erplyCode:'0142'}),
    order('stale',{...verified,history:[{at:'2026-12-29T14:01:00Z',text:'Order details updated'}]}),
    order('inferred',{...verified,lehmanns:{...mail,codeHistory:['archive']}}),
    order('unverified',{...verified,lehmanns:{...mail,messageId:''}})
  ];
  assert.deepEqual(ids(i,rows),['sku','verified','isbn']);
  assert.deepEqual(ids(invoice([['0012',1],['9780306406157',1]]),[order('ambiguous',{isbn:'9780306406157'})]),[]);
});

test('a shortage shared by two orders is left for staff, a unique partial quantity can be reserved',()=>{
  const i=invoice([['0012',2]]);
  const one=order('one',{quantity:3}),two=order('two');
  assert.deepEqual(ids(i,[two,one]),[]);
  assert.deepEqual(ids(i,[one,two]),[]);
  assert.equal(Chain.plan(i,null,[one]).rows[0].reserved,2);
  assert.deepEqual(ids({...i,status:'checked'},[one]),[]);
});

test('split rows use each unit once, persist reservations and leave the candidate orders unchanged',()=>{
  const i=invoice([['0012',1],['0012',3]]);
  const orders=[order('one',{quantity:2}),order('two')],before=structuredClone(orders);
  const allocation=Chain.plan(i,null,orders);
  assert.deepEqual(allocation.rows.map(r=>[r.lineId,r.orderId,r.reserved,r.ready]),
    [['line-1','one',1,0],['line-2','one',1,0],['line-2','two',1,0]]);
  assert.equal(Delivery.allocationLabels(i,allocation).length,3);
  assert.deepEqual(Chain.plan(i,allocation,orders),allocation);
  assert.deepEqual(Chain.plan({...i,id:'i2'},null,orders,[allocation]).rows,[]);
  assert.deepEqual(orders,before);
});

test('an empty imported plan stays empty on re-open and accepts explicit manual edits and removal',()=>{
  const i=invoice(),customer=order('one'),empty=Chain.plan(i,null,[]);
  assert.deepEqual(Chain.plan(i,empty,[customer]),empty);
  const linked=Delivery.saveAllocations(i,empty,{version:0,rows:[{id:'manual',lineId:i.lines[0].id,
    orderId:customer.id,customer:customer.customer,orderReference:customer.reference,reserved:1,ready:0}]});
  assert.equal(Chain.plan(i,linked,[customer]).rows[0].id,'manual');
  const removed=Delivery.saveAllocations(i,linked,{version:1,rows:[]});
  assert.deepEqual(Chain.plan(i,removed,[customer]).rows,[]);
  assert.deepEqual(ids({...i,source:undefined},[order('manual',{erplyCode:''})]),['manual']);
});
