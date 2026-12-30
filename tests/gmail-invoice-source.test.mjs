import test from 'node:test';
import assert from 'node:assert/strict';
import {createHostedGmailService} from '../hosted/gmail.mjs';

const env={GMAIL_CLIENT_ID:'fixture',GMAIL_CLIENT_SECRET:'test-only',GMAIL_REDIRECT_URI:'https://shop.example.invalid/callback'};
const email='reader@example.invalid',now=Date.UTC(2026,11,18);
const bytes=Buffer.from('%PDF-1.7\nfixture\n%%EOF\n'),encoded=bytes.toString('base64url');
const pdf=(partId,body={data:encoded})=>({
  partId,filename:'invoice.pdf',mimeType:'application/pdf',body:{size:bytes.length,...body}
});
const source=(parts=[],headers=[])=>({
  id:'mail-1',internalDate:String(now),labelIds:['INBOX','UNREAD'],
  payload:{mimeType:'multipart/mixed',parts,headers:[
    {name:'From',value:'Supplier <invoice@example.invalid>'},
    {name:'Subject',value:'Invoice fixture'},
    {name:'AUTHENTICATION-RESULTS',value:'mx.google.com; dmarc=fail'},
    {name:'Authentication-Results',value:'untrusted.example.invalid; dmarc=pass'},
    ...headers
  ]}
});
async function setup(message,attachment={size:bytes.length,data:encoded}){
  const calls=[],signal=new AbortController().signal;
  const service=createHostedGmailService({env,mailboxes:[email],clock:()=>now,
    store:new Map([[email,{accessToken:'fixture-token',expires:now+3600000}]]),
    fetcher:async(url,options)=>{
      calls.push({url,options});
      return Response.json(url.includes('/attachments/')?attachment:message);
    }});
  return {mailbox:await service.openStatusMailbox(email,signal),calls,signal,service};
}

test('invoice source uses authoritative headers and lazily reads only its own PDF parts with the same token and signal',async()=>{
  const {mailbox,calls,signal}=await setup(source([
    pdf('1',{attachmentId:'fixture-file'}),
    {mimeType:'multipart/mixed',parts:[pdf('2.1')]},
    {mimeType:'message/rfc822',parts:[pdf('3.1')]},
    {...pdf('4'),headers:[{name:'content-disposition',value:' Inline; filename=invoice.pdf'}]},
    {...pdf('5'),mimeType:'image/png'},
    {...pdf('6'),filename:''},
    pdf('7',{size:4000001,attachmentId:'oversize'}),
    pdf('../8')
  ]));
  const {readPdf,...info}=await mailbox.invoiceSource('mail-1');
  assert.deepEqual(info,{
    id:'mail-1',receivedAt:now,labelIds:['INBOX','UNREAD'],from:'Supplier <invoice@example.invalid>',
    subject:'Invoice fixture',authenticationResults:'mx.google.com; dmarc=fail',
    attachments:['1','2.1'].map(partId=>({partId,name:'invoice.pdf',mimeType:'application/pdf',size:bytes.length}))
  });
  for(const excluded of ['3.1','4','5','6','7','../8','fixture-file',1])await assert.rejects(readPdf(excluded),{status:404});
  assert.deepEqual(await readPdf('2.1'),bytes);
  assert.equal(calls.length,1);
  assert.deepEqual(await readPdf('1'),bytes);
  const base='https://gmail.googleapis.com/gmail/v1/users/me/messages/mail-1';
  assert.deepEqual(calls.map(c=>c.url),[base+'?format=full',base+'/attachments/fixture-file']);
  for(const {options} of calls){
    assert.equal(options.signal,signal);
    assert.equal(options.headers.Authorization,'Bearer fixture-token');
    assert.equal(options.method||'GET','GET');
  }
});

test('rejects mismatched or invalid IDs, duplicate sender headers cannot authenticate, file IDs never become paths',async()=>{
  const {mailbox,calls}=await setup(source([pdf('1',{attachmentId:'../other'})],[{name:'fRoM',value:'other@example.invalid'}]));
  await assert.rejects(mailbox.invoiceSource('../mail-1'),/Invalid message/);
  assert.equal(calls.length,0);
  await assert.rejects(mailbox.invoiceSource('mail-2'),/Unexpected message/);
  const result=await mailbox.invoiceSource('mail-1');
  assert.equal(result.from,'');
  await assert.rejects(result.readPdf('1'),/Invalid attachment/);
  assert.equal(calls.length,2);
});

test('rejects unexpected bytes, invalid encoding and inconsistent attachment sizes',async()=>{
  const wrongMagic=Buffer.from(bytes);
  wrongMagic[0]|=0x80;
  for(const body of [{data:wrongMagic.toString('base64url')},{data:'not base64!'},{data:encoded,size:bytes.length-1},
    {data:encoded,size:bytes.length+1},{data:encoded+'abcdef'},{data:''}]){
    const {mailbox}=await setup(source([pdf('1',body)]));
    const result=await mailbox.invoiceSource('mail-1');
    await assert.rejects(result.readPdf('1'),/invoice file/);
  }
  const {mailbox}=await setup(source([pdf('1',{attachmentId:'file'})]),{data:encoded,size:4000001});
  await assert.rejects((await mailbox.invoiceSource('mail-1')).readPdf('1'),/reported size/);
});

test('MIME traversal rejects ambiguous or excessive part counts without downloading any files',async()=>{
  for(const parts of [[pdf('1'),pdf('1')],Array.from({length:21},(_,i)=>pdf(String(i))),Array(256).fill({mimeType:'text/plain'})]){
    const {mailbox,calls}=await setup(source(parts));
    await assert.rejects(mailbox.invoiceSource('mail-1'),{status:502});
    assert.equal(calls.length,1);
  }
});

test('single-part PDF can use the empty root part ID, padded base64url and exactly four million bytes',async()=>{
  const root=Buffer.alloc(4000000);
  bytes.copy(root);
  const message=source();
  message.payload={...pdf('',{size:root.length,data:root.toString('base64url')+'=='}),headers:message.payload.headers};
  const {mailbox,calls}=await setup(message);
  const result=await mailbox.invoiceSource('mail-1');
  assert.deepEqual(await result.readPdf(''),root);
  assert.equal(calls.length,1);
});

test('manual invoice reader still accepts both PDF and image attachments',async()=>{
  const png=Buffer.from([137,80,78,71,13,10,26,10]);
  const image={partId:'2',filename:'scan.png',mimeType:'image/png',body:{size:png.length,data:png.toString('base64url')}};
  const {service}=await setup(source([pdf('1',{attachmentId:'file'}),image]));
  const summary=await service.getMessage(email,'mail-1');
  assert.deepEqual(summary.invoiceAttachments.map(p=>p.name),['invoice.pdf','scan.png']);
  assert.deepEqual(await service.invoiceAttachment(email,'mail-1','1'),{name:'invoice.pdf',mimeType:'application/pdf',data:encoded});
  assert.deepEqual(await service.invoiceAttachment(email,'mail-1','2'),{name:'scan.png',mimeType:'image/png',data:image.body.data});
});
