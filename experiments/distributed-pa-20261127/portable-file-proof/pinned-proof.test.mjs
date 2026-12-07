import {createPublicKey,generateKeyPairSync,randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import {pinFixtureReference,exportFixture,verifyPinnedProof,verifyFixture} from './proof.mjs';

const id=randomBytes(16).toString('hex'),secret=randomBytes(32);
const refBytes=Buffer.from('已授权的对照原件: R8，剩余 12 件');
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const reference=pinFixtureReference({id,referenceBytes:refBytes,secret});
const packet=(bytes=refBytes,signer=privateKey)=>exportFixture({id,verifiedBytes:bytes,secret,signer});

test('detached receiving process is given only packet, reference token and public key',()=>{
 const exchange={packet:packet(),reference,publicKey:publicKey.export({type:'spki',format:'pem'})};
 const json=JSON.stringify(exchange);
 assert.ok(!json.includes(refBytes.toString()));
 assert.ok(!json.includes(secret.toString('hex')));
 const child=spawnSync(process.execPath,['--input-type=module','-e',
   "import{verifyPinnedProof}from'./proof.mjs';import{createPublicKey}from'node:crypto';import{readFileSync}from'node:fs';const x=JSON.parse(readFileSync(0,'utf8'));console.log(verifyPinnedProof(x.packet,{reference:x.reference,signer:createPublicKey(x.publicKey)}))"],
   {input:json,encoding:'utf8',env:{}});
 assert.equal(child.status,0,child.stderr);
 assert.equal(child.stdout.trim(),'signed-proof-matches-pinned-reference');
});
test('new claim cannot replace the independently pre-pinned expected reference',()=>{
 const bad=Buffer.from(refBytes);bad[0]^=1;
 assert.equal(verifyPinnedProof(packet(bad),{reference,signer:publicKey}),'proof-mismatch');
});
test('proof-only does not claim locally verified file',()=>{
 assert.equal(verifyFixture(packet(),{expectedId:id,signer:publicKey}),'pairing-unavailable');
 assert.equal(verifyPinnedProof(packet(),{signer:publicKey}),'pairing-unavailable');
});
test('replay from another scope is rejected by independently pinned id',()=>{
 const another=pinFixtureReference({id:randomBytes(16).toString('hex'),referenceBytes:refBytes,secret});
 assert.equal(verifyPinnedProof(packet(),{reference:another,signer:publicKey}),'handoff-mismatch');
});
test('wrong signed packet or malformed reference cannot substitute trusted inputs',()=>{
 const foreign=generateKeyPairSync('ed25519').privateKey;
 assert.equal(verifyPinnedProof(packet(refBytes,foreign),{reference,signer:publicKey}),'signature-mismatch');
 assert.equal(verifyPinnedProof(packet(),{reference:{id,proof:'bad'},signer:publicKey}),'pairing-unavailable');
 assert.equal(verifyPinnedProof(packet(),{reference,signer:createPublicKey(foreign)}),'signature-mismatch');
});
