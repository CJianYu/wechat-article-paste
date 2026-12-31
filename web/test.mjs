// Run: node web/build.mjs && node web/test.mjs (Node 22+). Zero live traffic.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
const code = await readFile(new URL('./dist/index.js',import.meta.url),'utf8');
const app=(await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))).default;
const host='https://tiedu.invalid';
const url='https://mp.weixin.qq.com/s/SyntheticFixture';
let n=0,handler;
globalThis.fetch=async (dest,options)=>{
  assert.equal(dest,url);
  assert.equal(options.credentials,'omit');
  assert.equal(options.redirect,'manual');
  assert.equal(options.method,'GET');
  assert.equal(options.headers.cookie,undefined);
  n++;
  return handler();
};
function fixture(html,code=200,headers={}){
  handler=()=>{
    const reply=new Response(html,{status:code,headers:{'content-type':'text/html',...headers}});
    Object.defineProperty(reply,'url',{value:url});
    return reply;
  };
}
const post=(body,{path='/mcp',auth=true,origin=host}={})=>app.fetch(new Request(host+path,{
  method:'POST',headers:{origin,'content-type':'application/json','x-tiedu':'preview',...(auth?{'oai-authenticated-user-id':'test'}:{})},
  body:JSON.stringify(body)}));
async function rpc(method,params={},overrides){
  const reply=await post({jsonrpc:'2.0',id:17,method,params},overrides);
  return reply.json();
}
async function read(args={url}){
  const reply=await rpc('tools/call',{name:'read_wechat_article',arguments:args});
  const item=JSON.parse(reply.result.content[0].text);
  assert.equal(reply.result.isError,item.status!=='ok');
  return item;
}
test('discover and list the tool under current and prior protocol versions',async()=>{
  const a=await rpc('server/discover');
  assert.ok(a.result.supportedVersions.includes('2026-07-28'));
  const b=await rpc('initialize',{protocolVersion:'2025-06-18'});
  assert.equal(b.result.protocolVersion,'2025-06-18');
  const {tools}=(await rpc('tools/list')).result;
  assert.equal(tools.length,1);assert.equal(tools[0].name,'read_wechat_article');
  assert.deepEqual(tools[0].inputSchema.required,['url']);assert.equal(n,0);
});
test('reject absent host identity, third-party origins and credential links before fetch',async()=>{
  assert.equal((await rpc('tools/call',{name:'read_wechat_article',arguments:{url}},{auth:false})).error.code,-32001);
  assert.equal((await post({url},{path:'/read',auth:false})).status,403);
  assert.equal((await post({url},{path:'/read',origin:'https://other.invalid'})).status,403);
  for(const u of [url+'?pass_ticket=dummy',url+'#token=dummy',url.replace('qq.com','qq.com.example'),'file:///home/sample','http://127.0.0.1']){
    assert.equal((await read({url:u})).status,'invalid_url');
  }
  assert.equal((await read({url,html:'<p>override</p>'})).status,'invalid_arguments');
  assert.equal(n,0);
});
test('reject HTTP errors, verification, paywalls, teaser and incomplete HTML',async()=>{
  for(const [code,html,meta,status] of [
    [302,'',{'location':'/captcha'},'verification_required'],[301,'',{'location':'/s/OtherArticle'},'redirect_blocked'],
    [206,'',{},'incomplete'],[404,'',{},'unavailable'],[403,'',{},'restricted'],[429,'',{},'throttled'],
    [200,'<p>请完成验证后再访问</p>',{},'verification_required'],
    [200,'<div id="js_content">访问异常</div>',{},'verification_required'],
    [200,'<div id="js_content">请完成安全验证</div>',{},'verification_required'],
    [200,'<div id="js_content">需要验证后才能继续浏览</div>',{},'verification_required'],
    [200,'<div id="js_content">页面不存在</div>',{},'unavailable'],
    [200,'<div id="js_content">此链接已过期</div>',{},'unavailable'],
    [200,'<div id="js_content">预览文字</div><button>付费阅读</button>',{},'restricted'],
    [200,'<div id="js_content"><img></div>',{},'media_only'],
    [200,'<meta property="og:description" content="简介">',{},'no_body'],
    [200,'<div id="js_content"><p>开头</p>',{},'incomplete'],
    [200,'<div id="js_content">不是 HTML</div>',{'content-type':'text/plain'},'not_html']
  ]) {
    fixture(html,code,meta);
    const old=n,item=await read();
    assert.equal(n,old+1);
    assert.equal(item.status,status);
    assert.equal(item.text,undefined);
  }
});
test('cross-check DOM, embedded text and images, never execute page scripts',async()=>{
  const page='<h1 id="activity-name">星光</h1><div id="js_content">风吹过。<img>山间。</div>'+
    '<script>window.cgiDataNew={content_noencode:"<p>风吹过。</p><p>山间。</p>"};throw Error("not executed")</script>';
  fixture(page);
  const a=await read({url:url+'?scene=3#rd'});
  assert.equal(a.status,'ok');assert.equal(a.views,'match');assert.equal(a.images,1);
  assert.ok(a.text.endsWith('山间。'));
  fixture(page.replace('山间。','另一个结尾。'));
  assert.equal((await read()).status,'incomplete');
});
test('paginate Unicode safely and reject changed text on continuation',async()=>{
  const p='月🌙水'.repeat(4400)+'末段。';
  fixture('<div id="js_content">'+p+'</div>');
  let a=await read(),s='',count=0;
  const cursor=a.next_cursor;
  do {
    count++;assert.ok(count<10);assert.equal(a.offset,Array.from(s).length);
    s+=a.text;
    if(a.next_cursor===null)break;
    a=await read({url,cursor:a.next_cursor});
  } while(true);
  assert.equal(count,3);assert.equal(s,p);
  const ui=await post({url},{path:'/read'});
  assert.equal((await ui.json()).text,p);
  fixture('<div id="js_content">正文变化。</div>');
  assert.equal((await read({url,cursor})).status,'stale_cursor');
});
test('show the reader home page without external assets',async()=>{
  const r=await app.fetch(new Request(host));
  assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');
  const html=await r.text();assert.match(html,/id="url"/);assert.ok(!/<script src/.test(html));
});

test('preview rejects encoded credentials and strips tracking before sending',async()=>{
  const page=await (await app.fetch(new Request(host))).text();
  const script=page.split('<script>')[1].split('</script>')[0];
  const nodes={};const posted=[];
  const context=vm.createContext({URL,URLSearchParams,AbortController,
    document:{getElementById(id){return nodes[id]??={removeAttribute(){}};}},
    fetch:async(path,opts)=>{posted.push([path,JSON.parse(opts.body)]);return {json:async()=>({status:'no_body'})};}
  });
  new vm.Script(script).runInContext(context);
  for(const value of [url+'?%6Bey=private',url+'?is_preview=1',url+'?scene=2#rd']){
    nodes.url.value=value;
    await nodes.form.onsubmit({preventDefault(){}});
  }
  assert.deepEqual(posted,[['/read',{url}]]);
});
