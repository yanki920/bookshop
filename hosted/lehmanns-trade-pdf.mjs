import InvoiceImport from '../invoice-import.js';

// Match the text geometry used by the shop's manual invoice preview. This
// path never renders images, runs OCR or loads a URL supplied by an email.
async function readPages(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > 4000000 ||
      Buffer.from(bytes.subarray(0,5)).toString('ascii') !== '%PDF-')
    throw Error('Expected a supplier PDF of up to 4 MB.');
  const [pdf,worker] = await Promise.all([
    import('../vendor/pdf.min.mjs'),import('../vendor/pdf.worker.min.mjs')
  ]);
  // Use PDF.js's in-process worker, including when bundled as a function.
  globalThis.pdfjsWorker = worker;
  const task=pdf.getDocument({data:new Uint8Array(bytes),isEvalSupported:false,
    disableFontFace:true,useSystemFonts:false,useWorkerFetch:false,enableXfa:false,
    stopAtErrors:true,verbosity:0});
  try {
    const doc=await task.promise;
    if (!doc.numPages || doc.numPages>5) throw Error('Unsupported invoice length.');
    const pages=[];
    for (let n=1;n<=doc.numPages;n++) {
      const page=await doc.getPage(n);
      const {items}=await page.getTextContent();
      if (items.length>12000) throw Error('Too many PDF text fragments.');
      const rows=[];
      for (const item of items) {
        if (!item.str?.trim()) continue;
        const [, , , ,x,y]=item.transform;
        let row=rows.find(r=>Math.abs(r.y-y)<3);
        if (!row) {row={y,items:[]};rows.push(row);}
        row.items.push({x,text:item.str});
      }
      pages.push(rows.sort((a,b)=>b.y-a.y).map(r=>r.items.sort((a,b)=>a.x-b.x)
        .map(w=>w.text).join('  ')).join('\n'));
      page.cleanup();
    }
    return pages;
  } catch {
    throw Error('The complete supplier PDF could not be read.');
  } finally {
    await task.destroy();
  }
}

const header=/^item no\.? ordered sent description retail\b/i;
const supplier=/\blehmann?['’]?s wholesale books\b/i;
const end=/^(?:sub[ -]?total|grand total|total\b|vat\b|tax\b|balance\b|amount due|payment\b|bank\b|iban\b)/i;
const prices=/(?:^|\s)(?:[\d,]+\.\d{2,4} ){4}[\d,]+\.\d{2}$/;
const vatSummary=/^\d{1,3}(?:\.\d{1,2})?%?(?: [\d,]+\.\d{2}){2,4}$/;

export async function readTradeInvoice(bytes) {
  return parseTradePages(await readPages(bytes));
}

export function parseTradePages(pageTexts) {
  if (!pageTexts.length || pageTexts.length>5) throw Error('Unsupported invoice length.');
  const pages=pageTexts.map(page=>page.split(/\r?\n/).map(line=>line
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,'').replace(/\s+/g,' ').trim()).filter(Boolean));
  if (pages.some(page=>!page.length || page.some(line=>line.length>3000))) throw Error('Unreadable invoice page.');
  const text=pages.flat().join('\n');
  if (text.length>1000000 || /\b(?:credit (?:note|memo)|commercial invoice|pro[ -]?forma|quotation)\b/i.test(text))
    throw Error('Expected a final trade invoice.');
  const first=pages[0].slice(0,pages[0].findIndex(l=>header.test(l))).join('\n');
  if (!supplier.test(first) || !/\binvoice\b/i.test(first) || !/\btiferes\b/i.test(first))
    throw Error('Unverified supplier or shop invoice layout.');
  const numbers=new Set([...text.matchAll(/\bINV[ -]?(\d{4,12})\b/gi)].map(m=>'INV'+m[1]));
  if (numbers.size!==1 || !/\bINV[ -]?\d{4,12}\b/i.test(first)) throw Error('Unclear supplier invoice number.');
  const number=[...numbers][0];
  const dateLine=first.split('\n').find(line=>/\binvoice date\s*[:#]?\s*\d/i.test(line));
  const {invoiceDate}=InvoiceImport.parse(dateLine||first);
  if (!invoiceDate) throw Error('Unclear supplier invoice date.');
  // Keep a PO hint only for a single, complete customer reference. Do not
  // attribute a mixed pallet to the first PO in a list.
  const refs=first.split('\n').filter(line=>/\bcustomer ref(?:erence)?\b/i.test(line));
  const ref=refs.length===1 && /\bcustomer ref(?:erence)?\.?\s*:\s*#?(LB\d{4,12})(?: - pallet)?$/i.exec(refs[0])?.[1];

  // An interactive upload may let a worker repair a partial table. The
  // automatic reader must account for every shipped line or defer the PDF.
  const rows=[];
  let omitted=0;
  for (const [index,page] of pages.entries()) {
    const start=page.findIndex(l=>header.test(l));
    let linesOnPage=0,ended=false;
    for (const line of page) {
      const marker=/\bpage\s+(\d+)\s*(?:of|\/)\s*(\d+)\b/i.exec(line);
      if (marker && (+marker[1]!==index+1 || +marker[2]!==pages.length))
        throw Error('Incomplete supplier invoice.');
    }
    const totalsPage=index>0 && index===pages.length-1 &&
      page.slice(start+1).some(s=>/\b(?:subtotal|total|balance)\b/i.test(s));
    if (start<0) {
      if (totalsPage && !page.some(s=>prices.test(s)||/^\S+ \d+ \d+ /.test(s))) continue;
      throw Error('Missing trade invoice table.');
    }
    for (const line of page.slice(start+1)) {
      if (end.test(line)) {ended=true;continue;}
      // Freight is priced like a book but has no item code. The tax table
      // starts with a numeric VAT rate and includes decimal amounts only.
      if (/^shipping \d+ \d+ /i.test(line) && prices.test(line)) continue;
      if (ended && vatSummary.test(line)) continue;
      if (!prices.test(line) && !/^\d+\s/.test(line) && !/^\S+ \d+ \d+ /.test(line)) continue;
      const candidate=/^(\d{1,12}) (\d+) (\d+) (.+)$/.exec(line);
      if (!candidate || !prices.test(line) || ended || +candidate[3]>10000)
        throw Error('Unrecognised or incomplete trade invoice row.');
      linesOnPage++;
      if (+candidate[3]===0) {omitted++;continue;}
      const code=candidate[1];
      // The existing browser parser requires four digits. Restore the exact
      // supplier code after parsing so e.g. 12 and 0012 remain distinct.
      rows.push({code,sent:+candidate[3],text:code.padStart(4,'0')+line.slice(code.length)});
      if (rows.length>200) throw Error('Too many supplier invoice rows.');
    }
    // Lehmanns sometimes prints a final page with a repeated column header
    // and totals only. Total Qty may include ordered copies that were not sent.
    if (!linesOnPage && !totalsPage) throw Error('Incomplete supplier invoice page.');
  }
  if (!rows.length) throw Error('No shipped items on this invoice.');
  const table=['Lehmans Wholesale Books','Item No Ordered Sent Description Retail',...rows.map(r=>r.text)];
  const parsed=InvoiceImport.parse(table.join('\n'));
  if (parsed.lines.length!==rows.length) throw Error('Incomplete supplier invoice lines.');
  const lines=parsed.lines.map(({quantity,title,sourceLine},i)=>{
    const {sent,code}=rows[i];
    if (sourceLine!==i+3 || quantity!==sent || title.length>500)
      throw Error('Unclear shipped quantities.');
    return {code,title:title==='Item '+code.padStart(4,'0')?'Item '+code:title,quantity};
  });
  return {number,invoiceDate,supplier:'Lehmanns',lines,
    ...(ref?{supplierReferences:[ref.toUpperCase()]}:{}),
    warnings:omitted?['Rows with zero sent copies were excluded.']:[]};
}
