import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {deleteOrder} from '../hosted/delete-order.mjs';
import {HostedError} from '../hosted/store.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const out=process.argv[2]||path.join(root,'.demo');mkdirSync(out,{recursive:true});
const offline=String.raw`
(()=>{
${HostedError.toString()}
${deleteOrder.toString()}
const key='tiferes-standalone-trial-v1';
const ago=d=>new Date(Date.now()-d*86400000).toISOString();
const examples=[['M. Rosenberg','Schottenstein Talmud · Berachos','Lehmanns','ordered',7,'SMS','Paid',1],['D. Cohen','The Illustrated Pirkei Avos','Lehmanns','ordered',4,'WhatsApp','Unpaid',1],['Shop stock','Koren Siddur · Ashkenaz','Friedman','dispatched',3,'None','Unpaid',6],['Y. Weiss','Mishnah Berurah · Complete set','Lehmanns','received',5,'WhatsApp','Deposit',1],['S. Klein','Niflaos Hatorah','Friedman','received',4,'SMS','Paid',1],['A. Friedman','Personalised tefillin bag','Mefoar','new',1,'Email','Deposit',1],['Shop stock','Tehillim · Pocket edition','Sifrei','ordered',9,'None','Unpaid',10],['B. Levy','Chumash with Rashi · Vayikra','','new',0,'SMS','Unpaid',1]];
function seed(){return examples.map(([customer,book,supplier,status,d,channel,payment,quantity],i)=>({id:'sample-'+i,reference:'TF-'+(1041+i),customer,book,supplier,status,channel,payment,quantity,owner:i%2?'David':'Sarah',kind:customer==='Shop stock'?'Stock':'Customer',phone:'',email:'',isbn:'',notes:'Fictional sample order. No real customer details.',location:'',received:status==='received'?quantity:0,damaged:0,createdAt:ago(d+1),orderedAt:status==='new'?null:ago(d),dispatchedAt:['dispatched','received'].includes(status)?ago(Math.max(0,d-2)):null,receivedAt:status==='received'?ago(Math.max(0,d-3)):null,version:1,productType:i===5?'bag':'book',...(i===5?{custom:{bagType:'BMX',styleCode:'DEMO-01',inscription:customer,fontNumber:'1'},phone:'+32 000 000000',neededBy:ago(-7).slice(0,10)}:{}),history:[{at:ago(d+1),text:'Sample order created',by:i%2?'David':'Sarah'}]}));}
let records;
try{const stored=localStorage.getItem(key);records=stored?JSON.parse(stored):seed();if(!Array.isArray(records))throw Error('Invalid trial records.');localStorage.setItem(key,JSON.stringify(records));}
catch(e){document.body.innerHTML='<main><h1>Browser storage is unavailable</h1><p>Open this downloaded HTML file in a regular Chrome or Edge window with local storage enabled. The trial cannot safely save orders in this window.</p></main>';throw e;}
const legacyBag=records.find(o=>o.id==='sample-5'&&!o.productType&&o.version===1&&o.book==='Personalised tefillin bag');if(legacyBag){Object.assign(legacyBag,{productType:'bag',custom:{bagType:'BMX',styleCode:'DEMO-01',inscription:legacyBag.customer,fontNumber:'1'},phone:'+32 000 000000',neededBy:ago(-7).slice(0,10)});localStorage.setItem(key,JSON.stringify(records));}
const fields=['customer','book','owner','quantity','kind','channel','payment','supplier','phone','email','isbn','erplyCode','notes','location','productType','custom','neededBy','neededByJewish','depositAmount'];
const check=o=>{for(const k of ['customer','book','owner'])if(typeof o[k]!=='string'||!o[k].trim())throw Error('Please enter '+k+'.');if(!Number.isInteger(o.quantity)||o.quantity<1||o.quantity>10000)throw Error('Check the quantity.');};
const invoiceKey='tiferes-invoice-trial-v1';
if(!localStorage.getItem(invoiceKey))localStorage.setItem(invoiceKey,JSON.stringify(DeliveryModel.samples()));
const allocationKey='tiferes-delivery-allocations-v1';
if(!localStorage.getItem(allocationKey))localStorage.setItem(allocationKey,JSON.stringify(DeliveryModel.allocationSamples()));
const trialInvoices=JSON.parse(localStorage.getItem(invoiceKey));
if(!trialInvoices.some(o=>o.id==='invoice-label-demo')){trialInvoices.push(DeliveryModel.samples().find(o=>o.id==='invoice-label-demo'));localStorage.setItem(invoiceKey,JSON.stringify(trialInvoices));const a=JSON.parse(localStorage.getItem(allocationKey));a.push(DeliveryModel.allocationSamples().find(a=>a.invoiceId==='invoice-label-demo'));localStorage.setItem(allocationKey,JSON.stringify(a));}
const supplierKey='tiferes-suppliers-v1';if(!localStorage.getItem(supplierKey))localStorage.setItem(supplierKey,JSON.stringify(ShopCatalog.supplierSeed()));
const rememberSupplier=(name,type='book')=>{if(!name)return;const next=ShopCatalog.addSupplier(JSON.parse(localStorage.getItem(supplierKey)),{name,productTypes:[type]},'supplier-'+Date.now()+'-'+Math.random().toString(16).slice(2));localStorage.setItem(supplierKey,JSON.stringify(next.list));};
const teamKey='tiferes-team-trial-v1';
if(!localStorage.getItem(teamKey))localStorage.setItem(teamKey,JSON.stringify(TeamModel.samples()));
const demoUsers=TeamModel.samples().workers.map(w=>({id:w.id,name:w.name,role:w.role,permissions:w.role==='manager'?['orders','deliveries','team']:['team']}));
let trialUser=sessionStorage.getItem('tiferes-demo-session-v1');
const demoIdentity=()=>demoUsers.find(u=>u.id===trialUser)||null;
const nativeFetch=window.fetch;
window.fetch=async(url,options={})=>{
if(!String(url).startsWith('/api/'))return nativeFetch(url,options);
const response=await demoApi(url,options);
response.headers.set('Content-Type','application/json');
return response;
};
async function demoApi(url,options){
if(url==='/api/suppliers'){try{const catalog=JSON.parse(localStorage.getItem(supplierKey));if(!options.method||options.method==='GET')return new Response(JSON.stringify(catalog));const result=ShopCatalog.addSupplier(catalog,JSON.parse(options.body),'supplier-'+Date.now()+'-'+Math.random().toString(16).slice(2));localStorage.setItem(supplierKey,JSON.stringify(result.list));return new Response(JSON.stringify({supplier:result.supplier,created:result.created}),{status:result.created?201:200});}catch(err){return new Response(JSON.stringify({error:err.message}),{status:400});}}
if(url==='/api/order-workers')return new Response(JSON.stringify(JSON.parse(localStorage.getItem(teamKey)).workers.map(w=>({id:w.id,name:w.name}))));
if(String(url).startsWith('/api/auth/')){const route=String(url).split('?')[0];if(route==='/api/auth/status')return new Response(JSON.stringify({user:demoIdentity(),needsSetup:false,demo:true}));if(route==='/api/auth/logout'){trialUser=null;sessionStorage.removeItem('tiferes-demo-session-v1');return new Response(JSON.stringify({signedOut:true}));}if(route==='/api/auth/users'){if(demoIdentity()?.role!=='manager')return new Response(JSON.stringify({error:'Manager access required.'}),{status:403});if(options.method==='POST')return new Response(JSON.stringify({error:'Create real accounts only in the private server version. This trial uses fixed sample logins.'}),{status:503});return new Response(JSON.stringify(demoUsers));}if(route==='/api/auth/login'){const input=JSON.parse(options.body);const user=demoUsers.find(u=>u.id===String(input.id).trim().toLowerCase());if(!user||input.password!==user.id+'-demo-123')return new Response(JSON.stringify({error:'Use one of the sample accounts shown on the trial sign-in screen.'}),{status:401});trialUser=user.id;sessionStorage.setItem('tiferes-demo-session-v1',trialUser);return new Response(JSON.stringify({user,demo:true}));}return new Response(JSON.stringify({error:'Not available in the public trial.'}),{status:400});}
if(String(url).startsWith('/api/team')&&!demoIdentity())return new Response(JSON.stringify({error:'Sign in to Tasks & Chat.'}),{status:401});
if(String(url).startsWith('/api/team')){try{const state=JSON.parse(localStorage.getItem(teamKey));if(!options.method||options.method==='GET'){const actor=trialUser;return new Response(JSON.stringify(TeamModel.forActor(state,actor)));}const input={...JSON.parse(options.body),actor:trialUser},result=TeamModel.apply(state,input,{id:'team-'+Date.now()+'-'+Math.random().toString(16).slice(2),at:new Date().toISOString()});localStorage.setItem(teamKey,JSON.stringify(result.state));return new Response(JSON.stringify({workspace:TeamModel.forActor(result.state,input.actor),createdId:result.createdId}));}catch(e){return new Response(JSON.stringify({error:e.message}),{status:400});}}
if(String(url).startsWith('/api/invoice-allocations/')||String(url).startsWith('/api/invoices')){try{let invoices=JSON.parse(localStorage.getItem(invoiceKey)),assignments=JSON.parse(localStorage.getItem(allocationKey));const savedOrders=JSON.parse(localStorage.getItem(key)),orderRows=savedOrders.filter(o=>!o.deleted);const isAllocation=String(url).startsWith('/api/invoice-allocations/'),id=String(url).split('/').at(-1);let invoice=invoices.find(o=>o.id===id),existing=assignments.find(a=>a.invoiceId===id)||{invoiceId:id,version:0,rows:[]};if(!options.method||options.method==='GET'){if(isAllocation){if(!invoice)throw Error('Invoice not found.');return new Response(JSON.stringify(DeliveryChain.plan(invoice,existing,orderRows,assignments)));}return new Response(JSON.stringify(invoices));}const input=JSON.parse(options.body),at=new Date().toISOString();let allocation;if(isAllocation){if(!invoice)throw Error('Invoice not found.');allocation=DeliveryModel.saveAllocations(invoice,existing,input);allocation=DeliveryChain.plan(invoice,allocation,orderRows,assignments);}else if(url==='/api/invoices'){invoice=DeliveryModel.create(input,{id:'invoice-'+Date.now()+'-'+Math.random().toString(16).slice(2),at});if(invoices.some(o=>o.supplier.toLowerCase()===invoice.supplier.toLowerCase()&&o.number.toLowerCase()===invoice.number.toLowerCase()))throw Error('This supplier invoice is already registered.');allocation=DeliveryChain.plan(invoice,null,orderRows,assignments);}else{if(!invoice)throw Error('Invoice not found.');allocation=DeliveryChain.plan(invoice,existing,orderRows,assignments);invoice=DeliveryModel.update(invoice,input,at);}const outcome=DeliveryChain.reconcile(invoice,allocation,orderRows,at,input.worker||'Delivery desk');let team=JSON.parse(localStorage.getItem(teamKey));for(const order of outcome.orders.filter(o=>outcome.changed.includes(o.id)))team=CustomOrders.syncTask(team,order,at);invoice.linkedOrdersUpdated=outcome.changed.length;invoice.linkedOrderCount=new Set(outcome.allocation.rows.filter(r=>r.orderId).map(r=>r.orderId)).size;invoices=[invoice,...invoices.filter(o=>o.id!==invoice.id)];assignments=[outcome.allocation,...assignments.filter(a=>a.invoiceId!==invoice.id)];localStorage.setItem(invoiceKey,JSON.stringify(invoices));localStorage.setItem(allocationKey,JSON.stringify(assignments));localStorage.setItem(key,JSON.stringify([...outcome.orders,...savedOrders.filter(o=>o.deleted)]));localStorage.setItem(teamKey,JSON.stringify(team));rememberSupplier(invoice.supplier);return new Response(JSON.stringify(isAllocation?outcome.allocation:invoice));}catch(e){return new Response(JSON.stringify({error:e.message}),{status:400});}}
if(String(url).startsWith('/api/gmail/'))return new Response(JSON.stringify({error:'The standalone trial cannot connect mailboxes. Use the privately hosted server app after Google authorisation.'}),{status:503});
try{
// Refresh from storage so two tabs do not silently overwrite each other.
records=JSON.parse(localStorage.getItem(key));
if(!options.method||options.method==='GET')return new Response(JSON.stringify(url==='/api/export'?{exportedAt:new Date().toISOString(),orders:records.filter(o=>!o.deleted),invoices:JSON.parse(localStorage.getItem(invoiceKey)),invoiceAllocations:JSON.parse(localStorage.getItem(allocationKey)),suppliers:JSON.parse(localStorage.getItem(supplierKey))}:records.filter(o=>!o.deleted)),{status:200});
const input=JSON.parse(options.body),at=new Date().toISOString();let result;
if(url==='/api/orders'){
const o=Object.fromEntries(fields.map(k=>[k,input[k]]));Object.assign(o,CustomOrders.normalize(o),CustomOrders.normalizePayment(o));check(o);Object.assign(o,{id:crypto.randomUUID?crypto.randomUUID():'trial-'+Date.now()+'-'+Math.random().toString(16).slice(2),reference:'TF-'+(Math.max(1040,...records.map(x=>Number(x.reference.slice(3))))+1),status:'new',createdAt:at,orderedAt:null,dispatchedAt:null,receivedAt:null,received:0,damaged:0,version:1,history:[{at,text:'Order created in standalone trial',by:o.owner}]});records.unshift(o);result=o;
}else{
const id=String(url).split('/').at(-1),o=records.find(r=>r.id===id);
if(!o || (o.deleted && input.action!=='delete'))return Response.json({error:'Order not found.'},{status:404});
if(input.action==='delete'){
  const allocations=JSON.parse(localStorage.getItem(allocationKey)),invoices=JSON.parse(localStorage.getItem(invoiceKey));
  const team=JSON.parse(localStorage.getItem(teamKey));
  const deletion=deleteOrder(o,input.version,allocations,invoices,team,at);
  if(deletion){
    const byInvoice=new Map(deletion.allocations.map(a=>[a.invoiceId,a])),byId=new Map(deletion.invoices.map(i=>[i.id,i]));
    localStorage.setItem(key,JSON.stringify(records.map(row=>row.id===id?deletion.marker:row)));
    localStorage.setItem(allocationKey,JSON.stringify(allocations.map(a=>byInvoice.get(a.invoiceId)||a)));
    localStorage.setItem(invoiceKey,JSON.stringify(invoices.map(i=>byId.get(i.id)||i)));
    if(deletion.team)localStorage.setItem(teamKey,JSON.stringify(deletion.team));
  }
  return Response.json({deleted:true,id});
}
if(input.version!==o.version)return Response.json({error:'Another tab updated this order. Reload and try again.'},{status:409});
let text='';
switch(input.action){
case 'edit':{const previous=structuredClone(o);if(!('erplyCode' in input) && (('book' in input && o.book!==input.book)||('isbn' in input && o.isbn!==input.isbn)))delete o.erplyCode;for(const k of fields)if(k in input)o[k]=input[k];Object.assign(o,CustomOrders.normalize(o),CustomOrders.normalizePayment(o));check(o);if(o.quantity<o.received+o.damaged)throw Error('Quantity cannot be lower than goods checked in.');text=CustomOrders.editHistoryText(previous,o,fields);break;}
case 'status':text=CustomOrders.changeStatus(o,input.status,input.worker,at);break;
case 'price':text=CustomOrders.setPrice(o,input.customerPrice);break;
case 'order':if(o.status!=='new'||!input.supplier)throw Error('Choose a supplier for this new order.');o.supplier=input.supplier;o.status='ordered';o.orderedAt=at;text='Order placement recorded with '+o.supplier+' (no email sent)';break;
case 'supplier-confirmed':case 'supplier-ready':text=CustomOrders.progress(o,input.action,at);break;
case 'dispatch':if(o.status!=='ordered')throw Error('Place the order first.');o.status='dispatched';o.dispatchedAt=at;text=o.supplier==='Friedman'?'Invoice recorded manually · dispatched':'Dispatch recorded manually';break;
case 'receive':{if(!['ordered','dispatched','partial','received'].includes(o.status))throw Error('This order cannot be checked in.');const good=Number(input.received),bad=Number(input.damaged);if(!Number.isInteger(good)||!Number.isInteger(bad)||good<o.received||bad<0||good+bad>o.quantity)throw Error('Check received and damaged quantities.');o.received=good;o.damaged=bad;o.location=String(input.location||'');o.status=good===o.quantity?'received':'partial';if(good&&!o.receivedAt)o.receivedAt=at;text='Delivery checked: '+good+' good, '+bad+' damaged, '+(o.quantity-good-bad)+' outstanding';break;}
case 'notify':if(o.status!=='received'||o.kind!=='Customer')throw Error('Receive the full customer order first.');o.status='notified';text='Sample '+o.channel+' notification recorded — no message sent';break;
case 'collect':if(!['received','notified'].includes(o.status))throw Error('Receive the full order first.');if(o.kind==='Customer'&&o.productType!=='plate'&&o.payment!=='Paid')throw Error('Mark the order paid before collection.');o.status='collected';text=o.kind==='Stock'?'Stock shelved':'Customer collected order';break;
case 'note':if(!String(input.note||'').trim())throw Error('Enter a note.');text=String(input.note).slice(0,4000);break;
default:throw Error('Unknown action.');
}
o.version++;o.history.push({at,text,by:input.action==='status'?o.manualStatus.by:o.owner});result=o;
}
const next=CustomOrders.syncTask(JSON.parse(localStorage.getItem(teamKey)),result,at);rememberSupplier(result.supplier,result.productType||'book');localStorage.setItem(teamKey,JSON.stringify(next));localStorage.setItem(key,JSON.stringify(records));return new Response(JSON.stringify(result),{status:url==='/api/orders'?201:200});
}catch(e){return new Response(JSON.stringify({error:e.message}),{status:e.status||400});}
};
window.downloadTrialExport=()=>{const blob=new Blob([JSON.stringify({exportedAt:new Date().toISOString(),orders:JSON.parse(localStorage.getItem(key)).filter(o=>!o.deleted),invoices:JSON.parse(localStorage.getItem(invoiceKey)),invoiceAllocations:JSON.parse(localStorage.getItem(allocationKey)),suppliers:JSON.parse(localStorage.getItem(supplierKey))},null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='tiferes-trial-orders.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);};
document.addEventListener('click',e=>{if(e.target.closest('a[href="/api/export"]')){e.preventDefault();downloadTrialExport();}});
})();`;
let html=readFileSync(path.join(root,'index.html'),'utf8');
const teamModel=readFileSync(path.join(root,'team-model.js'),'utf8');
const authUI=readFileSync(path.join(root,'auth-ui.js'),'utf8');
const teamUI=readFileSync(path.join(root,'team-ui.js'),'utf8');
const model=readFileSync(path.join(root,'delivery-model.js'),'utf8');
const catalog=readFileSync(path.join(root,'shop-catalog.js'),'utf8')+'\n'+readFileSync(path.join(root,'catalog-ui.js'),'utf8');
const custom=readFileSync(path.join(root,'custom-orders.js'),'utf8')+'\n'+readFileSync(path.join(root,'supplier-excel.js'),'utf8')+'\n'+readFileSync(path.join(root,'custom-ui.js'),'utf8');
const invoiceAssets=readFileSync(path.join(root,'vendor/pdf.browser.js'),'utf8')+'\n'+readFileSync(path.join(root,'vendor/pdf.worker.browser.js'),'utf8')+'\nglobalThis.pdfjsWorker=InvoicePDFWorker;';
const invoiceReader=readFileSync(path.join(root,'invoice-import.js'),'utf8')+'\n'+readFileSync(path.join(root,'invoice-upload.js'),'utf8');
const css=readFileSync(path.join(root,'styles.css'),'utf8');
let app=readFileSync(path.join(root,'app.js'),'utf8');
app=app.replaceAll("location.assign('/api/export')","downloadTrialExport()").replaceAll('Saved to this workspace','Saved in this browser only');
html=html.replace('<link rel="stylesheet" href="/styles.css">','<style>'+css+'</style>').replace('<script defer src="/app.js"></script>','').replace('<script defer src="/delivery-model.js"></script>','').replace('<script defer src="/team-model.js"></script>','').replace('<script defer src="/team-ui.js"></script>','').replace('<script defer src="/auth-ui.js"></script>','');
html=html.replace('Local workspace saved','Saved in this browser').replace('First version · sample workspace','Standalone trial · sample data').replace('Saved to this workspace','Saved in this browser only').replace('Try the full order journey with sample records. Gmail, Erply and message sending are not connected.','Standalone trial: sample orders save in this browser only, not across devices. No accounts are connected and no messages are sent.').replace('This version saves orders in a local shared database. Live service connections are the next implementation step.','This downloaded trial saves orders only in this browser on this computer. It does not connect to the shared database, Erply, Gmail or messaging accounts. Use sample data only. Clearing browser storage removes trial changes.');
html=html.replace('href="/" aria-label="Tiferes home"','href="#" aria-label="Tiferes home"');
for(const name of ['delivery-chain','custom-orders','supplier-excel','custom-ui','invoice-import','invoice-upload','shop-catalog','catalog-ui'])html=html.replace('<script defer src="/'+name+'.js"></script>','');
html=html.replace('</body>',()=>'<script>'+model+'\n'+teamModel+'\n'+invoiceAssets.replaceAll('</script','<\\/script')+'\n'+invoiceReader+'\n'+catalog+'\n'+custom+'\n'+readFileSync(path.join(root,'delivery-chain.js'),'utf8')+'\n'+offline+'\n'+authUI+'\n'+teamUI+'\n'+app.replaceAll('</script','<\\/script')+'</script></body>');
writeFileSync(path.join(out,'Tiferes-Trial.html'),html);
writeFileSync(path.join(out,'START-HERE.txt'),'TIFERES BOOKSHOP — INTERACTIVE TRIAL\n\nDouble-click Tiferes-Trial.html and open it in Chrome or Edge. No installation, account or internet connection is needed.\n\nTry: New order -> Create order -> Place order -> Record dispatch -> Check in delivery -> Try notification.\n\nThis is a standalone trial, not the live shop system. Use fictional details only. Records save in this browser on this computer, not across devices. Do not use private/incognito mode. Clearing browser storage removes trial changes. Export saves a JSON copy; importing it is not implemented. Notifications are simulations: no messages are sent. Your original website and Firebase data are untouched.\n');
console.log('Created interactive trial in '+out);
