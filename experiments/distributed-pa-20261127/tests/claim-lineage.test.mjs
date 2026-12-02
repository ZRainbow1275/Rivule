import test from 'node:test';
import A from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {buildClaimLineageVerifier,lineageEnvelope} from '../storage/verify-claim-lineage.mjs';
import {compareAcceptedClaims} from '../storage/compare-accepted-claims.mjs';
const h=x=>createHash('sha256').update(x).digest('hex');
const pin={scope:'claim-board',owner:'lab-owner',epoch:1,claim:'counter',policy:h('metric')};
const pair=generateKeyPairSync('ed25519'), other=generateKeyPairSync('ed25519');
const config={issuer:'library-lab',revision:4,publicKey:pair.publicKey.export({format:'pem',type:'spki'})};
const verifyLineage=buildClaimLineageVerifier([config]);
const report=(k,value)=>({...pin,state:'accepted',unit:'count',value,artifact:h(k),basis:h(`basis-${k}`),source:`source-${k}`,worker:`worker-${k}`,seat:`seat-${k}`,receipt:`receipt-${k}`});
function envelop(item,{principal=item.worker,root=h(item.source),issuer=config.issuer,revision=config.revision,key=pair.privateKey}={}){
 const packet={...item,purpose:'rivule-claim-origin-v1',issuer,revision,principal,roots:Array.isArray(root)?root.sort():[root],pair:item.pair??null};
 const message=lineageEnvelope(packet,pin);A.ok(message);
 return {...item,lineage:{...packet,signature:sign(null,Buffer.from(message),key).toString('base64url')}};
}
const l=report('left',17),r=report('right',19),s={...report('third',17),authority:'coordinator-reviewed-adjudication',pair:[l.artifact,r.artifact].sort()};
const left=envelop(l),right=envelop(r),third=envelop(s);
const decision=(patch={})=>compareAcceptedClaims({pin,verifyLineage,left,right,decision:third,...patch});
test('independent signed roots unlock contradiction, even when sources are swapped',()=>{
 A.equal(decision().decision,'adjudicated_preview');A.deepEqual(decision({left:right,right:left}),decision());
 const a=decision({decision:envelop(s,{root:h('another-native-original')})});
 A.equal(a.decision,'adjudicated_preview');A.notEqual(a.proof.digestInput,decision().proof.digestInput);
});
test('copies, re-exports or different seats sharing upstream sources are not independent',()=>{
 A.equal(decision({right:envelop(r,{root:[h(l.source),h(r.source)]})}).decision,'independence_not_verified');
 A.equal(decision({right:envelop(r,{principal:l.worker})}).decision,'independence_not_verified');
 A.equal(decision({decision:envelop(s,{root:h(l.source)})}).decision,'contradictory_hold');
});
test('assertions are bound to board, key revision, receipt, value and reviewed pair',()=>{
 for(const r2 of [r,envelop(r,{revision:3}),envelop(r,{issuer:'other-lab'}),envelop(r,{key:other.privateKey}),{...right,value:17},{...right,receipt:'other'}])
  A.equal(decision({right:r2}).decision,'independence_not_verified');
 A.equal(decision({pin:{...pin,scope:'other-board'}}).decision,'independence_not_verified');
 A.equal(decision({decision:{...envelop({...s,pair:null}),pair:s.pair}}).decision,'contradictory_hold');
 A.equal(decision({decision:{...third,lineage:{...third.lineage,pair:[h('bad'),h('other')].sort()}}}).decision,'contradictory_hold');
});
test('registry captures valid public keys, and fails closed on duplicate or non-Ed25519 issuers',()=>{
 A.throws(()=>buildClaimLineageVerifier([config,config]),TypeError);
 const wrong=generateKeyPairSync('x25519').publicKey.export({format:'pem',type:'spki'});
 A.throws(()=>buildClaimLineageVerifier([{...config,publicKey:wrong}]),TypeError);
});
