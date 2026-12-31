// Generate one Worker module from the same URL guard and extraction code as the extension.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=dirname(fileURLToPath(import.meta.url));
const load=name=>readFile(resolve(root,name),'utf8');
const output=resolve(process.argv[2] || resolve(root,'dist/index.js'));
const slice=(s,start,end)=>{
  const a=s.indexOf(start), b=s.indexOf(end,a);
  if (a<0 || b<a) throw Error('Extension source changed. Update web/build.mjs.');
  return s.slice(a,b);
};
const guard=slice(await load('../common.js'),'  const host =','  function compose');
const extract=slice(await load('../reader.js'),'  const noBody =','  globalThis.LeafExtract')
  .replace('环境异常|当前访问异常','环境异常|访问异常')
  .replace('images: result.images, warnings','images: result.images, warnings, views: dom?.prose && embedded?.prose ? "match" : dom?.prose ? "dom_only" : "embedded_only"');
const server=await load('server.mjs');
const precheck=guard+'\n'+slice(server,'function cleanLink(input)','async function getArticle').replace("throw new Stop('invalid_url',","throw new Error(");
const page=(await load('page.html')).replace('/* INSERT_URL_GUARD */',()=>precheck);
const src=[
  '// Generated with node web/build.mjs. MIT, WeChat Article Paste contributors.',
  await load('inert-adapter.js'),
  'const document = createInertDocument();',
  'const {articleURL,parse} = (()=>{',
  guard,extract,
  'return {articleURL,parse};})();',
  'const home='+JSON.stringify(page)+';',
  server
].join('\n');
await mkdir(dirname(output),{recursive:true});
await writeFile(output,src);
console.log('Built',output);
