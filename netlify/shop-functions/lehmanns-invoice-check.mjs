import {configStatus,createHostedGmailService,gmailEncryptionKey,HostedGmailStore} from '../../hosted/gmail.mjs';
import {SupabaseStore} from '../../hosted/store.mjs';
import {scanTradeInvoices} from '../../hosted/lehmanns-invoice-mail.mjs';

// Offset from delivery notices and custom orders. No user needs to keep
// Deliveries open and this worker cannot send mail or finish a check-in.
export const config={schedule:'6,21,36,51 * * * *'};
const defaults='info@tiferesjudaica.eu,yossi@tiferesjudaica.eu,books@tiferesjudaica.eu,tiferesjudaica@gmail.com';

export function createInvoiceCheck({
  env=process.env,fetcher=fetch,
  makeStore=options=>new SupabaseStore(options),
  makeGmail=options=>createHostedGmailService(options),
  run=scanTradeInvoices,
}={}){
  return async function check(){
    if(env.NETLIFY_DEV==='true'||(env.CONTEXT&&env.CONTEXT!=='production'))return new Response(null,{status:204});
    if(!env.SUPABASE_URL||!env.SUPABASE_SERVICE_ROLE_KEY||!configStatus(env).configured)
      return new Response(null,{status:503});
    const deadline=AbortSignal.timeout(25500);
    const bounded=(url,options={})=>fetcher(url,{...options,
      signal:options.signal?AbortSignal.any([deadline,options.signal]):deadline});
    try{
      const store=makeStore({url:env.SUPABASE_URL,key:env.SUPABASE_SERVICE_ROLE_KEY,fetchImpl:bounded});
      if(!await store.get('meta','initialized'))return new Response(null,{status:503});
      const mailboxes=(env.GMAIL_MAILBOXES||defaults).split(',').map(s=>s.toLowerCase().trim()).filter(Boolean);
      const gmail=makeGmail({env,mailboxes,store:new HostedGmailStore(store,gmailEncryptionKey(env)),fetcher:bounded});
      const summary=await run({store,gmail});
      console.info('Lehmanns invoice check',summary);
      return new Response(null,{status:summary.errors?502:204});
    }catch{
      console.error('Lehmanns invoice check could not finish.');
      return new Response(null,{status:503});
    }
  };
}
export default createInvoiceCheck();
