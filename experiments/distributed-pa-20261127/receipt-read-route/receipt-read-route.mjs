/** Offline bridge readback planner. Exports no transport or write action. */
const CONTEXT = ['source_id','project_id','task_id','run_id','branch_id','thread_id'];
const sameContext = (a,b) => CONTEXT.every(k => typeof a?.[k] === 'string' && a[k] && a[k] === b?.[k]);
const sameAuthority = (a,b) => ['source','account','authorizationRevision'].every(k => a?.[k] !== undefined && a[k] !== '' && a[k] === b?.[k]);
const pending = reason => ({state:'awaiting_evidence',reason});

export function planReceiptRead(record, selected, authority, tools) {
  if (record?.kind === 'command' && selected?.kind === 'command') return pending('no_command_reader');
  if (record?.kind !== 'source_response' || selected?.kind !== record.kind ||
      typeof record.receiptId !== 'string' || !record.receiptId || selected.receiptId !== record.receiptId ||
      !sameContext(record.context,selected.context)) return pending('original_response_missing');
  if (authority?.verified !== true || authority.source !== record.context.source_id ||
      !Number.isSafeInteger(authority.authorizationRevision) || authority.authorizationRevision < 1 ||
      !sameAuthority(record.authority,authority) || !Array.isArray(authority.scopes) ||
      authority.scopes.length !== 1 || authority.scopes[0] !== 'pa:receipt')
    return pending('read_authority_unconfirmed');
  const announced=(Array.isArray(tools)?tools:[]).filter(t=>t?.name==='bridge_response_receipt');
  if (announced.length!==1) return pending('reader_unconfirmed');
  const t=announced[0], props=t.inputSchema?.properties, scopes=t.securitySchemes?.[0]?.scopes;
  if (t.annotations?.readOnlyHint!==true || t.annotations?.openWorldHint!==false ||
      t.inputSchema?.type!=='object' || t.inputSchema?.additionalProperties!==false ||
      Object.keys(props??{}).join(',')!=='receipt_id' || props.receipt_id?.type!=='string' ||
      t.inputSchema?.required?.join(',')!=='receipt_id' ||
      t.securitySchemes?.length!==1 || t.securitySchemes[0]?.type!=='oauth2' ||
      scopes?.length!==1 || scopes[0]!=='pa:receipt') return pending('reader_unconfirmed');
  return {state:'read_only',tool:t.name,args:{receipt_id:record.receiptId}};
}

export function projectResponseRead(record, selection, authority, reply, tools) {
  const plan=planReceiptRead(record,selection,authority,tools);
  if(plan.state !== 'read_only') return plan;
  if(reply?.receipt_id !== plan.args.receipt_id || reply.event!=='accepted' ||
     !sameContext(record.context,reply.context)) return pending('response_unmatched');
  const valid=new Set(['queued','provider_accepted','blocked','unsupported','unknown']);
  const channel=name=>valid.has(reply.channels?.[name]?.state)?reply.channels[name].state:'unknown';
  return {state:'read',event:'accepted',channels:{discord:channel('discord'),qq:channel('qq')},
      recipientConfirmation:'not_observed'};
}
