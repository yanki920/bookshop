(function(root){'use strict';
const suppliers={bag:'Mefoar',stamp:'FEGO',plate:'Chaim B Silberman'};
const supplierEmails={bag:'orders@mefoarjudaica.com',stamp:'fs@fego.be',plate:'chaimbs@gmail.com'};
const followupDays={proof:2,afterApproval:3,plate:2,confirmation:2,afterConfirmation:5,dispatch:1};
const types={book:'Book',bag:'Custom tefillin bag',stamp:'Custom stamp',plate:'Door plate'};
const specs={bag:[['bagType','Bag type'],['styleCode','Style code'],['inscription','Name to embroider'],['fontNumber','Font number']],stamp:[['number1','First number'],['number2','Second number'],['inscription','Stamp text']],plate:[['styleCode','Style name'],['inscription','Door plate text']]};
const shopDateFormatter=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Brussels',year:'numeric',month:'2-digit',day:'2-digit'});
const shopDay=value=>shopDateFormatter.format(new Date(value));
const clean=v=>String(v??'').trim();
function hebrewNumber(value){let n=Number(value)%1000,text='';if(!Number.isInteger(n)||n<1)return '';const letters=[[400,'ת'],[300,'ש'],[200,'ר'],[100,'ק'],[90,'צ'],[80,'פ'],[70,'ע'],[60,'ס'],[50,'נ'],[40,'מ'],[30,'ל'],[20,'כ'],[10,'י'],[9,'ט'],[8,'ח'],[7,'ז'],[6,'ו'],[5,'ה'],[4,'ד'],[3,'ג'],[2,'ב'],[1,'א']];for(const [amount,letter] of letters){if(n===15||n===16){text+=n===15?'טו':'טז';n=0;break;}while(n>=amount){text+=letter;n-=amount;}}return text.length===1?text+'׳':text.slice(0,-1)+'״'+text.slice(-1);}
function hebrewDeadline(value){if(!/^\d{4}-\d{2}-\d{2}$/.test(value||''))return '';const day=new Date(value+'T12:00:00Z');if(!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==value)return '';try{const formatter=new Intl.DateTimeFormat('he-IL-u-ca-hebrew',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'});if(formatter.resolvedOptions().calendar!=='hebrew')return '';const parts=Object.fromEntries(formatter.formatToParts(day).filter(p=>p.type!=='literal').map(p=>[p.type,p.value]));return hebrewNumber(parts.day)+' '+parts.month+' '+hebrewNumber(parts.year);}catch{return '';}}
function normalizePayment(input){const amount=Number(input.depositAmount||0);if(!Number.isFinite(amount)||amount<0||amount>1000000||Math.abs(Math.round(amount*100)-amount*100)>.000001)throw Error('Enter a valid deposit amount in euros, with at most two decimal places.');if(input.payment==='Deposit'&&amount<=0)throw Error('Enter how much deposit the customer paid.');return {depositAmount:input.payment==='Unpaid'?0:amount};}
function normalize(input){const type=input.productType||'book';if(!types[type])throw Error('Choose a product type.');const details={};for(const [key,label] of specs[type]||[]){details[key]=clean(input.custom?.[key]);if((!details[key]&&!(type==='bag'&&key==='fontNumber'))||details[key].length>500)throw Error('Please enter '+label.toLowerCase()+'.');}if(type==='bag'){const price=input.custom?.customerPrice;if(price!==undefined&&price!==null&&price!==''){const n=Number(price);if(!Number.isFinite(n)||n<0||n>1000000||Math.abs(Math.round(n*100)-n*100)>.000001)throw Error('Enter a valid customer price in euros, with at most two decimal places.');details.customerPrice=n;}else details.customerPrice=null;}if(type==='bag'&&!['BMX','TXL','TBXL'].includes(details.bagType))throw Error('Choose BMX, TXL or TBXL.');const neededByJewish=clean(input.neededByJewish);if(neededByJewish.length>120)throw Error('Use up to 120 characters for the Jewish date.');let neededBy=clean(input.neededBy);if(neededBy&&(!/^\d{4}-\d{2}-\d{2}$/.test(neededBy)||!Number.isFinite(Date.parse(neededBy))||new Date(neededBy).toISOString().slice(0,10)!==neededBy))throw Error('Choose a valid customer deadline.');if(type==='bag'&&(!clean(input.phone)||!neededBy))throw Error('Enter the customer phone number and required date.');if(type!=='book'&&!clean(input.phone))throw Error('Enter the customer phone number.');if(type==='plate'&&input.custom?.number1)details.number1=String(input.custom.number1);return {...(type!=='book'?{customer:clean(input.customer)||'Customer · '+clean(input.phone)}:{}),productType:type,custom:details,neededBy,neededByJewish,book:type==='book'?input.book:types[type]+' · '+(details.inscription||details.styleCode)};}
function details(order){return (specs[order.productType]||[]).map(([key,label])=>[label,order.custom?.[key]||'']);}
function supplierText(order){if(order.productType&&order.productType!=='book')return details(order).filter(([key,value])=>key!=='Font number'||value).map(([key,value])=>key+': '+value).join('\n');return ['Order '+order.reference,'Product: Book','Title: '+order.book,'ISBN / code: '+(order.isbn||''),'Quantity: '+order.quantity].join('\n');}
function taskInformation(order){const rows=[['Order',order.reference],['Customer phone',order.phone],['Shop location',order.location],['Responsible employee',order.owner]];if(order.neededByJewish)rows.push(['Customer needs it by — Jewish date',order.neededByJewish]);if(order.productType==='bag'){rows.push(['Customer needs it by',order.neededBy]);rows.push(['Customer price (EUR)',order.custom?.customerPrice==null?'Not set yet':Number(order.custom.customerPrice).toFixed(2)]);}if(order.productType!=='plate'){rows.push(['Payment',order.payment==='Paid'?'Paid in full':order.payment==='Deposit'?'Deposit paid':'Not paid']);if(order.depositAmount)rows.push(['Deposit amount (EUR)',Number(order.depositAmount).toFixed(2)]);rows.push(['Notes',order.notes||'']);}return rows.map(([key,value])=>key+': '+(value||'Not entered')).join('\n');}

function setPrice(order,value){if(order.productType!=='bag')throw Error('Customer pricing is available for tefillin bags.');if(value===null||value===undefined||String(value).trim()==='')throw Error('Enter the customer price.');const old=order.custom?.customerPrice;const custom=normalize({...order,custom:{...order.custom,customerPrice:value}}).custom;order.custom=custom;return 'Customer price set to EUR '+custom.customerPrice.toFixed(2)+(old==null?'':' (previously EUR '+Number(old).toFixed(2)+')');}
function changeStatus(order,status,worker,at) {
  const names={new:'To order',ordered:'Ordered',dispatched:'On the way',received:'In the shop',notified:'Customer notified'};
  if (!Object.hasOwn(names,status)) throw Error('Choose an available order status.');
  if (!String(worker||'').trim()) throw Error('Enter the name of the worker changing the status.');
  if (status==='notified' && (order.kind!=='Customer' || order.status!=='received')) throw Error('Only ready customer orders can be marked notified.');
  const before=order.status;
  order.status=status;
  order.manualStatus={status,by:String(worker).trim().slice(0,100),at};
  if (status==='new') {
    order.orderedAt=null;
    order.dispatchedAt=null;
    delete order.confirmedAt;
    delete order.supplierReadyAt;
  }
  if (specs[order.productType] && (status==='new'||(status==='ordered'&&before!=='ordered'))) {
    // A correction must not leave a later proof or pickup stage active. The
    // original supplier events remain available in the order's history.
    for (const field of ['confirmedAt','proofAt','approvedAt','supplierReadyAt','customMail']) delete order[field];
  }
  if (status==='ordered') { order.orderedAt??=at; order.dispatchedAt=null; }
  if (status==='dispatched') { order.orderedAt??=at; order.dispatchedAt=at; }
  if (status==='received') order.receivedAt??=at;
  return 'Status changed manually: '+(names[before]||before)+' → '+names[status]+' · Invoice quantities unchanged';
}
function recordTransport(order,input,at=new Date().toISOString()) {
  if(order.deleted||!Object.hasOwn(specs,order.productType))throw Error('Transport notes are for custom orders.');
  if(!order.supplierReadyAt&&order.status!=='dispatched')throw Error('Record supplier readiness before transport.');
  const transport=typeof input?.transport==='string'?input.transport.trim():'';
  if(!transport||transport.length>500)throw Error('Enter transport details of up to 500 characters.');
  if(order.status==='ordered'){
    order.status='dispatched';
    order.dispatchedAt=at;
  }
  // Keep personal details in the deletable history note only.
  return 'Transport: '+transport;
}
function progress(order,action,at=new Date().toISOString()) {
  if(order.deleted||!Object.hasOwn(specs,order.productType))throw Error('This is not a custom order.');
  if(order.status!=='ordered')throw Error('Only ordered items can receive supplier progress updates.');
  if(order.productType==='plate'&&action!=='supplier-ready')throw Error('Door plates do not require supplier confirmation or a proof.');
  if(order.supplierReadyAt)throw Error('Supplier readiness already recorded.');
  if(!Number.isFinite(Date.parse(at))||Date.parse(at)<Date.parse(order.orderedAt))throw Error('Check the supplier update date.');
  switch(action) {
    case 'supplier-confirmed':
      if(order.confirmedAt)throw Error('Confirmation already recorded.');
      order.confirmedAt=at;
      return 'Supplier confirmed the custom order (recorded manually)';
    case 'proof-received':
      if(Date.parse(at)<=Date.parse(order.proofAt)||Date.parse(at)<=Date.parse(order.approvedAt))throw Error('A newer proof or approval is already recorded.');
      order.proofAt=at;
      delete order.approvedAt;
      return 'Proof received. Review the design and reply to the supplier.';
    case 'proof-approved':
      if(!order.proofAt)throw Error('Record the proof before confirming your approval.');
      if(order.approvedAt)throw Error('Approval already recorded.');
      if(Date.parse(at)<Date.parse(order.proofAt))throw Error('The approval predates the proof.');
      order.approvedAt=at;
      return 'Staff recorded approval of the proof. No email sent from the shop.';
    case 'supplier-ready':
      order.supplierReadyAt=at;
      return 'Supplier says the custom order is ready (recorded manually)';
    default:
      throw Error('Unknown custom order update.');
  }
}

// Deadlines use Brussels calendar days. Crossing a DST change must never
// move a reminder by a day. A due date is not evidence of supplier progress.
function afterDays(anchor,days){
  const d=new Date(shopDay(anchor)+'T12:00:00Z');
  d.setUTCDate(d.getUTCDate()+days);
  return d.toISOString().slice(0,10);
}
function nextStep(order,at=new Date().toISOString()) {
  const type=order.productType;
  if(order.deleted||!Object.hasOwn(specs,type)||['received','notified','collected'].includes(order.status))return null;
  const today=shopDay(at),supplier=clean(order.supplier)||suppliers[type];
  const ordered=order.orderedAt||order.createdAt||at;
  function step(key,label,task,text,anchor,days=0) {
    const target=afterDays(anchor,days);
    const due=order.neededBy&&order.neededBy<target?order.neededBy:target;
    const level=due<today?'red':due===today?'orange':'normal';
    if(order.neededBy&&order.neededBy<=today){
      text=(order.neededBy===today?'Customer deadline today':'Customer deadline passed')+' · '+text;
    }else if(level==='red')text='Overdue · '+text;
    return {key,label,task,text,due,level};
  }
  if(order.status==='new'||!order.status)
    return step('order','To order','Place the order with '+supplier,'No order recorded yet.',order.createdAt||at);
  if(order.status==='partial')
    return step('partial','Part received','Check the missing items with '+supplier,'Only part of the order has arrived.',order.receivedAt||ordered);
  if(order.status==='dispatched')
    return step('track','On the way','Track the delivery from '+supplier,'Confirm arrival when the item reaches the shop.',order.dispatchedAt||ordered,followupDays.dispatch);
  if(order.supplierReadyAt){
    if(type==='bag')
      return step('transport','Ready to ship','Arrange transport from '+supplier,'Ready at the supplier. Record dispatch once it leaves.',order.supplierReadyAt);
    return step('pickup','Ready for pickup','Collect from '+supplier,'Ready at the supplier. Mark in the shop on arrival.',order.supplierReadyAt);
  }
  if(type==='plate')
    return step('check-ready','Ordered','Check the door plate with '+supplier,'No confirmation expected. Check whether it is ready.',ordered,followupDays.plate);
  if(order.proofAt&&(!order.approvedAt||Date.parse(order.proofAt)>Date.parse(order.approvedAt)))
    return step('approval','Proof to review','Review the proof from '+supplier,'Check the design and reply with approval or corrections.',order.proofAt);
  if(order.approvedAt)
    return step('check-ready','Proof approved','Check readiness with '+supplier,'Proof approved. Waiting for a ready notice.',order.approvedAt,followupDays.afterApproval);
  if(type==='stamp')
    return step('proof','Awaiting proof','Request the proof from '+supplier,order.confirmedAt?'Order confirmed. Waiting for the stamp proof.':'No confirmation or stamp proof yet.',ordered,followupDays.proof);
  if(!order.confirmedAt)
    return step('confirmation','Awaiting confirmation','Check the order with '+supplier,'No confirmation yet.',ordered,followupDays.confirmation);
  return step('check-ready','Order confirmed','Check readiness with '+supplier,'Waiting for the supplier to finish the bag.',order.confirmedAt,followupDays.afterConfirmation);
}
function followup(order,at){
  const step=nextStep(order,at);
  return step&&step.level!=='normal'?step:null;
}

function taskStep(task,order,at,step,write) {
  const key=step?.key||'received';
  const stage=[key,order.proofAt,order.approvedAt,order.supplierReadyAt,order.dispatchedAt].join('|');
  const changed=task.customStage!==stage;
  if(step&&changed){
    // A different action needs attention, even if a worker already finished
    // the previous action. Do not reopen on a note, price edit or duplicate.
    if(task.status!=='todo'){
      task.status='todo';task.completedAt=null;task.waitingReason='';
      if(write)task.history.push({at,by:'system',text:'Next action: '+step.task});
    }
  }else if(!step&&task.status!=='done'){
    task.status='done';task.completedAt=at;task.waitingReason='';
    if(write)task.history.push({at,by:'system',text:'Supplier follow-up closed. Item received.'});
  }
  task.customStage=stage;
  const title=step?.task||'Supplier follow-up complete';
  task.title=[title,order.reference,order.custom?.inscription||order.customer].filter(Boolean).join(' · ').slice(0,200);
  if(step)task.due=step.due;
  task.priority=step?.level==='red'?'urgent':step?.level==='orange'?'high':'normal';
  // Keep team notes edited in the task in addition to the current order data.
  const marker='\n\nSTAFF NOTES';
  const previous=task.description||'';
  const previousNotes=previous.includes(marker)?previous.slice(previous.indexOf(marker)+marker.length).trim():
    previous.includes('\n\nINTERNAL ORDER INFORMATION\n')?'':previous;
  task.description=supplierText(order)+'\n\nINTERNAL ORDER INFORMATION\n'+taskInformation(order)+
    '\nSupplier: '+(order.supplier||suppliers[order.productType])+
    '\nProgress: '+(step?.label||'Received')+
    (step?'\n'+step.text+'\n'+step.task+' by '+step.due+'. Completing this task does not update the order or send a message.':'')+
    marker+(previousNotes?'\n'+previousNotes:'');
}

// Project existing tasks onto the latest shop day for display. This does
// not create records, update versions or expose tasks outside the caller's list.
function refreshTasks(state,orders,at=new Date().toISOString()) {
  const byId=new Map(orders.filter(o=>!o.deleted&&Object.hasOwn(specs,o.productType)).map(o=>[o.id,o]));
  const tasks=state.tasks.map(task=>{
    if(task.createdBy!=='system'||task.link?.type!=='order'||task.id!=='custom-'+task.link.id)return task;
    const order=byId.get(task.link.id);
    if(!order)return task;
    const projected={...task};
    taskStep(projected,order,at,nextStep(order,at),false);
    return projected;
  });
  return {...state,tasks};
}
function syncTask(state,order,at=new Date().toISOString()){
  if(!specs[order.productType]||order.deleted)return state;
  const id='custom-'+order.id;
  if(state.deletedOrderTasks?.includes(id))return state;
  const s=structuredClone(state);
  let task=s.tasks.find(t=>t.id===id);
  const step=nextStep(order,at);
  if(!step&&!task)return state;
  const former=task?.formerOwner?.some(value=>value.toLowerCase()===order.owner.toLowerCase());
  const worker=state.workers.find(w=>w.id===order.owner||w.name.toLowerCase()===order.owner.toLowerCase());
  if(!worker&&!former)throw Error('Choose an existing worker for the custom order.');
  if(!task){
    task={id,title:'',description:'',assignee:worker.id,due:step.due,priority:'normal',recurrence:'none',needsReview:false,link:{type:'order',id:order.id},createdBy:'system',createdAt:at,completedAt:null,status:'todo',waitingReason:'',sourceMessageId:null,nextTaskId:null,history:[{at,by:'system',text:'Task created from customer order'}]};
    s.tasks.unshift(task);
  }
  if(!former){task.assignee=worker.id;delete task.formerOwner;}
  taskStep(task,order,at,step,true);
  s.version++;
  return s;
}
// Forms post unchanged values too. Only a genuine identifier-only correction can
// help verify a supplier notice that arrived before the correction.
function editHistoryText(previous,updated,fields) {
  const ordinary='Order details updated';
  if (['isbn','erplyCode'].every(k=>(previous[k]??'')===(updated[k]??''))) return ordinary;
  const defaults={productType:'book',depositAmount:0};
  for (const key of fields) {
    if (key==='isbn' || key==='erplyCode') continue;
    if (key==='custom') {
      const before=previous.custom||{},after=updated.custom||{};
      if ([...new Set([...Object.keys(before),...Object.keys(after)])].some(k=>before[k]!==after[k])) return ordinary;
    } else if ((previous[key]??defaults[key]??'')!==(updated[key]??defaults[key]??'')) return ordinary;
  }
  return 'Order item code updated';
}
const model={editHistoryText,hebrewDeadline,shopDay,suppliers,supplierEmails,types,specs,normalizePayment,setPrice,changeStatus,normalize,details,supplierText,taskInformation,recordTransport,progress,nextStep,followup,syncTask,refreshTasks};if(typeof module!=='undefined'&&module.exports)module.exports=model;else root.CustomOrders=model;
})(globalThis);
