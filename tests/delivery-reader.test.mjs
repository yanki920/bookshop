import test from 'node:test';
import assert from 'node:assert/strict';
import {createHostedApp} from '../hosted/app.mjs';
import {hash, shopToken} from '../hosted/auth.mjs';

const origin = 'https://bookshop.test';
const path = '/api/device/deliveries';
const env = {SUPABASE_URL:'https://unit.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture',
  BOOKSHOP_ACCESS_PASSWORD:'test-shop-password', BOOKSHOP_OWNER_PASSWORD:'test-owner-password'};
const ownerToken = 'a'.repeat(64);
const shopCookie = 'bookshop_shop=' + shopToken(env.BOOKSHOP_ACCESS_PASSWORD);
const ownerCookie = shopCookie + '; bookshop_session=' + ownerToken;

function fixture() {
  const records = {
    sessions:{[hash(ownerToken)]:{userId:'manager',expires:Date.now() + 60000}},
    profiles:{manager:{id:'manager',role:'manager'}},
    invoices:{a:{number:'INV-A',supplier:'Books',status:'awaiting',lines:[{title:'A & B',quantity:2,notes:'private-note'}]}},
    orders:{a:{kind:'Customer',reference:'TF-1',book:'A & B',supplier:'Books',status:'new',customer:'private-name'},
      b:{kind:'Stock',reference:'stock-order'},c:{kind:'Customer',productType:'bag',reference:'bag-order'}},
  };
  const store = {
    async get(k,id) {return records[k]?.[id];},
    async list(k) {return Object.values(records[k]);},
    async transaction(collections, apply) {
      assert.deepEqual(collections,['sessions']);
      return apply({put(k,id,data){records[k][id]=data;},delete(k,id){delete records[k][id];}});
    },
  };
  const handle = createHostedApp({env,store});
  const call = (pathname, cookie='', method='GET', requestOrigin=origin) => handle(new Request(origin + pathname, {
    method, headers: {Cookie:cookie, ...(requestOrigin ? {Origin:requestOrigin} : {})},
  }));
  return {records,call};
}

test('only a manager can register this browser with a same-origin POST', async () => {
  const {call,records} = fixture();
  for (const cookie of ['',shopCookie]) assert.equal((await call(path+'?action=enable',cookie,'POST')).status,403);
  for (const from of ['', 'https://elsewhere.test']) assert.equal((await call(path+'?action=enable',ownerCookie,'POST',from)).status,403);
  const preview=await call(path+'?action=enable',ownerCookie);
  assert.match(await preview.text(),/Geef deze browser leestoegang/);
  assert.equal(preview.headers.get('Set-Cookie'),null);
  assert.equal(records.sessions['delivery-reader-device'],undefined);
});

test('device can only read the projected delivery data and cannot enroll another browser', async () => {
  const {call,records} = fixture();
  const registered = await call(path+'?action=enable',ownerCookie,'POST');
  assert.equal(registered.status,303);
  const setCookie = registered.headers.get('Set-Cookie');
  for(const flag of ['HttpOnly','Secure','SameSite=Strict','Max-Age=2592000','Path='+path]) assert.ok(setCookie.includes(flag));
  const cookie = setCookie.split(';')[0];
  const token = cookie.split('=')[1];
  const report = await call(path,cookie);
  const body = await report.text();
  assert.equal(report.status,200);
  assert.match(report.headers.get('Cache-Control'),/no-store/);
  assert.match(body,/TF-1/);
  assert.match(body,/INV-A/);
  assert.match(body,/A &amp; B/);
  assert.doesNotMatch(body,/private-name|private-note|stock-order|bag-order|<form/);
  assert.ok(!body.includes(token));
  assert.ok(!JSON.stringify(records.sessions).includes(token));
  assert.equal((await call('/api/invoices',cookie)).status,401);
  assert.equal((await call('/api/orders',cookie,'POST')).status,401);
  assert.equal((await call(path+'?action=enable',cookie,'POST')).status,403);
  assert.equal((await call(path+'?action=revoke',cookie,'POST')).status,403);
});

test('replacing, expiring and revoking access disable the corresponding cookie',async () => {
  const {call,records} = fixture();
  const enable = async () => (await call(path+'?action=enable',ownerCookie,'POST')).headers.get('Set-Cookie').split(';')[0];
  const prior = await enable();
  const current = await enable();
  assert.equal((await call(path,prior)).status,403);
  records.sessions['delivery-reader-device'].expires=Date.now()-1;
  assert.equal((await call(path,current)).status,403);
  const next=await enable();
  assert.equal((await call(path+'?action=revoke',ownerCookie,'POST')).status,303);
  assert.equal((await call(path,next)).status,403);
});
