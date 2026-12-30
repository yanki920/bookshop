import test from 'node:test';
import assert from 'node:assert/strict';
import {MemoryStore} from './helpers/hosted-store.mjs';
import {createHostedGmailService} from '../hosted/gmail.mjs';
import {scanTradeInvoices} from '../hosted/lehmanns-invoice-mail.mjs';
import {parseTradePages} from '../hosted/lehmanns-trade-pdf.mjs';
import {tradeInvoiceKey,tradeMailStatusId} from '../hosted/trade-invoice-key.mjs';
import {deleteRecord} from '../hosted/record-delete.mjs';

const now=Date.UTC(2026,11,21,12),minute=60000;
const accounts=['info','yossi','books','shop'].map(name=>name+'@example.invalid');
const order={id:'fixture-order',reference:'TF-9000',customer:'Fictional reader',kind:'Customer',productType:'book',
  supplier:'Lehmanns',book:'Different customer title',erplyCode:'0012',quantity:2,received:0,status:'ordered',
  orderedAt:'2026-12-18T10:00:00Z',createdAt:'2026-12-17T10:00:00Z',version:4,history:[]};
const team={version:3,messages:[],tasks:[{id:'keep-me',link:{type:'order',id:order.id}}]};
// PDF geometry is covered separately. Feed the real table parser synthetic page text.
const page=Buffer.from([
  '%PDF-1.7','Lehmanns Wholesale Books Ltd','Invoice No: INV999700','Invoice Date: 20/12/2026',
  'Tiferes BV','Customer Reference: LB9234','Item No. Ordered Sent Description Retail Discount Price Net Total',
  '0012  4  2  Fictional title  5.00  0.00  5.00  0.00  10.00','Subtotal 10.00'
].join('\n'));
const parse=bytes=>parseTradePages([bytes.toString()]);

async function fixture(){
  const store=new MemoryStore();
  await store.transaction([],tx=>{
    tx.put('orders',order.id,order);
    tx.put('team','workspace',team);
  });
  const boxes=accounts.map(()=>new Map()),requests=[],downloads=[];
  const put=(i,id,patch={})=>boxes[i].set(id,{
    from:'Invoices <fixture@lehmanns.co.uk>',auth:'mx.google.com; dmarc=pass header.from=lehmanns.co.uk',
    subject:'Invoice 999700',filename:'invoice.pdf',bytes:page,...patch
  });
  const gmail=createHostedGmailService({
    env:{GMAIL_CLIENT_ID:'fixture',GMAIL_CLIENT_SECRET:'test-only',GMAIL_REDIRECT_URI:'https://example.invalid/callback'},
    mailboxes:accounts,clock:()=>now,
    store:new Map(accounts.map((a,i)=>[a,{accessToken:'fixture-'+i,expires:now+3600000}])),
    fetcher:async(url,options)=>{
      const u=new URL(url),i=accounts.findIndex((_,index)=>options.headers.Authorization==='Bearer fixture-'+index);
      requests.push({url:u,method:options.method||'GET',i});
      const [,id,attachment]=/^\/gmail\/v1\/users\/me\/messages(?:\/([\w-]+)(\/attachments\/file)?)?$/.exec(u.pathname)||[];
      if(!id)return Response.json({messages:[...boxes[i].keys()].map(id=>({id})),resultSizeEstimate:boxes[i].size});
      const m=boxes[i].get(id);
      if(attachment){
        downloads.push([i,id]);
        if(m.fail)return new Response('upstream unavailable',{status:503});
        return Response.json({size:m.bytes.length,data:m.bytes.toString('base64url')});
      }
      return Response.json({id,internalDate:String(now-minute),labelIds:['INBOX'],payload:{mimeType:'multipart/mixed',
        headers:[{name:'From',value:m.from},{name:'Subject',value:m.subject},{name:'Authentication-Results',value:m.auth}],
        parts:[{partId:'1',mimeType:'application/pdf',filename:m.filename,body:{size:m.bytes.length,attachmentId:'file'}}]}});
    }
  });
  const run=(offset,options={})=>scanTradeInvoices({store,gmail,now:now+offset*minute,parse,...options});
  const unchanged=async()=>{
    assert.deepEqual(await store.list('orders'),[order]);
    assert.deepEqual(await store.list('team'),[team]);
    for(const {url,method,i} of requests){
      assert.ok(i>=0);
      assert.equal(method,'GET');
      assert.equal(url.origin,'https://gmail.googleapis.com');
      assert.match(url.pathname,/^\/gmail\/v1\/users\/me\/messages(?:\/[\w-]+(?:\/attachments\/file)?)?$/);
    }
  };
  return {store,run,put,downloads,requests,unchanged,status:()=>store.get('meta',tradeMailStatusId)};
}

test('first four-mailbox verification consumes no IDs, then duplicate messages import one original and reserve without receiving',async()=>{
  const {store,run,put,downloads,requests,status,unchanged}=await fixture();
  put(0,'duplicate');
  put(2,'duplicate',{filename:'copy.pdf'});
  const preview=await run(0);
  assert.equal(preview.readOnly,true);
  assert.equal(preview.configured,4);
  assert.equal(preview.connected,4);
  assert.equal(preview.errors,0);
  assert.equal(preview.imported,0);
  assert.deepEqual(downloads,[[0,'duplicate'],[2,'duplicate']]);
  assert.deepEqual(requests.filter(r=>r.url.searchParams.has('q')).map(r=>r.i).sort(),[0,1,2,3]);
  assert.deepEqual((await status()).seen,{});
  assert.ok((await status()).verifiedAt);
  for(const collection of ['invoices','files','allocations'])assert.deepEqual(await store.list(collection),[]);
  assert.equal(store.blobs.size,0);
  await unchanged();
  const second=await run(15);
  assert.equal(second.readOnly,false);
  assert.equal(second.errors,0);
  assert.equal(second.imported,1);
  assert.equal(downloads.length,4);
  const invoices=await store.list('invoices'),files=await store.list('files');
  assert.equal(invoices.length,1);
  assert.equal(files.length,1);
  const [invoice]=invoices,[file]=files;
  assert.equal(invoice.number,'INV999700');
  assert.equal(invoice.source,'lehmanns-gmail');
  assert.equal(invoice.status,'awaiting');
  assert.deepEqual(invoice.supplierReferences,['LB9234']);
  assert.equal(invoice.linkedOrderCount,1);
  assert.equal(invoice.lines[0].quantity,2);
  assert.equal(invoice.lines[0].checked,false);
  assert.equal(invoice.originalFile.data,'/api/files/'+file.id);
  assert.equal(file.ready,true);
  assert.equal(file.scope,'shop');
  assert.equal(store.blobs.size,1);
  assert.deepEqual(store.blobs.get(file.id),{type:'application/pdf',bytes:page});
  const allocation=await store.get('allocations',invoice.id);
  assert.deepEqual(allocation.rows.map(r=>[r.orderId,r.reserved,r.ready]),[[order.id,2,0]]);
  assert.equal((await run(30)).imported,0);
  assert.equal(downloads.length,4);
  assert.deepEqual(await store.list('invoices'),invoices);
  assert.deepEqual(await store.list('allocations'),[allocation]);
  const metadata=JSON.stringify(await status());
  for(const privateData of [...accounts,'duplicate','INV999700','invoice.pdf',order.customer])assert.ok(!metadata.includes(privateData));
  await unchanged();
});

test('manual invoice spelling and punctuation are normalized, and a deleted invoice stays deleted on a fresh copy',async()=>{
  const {store,put,run,unchanged}=await fixture();
  const manual={id:'manual',number:' Invoice # 999700 ',supplier:"Lehmann’s Wholesale Books Ltd.",version:2};
  await store.transaction([],tx=>tx.put('invoices',manual.id,manual));
  put(1,'first-copy');
  await run(0);
  assert.equal((await run(15)).imported,0);
  assert.deepEqual(await store.list('invoices'),[manual]);
  const actor={role:'manager'},input={kind:'invoice',id:manual.id,version:manual.version};
  const preview=await deleteRecord(store,actor,{...input,preview:true});
  const key=tradeInvoiceKey(manual);
  assert.equal(key,tradeInvoiceKey({supplier:'Lehmanns',number:'INV-999700'}));
  assert.equal(await store.get('meta',key),undefined);
  await deleteRecord(store,actor,{...input,allocationVersion:preview.allocationVersion});
  assert.deepEqual(await store.get('meta',key),{id:key,deleted:true});
  put(3,'new-copy');
  const result=await run(30);
  assert.equal(result.found,1);
  assert.equal(result.imported,0);
  assert.deepEqual(await store.list('invoices'),[]);
  assert.equal(store.blobs.size,0);
  await unchanged();
});

test('unverified senders and customs documents cannot register an invoice',async()=>{
  const {store,put,run,downloads,unchanged}=await fixture();
  await run(0);
  put(1,'failed',{auth:'mx.google.com; dmarc=fail header.from=lehmanns.co.uk; dkim=pass header.d=lehmanns.co.uk'});
  put(1,'spoof',{from:'fixture@lehmanns.co.uk <attacker@example.invalid>'});
  put(1,'commercial',{filename:'Commercial Invoice.pdf'});
  put(1,'disguised',{bytes:Buffer.from('%PDF-1.7\nCommercial Invoice\n'+page)});
  const result=await run(15);
  assert.deepEqual(downloads,[[1,'disguised']]);
  assert.equal(result.review,2);
  assert.equal(result.errors,0);
  assert.equal(result.imported,0);
  assert.deepEqual(await store.list('invoices'),[]);
  assert.equal(store.blobs.size,0);
  await unchanged();
});

test('failed attachment is retried after 15 minutes, and deleting the imported invoice also removes its reservation and file record',async()=>{
  const {store,put,run,downloads,unchanged}=await fixture();
  await run(0);
  put(2,'retry',{fail:true});
  const failed=await run(15);
  assert.equal(failed.errors,1);
  assert.equal(failed.imported,0);
  assert.equal(store.blobs.size,0);
  put(2,'retry');
  assert.equal((await run(29)).imported,0);
  assert.equal(downloads.length,1);
  assert.equal((await run(30)).imported,1);
  assert.equal(downloads.length,2);
  const [invoice]=await store.list('invoices'),actor={role:'manager'};
  const input={kind:'invoice',id:invoice.id,version:invoice.version};
  const preview=await deleteRecord(store,actor,{...input,preview:true});
  assert.equal(preview.labels,1);
  await deleteRecord(store,actor,{...input,allocationVersion:preview.allocationVersion});
  put(0,'re-sent');
  const replay=await run(45);
  assert.equal(replay.found,1);
  assert.equal(replay.imported,0);
  for(const collection of ['invoices','files','allocations'])assert.deepEqual(await store.list(collection),[]);
  await unchanged();
});
