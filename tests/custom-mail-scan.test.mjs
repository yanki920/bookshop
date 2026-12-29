import test from 'node:test';
import assert from 'node:assert/strict';
import {MemoryStore} from './helpers/hosted-store.mjs';
import {createHostedGmailService,gmailEncryptionKey,HostedGmailStore} from '../hosted/gmail.mjs';
import {verifiedCustomMessage,scanCustomMailbox,syncCustomMail,customMailStatusId} from '../hosted/custom-mail-scan.mjs';
import {supplierFollowups} from '../hosted/custom-queue.mjs';
import {createCustomSupplierCheck} from '../netlify/shop-functions/custom-supplier-check.mjs';

const env={
  GMAIL_CLIENT_ID:'fixture',GMAIL_CLIENT_SECRET:'test-only',GMAIL_REDIRECT_URI:'https://shop.example.test/callback',
  SUPABASE_URL:'https://testing.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-only'
};
const mailbox='shop@example.invalid',mailboxB='staff@example.invalid';
const now=Date.UTC(2026,11,28,12);
const fego='fs@fego.be',bag='orders@mefoarjudaica.com',plate='chaimbs@gmail.com';
const tenantAuth='mx.google.com; dkim=pass header.i=@fego-be.20260707.gappssmtp.com header.s=20260707; '+
  'arc=pass (i=1); spf=pass (google.com: designates permitted sender) smtp.mailfrom=fs@fego.be; dara=pass header.i=@gmail.com';
const sample={id:'fixture1',threadId:'thread1',labelIds:['INBOX'],from:'Stamps <'+fego+'>',to:mailbox,
  receivedAt:now-1000,authenticationResults:tenantAuth,subject:'TF-9001',text:'De proefdruk in bijlage.'};

test('exact verified sender or actual Sent only, including FEGO Workspace DKIM plus exact SPF',()=>{
  const check=patch=>verifiedCustomMessage({...sample,...patch},mailbox);
  const stamp=check({});
  assert.equal(stamp.direction,'received');
  assert.equal(stamp.productType,'stamp');
  assert.equal(stamp.supplierEmail,fego);
  for(const authenticationResults of [
    '',tenantAuth.replace('mx.google.com','mx.example.test'),tenantAuth.replace('fs@','someone@'),
    tenantAuth.replace('dkim=pass','dkim=fail'),tenantAuth.replace('spf=pass','spf=fail'),
    tenantAuth.replace('fego-be.','another.'),tenantAuth+'; dmarc=fail header.from=fego.be',
    'mx.google.com; dkim=pass header.i=@fakefego.be; spf=pass smtp.mailfrom=fs@fego.be',
  ])assert.equal(check({authenticationResults}),null);
  assert.equal(check({from:'fs@fego.be <impostor@example.invalid>'}),null);
  for(const label of ['DRAFT','SPAM','TRASH','SENT'])assert.equal(check({labelIds:[label]}),null);
  const sent={from:mailbox,to:'Plates <'+plate+'>',labelIds:['SENT'],authenticationResults:''};
  assert.equal(check(sent).productType,'plate');
  assert.equal(check(sent).direction,'sent');
  assert.equal(check({...sent,labelIds:['DRAFT','SENT']}),null);
  assert.equal(check({...sent,from:'outsider@example.invalid'}),null);
  assert.equal(check({...sent,to:'wrong@example.invalid'}),null);
  assert.equal(check({...sent,to:plate+', '+fego}),null);
  assert.equal(check({...sent,labelIds:['INBOX']}),null);
  assert.equal(check({from:bag,authenticationResults:'mx.google.com; dmarc=pass (p=none) header.from=mefoarjudaica.com'}).productType,'bag');
  assert.equal(check({from:bag,authenticationResults:'mx.google.com; dkim=pass header.d=mail.mefoarjudaica.com'}).productType,'bag');
});

test('HTML preserves actual supplier text but excludes Gmail and Outlook reply history, scripts and style',()=>{
  for(const quoted of ['<blockquote>', '<div class="gmail_quote">', '<div id="divRplyFwdMsg">', '<div class="yahoo_quoted">']){
    const html='<head>Ignore</head><style>hidden</style><script>ignored()</script><p>Proof&nbsp;&amp; review.</p>'+
      '<div>Reference &#35;7</div>'+quoted+'Your order is ready for collection.';
    const m=verifiedCustomMessage({...sample,text:'',html},mailbox);
    assert.equal(m.text,'Proof & review.\n\nReference #7');
    assert.ok(!m.text.includes('ready'));
  }
});

test('Gmail reader limits searches to custom suppliers, keeps attachment names only, replays encrypted observations in order',async()=>{
  const store=new MemoryStore(),cache=new HostedGmailStore(store,gmailEncryptionKey(env));
  await cache.set(mailbox,{accessToken:'fixture',expires:Date.now()+3600000});
  const calls=[],events=[],queues=[];
  const raw=(id,sent)=>({
    id,threadId:'thread1',internalDate:String(now-(sent?120000:1000)),labelIds:[sent?'SENT':'INBOX'],
    payload:{headers:[
      {name:'From',value:sent?mailbox:fego},
      {name:'To',value:sent?fego:mailbox},
      {name:'Subject',value:'TF-9001'},
      {name:'Message-ID',value:'<'+id+'@example.invalid>'},
      {name:'Authentication-Results',value:tenantAuth},
    ],parts:[
      {filename:'private.pdf',mimeType:'application/pdf',body:{attachmentId:'not-fetched'}},
      {mimeType:'text/html',body:{data:Buffer.from(sent?
        '<p>Please make stamp for sample-only personalization</p>':'<p>De proefdruk in bijlage.</p>').toString('base64url')}}
    ]}
  });
  const gmail=createHostedGmailService({env,mailboxes:[mailbox,mailboxB],store:cache,fetcher:async(url,options)=>{
    const u=new URL(url);calls.push(u.pathname);
    assert.equal(options.method||'GET','GET');
    assert.equal(u.origin,'https://gmail.googleapis.com');
    if(u.pathname.endsWith('/messages')){
      const q=u.searchParams.get('q');
      for(const address of [fego,bag,plate]){
        assert.ok(q.includes('from:'+address));
        assert.ok(q.includes('to:'+address));
      }
      assert.match(q,/in:sent/);
      return Response.json({messages:[{id:'proof'},{id:'order'}]});
    }
    assert.match(u.pathname,/\/messages\/(?:proof|order)$/);
    const id=u.pathname.split('/').at(-1);
    return Response.json(raw(id,id==='order'));
  }});
  const reconcile=async(s,list)=>{
    assert.equal(s,store);events.push(list);
    assert.deepEqual(list.map(e=>e.stage),['sent','proof']);
    assert.ok(list[0].text.includes('sample-only'));
    return {applied:[{}],review:[],matchedIds:['order']};
  };
  const queue=async(s,list,matched)=>{assert.equal(s,store);queues.push([list,matched]);};
  const run=async stamp=>syncCustomMail({store,gmail,cache,now:stamp,bodyLimit:1,reconcile,queue});
  assert.equal((await run(now)).pending,true);
  assert.equal(events.length,0);
  assert.equal(queues.length,0);
  const report=await run(now+900000);
  assert.equal(report.mailboxes,1);
  assert.equal(report.updated,1);
  assert.deepEqual(queues[0],[events[0],['order']]);
  await run(now+1800000);
  assert.equal(events.length,2);
  assert.equal(calls.filter(x=>x.includes('/messages/')).length,2);
  assert.equal(calls.length,4);
  const metadata=await store.list('meta');
  for(const secret of ['sample-only','private.pdf','TF-9001',mailbox,'not-fetched'])
    assert.ok(!JSON.stringify(metadata).includes(secret));
  const status=await store.get('meta',customMailStatusId);
  assert.equal(status.lastSuccessAt,new Date(now+1800000).toISOString());
});

test('pagination with transient read failure keeps the frozen scan and retries only unread observations',async()=>{
  let fail=true;
  const queries=[],reads=[];
  const gmail={openStatusMailbox:async()=>({
    list:async(q,token)=>{
      queries.push(q);
      return token?{ids:['sent','proof']}:{ids:['proof'],nextPageToken:'page2'};
    },
    customMessage:async id=>{
      reads.push(id);
      if(fail&&id==='sent')throw Error('retry');
      return {...sample,id};
    }
  })};
  const first=await scanCustomMailbox({gmail,mailbox,now});
  assert.ok(first.truncated);
  const second=await scanCustomMailbox({gmail,mailbox,now:now+900000,previous:first});
  assert.ok(second.truncated&&second.failed);
  fail=false;
  const third=await scanCustomMailbox({gmail,mailbox,now:now+1800000,previous:second});
  assert.ok(!third.truncated&&!third.failed);
  assert.equal(queries.length,2);
  assert.equal(queries[0],queries[1]);
  assert.deepEqual(reads,['proof','sent','sent']);
  assert.equal(third.events.length,2);
});

test('all connected mailboxes share one reconciliation; failed scans do not discard previous queue or last success',async()=>{
  const store=new MemoryStore(),cache=new HostedGmailStore(store,gmailEncryptionKey(env));
  let offline=false;
  const gmail={
    status:async()=>({accounts:[mailbox,mailboxB].map(email=>({email,connected:true}))}),
    openStatusMailbox:async email=>{
      if(offline&&email===mailboxB)throw Error('unavailable');
      return {list:async()=>({ids:['proof']}),customMessage:async id=>({...sample,id})};
    },
  };
  let applied=0,refreshed=0;
  const reconcile=async(s,events)=>{
    applied++;
    assert.deepEqual(events.map(e=>e.mailbox),[mailbox,mailboxB]);
    return {applied:[],matchedIds:[],review:[]};
  };
  const queue=async()=>{refreshed++;};
  const run=stamp=>syncCustomMail({store,gmail,cache,now:stamp,reconcile,queue});
  await run(now);
  offline=true;
  assert.equal((await run(now+900000)).errors,1);
  const status=await store.get('meta',customMailStatusId);
  assert.equal(status.lastSuccessAt,new Date(now).toISOString());
  assert.deepEqual(status.issues,[{account:'Mailbox 2',action:'Retry pending'}]);
  assert.equal(applied,1);
  assert.equal(refreshed,1);
});

test('An expired Google grant is isolated and the other mailbox can continue with no manual scan',async()=>{
  const store=new MemoryStore(),cache=new HostedGmailStore(store,gmailEncryptionKey(env));
  const expired={refreshToken:'revoked-example',accessToken:'old-example',expires:0};
  const valid={refreshToken:'current-example',accessToken:'active-example',expires:now+3600000};
  await cache.set(mailbox,expired);
  await cache.set(mailboxB,valid);
  let attempts=0;
  const gmail=createHostedGmailService({env,store:cache,mailboxes:[mailbox,mailboxB],clock:()=>now,
    fetcher:async url=>{
      if(url.includes('/token')){attempts++;return Response.json({error:'invalid_grant'},{status:400});}
      return Response.json({messages:[]});
    }});
  const run=stamp=>syncCustomMail({store,cache,gmail,now:stamp});
  const first=await run(now);
  assert.equal(first.errors,1);
  assert.equal(first.issues[0].action,'Reconnect Gmail');
  assert.deepEqual((await gmail.status()).accounts[0],{email:mailbox,connected:false,needsReconnect:true});
  const retry=await run(now+180000);
  assert.equal(retry.paused,1);
  assert.equal(retry.mailboxes,1);
  assert.equal(retry.errors,0);
  assert.equal(attempts,1);
  await cache.set(mailbox,valid);
  await cache.markExpired(mailbox,expired);
  assert.equal((await run(now+360000)).mailboxes,2);
});

test('production scheduled check is independent of optional generic supplier sync and skips previews and uninitialized shops',async()=>{
  const store=new MemoryStore();
  let calls=0;
  const check=context=>createCustomSupplierCheck({
    env:{...env,...context,GMAIL_MAILBOXES:mailbox},makeStore:()=>store,
    run:async({gmail,cache})=>{
      calls++;
      assert.equal((await gmail.status()).accounts.length,1);
      assert.ok(cache instanceof HostedGmailStore);
      return {mailboxes:1,events:0,review:0,updated:0,pending:false,errors:0};
    }
  })();
  assert.equal((await check({CONTEXT:'production'})).status,503);
  await store.transaction([],tx=>tx.put('meta','initialized',{id:'initialized'}));
  for(const context of [{CONTEXT:'deploy-preview'},{CONTEXT:'branch-deploy'},{NETLIFY_DEV:'true'}])
    assert.equal((await check(context)).status,204);
  assert.equal(calls,0);
  assert.equal((await check({CONTEXT:'production'})).status,204);
  assert.equal(calls,1);
  const save=patch=>store.transaction([],tx=>tx.put('meta',customMailStatusId,{
    id:customMailStatusId,lastSuccessAt:new Date(Date.now()-180000).toISOString(),...patch}));
  await save({});
  await check({CONTEXT:'production'});
  assert.equal(calls,1);
  await save({pending:true});
  await check({CONTEXT:'production'});
  await save({errors:1});
  await check({CONTEXT:'production'});
  assert.equal(calls,3);
});

test('standard supplier search retries one unreadable page at inbox size with the same query and cursor',async()=>{
  const calls=[];
  let reply;
  const gmail=createHostedGmailService({env,mailboxes:[mailbox],clock:()=>now,
    store:new Map([[mailbox,{accessToken:'fixture',expires:now+3600000}]]),
    fetcher:async url=>{
      calls.push(Object.fromEntries(new URL(url).searchParams));
      return reply();
    }});
  const source=await gmail.openStatusMailbox(mailbox);
  const search=()=>source.list('fixture query','cursor',{standardPage:true});
  reply=()=>calls.length===1?new Response(''):Response.json({resultSizeEstimate:0});
  assert.deepEqual(await search(),{ids:[],nextPageToken:null});
  assert.deepEqual(calls,['500','5'].map(maxResults=>({q:'fixture query',pageToken:'cursor',maxResults})));
  for(const invalid of [null,{},{messages:[{}]},{resultSizeEstimate:2},{messages:[],resultSizeEstimate:2},{error:'fixture'}]){
    calls.length=0;
    reply=()=>Response.json(invalid);
    await assert.rejects(search,{status:502});
    assert.deepEqual(calls.map(c=>c.maxResults),['500','5']);
  }
  for(const status of [401,403]){
    calls.length=0;
    reply=()=>new Response('',{status});
    await assert.rejects(search,{status});
    assert.equal(calls.length,1);
  }
});

test('four-mailbox schedule verifies all readers before processing orders or reminders on a later interval',async t=>{
  const log=t.mock.method(console,'info',()=>{});
  const store=new MemoryStore(),cache=new HostedGmailStore(store,gmailEncryptionKey(env));
  const accounts=['info','yossi','books','tiferesjudaica'].map(name=>name+'@example.invalid');
  const credentials=i=>({accessToken:'fixture-token-'+i,expires:now+3600000});
  for(const [i,email] of accounts.entries())await cache.set(email,credentials(i));
  const order={id:'fixture-order',reference:'TF-9856',productType:'stamp',supplier:'Fego',kind:'Customer',
    status:'new',version:1,received:0,history:[],createdAt:new Date(now-100000).toISOString()};
  const queue={id:'custom-followups-v1',rows:[{id:'old-task',at:new Date(now-60000).toISOString()}],dismissed:[]};
  const review=[{reason:'Previous review'}],lastSuccessAt=new Date(now-60000).toISOString();
  await store.transaction([],tx=>{
    tx.put('meta','initialized',{id:'initialized'});
    tx.put('meta',customMailStatusId,{id:customMailStatusId,lastSuccessAt,review});
    tx.put('orders',order.id,order);
    tx.put('meta',queue.id,queue);
  });
  const calls=[],ids=['linked-pickup','loose-pickup'];
  let stamp=now,unavailable=true;
  const check=createCustomSupplierCheck({
    env:{...env,CONTEXT:'production',GMAIL_MAILBOXES:accounts.join(',')},makeStore:()=>store,now:()=>stamp,
    makeGmail:options=>createHostedGmailService({...options,clock:()=>stamp}),
    fetcher:async(url,options)=>{
      const u=new URL(url),i=accounts.findIndex((_,n)=>options.headers.Authorization==='Bearer '+credentials(n).accessToken);
      const limit=u.searchParams.get('maxResults');
      calls.push({i,limit,method:options.method||'GET',path:u.pathname,fields:u.searchParams.get('fields')});
      if(u.pathname.endsWith('/messages')){
        if(i===2&&unavailable)return new Response('private upstream error',{status:503});
        return Response.json(i===0?{messages:ids.map(id=>({id}))}:{resultSizeEstimate:0});
      }
      const id=u.pathname.split('/').at(-1);
      return Response.json({id,threadId:'thread-'+id,internalDate:String(now-1000),labelIds:['INBOX'],
        payload:{mimeType:'text/plain',headers:[
          {name:'From',value:fego},{name:'To',value:accounts[0]},
          {name:'Subject',value:id===ids[0]?order.reference:'Private subject'},
          {name:'Authentication-Results',value:tenantAuth}
        ],body:{data:Buffer.from('Uw stempel ligt klaar voor afhaling.').toString('base64url')}}});
    }
  });
  const run=async(minutes,status=204)=>{
    stamp=now+minutes*60000;
    assert.equal((await check()).status,status);
    return store.get('meta',customMailStatusId);
  };
  const unchanged=async state=>{
    assert.equal(state.readOnly,true);
    assert.equal(state.updated,0);
    assert.equal(state.lastSuccessAt,lastSuccessAt);
    assert.deepEqual(state.review,review);
    assert.deepEqual(await store.get('orders',order.id),order);
    assert.deepEqual(await store.get('meta',queue.id),queue);
  };
  const failed=await run(0,502);
  await unchanged(failed);
  assert.equal(failed.verifiedAt,null);
  assert.equal(failed.errors,1);
  assert.deepEqual(failed.checks[2],{account:'books',stage:'search',status:502});
  assert.deepEqual(calls.filter(c=>c.i===2).map(c=>c.limit),['500','5']);
  await cache.markExpired(accounts[2],credentials(2));
  const paused=await run(3);
  await unchanged(paused);
  assert.equal(paused.paused,1);
  assert.equal(paused.mailboxes,3);
  assert.equal(paused.verifiedAt,null);
  unavailable=false;
  await cache.set(accounts[2],credentials(2));
  const verified=await run(6);
  await unchanged(verified);
  assert.equal(verified.verifiedAt,new Date(stamp).toISOString());
  assert.equal(verified.events,2);
  assert.equal(verified.errors,0);
  assert.deepEqual(verified.checks,accounts.map((email,i)=>({account:email.split('@')[0],stage:'ok',listed:i===0?2:0})));
  assert.deepEqual((await supplierFollowups(store,{role:'manager'})).checks,verified.checks);
  assert.deepEqual((await supplierFollowups(store,{role:'staff'})).checks,[]);
  const diagnostics=JSON.stringify([failed,paused,verified,log.mock.calls.map(c=>c.arguments)]);
  for(const secret of [...accounts,...ids,order.reference,'Private subject','private upstream error','fixture-token-',fego])
    assert.ok(!diagnostics.includes(secret));
  const count=calls.length;
  assert.deepEqual(await run(18),verified);
  assert.equal(calls.length,count);
  const resumed=await run(21);
  assert.equal(resumed.readOnly,false);
  assert.equal(resumed.lastSuccessAt,new Date(stamp).toISOString());
  assert.equal(resumed.verifiedAt,verified.verifiedAt);
  assert.equal(resumed.updated,1);
  assert.ok((await store.get('orders',order.id)).supplierReadyAt);
  assert.deepEqual((await store.get('meta',queue.id)).rows.map(r=>r.messageId||r.id),['old-task',ids[1]]);
  assert.equal(calls.length,count+4);
  assert.equal(calls.filter(c=>!c.limit).length,2);
  assert.ok(calls.every(c=>c.i>=0&&c.method==='GET'&&!c.fields&&/^\/gmail\/v1\/users\/me\/messages(?:\/[\w-]+)?$/.test(c.path)));
});

test('complete scan separates a matched stamp workflow from an unlinked pickup, including replayed approval messages',async()=>{
  const store=new MemoryStore(),cache=new HostedGmailStore(store,gmailEncryptionKey(env));
  const customerOrder={id:'sample-order',reference:'TF-9001',productType:'stamp',supplier:'Fego',kind:'Customer',
    custom:{number1:'0123',number2:'10/3',inscription:'Fictional'},status:'new',version:1,
    received:0,history:[],createdAt:new Date(now-100000).toISOString()};
  await store.transaction([],tx=>tx.put('orders',customerOrder.id,customerOrder));
  const sent={from:mailbox,to:fego,labelIds:['SENT'],authenticationResults:''};
  const messages=[
    {...sample,...sent,id:'placed',text:'Please make stamp 0123 10/3 Fictional',receivedAt:now-50000},
    {...sample,id:'proof',subject:'Re: Stamp',receivedAt:now-40000},
    {...sample,...sent,id:'answer',subject:'Re: Stamp',text:'Goedgekeurd',receivedAt:now-30000},
    {...sample,id:'ready',subject:'Re: Stamp',text:'Uw stempel ligt klaar voor afhaling.',receivedAt:now-20000},
    {...sample,id:'loose',threadId:'loose-thread',subject:'Re: Other',text:'Uw bestelling ligt klaar voor afhaling.'},
  ];
  const gmail={
    status:async()=>({accounts:[{email:mailbox,connected:true}]}),
    openStatusMailbox:async()=>({
      list:async()=>({ids:messages.map(m=>m.id).reverse()}),customMessage:async id=>messages.find(m=>m.id===id),
    }),
  };
  const run=()=>syncCustomMail({store,gmail,cache,now});
  assert.equal((await run()).updated,4);
  const row=await store.get('orders',customerOrder.id);
  assert.equal(row.status,'ordered');
  assert.equal(row.received,0);
  assert.ok(row.proofAt&&row.approvedAt&&row.supplierReadyAt);
  assert.equal((await run()).updated,0);
  assert.deepEqual(await store.get('orders',customerOrder.id),row);
  const queue=await store.get('meta','custom-followups-v1');
  assert.deepEqual(queue.rows.map(r=>r.messageId),['loose']);
  assert.ok(!JSON.stringify(queue).includes('Fictional'));
});
