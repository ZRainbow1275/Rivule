// Doubao store-app OpenAPI session GET observation only. This module has no transport.
const lane='doubao-openapi-store-session-cn';
const getBase='https://open.doubao.com/open-apis/agent/v1/sessions/';
const label=Object.freeze({
  idle:'会话空闲 · 本轮结果未核对',
  in_progress:'会话正在生成 · 原任务进度未核对',
  requires_action:'会话待用户处理 · 去豆包核对原因',
  failed:'会话报告错误 · 去豆包核对原任务',
});
const identifier=x=>typeof x==='string'&&/^[A-Za-z0-9._:-]{1,96}$/.test(x);
const sessionId=x=>typeof x==='string'&&/^[0-9]{1,30}$/.test(x);
const instant=x=>{
  if(typeof x!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(x))return NaN;
  const n=Date.parse(x);
  return Number.isFinite(n)&&new Date(n).toISOString().slice(0,19)===x.slice(0,19)?n:NaN;
};
const bindingKeys=['route','appRef','userRef','sessionId'];
const proper=b=>b?.route===lane&&identifier(b.appRef)&&identifier(b.userRef)&&sessionId(b.sessionId);
const same=(expected,reported)=>proper(expected)&&proper(reported)&&bindingKeys.every(k=>expected[k]===reported[k]);
export function sessionReadDescriptor(binding){
 if(!proper(binding))return null;
 // Identity comes from the server-side scoped authorization; never consume client-provided secrets.
 return {method:'GET',url:getBase+binding.sessionId,credentialKind:'user_access_token',
   effect:'observe-session',dispatch:false};
}
export function evaluateDoubaoObservation({expected,transport,httpStatus,body,previous}={}){
 const retained=prev=>({evidence:'session_only',sessionStatus:prev?.sessionStatus??null,label:prev?.label??null,
   execution:'unverified',artifact:'unverified',notification:'not-sent',resend:false});
 const none=(reason,prior)=>({...retained(prior),observation:'unconfirmed',reason,
   ...(prior?{privateCursor:prior.privateCursor}:{})});
 if(!same(expected,transport))return none('authorization-or-product-mismatch');
 const prev=same(expected,previous?.privateCursor?.binding)&&
   Number.isFinite(instant(previous?.privateCursor?.modified))&&Object.hasOwn(label,previous?.sessionStatus)?
   previous:null;
 if(httpStatus!==200||body?.code!==0)return none('read-not-confirmed',prev);
 const native=body?.data?.session;
 if(native?.id!==expected.sessionId)return none('session-mismatch',prev);
 const clock=instant(native.updated_at);
 if(!Number.isFinite(clock)||!Object.hasOwn(label,native.status))return none('unknown-session-state',prev);
 if(prev){
  const prior=instant(prev.privateCursor.modified);
  if(clock<prior)return none('older-observation',prev);
  if(clock===prior&&native.status!==prev.sessionStatus)return none('same-time-conflict',prev);
 }
 return {observation:'observed',...retained({sessionStatus:native.status,label:label[native.status]}),
    // persisted only in a private cursor store; board and notifications use projectDoubaoBoard
    privateCursor:{binding:Object.fromEntries(bindingKeys.map(k=>[k,expected[k]])),modified:native.updated_at}};
}
export function projectDoubaoBoard(result){
 return {
   provider:'豆包 OpenAPI',scope:'会话',observation:result?.observation==='observed'?'observed':'unconfirmed',
   sessionStatus:Object.hasOwn(label,result?.sessionStatus)?result.sessionStatus:null,
   caption:result?.observation==='observed'?(label[result.sessionStatus]??'会话状态未确认'):
    (Object.hasOwn(label,result?.sessionStatus)?'上次记录：'+label[result.sessionStatus]+' · 当前未确认':'会话状态未确认'),
   execution:'unverified',artifact:'unverified',notification:'not-sent',resend:false,
 };
}
