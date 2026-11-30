// Reserved local fixture identities. This is not an external identity or a credential.
export const mcpSkillSlot=Object.freeze({
 scope:'skill-rehearsal',task:'registry-summary',worker:'local-fixture-tool',subject:'fixture-main',
});
export const isMcpSkillSlot=(scope,task)=>scope===mcpSkillSlot.scope&&task===mcpSkillSlot.task;
const stateOnly=new Set(['add','claim','renew','expire','canceled']);
export const needsMcpSkillCommit=type=>!stateOnly.has(type);
export function isExpectedMcpSkillWriter(decision){
 const {auth,command}=decision;
 if(!isMcpSkillSlot(auth?.scope,command?.task))return false;
 if(command.type==='accept')return auth.role==='coordinator'&&auth.subject===mcpSkillSlot.subject;
 return ['begin','acknowledged','reported'].includes(command.type)&&auth.role==='worker'&&auth.subject===mcpSkillSlot.worker;
}
