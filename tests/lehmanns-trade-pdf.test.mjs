import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readTradeInvoice} from '../hosted/lehmanns-trade-pdf.mjs';

// Generate real, entirely fictional PDF pages. The tests exercise both
// extraction and table recognition, with no mail, files or network calls.
function pdf(...pages){
  const objects=['<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids ['+pages.map((_,i)=>(4+i*2)+' 0 R').join(' ')+'] /Count '+pages.length+' >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>'];
  for (const [index,lines] of pages.entries()) {
    const stream='BT /F1 8 Tf 25 740 Td '+lines.map(line=>
      '0 -15 Td ('+line.replace(/[()\\]/g,'\\$&')+') Tj').join('\n')+' ET';
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents '+
      (5+index*2)+' 0 R >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream');
  }
  let source='%PDF-1.4\n',offsets='';
  for (const [i,s] of objects.entries()) {
    offsets+=String(source.length).padStart(10,'0')+' 00000 n \n';
    source+=(i+1)+' 0 obj\n'+s+'\nendobj\n';
  }
  const size=objects.length+1;
  return Buffer.from(source+'xref\n0 '+size+'\n0000000000 65535 f \n'+offsets+
    'trailer\n<< /Size '+size+' /Root 1 0 R >>\nstartxref\n'+source.length+'\n%%EOF');
}
const meta=['Lehmans Wholesale Books','Tax Date      Invoice No.','20/12/2026      INV999901','Tiferes BV'];
const header='Item No.   Ordered   Sent   Description   Retail   Discount   Price   Net   Total';
const line=(code,ordered,sent)=>code+'    '+ordered+'    '+sent+'    Fictional book    5.00    0.00    5.00    0.00    5.00';
const page=(...items)=>[...meta,header,...items,'Subtotal 35.00'];

test('a two-page trade PDF uses Sent, including short and zero-prefixed item codes',async()=>{
  const first=page(line('12',10,2),line('0012',2,2),line('5678',1,0),'Page 1 of 2');
  const second=page(line('100001',3,3),'Page 2 of 2');
  const bytes=pdf(first,second);
  const result=await readTradeInvoice(bytes);
  assert.equal(result.number,'INV999901');
  assert.equal(result.invoiceDate,'2026-12-20');
  assert.equal(result.supplier,'Lehmanns');
  assert.deepEqual(result.lines.map(l=>[l.code,l.quantity]),[['12',2],['0012',2],['100001',3]]);
  assert.equal(result.lines[0].title,'Fictional book');
  assert.ok(result.warnings.length);
  assert.ok(bytes.byteLength);
});

test('18 fictional item lines with 28 shipped copies remain distinct',async()=>{
  const items=Array.from({length:18},(_,i)=>line(String(i%17+3000),3,i<10?2:1));
  const heading=['LEHMANS WHOLESALE BOOKS LTD','INVOICE','Invoice No: INV999902','Invoice Date: 16/12/2026',
    'Tiferes BV','Item No. Ordered Sent Description Retail Disc % Price VAT % Subtotal'];
  const result=await readTradeInvoice(pdf(
    [...heading,...items,line('1000',2,0),line('1001',2,0),'Page 1 Of 2'],
    [...heading,'Total Qty 32','Page 2 Of 2']));
  assert.equal(result.lines.length,18);
  assert.equal(result.lines[0].code,result.lines.at(-1).code);
  assert.equal(result.lines.reduce((n,l)=>n+l.quantity,0),28);
  assert.equal(result.invoiceDate,'2026-12-16');
  assert.equal(result.number,'INV999902');
});

test('a three-page invoice with a totals-only last page and an empty item description',async()=>{
  const first=page(line('1234',1,1),'Page 1 Of 3','TradePeg','20/12/2026 16:14');
  const second=page(line('1234',3,2).replace('Fictional book',''),'Total Qty 4','Page 2 Of 3');
  const last=[...meta,'Total including VAT 10.00','Page 3 Of 3'];
  const result=await readTradeInvoice(pdf(first,second,last));
  assert.deepEqual(result.lines.map(l=>[l.code,l.quantity]),[['1234',1],['1234',2]]);
  assert.equal(result.lines[1].title,'Item 1234');
  await assert.rejects(readTradeInvoice(pdf(first,second,[...last,line('2400',1,1)])));
});

test('only complete single references are retained and freight and VAT are not books',async()=>{
  const invoice=ref=>pdf([...meta,'Customer Ref: '+ref,header,line('0099',5,4),
    'shipping 1 0 1.7000 0.00 1.70 0.00 1.70','Total Qty 5','0 0.00 997.04']);
  const result=await readTradeInvoice(invoice('#LB99992 - Pallet'));
  assert.deepEqual(result.supplierReferences,['LB99992']);
  assert.deepEqual(result.lines.map(l=>l.code),['0099']);
  for (const ref of ['#LB99992, #LB99993','#LB99992 ...','#LB99992,','#LB99'])
    assert.equal((await readTradeInvoice(invoice(ref))).supplierReferences,undefined);
  await assert.rejects(readTradeInvoice(pdf(page(line('0099',5,4),'0 0.00 997.04'))));
  await assert.rejects(readTradeInvoice(pdf(page(line('0099',5,4),'Total Qty 5',line('3210',2,2)))));
});

test('incomplete, unrelated, credit and uncertain documents never create a partial checklist',async()=>{
  const row=line('0123',3,2);
  for(const fixture of [
    Buffer.from('not a PDF'), Buffer.from('%PDF-broken'),pdf(page(row,'Credit Note')),
    pdf(page(row,'Commercial Invoice')),pdf(page(row,'Page 1 of 2')),
    pdf(page(row,'2345 3 bad sent')),pdf(page(row,'ABC 3 2 Fictional book')),
    pdf(page(row,'INV999902')),pdf(page(row),[]),pdf(page(line('5678',1,0))),
    pdf(['Another Supplier',...page(row).slice(1)]),pdf([...meta,'Qty Item Description',row]),
    pdf(page(row).filter(l=>l!=='Tiferes BV')),
    pdf([meta[0],meta[3],'Invoice No INV999901',header,row]),pdf([meta[0],meta[3],'Tax Date 20/12/2026',header,row]),
    pdf(page(row),'123456'.split('')),pdf(...Array(6).fill(page(row)))
  ]) await assert.rejects(readTradeInvoice(fixture));
});
