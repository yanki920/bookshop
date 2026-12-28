(function(root){'use strict';
const suppliers={bag:'',stamp:'',plate:''};
const types={book:'Book',bag:'Custom tefillin bag',stamp:'Custom stamp',plate:'Door plate'};
const specs={bag:[['bagType','Bag type'],['styleCode','Style code'],['inscription','Name to embroider'],['fontNumber','Font number']],stamp:[['number1','First number'],['number2','Second number'],['inscription','Stamp text']],plate:[['styleCode','Style name'],['inscription','Door plate text']]};
const shopDay=value=>new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Brussels',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value));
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
  const names={new:'To order',ordered:'Ordered',dispatched:'On the way',received:'Here in the shop',notified:'Customer notified'};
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
  if (status==='ordered') { order.orderedAt??=at; order.dispatchedAt=null; }
  if (status==='dispatched') { order.orderedAt??=at; order.dispatchedAt=at; }
  if (status==='received') order.receivedAt??=at;
  return 'Status changed manually: '+(names[before]||before)+' → '+names[status]+' · Invoice quantities unchanged';
}
function progress(order,action,at){if(!specs[order.productType])throw Error('This is not a custom order.');if(!['ordered','dispatched','partial'].includes(order.status))throw Error('Place the order before recording supplier updates.');if(order.productType==='plate'&&action==='supplier-confirmed')throw Error('Door plates do not require supplier confirmation.');if(action==='supplier-confirmed'){if(order.confirmedAt)throw Error('Confirmation already recorded.');if(order.supplierReadyAt||order.status!=='ordered')throw Error('Record confirmation before supplier readiness or dispatch.');order.confirmedAt=at;return 'Supplier confirmed the custom order (recorded manually)';}if(action==='supplier-ready'){if(order.supplierReadyAt)throw Error('Supplier readiness already recorded.');order.supplierReadyAt=at;return 'Supplier says the custom order is ready (recorded manually)';}throw Error('Unknown custom order update.');}
function followup(order,at=new Date().toISOString()){if(!specs[order.productType]||!order.orderedAt||['received','notified','collected'].includes(order.status))return null;const days=Math.floor((Date.parse(at)-Date.parse(order.orderedAt))/86400000);if(order.neededBy&&order.neededBy<shopDay(at))return {level:'red',text:'Customer deadline passed',task:'Chase the custom order delivery'};if(order.status==='dispatched'||order.supplierReadyAt)return null;if(order.productType==='stamp'&&!order.confirmedAt&&days>=2)return {level:'orange',text:'No confirmation · '+days+' days',task:'Ask the stamp supplier to confirm'};const limit=order.productType==='bag'?11:7;if(order.productType!=='plate'&&days>=limit)return {level:'orange',text:'Awaiting readiness · '+days+' days',task:'Check production and dispatch'};return null;}
function syncTask(state,order,at){if(!specs[order.productType])return state;
const id='custom-'+order.id;
if(state.deletedOrderTasks?.includes(id))return state;
const s=structuredClone(state);
let task=s.tasks.find(t=>t.id===id);
const former=task?.formerOwner?.some(value=>value.toLowerCase()===order.owner.toLowerCase());
const worker=state.workers.find(w=>w.id===order.owner||w.name.toLowerCase()===order.owner.toLowerCase());
if(!worker&&!former)throw Error('Choose an existing worker for the custom order.');
if(!task){task={id,title:types[order.productType]+' · '+order.customer,description:'',assignee:worker.id,due:order.neededBy||shopDay(order.createdAt||at),priority:'normal',recurrence:'none',needsReview:false,link:{type:'order',id:order.id},createdBy:'system',createdAt:at,completedAt:null,status:'todo',waitingReason:'',sourceMessageId:null,nextTaskId:null,history:[{at,by:'system',text:'Task created from customer order'}]};s.tasks.unshift(task);}
if(!former){task.assignee=worker.id;delete task.formerOwner;}
task.due=order.neededBy||shopDay(order.createdAt||at);task.description=supplierText(order)+'\n\nINTERNAL ORDER INFORMATION\n'+taskInformation(order)+'\nSupplier: '+(order.supplier||'Not selected')+'\nProgress: '+(['dispatched','partial','received','notified','collected'].includes(order.status)?order.status:order.supplierReadyAt?'Ready at supplier':order.confirmedAt?'Confirmed by supplier':order.status)+'\nPrepare the supplier order and follow the delivery. Completing this task does not mark the goods received.';s.version++;return s;}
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
const model={editHistoryText,hebrewDeadline,shopDay,suppliers,types,specs,normalizePayment,setPrice,changeStatus,normalize,details,supplierText,taskInformation,progress,followup,syncTask};if(typeof module!=='undefined'&&module.exports)module.exports=model;else root.CustomOrders=model;
})(globalThis);
