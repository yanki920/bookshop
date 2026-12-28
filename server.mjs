import http from 'node:http';
import {createShopGate} from './deployment/access.mjs';
import {startBackups} from './deployment/backups.mjs';
import ShopCatalog from './shop-catalog.js';
import {extractInvoice} from './invoice-extract.mjs';
import CustomOrders from './custom-orders.js';
import {deleteOrder} from './hosted/delete-order.mjs';
import {deleteLocalRecord} from './hosted/record-delete.mjs';
import {saveBooks,deleteBookGroup,syncBookContacts} from './hosted/book-groups.mjs';
import {applyOrderFields,checkErplyCode,fields} from './hosted/orders.mjs';
import DeliveryModel from './delivery-model.js';
import DeliveryChain from './delivery-chain.js';
import TeamModel from './team-model.js';
import {createAuth} from './auth.mjs';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {GmailStore,createGmailService} from './integrations/gmail.mjs';
const production=process.env.NODE_ENV==='production';
if(production&&!process.env.BOOKSHOP_ACCESS_PASSWORD)throw Error('Set BOOKSHOP_ACCESS_PASSWORD before starting the private shop website.');
const shopGate=createShopGate(process.env.BOOKSHOP_ACCESS_PASSWORD);
const configuredOrigin=process.env.BOOKSHOP_PUBLIC_ORIGIN||process.env.RENDER_EXTERNAL_URL;
if(production&&(!configuredOrigin||!configuredOrigin.startsWith('https://')))throw Error('Configure the public HTTPS website address.');
const seedSamples=process.env.BOOKSHOP_SEED_SAMPLES===undefined?!production:process.env.BOOKSHOP_SEED_SAMPLES!=='0';
const root=path.dirname(fileURLToPath(import.meta.url));
const data=process.env.BOOKSHOP_DATA_DIR||path.join(root,'.data');
mkdirSync(data,{recursive:true});
let gmailMailboxes=String(process.env.GMAIL_MAILBOXES||'').split(',').map(s=>s.trim()).filter(Boolean);
if(!gmailMailboxes.length){try{gmailMailboxes=JSON.parse(readFileSync(path.join(data,'gmail-mailboxes.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}}
const gmail=createGmailService({mailboxes:gmailMailboxes,store:new GmailStore(data)});
const db=new DatabaseSync(path.join(data,'orders.sqlite'));
const auth=createAuth(db);
if(!auth.hasUsers()&&process.env.BOOKSHOP_OWNER_PASSWORD){if(process.env.BOOKSHOP_OWNER_PASSWORD===process.env.BOOKSHOP_ACCESS_PASSWORD)throw Error('Choose a separate owner password and shop access password.');auth.setup({name:process.env.BOOKSHOP_OWNER_NAME||'Shop owner',password:process.env.BOOKSHOP_OWNER_PASSWORD});}
if(production&&!auth.hasUsers())throw Error('Set BOOKSHOP_OWNER_PASSWORD to initialise the owner account.');
db.exec('CREATE TABLE IF NOT EXISTS suppliers (id TEXT PRIMARY KEY, document TEXT NOT NULL)');
const suppliers=()=>db.prepare('SELECT document FROM suppliers').all().map(r=>JSON.parse(r.document));
const saveSupplier=s=>db.prepare('INSERT OR REPLACE INTO suppliers VALUES (?,?)').run(s.id,JSON.stringify(s));
if(!suppliers().length)ShopCatalog.supplierSeed().forEach(saveSupplier);
const rememberSupplier=(name,productType='book')=>{if(!name)return;const result=ShopCatalog.addSupplier(suppliers(),{name,productTypes:[productType]},randomUUID());saveSupplier(result.supplier);};
db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, document TEXT NOT NULL)');
db.exec('CREATE TABLE IF NOT EXISTS invoices (id TEXT PRIMARY KEY, document TEXT NOT NULL)');
db.exec('CREATE TABLE IF NOT EXISTS invoice_allocations (invoice_id TEXT PRIMARY KEY, document TEXT NOT NULL)');
const allocationRows=()=>db.prepare('SELECT document FROM invoice_allocations').all().map(r=>JSON.parse(r.document));
const storeAllocations=a=>db.prepare('INSERT OR REPLACE INTO invoice_allocations VALUES (?,?)').run(a.invoiceId,JSON.stringify(a));
if(seedSamples&&!db.prepare('SELECT count(*) AS n FROM invoice_allocations').get().n)DeliveryModel.allocationSamples().forEach(storeAllocations);
db.exec('CREATE TABLE IF NOT EXISTS team_workspace (id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL)');
const teamState=()=>{const row=db.prepare('SELECT document FROM team_workspace WHERE id=1').get();return row?JSON.parse(row.document):null;};
const saveTeam=state=>db.prepare('INSERT OR REPLACE INTO team_workspace VALUES (1,?)').run(JSON.stringify(state));
if(!teamState()){const state=TeamModel.samples();if(!seedSamples){state.workers=auth.listUsers().map(({id,name,role})=>({id,name,role}));state.tasks=[];state.messages=[];state.seen={};state.activity=[];}saveTeam(state);}
const invoiceRows=()=>db.prepare('SELECT document FROM invoices ORDER BY rowid DESC').all().map(r=>JSON.parse(r.document));
const saveInvoice=o=>db.prepare('INSERT OR REPLACE INTO invoices VALUES (?,?)').run(o.id,JSON.stringify(o));
if(seedSamples&&!db.prepare('SELECT count(*) AS n FROM invoices').get().n)DeliveryModel.samples().forEach(saveInvoice);
if(seedSamples&&!invoiceRows().some(o=>o.id==='invoice-label-demo')){saveInvoice(DeliveryModel.samples().find(o=>o.id==='invoice-label-demo'));storeAllocations(DeliveryModel.allocationSamples().find(a=>a.invoiceId==='invoice-label-demo'));}
const orderDocuments=()=>db.prepare('SELECT document FROM orders ORDER BY rowid DESC').all().map(r=>JSON.parse(r.document));
const all=()=>orderDocuments().filter(o=>!o.deleted);
const save=o=>db.prepare('INSERT OR REPLACE INTO orders VALUES (?,?)').run(o.id,JSON.stringify(o));
// Run the same book order operations on the local SQLite shop and Netlify.
function inBookTransaction(action) {
  const readers={orders:orderDocuments,allocations:allocationRows,invoices:invoiceRows};
  const writers={orders:save,allocations:storeAllocations,invoices:saveInvoice,team:saveTeam};
  db.exec('BEGIN IMMEDIATE');
  try {
    const result=action({
      list:name=>readers[name](),
      get:(name,id)=>name==='team'&&id==='workspace'?teamState():undefined,
      put:(name,id,value)=>writers[name](value)
    });
    db.exec('COMMIT');
    return result;
  } catch(error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
function applyInvoiceChain(invoice,allocation,at,worker){const outcome=DeliveryChain.reconcile(invoice,allocation,all(),at,worker);let team=teamState();for(const order of outcome.orders.filter(o=>outcome.changed.includes(o.id))){save(order);team=CustomOrders.syncTask(team,order,at);}saveTeam(team);storeAllocations(outcome.allocation);invoice.linkedOrdersUpdated=outcome.changed.length;invoice.linkedOrderCount=new Set(outcome.allocation.rows.filter(r=>r.orderId).map(r=>r.orderId)).size;saveInvoice(invoice);return outcome.allocation;}
const now=()=>new Date().toISOString();
const ago=d=>new Date(Date.now()-d*86400000).toISOString();
if(seedSamples&&!db.prepare('SELECT count(*) AS n FROM orders').get().n){
const examples=[
['M. Rosenberg','Artscroll Schottenstein Talmud · Berachos','Lehmanns','ordered',7,'SMS','Paid',1,'Sarah'],
['D. Cohen','The Illustrated Pirkei Avos','Lehmanns','ordered',4,'WhatsApp','Unpaid',1,'David'],
['Shop stock','Koren Siddur · Ashkenaz','Friedman','dispatched',3,'None','Unpaid',6,'Sarah'],
['Y. Weiss','Mishnah Berurah · Complete set','Lehmanns','received',5,'WhatsApp','Deposit',1,'David'],
['S. Klein','Niflaos Hatorah','Friedman','received',4,'SMS','Paid',1,'Sarah'],
['A. Friedman','Personalised velvet tefillin bag','America','new',1,'Email','Deposit',1,'David'],
['Shop stock','Tehillim · Pocket edition','Sifrei','ordered',9,'None','Unpaid',10,'Sarah'],
['B. Levy','Chumash with Rashi · Vayikra','','new',0,'SMS','Unpaid',1,'Sarah'],
['R. Adler','The Family Haggadah','Lehmanns','notified',6,'Email','Paid',2,'David'],
['E. Stern','Mesillas Yesharim · English','Friedman','collected',10,'SMS','Paid',1,'Sarah']
];
examples.forEach((a,i)=>{const [customer,book,supplier,status,days,channel,payment,quantity,owner]=a;
const createdAt=ago(days+1), orderedAt=status==='new'?null:ago(days);
save({id:randomUUID(),reference:`TF-${1041+i}`,customer,book,supplier,status,channel,payment,quantity,owner,phone:'',email:'',isbn:'',notes:'Sample order — replace with your own workflow.',kind:customer==='Shop stock'?'Stock':'Customer',received:['received','notified','collected'].includes(status)?quantity:0,damaged:0,location:'',createdAt,orderedAt,dispatchedAt:['dispatched','received','notified','collected'].includes(status)?ago(Math.max(0,days-2)):null,receivedAt:['received','notified','collected'].includes(status)?ago(Math.max(0,days-3)):null,version:1,productType:i===5?'bag':'book',...(i===5?{custom:{bagType:'BMX',styleCode:'DEMO-01',inscription:customer,fontNumber:'1'},phone:'+32 000 000000',neededBy:ago(-7).slice(0,10)}:{}),history:[{at:createdAt,text:'Sample order created',by:owner}]});});
}
const files={'/record-delete.js':'record-delete.js','/shop-workspace.js':'shop-workspace.js','/':'index.html','/app.js':'app.js','/styles.css':'styles.css','/delivery-model.js':'delivery-model.js','/delivery-chain.js':'delivery-chain.js','/team-model.js':'team-model.js','/team-ui.js':'team-ui.js','/auth-ui.js':'auth-ui.js','/custom-orders.js':'custom-orders.js','/supplier-excel.js':'supplier-excel.js','/custom-ui.js':'custom-ui.js','/invoice-import.js':'invoice-import.js','/invoice-upload.js':'invoice-upload.js','/shop-catalog.js':'shop-catalog.js','/catalog-ui.js':'catalog-ui.js'};
function valid(o){
for(const k of ['customer','book','owner'])if(typeof o[k]!=='string'||!o[k].trim()||o[k].length>500)throw Error(`Please enter ${k}.`);
if(!Number.isInteger(o.quantity)||o.quantity<1||o.quantity>10000)throw Error('Quantity must be between 1 and 10,000.');
if(!['Customer','Stock'].includes(o.kind)||!['SMS','WhatsApp','Email','None'].includes(o.channel)||!['Unpaid','Deposit','Paid'].includes(o.payment))throw Error('Invalid order options.');
if(typeof o.supplier!=='string'||o.supplier.length>200||/[\r\n]/.test(o.supplier))throw Error('Invalid supplier.');
for(const k of ['phone','email','isbn','notes','location'])if(typeof o[k]!=='string'||o[k].length>4000)throw Error('Invalid '+k);
if(o.kind==='Customer'&&o.channel==='SMS'&&o.phone&&!/^\+?[\d ()-]{6,30}$/.test(o.phone))throw Error('Please check the phone number.');
}

const server=http.createServer(async(req,res)=>{
const send=(code,value)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));};
try{
const url=new URL(req.url,'http://localhost');
if(url.pathname==='/healthz'&&req.method==='GET'){db.prepare('SELECT 1').get();return send(200,{status:'ok'});}
if(!shopGate(req,res))return;
const publicOrigin=configuredOrigin||`http://${req.headers.host}`;
if(!['GET','HEAD'].includes(req.method)&&req.headers.origin&&req.headers.origin!==publicOrigin)return send(403,{error:'Request origin not allowed.'});
const token=req.headers.cookie?.match(/(?:^|;\s*)bookshop_session=([a-f0-9]{64})(?:;|$)/)?.[1];
const identity=auth.fromToken(token);
const cookie=(value,age)=>`bookshop_session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${publicOrigin.startsWith('https:')?'; Secure':''}`;
if(url.pathname==='/api/auth/status'&&req.method==='GET')return send(200,{user:identity,needsSetup:!auth.hasUsers(),demo:false});
if(url.pathname==='/api/auth/delete-record'||url.pathname==='/api/auth/login'||url.pathname==='/api/auth/setup'||url.pathname==='/api/auth/logout'||url.pathname==='/api/auth/users'){
 if(req.method==='GET'&&url.pathname==='/api/auth/users'){if(identity?.role!=='manager')return send(403,{error:'Manager access required.'});return send(200,auth.listUsers());}
 if(req.method!=='POST')return send(405,{error:'Method not allowed.'});let raw='';for await(const part of req){raw+=part;if(raw.length>20000)return send(413,{error:'Request too large.'});}let input;try{input=JSON.parse(raw);}catch{return send(400,{error:'Invalid JSON.'});}
 if(url.pathname==='/api/auth/delete-record')return send(200,deleteLocalRecord(db,identity,input));
 if(url.pathname==='/api/auth/logout'){auth.logout(token);res.setHeader('Set-Cookie',cookie('',0));return send(200,{signedOut:true});}
 if(url.pathname==='/api/auth/setup'){const peer=req.socket.remoteAddress,host=new URL('http://'+req.headers.host).hostname;if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(peer)||!['localhost','127.0.0.1','[::1]'].includes(host))return send(403,{error:'The owner account must be initialised locally before deployment.'});auth.setup(input);input.id='manager';}
 if(url.pathname==='/api/auth/users'){if(identity?.role!=='manager')return send(403,{error:'Manager access required.'});const user=auth.addUser(input);const workspace=teamState();if(!workspace.workers.some(w=>w.id===user.id))workspace.workers.push({id:user.id,name:user.name,role:user.role});else workspace.workers.find(w=>w.id===user.id).name=user.name;workspace.version++;saveTeam(workspace);return send(201,user);}
 const result=auth.login(input,req.socket.remoteAddress+':'+String(input.id||'').trim().toLowerCase());res.setHeader('Set-Cookie',cookie(result.token,28800));return send(200,{user:result.user,demo:false});
}
if(url.pathname.startsWith('/api/team')||url.pathname.startsWith('/api/gmail/')||url.pathname==='/oauth/gmail/callback'){
 if(!identity)return send(401,{error:'Sign in to Tasks & Chat to continue.'});
 if(!url.pathname.startsWith('/api/team')&&identity.role!=='manager')return send(403,{error:'Manager access required.'});
}

if(url.pathname.startsWith('/api/gmail/')||url.pathname==='/oauth/gmail/callback'){
 // These administration routes stay local until employee authentication and private hosting exist.
 const peer=req.socket.remoteAddress;let host;try{host=new URL('http://'+req.headers.host).hostname;}catch{}
 if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(peer)||!['localhost','127.0.0.1','[::1]'].includes(host))return send(403,{error:'Mailbox access requires authenticated private hosting. Local administration only.'});
 if(req.headers.origin&&req.headers.origin!==`http://${req.headers.host}`)return send(403,{error:'Request origin not allowed.'});
 if(req.method==='GET'&&url.pathname==='/api/gmail/status')return send(200,gmail.status());
 if(req.method==='GET'&&url.pathname==='/api/gmail/connect')return send(200,{url:gmail.authorizationUrl(url.searchParams.get('email'))});
 if(req.method==='GET'&&url.pathname==='/oauth/gmail/callback')return send(200,await gmail.completeAuthorization(Object.fromEntries(url.searchParams)));
 if(req.method==='GET'&&url.pathname==='/api/gmail/messages'){
  const email=url.searchParams.get('email'),query=url.searchParams.get('query');const result=await gmail.listMessages(email,{query,pageToken:url.searchParams.get('pageToken')});
  const messages=[];for(const m of result.messages)messages.push(await gmail.getMessage(email,m.id));
  return send(200,{...result,messages});
 }
 if(req.method==='POST'&&url.pathname==='/api/gmail/drafts'){
  let raw='';for await(const part of req){raw+=part;if(raw.length>100000)return send(413,{error:'Draft too large.'});}
  let input;try{input=JSON.parse(raw);}catch{return send(400,{error:'Invalid JSON.'});}
  return send(201,await gmail.createReplyDraft(input.email,{messageId:input.messageId,body:input.body}));
 }
 return send(405,{error:'Mailbox operation not supported.'});
}
if(url.pathname.startsWith('/api/')){
if(req.method!=='GET'&&req.headers.origin&&req.headers.origin!==`http://${req.headers.host}`)return send(403,{error:'Request origin not allowed.'});
if(req.method==='GET'&&url.pathname==='/api/suppliers')return send(200,suppliers());
if(req.method==='GET'&&url.pathname==='/api/order-workers')return send(200,teamState().workers.map(w=>({id:w.id,name:w.name})));
if(req.method==='GET'&&url.pathname==='/api/team')return send(200,TeamModel.forActor(teamState(),identity.id));
if(req.method==='GET'&&url.pathname.startsWith('/api/invoice-allocations/')){const id=url.pathname.split('/').at(-1),invoice=invoiceRows().find(o=>o.id===id);if(!invoice)return send(404,{error:'Invoice not found.'});return send(200,DeliveryChain.plan(invoice,allocationRows().find(a=>a.invoiceId===id),all(),allocationRows()));}
if(req.method==='GET'&&url.pathname==='/api/invoices')return send(200,invoiceRows());
if(req.method==='GET'&&url.pathname==='/api/orders')return send(200,all());
if(req.method==='GET'&&url.pathname==='/api/export'){res.setHeader('Content-Disposition','attachment; filename="bookshop-orders.json"');return send(200,{exportedAt:now(),orders:all(),invoices:invoiceRows(),invoiceAllocations:allocationRows(),suppliers:suppliers()});}
if(req.method!=='POST')return send(405,{error:'Method not allowed.'});
let body='';for await(const part of req){body+=part;if(body.length>(url.pathname.startsWith('/api/invoices')?12000000:6000000))return send(413,{error:'Request too large.'});}
let input;try{input=JSON.parse(body);}catch{return send(400,{error:'Invalid JSON.'});}
if(url.pathname==='/api/suppliers'){const result=ShopCatalog.addSupplier(suppliers(),input,randomUUID());saveSupplier(result.supplier);return send(result.created?201:200,{supplier:result.supplier,created:result.created});}
if(url.pathname==='/api/invoice-import')return send(200,await extractInvoice(input.file));
if(url.pathname==='/api/team'){input.actor=identity.id;const result=TeamModel.apply(teamState(),input,{id:randomUUID(),at:now()});saveTeam(result.state);return send(200,{workspace:TeamModel.forActor(result.state,input.actor),createdId:result.createdId});}
const allocationMatch=url.pathname.match(/^\/api\/invoice-allocations\/([\w-]+)$/);
if(allocationMatch){const invoice=invoiceRows().find(o=>o.id===allocationMatch[1]);if(!invoice)return send(404,{error:'Invoice not found.'});const existing=allocationRows().find(a=>a.invoiceId===invoice.id)||{invoiceId:invoice.id,version:0,rows:[]};let result=DeliveryModel.saveAllocations(invoice,existing,input);result=DeliveryChain.plan(invoice,result,all(),allocationRows());db.exec('BEGIN');try{result=applyInvoiceChain(invoice,result,now(),input.worker||'Delivery desk');db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}return send(200,result);}
// Invoice checkers enter their name in the shared delivery area.
if(url.pathname==='/api/invoices'){
 const invoice=DeliveryModel.create(input,{id:randomUUID(),at:now()});
 if(invoiceRows().some(x=>x.supplier.toLowerCase()===invoice.supplier.toLowerCase()&&x.number.toLowerCase()===invoice.number.toLowerCase()))return send(409,{error:'This supplier invoice is already registered.'});
 db.exec('BEGIN');try{rememberSupplier(invoice.supplier);saveInvoice(invoice);storeAllocations(DeliveryChain.plan(invoice,null,all(),allocationRows()));db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}return send(201,invoice);
}
const invoiceMatch=url.pathname.match(/^\/api\/invoices\/([\w-]+)$/);
if(invoiceMatch){const existing=invoiceRows().find(o=>o.id===invoiceMatch[1]);if(!existing)return send(404,{error:'Invoice not found.'});const invoice=DeliveryModel.update(existing,input,now());const assigned=DeliveryChain.plan(existing,allocationRows().find(a=>a.invoiceId===invoice.id),all(),allocationRows());db.exec('BEGIN');try{applyInvoiceChain(invoice,assigned,now(),input.worker);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}return send(200,invoice);}
if(url.pathname==='/api/orders'){
if(Object.hasOwn(input,'books'))return send(201,inBookTransaction(tx=>saveBooks(tx,input,null,now(),rememberSupplier)));
checkErplyCode(input);const o=Object.fromEntries(fields.map(k=>[k,input[k]]));Object.assign(o,CustomOrders.normalize(o),CustomOrders.normalizePayment(o));valid(o);
const existing=orderDocuments();o.id=randomUUID();o.reference=`TF-${Math.max(1040,...existing.map(x=>Number(x.reference.slice(3))))+1}`;o.status='new';o.createdAt=now();o.orderedAt=null;o.dispatchedAt=null;o.receivedAt=null;o.received=0;o.damaged=0;o.version=1;o.history=[{at:now(),text:'Order created',by:o.owner}];const next=CustomOrders.syncTask(teamState(),o,now());db.exec('BEGIN');try{save(o);saveTeam(next);rememberSupplier(o.supplier,o.productType||'book');db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}return send(201,o);
}
const match=url.pathname.match(/^\/api\/orders\/([\w-]+)$/);if(!match)return send(404,{error:'Not found.'});
const row=db.prepare('SELECT document FROM orders WHERE id=?').get(match[1]);if(!row)return send(404,{error:'Order not found.'});
const o=JSON.parse(row.document);
if(input.action==='add-books')return send(200,inBookTransaction(tx=>saveBooks(tx,input,o.id,now(),rememberSupplier)));
if(input.action==='delete-group')return send(200,inBookTransaction(tx=>deleteBookGroup(tx,input,o.id,now())));
if(input.action==='delete'){
  db.exec('BEGIN IMMEDIATE');
  try{
    const current=JSON.parse(db.prepare('SELECT document FROM orders WHERE id=?').get(o.id).document);
    const changes=deleteOrder(current,input.version,allocationRows(),invoiceRows(),teamState(),now());
    if(changes){
      save(changes.marker);
      changes.allocations.forEach(storeAllocations);
      changes.invoices.forEach(saveInvoice);
      if(changes.team)saveTeam(changes.team);
    }
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
  return send(200,{deleted:true,id:o.id});
}
if(o.deleted)return send(404,{error:'Order not found.'});
if(input.version!==o.version)return send(409,{error:'Another employee updated this order. Reload and try again.'});
let note='';
if(input.action==='edit'){applyOrderFields(o,input);Object.assign(o,CustomOrders.normalize(o),CustomOrders.normalizePayment(o));valid(o);if(o.quantity<o.received+o.damaged)throw Error('Quantity cannot be lower than goods already checked in.');note=CustomOrders.editHistoryText(JSON.parse(row.document),o,fields);}
else if(input.action==='status'){note=CustomOrders.changeStatus(o,input.status,input.worker,now());}
else if(input.action==='price'){note=CustomOrders.setPrice(o,input.customerPrice);}
else if(input.action==='order'){if(o.status!=='new')throw Error('This order is already placed.');if(!input.supplier)throw Error('Choose a supplier.');o.supplier=input.supplier;valid(o);o.status='ordered';o.orderedAt=now();note=`Order placed with ${o.supplier}`;}
else if(input.action==='transport'){note=CustomOrders.recordTransport(o,input,now());}
else if(['proof-received','proof-approved','supplier-confirmed','supplier-ready'].includes(input.action)){note=CustomOrders.progress(o,input.action,now());}
else if(input.action==='dispatch'){if(o.status!=='ordered')throw Error('Only placed orders can be dispatched.');o.status='dispatched';o.dispatchedAt=now();note=o.supplier==='Friedman'?'Invoice recorded manually · dispatched':'Dispatch confirmation recorded manually';}
else if(input.action==='receive'){
if(!['ordered','dispatched','partial','received'].includes(o.status))throw Error('This order cannot be checked in.');
const received=Number(input.received),damaged=Number(input.damaged);
if(!Number.isInteger(received)||!Number.isInteger(damaged)||received<o.received||damaged<0||received+damaged>o.quantity)throw Error('Enter total good items and unresolved damaged items; their sum must not exceed quantity ordered.');
o.received=received;o.damaged=damaged;o.location=String(input.location||'').slice(0,500);o.status=received===o.quantity?'received':'partial';if(received&&!o.receivedAt)o.receivedAt=now();note=`Delivery checked: ${received} good, ${damaged} damaged, ${o.quantity-received-damaged} outstanding`;
}
else if(input.action==='notify')throw Error('Batch simulation is disabled. Use Change status after contacting the customer.');
else if(input.action==='collect'){if(!['received','notified'].includes(o.status))throw Error('Receive the full order before collection.');if(o.kind==='Customer'&&o.productType!=='plate'&&o.payment!=='Paid')throw Error('Mark the order paid before collection.');o.status='collected';note=o.kind==='Stock'?'Stock shelved':'Customer collected order';}
else if(input.action==='note'){if(!String(input.note||'').trim())throw Error('Enter a note.');note=String(input.note).slice(0,4000);}
else throw Error('Unknown action.');
const previous=JSON.parse(row.document),at=now();
o.version++;
o.history.push({at,text:note,by:input.action==='status'?o.manualStatus.by:o.owner,...(input.action==='transport'?{kind:'note',transport:true}:input.action==='note'?{kind:'note'}:{})});
const next=CustomOrders.syncTask(teamState(),o,at);
inBookTransaction(tx=>{
  if(input.action==='edit')syncBookContacts(tx,previous,o,at);
  save(o);
  saveTeam(next);
  if(o.supplier!==previous.supplier || o.productType!==previous.productType)rememberSupplier(o.supplier,o.productType||'book');
});
return send(200,o);
}
if(req.method!=='GET'||!files[url.pathname]){res.writeHead(404);return res.end('Not found');}
const name=files[url.pathname];res.writeHead(200,{'Content-Type':name.endsWith('.css')?'text/css':name.endsWith('.js')?'text/javascript':'text/html','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"});res.end(readFileSync(path.join(root,name)));
}catch(e){send(e.status||400,{error:e.message});}
});
if(process.env.BOOKSHOP_BACKUP_DIR)startBackups(data,process.env.BOOKSHOP_BACKUP_DIR);
server.listen(Number(process.env.PORT||3000),process.env.HOST||'127.0.0.1',()=>console.log('Bookshop first version running on port '+(process.env.PORT||3000)));
