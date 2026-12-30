import {supplierFollowups,dismissFollowup} from './custom-queue.mjs';
import {sameInvoice,tradeMailStatusId,tradeMailSummary} from './trade-invoice-key.mjs';
import {deliveryReader} from './delivery-reader.mjs';
import {compareDeliveries,createDeliveryScan} from './delivery-suggestions.mjs';
import {readDeliveryScan} from './delivery-scan-cache.mjs';
import {syncSupplierMail} from './mail-sync.mjs';
import {createHostedGmailService,HostedGmailStore,gmailEncryptionKey,configStatus as gmailConfiguration,GmailError} from './gmail.mjs';
import {configurationStatus as erplyConfiguration,createErplyClient,ErplyError} from '../integrations/erply.mjs';
import {randomUUID,randomBytes} from 'node:crypto';
import Team from '../team-model.js';
import Custom from '../custom-orders.js';
import Delivery from '../delivery-model.js';
import Chain from '../delivery-chain.js';
import Catalog from '../shop-catalog.js';
import {SupabaseStore,HostedError} from './store.mjs';
import {hash,cookies,cookie,shopToken,hasShopAccess,checkShopPassword,makeProfile,publicProfile,identity,login,guardAttempts,failedAttempt,withPin} from './auth.mjs';
import {deleteOrder} from './delete-order.mjs';
import {deleteRecord,detachDeletedChatFiles} from './record-delete.mjs';
import {saveBooks,deleteBookGroup,syncBookContacts} from './book-groups.mjs';
import {newOrder,updateOrder} from './orders.mjs';
import {startUpload,finishUpload,canRead,validateFileReferences} from './files.mjs';
const now=()=>new Date().toISOString();
const json=(value,status=200,headers={})=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}});
const need=(value,message='Record not found.')=>{if(!value)throw new HostedError(message,404);return value;};
export function createHostedApp({env=process.env,store:providedStore,erplyFetcher=fetch,gmailFetcher=fetch,textmagicFetcher=fetch}={}){
 let store=providedStore,initializing,erply,gmail;
 const currentDeliveryScan=createDeliveryScan();
 const configured=()=>!!(env.SUPABASE_URL&&env.SUPABASE_SERVICE_ROLE_KEY&&env.BOOKSHOP_ACCESS_PASSWORD?.length>=12&&env.BOOKSHOP_OWNER_PASSWORD?.length>=10&&env.BOOKSHOP_ACCESS_PASSWORD!==env.BOOKSHOP_OWNER_PASSWORD);
 const getStore=()=>store??=new SupabaseStore({url:env.SUPABASE_URL,key:env.SUPABASE_SERVICE_ROLE_KEY});
 async function initialize(){getStore();if(!initializing)initializing=(async()=>{if(await store.get('meta','initialized')){if(!await store.get('meta','removed-example-suppliers'))await store.transaction(['suppliers','meta'],tx=>{for(const supplier of tx.list('suppliers'))if(Catalog.isPresetSupplier(supplier))tx.delete('suppliers',supplier.id);tx.put('meta','removed-example-suppliers',{id:'removed-example-suppliers',at:now()});});return;}const profile=await makeProfile({id:'manager',name:env.BOOKSHOP_OWNER_NAME||'Shop owner',password:env.BOOKSHOP_OWNER_PASSWORD},true);await store.transaction(['meta','profiles','team','suppliers'],tx=>{if(tx.get('meta','initialized'))return;if(tx.list('profiles').length||tx.list('team').length)throw new HostedError('The database already has shop records. Contact the owner before setup.',503);tx.put('profiles','manager',profile);tx.put('team','workspace',{version:1,workers:[{id:'manager',name:profile.name,role:'manager'}],tasks:[],messages:[],seen:{},activity:[]});for(const supplier of Catalog.supplierSeed())tx.put('suppliers',supplier.id,supplier);tx.put('meta','initialized',{id:'initialized',createdAt:now()});});})().catch(err=>{initializing=null;throw err;});return initializing;}
 const remember=(tx,name,type='book')=>{if(name){const result=Catalog.addSupplier(tx.list('suppliers'),{name,productTypes:[type]},randomUUID());tx.put('suppliers',result.supplier.id,result.supplier);}};
 function syncOrderTask(tx,order){const state=tx.get('team','workspace'),next=Custom.syncTask(state,order,now());if(next!==state)tx.put('team','workspace',next);}
 function receiveChain(tx,invoice,allocation,worker){const outcome=Chain.reconcile(invoice,allocation,tx.list('orders'),now(),worker);for(const order of outcome.orders.filter(o=>outcome.changed.includes(o.id))){tx.put('orders',order.id,order);syncOrderTask(tx,order);}tx.put('allocations',invoice.id,outcome.allocation);invoice.linkedOrdersUpdated=outcome.changed.length;invoice.linkedOrderCount=new Set(outcome.allocation.rows.filter(r=>r.orderId).map(r=>r.orderId)).size;tx.put('invoices',invoice.id,invoice);return outcome.allocation;}
 return async function handle(request){try{
 const url=new URL(request.url),path=url.pathname.replace(/^\/\.netlify\/functions\/api(?=\/|$)/,'/api');
 if(!configured())return json({error:'The shop setup is not finished. Please contact the owner.',configured:false},503);
 if(!['GET','HEAD'].includes(request.method)&&request.headers.get('origin')&&request.headers.get('origin')!==url.origin)return json({error:'Request origin not allowed.'},403);
 if(path==='/api/health'){await initialize();return json({status:'ok',configured:true});}
 if(path==='/api/shop/status')return json({signedIn:hasShopAccess(request,env.BOOKSHOP_ACCESS_PASSWORD)});
 if(path==='/api/shop/login'&&request.method==='POST'){await initialize();const input=await request.json(),key=hash('shop:'+String(request.headers.get('x-nf-client-connection-ip')||'shared'));await guardAttempts(store,key);if(!checkShopPassword(input.password,env.BOOKSHOP_ACCESS_PASSWORD)){await failedAttempt(store,key);throw new HostedError('The shop password is incorrect.',401);}return json({signedIn:true},200,{'Set-Cookie':cookie('bookshop_shop',shopToken(env.BOOKSHOP_ACCESS_PASSWORD),28800,request)});}
 if(path==='/api/device/deliveries'){
   return await deliveryReader(request,getStore(),env.BOOKSHOP_ACCESS_PASSWORD);
 }
 if(!hasShopAccess(request,env.BOOKSHOP_ACCESS_PASSWORD))throw new HostedError('Sign in to your shop.',401);
 await initialize();
 if(path==='/api/shop/logout'&&request.method==='POST')return json({signedOut:true},200,{'Set-Cookie':cookie('bookshop_shop','',0,request)});
 let actor=null;
 if(path.startsWith('/api/auth')||path.startsWith('/api/team')||path.startsWith('/api/gmail')||path==='/api/delivery-suggestions'||path.startsWith('/api/textmagic/')||path.startsWith('/api/files')||path.startsWith('/api/uploads'))actor=await identity(request,store);
 if(path==='/api/auth/people'&&request.method==='GET')return json((await store.list('profiles')).map(p=>({id:p.id,name:p.name,pinEnabled:!!p.pinHash})));
 const pinRoute=path.match(/^\/api\/auth\/users\/([a-z0-9_-]+)\/pin$/);if(pinRoute&&request.method==='POST'){if(actor?.role!=='manager')throw new HostedError('Manager access required.',403);const input=await request.json(),existing=need(await store.get('profiles',pinRoute[1])),updated=await withPin(existing,input.pin);await store.transaction(['profiles','sessions'],tx=>{const current=need(tx.get('profiles',existing.id));tx.put('profiles',existing.id,{...current,pinSalt:updated.pinSalt,pinHash:updated.pinHash});for(const session of tx.list('sessions'))if(session.userId===existing.id)tx.delete('sessions',session.id);});return json(publicProfile(updated));}
 if(path==='/api/auth/status')return json({user:actor,needsSetup:false,demo:false,storage:'supabase'});
 if(path==='/api/auth/custom-followups'){
   if(request.method==='GET')return json(await supplierFollowups(store,actor));
   if(request.method==='POST')return json(await dismissFollowup(store,actor,await request.json()));
   throw new HostedError('Method not allowed.',405);
 }
 if(path==='/api/auth/delete-record'&&request.method==='POST')return json(await deleteRecord(store,actor,await request.json()));
 if(path==='/api/auth/login'&&request.method==='POST'){const result=await login(request,await request.json(),store);return json({user:result.user,demo:false},200,{'Set-Cookie':cookie('bookshop_session',result.token,28800,request)});}
 if(path==='/api/auth/logout'&&request.method==='POST'){const token=cookies(request).bookshop_session;if(token)await store.transaction([],tx=>tx.delete('sessions',hash(token)));return json({signedOut:true},200,{'Set-Cookie':cookie('bookshop_session','',0,request)});}
 if(path==='/api/auth/users'){if(actor?.role!=='manager')throw new HostedError('Manager access required.',403);if(request.method==='GET')return json((await store.list('profiles')).map(publicProfile));const input=await request.json();if(!input.id&&input.pin!==undefined)input.id='worker-'+randomUUID().slice(0,8);let profile=await makeProfile(input.pin!==undefined?{...input,password:randomBytes(24).toString('hex')}:input);if(input.pin!==undefined)profile=await withPin(profile,input.pin);await store.transaction(['profiles','team'],tx=>{if(tx.get('profiles',profile.id))throw new HostedError('That username already exists.',409);tx.put('profiles',profile.id,profile);const state=tx.get('team','workspace');state.workers.push({id:profile.id,name:profile.name,role:profile.role});state.version++;tx.put('team','workspace',state);});return json(publicProfile(profile),201);}
 if(path==='/api/state'&&request.method==='GET'){
   const after=Number(url.searchParams.get('since')??-1);
   if(!Number.isSafeInteger(after)||after< -1)throw new HostedError('Invalid update cursor.');
   const changes=await store.changes(after);
   // Deleted suppliers have no row in a delta. Replace the small directory
   // after a revision change, leaving unchanged polls and order deltas lean.
   const suppliersComplete=after<0||changes.revision!==after;
   return json({...changes,suppliersComplete,
     suppliers:after>=0&&suppliersComplete?await store.list('suppliers'):changes.suppliers,
     orders:changes.orders.filter(o=>!o.deleted),
     deletedOrderIds:after<0?[]:changes.orders.filter(o=>o.deleted).map(o=>o.id)});
 }
 if(path==='/api/textmagic/send' && request.method==='POST'){
   if(actor?.role!=='manager')throw new HostedError('Sign in as shop manager to send SMS.',403);
   const username=env.TEXTMAGIC_USERNAME?.trim(), key=env.TEXTMAGIC_API_KEY?.trim();
   if(!username||!key)throw new HostedError('Textmagic is not configured.',503);
   const {orderId,recipient,text,requestId}=await request.json();
   if(typeof orderId!=='string'||!/^[-\w]{1,100}$/.test(orderId)||typeof recipient!=='string'||!/^\+[1-9]\d{7,14}$/.test(recipient)||
      typeof text!=='string'||!text.trim()||text.length>918||typeof requestId!=='string'||!/^[a-f0-9-]{36}$/i.test(requestId))
     throw new HostedError('Check the phone number and enter a message of up to 918 characters.',400);
   const order=await store.get('orders',orderId);
   if(order?.kind!=='Customer')throw new HostedError('Customer order not found.',404);
   const id='sms-'+requestId;
   const fingerprint=hash(JSON.stringify([orderId,recipient,text]));
   const prior=await store.transaction(['meta'],tx=>{
     const existing=tx.get('meta',id);
     if(existing)return existing;
     tx.put('meta',id,{id,fingerprint,at:now(),state:'pending'});
     return null;
   },{meta:[id]});
   if(prior){
     if(prior.fingerprint===fingerprint&&prior.state==='accepted')return json({accepted:true});
     throw new HostedError('This submission was already attempted. Check Textmagic before sending again.',409);
   }
   let result;
   try{
     const response=await textmagicFetcher('https://rest.textmagic.com/api/v2/messages',{
       method:'POST',headers:{'X-TM-Username':username,'X-TM-Key':key,Accept:'application/json'},
       body:new URLSearchParams({phones:recipient.slice(1),text}),redirect:'error',signal:AbortSignal.timeout(12000)
     });
     if(!response.ok)throw new HostedError('Textmagic returned HTTP '+response.status+'. Check your Textmagic account.',502);
     result=await response.json();
     if(!result.id)throw Error();
   }catch(error){
     if(error instanceof HostedError)throw error;
     throw new HostedError('Submission status unknown. Check Textmagic before sending again.',502);
   }
   await store.transaction(['meta'],tx=>{tx.put('meta',id,{id,fingerprint,at:now(),state:'accepted',providerId:String(result.id)});},{meta:[id]});
   return json({accepted:true});
 }
 if(path==='/api/textmagic/check' && request.method==='GET'){
   if(actor?.role!=='manager')throw new HostedError('Manager access required.',403);
   const username=env.TEXTMAGIC_USERNAME?.trim(), key=env.TEXTMAGIC_API_KEY?.trim();
   if(!username||!key)throw new HostedError('Textmagic credentials are not configured.',503);
   const response=await fetch('https://rest.textmagic.com/api/v2/user',{
     headers:{'X-TM-Username':username,'X-TM-Key':key,Accept:'application/json'},
     redirect:'error',signal:AbortSignal.timeout(10000)
   });
   if(!response.ok)throw new HostedError('Textmagic account check failed (HTTP '+response.status+').',502);
   const account=await response.json();
   if(!account.id)throw new HostedError('Textmagic returned no account ID.',502);
   return json({connected:true,check:'account',smsSent:false});
 }
 if(path.startsWith('/api/erply/')){
 const ready=erplyConfiguration(env).configured;if(path==='/api/erply/status'&&request.method==='GET')return json({configured:ready,readOnly:true});if(!ready)throw new HostedError('Erply is not connected on this website. Add the Erply settings in Netlify.',503);erply??=createErplyClient({env,fetcher:erplyFetcher});try{if(path==='/api/erply/check'&&request.method==='POST')return json({...await erply.authenticate(),readOnly:true});if(request.method==='GET'&&['/api/erply/customers','/api/erply/products'].includes(path)){const term=url.searchParams.get('q')||'';if(term.trim().length<3)throw new HostedError('Type at least 3 characters.');return json(path.endsWith('/customers')?await erply.searchCustomers(term):await erply.searchProducts(term,1,url.searchParams.get('field')==='code'));}throw new HostedError('Not found.',404);}catch(error){if(error instanceof ErplyError)throw new HostedError(error.message,502);throw error;}}
 if(path==='/api/order-workers')return json((await store.get('team','workspace')).workers.map(({id,name})=>({id,name})));
 if(path==='/api/uploads'&&request.method==='POST')return json(await startUpload(await request.json(),actor,store),201);
 const completed=path.match(/^\/api\/uploads\/([a-f0-9-]{36})\/complete$/);if(completed&&request.method==='POST')return json(await finishUpload(completed[1],actor,store));
 const fileMatch=path.match(/^\/api\/files\/([a-f0-9-]{36})$/);if(fileMatch&&request.method==='GET'){const file=need(await store.get('files',fileMatch[1]),'File not found.');if(!file.ready||!await canRead(file,actor,store))throw new HostedError('File unavailable.',403);const remote=await store.readFile(file.id);return new Response(remote.body,{headers:{'Content-Type':file.type,'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'",'Cache-Control':'private, no-store','Content-Disposition':(file.type==='application/pdf'?'attachment':'inline')+`; filename="${file.name.replace(/[^a-zA-Z0-9._-]/g,'_')}"`}});}
 if(path.startsWith('/api/gmail')||path==='/api/delivery-suggestions'){
 if(actor?.role!=='manager')throw new HostedError('Manager access required.',403);
 const mailboxes=String(env.GMAIL_MAILBOXES||'info@tiferesjudaica.eu,yossi@tiferesjudaica.eu,books@tiferesjudaica.eu,tiferesjudaica@gmail.com').split(',').map(x=>x.trim()).filter(Boolean);
 if(!gmailConfiguration(env).configured){if(path==='/api/gmail/status')return json({configured:false,accounts:mailboxes.map(email=>({email,connected:false})),automaticSending:false});throw new HostedError('Google app authorization is not configured on this website yet.',503);}
 gmail??=createHostedGmailService({env,mailboxes,store:new HostedGmailStore(store,gmailEncryptionKey(env)),fetcher:gmailFetcher});
 try{
 if(path==='/api/delivery-suggestions'){
   if(request.method!=='GET')throw new HostedError('Read-only endpoint.',405);
   if(!(await gmail.status()).accounts.some(a=>a.email==='tiferesjudaica@gmail.com'&&a.connected))throw new HostedError('Connect tiferesjudaica@gmail.com in the shop mailbox settings.',409);
   const snapshot=await readDeliveryScan(store);
   const scan=snapshot||await currentDeliveryScan(gmail);
   return json(compareDeliveries(scan,await store.list('orders')));
 }
 if(path==='/api/gmail/sync'&&request.method==='POST')return json(await syncSupplierMail({store,gmail}));if(path==='/api/gmail/status'&&request.method==='GET'){const scheduled=env.CONTEXT==='production'&&env.BOOKSHOP_SUPPLIER_MAIL_SCHEDULE==='enabled',last=scheduled?await store.get('meta','supplier-mail-scheduled'):null;return json({...await gmail.status(),scheduled,lastScheduledCheck:last?.checkedAt||null,lastScheduledErrors:last?.errors??null});}
 if(path==='/api/gmail/connect'&&request.method==='GET')return json({url:await gmail.authorizationUrl(url.searchParams.get('email'))});
 if(path==='/api/gmail/callback'&&request.method==='GET'){await gmail.completeAuthorization(Object.fromEntries(url.searchParams));return new Response(null,{status:303,headers:{Location:'/#inbox','Cache-Control':'no-store'}});}
 if(path==='/api/gmail/messages'&&['GET','POST'].includes(request.method)){const search=request.method==='POST'?await request.json():Object.fromEntries(url.searchParams);const email=search.email,result=await gmail.listMessages(email,{query:search.query,pageToken:search.pageToken});const messages=await Promise.all(result.messages.slice(0,5).map(message=>gmail.getMessage(email,message.id,{metadataOnly:true})));return json({...result,messages});}
 if(path==='/api/gmail/message'&&request.method==='GET')return json(await gmail.getMessage(url.searchParams.get('email'),url.searchParams.get('id')));
 if(path==='/api/gmail/invoice-attachment'&&request.method==='GET')return json(await gmail.invoiceAttachment(url.searchParams.get('email'),url.searchParams.get('id'),url.searchParams.get('part')));
 if(path==='/api/gmail/drafts'&&request.method==='POST'){const input=await request.json();return json(await gmail.createReplyDraft(input.email,{messageId:input.messageId,body:input.body}),201);}throw new HostedError('Not found.',404);
 }catch(error){if(error instanceof GmailError)throw new HostedError(error.message,error.status);throw error;}}
 if(path==='/api/team'){if(!actor)throw new HostedError('Sign in to Tasks & Chat.',401);if(request.method==='GET')return json(Team.forActor(await store.get('team','workspace'),actor.id));const input=await request.json();input.actor=actor.id;const allowedFiles=await validateFileReferences(input,'team',input.channel,actor,store);return json(await store.transaction(['team'],tx=>{const before=tx.get('team','workspace'),result=Team.apply(before,input,{id:randomUUID(),at:now(),allowedFiles});if(['task.delete','chat.delete'].includes(input.action))detachDeletedChatFiles(tx,before,result.state);tx.put('team','workspace',result.state);return {workspace:Team.forActor(result.state,actor.id),createdId:result.createdId};}));}
 if(path==='/api/export'&&request.method==='GET'){const snap=await store.snapshot(['orders','invoices','allocations','suppliers']);return json({exportedAt:now(),orders:snap.rows.filter(r=>r.collection==='orders'&&!r.document.deleted).map(r=>r.document),invoices:snap.rows.filter(r=>r.collection==='invoices').map(r=>r.document),invoiceAllocations:snap.rows.filter(r=>r.collection==='allocations').map(r=>r.document),suppliers:snap.rows.filter(r=>r.collection==='suppliers').map(r=>r.document),attachmentNotice:'File references are included. Use the complete backup tool to preserve file contents.'},200,{'Content-Disposition':'attachment; filename="bookshop-orders.json"'});}
 if(request.method==='GET'){
 if(path==='/api/orders')return json((await store.list('orders')).filter(o=>!o.deleted));
 if(path==='/api/invoices')return json(await store.list('invoices'));
 if(path==='/api/invoice-mail-status')return json(tradeMailSummary(await store.get('meta',tradeMailStatusId)));
 if(path==='/api/suppliers')return json(await store.list('suppliers'));
 const a=path.match(/^\/api\/invoice-allocations\/([\w-]+)$/);if(a){const s=await store.snapshot(['orders','invoices','allocations']),list=k=>s.rows.filter(r=>r.collection===k).map(r=>r.document),invoice=need(list('invoices').find(i=>i.id===a[1]));return json(Chain.plan(invoice,list('allocations').find(r=>r.invoiceId===invoice.id),list('orders'),list('allocations')));}
 throw new HostedError('Not found.',404);}
 if(request.method!=='POST')throw new HostedError('Method not allowed.',405);
 const raw=await request.text();if(Buffer.byteLength(raw)>700000)throw new HostedError('Use the secure file upload before saving this record.',413);let input;try{input=JSON.parse(raw);}catch{throw new HostedError('Invalid JSON.');}
 if(path==='/api/suppliers')return json(await store.transaction(['suppliers'],tx=>{const result=Catalog.addSupplier(tx.list('suppliers'),input,randomUUID());tx.put('suppliers',result.supplier.id,result.supplier);return {supplier:result.supplier,created:result.created};}));
 if(path==='/api/invoice-import')throw new HostedError('Read the invoice on this computer or tablet before creating its checklist.',503);
 if(path==='/api/orders' && Object.hasOwn(input,'books'))
   return json(await store.transaction(['orders','suppliers'],tx=>saveBooks(tx,input,null,now(),name=>remember(tx,name))),201);
 if(path==='/api/orders')return json(await store.transaction(['orders','team','suppliers'],tx=>{const order=newOrder(input,tx.list('orders'),randomUUID(),now());tx.put('orders',order.id,order);syncOrderTask(tx,order);remember(tx,order.supplier,order.productType);return order;}),201);
 const orderMatch=path.match(/^\/api\/orders\/([\w-]+)$/);
 if(orderMatch && input.action==='add-books')
   return json(await store.transaction(['orders','suppliers'],tx=>saveBooks(tx,input,orderMatch[1],now(),name=>remember(tx,name))));
 if(orderMatch && input.action==='delete-group')
   return json(await store.transaction(['orders','allocations','invoices','team'],tx=>deleteBookGroup(tx,input,orderMatch[1],now())));
 if(orderMatch && input.action==='delete'){
   const id=orderMatch[1];
   return json(await store.transaction(['orders','allocations','invoices','team'],tx=>{
     const changes=deleteOrder(need(tx.get('orders',id),'Order not found.'),input.version,tx.list('allocations'),tx.list('invoices'),tx.get('team','workspace'),now());
     if (changes) {
       tx.put('orders',id,changes.marker);
       for (const allocation of changes.allocations) tx.put('allocations',allocation.invoiceId,allocation);
       for (const invoice of changes.invoices) tx.put('invoices',invoice.id,invoice);
       if (changes.team) tx.put('team','workspace',changes.team);
     }
     return {deleted:true,id};
   },{orders:[id],team:['workspace']}));
 }
 if(orderMatch)return json(await store.transaction(['orders','team','suppliers'],tx=>{
   const existing=need(tx.get('orders',orderMatch[1]));
   if(existing.deleted)throw new HostedError('Order not found.',404);
   const at=now(),order=updateOrder(existing,input,at);
   if(input.action==='edit')syncBookContacts(tx,existing,order,at);
   tx.put('orders',order.id,order);
   syncOrderTask(tx,order);
   if(order.supplier!==existing.supplier || order.productType!==existing.productType)
     remember(tx,order.supplier,order.productType);
   return order;
 },input.action==='edit'?{}:{orders:[orderMatch[1]]}));
 const allowedFiles=await validateFileReferences(input,'shop',null,actor,store);
 const allocMatch=path.match(/^\/api\/invoice-allocations\/([\w-]+)$/),invoiceMatch=path.match(/^\/api\/invoices\/([\w-]+)$/);
 if(path==='/api/invoices'||invoiceMatch||allocMatch)return json(await store.transaction(['orders','invoices','allocations','team','suppliers'],tx=>{if(allocMatch){const invoice=need(tx.get('invoices',allocMatch[1])),existing=tx.get('allocations',invoice.id)||{invoiceId:invoice.id,version:0,rows:[]};let result=Delivery.saveAllocations(invoice,existing,input);result=Chain.plan(invoice,result,tx.list('orders'),tx.list('allocations'));return receiveChain(tx,invoice,result,input.worker||'Delivery desk');}let invoice,assigned;if(path==='/api/invoices'){invoice=Delivery.create(input,{id:randomUUID(),at:now(),allowedFiles});if(tx.list('invoices').some(i=>sameInvoice(i,invoice)))throw new HostedError('This supplier invoice is already registered.',409);assigned=Chain.plan(invoice,null,tx.list('orders'),tx.list('allocations'));}else{const existing=need(tx.get('invoices',invoiceMatch[1]));assigned=Chain.plan(existing,tx.get('allocations',existing.id),tx.list('orders'),tx.list('allocations'));invoice=Delivery.update(existing,input,now(),allowedFiles);}receiveChain(tx,invoice,assigned,input.worker||'Delivery desk');if(path==='/api/invoices')remember(tx,invoice.supplier);return invoice;}));
 throw new HostedError('Not found.',404);
 }catch(err){return json({error:err instanceof HostedError?err.message:err.message?.includes('Another')?err.message:'Could not save this change. '+(err.message||'Please try again.')},err.status||(/Another|changed|Refresh/.test(err.message||'')?409:400));}};
}
