import {supplierAddresses} from './custom-mail.mjs';
import {createHash} from 'node:crypto';
import Custom from '../custom-orders.js';
const norm=value=>String(value||'').trim().toLowerCase();
// Normalise Hebrew vowels, directional controls, quote variants and spacing.
const terms=value=>String(value??'').normalize('NFKC').toLowerCase()
 .replace(/[\u0591-\u05bd\u05bf-\u05c2\u05c4\u05c5\u05c7\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu,'')
 .replace(/["'‘’“”׳״]/gu,'')
 .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const has=(text,value,min=1)=>{const word=terms(value);return word.length>=min&&(' '+text+' ').includes(' '+word+' ');};
const sameSender=(message,supplier)=>{const sender=String(message.from||'').match(/<([^<>]+)>/)?.[1]||message.from;return !!supplier?.email&&norm(sender)===norm(supplier.email);};
function currentMessage(message){
 const text=String(message.text||'').split(/\r?\n/);
 const stop=text.findIndex(line=>/^\s*(?:>|On .+wrote:|Le .+a écrit\s*:|Op .+schreef .+:|בתאריך .+כתב|[-_]{3,}\s*(?:Forwarded message|Original Message)|From:\s+.*@)/iu.test(line));
 return String(message.subject||'')+'\n'+text.slice(0,stop<0?undefined:stop).join('\n');
}
function productMatch(text,order){
 const c=order.custom||{};
 switch(order.productType||'book'){
  case 'bag':return has(text,c.inscription,3)&&has(text,c.bagType,3)&&has(text,c.styleCode);
  case 'stamp':return terms(c.number1)!==terms(c.number2)&&has(text,c.inscription,2)&&has(text,c.number1)&&has(text,c.number2);
  case 'plate':return has(text,c.inscription,2)&&has(text,c.styleCode,2);
  case 'book':{
   const code=String(order.isbn||'').trim(),digits=code.replace(/[-\s]/g,'');
   return has(text,code,4)||has(text,order.book,7)||(/^\d{9}[\dxX]$|^\d{13}$/.test(digits)&&new RegExp('(?:^| )'+digits.split('').join(' ?')+'(?: |$)','i').test(text));
  }
  default:return false;
 }
}
export function emailOrderUpdate(message,order,supplier){
 if(!sameSender(message,supplier))return null;
 if(supplierAddresses[order.productType]?.includes(norm(supplier?.email)))return null;
 const raw=currentMessage(message),text=terms(raw),refs=[...new Set((raw.match(/\bTF\s*[-‐‑–]\s*\d+\b/giu)||[]).map(terms))];
 const exact=refs.includes(terms(order.reference));
 // An explicit different reference outranks incidental product words in the email.
 if(!exact&&(refs.length||!productMatch(text,order)))return null;
 if(!exact)return {action:'note',kind:'product',text:'Possible product-detail match; review before changing status'};
 if(refs.length>1)return {action:'note',kind:'reference',text:'Multiple order references in supplier email; status unchanged'};
 const note={action:'note',kind:'reference',text:'Supplier email received; status unchanged'};
 if(/\b(not|cancelled|canceled|cannot|hasn.t|haven.t|unable|delayed|if|would|could|when|please|will|expected)\b/iu.test(raw)||/(?:^| )(?:לא|טרם|עדיין|בוטל|בוטלה|מתעכב|תישלח|יישלח|נשלח מחר)(?: |$)/u.test(text)||/[?？]/u.test(raw))return {...note,text:'Supplier email needs review; status unchanged'};
 if(/\b(dispatched|despatched|shipped|on its way|on the way)\b/i.test(text)||/(?:ההזמנה נשלחה|הזמנתכם נשלחה|נשלח אליכם)/u.test(text))return {action:'dispatch',kind:'reference',text:'Supplier dispatch email received'};
 if(/\b(order (?:is |is now )?ready|ready for (?:collection|shipping|dispatch))\b/i.test(text)||/ההזמנה מוכנה/u.test(text))return {action:'supplier-ready',kind:'reference',text:'Supplier says the order is ready'};
 if(/\b(order (?:has been |is )?(?:received|confirmed)|received your order)\b/i.test(text)||/(?:ההזמנה התקבלה|הזמנתכם התקבלה)/u.test(text))return {action:'supplier-confirmed',kind:'reference',text:'Supplier order confirmation received'};
 return note;
}
export async function syncSupplierMail({store,gmail,at=new Date().toISOString(),slot=null}){
 const state=await gmail.status(),connected=state.accounts.filter(a=>a.connected),accounts=slot!=null&&connected.length?[connected[slot%connected.length]]:connected,suppliers=(await store.list('suppliers')).filter(s=>s.email);const report={mailboxes:accounts.length,emails:0,updated:0,review:0,reviewOrders:[],errors:[]};if(!suppliers.length)return {...report,notice:'Add your real suppliers and their email addresses before matching.'};
 // Keep each Gmail query below the hosted 500-character search limit.
 const addresses=[...new Set(suppliers.map(s=>norm(s.email)))].filter(e=>/^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(e)&&e.length<=254).sort();
 if(!addresses.length)return {...report,notice:'Add a valid email address for each supplier you want to match.'};
 const groups=[];let group=[];
 for(const address of addresses){if(group.join(' OR ').length+address.length+12>470){groups.push(group);group=[];}group.push('from:'+address);}
 if(group.length)groups.push(group);
 const signature=createHash('sha256').update(addresses.join('\n')).digest('hex');
 for(const account of accounts){const cursorId='gmail-sync:'+createHash('sha256').update(account.email).digest('hex');try{const saved=await store.get('meta',cursorId),cursor=saved?.signature===signature?saved:null,index=Number.isInteger(cursor?.index)&&cursor.index>=0&&cursor.index<groups.length?cursor.index:0,query='newer_than:14d ('+groups[index].join(' OR ')+')';let page;try{page=await gmail.listMessages(account.email,{query,pageToken:cursor?.pageToken||undefined});}catch(error){if(!cursor?.pageToken||![400,404].includes(error.status))throw error;page=await gmail.listMessages(account.email,{query});}for(const item of page.messages){const message=await gmail.getMessage(account.email,item.id);report.emails++;const ledgerId='gmail-message:'+createHash('sha256').update(account.email+':'+message.id).digest('hex');const result=await store.transaction(['meta','orders','suppliers','team'],tx=>{if(tx.get('meta',ledgerId))return {updated:0,review:0};let updated=0,review=0;const candidates=[],orders=[];for(const order of tx.list('orders')){if(['collected','received','notified'].includes(order.status))continue;const supplier=tx.list('suppliers').find(s=>norm(s.name)===norm(order.supplier)),proposal=emailOrderUpdate(message,order,supplier);if(!proposal)continue;const time=Number(message.receivedAt);if(Number.isFinite(time)&&order.orderedAt&&time<Date.parse(order.orderedAt))continue;candidates.push({order,proposal});}if(candidates.length>1){tx.put('meta',ledgerId,{id:ledgerId,processedAt:at,review:'ambiguous',orderIds:candidates.map(c=>c.order.id)});return {updated:0,review:1,orders:candidates.map(c=>c.order.reference).filter(Boolean)};}for(const {order,proposal} of candidates){let changed=false;if(proposal.action==='dispatch'&&order.status==='ordered'){order.status='dispatched';order.dispatchedAt=at;changed=true;}if(proposal.action==='supplier-confirmed'&&['bag','stamp'].includes(order.productType)&&order.status==='ordered'&&!order.confirmedAt){order.confirmedAt=at;changed=true;}if(proposal.action==='supplier-ready'&&['bag','stamp','plate'].includes(order.productType)&&order.status==='ordered'&&!order.supplierReadyAt){order.supplierReadyAt=at;changed=true;}order.history.push({at,by:'Supplier email',text:proposal.text+' · '+message.subject,source:{mailbox:account.email,messageId:message.id}});order.version++;tx.put('orders',order.id,order);if(changed){updated++;const team=tx.get('team','workspace');if(team&&order.productType&&order.productType!=='book')tx.put('team','workspace',Custom.syncTask(team,order,at));}else{review++;if(order.reference)orders.push(order.reference);}}tx.put('meta',ledgerId,{id:ledgerId,processedAt:at});return {updated,review,orders};},{meta:[ledgerId]});report.reviewOrders=[...new Set([...report.reviewOrders,...(result.orders||[])])].slice(0,20);report.updated+=result.updated;report.review+=result.review;}await store.transaction([],tx=>tx.put('meta',cursorId,{id:cursorId,signature,index:page.nextPageToken?index:(index+1)%groups.length,pageToken:page.nextPageToken||null,checkedAt:at}));}catch(error){report.errors.push({mailbox:account.email,error:error.message});}}
 return report;
}
