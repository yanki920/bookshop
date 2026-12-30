import {randomBytes,createHash,createHmac,createCipheriv,createDecipheriv} from 'node:crypto';
const SCOPES=['https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/gmail.compose'];
const MAIL=/^[^\s<>@,]+@[^\s<>@,]+\.[^\s<>@,]+$/;
export class GmailError extends Error{constructor(message,status=400){super(message);this.status=status;}}
const enc=s=>Buffer.from(s).toString('base64url');
const safeHeader=value=>{if(typeof value!=='string'||/[\r\n\0]/.test(value))throw new GmailError('Invalid email header.');return value;};
const address=value=>{safeHeader(value);const found=value.match(/<([^<>]+)>/);const email=(found?found[1]:value).trim();if(!MAIL.test(email))throw new GmailError('Invalid email address.');return email.toLowerCase();};
function textBody(part){if(part?.mimeType==='text/plain'&&part.body?.data)return Buffer.from(part.body.data,'base64url').toString('utf8');return (part?.parts||[]).map(textBody).filter(Boolean).join('\n');}
const invoiceTypes=new Set(['application/pdf','image/jpeg','image/png','image/webp']);
const invoiceLimit=4000000;
const partKey=p=>String(p.partId??'');
function supportedInvoicePart(p){
 const size=Number(p.body?.size);
 return typeof p.filename==='string'&&p.filename.trim()&&/^(?:[0-9]+(?:\.[0-9]+)*)?$/.test(partKey(p))&&
   invoiceTypes.has(p.mimeType)&&Number.isInteger(size)&&size>0&&size<=invoiceLimit;
}
function invoiceParts(p){
 if(!p)return [];
 return [...(supportedInvoicePart(p)?[p]:[]),...(p.parts||[]).flatMap(invoiceParts)];
}
// Scheduled invoice parsing only accepts the outer message's own files.
// Resolve each public part ID to an attachment only within this response.
function scheduledPdfParts(payload){
 const files=new Map(),stack=[payload];
 let visited=0;
 while(stack.length){
  const p=stack.pop();
  visited++;
  if(!p)continue;
  const type=String(p.mimeType||'').toLowerCase();
  if(type.startsWith('message/'))continue;
  if((p.headers||[]).some(h=>h.name?.toLowerCase()==='content-disposition'&&/^\s*inline\b/i.test(h.value)))continue;
  if(type==='application/pdf'){
   if(!supportedInvoicePart(p))continue;
   const key=partKey(p);
   if(files.has(key))throw new GmailError('Ambiguous invoice attachment.',502);
   if(files.size>=20)throw new GmailError('Too many invoice attachments.',502);
   files.set(key,p);
  }else if((!type||type.startsWith('multipart/'))&&Array.isArray(p.parts)){
   if(visited+stack.length+p.parts.length>256)throw new GmailError('Too many message parts.',502);
   for(let i=p.parts.length-1;i>=0;i--)stack.push(p.parts[i]);
  }
 }
 return files;
}
function invoiceBytesMatch(type,b){
 return type==='application/pdf'?b.subarray(0,5).equals(Buffer.from('%PDF-')):
 type==='image/png'?b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):
 type==='image/jpeg'?b.length>=3&&b[0]===255&&b[1]===216&&b[2]===255:
 type==='image/webp'&&b.subarray(0,4).toString('ascii')==='RIFF'&&b.subarray(8,12).toString('ascii')==='WEBP';
}
async function readInvoiceBytes(part,fetchAttachment){
 const size=Number(part.body.size),attachmentId=part.body.attachmentId;
 let data=part.body.data;
 if(attachmentId){
  if(typeof attachmentId!=='string'||!/^[a-zA-Z0-9_-]+$/.test(attachmentId))throw new GmailError('Invalid attachment identifier.');
  const response=await fetchAttachment(attachmentId);
  if(response?.size!=null&&Number(response.size)!==size)throw new GmailError('The invoice file did not match its reported size.');
  data=response?.data;
 }
 if(typeof data!=='string'||data.length>4*Math.ceil(size/3)||!/^[A-Za-z0-9_-]+={0,2}$/.test(data)||
    (data.endsWith('=')&&data.length%4!==0))
  throw new GmailError('The invoice file was not returned by Gmail.');
 const bytes=Buffer.from(data,'base64url');
 if(!bytes.length||bytes.length!==size||bytes.length>invoiceLimit||!invoiceBytesMatch(part.mimeType,bytes)||
    bytes.toString('base64url')!==data.replace(/=+$/,''))
  throw new GmailError('The invoice file did not match its reported type or size.');
 return bytes;
}
export function configStatus(env=process.env){const required=['GMAIL_CLIENT_ID','GMAIL_CLIENT_SECRET','GMAIL_REDIRECT_URI'];return {configured:required.every(k=>!!env[k]),missing:required.filter(k=>!env[k])};}

export function gmailEncryptionKey(env){if(env.GMAIL_TOKEN_ENCRYPTION_KEY){if(!/^[a-f0-9]{64}$/i.test(env.GMAIL_TOKEN_ENCRYPTION_KEY))throw new GmailError('Invalid mailbox encryption setting.',503);return env.GMAIL_TOKEN_ENCRYPTION_KEY;}if(!env.GMAIL_CLIENT_SECRET||!env.GMAIL_CLIENT_ID)throw new GmailError('Google app setup is incomplete.',503);return createHmac('sha256',env.GMAIL_CLIENT_SECRET).update('tiferes-gmail-token-storage-v1:'+env.GMAIL_CLIENT_ID).digest('hex');}
export class HostedGmailStore {
 constructor(store,key){this.store=store;this.key=Buffer.from(key,'hex');if(this.key.length!==32)throw new GmailError('Invalid mailbox encryption setting.',503);}
 id(name){return 'gmail:'+createHash('sha256').update(name).digest('hex');}
 decode(record){if(!record)return null;try{const bytes=Buffer.from(record.encrypted,'base64'),dec=createDecipheriv('aes-256-gcm',this.key,bytes.subarray(0,12));dec.setAuthTag(bytes.subarray(12,28));return JSON.parse(Buffer.concat([dec.update(bytes.subarray(28)),dec.final()]).toString());}catch{throw new GmailError('Mailbox credentials could not be opened. Check the encryption setting.',503);}}
 async get(name){
  const row=await this.store.get('meta',this.id(name));
  if(row?.needsReconnect)throw new GmailError('Reconnect this mailbox to Google.',401);
  return this.decode(row);
 }
 async connectionStatus(name){
  const row=await this.store.get('meta',this.id(name));
  return row?.needsReconnect?{connected:false,needsReconnect:true}:{connected:!!row};
 }
 async has(name){return (await this.connectionStatus(name)).connected;}
 async markExpired(name,attempt){
  const id=this.id(name);
  return this.store.transaction(['meta'],tx=>{
   const row=tx.get('meta',id);
   if(!row||row.needsReconnect)return;
   // A successful fresh grant may have replaced the old one during refresh.
   const saved=this.decode(row);
   if(saved.refreshToken===attempt.refreshToken&&saved.accessToken===attempt.accessToken)
    tx.put('meta',id,{...row,needsReconnect:true});
  },{meta:[id]});
 }
 async set(name,value){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.key,iv),bytes=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()]),id=this.id(name);await this.store.transaction([],tx=>tx.put('meta',id,{id,encrypted:Buffer.concat([iv,cipher.getAuthTag(),bytes]).toString('base64')}));}
 async take(name){const id=this.id(name);return this.store.transaction(['meta'],tx=>{const record=tx.get('meta',id);if(record)tx.delete('meta',id);return this.decode(record);},{meta:[id]});}
}
export function createHostedGmailService({env=process.env,mailboxes=[],store,fetcher=globalThis.fetch,clock=Date.now}={}){
 const accounts=[...new Set(mailboxes.map(address))];const refreshing=new Map();
 async function status(){return {...configStatus(env),accounts:await Promise.all(accounts.map(async email=>({email,...(store.connectionStatus?await store.connectionStatus(email):{connected:await store.has(email)})}))),automaticSending:false};}
 function ensure(){if(!configStatus(env).configured)throw new GmailError('Google app setup is required before connecting mailboxes.',503);let uri;try{uri=new URL(env.GMAIL_REDIRECT_URI);}catch{throw new GmailError('Invalid Google callback address.',503);}if(uri.protocol!=='https:'&&!(uri.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(uri.hostname)))throw new GmailError('Google callback must use HTTPS or local development.',503);}
 function account(email){const normalized=address(email);if(!accounts.includes(normalized))throw new GmailError('This mailbox is not registered.',403);return normalized;}
 async function json(url,options={}){let r;try{r=await fetcher(url,{...options,redirect:'error',signal:options.signal || AbortSignal.timeout(20000)});}catch{throw new GmailError('Could not reach Google. Check network access.',502);}if(!r.ok){if(r.status===400&&url==='https://oauth2.googleapis.com/token'&&options.body?.get?.('grant_type')==='refresh_token'&&(await r.json().catch(()=>({})))?.error==='invalid_grant')throw new GmailError('Google access expired. Reconnect this mailbox.',401);if(r.status===404&&url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages/'))throw new GmailError('Google message was not found.',404);if(r.status===401)throw new GmailError('Google access expired. Reconnect this mailbox.',401);if(r.status===403)throw new GmailError('Google denied access. Check account permission and Gmail API setup.',403);throw new GmailError('Google request failed. Retry or reconnect the mailbox.',502);}try{return await r.json();}catch{throw new GmailError('Google returned an unreadable response.',502);}}
 async function tokenRequest(params){return json('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:env.GMAIL_CLIENT_ID,client_secret:env.GMAIL_CLIENT_SECRET,...params})});}
 async function authorizationUrl(email){ensure();const mailbox=account(email);const state=randomBytes(32).toString('base64url'),verifier=randomBytes(48).toString('base64url');await store.set('pending:'+state,{email:mailbox,verifier,created:clock()});const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');u.search=new URLSearchParams({client_id:env.GMAIL_CLIENT_ID,redirect_uri:env.GMAIL_REDIRECT_URI,response_type:'code',scope:SCOPES.join(' '),access_type:'offline',prompt:'consent select_account',login_hint:mailbox,state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});return u.toString();}
 async function completeAuthorization({state,code,error}){ensure();const p=await store.take('pending:'+String(state||''));if(!p||clock()-p.created>600000)throw new GmailError('This connection link expired. Start again.');if(error)throw new GmailError('Google connection was cancelled.');if(typeof code!=='string'||!code)throw new GmailError('Google did not return an authorization code.');const t=await tokenRequest({code,code_verifier:p.verifier,grant_type:'authorization_code',redirect_uri:env.GMAIL_REDIRECT_URI});if(!t.access_token||!t.refresh_token)throw new GmailError('Google did not grant background access. Reconnect and approve the requested permissions.');const granted=new Set(String(t.scope||'').split(' '));if(!SCOPES.every(s=>granted.has(s)))throw new GmailError('Google did not grant both mailbox reading and draft creation.');const profile=await json('https://gmail.googleapis.com/gmail/v1/users/me/profile',{headers:{Authorization:'Bearer '+t.access_token}});if(String(profile.emailAddress).toLowerCase()!==p.email)throw new GmailError('A different Google account was selected. Use the requested mailbox.');await store.set(p.email,{refreshToken:t.refresh_token,accessToken:t.access_token,expires:clock()+Number(t.expires_in||3600)*1000,scopes:[...granted]});return {email:p.email,connected:true};}
 async function access(email){ensure();const mailbox=account(email),t=await store.get(mailbox);if(!t)throw new GmailError('Connect this mailbox first.',409);if(t.accessToken&&t.expires>clock()+60000)return t.accessToken;
 if(!refreshing.has(mailbox)){
  refreshing.set(mailbox,(async()=>{
   let next;
   try{next=await tokenRequest({grant_type:'refresh_token',refresh_token:t.refreshToken});}
   catch(err){
    if(err.status===401)await store.markExpired?.(mailbox,t);
    throw err;
   }
   if(!next.access_token)throw new GmailError('Reconnect this mailbox to Google.',401);
   await store.set(mailbox,{...t,accessToken:next.access_token,refreshToken:next.refresh_token||t.refreshToken,expires:clock()+Number(next.expires_in||3600)*1000});
   return next.access_token;
  })().finally(()=>refreshing.delete(mailbox)));
 }
 return refreshing.get(mailbox);}
 async function gmail(email,resource,options={}){const token=await access(email);return json('https://gmail.googleapis.com/gmail/v1/users/me/'+resource,{...options,headers:{Authorization:'Bearer '+token,...(options.headers||{})}});}
 async function rawMessage(email,id,metadataOnly=false){if(typeof id!=='string'||!/^[a-zA-Z0-9_-]+$/.test(id))throw new GmailError('Invalid message identifier.');return gmail(email,'messages/'+id+(metadataOnly?'?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Reply-To&metadataHeaders=Message-ID&metadataHeaders=References':'?format=full'));}
 function deliveryParts(m) {
  const headers=Object.fromEntries((m.payload?.headers||[]).map(h=>[h.name.toLowerCase(),h.value]));
  const parts=[m.payload], bodies={text:'',html:''};
  while(parts.length){
   const part=parts.pop();
   if(!part||part.filename||part.mimeType==='message/rfc822')continue;
   const field={'text/plain':'text','text/html':'html'}[part.mimeType];
   if(field&&!bodies[field]&&part.body?.data&&part.body.data.length<=1400000)
    bodies[field]=Buffer.from(part.body.data,'base64url').toString('utf8');
   if(part.parts)parts.push(...part.parts);
  }
  const auth=(m.payload?.headers||[]).find(h=>h.name.toLowerCase()==='authentication-results');
  return {...bodies,from:headers.from,subject:headers.subject,authenticationResults:auth?.value,receivedAt:Number(m.internalDate)};
 }
 async function deliveryMessage(email,id) {return deliveryParts(await rawMessage(email,id));}
 async function openStatusMailbox(email,signal) {
  const token=await access(email);
  const read=resource=>json('https://gmail.googleapis.com/gmail/v1/users/me/messages'+resource,{headers:{Authorization:'Bearer '+token},signal});
  return {
   async list(query,pageToken,{standardPage=false}={}){
    const requestPage=async limit=>{
     const params=new URLSearchParams({q:query,maxResults:String(limit)});
     // The supplier inbox uses the standard list response. Keep the result
     // estimate even when Gmail omits both messages and the next page token.
     if(!standardPage)params.set('fields','messages/id,nextPageToken');
     if(pageToken)params.set('pageToken',pageToken);
     const page=await read('?'+params);
     if(!page||typeof page!=='object'||Array.isArray(page)||page.error||
        (page.nextPageToken!=null&&typeof page.nextPageToken!=='string')||
        (page.messages!==undefined&&(!Array.isArray(page.messages)||
          page.messages.some(row=>typeof row?.id!=='string'||!/^[a-zA-Z0-9_-]+$/.test(row.id))))||
        (standardPage&&!page.messages?.length&&!page.nextPageToken&&
          (page.resultSizeEstimate??(Array.isArray(page.messages)?0:null))!==0))
       throw new GmailError('Google returned an invalid message list.',502);
     return {ids:(page.messages||[]).map(row=>row.id),nextPageToken:page.nextPageToken||null};
    };
    try{return await requestPage(500);}
    catch(error){
     // Retry once with the exact page size used by the manual inbox search.
     // Never count an unreadable page, failed grant or timeout as zero mail.
     if(!standardPage||signal?.aborted||error.status!==502)throw error;
     return requestPage(5);
    }
   },
   async message(id){
    if(!/^[a-zA-Z0-9_-]+$/.test(id))throw new GmailError('Invalid message identifier.');
    return deliveryParts(await read('/'+id+'?format=full'));
   },
   async invoiceSource(id){
    if(typeof id!=='string'||!/^[a-zA-Z0-9_-]+$/.test(id))throw new GmailError('Invalid message identifier.');
    const m=await read('/'+id+'?format=full');
    if(m?.id!==id)throw new GmailError('Unexpected message identifier.',502);
    const headers=m.payload?.headers||[];
    const single=name=>{
     const matches=headers.filter(h=>h.name?.toLowerCase()===name);
     return matches.length===1&&typeof matches[0].value==='string'?matches[0].value:'';
    };
    const files=scheduledPdfParts(m.payload);
    return {id,from:single('from'),subject:single('subject'),
      authenticationResults:headers.find(h=>h.name?.toLowerCase()==='authentication-results')?.value||'',
      receivedAt:Number(m.internalDate),labelIds:m.labelIds||[],
      attachments:[...files].map(([partId,p])=>({partId,name:p.filename,mimeType:p.mimeType,size:Number(p.body.size)})),
      async readPdf(partId){
       const part=files.get(partId);
       if(!part)throw new GmailError('Invoice attachment not found or unsupported.',404);
       return readInvoiceBytes(part,attachmentId=>read('/'+id+'/attachments/'+attachmentId));
      }};
   },
   // Internal scheduled reader. Do not expose the supplier thread or delivery
   // headers through the general message API. Never fetch attachment content.
   async customMessage(id){
    if(!/^[a-zA-Z0-9_-]+$/.test(id))throw new GmailError('Invalid message identifier.');
    const m=await read('/'+id+'?format=full');
    if(m.id!==id)throw new GmailError('Unexpected message identifier.');
    const headers=m.payload?.headers||[];
    const single=name=>{
     const match=headers.filter(h=>h.name.toLowerCase()===name);
     return match.length===1?match[0].value:'';
    };
    const attachmentNames=[],parts=[m.payload];
    while(parts.length&&attachmentNames.length<20){
     const part=parts.pop();
     if(!part||part.mimeType==='message/rfc822')continue;
     if(part.filename)attachmentNames.push(part.filename.slice(0,240));
     else if(part.parts)parts.push(...part.parts);
    }
    return {...deliveryParts(m),id,threadId:m.threadId,labelIds:m.labelIds||[],
      from:single('from'),to:single('to'),rfcMessageId:single('message-id'),
      inReplyTo:single('in-reply-to'),attachmentNames};
   },
  };
 }
 async function message(email,id,{metadataOnly=false}={}){const m=await rawMessage(email,id,metadataOnly);const headers=Object.fromEntries((m.payload?.headers||[]).map(h=>[h.name.toLowerCase(),h.value]));return {mailbox:account(email),id:m.id,threadId:m.threadId,subject:headers.subject||'',from:headers.from||'',replyTo:headers['reply-to']||headers.from||'',messageId:headers['message-id']||'',references:headers.references||'',receivedAt:Number(m.internalDate),snippet:m.snippet||'',preview:metadataOnly,invoiceAttachments:metadataOnly?[]:invoiceParts(m.payload).map(p=>({partId:partKey(p),name:p.filename,mimeType:p.mimeType,size:Number(p.body.size)})),text:metadataOnly?'':textBody(m.payload).slice(0,200000)};}
 async function invoiceAttachment(email,id,partId){
  if(typeof partId!=='string'||!/^(?:[0-9]+(?:\.[0-9]+)*)?$/.test(partId))throw new GmailError('Invalid attachment identifier.');
  const m=await rawMessage(email,id),part=invoiceParts(m.payload).find(p=>partKey(p)===partId);
  if(!part)throw new GmailError('Invoice attachment not found or unsupported.',404);
  const bytes=await readInvoiceBytes(part,attachmentId=>gmail(email,'messages/'+id+'/attachments/'+attachmentId));
  return {name:part.filename,mimeType:part.mimeType,data:enc(bytes)};
 }
 async function listMessages(email,{query,pageToken}={}){if(typeof query!=='string'||!query.trim()||query.length>500)throw new GmailError('Enter a supplier name, address or order reference.');const q=new URLSearchParams({q:query,maxResults:'5',...(pageToken?{pageToken}: {})});const list=await gmail(email,'messages?'+q);return {mailbox:account(email),messages:list.messages||[],nextPageToken:list.nextPageToken||null};}
 async function createReplyDraft(email,{messageId,body}){if(typeof body!=='string'||!body.trim()||body.length>50000)throw new GmailError('Enter a reply of 1–50,000 characters.');const original=await message(email,messageId);const to=address(original.replyTo);const subject=safeHeader(/^re:/i.test(original.subject)?original.subject:'Re: '+original.subject);const headers=['From: '+account(email),'To: '+to,'Subject: =?UTF-8?B?'+Buffer.from(subject).toString('base64')+'?=','MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64'];if(original.messageId){headers.push('In-Reply-To: '+safeHeader(original.messageId),'References: '+safeHeader((original.references+' '+original.messageId).trim()));}const encoded=Buffer.from(body).toString('base64').match(/.{1,76}/g).join('\r\n');const raw=enc(headers.join('\r\n')+'\r\n\r\n'+encoded+'\r\n');const draft=await gmail(email,'drafts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:{raw,threadId:original.threadId}})});return {mailbox:account(email),draftId:draft.id,sent:false};}
 return Object.freeze({status,authorizationUrl,completeAuthorization,listMessages,getMessage:message,getDeliveryMessage:deliveryMessage,openStatusMailbox,invoiceAttachment,createReplyDraft});
}
