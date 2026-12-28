import {configStatus,createHostedGmailService,gmailEncryptionKey,HostedGmailStore} from '../../hosted/gmail.mjs';
import {SupabaseStore} from '../../hosted/store.mjs';
import {syncCustomMail,customMailStatusId} from '../../hosted/custom-mail-scan.mjs';

// Stagger this check so it doesn't compete with the regular supplier scan
// or the book shipment check. Netlify schedules published functions only.
export const config={schedule:'1,4,7,10,13,16,19,22,25,28,31,34,37,40,43,46,49,52,55,58 * * * *'};
const defaults='info@tiferesjudaica.eu,yossi@tiferesjudaica.eu,books@tiferesjudaica.eu,tiferesjudaica@gmail.com';

export function createCustomSupplierCheck({
  env=process.env,fetcher=fetch,now=Date.now,
  makeStore=options=>new SupabaseStore(options),
  makeGmail=options=>createHostedGmailService(options),
  run=syncCustomMail,
}={}){
  return async function check(){
    if(env.NETLIFY_DEV==='true'||(env.CONTEXT&&env.CONTEXT!=='production'))
      return new Response(null,{status:204});
    if(!env.SUPABASE_URL||!env.SUPABASE_SERVICE_ROLE_KEY||!configStatus(env).configured)
      return new Response(null,{status:503});
    const deadline=AbortSignal.timeout(25000);
    const bounded=(url,options={})=>fetcher(url,{...options,
      signal:options.signal?AbortSignal.any([options.signal,deadline]):deadline});
    try{
      const store=makeStore({url:env.SUPABASE_URL,key:env.SUPABASE_SERVICE_ROLE_KEY,fetchImpl:bounded});
      if(!await store.get('meta','initialized'))return new Response(null,{status:503});
      // The normal interval is 15 minutes. Only resume sooner if an earlier
      // scan ran out of time or a mailbox needs a retry.
      const previous=await store.get('meta',customMailStatusId);
      if(previous?.lastSuccessAt&&!previous.pending&&!previous.errors&&now()-Date.parse(previous.lastSuccessAt)<14*60000)
        return new Response(null,{status:204});
      const mailboxes=(env.GMAIL_MAILBOXES||defaults).split(',').map(s=>s.toLowerCase().trim()).filter(Boolean);
      const cache=new HostedGmailStore(store,gmailEncryptionKey(env));
      const gmail=makeGmail({env,mailboxes,store:cache,fetcher:bounded});
      const {mailboxes:connected,errors,pending,events,updated,review}=await run({store,cache,gmail,now:now()});
      console.info('Custom supplier email check',{connected,errors,pending,events,updated,review});
      return new Response(null,{status:errors?502:204});
    }catch{
      console.error('Custom supplier email check could not finish.');
      return new Response(null,{status:503});
    }
  };
}
export default createCustomSupplierCheck();
