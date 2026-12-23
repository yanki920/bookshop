import {test} from 'node:test';
import assert from 'node:assert/strict';
import {MemoryStore} from './helpers/hosted-store.mjs';
import {readDeliveryScan, saveDeliveryScan} from '../hosted/delivery-scan-cache.mjs';

test('scheduled scans retain the newest result and never create orders or invoices', async () => {
  const store = new MemoryStore();
  const makeScan = offset => ({checkedAt:new Date(Date.now()-offset).toISOString(), deliveries:[], truncated:false});
  const older = makeScan(3600000);
  const recent = makeScan(1000);
  await saveDeliveryScan(store, older);
  assert.equal(await readDeliveryScan(store), null);
  assert.deepEqual(await readDeliveryScan(store, Infinity), older);
  await saveDeliveryScan(store, recent);
  await saveDeliveryScan(store, older);
  assert.deepEqual(await readDeliveryScan(store), recent);
  assert.deepEqual([...store.rows.keys()], ['meta:lehmanns-delivery-scan-v1']);
});
