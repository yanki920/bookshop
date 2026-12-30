import {createHash,randomUUID} from 'node:crypto';
import Delivery from '../delivery-model.js';
import Chain from '../delivery-chain.js';
import {tradeInvoiceKey,tradeMailStatusId,tradeMailSummary} from './trade-invoice-key.mjs';
import {readTradeInvoice} from './lehmanns-trade-pdf.mjs';

const day=86400000;
const seenKey=(box,id)=>createHash('sha256').update(box+'\0'+id).digest('hex');
const query=now=>'after:'+Math.floor((now-30*day)/1000)+' before:'+(Math.floor(now/1000)+1)+
  ' from:lehmanns.co.uk filename:pdf -in:spam -in:trash -in:drafts -in:sent';

export function authenticatedInvoice(message){
  if(!message||message.labelIds?.some(v=>['TRASH','SPAM','DRAFT','SENT'].includes(v)))return false;
  const from=String(message.from||'').toLowerCase().trim();
  if(/[\r\n]/.test(from))return false;
  const sender=/^[^<>]*<([^<>]+)>$/.exec(from)?.[1]||from;
  if(!/^[\w.+-]+@lehmanns\.co\.uk$/.test(sender))return false;
  const [receiver,...rows]=String(message.authenticationResults||'').toLowerCase()
    .replace(/\([^()]*\)/g,' ').split(';').map(row=>row.trim());
  if(receiver!=='mx.google.com'||rows.some(r=>/^dmarc=fail\b/.test(r)))return false;
  return rows.some(row=>
    /^dmarc=pass\b/.test(row)&&/\bheader\.from=lehmanns\.co\.uk(?:\s|$)/.test(row)||
    /^dkim=pass\b/.test(row)&&/\bheader\.(?:d=|i=[^\s@]*@)(?:[\w-]+\.)*lehmanns\.co\.uk(?:\s|$)/.test(row)||
    /^spf=pass\b/.test(row)&&/\bsmtp\.mailfrom=([^\s;]+)/.exec(row)?.[1]===sender);
}

export async function registerTradeInvoice(store,document,bytes,at){
  const key=tradeInvoiceKey(document);
  if(!key||document.supplier!=='Lehmanns')throw Error('Invalid invoice supplier or number.');
  const exists=tx=>!!tx.get('meta',key)||tx.list('invoices').some(row=>tradeInvoiceKey(row)===key);
  if(await store.transaction(['invoices','meta'],exists,{meta:[key]}))return false;
  const id=randomUUID(),fileId=randomUUID(),data='/api/files/'+fileId;
  const name=document.number+'.pdf',type='application/pdf';
  const invoice=Delivery.create({
    supplier:'Lehmanns',number:document.number,invoiceDate:document.invoiceDate,lines:document.lines,
    worker:'Gmail import',originalFile:{name,data}
  },{id,at,allowedFiles:new Set([data])});
  invoice.source='lehmanns-gmail';
  if(document.supplierReferences?.length)invoice.supplierReferences=document.supplierReferences;
  await store.writeFile(fileId,bytes,type);
  const stat=await store.statFile(fileId).catch(()=>null);
  if(Number(stat?.size)!==bytes.length||stat.mimetype!==type){
    await store.discardStagedFile?.(fileId);
    throw Error('Private invoice storage failed.');
  }
  // An invoice arriving in the mail is not evidence of physical receipt.
  // Store only the invoice, original and reservations. Never reconcile here.
  const saved=await store.transaction(['invoices','meta','allocations','orders'],tx=>{
    if(exists(tx))return false;
    const allocation=Chain.plan(invoice,null,tx.list('orders'),tx.list('allocations'));
    invoice.linkedOrderCount=new Set(allocation.rows.map(r=>r.orderId)).size;
    tx.put('files',fileId,{id:fileId,name,type,size:bytes.length,scope:'shop',channel:null,owner:null,ready:true,createdAt:at});
    tx.put('invoices',id,invoice);
    tx.put('allocations',id,allocation);
    return true;
  },{meta:[key]}).catch(async error=>{
    // Cleanup rechecks the private file record in case a successful commit
    // lost its response. Never remove an original attached to an invoice.
    await store.discardStagedFile?.(fileId);
    throw error;
  });
  if(!saved)await store.discardStagedFile?.(fileId);
  return saved;
}

function candidates(message){
  const subject=message.subject||'';
  if(/^\s*(?:fw|fwd):/i.test(subject)||/\bcredit (?:note|memo)\b/i.test(subject))return [];
  return message.attachments.filter(a=>a.mimeType==='application/pdf'&&
    !/(?:^|[\s_-])(?:crn|credit|commercial|proforma|customs)\b/i.test(a.name)&&
    (/\binvoices?\b/i.test(subject)||/inv(?:oice)?[\s_-]*\d{4,12}|tiferes/i.test(a.name)));
}

// One Gmail message may contain several different invoices, a duplicate,
// a customs declaration or a credit. Validate each PDF independently.
async function inspect(message,context){
  const {store,parse,report,now}=context;
  const attachments=candidates(message);
  if(!attachments.length)return 'ignored';
  if(!authenticatedInvoice(message))return 'review';
  let review=false;
  for(const attachment of attachments){
    const bytes=await message.readPdf(attachment.partId);
    let document;
    try{document=await parse(bytes);}
    catch(error){
      if(error?.message!=='Expected a final trade invoice.')review=true;
      continue;
    }
    const date=Date.parse(document.invoiceDate+'T00:00:00Z');
    if(!Number.isFinite(date)||date<now-31*day||date>now+day){review=true;continue;}
    report.found++;
    if(!report.readOnly&&await registerTradeInvoice(store,document,bytes,report.checkedAt))report.imported++;
  }
  return review?'review':'done';
}

export async function scanTradeInvoices({store,gmail,now=Date.now(),parse=readTradeInvoice,
    signal=AbortSignal.timeout(20500),limitPerMailbox=5,readOnly=false}){
  const previous=await store.get('meta',tradeMailStatusId);
  const {accounts}=await gmail.status();
  const active=accounts.filter(a=>a.connected);
  // The first scheduled pass after installation validates access and PDFs
  // without writing an invoice. Do not consume any IDs during verification.
  const verify=readOnly||!previous?.verifiedAt;
  const report={checkedAt:new Date(now).toISOString(),connected:active.length,configured:accounts.length,
    readOnly:verify,errors:0,pending:false,found:0,imported:0,review:0};
  const seen=Object.fromEntries(Object.entries(previous?.seen||{}).filter(([,v])=>v.at>now-32*day));
  const listed=await Promise.allSettled(active.map(async account=>{
    const source=await gmail.openStatusMailbox(account.email,signal);
    const ids=new Set(),tokens=new Set();
    let cursor;
    // Never advance a partial page past an unread email.
    do{
      const page=await source.list(query(now),cursor,{standardPage:true});
      for(const id of page.ids)ids.add(id);
      cursor=page.nextPageToken;
      if(cursor&&tokens.has(cursor))throw Error('Repeated Gmail page.');
      if(cursor)tokens.add(cursor);
    }while(cursor&&!signal.aborted);
    if(cursor)throw Error('Incomplete Gmail listing.');
    return {source,ids:[...ids]};
  }));
  const jobs=[];
  for(const [i,result] of listed.entries()){
    if(result.status==='rejected'){report.errors++;continue;}
    const {source,ids}=result.value;
    const remaining=ids.map(id=>({id,source,key:seenKey(active[i].email,id)}))
      .filter(row=>!seen[row.key]||seen[row.key].retryAt<=now)
      .sort((a,b)=>(seen[a.key]?.at||0)-(seen[b.key]?.at||0));
    if(remaining.length>limitPerMailbox)report.pending=true;
    jobs.push(...remaining.slice(0,limitPerMailbox));
  }
  for(const job of jobs){
    if(signal.aborted){report.pending=true;break;}
    try{
      const message=await job.source.invoiceSource(job.id);
      if(message.id!==job.id)throw Error('Inconsistent Gmail response.');
      const result=await inspect(message,{store,parse,report,now});
      if(!verify)seen[job.key]={at:now,review:result==='review'};
      else if(result==='review')report.review++;
    }catch{
      report.errors++;
      if(!verify)seen[job.key]={at:now,retryAt:now+15*60000};
    }
  }
  if(!verify)report.review=Object.values(seen).filter(item=>item.review).length;
  const verifiedAt=previous?.verifiedAt||(active.length&&active.length===accounts.length&&!report.errors?report.checkedAt:null);
  if(!readOnly)await store.transaction(['meta'],tx=>{
    const current=tx.get('meta',tradeMailStatusId);
    if(current?.checkedAt>=report.checkedAt)return;
    tx.put('meta',tradeMailStatusId,{id:tradeMailStatusId,...report,seen,verifiedAt});
  },{meta:[tradeMailStatusId]});
  return tradeMailSummary(report);
}
