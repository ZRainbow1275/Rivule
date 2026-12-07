import {createHmac,sign,verify,timingSafeEqual} from 'node:crypto';

const tag='rivule.fixture.file-proof.v1';
const limit=8*1024*1024;
const hex=(value,n)=>typeof value==='string'&&value.length===n&&/^[0-9a-f]+$/.test(value);
const body=(id,proof)=>Buffer.from(JSON.stringify([tag,id,proof]),'utf8');
const validKey=(k,type)=>k?.type===type&&k.asymmetricKeyType==='ed25519';

function checkSecret(secret){
 if(!Buffer.isBuffer(secret)||secret.length!==32)throw Error('32-byte pairing secret required');
}
function fingerprint(id,bytes,secret){
 checkSecret(secret);
 if(!Buffer.isBuffer(bytes)||bytes.length>limit)throw Error('invalid fixture bytes');
 return createHmac('sha256',secret).update(tag+'\0'+id+'\0').update(bytes).digest('hex');
}
function encode(id,proof,signature){
 return JSON.stringify({format:tag,id,proof,signature});
}

// Only the independently authorized reference holder runs this step.
export function pinFixtureReference({id,referenceBytes,secret}){
 if(!hex(id,32))throw Error('invalid fixture reference id');
 return Object.freeze({id,proof:fingerprint(id,referenceBytes,secret)});
}

// Input bytes must come from the verified offline fixture, not a provider status.
export function exportFixture({id,verifiedBytes,secret,signer}){
 if(!hex(id,32)||!validKey(signer,'private'))throw Error('invalid fixture exporter pairing');
 const proof=fingerprint(id,verifiedBytes,secret);
 return encode(id,proof,sign(null,body(id,proof),signer).toString('hex'));
}

// expectedBytes and signer must already be pinned separately on the receiving
// device. The packet carries neither a verifier key nor expected file bytes.
function readSigned(packet,expectedId,signer){
 if(typeof packet!=='string'||Buffer.byteLength(packet)>512)return 'invalid-packet';
 let row;
 try{row=JSON.parse(packet);}catch{return 'invalid-packet';}
 if(row?.format!==tag||!hex(row.id,32)||!hex(row.proof,64)||!hex(row.signature,128)||
   encode(row.id,row.proof,row.signature)!==packet)return 'invalid-packet';
 if(!hex(expectedId,32)||row.id!==expectedId)return 'handoff-mismatch';
 if(!validKey(signer,'public'))return 'pairing-unavailable';
 if(!verify(null,body(row.id,row.proof),signer,Buffer.from(row.signature,'hex')))return 'signature-mismatch';
 return row;
}

const proofEqual=(a,b)=>timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));

export function verifyFixture(packet,{expectedId,expectedBytes,secret,signer}={}){
 const row=readSigned(packet,expectedId,signer);
 if(typeof row==='string')return row;
 let expected;
 try{expected=fingerprint(expectedId,expectedBytes,secret);}catch{return 'pairing-unavailable';}
 return proofEqual(row.proof,expected)?'fixture-bytes-match':'file-mismatch';
}

// Separate authorization must pin this reference BEFORE a packet is imported.
export function verifyPinnedProof(packet,{reference,signer}={}){
 if(!hex(reference?.id,32)||!hex(reference?.proof,64))return 'pairing-unavailable';
 const row=readSigned(packet,reference.id,signer);
 if(typeof row==='string')return row;
 return proofEqual(row.proof,reference.proof)?'signed-proof-matches-pinned-reference':'proof-mismatch';
}
