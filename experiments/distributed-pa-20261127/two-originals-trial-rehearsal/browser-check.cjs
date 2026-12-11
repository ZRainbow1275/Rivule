const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const path=require('node:path');
(async()=>{
  const b=await chromium.launch({executablePath:process.env.CHROMIUM_BIN || undefined,headless:true,args:['--no-sandbox','--disable-background-networking']});
  try {
    for(const [width,height] of [[390,844],[1024,768]]) {
      const ctx=await b.newContext({viewport:{width,height},offline:true});
      const remote=[], faults=[];
      await ctx.route(/^https?:/,r=>{remote.push(r.request().url());return r.abort()});
      const p=await ctx.newPage();p.on('pageerror',e=>faults.push(e.message));
      await p.goto(pathToFileURL(path.resolve(process.argv[2]||'witness.html')).href);
      assert.deepEqual(await p.locator('details[open]').evaluateAll(x=>x.map(e=>e.id)),['verified']);
      for(const [id,a,q] of [
        ['changed','暂停验收','等待你补充'],
        ['unseen','本次状态待核对','等待你补充'],
        ['foreign','本次状态待核对','等待你补充'],
        ['q-ambiguous','原件一致','上次等待补充，本次待核对'],
        ['q-ended','原件一致','尚无可审产物'],
        ['verified','待人工验收','等待你补充'],
      ]) {
        const sel=p.locator('#'+id+' summary');
        await sel.focus();await p.keyboard.press('Enter');
        const open=p.locator('details[open]');
        assert.equal(await open.count(),1);assert.equal(await open.getAttribute('id'),id);
        assert.ok((await open.locator('article').nth(0).innerText()).includes(a));
        assert.ok((await open.locator('article').nth(1).innerText()).includes(q));
        assert.ok((await open.locator('footer').innerText()).includes('新建派工 0'));
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      }
      await p.locator('#changed summary').click();
      await p.reload();
      assert.equal(await p.locator('details[open]').getAttribute('id'),'verified');
      assert.deepEqual(remote,[]);assert.deepEqual(faults,[]);
      await ctx.close();console.log(width+'px: keyboard, click, reload, no external requests');
    }
  } finally {await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
