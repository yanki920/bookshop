(function(root){
'use strict';
const copy=s=>JSON.parse(JSON.stringify(s));
const names=[{id:'manager',name:'Manager',role:'manager'},{id:'sarah',name:'Sarah',role:'worker'},{id:'david',name:'David',role:'worker'},{id:'yossi',name:'Yossi',role:'worker'},{id:'miriam',name:'Miriam',role:'worker'}];
const txt=(s,label,max=2000)=>{if(typeof s!=='string'||!s.trim()||s.length>max)throw Error('Enter '+label+'.');return s.trim();};
function day(at){return new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Brussels',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(at));}
function addDays(date,n){const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);}
function samples(at=new Date().toISOString()){
 const today=day(at),previous=addDays(today,-1);
 const tasks=[['t1','Check the Lehmanns delivery','Count every invoice item and record any shortages or damage.','sarah',today,'high','todo','none',false,{type:'invoice',id:'invoice-sample-1'}],['t2','Restock the siddur shelf','Bring shelf stock forward and note editions that need reordering.','david',today,'normal','doing','daily',false,null],['t3','Prepare the weekly tefillin bag order','Check customisation details before placing the American order.','yossi',addDays(today,1),'normal','todo','weekly',true,null],['t4','Review the damaged-book claim','Confirm the supplier has agreed to replace the damaged copy.','manager',previous,'urgent','waiting','none',false,null],['t5','Update the window display','Photograph the finished display for approval.','miriam',today,'normal','review','none',true,null],['t6','Tidy the customer collection shelf','Put labels facing forward and keep each reservation together.','sarah',today,'normal','todo','daily',false,null],['t7','Check front counter supplies','Anyone available can take this job.',null,today,'low','todo','none',false,null]].map(([id,title,description,assignee,due,priority,status,recurrence,needsReview,link])=>({id,title,description,assignee,due,priority,status,recurrence,needsReview,link,createdBy:'manager',createdAt:at,completedAt:null,waitingReason:status==='waiting'?'Waiting for supplier reply':'',history:[{at,by:'manager',text:'Sample task created'}],sourceMessageId:null,nextTaskId:null}));
 return {version:1,workers:copy(names),tasks,messages:[{id:'m1',channel:'shop',from:'manager',text:'Good morning! Please check your task list before starting. Use this chat for quick shop updates.',photos:[],at},{id:'m2',channel:'shop',from:'david',text:'Can someone refill the paper bags at the till today?',photos:[],at},{id:'m3',channel:'dm:manager:sarah',from:'manager',text:'Sarah, please check the Lehmanns delivery when it arrives. The invoice is linked to your task.',photos:[],at},{id:'m4',channel:'task:t1',from:'manager',text:'Keep customer labels separate from the supplier shortage report.',photos:[],at}],seen:{},activity:[]};
}
function worker(s,id){const w=s.workers.find(w=>w.id===id);if(!w)throw Error('Choose an active worker.');return w;}
function canTask(s,t,actor){const w=worker(s,actor);return w.role==='manager'||t.assignee===actor||!t.assignee;}
function channelAllowed(s,channel,actor){worker(s,actor);if(channel==='shop')return true;if(channel.startsWith('dm:')){const p=channel.slice(3).split(':');return p.length===2&&p[0]!==p[1]&&p.includes(actor)&&p.every(id=>s.workers.some(w=>w.id===id))&&channel==='dm:'+p.slice().sort().join(':');}if(channel.startsWith('task:')){const task=s.tasks.find(t=>t.id===channel.slice(5));return !!task&&(worker(s,actor).role==='manager'||task.assignee===actor);}return false;}
function forActor(s,actor){worker(s,actor);const {deletedOrderTasks,...visible}=s;return {...copy(visible),tasks:copy(s.tasks.filter(t=>worker(s,actor).role==='manager'||t.assignee===actor)),messages:copy(s.messages.filter(m=>channelAllowed(s,m.channel,actor))),seen:copy(s.seen[actor]||{}),activity:copy(s.activity.filter(a=>a.by===actor||worker(s,actor).role==='manager'))};}
function deleteMessages(s,removed){
  const ids=new Set(removed.map(message=>message.id));
  const previous=new Map();
  for(const message of s.messages){
    if(ids.has(message.id)){
      for(const seen of Object.values(s.seen)){
        if(seen[message.channel]===message.id)seen[message.channel]=previous.get(message.channel)||null;
      }
    }else previous.set(message.channel,message.id);
  }
  s.messages=s.messages.filter(message=>!ids.has(message.id));
  for(const task of s.tasks)if(ids.has(task.sourceMessageId))task.sourceMessageId=null;
}
function deleteTask(s,taskId,w){
  const task=s.tasks.find(t=>t.id===taskId);
  if(!task||!(w.role==='manager'||(task.assignee===w.id&&task.createdBy===w.id)))
    throw Error('You cannot delete this task.');
  if(task.createdBy==='system'&&task.id==='custom-'+task.link?.id){
    s.deletedOrderTasks??=[];
    s.deletedOrderTasks.push(task.id);
  }
  deleteMessages(s,s.messages.filter(m=>m.channel==='task:'+task.id));
  for(const seen of Object.values(s.seen))delete seen['task:'+task.id];
  s.tasks=s.tasks.filter(t=>t.id!==task.id);
  for(const other of s.tasks)if(other.nextTaskId===task.id)other.nextTaskId=null;
  for(const message of s.messages)if(message.taskId===task.id)delete message.taskId;
}
function taskInput(s,input){const assignee=input.assignee||null;if(assignee)worker(s,assignee);if(!['low','normal','high','urgent'].includes(input.priority))throw Error('Choose a priority.');if(!['none','daily','weekly'].includes(input.recurrence))throw Error('Choose a repeat schedule.');if(!/^\d{4}-\d{2}-\d{2}$/.test(input.due)||new Date(input.due+'T12:00:00Z').toISOString().slice(0,10)!==input.due)throw Error('Choose a valid due date.');if(typeof input.needsReview!=='boolean')throw Error('Choose the review requirement.');let link=null;if(input.link){if(!['invoice','order'].includes(input.link.type)||!/^[-\w]+$/.test(input.link.id))throw Error('Invalid linked shop record.');link={type:input.link.type,id:input.link.id};}return {title:txt(input.title,'a task title',200),description:String(input.description||'').slice(0,4000),assignee,due:input.due,priority:input.priority,recurrence:input.recurrence,needsReview:input.needsReview,link};}
function apply(state,input,{id,at,allowedFiles}){const s=copy(state),actor=input.actor,w=worker(s,actor);if(input.version!==s.version)throw Error('The team workspace changed. Refresh before saving; your message or form is still open.');let createdId=null;
if(input.action==='task.delete')deleteTask(s,input.taskId,w);
else if(input.action==='chat.delete'){
  const message=s.messages.find(m=>m.id===input.messageId);
  if(!message||!channelAllowed(s,message.channel,actor)||(message.from!==actor&&w.role!=='manager'))
    throw Error('You cannot delete this message.');
  deleteMessages(s,[message]);
}
else if(input.action==='chat.task'){
if(!channelAllowed(s,input.channel,actor))throw Error('Conversation unavailable.');const data=taskInput(s,input);if(!data.assignee)throw Error('Choose who should do this task.');const messageId=id+'-message';s.tasks.unshift({...data,id,createdBy:actor,createdAt:at,completedAt:null,status:'todo',waitingReason:'',sourceMessageId:messageId,nextTaskId:null,history:[{at,by:actor,text:'Task sent in conversation'}]});s.messages.push({id:messageId,channel:input.channel,from:actor,text:data.title,photos:[],at,taskId:id});createdId=id;
}
else if(input.action==='task.create'){const data=taskInput(s,input);if(input.sourceMessageId){const m=s.messages.find(m=>m.id===input.sourceMessageId);if(!m||!channelAllowed(s,m.channel,actor))throw Error('That message is not available to this worker.');}const task={...data,id,createdBy:actor,createdAt:at,completedAt:null,status:'todo',waitingReason:'',sourceMessageId:input.sourceMessageId||null,nextTaskId:null,history:[{at,by:actor,text:input.sourceMessageId?'Created from a chat message':'Task created'}]};s.tasks.unshift(task);createdId=id;}
else if(input.action==='task.edit'){const task=s.tasks.find(t=>t.id===input.taskId);if(!task||w.role!=='manager')throw Error('Only the manager can edit or reassign tasks.');if(task.status==='done')throw Error('Completed tasks keep their original details.');Object.assign(task,taskInput(s,input));task.history.push({at,by:actor,text:'Task details / assignment updated'});}
else if(input.action==='task.claim'){if(w.role!=='manager')throw Error('Only the manager can assign unclaimed tasks.');const task=s.tasks.find(t=>t.id===input.taskId);if(!task||task.assignee||task.status==='done')throw Error('This task is no longer available to claim.');task.assignee=actor;task.history.push({at,by:actor,text:'Task claimed'});}
else if(input.action==='task.status'){const task=s.tasks.find(t=>t.id===input.taskId);if(!task||!canTask(s,task,actor)||(!task.assignee&&w.role!=='manager'))throw Error('Claim this task or use its assigned worker.');if(!['todo','doing','waiting','review','done'].includes(input.status))throw Error('Invalid task status.');if(task.status==='done')throw Error('This task is already completed.');if(task.status==='review'&&input.status==='done'&&w.role!=='manager')throw Error('The manager must approve this task.');let next=input.status;if(next==='done'&&task.needsReview&&w.role!=='manager')next='review';if(next==='waiting')task.waitingReason=txt(input.reason,'a reason for waiting',1000);else task.waitingReason='';task.status=next;if(next==='done'){task.completedAt=at;if(task.recurrence!=='none'&&!task.nextTaskId){const due=addDays(task.due,task.recurrence==='daily'?1:7);const following={...copy(task),id,createdAt:at,createdBy:actor,due,status:'todo',completedAt:null,nextTaskId:null,waitingReason:'',history:[{at,by:actor,text:'Next recurring task created'}]};task.nextTaskId=id;s.tasks.unshift(following);createdId=id;}}task.history.push({at,by:actor,text:next==='review'?'Submitted for manager review':next==='done'?'Task completed / approved':next==='waiting'?'Waiting: '+task.waitingReason:'Status changed to '+next});}
else if(input.action==='chat.send'){if(!channelAllowed(s,input.channel,actor))throw Error('This conversation is not available to this worker.');const photos=input.photos||[];if(!Array.isArray(photos)||photos.length>3)throw Error('Attach at most three photos.');for(const p of photos)if(!p||typeof p.name!=='string'||typeof p.data!=='string'||p.data.length>1800000||(!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(p.data)&&!allowedFiles?.has(p.data)))throw Error('Choose a JPG, PNG or WebP image under 1 MB.');const text=String(input.text||'').trim();if((!text&&!photos.length)||text.length>4000)throw Error('Enter a message of up to 4,000 characters or attach a photo.');s.messages.push({id,channel:input.channel,from:actor,text,photos:photos.map(p=>({name:p.name.slice(0,200),data:p.data})),at});s.seen[actor]??={};s.seen[actor][input.channel]=s.messages.filter(m=>m.channel===input.channel).at(-1).id;createdId=id;}
else if(input.action==='chat.read'){if(!channelAllowed(s,input.channel,actor))throw Error('Conversation unavailable.');s.seen[actor]??={};s.seen[actor][input.channel]=s.messages.filter(m=>m.channel===input.channel).at(-1)?.id||null;}
else throw Error('Unknown team action.');
s.version++;s.activity.push({at,by:actor,text:input.action});return {state:s,createdId};}
const model={samples,forActor,apply,day,addDays,channelAllowed};if(typeof module!=='undefined'&&module.exports)module.exports=model;else root.TeamModel=model;
})(globalThis);
