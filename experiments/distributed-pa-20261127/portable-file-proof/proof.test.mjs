import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {exportFixture,verifyFixture} from './proof.mjs';

const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const id=randomBytes(16).toString('hex'),secret=randomBytes(32);
const bytes=Buffer.from('原件：内部路径 /tenant-A/report.txt；原始会话 test-session-9');
const make=(opts={})=>exportFixture({id,verifiedBytes:bytes,secret,signer:privateKey,...opts});
const audit=(packet,opts={})=>verifyFixture(packet,{expectedId:id,expectedBytes:bytes,secret,signer:publicKey,...opts});
const modify=(str,updates)=>JSON.stringify({...JSON.parse(str),...updates});

test('original in independent verifier matches; identical rerun is read-only',()=>{
 const packet=make();
 assert.equal(audit(packet),'fixture-bytes-match');
 assert.equal(audit(packet),'fixture-bytes-match');
});
test('export strictly excludes original, paths, provider and signing key',()=>{
 const packet=make();
 assert.deepEqual(Object.keys(JSON.parse(packet)),['format','id','proof','signature']);
 for(const s of ['内部路径','tenant','report','session',secret.toString('hex')])assert.ok(!packet.includes(s));
});
test('same-length substitution fails with a correctly signed packet',()=>{
 const bad=Buffer.from(bytes);bad[bad.length-1]^=1;
 assert.equal(audit(make({verifiedBytes:bad})),'file-mismatch');
});
test('tampered proof or signature fails without key',()=>{
 assert.equal(audit(modify(make(),{proof:'0'.repeat(64)})),'signature-mismatch');
 assert.equal(audit(modify(make(),{signature:'0'.repeat(128)})),'signature-mismatch');
});
test('proof replay for a different independently pinned handoff fails',()=>{
 const other=randomBytes(16).toString('hex');
 assert.equal(audit(make(),{expectedId:other}),'handoff-mismatch');
 assert.notEqual(JSON.parse(make({id:other})).proof,JSON.parse(make()).proof);
});
test('substituted signing key fails against the separately paired public key',()=>{
 const other=generateKeyPairSync('ed25519');
 assert.equal(audit(make({signer:other.privateKey})),'signature-mismatch');
});
test('different pairing secret cannot check the original',()=>{
 assert.equal(audit(make(),{secret:randomBytes(32)}),'file-mismatch');
});
test('no expected content, signer or secret means the packet cannot self-validate',()=>{
 assert.equal(audit(make(),{expectedBytes:null}),'pairing-unavailable');
 assert.equal(audit(make(),{signer:null}),'pairing-unavailable');
 assert.equal(audit(make(),{secret:null}),'pairing-unavailable');
});
test('extra, duplicate, malformed or oversized fields are rejected',()=>{
 const packet=make();
 for(const bad of [modify(packet,{owner:'fake'}),packet.replace('{"format"', '{"id":"x","format"'),'{', 'a'.repeat(513)])
  assert.equal(audit(bad),'invalid-packet');
});
test('binary/empty exact equality and payload bounds',()=>{
 for(const data of [Buffer.from([0,255,10,13]),Buffer.alloc(0)])
  assert.equal(audit(make({verifiedBytes:data}),{expectedBytes:data}),'fixture-bytes-match');
 assert.throws(()=>make({verifiedBytes:Buffer.alloc(8*1024*1024+1)}));
 assert.throws(()=>make({id:'账号名'}));
});
