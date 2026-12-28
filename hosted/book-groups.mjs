import {randomUUID} from 'node:crypto';
import {HostedError} from './store.mjs';
import {newOrder} from './orders.mjs';
import {deleteOrder} from './delete-order.mjs';

// The standalone trial embeds this factory so book handling stays identical
// across Netlify, the SQLite server and the browser-only trial.
export function createBookOperations({randomUUID,HostedError,newOrder,deleteOrder}) {
  // Every line keeps its own durable TF reference for supplier mail, receipts,
  // labels, payments and corrections. The group survives deleting its first line.
  const contactFields=['customer','phone','email','location','channel'];
  const conflict=()=>new HostedError('This order has changed. Reload and review its books before trying again.',409);
  const isBook=o=>o.kind==='Customer' && (!o.productType || o.productType==='book');
  const members=(orders,anchor)=>orders.filter(o=>!o.deleted && (o.groupId||o.id)===(anchor.groupId||anchor.id))
    .sort((a,b)=>a.lineNumber-b.lineNumber);
  const pick=(source,keys)=>Object.fromEntries(keys.filter(key=>Object.hasOwn(source,key)).map(key=>[key,source[key]]));

  function findBook(orders,id) {
    const anchor=orders.find(o=>!o.deleted && o.id===id);
    if (!anchor) throw new HostedError('Order not found.',404);
    if (!isBook(anchor)) throw new HostedError('Select a customer book order.');
    return anchor;
  }

  // Called within one database transaction, including validation of every line.
  function saveBooks(tx,input,anchorId,at,rememberSupplier) {
    const existing=tx.list('orders');
    const anchor=anchorId?findBook(existing,anchorId):null;
    if (anchor && input.version!==anchor.version) throw conflict();
    if (!anchor && !isBook(input)) throw new HostedError('Choose a customer book order.');
    if (!Array.isArray(input.books) || !input.books.length || input.books.length>100)
      throw new HostedError('Add between 1 and 100 books at a time.');
    const previous=anchor?members(existing,anchor):[];
    const shared=pick(anchor||input,[...contactFields,'owner','neededBy','neededByJewish']);
    const groupId=anchor?.groupId||anchor?.id||randomUUID();
    let groupReference=anchor?.groupReference||anchor?.reference;
    let lineNumber=previous.at(-1)?.lineNumber||previous.length;
    const added=[];
    for (const [index,line] of input.books.entries()) {
      if (!line || typeof line!=='object' || Array.isArray(line) || !isBook({kind:'Customer',...line}))
        throw new HostedError('Enter a book for each line.');
      // A shared deposit is counted once, never copied to every title. Added
      // books do not inherit payment from an already paid or collected book.
      const payment=line.payment??(input.payment==='Paid' || index===0?input.payment:'Unpaid')??'Unpaid';
      const depositAmount=line.depositAmount??(index===0 && payment===input.payment?input.depositAmount:0);
      const data={...shared,kind:'Customer',productType:'book',supplier:input.supplier??'',notes:input.notes??'',
        ...pick(line,['book','isbn','erplyCode','quantity','notes','supplier','neededBy','neededByJewish']),
        payment,depositAmount};
      let order;
      try {
        order=newOrder(data,existing,randomUUID(),at);
      } catch (error) {
        throw new HostedError('Book '+(index+1)+': '+error.message);
      }
      groupReference??=order.reference;
      Object.assign(order,{groupId,groupReference,lineNumber:++lineNumber});
      existing.push(order);
      added.push(order);
    }
    if (anchor) {
      Object.assign(anchor,{groupId,groupReference,lineNumber:anchor.lineNumber||1});
      anchor.version++;
      anchor.history.push({at,by:anchor.owner,text:'Added '+added.map(o=>o.reference).join(', ')+' to order '+groupReference});
      tx.put('orders',anchor.id,anchor);
    }
    for (const order of added) {
      tx.put('orders',order.id,order);
      rememberSupplier(order.supplier);
    }
    return {...added[0],books:[...previous,...added]};
  }

  // Propagate corrections to the common contact details without copying any
  // per-book progress, quantities, payment or article identifiers.
  function syncBookContacts(tx,previous,order,at) {
    if (!previous.groupId) return;
    if (!isBook(order)) throw new HostedError('Books in one order must stay customer books.');
    const changed=contactFields.filter(key=>previous[key]!==order[key]);
    if (!changed.length) return;
    for (const sibling of members(tx.list('orders'),previous)) {
      if (sibling.id===previous.id) continue;
      Object.assign(sibling,pick(order,changed));
      sibling.version++;
      sibling.history.push({at,by:order.owner,text:'Customer details updated for '+order.groupReference});
      tx.put('orders',sibling.id,sibling);
    }
  }

  function deleteBookGroup(tx,input,id,at) {
    const orders=tx.list('orders');
    const anchor=findBook(orders,id);
    const lines=members(orders,anchor);
    const versions=input.versions;
    // Reject stale lists, including a new book added on another till or a
    // collected line hidden by the current screen's filter.
    if (!versions || typeof versions!=='object' || Array.isArray(versions) ||
        Object.keys(versions).length!==lines.length || lines.some(o=>versions[o.id]!==o.version)) throw conflict();
    for (const line of lines) {
      const changes=deleteOrder(line,versions[line.id],tx.list('allocations'),tx.list('invoices'),tx.get('team','workspace'),at);
      tx.put('orders',line.id,changes.marker);
      for (const allocation of changes.allocations) tx.put('allocations',allocation.invoiceId,allocation);
      for (const invoice of changes.invoices) tx.put('invoices',invoice.id,invoice);
      if (changes.team) tx.put('team','workspace',changes.team);
    }
    return {deleted:true,groupId:anchor.groupId||anchor.id,ids:lines.map(o=>o.id)};
  }

  return {saveBooks,deleteBookGroup,syncBookContacts};
}

export const {saveBooks,deleteBookGroup,syncBookContacts}=createBookOperations({randomUUID,HostedError,newOrder,deleteOrder});
