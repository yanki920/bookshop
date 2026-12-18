import {createHostedGmailService,HostedGmailStore,gmailEncryptionKey,configStatus} from '../../hosted/gmail.mjs';
import {syncSupplierMail} from '../../hosted/mail-sync.mjs';
import {SupabaseStore} from '../../hosted/store.mjs';

export const config={schedule:'*/15 * * * *'};
export function createScheduledSupplierCheck({
 env=process.env,fetcher=fetch,now=()=>Date.now(),makeStore=options=>new SupabaseStore(options),
 makeGmail=options=>createHostedGmailService(options),run=syncSupplierMail
}={}){
 return async function(){
  if(env.CONTEXT!=='production'||env.BOOKSHOP_SUPPLIER_MAIL_SCHEDULE!=='enabled')return new Response(null,{status:204});
  if(!env.SUPABASE_URL||!env.SUPABASE_SERVICE_ROLE_KEY||!configStatus(env).configured)return new Response(null,{status:503});
  try{
   const deadline=AbortSignal.timeout(23000);
   const bounded=(url,options={})=>fetcher(url,{...options,signal:options.signal?AbortSignal.any([options.signal,deadline]):deadline});
   const store=makeStore({url:env.SUPABASE_URL,key:env.SUPABASE_SERVICE_ROLE_KEY,fetchImpl:bounded});
   // Never seed or migrate a production database from a scheduled invocation.
   if(!await store.get('meta','initialized'))return new Response(null,{status:503});
   const mailboxes=String(env.GMAIL_MAILBOXES||'info@tiferesjudaica.eu,yossi@tiferesjudaica.eu,books@tiferesjudaica.eu,tiferesjudaica@gmail.com').split(',').map(x=>x.trim()).filter(Boolean);
   const gmail=makeGmail({env,mailboxes,store:new HostedGmailStore(store,gmailEncryptionKey(env)),fetcher:bounded});
   const stamp=now();
   const report=await run({store,gmail,slot:Math.floor(stamp/900000),at:new Date(stamp).toISOString()});
   const id='supplier-mail-scheduled';
   await store.transaction([],tx=>tx.put('meta',id,{id,checkedAt:new Date(stamp).toISOString(),errors:report.errors.length,mailboxes:report.mailboxes}));
   // Operational metrics only: no subjects, mailbox names or message snippets in logs.
   console.info('Supplier mail check',JSON.stringify({mailboxes:report.mailboxes,emails:report.emails,updated:report.updated,review:report.review,errors:report.errors.length}));
   return new Response(null,{status:report.errors.length?502:204});
  }catch{return new Response(null,{status:503});}
 };
}
export default createScheduledSupplierCheck();
