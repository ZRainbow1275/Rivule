import {FixtureDriftGate} from '../mcp-read-tool-drift/gate.mjs';
import {planOriginalRead,reconcileOriginalRead} from '../make-mcp-original-read/original-read.mjs';
const terminal=new Set(['execution-reported-success','execution-warning','execution-error']);

// Offline composition: plans handed back to tests, no network or dispatch client.
export class ReadOnlyBoard{
 #gate;#binding;#receipt;#query='check-tool-list';#last=null;#inFlight=null;#sequence=0;#held=false;
 constructor({pin,binding,receipt}){
  this.#gate=new FixtureDriftGate(pin);
  if(pin.name!==binding.reviewedTool)throw Error('read tool binding mismatch');
  this.#binding=Object.freeze({...binding});this.#receipt=Object.freeze({...receipt});
 }
 invalidated(){this.#gate.invalidate();this.#inFlight=null;this.#query='check-tool-list'}
 beginList(scope,now){
  this.#inFlight=null;this.#query='checking-tool-list';
  return this.#gate.beginList(scope,now);
 }
 finishList(ticket,pages,now){
  const r=this.#gate.finishList(ticket,pages,now);
  if(r!=='stale-list')this.#query=r;return r;
 }
 start(now){
  if(this.#held)return {status:'conflict-held'};
  const verified=this.#gate.plan(now);
  if(!verified){this.#inFlight=null;this.#query='check-tool-list';return {status:'tool-review-required'}}
  if(this.#inFlight)return {status:'read-in-flight'};
  const request=planOriginalRead(this.#binding,this.#receipt);
  if(request.status!=='read-planned'){this.#query=request.status;return {status:request.status}}
  if(!this.#gate.authorizeOnce(verified,now))return {status:'tool-review-required'};
  const id=Object.freeze({sequence:++this.#sequence});
  this.#inFlight={id,verified};this.#query='reading-original';return {status:this.#query,id,request:request.request};
 }
 finish(id,result,now){
  if(!this.#inFlight||this.#inFlight.id!==id)return 'stale-observation';
  const {verified}=this.#inFlight;this.#inFlight=null;
  if(!this.#gate.useResponse(verified,now)){this.#query='check-tool-list';return 'stale-observation'}
  const {status}=reconcileOriginalRead(this.#binding,this.#receipt,result);
  if(this.#last&&(terminal.has(status)&&status!==this.#last||status==='original-pending')){
   this.#held=true;this.#query='conflict-held';return this.#query;
  }
  if(terminal.has(status))this.#last=status;
  this.#query=status;return status;
 }
 board(){return Object.freeze({lastExecution:this.#last,currentRead:this.#held?'conflict-held':this.#query,
   artifact:'unverified',manualReview:'pending',externalDelivery:'not-sent',replay:false})}
}
