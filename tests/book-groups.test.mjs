import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createHostedApp} from '../hosted/app.mjs';
import {reconcileLehmanns} from '../hosted/lehmanns-reconcile.mjs';
import {MemoryStore} from './helpers/hosted-store.mjs';

const customer={customer:'Test reader',owner:'Shop owner',kind:'Customer',channel:'SMS',payment:'Unpaid',
  phone:'',email:'',location:'Tiferes',notes:'For pickup'};
const first={book:'One',isbn:'A100',erplyCode:'0012',quantity:1,supplier:'Lehmanns'};
const second={book:'Two',isbn:'B200',erplyCode:'0013',quantity:2,supplier:'Lehmanns',notes:'Two copies'};
const versions=lines=>Object.fromEntries(lines.map(line=>[line.id,line.version]));
async function fixture() {
  const store=new MemoryStore();
  const env={SUPABASE_URL:'https://testing.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-only',
    BOOKSHOP_ACCESS_PASSWORD:randomUUID(),BOOKSHOP_OWNER_PASSWORD:randomUUID()};
  const noNetwork=()=>{throw Error('Fixtures must never send messages or call a service.');};
  const app=createHostedApp({store,env,gmailFetcher:noNetwork,textmagicFetcher:noNetwork,erplyFetcher:noNetwork});
  let cookie='';
  async function api(path,body,expected=200) {
    const response=await app(new Request('https://shop.example.test/api/'+path,{
      method:body?'POST':'GET',headers:{cookie,'Content-Type':'application/json'},body:JSON.stringify(body)
    }));
    if(response.headers.has('set-cookie')) cookie=response.headers.get('set-cookie').split(';')[0];
    const result=await response.json();
    assert.equal(response.status,expected,JSON.stringify(result));
    return result;
  }
  await api('shop/login',{password:env.BOOKSHOP_ACCESS_PASSWORD});
  const change=(line,body,expected)=>api('orders/'+line.id,{version:line.version,...body},expected);
  return {api,store,change};
}

test('grouped creation is atomic, keeps codes and unique references, and counts a deposit just once',async()=>{
  const {api,store}=await fixture();
  for (const books of [[],[first,{...second,quantity:0}],[first,{...second,erplyCode:'bad\ncode'}],[first,{...second,productType:'stamp'}]]) {
    await api('orders',{...customer,books},400);
  }
  assert.deepEqual(await api('orders'),[]);
  assert.deepEqual(await api('suppliers'),[]);
  store.conflicts=1;
  const group=await api('orders',{...customer,payment:'Deposit',depositAmount:12.50,books:[first,second]},201);
  const [one,two]=group.books;
  assert.equal(group.id,one.id);
  assert.equal(group.groupReference,one.reference);
  assert.equal(group.groupReference,two.groupReference);
  assert.equal(one.groupId,two.groupId);
  assert.deepEqual([one.lineNumber,two.lineNumber],[1,2]);
  assert.notEqual(one.reference,two.reference);
  assert.deepEqual([one.erplyCode,two.erplyCode],['0012','0013']);
  assert.deepEqual([one.notes,two.notes],['For pickup','Two copies']);
  assert.deepEqual([one.payment,two.payment],['Deposit','Unpaid']);
  assert.equal(one.depositAmount+two.depositAmount,12.50);
  assert.deepEqual(await api('orders'),group.books);
  assert.equal((await api('suppliers')).length,1);
});

test('supplier mail, manual notification, payment, collection and correction progress independently for each book',async()=>{
  const {api,change,store}=await fixture();
  const {books:[one,two]}=await api('orders',{...customer,books:[first,second]},201);
  await reconcileLehmanns(store,[{reference:'LB50000',messageId:'fixture',complete:true,stage:'delivered',
    shopReference:one.groupReference,receivedAt:Date.parse(two.createdAt)+1000,
    lines:[{title:'Alternate supplier title',quantity:2,codes:{sku:'0013'}}]}]);
  let [original,delivered]=await api('orders');
  assert.deepEqual(original,one);
  assert.equal(delivered.status,'received');
  assert.equal(delivered.received,2);
  await change(delivered,{action:'notify'},400);
  await change(delivered,{action:'collect'},400);
  delivered=await change(delivered,{action:'status',status:'notified',worker:'Shop owner'});
  delivered=await change(delivered,{action:'edit',payment:'Paid'});
  delivered=await change(delivered,{action:'collect'});
  assert.equal(delivered.status,'collected');
  assert.deepEqual((await api('orders'))[0],one);
  const updated=await change(one,{action:'edit',phone:'+32 000 000000',location:'Judaica Plus',book:'Corrected title'});
  const sibling=(await api('orders')).find(line=>line.id===two.id);
  assert.equal(sibling.location,updated.location);
  assert.equal(sibling.phone,updated.phone);
  assert.equal(sibling.version,delivered.version+1);
  assert.equal(sibling.status,'collected');
  assert.equal(sibling.payment,'Paid');
  assert.equal(sibling.book,two.book);
  assert.equal(sibling.erplyCode,two.erplyCode);
  assert.equal(updated.erplyCode,undefined);
  assert.equal(updated.payment,'Unpaid');
});

test('legacy book can be extended, first book removed and order extended again with stable group reference',async()=>{
  const {api,change}=await fixture();
  const legacy=await api('orders',{...customer,...first,payment:'Paid'},201);
  assert.equal(legacy.groupId,undefined);
  await change(legacy,{action:'add-books',books:[second,{book:''}]},400);
  assert.deepEqual(await api('orders'),[legacy]);
  const {books:[root,line]}=await change(legacy,{action:'add-books',books:[second]});
  assert.equal(root.groupId,legacy.id);
  assert.equal(root.id,legacy.id);
  assert.equal(line.payment,'Unpaid');
  assert.equal(root.payment,'Paid');
  assert.equal(line.groupReference,legacy.reference);
  await change(legacy,{action:'add-books',books:[second]},409);
  await change(root,{action:'delete'});
  const next=await change(line,{action:'add-books',books:[{book:'Three',supplier:'Elsewhere'}]});
  assert.equal(next.books.length,2);
  assert.equal(next.lineNumber,3);
  assert.equal(next.groupReference,legacy.reference);
  assert.equal(next.customer,legacy.customer);
  assert.equal(next.quantity,1);
  assert.notEqual(next.reference,legacy.reference);
});

test('delete group validates the entire reviewed list, releases invoice allocations, and propagates all removals to other tills',async()=>{
  const {api,change,store}=await fixture();
  const other=await api('orders',{...customer,...first},201);
  const {books}=await api('orders',{...customer,books:[first,second],payment:'Paid'},201);
  const placed=await Promise.all(books.map(line=>change(line,{action:'order',supplier:'Lehmanns'})));
  const inv=await api('invoices',{supplier:'Lehmanns',number:'INV500',invoiceDate:'2026-12-24',worker:'Fixture',
    lines:placed.map(line=>({title:line.book,code:line.isbn,quantity:line.quantity}))});
  assert.equal((await api('invoice-allocations/'+inv.id)).rows.length,2);
  const remove=(lines,status)=>change(placed[0],{action:'delete-group',versions:versions(lines)},status);
  await remove([placed[0]],409);
  await remove([...placed,other],409);
  const arrived=await change(placed[1],{action:'status',status:'received',worker:'Shop owner'});
  const collected=await change(arrived,{action:'collect'});
  await remove(placed,409);
  assert.equal((await api('orders')).length,3);
  const {revision}=await api('state');
  store.conflicts=1;
  const result=await remove([placed[0],collected],200);
  assert.deepEqual(result.ids,books.map(book=>book.id));
  assert.deepEqual((await api('invoice-allocations/'+inv.id)).rows,[]);
  assert.deepEqual(await api('orders'),[other]);
  assert.deepEqual((await api('state?since='+revision)).deletedOrderIds.sort(),result.ids.sort());
  const fresh=await api('orders',{...customer,...second},201);
  assert.ok(!books.some(line=>line.reference===fresh.reference));
});
