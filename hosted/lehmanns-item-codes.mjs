// Keep the supplier's SKU separate from a retail barcode. Leading zeroes
// matter for SKUs. Only standardized trade identifiers are converted.
export function sku(value) {
  const text=String(value??'').trim().toUpperCase();
  return /^(?=[A-Z0-9._/-]{2,48}$)[A-Z0-9][A-Z0-9._/-]*$/.test(text) &&
    !/^(?:(?:LB|TF-?)\d+|N\/?A|NONE|UNKNOWN|TBC|TBD)$/.test(text) ? text : '';
}

export function barcode(value) {
  const digits=String(value??'').trim().replace(/[ -]/g,'').toUpperCase();
  if (/^\d{9}[\dX]$/.test(digits)) {
    const sum=[...digits].reduce((n,c,i)=>n+(10-i)*(c==='X'?10:Number(c)),0);
    if (sum%11===0) {
      const base='978'+digits.slice(0,9);
      const check=(10-[...base].reduce((n,c,i)=>n+Number(c)*(i%2?3:1),0)%10)%10;
      return (base+check).padStart(14,'0');
    }
  }
  if (![8,12,13,14].includes(digits.length) || !/^\d+$/.test(digits)) return '';
  const sum=[...digits].reverse().reduce((n,c,i)=>n+Number(c)*(i%2?3:1),0);
  return sum%10===0 ? digits.padStart(14,'0') : '';
}

export function orderCodes(order) {
  const trade=barcode(order.isbn);
  // Older forms stored a free-text ISBN/product code; Erply selections
  // now retain the short product code even when a barcode is also present.
  return {barcode:trade||localBarcode(order.isbn),sku:sku(order.erplyCode)||(!trade?sku(order.isbn):'')};
}

// Shops can print their own barcodes. Keep these literal; never correct
// a failed ISBN/GTIN check or drop a leading digit to turn one into a match.
export function localBarcode(value) {
  const digits=String(value??'').trim();
  return /^\d{8,20}$/.test(digits)?'local:'+digits:'';
}

export function codeComparison(codes,order) {
  const saved=orderCodes(order);
  let match=false;
  for (const type of ['sku','barcode']) {
    if (!codes?.[type] || !saved[type]) continue;
    if (codes[type]!==saved[type]) return 'conflict';
    match=true;
  }
  return match?'match':'unknown';
}

export function mergeCodes(target,extra) {
  for (const type of ['sku','barcode']) {
    if (!extra?.[type]) continue;
    if (target[type] && target[type]!==extra[type]) return false;
    target[type]=extra[type];
  }
  return true;
}
