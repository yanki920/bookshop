export class HostedError extends Error {constructor(message,status=400){super(message);this.status=status;}}
export class SupabaseStore {
 constructor({url,key,fetchImpl=fetch}){const parsed=new URL(url);if(parsed.protocol!=='https:'||!parsed.hostname.endsWith('.supabase.co')||parsed.username||parsed.password||parsed.port||parsed.search||parsed.hash||parsed.pathname!=='/')throw new Error('SUPABASE_URL must be the HTTPS Supabase project URL.');this.url=parsed.origin;this.key=key;this.fetch=fetchImpl;}
 async request(path,{method='GET',body,headers={}}={}){let response;try{response=await this.fetch(this.url+path,{method,headers:{apikey:this.key,Authorization:'Bearer '+this.key,...(body?{'Content-Type':'application/json'}:{}),...headers},...(body?{body:JSON.stringify(body)}:{})});}catch{throw new HostedError('The shared database is temporarily unavailable. Please try again.',503);}if(!response.ok){let details={};try{details=await response.json();}catch{}if(['40001','PT409'].includes(details.code)||String(details.message).includes('SHOP_CONFLICT'))throw new HostedError('SHOP_CONFLICT',409);throw new HostedError('The shared database request failed. Check the Supabase setup or try again.',503);}return response;}
 async rpc(name,body){return (await this.request('/rest/v1/rpc/'+name,{method:'POST',body})).json();}
 async snapshot(collections,ids={}){return this.rpc('shop_snapshot',{p_collections:collections,p_ids:ids});}
 async commit(revision,puts,deletes=[]){return this.rpc('shop_commit',{p_revision:revision,p_puts:puts,p_deletes:deletes});}
 async transaction(collections,callback,ids={}){for(let attempt=0;attempt<5;attempt++){const snapshot=await this.snapshot(collections,ids);const writes=new Map(),deletes=[];const list=kind=>{const rows=new Map(snapshot.rows.filter(r=>r.collection===kind).map(r=>[r.id,r.document]));for(const row of writes.values())if(row.collection===kind)rows.set(row.id,row.document);for(const row of deletes)if(row.collection===kind)rows.delete(row.id);return [...rows.values()].map(r=>structuredClone(r));};const tx={revision:snapshot.revision,list,get:(kind,id)=>list(kind).find(d=>String(d.id??d.invoiceId??(kind==='team'?'workspace':''))===id),put:(collection,id,document)=>writes.set(collection+':'+id,{collection,id,document:structuredClone(document)}),delete:(collection,id)=>deletes.push({collection,id})};const result=await callback(tx);if(!writes.size&&!deletes.length)return result;try{await this.commit(snapshot.revision,[...writes.values()],deletes);return result;}catch(err){if(err.message!=='SHOP_CONFLICT')throw err;}}throw new HostedError('Another worker is saving. Please try again; nothing was overwritten.',409);}
 async get(collection,id){const s=await this.snapshot([collection],{[collection]:[id]});return s.rows[0]?.document;}
 async list(collection){return (await this.snapshot([collection])).rows.map(r=>r.document);}
 async changes(after){return this.rpc('shop_changes',{p_after:after});}
 async signUpload(id){const data=await(await this.request('/storage/v1/object/upload/sign/bookshop-files/'+id,{method:'POST',body:{}})).json();const signed=data.url||data.signedURL;if(!signed)throw new HostedError('Could not prepare the invoice upload.',503);return new URL(signed.startsWith('/object/')?'/storage/v1'+signed:signed,this.url).href;}
 async statFile(id){const rows=await(await this.request('/storage/v1/object/list/bookshop-files',{method:'POST',body:{prefix:id,limit:2}})).json();return rows.find(r=>r.name===id)?.metadata;}
 async writeFile(id,bytes,type){const response=await this.fetch(this.url+'/storage/v1/object/bookshop-files/'+id,{method:'POST',headers:{apikey:this.key,Authorization:'Bearer '+this.key,'Content-Type':type,'x-upsert':'true'},body:bytes});if(!response.ok)throw new HostedError('Could not restore a private attachment.',503);}
 async readFile(id){return this.request('/storage/v1/object/bookshop-files/'+id);}
 // Only for a newly staged private PDF that lost a race with another import.
 async discardStagedFile(id){
  if(!/^[a-f0-9-]{36}$/.test(id)||await this.get('files',id))return;
  await this.request('/storage/v1/object/bookshop-files',{method:'DELETE',body:{prefixes:[id]}});
 }
}
