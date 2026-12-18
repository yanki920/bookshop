(function(root){'use strict';
const qtyLabel=/^(?:qty|quantity|quantiteit|aantal|qte|qt[eé])(?:\b|\.)|^כמות(?:\s|$)/i;
const titleLabel=/(?:description|title|product|item description|omschrijving|designation|désignation|תיאור|שם הספר|פריט)/i;
const codeLabel=/^(?:sku|isbn|code|item|product code|article|art\.?\s*no|מק[״"׳']?ט|קוד)/i;
const financial=/^(?:sub[ -]?total|grand total|total(?:\s|:|$)|vat\b|tax\b|balance\b|amount due|discount\b|shipping\b|carriage\b|postage\b|סה[״"]?כ|מע[״"]?מ|לתשלום|payment\b|bank\b|iban\b|page\s+\d)/i;
function columns(line){return line.trim().split(/\s{2,}|\t/).filter(Boolean);}
function dateISO(value){let m=value.match(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/);let y,mo,d;if(m)[,y,mo,d]=m;else{m=value.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})\b/);if(!m)return '';[,d,mo,y]=m;}const result=[y,mo.padStart(2,'0'),d.padStart(2,'0')].join('-');return Number.isFinite(Date.parse(result))&&new Date(result).toISOString().slice(0,10)===result?result:'';}
// Lehman's trade invoice prints ordered and shipped quantities side by side.
// Wrapped descriptions can sit between two rows. Keep those for manual review.
function readSentRows(source, warnings) {
  const entries = [];
  let active = false;
  for (const [index, raw] of source.entries()) {
    const line = raw.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
    if (/^item\s+no\.?\s+ordered\s+sent\s+description\s+retail\b/i.test(line)) {
      active = true;
      continue;
    }
    if (!active) continue;
    if (financial.test(line)) {
      active = false;
      continue;
    }
    const row = /^(\d{4,12})\s+(\d+)\s+(\d+)\s+(?:(.*?)\s+)?(?:[\d,]+\.\d{2,4}\s+){4}[\d,]+\.\d{2}$/.exec(line);
    if (!row) {
      if (/^\d{4,12}\s/.test(line)) warnings.push('Review unrecognised item row on line '+(index+1)+'.');
      continue;
    }
    const [, code, , sent, description] = row;
    const quantity = Number(sent);
    if (!quantity || quantity > 10000) {
      warnings.push('Item '+code+': verify sent quantity '+sent+'; excluded from checklist.');
      continue;
    }
    entries.push({code, title:description || 'Item '+code, quantity, sourceLine:index+1});
    if (entries.length > 200) throw Error('Split invoices with more than 200 items into smaller files.');
  }
  if (entries.length) warnings.unshift('Quantities use Sent. Check all titles against the PDF; wrapped descriptions may be incomplete.');
  return entries;
}
function parse(text,{tableText}={}){if(typeof text!=='string'||text.length>1000000)throw Error('Invoice text is too large.');const source=text.replace(/\r/g,'').split('\n').map(s=>s.replace(/\u00a0/g,' '));const nonempty=source.filter(s=>s.trim());const metadata=nonempty.slice(0,60).join('\n');let supplier=metadata.match(/\b(Lehmann'?s|Friedman|Sifrei|Mefoar|Fego|Chaim Burich Zilberman)\b/i)?.[1]||'';if(!supplier)supplier=nonempty.slice(0,12).map(s=>s.trim()).find(s=>/\b(?:Ltd|Limited|LLC|BV)\b/i.test(s)&&!/^Tiferes/i.test(s))||'';let number=metadata.match(/(?:invoice|factuur|rechnung|חשבונית)(?:\s*(?:number|no\.?|nr\.?|ref\.?|מספר|מס[׳״"]?|#))?\s*[:#]\s*([A-Z0-9][A-Z0-9_./-]*)/i)?.[1]||'';const dateLine=nonempty.find(s=>/(?:invoice date|date|datum|factuurdatum|תאריך)/i.test(s))||'';let invoiceDate=dateISO(dateLine);const invoiceHeader=nonempty.findIndex(s=>/(?:invoice\s*(?:no\.?|number)|tax date)/i.test(s));if(invoiceHeader>=0){const candidates=nonempty.slice(invoiceHeader+1,invoiceHeader+4);for(const candidate of candidates){const foundDate=dateISO(candidate);if(foundDate){if(!invoiceDate)invoiceDate=foundDate;const tail=candidate.trim().match(/(?:\s|^)([A-Z0-9][A-Z0-9_./-]*)$/);if(!number&&tail&&!/[/]/.test(tail[1]))number=tail[1];break;}}}if(tableText)source.splice(0,source.length,...tableText.split('\n'));const lines=[],warnings=[];let header=null,foundHeader=false;
for(let i=0;i<source.length;i++){const raw=source[i],trimmed=raw.trim();if(!trimmed)continue;const cells=columns(raw);let qi=cells.findIndex(c=>qtyLabel.test(c)),ti=cells.findIndex(c=>titleLabel.test(c));if(qi>=0&&ti>=0&&qi!==ti){header={qty:qi,title:ti,code:cells.findIndex(c=>codeLabel.test(c)&&!titleLabel.test(c)),count:cells.length,compact:/^(?:qty|quantity)\s+(?:item|code|sku|isbn)\s+(?:description|title)\s+(?:rate|price).*\b(?:amount|total)\b/i.test(trimmed)};foundHeader=true;continue;}
if(financial.test(trimmed)){header=null;continue;}if(!header)continue;
if(/^[-=_ ]+$/.test(trimmed))continue;
let q,title,code;
if(header.compact){const match=trimmed.match(/^(\d+(?:[.,]0+)?)\s+(\S+)\s+(.+?)\s+[£€$]?[\d.,]+[.,]\d{2}\s+[£€$]?[\d.,]+[.,]\d{2}(?:\s+\S+)?$/);if(!match){warnings.push('Review invoice text line '+(i+1)+': '+trimmed.slice(0,160));continue;}q=match[1];code=match[2];title=match[3].trim();}
else{if(cells.length<header.count||!cells[header.qty]||!cells[header.title]){if(/[0-9]/.test(trimmed)||trimmed.length>20)warnings.push('Review invoice text line '+(i+1)+': '+trimmed.slice(0,160));continue;}q=cells[header.qty].trim();title=cells[header.title].trim();code=header.code>=0?cells[header.code].trim():'';}
const quantity=/^\d+(?:[.,]0+)?$/.test(q)?Number(q.replace(',','.')):NaN;if(!Number.isInteger(quantity)||quantity<1||quantity>10000||!/[\p{L}]/u.test(title)||financial.test(title)){warnings.push('Could not safely read item/quantity on line '+(i+1)+': '+trimmed.slice(0,160));continue;}
lines.push({code,title,quantity,sourceLine:i+1});if(lines.length>200)throw Error('Split invoices with more than 200 items into smaller files.');}
if(!lines.length && /lehmans\s+wholesale\s+books/i.test(metadata.replace(/[\u200e\u200f\u202a-\u202e]/g,''))){lines.push(...readSentRows(source,warnings));if(lines.length)foundHeader=true;}
if(!foundHeader)warnings.unshift('The item table headings were not recognised. Compare the extracted text with the invoice before creating a checklist.');if(!lines.length)warnings.unshift('No reliable item rows were found. This file needs a clearer image or a supplier-specific layout adjustment.');if(!supplier)warnings.push('Confirm the supplier name.');if(!number)warnings.push('Confirm the invoice number.');if(!invoiceDate)warnings.push('Confirm the invoice date.');return {supplier,number,invoiceDate,lines,warnings:[...new Set(warnings)].slice(0,50),sourceText:text.slice(0,100000)};}
function ocrRows(words){const rows=[];for(const w of words){if(!w.text?.trim())continue;const b=w.bbox,cy=(b.y0+b.y1)/2,h=b.y1-b.y0;let r=rows.find(r=>Math.abs(r.cy-cy)<Math.max(r.h,h)*0.65);if(!r){r={cy,h,words:[]};rows.push(r);}r.words.push(w);}return rows.sort((a,b)=>a.cy-b.cy).map(r=>{const groups=[];for(const w of r.words.sort((a,b)=>a.bbox.x0-b.bbox.x0)){let g=groups.at(-1);if(!g||w.bbox.x0-g.at(-1).bbox.x1>r.h*0.8){g=[];groups.push(g);}g.push(w);}return groups.map(g=>{const txt=g.map(w=>w.text).join(' ');if((txt.match(/[\u0590-\u05ff]/g)||[]).length>(txt.match(/[a-z]/gi)||[]).length)g.reverse();return g.map(w=>w.text.replace(/[\u200e\u200f]/g,'')).join(' ');}).join('  ');}).join('\n');}
const model={parse,ocrRows};if(typeof module!=='undefined'&&module.exports)module.exports=model;else root.InvoiceImport=model;
})(globalThis);
