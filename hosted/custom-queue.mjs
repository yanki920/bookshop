import {createHash} from 'node:crypto';
import {HostedError} from './store.mjs';

// Mail without an unambiguous TF match is a reminder, never a customer order.
// Keep no message bodies, subjects, names, phone numbers or attachments here.
const queueId='custom-followups-v1', statusId='custom-supplier-mail-status-v1';
const key=(...parts)=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const empty=()=>({id:queueId,rows:[],dismissed:[]});
function threadKey(m){
  if(m.productType==='bag'&&m.supplierReference&&m.itemCode)
    return key('bag',m.supplierReference,m.itemCode.toUpperCase());
  return key(m.productType,m.mailbox,m.threadId);
}
function asOrder(event,previous){
  const at=new Date(event.receivedAt).toISOString();
  if(event.stage==='approved'&&(!previous?.proofAt||previous.supplierReadyAt))return;
  if(previous?.dispatchedAt||previous?.supplierReadyAt&&event.stage!=='dispatched')return;
  if(event.stage==='confirmed'&&previous?.proofAt)return;
  const row={...previous,id:threadKey(event),productType:event.productType,mailbox:event.mailbox,
    messageId:event.id,threadId:event.threadId,stage:event.stage,at,status:'ordered',
    orderedAt:previous?.orderedAt||at};
  if(event.supplierReference)row.supplierReference=event.supplierReference;
  if(event.itemCode)row.itemCode=event.itemCode;
  if(event.stage==='proof'){row.proofAt=at;delete row.approvedAt;}
  if(event.stage==='confirmed')row.confirmedAt=at;
  if(event.stage==='approved')row.approvedAt=at;
  if(event.stage==='ready')row.supplierReadyAt=at;
  if(event.stage==='dispatched'){row.dispatchedAt=at;row.status='dispatched';}
  return row;
}
export async function refreshSupplierQueue(store,events,matchedIds=[]){
  const matched=new Set(matchedIds);
  const bound=new Set(events.filter(m=>matched.has(m.id)).map(threadKey));
  const latest=new Map();
  for(const m of [...events].sort((a,b)=>a.receivedAt-b.receivedAt)){
    const id=threadKey(m);
    if(bound.has(id))continue;
    const row=asOrder(m,latest.get(id));
    if(row)latest.set(id,row);
  }
  return store.transaction(['meta'],tx=>{
    const before=tx.get('meta',queueId)||empty();
    const rows=new Map(before.rows.filter(row=>!bound.has(row.id)).map(row=>[row.id,row]));
    const dismissed=before.dismissed.filter(d=>Date.now()-Date.parse(d.at)<60*86400000);
    for(const [id,row] of latest){
      const old=rows.get(id);
      if(old&&old.at>=row.at)continue;
      if(dismissed.some(d=>d.id===id&&d.at>=row.at))continue;
      // A previous pickup can stay open beyond the rolling scan window.
      if(old?.dispatchedAt||old?.supplierReadyAt&&row.stage!=='dispatched')continue;
      rows.set(id,row);
    }
    const next={id:queueId,rows:[...rows.values()],dismissed};
    if(JSON.stringify(next)!==JSON.stringify(before))tx.put('meta',queueId,next);
  },{meta:[queueId]});
}
export async function supplierFollowups(store,actor){
  const [queue,state]=await Promise.all([store.get('meta',queueId),store.get('meta',statusId)]);
  const manager=actor?.role==='manager';
  return {checkedAt:state?.checkedAt||null,lastSuccessAt:state?.lastSuccessAt||null,errors:state?.errors||0,
    readOnly:!!state?.readOnly,verifiedAt:state?.verifiedAt||null,checks:manager?state?.checks||[]:[],
    review:manager?state?.review||[]:[],issues:state?.issues||[],pending:!!state?.pending,mailboxes:state?.mailboxes||0,paused:state?.paused||0,manager,
    rows:(queue?.rows||[]).map(({mailbox,messageId,threadId,...row})=>manager?{...row,mailbox,messageId,threadId}:row)};
}
export async function dismissFollowup(store,actor,input){
  if(actor?.role!=='manager')throw new HostedError('Sign in as Shop owner to clear a reminder.',403);
  return store.transaction(['meta'],tx=>{
    const state=tx.get('meta',queueId)||empty();
    const row=state.rows.find(r=>r.id===input?.id);
    if(!row||row.at!==input?.at)throw new HostedError('This reminder has changed. Refresh first.',409);
    state.rows=state.rows.filter(r=>r.id!==row.id);
    state.dismissed=state.dismissed.filter(d=>d.id!==row.id);
    state.dismissed.push({id:row.id,at:row.at});
    tx.put('meta',queueId,state);
    return {removed:true};
  },{meta:[queueId]});
}
