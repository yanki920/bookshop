import {createHash} from 'node:crypto';
import {parseCustomMail,supplierAddresses} from './custom-mail.mjs';
import {reconcileCustomMail} from './custom-events.mjs';
import {refreshSupplierQueue} from './custom-queue.mjs';

const windowSeconds=45*86400;
const contacts=new Map(Object.entries(supplierAddresses).flatMap(([type,addresses])=>
  addresses.map(email=>[email.toLowerCase(),type])));
const hash=value=>createHash('sha256').update(value).digest('hex');
const scanVersion='1:'+hash(JSON.stringify([...contacts]));
export const customMailStatusId='custom-supplier-mail-status-v1';
const checkpointId='custom-supplier-scans-v1';

// Never rely on Gmail's fuzzy search alone. Use the exact mailbox in From /
// To, ignoring a display name even when it looks like a supplier's address.
function address(header){
  const value=String(header||'').trim().toLowerCase();
  if(/[\r\n]/.test(value))return '';
  const email=/^[^<>]*<([^<>]+)>$/.exec(value)?.[1]||value;
  return /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)?email:'';
}
function authenticated(header,from){
  // Use only the first Authentication-Results header, added by Gmail.
  const [receiver,...rows]=String(header||'').toLowerCase().replace(/\([^()]*\)/g,' ')
    .split(';').map(s=>s.trim());
  if(receiver!=='mx.google.com')return false;
  const domain=from.split('@')[1];
  const matches=value=>!!value&&(value===domain||value.endsWith('.'+domain));
  const dmarc=rows.find(s=>/^dmarc=/.test(s));
  if(dmarc&&/^dmarc=fail\b/.test(dmarc))return false;
  if(dmarc&&/^dmarc=pass\b/.test(dmarc)&&
      matches(/\bheader\.from=([a-z0-9.-]+)(?:\s|$)/.exec(dmarc)?.[1]))return true;
  // FEGO signs with its Google Workspace tenant rather than fego.be.
  // Require both the exact envelope sender and that tenant's passing DKIM.
  if(from==='fs@fego.be'&&(!dmarc||/^dmarc=none\b/.test(dmarc))&&
      rows.some(s=>/^spf=pass\b/.test(s)&&/\bsmtp\.mailfrom=fs@fego\.be(?:\s|$)/.test(s))&&
      rows.some(s=>/^dkim=pass\b/.test(s)&&/\bheader\.i=@fego-be\.\d{8}\.gappssmtp\.com(?:\s|$)/.test(s)))return true;
  // Some small suppliers have no DMARC policy. In this case an aligned
  // passing DKIM signature is required instead of trusting the display name.
  return rows.some(s=>/^dkim=pass\b/.test(s)&&
    matches(/\bheader\.(?:d=|i=[^\s@]*@)([a-z0-9.-]+)(?:\s|$)/.exec(s)?.[1]));
}

function htmlToText(source){
  const entities={amp:'&',quot:'"',lt:'<',gt:'>',apos:"'",nbsp:' ',rsquo:'’',ndash:'–',mdash:'—'};
  return String(source||'').slice(0,200000)
    .replace(/<!--[\s\S]*?-->/g,' ')
    .replace(/<(head|script|style|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ')
    .split(/<blockquote\b|<(?:div|section|header|hr)\b[^>]*(?:gmail_quote|yahoo_quoted|divRplyFwdMsg|moz-cite-prefix|replyForwardMsg|appendonsend)\b/i,1)[0]
    .replace(/<\/?(?:br|div|h[1-6]|hr|li|p|tr|table)\b[^>]*>/gi,'\n')
    .replace(/<\/t[dh]\s*>/gi,'  ').replace(/<[^>]*>/g,'')
    .replace(/&([a-z]+|#x[0-9a-f]+|#\d+);/gi,(raw,v)=>{
      if(v[0]!=='#')return entities[v.toLowerCase()]??raw;
      const n=v[1].toLowerCase()==='x'?parseInt(v.slice(2),16):Number(v.slice(1));
      return n>0&&n<=0x10ffff?String.fromCodePoint(n):' ';
    })
    .replace(/[ \t]*\r?\n[ \t]*/g,'\n').replace(/\n{3,}/g,'\n\n').trim()
    .split(/^(?:>|On .+ wrote:\s*$|Op .+ schreef .+:|\s*-{2,}\s*(?:Forwarded message|Original Message|Oorspronkelijk bericht))/im,1)[0].trim();
}

export function verifiedCustomMessage(m,mailbox,shopAddresses=[mailbox]){
  const labels=new Set(m.labelIds||[]);
  if(['SPAM','TRASH','DRAFT'].some(label=>labels.has(label)))return null;
  const sent=labels.has('SENT'),from=address(m.from);
  const supplierEmail=sent?address(m.to):from;
  const productType=contacts.get(supplierEmail);
  if(!productType||!m.id||!m.threadId||!Number.isFinite(m.receivedAt)||m.receivedAt<=0)return null;
  if(sent?!shopAddresses.includes(from):!authenticated(m.authenticationResults,from))return null;
  return {
    id:m.id,messageId:m.id,mailbox,threadId:m.threadId,receivedAt:m.receivedAt,
    direction:sent?'sent':'received',productType,supplierEmail,
    from,to:address(m.to),subject:m.subject||'',attachmentNames:m.attachmentNames||[],
    rfcMessageId:m.rfcMessageId||'',inReplyTo:m.inReplyTo||'',
    text:m.text?.trim()?m.text.slice(0,100000):htmlToText(m.html),
  };
}

function supplierQuery({after,before}){
  const filter=field=>[...contacts.keys()].map(email=>field+':'+email).join(' OR ');
  return 'after:'+after+' before:'+before+' -in:spam -in:trash -in:drafts ('+
    filter('from')+' OR (in:sent ('+filter('to')+')))';
}

// Freeze the search window while paginating. A busy mailbox cannot crowd
// earlier customer orders out of the scan. Keep parsed signals, not bodies.
export async function scanCustomMailbox({gmail,mailbox,shopAddresses,previous,now=Date.now(),
  signal=AbortSignal.timeout(16000),bodyLimit=32,parse=parseCustomMail,onStage=()=>{}}){
  if(previous?.scanVersion!==scanVersion)previous=null;
  onStage('connect');
  const source=await gmail.openStatusMailbox(mailbox,signal);
  const before=Math.floor(now/1000)+1;
  const fresh=()=>({after:before-windowSeconds,before,listedIds:[],nextPageToken:null,complete:false});
  let sweep=previous?.sweep?.before>before-windowSeconds?{...previous.sweep}:fresh();
  if(!sweep.complete){
    onStage('search');
    const list=()=>source.list(supplierQuery(sweep),sweep.nextPageToken,{standardPage:true});
    let page;
    try{page=await list();}
    catch(error){
      // A token may expire between scheduled runs. Restart the listing,
      // keeping successfully parsed IDs, never advancing from a partial page.
      if(!sweep.nextPageToken||![400,404,502].includes(error.status))throw error;
      sweep=fresh();
      page=await list();
    }
    sweep.listedIds=[...new Set([...sweep.listedIds,...page.ids])];
    sweep.nextPageToken=page.nextPageToken;
    sweep.complete=!page.nextPageToken;
  }
  const events=new Map((previous?.events||[]).map(e=>[e.messageId,e]));
  const ignored=new Set(previous?.ignoredIds||[]);
  const listed=new Set(sweep.listedIds);
  if(sweep.complete){
    for(const id of events.keys())if(!listed.has(id))events.delete(id);
    for(const id of ignored)if(!listed.has(id))ignored.delete(id);
  }
  const pending=sweep.listedIds.filter(id=>!events.has(id)&&!ignored.has(id));
  const batch=pending.slice(0,bodyLimit);
  let failed=false,failureStatus=0;
  for(let i=0;i<batch.length&&!signal.aborted;i+=4){
    onStage('read');
    const ids=batch.slice(i,i+4);
    const messages=await Promise.allSettled(ids.map(id=>source.customMessage(id)));
    for(const [index,result] of messages.entries()){
      const id=ids[index];
      if(result.status==='rejected'){
        if(result.reason?.status===404)ignored.add(id);
        else if(!signal.aborted){failed=true;failureStatus=result.reason?.status||0;}
        continue;
      }
      onStage('parse');
      const message=verifiedCustomMessage(result.value,mailbox,shopAddresses);
      if(!message||message.id!==id||message.receivedAt<sweep.after*1000||message.receivedAt>=sweep.before*1000){
        ignored.add(id);
        continue;
      }
      const event=parse(message);
      if(!event)ignored.add(id);
      else events.set(id,{...event,mailbox,threadId:message.threadId,messageId:id,receivedAt:message.receivedAt});
    }
    if(failed)break;
  }
  const truncated=!sweep.complete||pending.some(id=>!events.has(id)&&!ignored.has(id));
  return {scanVersion,checkedAt:new Date(now).toISOString(),listed:listed.size,events:[...events.values()],ignoredIds:[...ignored],
    failed,failureStatus,truncated,...(truncated?{sweep}:{})};
}

// The event parser retains a bounded fragment for exact personalization matches.
// Use the existing encrypted Gmail storage, never a plaintext checkpoint, the
// shared order history or function logs, for this limited replay window.
export async function syncCustomMail({store,gmail,cache,now=Date.now(),parse=parseCustomMail,
  reconcile=reconcileCustomMail,queue=refreshSupplierQueue,bodyLimit=120,verifyCount=0}){
  const signal=AbortSignal.timeout(15000);
  const {accounts}=await gmail.status();
  const connected=accounts.filter(a=>a.connected).map(a=>a.email);
  const shopAddresses=accounts.map(a=>a.email);
  const readOnly=verifyCount>0;
  const paused=readOnly?Math.max(0,verifyCount-connected.length):accounts.filter(a=>a.needsReconnect).length;
  const previous=await cache.get(checkpointId)||{};
  // Only fixed account labels and counts go into the diagnostic report.
  const checks=connected.map((mailbox,index)=>{
    const label=mailbox.split('@')[0];
    return {account:['info','books','yossi','tiferesjudaica'].includes(label)?label:'Mailbox '+(index+1),
      stage:'connect'};
  });
  const snapshots=await Promise.allSettled(connected.map((mailbox,index)=>
    scanCustomMailbox({gmail,mailbox,shopAddresses,now,signal,parse,bodyLimit,previous:previous[mailbox],
      onStage:stage=>{checks[index].stage=stage;}})));
  const checkedAt=new Date(now).toISOString(),next={},events=[];
  let errors=0,pending=false;
  const issues=[];
  function issue(check,status){
    errors++;
    if(Number.isInteger(status)&&status>=400&&status<600)check.status=status;
    issues.push({account:check.account,
      action:status===401?'Reconnect Gmail':status===403?'Check Google access':'Retry pending'});
  }
  for(const [i,snapshot] of snapshots.entries()){
    const mailbox=connected[i],check=checks[i];
    if(snapshot.status==='rejected'){
      if(signal.aborted&&!snapshot.reason?.status?.toString().startsWith('4'))pending=true;
      else issue(check,snapshot.reason?.status);
      if(previous[mailbox])next[mailbox]=previous[mailbox];
      continue;
    }
    const {checkedAt:unused,listed,...scan}=snapshot.value;
    next[mailbox]=scan;
    check.listed=listed;
    check.stage=scan.failed?'read':scan.truncated?'pending':'ok';
    if(scan.failed)issue(check,scan.failureStatus);
    pending||=scan.truncated;
    events.push(...scan.events);
  }
  if(JSON.stringify(previous)!==JSON.stringify(next))await cache.set(checkpointId,next);
  // Revisit every complete thread, including previously parsed notices. A
  // clerk may have added the shop order or corrected its reference since.
  // Do not infer missing signals or drop queue entries from partial snapshots.
  const complete=connected.length>0&&!pending&&!errors&&(!readOnly||connected.length===verifyCount);
  const processOrders=complete&&!readOnly;
  let updated=0,review=[];
  if(processOrders){
    events.sort((a,b)=>a.receivedAt-b.receivedAt||a.messageId.localeCompare(b.messageId));
    const result=await reconcile(store,events);
    await queue(store,events,result.matchedIds);
    updated=result.applied.length;
    review=(result.review||[]).slice(0,60).map(item=>({
      references:[item.reference,...(item.references||[])].filter(v=>/^TF-\d+$/.test(v)).slice(0,8),
      productType:['stamp','plate','bag'].includes(item.productType)?item.productType:undefined,
      reason:'Check supplier correspondence',
    }));
  }
  const id=customMailStatusId;
  const report={id,checkedAt,mailboxes:connected.length,paused,errors,issues,checks,pending,readOnly,events:events.length,updated};
  await store.transaction(['meta'],tx=>{
    const current=tx.get('meta',id);
    if(current?.checkedAt>checkedAt)return;
    tx.put('meta',id,{...report,lastSuccessAt:processOrders?checkedAt:current?.lastSuccessAt||null,
      verifiedAt:readOnly&&complete?checkedAt:current?.verifiedAt||null,
      review:processOrders?review:current?.review||[]});
  },{meta:[id]});
  return {...report,review:review.length};
}
