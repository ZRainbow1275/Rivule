// Standalone synthetic sender/receiver fixture. Never touches real providers.
import {DatabaseSync} from 'node:sqlite';
import {basename} from 'node:path';
const [file,mode]=process.argv.slice(2);
if(!file||!['initial-dsh','initial-a2a','restart-dsh','restart-a2a'].includes(mode)||basename(file)!=='fixture-provider.sqlite')throw Error('fixture only');
const db=new DatabaseSync(file);
db.exec(`CREATE TABLE IF NOT EXISTS fixture_task(
 ref TEXT PRIMARY KEY, provider TEXT NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL,
 reason TEXT, sends INTEGER NOT NULL)`);
if(mode==='initial-dsh'){
 db.prepare('INSERT INTO fixture_task VALUES(?,?,?,?,?,?)').run('fixture-delegation','dsh','RUNNING',1,null,1);
}else if(mode==='initial-a2a'){
 db.prepare('INSERT INTO fixture_task VALUES(?,?,?,?,?,?)').run('fixture-review-task','a2a','TASK_STATE_WORKING',1,null,1);
}else if(mode==='restart-dsh'){
 // Mirrors the documented DSH restart projection on the same original ID.
 // In the Agno-shaped fixture persistent WORKING remains untouched.
 db.prepare("UPDATE fixture_task SET state='FAILED',revision=revision+1,reason='EXECUTION_INTERRUPTED' WHERE provider='dsh' AND state='RUNNING'").run();
}
db.close();
process.send?.({ready:true});
process.on('disconnect',()=>process.exit(0));
setInterval(()=>{},1000);
