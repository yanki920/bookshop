import test from 'node:test';
import assert from 'node:assert/strict';
import {LEHMANNS_DELIVERY_SENDER,parseLehmannsEvent} from '../hosted/lehmanns-delivery-parser.mjs';
import {scanLehmannsStatusEvents} from '../hosted/lehmanns-order-events.mjs';

const mail = {
  from: `Lehmanns Trade Portal <${LEHMANNS_DELIVERY_SENDER}>`,
  subject:'Order #LB987654 confirmed',
  text:'Order #LB987654\r\n\r\nPO number #TF-5555\r\n\r\nThank you for your order!\r\n\r\nOrder summary\r\n-------------\r\n\r\nBook title\r\nover two lines × 2\r\n\r\n£14.99\r\n\r\nA set × 1\r\n\r\n£24.50\r\n\r\nSubtotal\r\n\r\n£39.49',
  receivedAt: Date.now(),
  authenticationResults:'mx.google.com; dkim=pass header.i=@t.shopifyemail.com; dmarc=pass (p=REJECT) header.from=shopifyemail.com',
};

test('reads the order summary without treating prices, generic PO numbers or titles as shop references',()=>{
  const event=parseLehmannsEvent(mail);
  assert.equal(event.stage,'ordered');
  assert.equal(event.complete,true);
  assert.equal(event.shopReference,'TF-5555');
  assert.deepEqual(event.lines,[{title:'Book title over two lines',quantity:2},{title:'A set',quantity:1}]);
  assert.equal(parseLehmannsEvent({...mail,text:mail.text.replace('TF-5555','123')}).shopReference,undefined);
});

test('recognizes on-the-way and out-for-delivery as dispatched, and requires a matching stage heading',()=>{
  for(const status of ['is on the way','is out for delivery','has been delivered']){
    const subject='A shipment from order #LB987654 '+status;
    const text='Order #LB987654\nYour order '+status+'\nUPS tracking number: 1ZEXAMPLE000000001\nItems in this shipment\n----------------------\n\nA title × 1';
    const event=parseLehmannsEvent({...mail,subject,text});
    assert.equal(event.complete,true);
    assert.equal(event.stage,status==='has been delivered'?'delivered':'dispatched');
    assert.equal(event.tracking,'1ZEXAMPLE000000001');
    const partial=text.replace('Your order '+status,'Some items in your order '+status.replace(/^is /,'are ').replace(/^has /,'have '));
    assert.deepEqual(parseLehmannsEvent({...mail,subject,text:partial}).lines,[{title:'A title',quantity:1}]);
    assert.deepEqual(parseLehmannsEvent({...mail,subject,text:partial.replace('× 1','× 2 of 5')}).lines,[{title:'A title',quantity:2}]);
    assert.equal(parseLehmannsEvent({...mail,subject,text:mail.text}).complete,false);
  }
});

test('backfills more than 100 messages without starvation and reuses Gmail message IDs',async()=>{
  const ids=Array.from({length:125},(_,i)=>'msg'+i);
  const seen=new Set(),queries=[];
  let pages=0;
  const gmail={async openStatusMailbox(){return {
    async list(query,token){queries.push(query);pages++;return token?{ids:ids.slice(60)}:{ids:ids.slice(0,60),nextPageToken:'next'};},
    async message(id){assert.ok(!seen.has(id));seen.add(id);return {...mail};},
  };}};
  let scan=await scanLehmannsStatusEvents(gmail);
  assert.equal(scan.truncated,true);
  assert.equal(scan.events.length,40);
  while(scan.truncated)scan=await scanLehmannsStatusEvents(gmail,scan);
  assert.equal(scan.events.length,125);
  assert.equal(new Set(queries).size,1);
  assert.equal(pages,2);
  do {scan=await scanLehmannsStatusEvents(gmail,scan);} while(scan.truncated);
  assert.equal(scan.events.length,125);
  assert.equal(seen.size,125);
});

test('only trusts verified portal mail reported by the receiving Gmail server',async()=>{
  const valid=mail.authenticationResults;
  const headers=[valid,undefined,valid.replace('mx.google.com','example.invalid'),valid.replace('dkim=pass','dkim=fail'),valid.replace('header.from=shopifyemail.com','header.from=not-shopifyemail.com')];
  const gmail={async openStatusMailbox(){return {list:async()=>({ids:headers.map((_,i)=>String(i))}),message:async id=>({...mail,authenticationResults:headers[Number(id)]})};}};
  const scan=await scanLehmannsStatusEvents(gmail);
  assert.equal(scan.events.length,1);
  assert.equal(scan.ignoredIds.length,4);
  assert.equal(scan.truncated,false);
});
