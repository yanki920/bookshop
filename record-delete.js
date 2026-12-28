'use strict';
// Each screen passes the record it actually rendered, including its version.
// These actions are only for staff with an owner session on this device.
window.recordDelete=(()=>{
  const owner=()=>authUser?.role==='manager'&&!authIsDemo;
  const endpoint='/api/auth/delete-record';
  function control(label,prepare,after){
    const button=document.createElement('button');
    button.type='button';
    button.className='order-delete-link';
    button.textContent=label;
    if(!owner()){
      button.textContent+=' · Owner only';
      button.title='Sign in as Shop owner to use this action.';
      button.disabled=true;
      return button;
    }
    button.onclick=async()=>{
      button.disabled=true;
      let saved=false;
      try{
        const {input,question}=await prepare();
        if(!button.isConnected||!confirm(question+'\n\nThis cannot be undone.'))return;
        const result=await api(endpoint,input);
        if(!result.deleted)throw Error('No item was deleted. Refresh and try again.');
        saved=true;
        await after();
        toast('Deleted');
      }catch(error){
        alert(saved?'Deleted. Refresh this page to see the change.':error.message);
      }finally{if(button.isConnected)button.disabled=saved;}
    };
    return button;
  }
  function order(item){
    const rows=document.querySelectorAll('#detail-content .timeline .event');
    // Old entries mix system history and free text without a type. Never
    // remove a payment or delivery event based on its text.
    (item.history||[]).forEach((entry,index)=>{
      if(entry.kind!=='note')return;
      const row=rows[item.history.length-1-index];
      if(!row||row.querySelector('.order-delete-link'))return;
      row.append(control('Delete note',()=>({
        input:{kind:'note',id:item.id,version:item.version,index},
        question:'Delete this note from '+item.reference+'?\n\n'+entry.text.slice(0,180)
      }),async()=>{
        await load();
        if($('#detail-dialog').open&&currentId===item.id){
          showDetail(item.id);
          const history=$('#detail-content .timeline')?.closest('details');
          if(history)history.open=true;
        }
      }));
    });
  }
  async function reloadInvoice(item,showLabels=false){
    hostedInvoicesRevision=null;
    await load();
    await refreshInvoices();
    if($('#invoice-dialog').open){
      if(showLabels)await openInvoiceLabels(item.id);
      else openInvoice(item.id);
    }
  }
  function labels(item,allocation){
    const table=$('#invoice-content .packing-table');
    if(!table||!allocation.rows.length)return;
    const heading=document.createElement('th');
    heading.textContent='Actions';
    table.tHead.rows[0].append(heading);
    allocation.rows.forEach((row,index)=>{
      table.tBodies[0].rows[index].insertCell().append(control('Delete link',()=>({
        input:{kind:'label',id:item.id,version:item.version,allocationVersion:allocation.version,
          rowId:row.id,reference:row.orderReference,reserved:row.reserved},
        question:'Remove '+row.reserved+' sticker(s) for '+(row.orderReference||row.customer)+' from invoice '+item.number+
          '?\n\nThe customer order and any previous receipts stay unchanged.'
      }),()=>reloadInvoice(item,true)));
    });
  }
  function invoice(item,evidence){
    const header=$('#invoice-content .modal-heading');
    if(!header||header.querySelector('.order-delete-link'))return;
    header.insertBefore(control('Delete invoice',async()=>{
      const base={kind:'invoice',id:item.id,version:item.version};
      const info=await api(endpoint,{...base,preview:true});
      return {
        input:{...base,allocationVersion:info.allocationVersion},
        question:'Delete invoice '+item.number+' from '+item.supplier+'?\n\n'+
          'This removes the checklist, attachments and '+info.labels+' label assignment(s). '+
          'Customer orders and previously recorded receipts stay unchanged.'
      };
    },async()=>{
      $('#invoice-dialog').close();
      hostedInvoicesRevision=null;
      await load();
      await refreshInvoices();
      render();
    }),header.querySelector('.close'));
    const remove=(label,kind,index,question)=>control(label,()=>({
      input:{kind,id:item.id,version:item.version,index},
      question:question+'\n\nThe invoice will reopen. Unsaved edits will be lost.'
    }),()=>reloadInvoice(item));
    const rows=document.querySelectorAll('#invoice-content .timeline .event');
    item.history.forEach((entry,index)=>{
      if(entry.text.startsWith('Supplier follow-up: '))
        rows[item.history.length-1-index]?.append(remove('Delete note','invoiceNote',index,
          'Delete this supplier follow-up?\n\n'+entry.text.slice(0,180)));
    });
    if(item.originalFile)$('#invoice-content a[download]')?.after(remove('Delete attachment','invoiceFile',null,
      'Remove the original file from invoice '+item.number+'? The checklist will stay.'));
    const photos=[item,...item.reviews].flatMap(set=>set.lines.flatMap(line=>line.photos));
    document.querySelectorAll('#invoice-content .evidence-photo').forEach((img,index)=>{
      if(img.getAttribute('src')===photos[index]?.data)img.after(remove('Delete photo','invoicePhoto',index,
        'Delete this damage photo from the checklist and all saved checks on this invoice?'));
    });
    // Newly attached photos can be taken back before saving the checklist.
    if(evidence&&item.status==='checking')document.querySelectorAll('#invoice-content .invoice-photos').forEach(box=>{
      const pending=evidence.get(box.closest('[data-invoice-line]').dataset.invoiceLine);
      new MutationObserver(records=>{
        for(const change of records)for(const img of change.addedNodes){
          if(img.tagName!=='IMG')continue;
          const file=pending.find(p=>p.data===img.getAttribute('src'));
          if(!file)continue;
          const button=document.createElement('button');
          button.type='button';
          button.className='order-delete-link';
          button.textContent='Remove photo';
          button.onclick=()=>{
            const index=pending.indexOf(file);
            if(index>=0)pending.splice(index,1);
            img.remove();
            button.remove();
          };
          img.after(button);
        }
      }).observe(box,{childList:true});
    });
  }
  function suppliers(){
    const form=$('#connections-dialog .form-body');
    if(!form)return;
    form.querySelector('[data-manage-suppliers]')?.remove();
    const section=document.createElement('details');
    section.dataset.manageSuppliers='';
    const summary=document.createElement('summary');
    summary.textContent='Manage suppliers ('+supplierCatalog.length+')';
    section.append(summary);
    for(const entry of [...supplierCatalog].sort((a,b)=>a.name.localeCompare(b.name))){
      const row=document.createElement('div');
      row.className='card-heading';
      const name=document.createElement('span');
      name.dir='auto';
      name.textContent=entry.name;
      row.append(name,control('Delete supplier',()=>({
        input:{kind:'supplier',id:entry.id,name:entry.name,email:entry.email,productTypes:entry.productTypes},
        question:'Delete '+entry.name+' from the supplier list?\n\nExisting orders and invoices keep their supplier name.'
      }),async()=>{
        supplierCatalog=supplierCatalog.filter(s=>s.id!==entry.id);
        refreshSupplierInputs();
        suppliers();
        form.querySelector('[data-manage-suppliers]').open=true;
        if(['orders','stamps','plates','bags'].includes(view))render();
      }));
      section.append(row);
    }
    form.prepend(section);
  }
  function workers(){
    if(!owner()||view!=='accounts')return;
    function append(row,id,name){
      if(!id||id===authUser.id||row.querySelector('.order-delete-link'))return;
      row.append(control('Delete worker',()=>({
        input:{kind:'worker',id,name},
        question:'Delete the account for '+name+'?\n\n'+
          'All sessions will end. Their tasks become unassigned. Their private chats will close. '+
          'Orders, group messages and task history stay on file.'
      }),async()=>{
        teamWorkspace=null;
        await load();
        await renderAccounts();
      }));
    }
    document.querySelectorAll('#content [data-worker-pin]').forEach(form=>
      append(form,form.dataset.workerPin,form.querySelector('strong').textContent));
    if(!hostedStorage)document.querySelectorAll('#content tbody tr').forEach(row=>
      append(row.cells[2],row.cells[1].textContent,row.cells[0].textContent));
  }
  return {order,invoice,labels,suppliers,workers};
})();
