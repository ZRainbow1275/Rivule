// Offline assignment slots, not provider quota, currency or an account router.
// One board authorization has an immutable total and distinctly authorized seats.
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(x);
const integer=(x,hi)=>Number.isSafeInteger(x)&&x>0&&x<=hi;
const fail=code=>Object.assign(new Error(code),{code});
const need=(ok,code)=>{if(!ok)throw fail(code)};
export function makeMusePoolAdmission(sql,config){
 const {board,total,seats}=config??{};
 need(id(board)&&integer(total,128)&&Array.isArray(seats)&&seats.length>=2&&seats.length<=16,'pool_policy_invalid');
 const entries=new Map();
 for(const s of seats){
  need(id(s?.subject)&&!entries.has(s.subject)&&integer(s.limit,total)&&Array.isArray(s.regions)&&s.regions.length>0&&s.regions.length<=12&&
   s.regions.every(id)&&new Set(s.regions).size===s.regions.length,'pool_policy_invalid');
  entries.set(s.subject,{limit:s.limit,regions:[...s.regions].sort()});
 }
 const policy=JSON.stringify([total,[...entries].sort(([a],[b])=>a<b?-1:1)]);
 const prepare=()=>{
  sql.exec('CREATE TABLE IF NOT EXISTS lab_muse_pool_policy (board TEXT PRIMARY KEY, policy TEXT NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS lab_muse_pool_slot (board TEXT NOT NULL,task TEXT NOT NULL,fence INTEGER NOT NULL,seat TEXT NOT NULL, PRIMARY KEY(board,task,fence))');
  const previous=[...sql.exec('SELECT policy FROM lab_muse_pool_policy WHERE board=?',board)][0];
  if(previous)need(previous.policy===policy,'pool_policy_changed');
  else{
   const prior=[...sql.exec('SELECT task FROM lab_muse_lease WHERE board=? LIMIT 1',board)][0];
   need(!prior,'pool_requires_fresh_admission');
   sql.exec('INSERT INTO lab_muse_pool_policy (board,policy) VALUES (?,?)',board,policy);
  }
 };
 const check=(p,profile)=>{
  const s=entries.get(p.subject);
  need(p.board===board&&s&&profile.dataRegions.length>0&&profile.dataRegions.every(x=>s.regions.includes(x)),'not_authorized');
  return s;
 };
 const reserve=(p,profile,task,fence)=>{
  // Caller holds the same immediate transaction as the board and intent.
  const s=check(p,profile);
  const {used,own}=[...sql.exec('SELECT COUNT(*) AS used, COUNT(CASE WHEN seat=? THEN 1 END) AS own FROM lab_muse_pool_slot WHERE board=?',p.subject,board)][0];
  if(own>=s.limit||used>=total)throw fail('pool_holding'); // no other seat's balance disclosed
  sql.exec('INSERT INTO lab_muse_pool_slot (board,task,fence,seat) VALUES (?,?,?,?)',board,task,fence,p.subject);
 };
 return Object.freeze({prepare,check,reserve});
}
