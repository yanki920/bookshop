import {HostedError} from './store.mjs';

// Keep only the reference and revision marker so other tills remove the row
// and a new sale can never be assigned an old order number.
export function deleteOrder(order,version,allocations,invoices,team,at) {
  if (order.deleted) return null;
  if (order.version!==version) throw new HostedError('Another employee updated this order. Reload and try again.',409);
  const marker={id:order.id,reference:order.reference,version:version+1,deleted:true};
  const changedAllocations=[],changedInvoices=[];
  const linksOrder=row=>row.orderId===order.id || (!row.orderId && row.orderReference===order.reference);
  for (const allocation of allocations) {
    if (!allocation.rows.some(linksOrder)) continue;
    const invoice=invoices.find(i=>i.id===allocation.invoiceId);
    const completed=allocation.completed || invoice?.status==='checked';
    const rows=allocation.rows.flatMap(row=>{
      if (!linksOrder(row)) return [row];
      if (!completed) return [];
      const recorded={...row,orderReference:order.reference};
      delete recorded.orderId;
      return [recorded];
    });
    changedAllocations.push({...allocation,rows,version:allocation.version+1});
    if (invoice) changedInvoices.push({...invoice,version:invoice.version+1,
      linkedOrderCount:new Set(rows.map(r=>r.orderId).filter(Boolean)).size});
  }
  let changedTeam;
  if (team?.tasks.some(t=>t.link?.type==='order' && t.link.id===order.id)) {
    changedTeam=structuredClone(team);
    changedTeam.version++;
    for (const task of changedTeam.tasks.filter(t=>t.link?.type==='order' && t.link.id===order.id)) {
      task.link=null;
      if (task.id==='custom-'+order.id && task.createdBy==='system') {
        task.status='done';
        task.completedAt??=at;
        task.waitingReason='';
        task.description='Order '+order.reference+' deleted.';
        task.title=order.reference+' · Order deleted';
      }
    }
  }
  return {marker,allocations:changedAllocations,invoices:changedInvoices,team:changedTeam};
}
