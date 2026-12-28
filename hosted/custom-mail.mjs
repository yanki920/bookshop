// Only messages with verified headers and folder direction reach this parser.
// Never base a lifecycle change on quoted mail, an attachment name or a price.
export const supplierAddresses = {
  stamp:['fs@fego.be'],
  plate:['chaimbs@gmail.com'],
  bag:['orders@mefoarjudaica.com','no-reply@mefoarjudaica.com','artwork@mefoarjudaica.com']
};
const tidy = s=>String(s??'').normalize('NFKC').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,'').trim();
function currentText(value) {
  const lines=tidy(value).split(/\r?\n/), keep=[];
  for(const [i,line] of lines.entries()){
    if(/^\s*(?:>|--\s*$|_{5,}|-{3,}\s*(?:Original Message|Forwarded message)|(?:From|Van|Sent|De):\s|בתאריך .*כתב)/iu.test(line))break;
    if(/^\s*(?:On |Op |Le )/i.test(line)&&/(?:wrote\s*:|schreef\b|a écrit\s*:)/i.test(lines.slice(i,i+3).join(' ')))break;
    keep.push(line.trim().replace(/^\*{1,2}([^*\n]+)\*{1,2}$/,'$1'));
  }
  return keep.join('\n').replace(/\n{2,}/g,'\n').trim();
}
function orderSent(type,body,subject,ref){
  if(!body||/^(?:re|fw|fwd|aw):/i.test(subject))return false;
  const text=body.replace(/\s+/g,' ');
  if(/\?|(?:\b(?:price|quote|quotation|cancel|correct|design only|please advise|hoeveel|prijs|offerte|any stamps ready)\b)/i.test(text))return false;
  // Tiferes asks to hear *when* the bag or plate is ready in its order email.
  if(ref&&/\bplease make the following order:\s*TF-\d{4,12}\b/i.test(text))return true;
  if(/\bwhen\b/i.test(text))return false;
  if(ref&&/\b(?:please (?:make|place)|order details|please produce|we would like to order)\b/i.test(text))return true;
  if(type==='stamp')return /\b\d{4}\s+\d{1,3}[-/]\d{1,3}\s+[\p{L}]/u.test(text);
  if(type==='bag')return /\b(?:bmx|txl|tbxl)\s+[a-z0-9-]{3,16}\b\s+.{2,}/i.test(text);
  return /\b(?:sampl[e]?|sampel|model|plate|style name)\s*[:;\-]?\s*.{2,}\s+.{2,}/i.test(text);
}
function supplierStage(type,body,subject,attachments){
  if(type==='plate')return '';
  const text=body.replace(/\s+/g,' ');
  if(!text||/\b(?:out of office|auto(?:matic)? reply|afwezig|automatisch antwoord)\b/i.test(subject))return '';
  if(/\b(?:not yet|not ready|isn't ready|is not|nog niet|niet klaar|cancelled|canceled|geannuleerd|will (?:be|have it) ready|almost ready|ready (?:tomorrow|next week)|can you confirm)\b/i.test(text))return '';
  if(type==='stamp'){
    if(/\b(?:uw (?:bestelling|stempel) (?:ligt|staat|is) klaar voor (?:afhaling|ophaling)|your (?:order|stamp) is ready for (?:collection|pick[ -]?up))\b/i.test(text))return 'ready';
    if(/\b(?:zie |de |een |aangepaste )?(?:proefdruk|drukproef)\s+(?:in|als)\s+(?:de |een )?bijlage\b/i.test(text)||
       (attachments&&/\b(?:proefdruk|drukproef|proof)\b/i.test(text)&&/\b(?:goedkeuring|goedkeuren|approve|approval|bijlage|attached)\b/i.test(text)))return 'proof';
  }else{
    if(/\b(?:is|are) ready (?:to (?:be )?ship(?:ped)?|for (?:shipping|collection|pickup))\b/i.test(text)&&
       !/\b(?:when|whether|if)\b.{0,60}\bready\b/i.test(text)&&!/\bready\b[^.!\n]{0,35}\?/i.test(text))return 'ready';
    if(attachments&&/\b(?:a proof for your order|attached (?:is )?(?:your |the )?proof)\b/i.test(text)&&/\b(?:approve|approval|review)\b/i.test(text))return 'proof';
    if(/\b(?:order (?:has been |is )?(?:received|confirmed)|we (?:have )?received your order)\b/i.test(text)&&
       !/\b(?:no|never|if|when|once|not|after)\b.{0,48}\b(?:received|confirmed)\b|\b(?:received|confirmed)(?: your order)?\s*\?/i.test(text))return 'confirmed';
  }
  if(/\b(?:your (?:order|parcel|package|bag) (?:has been|was) (?:dispatched|shipped|sent)|uw bestelling (?:is|werd) verzonden)\b/i.test(text))return 'dispatched';
  return '';
}

export function parseCustomMail(m){
  const supplierEmail=tidy(m.supplierEmail).toLowerCase(),type=m.productType;
  if(!Object.hasOwn(supplierAddresses,type)||!supplierAddresses[type].includes(supplierEmail)||
     !['sent','received'].includes(m.direction)||!m.id||!m.threadId||!m.mailbox||!Number.isFinite(m.receivedAt))return null;
  const subject=tidy(m.subject), body=currentText(m.text);
  if(!body||/^(?:fw|fwd):/i.test(subject))return null;
  const text=(subject+'\n'+body).trim(),references=[...new Set(text.toUpperCase().match(/\bTF-\d{4,12}\b/g)||[])];
  if(references.length>1)return null;
  const shopReference=references[0]||'';
  let stage='';
  if(m.direction==='sent'){
    if(type!=='plate'&&/^(?:good|ok(?:ay)?|approved|approved thanks|goedgekeurd|akkoord|goed|please proceed)[ .!,]*$/i.test(body))stage='approved';
    else if(orderSent(type,body,subject,shopReference))stage='sent';
  }else stage=supplierStage(type,body,subject,!!m.attachmentNames?.length);
  if(!stage)return null;
  const supplierReference=type==='bag'?(text.match(/\b(?:Reference\s*#\s*|proof from Mefoar\s*[—-]\s*order\s+)(\d{4,12})\b/i)?.[1]||''):'';
  const itemCode=type==='bag'?(body.match(/\bitem\s*#\s*([A-Za-z0-9-]{3,32})\b/i)?.[1]||''):'';
  // Keep just the matching portion in the encrypted scan cache.
  const excerpt=stage==='sent'||(type==='bag'&&stage==='ready')?text.slice(0,1800):shopReference;
  return {id:m.id,threadId:m.threadId,mailbox:m.mailbox,receivedAt:m.receivedAt,direction:m.direction,
    supplierEmail,productType:type,stage,shopReference,supplierReference,itemCode,text:excerpt,
    rfcMessageId:m.rfcMessageId||'',inReplyTo:m.inReplyTo||''};
}
