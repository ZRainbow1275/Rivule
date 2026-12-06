import assert from 'node:assert/strict';
import test from 'node:test';
import {packageSnapshot,preflightLocalSkill} from '../adapter/skill-bundle-preflight.mjs';
const bytes=s=>new TextEncoder().encode(s);
const pack=(path,text,kind='regular')=>({path,kind,bytes:bytes(text)});
const entry=pack('SKILL.md','---\nname: lab-provider-summary\nallowed-tools: registry-count\n---\nSynthetic fixture');
const sample=[entry,pack('scripts/dry-run.mjs','export const count=2'),pack('references/inputs.md','cn or global')];
const manifest=(files=sample,version='v1')=>packageSnapshot({name:'lab-provider-summary',version,files});
const a=manifest(),pin=x=>x.repeat(64);
const binding={workspace:'lab-cn',slot:'task-1',executor:'pa-1',installation:'install-1',epoch:'rev-1'};
const request={...binding,bundleDigest:a.digest,toolPin:pin('a'),operationPin:pin('b')};
const installation={...binding,mode:'offline-fixture',active:true,bundleDigest:a.digest};
const review={...binding,bundleDigest:a.digest,toolPin:pin('a'),active:true};
const grant={...binding,grantId:'fixture-grant',bundleDigest:a.digest,toolPin:pin('a'),operationPin:pin('b'),active:true,issuedAt:1,expiresAt:59001};
const p=(x={})=>preflightLocalSkill({request,installation,review,activeGrant:grant,now:200,...x});
test('canonical digest independent of input order',()=>assert.equal(manifest([...sample].reverse()).digest,a.digest));
test('unchanged SKILL.md but changed script gets a new digest',()=>assert.notEqual(manifest([entry,pack('scripts/dry-run.mjs','export const count=3'),sample[2]]).digest,a.digest));
test('reference edit changes digest',()=>assert.notEqual(manifest([entry,sample[1],pack('references/inputs.md','other')]).digest,a.digest));
test('asset insertion changes digest',()=>assert.notEqual(manifest([...sample,pack('assets/icon.svg','sample')]).digest,a.digest));
test('new version with same bytes revokes inherited review',()=>assert.notEqual(manifest(sample,'v2').digest,a.digest));
test('metadata-only entry cannot run when review or grant missing',()=>{
 assert.equal(p({review:null}).state,'needs_bundle_review');assert.equal(p({activeGrant:null}).state,'needs_action_approval');
});
test('must pin exact bundled bytes at host',()=>{
 const different=manifest([entry,sample[1]]).digest;
 assert.equal(p({installation:{...installation,bundleDigest:different}}).state,'needs_bundle_review');
});
test('reject unsupported entries',()=>{for(const record of [pack('../x','x'),pack('/x','x'),pack('scripts/a','x','symlink'),pack('scripts\\a','x'),pack('scripts/a.','x')])assert.throws(()=>manifest([...sample,record]));});
test('reject missing entry, case collisions and file-directory swap',()=>{
 assert.throws(()=>manifest([sample[1]]));assert.throws(()=>manifest([...sample,pack('skill.md','x')]));
 for(const set of [[entry,pack('scripts','x'),sample[1]],[entry,sample[1],pack('SCRIPTS','x')]])assert.throws(()=>manifest(set));
});
test('explicit fixture binding allows host verification only',()=>assert.deepEqual(p(),{state:'ready_for_host_check',grantId:'fixture-grant',pins:{bundle:a.digest,tool:pin('a'),operation:pin('b')}}));
test('copied bundle and grant do not carry to another install',()=>assert.equal(p({installation:{...installation,installation:'copy-1'}}).state,'blocked_installation'));
test('same bytes in other workspace or original executor rejected',()=>{
 for(const key of ['workspace','executor','slot','epoch'])assert.equal(p({request:{...request,[key]:'other'}}).state,'blocked_installation');
});
test('retired installation and production role remain closed',()=>{
 assert.equal(p({installation:{...installation,active:false}}).state,'blocked_installation');
 assert.equal(p({installation:{...installation,mode:'production'}}).state,'blocked_installation');
});
test('approved tool schema change requires review',()=>assert.equal(p({request:{...request,toolPin:pin('d')}}).state,'needs_bundle_review'));
test('operation change requires new approval',()=>assert.equal(p({request:{...request,operationPin:pin('e')}}).state,'needs_action_approval'));
test('revocation and exact expiry block as late binding',()=>{
 assert.equal(p({activeGrant:{...grant,active:false}}).state,'needs_action_approval');
 assert.equal(p({now:grant.expiresAt}).state,'needs_action_approval');
});
test('old epoch grant not usable under newer authority',()=>{
 const epoch='rev-2';assert.equal(p({request:{...request,epoch},installation:{...installation,epoch},review:{...review,epoch}}).state,'needs_action_approval');
});
test('snapshot excludes file bodies and freezes rows',()=>{
 assert.ok(!JSON.stringify(a).includes('export const'));assert.ok(Object.isFrozen(a.entries[0]));
});
test('portable package rejects ambiguous directory aliases and device names',()=>{
 assert.throws(()=>manifest([...sample,pack('Scripts/other.mjs','x')]));
 assert.throws(()=>manifest([...sample,pack('assets/CON.txt','x')]));
});
test('untrusted package claims cannot inject authority',()=>{
 assert.equal(p({request:{...request,allowedTools:['registry-count'],active:true},activeGrant:{...grant,active:false}}).state,'needs_action_approval');
});
