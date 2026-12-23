import {configStatus, createHostedGmailService, gmailEncryptionKey, HostedGmailStore} from '../../hosted/gmail.mjs';
import {SupabaseStore} from '../../hosted/store.mjs';
import {scanDeliveries} from '../../hosted/delivery-suggestions.mjs';
import {readDeliveryScan, saveDeliveryScan} from '../../hosted/delivery-scan-cache.mjs';

export const config = {schedule: '*/15 * * * *'};

// Netlify schedules this only on the published site. Keep development and preview
// invocations away from the production mailbox and database.
export default async function check() {
  const env = process.env;
  if (env.CONTEXT && env.CONTEXT !== 'production') return new Response(null, {status:204});
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !configStatus(env).configured)
    return new Response(null, {status:503});
  const signal = AbortSignal.timeout(25000);
  const fetcher = (url, options = {}) => fetch(url, {...options, signal:options.signal ? AbortSignal.any([options.signal, signal]) : signal});
  try {
    const store = new SupabaseStore({url:env.SUPABASE_URL, key:env.SUPABASE_SERVICE_ROLE_KEY, fetchImpl:fetcher});
    const mailbox = 'tiferesjudaica@gmail.com';
    const configured = (env.GMAIL_MAILBOXES || mailbox).toLowerCase().split(',').map(s => s.trim());
    if (!configured.includes(mailbox)) return new Response(null, {status:204});
    const gmailStore = new HostedGmailStore(store, gmailEncryptionKey(env));
    if (!await gmailStore.has(mailbox)) return new Response(null, {status:204});
    const gmail = createHostedGmailService({env, mailboxes:[mailbox], store:gmailStore, fetcher});
    const previous = await readDeliveryScan(store, Infinity);
    const scan = await scanDeliveries(gmail, previous);
    await saveDeliveryScan(store, scan);
    console.info('Lehmanns delivery check complete', {deliveries:scan.deliveries.length, truncated:scan.truncated});
    return new Response(null, {status:204});
  } catch {
    console.error('Lehmanns delivery check could not finish.');
    return new Response(null, {status:503});
  }
}
