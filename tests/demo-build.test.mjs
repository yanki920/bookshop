import {test} from 'node:test';import assert from 'node:assert/strict';import {execFileSync} from 'node:child_process';import {mkdtempSync,readFileSync,rmSync} from 'node:fs';import path from 'node:path';import {tmpdir} from 'node:os';import vm from 'node:vm';
test('standalone build embeds one valid script, including regular-expression dollar literals',()=>{const dir=mkdtempSync(path.join(tmpdir(),'trial-build-'));try{execFileSync(process.execPath,['tools/build-demo.mjs',dir]);const html=readFileSync(path.join(dir,'Tiferes-Trial.html'),'utf8');const scripts=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];assert.equal(scripts.length,1);assert.doesNotThrow(()=>new vm.Script(scripts[0][1]));assert.ok(scripts[0][1].includes('DeliveryModel'));assert.ok(!html.includes('src="/app.js"'));}finally{rmSync(dir,{recursive:true,force:true});}});
import {randomUUID} from 'node:crypto';
import CustomOrders from '../custom-orders.js';
import DeliveryModel from '../delivery-model.js';
import ShopCatalog from '../shop-catalog.js';
import TeamModel from '../team-model.js';

test('standalone trial saves all books together, allows manual corrections, and rejects stale group deletion',async()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'trial-books-'));
  try {
    execFileSync(process.execPath,['tools/build-demo.mjs',dir]);
    const html=readFileSync(path.join(dir,'Tiferes-Trial.html'),'utf8');
    const source=html.split('// Begin standalone shop API')[1].split('// End standalone shop API')[0];
    const state=new Map();
    const localStorage={getItem:key=>state.get(key)??null,setItem:(key,value)=>state.set(key,value)};
    const window={fetch:()=>assert.fail('Trial must not call external services')};
    vm.runInNewContext(source,{window,document:{addEventListener(){}},localStorage,sessionStorage:localStorage,
      crypto:{randomUUID},CustomOrders,DeliveryModel,ShopCatalog,TeamModel,Response,structuredClone});
    const request=async(id,body,expected=200)=>{
      const response=await window.fetch('/api/orders'+(id?'/'+id:''),body?{method:'POST',body:JSON.stringify(body)}:{});
      const data=await response.json();
      assert.equal(response.status,expected,JSON.stringify(data));
      return data;
    };
    const before=await request();
    const order={customer:'Trial reader',owner:'Tester',kind:'Customer',payment:'Paid',channel:'None',
      books:[{book:'Book A',erplyCode:'001',supplier:'Lehmanns'},{book:'Book B',quantity:2}]};
    await request('',{...order,books:[...order.books,{book:''}]},400);
    assert.deepEqual(await request(),before);
    const {books:[first,second]}=await request('',order,201);
    const updated=await request(second.id,{action:'edit',version:second.version,customer:'Corrected name'});
    const {books}=await request(updated.id,{action:'add-books',version:updated.version,books:[{book:'Book C'}]});
    assert.equal(books.length,3);
    assert.ok(books.every(o=>o.customer==='Corrected name' && o.groupReference===first.reference));
    assert.equal(books[2].payment,'Unpaid');
    const versions=Object.fromEntries(books.map(o=>[o.id,o.version]));
    const status=await request(first.id,{action:'status',version:versions[first.id],worker:'Tester',status:'received'});
    await request(first.id,{action:'notify',version:status.version},400);
    await request(first.id,{action:'delete-group',versions},409);
    versions[first.id]=status.version;
    await request(first.id,{action:'delete-group',versions});
    assert.deepEqual(await request(),before);
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});
