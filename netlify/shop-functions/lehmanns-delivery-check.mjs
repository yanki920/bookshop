import {configStatus, createHostedGmailService, gmailEncryptionKey, HostedGmailStore} from '../../hosted/gmail.mjs';
import {SupabaseStore} from '../../hosted/store.mjs';
import {deliverySnapshotFromEvents} from '../../hosted/delivery-suggestions.mjs';
import {saveDeliveryScan} from '../../hosted/delivery-scan-cache.mjs';
import {scanLehmannsStatusEvents} from '../../hosted/lehmanns-order-events.mjs';
import {reconcileLehmanns} from '../../hosted/lehmanns-reconcile.mjs';
import {attachArchivedSkus} from '../../hosted/lehmanns-sku-history.mjs';

export const config = {schedule: '*/15 * * * *'};
const checkpointId = 'lehmanns-status-scan-v1';

export async function updateFromLehmannsMail(store, gmail) {
  const previous = await store.get('meta', checkpointId);
  const scan = await scanLehmannsStatusEvents(gmail, previous?.scan);
  scan.skuHistory=previous?.scan?.skuHistory??[];
  let changedOrders = 0;
  // An unseen email may refer to a second purchase of the same title. Only a
  // complete scan can establish that a supplier order matches unambiguously.
  if (!scan.truncated) {
    const enriched=await attachArchivedSkus(gmail,scan.events,await store.list('orders'),scan.skuHistory);
    scan.skuHistory=enriched.cache;
    const result = await reconcileLehmanns(store, enriched.events);
    changedOrders = new Set(result.applied.map(item => item.reference)).size;
    await saveDeliveryScan(store, deliverySnapshotFromEvents({...scan,events:enriched.events}));
  }
  await store.transaction(['meta'], tx => {
    const current = tx.get('meta', checkpointId);
    if ((current?.version || 0) !== (previous?.version || 0)) return;
    tx.put('meta', checkpointId, {id:checkpointId, version:(current?.version || 0) + 1, scan});
  }, {meta:[checkpointId]});
  return {events:scan.events.length, pending:scan.truncated, changedOrders};
}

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
    const counts = await updateFromLehmannsMail(store, gmail);
    console.info('Lehmanns order status check', counts);
    return new Response(null, {status:204});
  } catch {
    console.error('Lehmanns delivery check could not finish.');
    return new Response(null, {status:503});
  }
}
