import {createHash} from 'node:crypto';

// The same supplier invoice may arrive in multiple accounts, on a second
// email or under another filename. A deleted invoice must stay deleted.
export function tradeInvoiceKey({supplier,number}={}){
  const vendor=String(supplier||'').toLowerCase().replace(/[^a-z]/g,'');
  if(!/^lehmann?s(?:wholesalebooks)?(?:ltd|limited)?$/.test(vendor))return null;
  const match=/^(?:INV(?:OICE)?[\s#.:/-]*)?(\d{4,12})$/i.exec(String(number||'').trim());
  return match?'trade-invoice-'+createHash('sha256').update('Lehmanns:'+match[1]).digest('hex'):null;
}
export function sameInvoice(a,b){
  const key=tradeInvoiceKey(a);
  return key?key===tradeInvoiceKey(b):
    a.supplier.trim().toLowerCase()===b.supplier.trim().toLowerCase()&&
    a.number.trim().toLowerCase()===b.number.trim().toLowerCase();
}

export const tradeMailStatusId='lehmanns-invoice-mail-v1';
export function tradeMailSummary(state){
  if(!state)return {checkedAt:null};
  const {checkedAt,connected,configured,errors,review,pending,readOnly,imported,found}=state;
  return {checkedAt,connected,configured,errors,review,pending,readOnly,imported,found};
}
