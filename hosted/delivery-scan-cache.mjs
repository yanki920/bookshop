// This private metadata is never included in shop_changes or order/invoice records.
const id = 'lehmanns-delivery-scan-v1';
const freshness = 15 * 60 * 1000;

export async function readDeliveryScan(store, maxAge = freshness) {
  const record = await store.get('meta', id);
  const scan = record?.scan;
  const age = Date.now() - Date.parse(scan?.checkedAt);
  if (!Array.isArray(scan?.deliveries) || typeof scan.truncated !== 'boolean' ||
      !Number.isFinite(age) || age < 0 || age > maxAge) return null;
  return scan;
}

export async function saveDeliveryScan(store, scan) {
  const stamp = Date.parse(scan.checkedAt);
  if (!Number.isFinite(stamp) || !Array.isArray(scan.deliveries)) throw new Error('Invalid delivery scan.');
  await store.transaction(['meta'], tx => {
    const current = tx.get('meta', id);
    if (current && Date.parse(current.scan.checkedAt) >= stamp) return;
    tx.put('meta', id, {id, scan});
  }, {meta:[id]});
}
