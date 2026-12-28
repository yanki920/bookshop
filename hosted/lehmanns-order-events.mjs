import {LEHMANNS_DELIVERY_SENDER, parseLehmannsEvent} from './lehmanns-delivery-parser.mjs';

const mailbox = 'tiferesjudaica@gmail.com';
const windowSeconds = 14 * 24 * 60 * 60;
const bodyBudget = 40;
const concurrency = 5;

function verifiedPortal(header) {
  if (typeof header !== 'string') return false;
  const [receiver,...results] = header.toLowerCase().replace(/\([^()]*\)/g,' ').split(';').map(s=>s.trim());
  return receiver === 'mx.google.com' &&
    results.some(r=>/^dkim=pass\b/.test(r) && /(?:^|\s)header\.i=@(?:[a-z0-9-]+\.)*t\.shopifyemail\.com(?:\s|$)/.test(r)) &&
    results.some(r=>/^dmarc=pass\b/.test(r) && /(?:^|\s)header\.from=(?:t\.)?shopifyemail\.com(?:\s|$)/.test(r));
}

// A fixed window and saved Gmail page token keep a busy inbox from continually
// pushing older messages out of each run's body budget. Only metadata and the
// parsed supplier lines are persisted by the caller.
export async function scanLehmannsStatusEvents(gmail, previousScan=null) {
  if (previousScan?.itemCodeVersion!==1) previousScan=null;
  // Reconsider once the messages rejected before "was delivered today"
  // was supported. Keep the parsed notices and their immutable Gmail IDs.
  if (previousScan && !previousScan.deliveryWording) previousScan={...previousScan,ignoredIds:[]};
  const now = Date.now(), before = Math.floor(now / 1000) + 1;
  const signal = AbortSignal.timeout(12_000);
  const source = await gmail.openStatusMailbox(mailbox, signal);
  const resume = previousScan?.truncated && previousScan.sweep?.before > before - windowSeconds;
  const sweep = resume ? {...previousScan.sweep} : {after:before-windowSeconds,before,listedIds:[],nextPageToken:null,listedAll:false};
  const ids = new Set(sweep.listedIds);
  const query = 'after:'+sweep.after+' before:'+sweep.before+' from:'+LEHMANNS_DELIVERY_SENDER;
  if (!sweep.listedAll) {
    const page = await source.list(query,sweep.nextPageToken);
    for (const id of page.ids) ids.add(id);
    sweep.nextPageToken = page.nextPageToken;
    sweep.listedAll = !page.nextPageToken;
  }
  const events = new Map((previousScan?.events ?? []).map(e=>[e.messageId,e]));
  const ignored = new Set(previousScan?.ignoredIds ?? []);
  const pending = [...ids].filter(id=>!events.has(id) && !ignored.has(id));
  const batch = pending.slice(0,bodyBudget);
  let read = 0;
  for (let i=0; i<batch.length && !signal.aborted; i+=concurrency) {
    const group = batch.slice(i,i+concurrency);
    const rows = await Promise.allSettled(group.map(id=>source.message(id)));
    let transient;
    for (const [index,row] of rows.entries()) {
      const id = group[index];
      if (row.status==='rejected') {
        if (row.reason?.status===404) {ignored.add(id); read++; continue;}
        if (row.reason?.status===401 || row.reason?.status===403) throw row.reason;
        transient = row.reason;
        continue;
      }
      const m = row.value;
      const event = verifiedPortal(m.authenticationResults) && parseLehmannsEvent(m);
      if (event && Number.isFinite(m.receivedAt) && m.receivedAt > 0) events.set(id,{...event,messageId:id,receivedAt:m.receivedAt});
      else ignored.add(id);
      read++;
    }
    if (transient) {
      if (!read) throw transient;
      break;
    }
  }
  const truncated = !sweep.listedAll || read < pending.length;
  if (sweep.listedAll) {
    for (const id of events.keys()) if (!ids.has(id)) events.delete(id);
    for (const id of ignored) if (!ids.has(id)) ignored.delete(id);
  }
  return {itemCodeVersion:1,deliveryWording:1,events:[...events.values()],ignoredIds:[...ignored],checkedAt:new Date(now).toISOString(),truncated,
    ...(truncated ? {sweep:{...sweep,listedIds:[...ids]}} : {})};
}
