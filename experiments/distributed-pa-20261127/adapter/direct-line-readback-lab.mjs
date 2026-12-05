import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';

const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const short=(v,max=320)=>typeof v==='string'&&v.length>0&&v.length<=max&&!/[\u0000-\u001f]/u.test(v);
const identityKeys=['tenant','region','workspace','conversationId','agentId','taskId','originalActivityId'];
function scoped(s){
 if(!s||identityKeys.some(k=>!short(s[k]))||!['global','europe','india'].includes(s.region))throw Error('invalid synthetic scope');
 return Object.fromEntries(identityKeys.map(k=>[k,s[k]]));
}
const allowed=['message','endOfConversation','event','typing','conversationUpdate'];
const normalize=(r,s)=>{
 if(!r||r.conversation?.id!==s.conversationId||r.channelId!=='directline')throw Error('foreign activity in page');
 if(!short(r.type,80))throw Error('invalid activity type');
 if(!allowed.includes(r.type)||r.type==='typing')return null;
 if(!short(r.id)||!short(r.from?.id))throw Error('invalid activity identity');
 if(r.from.id!==s.agentId)return null;
 const paired=r.replyToId===s.originalActivityId;
 const kind=r.type==='message'?(paired?'原消息收到回复':'会话有新消息'):
   r.type==='endOfConversation'?'会话结束信号':r.type==='event'?'会话事件':'会话更新';
 return {id:digest([r.id]),kind,paired};
};

/** Synthetic only. No network client, secrets, task activation or reply-content retention. */
export function openDirectLineReadback({path,scope}){
 const s=scoped(scope),key=digest(identityKeys.map(k=>s[k])),db=new DatabaseSync(path);
 db.exec(`PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS directline_lab_cursor(
   scope TEXT PRIMARY KEY, watermark TEXT, generation INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS directline_lab_seen(
   scope TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, paired INTEGER NOT NULL,
   PRIMARY KEY(scope,id));`);
 db.prepare('INSERT OR IGNORE INTO directline_lab_cursor(scope) VALUES (?)').run(key);
 const state=()=>db.prepare('SELECT watermark,generation FROM directline_lab_cursor WHERE scope=?').get(key);
 const view=()=>{
  const {watermark,generation}=state();
  const counts=Object.fromEntries(db.prepare('SELECT kind,count(*) AS n FROM directline_lab_seen WHERE scope=? GROUP BY kind').all(key).map(r=>[r.kind,r.n]));
  return {generation,bookmarkPresent:watermark!==null,counts,execution:'未从会话核验任务执行',artifact:'未核验产物',notification:'未外发'};
 };
 const plan=()=>{
  const {watermark,generation}=state();
  const params=new URLSearchParams();
  if(watermark!==null)params.set('watermark',watermark);
  return {localOnly:true,method:'GET',ownerScope:key,generation,watermark,region:s.region,
   path:'/v3/directline/conversations/'+encodeURIComponent(s.conversationId)+'/activities'+(params.size?'?'+params:'')};
 };
 const apply=(request,response)=>{
  if(!request||request.ownerScope!==key||request.localOnly!==true||request.method!=='GET')return {status:'refused-scope'};
  const expected=plan();if(request.region!==expected.region)return {status:'refused-scope'};
  db.exec('BEGIN IMMEDIATE');
  try{
   const before=state();
   if(before.generation!==request.generation||before.watermark!==request.watermark){db.exec('ROLLBACK');return {status:'old-page'};}
   if(request.path!==plan().path){db.exec('ROLLBACK');return {status:'refused-scope'};}
   if(response?.status!==200){
    const status=response?.status===401||response?.status===403?'authorization-unavailable':
      response?.status===404?'conversation-unavailable':response?.status===429?'read-limited':'read-unconfirmed';
    db.exec('ROLLBACK');return {status};
   }
   const body=response.body;
   if(!Array.isArray(body?.activities)||body.activities.length>500||
    (body.watermark!=null&&!short(body.watermark,2048)))throw Error('invalid ActivitySet');
   const rows=body.activities.map(r=>normalize(r,s)).filter(Boolean);
   const push=db.prepare('INSERT OR IGNORE INTO directline_lab_seen(scope,id,kind,paired) VALUES (?,?,?,?)');
   const lookup=db.prepare('SELECT kind,paired FROM directline_lab_seen WHERE scope=? AND id=?');
   let inserted=0;
   for(const r of rows){
    const result=push.run(key,r.id,r.kind,Number(r.paired));
    if(!result.changes){const old=lookup.get(key,r.id);if(old.kind!==r.kind||old.paired!==Number(r.paired))throw Error('conflicting activity');}
    inserted+=result.changes;
   }
   // Only acknowledge the exact locally retained read. Activity IDs and bookmark
   // commit together; an opaque cursor is never ordered or advanced from a loser.
   const wm=body.watermark??before.watermark;
   db.prepare('UPDATE directline_lab_cursor SET watermark=?, generation=generation+1 WHERE scope=?').run(wm,key);
   db.exec('COMMIT');
   return {status:'observed',inserted,more:body.activities.length>0&&wm!==before.watermark};
  }catch{
   db.exec('ROLLBACK');
   return {status:'invalid-page'};
  }
 };
 return {plan,apply,view,close:()=>db.close()};
}
