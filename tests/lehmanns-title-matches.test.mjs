import assert from 'node:assert/strict';
import test from 'node:test';
import {MemoryStore} from './helpers/hosted-store.mjs';
import {reconcileLehmanns} from '../hosted/lehmanns-reconcile.mjs';
import {transposedTitle} from '../hosted/lehmanns-title-matches.mjs';

const first=Date.parse('2026-12-12T15:00:00Z');
const set='Kleinman Ed Midrash Rabbah: Shemos 2 vol';
const book='Permission to Receive';
const part=(n,subtitle)=>'Artscroll: Kleinman Ed Midrash Rabbah: Shemos Vol '+n+' Parshiyos '+subtitle;
const one=part(1,'Shemos through Beshalach'),two=part(2,'Yisro through Pikudei');
const line=(title,quantity=1)=>({title,quantity});
function notice(stage,lines,overrides={}) {
  return {reference:'LB456',messageId:stage,stage,complete:true,receivedAt:first+['ordered','dispatched','delivered'].indexOf(stage)*1000,
    tracking:stage==='ordered'?'':'TRACK12345',lines,...overrides};
}
async function setup(titles) {
  const store=new MemoryStore();
  await store.transaction([],tx=>titles.forEach((title,i)=>{
    const id=String(i+1);
    tx.put('orders',id,{id,reference:'TF-'+id,book:title,kind:'Customer',supplier:'Lehmanns',status:'new',quantity:1,
      received:0,damaged:0,version:1,createdAt:new Date(first-1000).toISOString(),history:[]});
  }));
  return store;
}
test('only an isolated adjacent-letter typo can match a distinct, fully specified long title',async()=>{
  const target='Permission to Recieve',event=notice('delivered',[line(book)]);
  const store=await setup([target]);
  assert.equal((await reconcileLehmanns(store,[event])).applied.length,1);
  assert.equal((await store.get('orders','1')).lehmanns.title,book.toLowerCase());
  for (const texts of [[target,book],[target,target]]) {
    assert.equal((await reconcileLehmanns(await setup(texts),[event])).applied.length,0);
  }
  for (const [a,b] of [['recieve','receive'],['big reiceve','big receive'],['the reader pocket','the reader pcoket'],
    ['the reader edition','the reader ediiton'],['a book volumen 2','a book volumne 2'],['שומר אמונים','שומר אמנויום']]) {
    assert.equal(transposedTitle(a,b),false);
  }
});
test('the matching supplier volume lines in one notice represent one complete customer set',async()=>{
  const store=await setup([set]);
  const events=['ordered','dispatched','delivered'].map(stage=>notice(stage,[line(two),line(one)]));
  store.conflicts=1;
  const results=await Promise.all([reconcileLehmanns(store,events),reconcileLehmanns(store,events)]);
  assert.equal(results.reduce((sum,r)=>sum+r.applied.length,0),3);
  const order=await store.get('orders','1');
  assert.equal(order.received,1);
  assert.equal(order.status,'received');
  assert.deepEqual(order.history.map(h=>h.source.stage),['ordered','dispatched','delivered']);
  assert.deepEqual(order.lehmanns.lines.map(l=>l.quantity),[1,1]);
  assert.equal((await store.list('meta')).length,2);
  assert.equal((await reconcileLehmanns(store,events)).applied.length,0);
  await store.transaction([],tx=>tx.delete('orders','1'));
  const replacement={...order,id:'other',reference:'TF-99',status:'new',received:0,book:one,lehmanns:null};
  await store.transaction([],tx=>tx.put('orders','other',replacement));
  assert.equal((await reconcileLehmanns(store,events)).applied.length,0);
});
test('missing or disputed volumes, competing purchases, explicit POs and different deliveries require review',async()=>{
  const both=[line(one),line(two)];
  const delivered=notice('delivered',both);
  for (const [titles,events] of [
    [[set],[notice('delivered',[line(one)])]],
    [[set],[notice('delivered',[line(one),line(two,2)])]],
    [[set],[notice('delivered',[line(one),line(part(3,'Yisro through Pikudei'))])]],
    [[set],[notice('delivered',[line(one),line(two.replace('Shemos Vol','Shemos large size Vol'))])]],
    [[set],[notice('delivered',[line(one)]),notice('delivered',[line(two)],{messageId:'second',tracking:'TRACK999'})]],
    [[set],[notice('delivered',[line(one)]),notice('delivered',[line(two)],{messageId:'second',reference:'LB457'})]],
    [[set],[delivered,notice('ordered',both,{shopReference:'TF-99'})]],
    [[set],[delivered,notice('delivered',both,{messageId:'other',reference:'LB457'})]],
    [[set],[delivered,notice('ordered',[],{complete:false})]],
    [[set,one],[delivered]],
    [[set,'Midrash Rabbah Shemos Vol 1'],[delivered]],
    [[set,set],[delivered]],
  ]) {
    const store=await setup(titles);
    assert.equal((await reconcileLehmanns(store,events)).applied.length,0,JSON.stringify([titles,events]));
  }
});
