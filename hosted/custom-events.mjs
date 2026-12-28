import {createHash} from 'node:crypto';
import Custom from '../custom-orders.js';
import {supplierAddresses} from './custom-mail.mjs';

// Only the read-only Gmail scanner supplies these events. No body, subject,
// inscription or customer details are retained in the mail ledger.
const supplierNames={
  stamp:['FEGO','FS Tassen','Fego FS Tassen','FS Tassen Fego'],
  plate:['Chaim B Silberman','Chaim Silberman','Chaim B Zilberman','Chaim Zilberman','Silberman','Zilberman'],
  bag:['Mefoar','Mefoar Judaica']
};
const stages={sent:'Order emailed to supplier',proof:'Supplier proof received for approval',
  approved:'Approval sent by staff',confirmed:'Supplier confirmed the order',
  ready:'Ready at supplier',dispatched:'Dispatched by supplier'};
const actions={proof:'proof-received',approved:'proof-approved',confirmed:'supplier-confirmed',ready:'supplier-ready'};
const lower=s=>String(s??'').trim().toLowerCase();
const terms=s=>lower(s).normalize('NFKC')
  .replace(/[\u0591-\u05bd\u05bf-\u05c2\u05c4\u05c5\u05c7\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu,'')
  .replace(/["'‘’“”׳״]/gu,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const compact=s=>terms(s).replaceAll(' ','');
const includes=(text,s,min=1)=>terms(s).length>=min&&(' '+text+' ').includes(' '+terms(s)+' ');
const time=s=>Date.parse(s)||0;
const key=(kind,...parts)=>'custom-'+kind+':'+createHash('sha256').update(JSON.stringify(parts)).digest('hex');
// A clerk can reuse the same order number after changing the personalization.
// A reply to an old design must not advance the replacement design.
const design=o=>key('design',o.id,o.productType,...Custom.specs[o.productType].map(([field])=>terms(o.custom?.[field])));
export const customEventKey=e=>key('message',lower(e.mailbox),e.id||e.messageId);
const mailId=s=>String(s??'').trim().replace(/^<([^<>]+)>$/,'$1');
function keys(e) {
  const scope=[e.productType,lower(e.mailbox)];
  const rfc=s=>mailId(s)&&key('reply',...scope,mailId(s));
  return {
    message:customEventKey(e),
    thread:e.threadId&&key('thread',...scope,e.threadId),
    reference:e.supplierReference&&key('supplier-reference',e.productType,lower(e.supplierReference)),
    reply:rfc(e.inReplyTo),
    own:rfc(e.rfcMessageId)
  };
}
function allowed(e) {
  return e&&Object.hasOwn(supplierNames,e.productType)&&supplierAddresses[e.productType].includes(lower(e.supplierEmail))
    &&typeof e.id==='string'&&!!e.id&&lower(e.mailbox)&&Number.isFinite(e.receivedAt)&&e.receivedAt>0
    &&e.receivedAt<8640000000000000&&Object.hasOwn(stages,e.stage)
    &&e.direction===(['sent','approved'].includes(e.stage)?'sent':'received')
    &&(e.productType!=='plate'||e.stage==='sent');
}
function sameSupplier(o,e,suppliers) {
  const contacts=supplierAddresses[e.productType];
  if(!o.supplier)return true;
  const registered=suppliers.find(s=>lower(s.name)===lower(o.supplier))?.email;
  if(registered)return contacts.includes(lower(registered));
  return contacts.includes(lower(o.supplier))||supplierNames[e.productType].some(name=>compact(name)===compact(o.supplier));
}
function bagCodes(c) {
  const type=compact(c.bagType),style=compact(c.styleCode);
  if(!type||!style)return [];
  return style.startsWith(type)?[style]:[type+style,type+' '+style];
}
function matchingSpecs(o,e,text) {
  const c=o.custom||{};
  if(!includes(text,c.inscription,2))return false;
  if(o.productType==='stamp'){
    return includes(text,c.number1)&&includes(text,c.number2)&&terms(c.number1)!==terms(c.number2);
  }
  if(o.productType==='plate')return includes(text,c.styleCode);
  const codes=bagCodes(c);
  return codes.some(code=>includes(text,code))||!!e.itemCode&&codes[0]===compact(e.itemCode);
}
function identify(e,orders,links,suppliers) {
  const text=terms(e.text);
  const refs=new Set((String(e.text||'').match(/\bTF\s*[-‐‑–]\s*\d+\b/giu)||[]).map(compact));
  if(e.shopReference)refs.add(compact(e.shopReference));
  const exact=orders.filter(o=>refs.has(compact(o.reference)));
  const candidates=orders.filter(o=>o.productType===e.productType&&o.kind==='Customer'&&
    time(o.createdAt)<=e.receivedAt&&sameSupplier(o,e,suppliers));
  const matches=candidates.filter(o=>matchingSpecs(o,e,text));
  const linked=new Set(links.map(row=>row.orderId));
  const known=orders.filter(o=>linked.has(o.id));
  const conflict=()=>({review:[...new Set([...exact,...known,...matches].map(o=>o.reference))],
    reason:'Conflicting order references, thread links or item details.'});
  if(refs.size>1||linked.size>1||exact.length>1)return conflict();
  if(refs.size&&!exact.length)return linked.size?conflict():{};
  if(exact.length&&linked.size&&!linked.has(exact[0].id))return conflict();
  // Never transfer an already claimed thread to a new order after deletion.
  if(linked.size&&!known.length)return {retired:true};
  const anchor=exact[0]||known[0];
  if(anchor&&(!candidates.includes(anchor)||matches.length&&!matches.includes(anchor)))return conflict();
  if(!anchor&&matches.length>1)return {review:matches.map(o=>o.reference),reason:'Several orders have the same custom specifications.'};
  const order=anchor||matches[0];
  if(!order)return {};
  if(links.some(link=>link.design&&link.design!==design(order)))return conflict();
  if(e.itemCode&&e.productType==='bag'&&compact(e.itemCode)!==bagCodes(order.custom||{})[0])return conflict();
  if(e.supplierReference&&order.customMail?.supplierReference&&
    lower(order.customMail.supplierReference)!==lower(e.supplierReference))return conflict();
  return {order,linked:linked.size>0||exact.length>0};
}
function transition(o,e,linked) {
  if(!['new','ordered'].includes(o.status)||o.received||o.damaged||
     (o.supplierReadyAt&&e.stage!=='dispatched'))return false;
  if([o.manualStatus?.at,o.orderedAt,o.confirmedAt,o.proofAt,o.approvedAt,o.supplierReadyAt,o.customMail?.at]
    .some(value=>time(value)>e.receivedAt))return false;
  if((o.history||[]).some(h=>time(h.at)>e.receivedAt&&/^Order (details|item code) updated/.test(h.text)))return false;
  if(o.status==='new'&&o.manualStatus?.status==='new'&&e.stage!=='sent')return false;
  if(e.stage==='sent'&&o.status!=='new')return false;
  if(e.stage==='confirmed'&&(o.confirmedAt||o.proofAt||o.approvedAt))return false;
  if(e.stage==='approved'&&(!linked||!o.proofAt||o.approvedAt||o.status!=='ordered'))return false;
  if(e.stage==='proof'&&Math.max(time(o.proofAt),time(o.approvedAt))>=e.receivedAt)return false;
  const at=new Date(e.receivedAt).toISOString();
  if(!o.supplier)o.supplier=Custom.suppliers[e.productType];
  if(o.status==='new'){o.status='ordered';o.orderedAt=at;}
  if(e.stage==='dispatched'){o.status='dispatched';o.dispatchedAt=at;}
  else if(e.stage!=='sent')Custom.progress(o,actions[e.stage],at);
  const evidence={id:e.id,threadId:e.threadId||'',mailbox:e.mailbox,stage:e.stage,at,supplierEmail:e.supplierEmail};
  for(const field of ['supplierReference','itemCode']){
    const value=e[field]||o.customMail?.[field];
    if(value)evidence[field]=String(value).slice(0,128);
  }
  o.customMail=evidence;
  o.version++;
  o.history??=[];
  o.history.push({at,by:'Supplier email',text:stages[e.stage],
    source:{mailbox:e.mailbox,messageId:e.id,stage:e.stage}});
  return true;
}

// One revision-checked transaction applies the complete batch, recomputing
// every match after a concurrent staff correction. Sent orders bind later
// replies even when a staff member already recorded the placement manually.
export async function reconcileCustomMail(store,events) {
  const sorted=events.map(e=>e?.id?e:{...e,id:e?.messageId}).filter(allowed).sort((a,b)=>a.receivedAt-b.receivedAt);
  if(!sorted.length)return {applied:[],review:[],matchedIds:[]};
  const meta=[...new Set(sorted.flatMap(e=>Object.values(keys(e))).filter(Boolean))];
  return store.transaction(['orders','suppliers','team','meta'],tx=>{
    const applied=[],review=[],matched=new Set();
    const orders=tx.list('orders').filter(o=>!o.deleted&&Object.hasOwn(supplierNames,o.productType));
    const suppliers=tx.list('suppliers');
    const claims=new Map(tx.list('meta').map(row=>[row.id,row]));
    let team=tx.get('team','workspace'),teamChanged=false;
    for(const e of sorted){
      const k=keys(e);
      if(claims.has(k.message)){matched.add(e.id);continue;}
      const links=[k.thread,k.reference,k.reply,k.own].filter(Boolean).map(id=>claims.get(id)).filter(Boolean);
      const result=identify(e,orders,links,suppliers);
      if(result.retired){matched.add(e.id);continue;}
      const order=result.order;
      if(!order){
        for(const reference of result.review||[])review.push({reference,reason:result.reason});
        continue;
      }
      if(e.stage==='approved'&&!result.linked)continue;
      const updated=structuredClone(order);
      if(transition(updated,e,result.linked)){
        if(team){
          const next=Custom.syncTask(team,updated,updated.customMail.at);
          if(next!==team){team=next;teamChanged=true;}
        }
        orders[orders.indexOf(order)]=updated;
        tx.put('orders',order.id,updated);
        applied.push({reference:order.reference,stage:e.stage});
      }
      matched.add(e.id);
      for(const id of [k.message,k.thread,k.reference,k.own]){
        if(!id||claims.has(id))continue;
        const row={id,orderId:order.id,design:design(order)};
        tx.put('meta',id,row);
        claims.set(id,row);
      }
    }
    if(teamChanged)tx.put('team','workspace',team);
    return {applied,review,matchedIds:[...matched]};
  },{meta,team:['workspace']});
}
