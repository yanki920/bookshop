import test from 'node:test';
import assert from 'node:assert/strict';
import {config,createInvoiceCheck} from '../netlify/shop-functions/lehmanns-invoice-check.mjs';
import {MemoryStore} from './helpers/hosted-store.mjs';
import {scanTradeInvoices} from '../hosted/lehmanns-invoice-mail.mjs';
import {tradeMailStatusId,tradeMailSummary} from '../hosted/trade-invoice-key.mjs';

const env={SUPABASE_URL:'https://test.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test',
  GMAIL_CLIENT_ID:'fixture',GMAIL_CLIENT_SECRET:'test',GMAIL_REDIRECT_URI:'https://example.invalid/callback'};

test('production invoice schedule runs without an interactive login and checks all four configured accounts',async t=>{
  t.mock.method(console,'info',()=>{});
  assert.equal(config.schedule,'6,21,36,51 * * * *');
  const store=new MemoryStore();
  let runs=0;
  const schedule=options=>createInvoiceCheck({env:{...env,...options},makeStore:()=>store,
    run:async({gmail})=>{
      runs++;
      const {accounts}=await gmail.status();
      assert.deepEqual(accounts.map(({email})=>email.split('@')[0]),['info','yossi','books','tiferesjudaica']);
      return {errors:0};
    }
  })();
  assert.equal((await schedule({CONTEXT:'production'})).status,503);
  await store.transaction([],tx=>tx.put('meta','initialized',{id:'initialized'}));
  for(const context of [{CONTEXT:'deploy-preview'},{CONTEXT:'branch-deploy'},{NETLIFY_DEV:'true'}]){
    assert.equal((await schedule(context)).status,204);
  }
  assert.equal(runs,0);
  assert.equal((await schedule({CONTEXT:'production'})).status,204);
  assert.equal(runs,1);
});

test('an initial partial check stays read-only and can recover without losing an invoice',async()=>{
  const store=new MemoryStore();
  let fail=true,offline=false;
  const boxes=['a','b','c','d'];
  const gmail={status:async()=>({accounts:boxes.map(email=>({email,connected:!offline||email!=='d'}))}),
    openStatusMailbox:async email=>({list:async()=>{
      if(fail&&email==='d')throw Error('temporary');
      return {ids:[]};
    }})};
  const now=Date.now();
  const run=i=>scanTradeInvoices({store,gmail,now:now+i*900000});
  assert.equal((await run(0)).errors,1);
  assert.equal((await store.get('meta',tradeMailStatusId)).verifiedAt,null);
  fail=false;offline=true;
  assert.equal((await run(1)).connected,3);
  assert.equal((await store.get('meta',tradeMailStatusId)).verifiedAt,null);
  offline=false;
  assert.equal((await run(2)).readOnly,true);
  assert.equal((await run(3)).readOnly,false);
  const before=store.revision;
  assert.equal((await scanTradeInvoices({store,gmail,now:now+4*900000,readOnly:true})).readOnly,true);
  assert.equal(store.revision,before);
  assert.equal('seen' in tradeMailSummary(await store.get('meta',tradeMailStatusId)),false);
  assert.deepEqual(await store.list('orders'),[]);
});
