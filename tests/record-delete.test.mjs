import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createHostedApp} from '../hosted/app.mjs';
import {deleteLocalRecord,deleteRecord} from '../hosted/record-delete.mjs';
import {MemoryStore} from './helpers/hosted-store.mjs';
import Team from '../team-model.js';
import Custom from '../custom-orders.js';
import Chain from '../delivery-chain.js';
import Delivery from '../delivery-model.js';

const owner={id:'manager',name:'Owner',role:'manager'};
const at='2026-10-01T12:00:00Z';
const action=(s,actor,action,body)=>Team.apply(s,{version:s.version,actor,action,...body},{id:randomUUID(),at}).state;
const put=(collection,id,document)=>({collection,id,document});

test('completed or open tasks and comments can be removed, preserving linked work and author permissions',()=>{
  let s=Team.samples(at);
  assert.throws(()=>action(s,'david','task.delete',{taskId:'t1'}));
  assert.throws(()=>action(s,'sarah','chat.delete',{messageId:'m1'}));
  assert.throws(()=>action(s,'david','chat.delete',{messageId:'m3'}));
  const task=s.tasks.find(t=>t.id==='t1');
  s=action(s,'sarah','task.status',{taskId:'t1',status:'done'});
  s=action(s,'manager','task.delete',{taskId:'t1'});
  assert.equal(task.link.id,'invoice-sample-1');
  assert.ok(!s.tasks.some(t=>t.id==='t1'));
  assert.ok(!s.messages.some(m=>m.channel==='task:t1'));
  s=action(s,'manager','chat.read',{channel:'shop'});
  s=action(s,'david','chat.delete',{messageId:'m2'});
  assert.equal(s.seen.manager.shop,'m1');
  assert.ok(!s.messages.some(m=>m.id==='m2'));
  s=action(s,'manager','task.delete',{taskId:'t7'});
  assert.ok(!s.tasks.some(t=>t.id==='t7'));
});

test('deleting a custom task is durable across order updates',()=>{
  const order={id:'o1',reference:'TF-1',productType:'stamp',owner:'Sarah',customer:'Demo',custom:{inscription:'A'}};
  let s=Custom.syncTask(Team.samples(at),order,at);
  s=action(s,'manager','task.delete',{taskId:'custom-o1'});
  s=Custom.syncTask(s,{...order,status:'received'},at);
  assert.ok(!s.tasks.some(t=>t.id==='custom-o1'));
  assert.equal(Team.forActor(s,'sarah').deletedOrderTasks,undefined);
});

test('deleting a checked invoice releases labels and detaches tasks without touching customer receipts',async()=>{
  const store=new MemoryStore(),id='invoice-sample-1';
  const file=randomUUID(),shared=randomUUID();
  const ref=id=>({data:'/api/files/'+id});
  const invoice={id,status:'checked',version:9,originalFile:ref(file),lines:[{photos:[ref(shared)]}]};
  const order={id:'o1',status:'received',received:1,deliveryReceipts:{[id]:{good:1}}};
  await store.commit(0,[
    put('invoices',id,invoice),put('invoices','other',{id:'other',originalFile:ref(shared)}),
    put('files',file,{id:file}),put('files',shared,{id:shared}),
    put('orders','o1',order),put('team','workspace',Team.samples(at)),
    put('allocations',id,{invoiceId:id,version:3,rows:[{orderId:order.id}]})
  ]);
  const input={id,kind:'invoice',version:9};
  assert.deepEqual(await deleteRecord(store,owner,{...input,preview:true}),{allocationVersion:3,labels:1});
  await assert.rejects(deleteRecord(store,owner,{...input,allocationVersion:2}),/changed/);
  await assert.rejects(deleteRecord(store,owner,{...input,version:8,allocationVersion:3}),/changed/);
  await deleteRecord(store,owner,{...input,allocationVersion:3});
  assert.equal(await store.get('invoices',id),undefined);
  assert.equal(await store.get('allocations',id),undefined);
  assert.equal(await store.get('files',file),undefined);
  assert.ok(await store.get('files',shared));
  assert.deepEqual(await store.get('orders','o1'),order);
  assert.equal((await store.get('team','workspace')).tasks.find(t=>t.id==='t1').link,null);
});

test('removed staff lose sessions, assignments and all access to private chats on username reuse',async()=>{
  const store=new MemoryStore();
  const profile={id:'sarah',name:'Sarah',role:'worker'};
  const order={id:'o1',reference:'TF-1',productType:'stamp',owner:'Sarah',customer:'Demo',custom:{inscription:'A'}};
  const team=Custom.syncTask(Team.samples(at),order,at);
  await store.commit(0,[put('profiles','sarah',profile),put('profiles','manager',owner),put('team','workspace',team),
    put('sessions','s1',{id:'s1',userId:'sarah'}),put('sessions','s2',{id:'s2',userId:'manager'}),
    put('files','photo',{id:'photo',scope:'team',channel:'dm:manager:sarah',owner:'manager'})]);
  await assert.rejects(deleteRecord(store,owner,{...owner,kind:'worker'}),/protected/);
  await assert.rejects(deleteRecord(store,profile,{...profile,kind:'worker'}),/Shop owner/);
  await deleteRecord(store,owner,{...profile,kind:'worker'});
  assert.equal(await store.get('profiles','sarah'),undefined);
  assert.equal(await store.get('sessions','s1'),undefined);
  assert.ok(await store.get('sessions','s2'));
  const s=await store.get('team','workspace');
  assert.ok(!s.tasks.some(t=>t.assignee==='sarah'));
  s.workers.push(profile);
  assert.ok(!Team.forActor(s,'sarah').messages.some(m=>m.id==='m3'));
  assert.ok(!Team.channelAllowed(s,(await store.get('files','photo')).channel,'sarah'));
  const next=Custom.syncTask(s,{...order,status:'ordered'},at);
  assert.equal(next.tasks.find(t=>t.id==='custom-o1').assignee,null);
});

test('a removed reservation stays gone after refresh and cannot reverse a checked receipt',async()=>{
  const store=new MemoryStore(),id='invoice-1';
  const invoice={id,version:1,status:'checking',supplier:'A',lines:[{id:'line',title:'Book',quantity:1,checked:true,good:1}]};
  const order={id:'o1',kind:'Customer',status:'ordered',supplier:'A',book:'Book',customer:'Test',reference:'TF-1',quantity:1,received:0};
  const allocation=Chain.plan(invoice,null,[order]);
  const row=allocation.rows[0];
  await store.commit(0,[put('orders',order.id,order),put('invoices',id,invoice),put('allocations',id,allocation)]);
  await deleteRecord(store,owner,{kind:'label',id,version:1,allocationVersion:0,rowId:row.id,reference:row.orderReference,reserved:1});
  const removed=await store.get('allocations',id);
  assert.deepEqual(Chain.plan(invoice,removed,[order]).rows,[]);
  assert.deepEqual(Delivery.saveAllocations(invoice,removed,{version:1,rows:[]}).removedOrderIds,['o1']);
  assert.equal(Delivery.saveAllocations(invoice,removed,{version:1,rows:[row]}).removedOrderIds,undefined);
  const checkedOrder={...order,status:'received',received:1,deliveryReceipts:{[id]:{good:1,reserved:1}}};
  const result=Chain.reconcile({...invoice,status:'checked'},removed,[checkedOrder],at,'Owner');
  assert.deepEqual(result.orders[0],checkedOrder);
  assert.deepEqual(result.changed,[]);
});

test('notes and photos can be deleted after an invoice check, leaving system events and counts intact',async()=>{
  const store=new MemoryStore(),id='invoice-1',file=randomUUID();
  const lines=[{good:1,photos:[{data:'/api/files/'+file}]}];
  const invoice={id,version:1,status:'checked',lines,reviews:[{lines}],history:[{text:'Invoice registered'},{text:'Supplier follow-up: Demo'}]};
  await store.commit(0,[put('invoices',id,invoice),put('files',file,{id:file})]);
  await assert.rejects(deleteRecord(store,owner,{kind:'invoiceNote',id,index:0,version:1}),/follow-up/);
  await deleteRecord(store,owner,{kind:'invoiceNote',id,index:1,version:1});
  await deleteRecord(store,owner,{kind:'invoicePhoto',id,index:1,version:2});
  assert.equal(await store.get('files',file),undefined);
  const saved=await store.get('invoices',id);
  assert.deepEqual(saved.history,[invoice.history[0]]);
  assert.deepEqual(saved.lines,[{good:1,photos:[]}]);
  assert.deepEqual(saved.reviews[0].lines,saved.lines);
});

test('Netlify routes require the owner, publish directory removals, and protect order history',async()=>{
  const store=new MemoryStore();
  const env={BOOKSHOP_OWNER_PASSWORD:randomUUID(),BOOKSHOP_ACCESS_PASSWORD:randomUUID(),SUPABASE_URL:'https://testing.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test'};
  const handle=createHostedApp({env,store});
  const cookies=[];
  async function request(path,body,status=200){
    const res=await handle(new Request('https://shop.example.test/api/'+path,{
      method:body?'POST':'GET',headers:{Cookie:cookies.join('; ')},body:JSON.stringify(body)
    }));
    if(res.headers.has('set-cookie'))cookies.push(res.headers.get('set-cookie').split(';')[0]);
    const result=await res.json();
    assert.equal(res.status,status,JSON.stringify(result));
    return result;
  }
  await request('shop/login',{password:env.BOOKSHOP_ACCESS_PASSWORD});
  const {supplier}=await request('suppliers',{name:'Test',productTypes:['book']});
  const input={kind:'supplier',...supplier};
  await request('auth/delete-record',input,403);
  await request('auth/login',{id:'manager',password:env.BOOKSHOP_OWNER_PASSWORD});
  await request('auth/delete-record',{...input,name:'Stale'},409);
  const {revision}=await request('state');
  await request('auth/delete-record',input);
  const next=await request('state?since='+revision);
  assert.equal(next.suppliersComplete,true);
  assert.deepEqual(next.suppliers,[]);
  const item=await request('orders',{productType:'book',customer:'Test',owner:'Owner',book:'Book',kind:'Customer',payment:'Unpaid',channel:'None'},201);
  const record=await request('orders/'+item.id,{action:'note',version:item.version,note:'Remove this'});
  const note={kind:'note',id:item.id,version:record.version,index:1};
  await request('auth/delete-record',{...note,index:0},400);
  await request('auth/delete-record',{...note,version:item.version},409);
  await request('auth/delete-record',note);
  assert.deepEqual((await request('orders'))[0].history,item.history);
  const file=randomUUID(),team=await store.get('team','workspace');
  team.messages.push({id:'chat',from:'manager',channel:'shop',photos:[{data:'/api/files/'+file}]});
  await store.commit(store.revision,[put('team','workspace',team),put('files',file,{id:file})]);
  await request('team',{action:'chat.delete',messageId:'chat',version:team.version});
  assert.equal(await store.get('files',file),undefined);
});

test('SQLite adapter rejects stale data and commits changes atomically',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    db.exec('CREATE TABLE suppliers (id TEXT PRIMARY KEY, document TEXT NOT NULL)');
    const supplier={id:'s1',name:'Test',productTypes:['book']};
    db.prepare('INSERT INTO suppliers VALUES (?,?)').run(supplier.id,JSON.stringify(supplier));
    assert.throws(()=>deleteLocalRecord(db,owner,{...supplier,kind:'supplier',name:'Stale'}),/changed/);
    assert.equal(db.prepare('SELECT count(*) AS n FROM suppliers').get().n,1);
    assert.equal(deleteLocalRecord(db,owner,{...supplier,kind:'supplier'}).deleted,true);
    assert.equal(db.prepare('SELECT count(*) AS n FROM suppliers').get().n,0);
  }finally{db.close();}
});
