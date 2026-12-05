// Synthetic readback only. No credentials, transport, submission or approval.
const statuses=new Set(['in_progress','waiting','completed','failed','cancelled']);
const terminal=new Set(['completed','failed','cancelled']);
const safe=(v,p)=>typeof v==='string'&&new RegExp('^'+p+'[A-Za-z0-9_-]{1,128}$').test(v);
const keys=['account','workspace','region','agent','session','turn'];
export class BailianCompatibleTurn {
 #binding; #issued=0; #applied=0; #pending=new WeakMap(); #stage=null; #read='not-read';
 constructor(b){
  if(!safe(b?.account,'')||!safe(b.workspace,'ws_')||b.region!=='cn-beijing'||
   !safe(b.agent,'agent_')||!safe(b.session,'sess_')||!safe(b.turn,'turn_'))throw TypeError('Invalid original root turn binding');
  this.#binding=Object.freeze(Object.fromEntries(keys.map(k=>[k,b[k]])));
 }
 prepare(scope){
  if(!keys.every(k=>scope?.[k]===this.#binding[k]))throw TypeError('Wrong original turn or workspace');
  const {workspace,region,session,turn}=this.#binding;
  const ticket=Object.freeze({method:'GET',url:`https://${workspace}.${region}.maas.aliyuncs.com/compatible-mode/v1/agents/sessions/${session}/turns/${turn}`});
  this.#pending.set(ticket,++this.#issued);return ticket;
 }
 receive(ticket,http,record){
  const seq=this.#pending.get(ticket);
  if(!seq)return 'invalid-ticket';this.#pending.delete(ticket);
  if(seq<=this.#applied)return 'stale';
  this.#applied=seq;
  const fail=why=>(this.#read=why,why);
  if(http!==200||!record)return fail('read-unconfirmed');
  const b=this.#binding;
  if(record.object!=='agent.session.turn'||record.id!==b.turn||record.session_id!==b.session||
   record.agent_id!==b.agent||record.subagent_id!==null)return fail('unbound-root-response');
  if(!statuses.has(record.status))return fail('status-unconfirmed');
  if(terminal.has(this.#stage)&&this.#stage!==record.status)return fail('conflicting-terminal');
  this.#stage=record.status;this.#read='matched';return this.#read;
 }
 snapshot(){
  return Object.freeze({lastRootStage:this.#stage,read:this.#read,terminal:terminal.has(this.#stage)?this.#stage:null,
   approval:this.#stage==='waiting'?'inspect-original':'unchanged',artifact:'unverified',delivery:'unchanged'});
 }
}
