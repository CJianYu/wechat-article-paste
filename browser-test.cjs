/* Development only. Use Chromium with a fresh profile, a loopback chat fixture,
 * a test-only extension copy and canned responses. No article or AI site access.
 * npm install --no-save --ignore-scripts playwright-core@1.55.0
 * CHROMIUM=/path/to/chromium node browser-test.cjs */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const http = require('node:http');
const assert = require('node:assert/strict');
const {chromium} = require('playwright-core');

async function test() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paste-test-'));
  const ext = path.join(root, 'extension');
  fs.mkdirSync(ext);
  const chat = http.createServer((req, res) => {
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end('<textarea id="chat" rows="6"></textarea><div role="textbox" id="rich" contenteditable="true" style="min-height:5rem"></div>');
  });
  let ctx;
  try {
    await new Promise(resolve => chat.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + chat.address().port;
    const manifest = JSON.parse(fs.readFileSync('manifest.json','utf8'));
    assert.deepEqual(manifest.host_permissions,['https://mp.weixin.qq.com/*']);
    assert.deepEqual(manifest.permissions,['offscreen','storage']);
    // The test copy cannot load remote content, even if a fixture fails.
    manifest.host_permissions = [];
    // Match the exact ephemeral port used by the worker's origin check.
    manifest.content_scripts[0].matches = [origin+'/*'];
    manifest.content_security_policy.extension_pages =
      manifest.content_security_policy.extension_pages.replace('connect-src https://mp.weixin.qq.com',"connect-src 'none'");
    fs.writeFileSync(path.join(ext,'manifest.json'),JSON.stringify(manifest));
    for (const file of ['worker.js','paste.js','popup.html','popup.js','reader.html','common.js'])
      fs.copyFileSync(file,path.join(ext,file));
    const stub = String(async function fetch(url,options) {
      if (options.credentials !== 'omit' || options.redirect !== 'manual') throw Error('Unexpected request settings');
      if (url.endsWith('Delayed')) await new Promise(resolve => setTimeout(resolve, 600));
      const body = url.endsWith('Denied') ? '<p>请完成验证后继续访问</p>' :
        '<h1 id="activity-name">虚构的测试标题</h1><div id="js_content"><p>合成首段。</p>' +
        '<p>中间的文字。</p>'.repeat(200) + '<p>末行记号。</p></div>';
      const result = new Response(body,{headers:{'Content-Type':'text/html'}});
      Object.defineProperty(result,'url',{value:url});
      return result;
    });
    fs.writeFileSync(path.join(ext,'reader.js'), stub+'\n'+fs.readFileSync('reader.js','utf8'));
    ctx = await chromium.launchPersistentContext(path.join(root,'profile'), {
      executablePath:process.env.CHROMIUM, headless:false, chromiumSandbox:true,
      args:['--disable-extensions-except='+ext, '--load-extension='+ext]
    });
    const page=ctx.pages()[0];
    page.setDefaultTimeout(8000);
    page.on('pageerror', e => console.error('Page error:', e.message));
    await page.goto(pathToFileURL(path.resolve('tests.html')).href);
    assert.equal(await page.locator('#score').textContent(),'14 / 14 通过');
    console.log('All 14 local parser and link fixtures passed.');
    let worker=ctx.serviceWorkers()[0];
    if (!worker) worker=await ctx.waitForEvent('serviceworker',{timeout:9000});
    const popup=await ctx.newPage();
    await popup.goto('chrome-extension://'+new URL(worker.url()).host+'/popup.html');
    const link = 'https://mp.weixin.qq.com/s/OfflineFixtureDemo';
    await popup.locator('#url').fill(link);
    await popup.locator('#read').click();
    await popup.waitForFunction(() => !document.getElementById('result').hidden || document.getElementById('status').textContent);
    assert.ok((await popup.locator('#draft').inputValue()).endsWith('末行记号。'),await popup.locator('#status').textContent());
    console.log('Toolbar, service worker, offscreen document and simulated response passed.');
    await popup.close();
    await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin});
    await page.bringToFront();
    await page.goto(origin);
    // Report only test output on the synthetic chat page.
    page.on('console', msg => { if (msg.type()==='error') console.error(msg.text()); });
    async function paste(selector,text) {
      await page.locator(selector).focus();
      await page.evaluate(s=>navigator.clipboard.writeText(s),text);
      await page.keyboard.press('Control+v');
    }
    await paste('#chat','普通粘贴');
    assert.equal(await page.locator('#chat').inputValue(),'普通粘贴');
    await page.locator('#chat').fill('');
    await paste('#chat',link+'?scene=2#rd');
    assert.ok(!(await page.locator('#chat').inputValue()).includes('OfflineFixtureDemo?'), 'Unexpanded link');
    await page.waitForFunction(()=>document.querySelector('#chat').value.endsWith('末行记号。'));
    assert.ok(!(await page.locator('#chat').inputValue()).includes('scene=2'));
    await paste('#rich',link);
    await page.waitForFunction(()=>document.querySelector('#rich').textContent.endsWith('末行记号。'));
    console.log('Native paste in textarea and rich editor retained the final paragraph.');
    await page.locator('#chat').fill('');
    await paste('#chat',link+'Delayed');
    await page.locator('#chat').fill('用户刚改了草稿');
    await page.waitForTimeout(1100);
    assert.equal(await page.locator('#chat').inputValue(),'用户刚改了草稿');
    await page.locator('#chat').fill('');
    await paste('#chat',link+'Denied');
    await page.waitForTimeout(750);
    assert.equal(await page.locator('#chat').inputValue(),'');
    console.log('Draft protection and rejection of verification text passed.');
  } finally {
    if (ctx) await ctx.close();
    chat.close();
    fs.rmSync(root,{recursive:true,force:true});
  }
}
test().catch(e=>{console.error(e);process.exitCode=1;});
