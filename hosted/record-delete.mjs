import {randomUUID} from 'node:crypto';
import {HostedError} from './store.mjs';
import Chain from '../delivery-chain.js';
import {tradeInvoiceKey} from './trade-invoice-key.mjs';

// Restrict this endpoint to a small set of explicit actions. Record IDs are
// data, never table names. Preserve independent order history on deletion.
const collections={
  invoice:['invoices','allocations','team'],
  invoiceNote:['invoices'],
  invoicePhoto:['invoices'],
  invoiceFile:['invoices'],
  label:['invoices','orders','allocations'],
  supplier:['suppliers'],
  worker:['team','profiles','sessions','files'],
  note:['orders']
};
function check(actor,input) {
  if(actor?.role!=='manager') throw new HostedError('Sign in as Shop owner to delete this item.',403);
  if(!Object.hasOwn(collections,input?.kind)||typeof input.id!=='string'||!/^[-\w]{1,128}$/.test(input.id))
    throw new HostedError('Choose a record to delete.');
}
function required(value) {
  if(!value)throw new HostedError('This record no longer exists.',404);
  return value;
}
function current(ok) {
  if(!ok)throw new HostedError('This item changed. Refresh and review it before deleting.',409);
}
function saveTeam(tx,team) {
  team.version++;
  tx.put('team','workspace',team);
}
// Drop private file references only when no other surviving record uses them.
function fileIds(value,ids=new Set()) {
  if(value && typeof value==='object'){
    const match=typeof value.data==='string'&&value.data.match(/^\/api\/files\/([a-f0-9-]{36})$/);
    if(match)ids.add(match[1]);
    for(const child of Object.values(value))fileIds(child,ids);
  }
  return ids;
}
function detach(tx,removed,retained) {
  const ids=fileIds(removed);
  if(!ids.size)return;
  const used=fileIds(retained);
  for(const id of ids)if(!used.has(id))tx.delete('files',id);
}
export function detachDeletedChatFiles(tx,before,after){
  detach(tx,before.messages,after.messages);
}

function removeWorker(tx,actor,{id,name}) {
  const profile=required(tx.get('profiles',id));
  if(id===actor.id||profile.role!=='worker')throw new HostedError('The shop owner account is protected.',403);
  current(profile.name===name);
  const team=required(tx.get('team','workspace'));
  // Reusing a username must never grant access to the former worker's private
  // conversations, file links, or read receipts.
  const archived='removed-'+randomUUID();
  const channel=value=>value?.startsWith('dm:')?value.split(':').map(part=>part===id?archived:part).join(':'):value;
  team.workers=team.workers.filter(worker=>worker.id!==id);
  delete team.seen[id];
  for(const seen of Object.values(team.seen))for(const key of Object.keys(seen))if(channel(key)!==key)delete seen[key];
  for(const message of team.messages){
    if(message.from===id)message.from=archived;
    message.channel=channel(message.channel);
  }
  for(const task of team.tasks){
    if(task.assignee===id){
      task.assignee=null;
      if(task.createdBy==='system'&&task.link?.type==='order')task.formerOwner=[name,id];
    }
    if(task.createdBy===id)task.createdBy=archived;
    for(const entry of task.history)if(entry.by===id)entry.by=archived;
  }
  for(const entry of team.activity)if(entry.by===id)entry.by=archived;
  for(const file of tx.list('files')){
    if(file.scope==='team'&&(file.owner===id||channel(file.channel)!==file.channel))
      tx.put('files',file.id,{...file,owner:file.owner===id?archived:file.owner,channel:channel(file.channel)});
  }
  for(const session of tx.list('sessions'))if(session.userId===id)tx.delete('sessions',session.id);
  tx.delete('profiles',id);
  saveTeam(tx,team);
}
function apply(tx,actor,input) {
  const {kind,id,version}=input;
  if(kind==='invoice'){
    const invoice=required(tx.get('invoices',id));
    const allocation=tx.get('allocations',id);
    current(invoice.version===version);
    if(input.preview===true)return {allocationVersion:allocation?.version??0,labels:allocation?.rows.length??0};
    current((allocation?.version??0)===input.allocationVersion);
    detach(tx,invoice,tx.list('invoices').filter(i=>i.id!==id));
    tx.delete('invoices',id);
    if(allocation)tx.delete('allocations',id);
    const team=tx.get('team','workspace');
    const linked=team?.tasks.filter(task=>task.link?.type==='invoice'&&task.link.id===id);
    if(linked?.length){
      for(const task of linked)task.link=null;
      saveTeam(tx,team);
    }
  }else if(kind==='invoiceNote'||kind==='invoicePhoto'||kind==='invoiceFile'){
    const invoice=required(tx.get('invoices',id));
    current(invoice.version===version);
    if(kind==='invoiceNote'){
      if(!Number.isSafeInteger(input.index)||!invoice.history[input.index]?.text.startsWith('Supplier follow-up: '))
        throw new HostedError('Only supplier follow-up notes can be deleted.');
      invoice.history.splice(input.index,1);
    }else{
      let file;
      if(kind==='invoicePhoto'){
        const sets=[invoice,...invoice.reviews];
        const photos=sets.flatMap(set=>set.lines.flatMap(line=>line.photos));
        if(!Number.isSafeInteger(input.index))throw new HostedError('Choose a photo.');
        file=required(photos[input.index]);
        for(const set of sets)for(const line of set.lines)line.photos=line.photos.filter(p=>p.data!==file.data);
      }else{
        file=required(invoice.originalFile);
        invoice.originalFile=null;
      }
      detach(tx,file,[invoice,...tx.list('invoices').filter(i=>i.id!==id)]);
    }
    invoice.version++;
    tx.put('invoices',id,invoice);
  }else if(kind==='label'){
    const invoice=required(tx.get('invoices',id)),existing=tx.get('allocations',id);
    current(invoice.version===version && (existing?.version??0)===input.allocationVersion);
    const allocation=Chain.plan(invoice,existing,tx.list('orders'),tx.list('allocations'));
    const row=required(allocation.rows.find(r=>r.id===input.rowId));
    current(row.orderReference===input.reference&&row.reserved===input.reserved);
    allocation.rows=allocation.rows.filter(r=>r.id!==row.id);
    if(row.orderId)allocation.removedOrderIds=[...new Set([...(allocation.removedOrderIds||[]),row.orderId])];
    allocation.version++;
    invoice.linkedOrderCount=new Set(allocation.rows.map(r=>r.orderId).filter(Boolean)).size;
    invoice.version++;
    tx.put('allocations',id,allocation);
    tx.put('invoices',id,invoice);
  }else if(kind==='supplier'){
    const supplier=required(tx.get('suppliers',id));
    current(supplier.name===input.name && (supplier.email||'')===(input.email||'') &&
      JSON.stringify(supplier.productTypes)===JSON.stringify(input.productTypes));
    tx.delete('suppliers',id);
  }else if(kind==='note'){
    const order=required(tx.get('orders',id));
    current(!order.deleted && order.version===version);
    if(!Number.isSafeInteger(input.index)||order.history[input.index]?.kind!=='note')
      throw new HostedError('Only staff notes can be deleted.');
    order.history.splice(input.index,1);
    order.version++;
    tx.put('orders',id,order);
  }else if(kind==='worker')removeWorker(tx,actor,input);
  return {deleted:true,kind,id};
}
export async function deleteRecord(store,actor,input) {
  check(actor,input);
  const keys={team:['workspace'],profiles:[input.id],allocations:[input.id],orders:[input.id],suppliers:[input.id]};
  if(input.kind==='invoice'&&input.preview!==true)return store.transaction(collections.invoice,tx=>{
    const key=tradeInvoiceKey(tx.get('invoices',input.id));
    const result=apply(tx,actor,input);
    if(key)tx.put('meta',key,{id:key,deleted:true});
    return result;
  },keys);
  if(input.kind==='label')return store.transaction(collections.label,tx=>apply(tx,actor,input),{invoices:[input.id]});
  return store.transaction(collections[input.kind],tx=>apply(tx,actor,input),keys);
}

// The standalone SQLite edition stores the same documents, with separate
// account and session tables and inline attachments.
export function deleteLocalRecord(db,actor,input) {
  check(actor,input);
  const sql=(query,...params)=>db.prepare(query).run(...params);
  const tables={orders:['orders','id'],invoices:['invoices','id'],allocations:['invoice_allocations','invoice_id'],
    suppliers:['suppliers','id'],team:['team_workspace','id']};
  const tx={
    list(kind){
      if(kind==='files'||kind==='sessions')return [];
      return db.prepare('SELECT document FROM '+tables[kind][0]).all().map(row=>JSON.parse(row.document));
    },
    get(kind,id){
      if(kind==='profiles')return db.prepare('SELECT id,name,role FROM app_users WHERE id=?').get(id);
      const [table,key]=tables[kind];
      const row=db.prepare('SELECT document FROM '+table+' WHERE '+key+'=?').get(kind==='team'?1:id);
      return row&&JSON.parse(row.document);
    },
    put(kind,id,record){
      const [table,key]=tables[kind];
      sql('UPDATE '+table+' SET document=? WHERE '+key+'=?',JSON.stringify(record),kind==='team'?1:id);
    },
    delete(kind,id){
      if(kind==='profiles'){
        sql('DELETE FROM app_sessions WHERE user_id=?',id);
        sql('DELETE FROM app_users WHERE id=?',id);
      }else if(kind!=='files'){
        const [table,key]=tables[kind];
        sql('DELETE FROM '+table+' WHERE '+key+'=?',id);
      }
    }
  };
  db.exec('BEGIN IMMEDIATE');
  try{const result=apply(tx,actor,input);db.exec('COMMIT');return result;}
  catch(error){db.exec('ROLLBACK');throw error;}
}
