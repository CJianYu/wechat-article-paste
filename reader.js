/* Parse in a detached, inert template. Never mount or return any source HTML. */
(() => {
  'use strict';

  const noBody = '没有找到可读的公众号正文。请确认链接指向公开图文。';
  const restricted = '页面要求登录、付费或仅允许预览。请使用无需授权的公开图文。';
  const partial = '正文可能不完整，已停止导入。请核对原文后再试。';
  const tooLarge = '页面过大或结构过深，无法可靠提取。';
  const clean = s => (s || '').replace(/[\0-\x08\x0b\x0c\x0e-\x1f\x7f\u200b\u202a-\u202e\u2066-\u2069\ufeff]/g, '');
  const compact = s => clean(s).replace(/\s+/g, ' ').trim();
  const normalize = s => clean(s).replace(/\s+/g, '');

  function fragment(raw) {
    const tpl = document.createElement('template');
    tpl.innerHTML = raw;
    return tpl.content;
  }

  // Accept a string literal only. No expressions, script evaluation or interpolation.
  function decodeString(value) {
    const q = value[0];
    if ((q !== "'" && q !== '"') || value.at(-1) !== q || value.length < 2) return '';
    const simple = { n: '\n', r: '\r', t: '\t', '"': '"', "'": "'", '\\': '\\', '/': '/' };
    let out = '';
    for (let i = 1; i < value.length - 1; i++) {
      const c = value[i];
      if (c === q || c === '\n' || c === '\r') return '';
      if (c !== '\\') { out += c; continue; }
      const e = value[++i];
      if (e === 'x' || e === 'u') {
        const n = e === 'x' ? 2 : 4;
        const hex = value.slice(i + 1, i + 1 + n);
        if (hex.length !== n || /[^0-9a-f]/i.test(hex)) return '';
        out += String.fromCharCode(parseInt(hex, 16));
        i += n;
      } else if (Object.hasOwn(simple, e) && i < value.length - 1) {
        out += simple[e];
      } else return '';
    }
    return out;
  }

  function fields(script) {
    if (!script.includes('content_noencode')) return null;
    const start = /(?:^|[;{}\n])\s*window\s*\.\s*cgiDataNew\s*=\s*\{/.exec(script);
    if (!start) return null;
    const pairs = { '{': '}', '[': ']', '(': ')' };
    const data = Object.create(null);
    const stack = [];
    let part = start.index + start[0].length;
    for (let i = part; i < script.length; i++) {
      const c = script[i];
      if (c === '"' || c === "'") {
        while (++i < script.length && script[i] !== c) {
          if (script[i] === '\\') i++;
        }
      } else if (c === '/' || c === '\x60') {
        return null;
      } else if (pairs[c]) {
        if (stack.length >= 128) return null;
        stack.push(pairs[c]);
      } else if (stack.length && ')]}'.includes(c)) {
        if (stack.pop() !== c) return null;
      } else if (!stack.length && (c === ',' || c === '}')) {
        const entry = script.slice(part, i).trim();
        const key = /^(["']?)(title|author|nick_name|create_time|content_noencode)\1\s*:\s*/.exec(entry);
        if (key) {
          if (key[2] in data) return null;
          data[key[2]] = decodeString(entry.slice(key[0].length));
        }
        if (c === '}') return data.content_noencode ? data : null;
        part = i + 1;
      }
    }
    return null;
  }

  function checkGate(text) {
    const s = normalize(text);
    if (/环境异常|当前访问异常|请进行安全验证|完成验证后|请拖动滑块|访问过于频繁|访问频繁/.test(s))
      throw new Error('微信返回了验证或限流提示，未读取正文。请稍后再试。');
    if (/内容已被.{0,12}删除|文章已被删除|内容不存在|已停止访问|该链接已过期|此内容因违规|页面不存在/.test(s))
      throw new Error('文章已删除、失效或不可访问。请检查链接。');
    if (/付费阅读|购买后可|付费后可|以下内容为付费|登录后.{0,8}阅读|试读结束|请在微信(?:客户端|中)打开|仅限预览|预览链接|无权访问|没有访问权限/.test(s))
      throw new Error(restricted);
    if (/正文已截断|内容未加载完成|仅展示部分内容|继续阅读剩余内容/.test(s)) throw new Error(partial);
  }

  function strip(root) {
    for (const node of root.querySelectorAll('script,style,noscript,template,object,embed,svg,link,.code-snippet__line-index')) node.remove();
    if (root.querySelector('.paywall,.pay_read_mask,.paywall-content')) throw new Error(restricted);
    for (const node of root.querySelectorAll('button,form,input,select,textarea,#js_pay_content,#js_pay_area,.paywall,.pay_read_mask')) {
      checkGate(node.textContent);
      node.remove();
    }
  }

  function render(root) {
    const blocks = [];
    const lines = [];
    let images = 0, media = 0, count = 0;
    const line = () => lines.push('\n');
    function visit(node, depth) {
      if (depth > 160 || ++count > 90000) throw new Error(tooLarge);
      if (node.nodeType === 3) {
        lines.push(clean(node.data).replace(/\s+/g, ' '));
        return;
      }
      if (node.nodeType !== 1 && node.nodeType !== 11) return;
      const tag = node.localName || '';
      if (depth && (node.hidden || node.getAttribute('aria-hidden') === 'true' ||
          /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?\s*(?:;|$))/i.test(node.getAttribute('style') || ''))) return;
      if (tag === 'br' || tag === 'hr') return line();
      if (tag === 'img' || tag === 'mp-img') {
        lines.push('\n〔图片 ' + (++images) + '〕\n');
        return;
      }
      if (/^(audio|video|mpvoice|mpvideo|iframe|mp-common-videosnap|mp-common-mpaudio)$/.test(tag)) {
        media++;
        lines.push('\n〔音视频或嵌入内容〕\n');
        return;
      }
      if (tag === 'pre') {
        for (const br of node.querySelectorAll('br')) br.replaceWith('\n');
        const codes = Array.from(node.children).filter(el => el.localName === 'code');
        const raw = codes.length > 1 ? codes.map(el => el.textContent).join('\n') : node.textContent;
        const code = clean(raw).replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n');
        if (code.trim()) lines.push('\n\0' + (blocks.push(code) - 1) + '\0\n');
        return;
      }
      const block = /^(p|article|section|div|aside|header|footer|h[1-6]|li|ol|ul|blockquote|figure|figcaption|table|tr)$/.test(tag);
      if (block) line();
      if (tag === 'li') lines.push('• ');
      for (const child of node.childNodes) visit(child, depth + 1);
      if (tag === 'td' || tag === 'th') lines.push('\t');
      if (block) line();
    }
    visit(root, 0);
    const text = lines.join('').split('\n').map(s => s.trim()).filter(Boolean).join('\n\n')
      .replace(/\0(\d+)\0/g, (_, i) => blocks[i]);
    if (text.length > 600000) throw new Error(tooLarge);
    const prose = text.replace(/〔(?:图片 \d+|音视频或嵌入内容)〕|•/g, '').trim();
    const opening = normalize(prose.slice(0, 200));
    if (/^(?:当前)?(?:环境异常|访问异常|请完成验证|请进行安全验证|请拖动滑块|内容已被|此内容已被|(?:请)?登录后|请在微信|访问频繁|访问过于频繁|该文章已被删除|无权访问|没有访问权限|仅限预览)/.test(opening))
      checkGate(opening);
    if (/付费后可阅读全文|购买后可继续阅读|试读结束|剩余.{0,12}付费后可读|正文已截断|仅展示部分内容|内容未加载完成|继续阅读剩余内容/.test(normalize(prose.slice(-180))))
      throw new Error(partial);
    return { text, images, media, prose };
  }

  function parse(html) {
    if (typeof html !== 'string' || !html.trim()) throw new Error(noBody);
    if (html.length > 16 * 1024 * 1024) throw new Error(tooLarge);
    const root = fragment(html);
    let data;
    for (const script of root.querySelectorAll('script')) {
      const s = script.textContent;
      if (/\b(?:is_pay_subscribe|is_pay_article|is_paid_article|paywall|is_limit_user|is_preview|is_temp_url)['"]?\s*[:=]\s*['"]?(?:1\b|true\b)/.test(s))
        throw new Error(restricted);
      if (!data) data = fields(s);
    }
    strip(root);
    const get = selector => compact(root.querySelector(selector)?.textContent);
    const meta = selector => compact(root.querySelector(selector)?.getAttribute('content'));
    const title = (get('#activity-name') || meta('meta[property="og:title"]') || compact(data?.title) || get('title')).slice(0, 400);
    const account = (get('#js_name') || get('.rich_media_meta_nickname') || compact(data?.nick_name)).slice(0, 160);
    const author = (meta('meta[name="author"]') || get('#js_author_name') || compact(data?.author)).slice(0, 160);
    const published = (get('#publish_time') || meta('meta[property="article:published_time"]') || compact(data?.create_time)).slice(0, 80);

    const node = root.querySelector('#js_content') || root.querySelector('.rich_media_content');
    node?.remove();
    for (const el of root.querySelectorAll('title,#activity-name,#js_name,#js_author_name')) el.remove();
    checkGate(root.textContent);
    const dom = node && render(node);
    let embedded;
    if (title && data?.content_noencode) {
      let raw = data.content_noencode;
      if (!raw.includes('<') && raw.includes('&lt;')) raw = fragment(raw).textContent;
      const body = fragment(raw);
      strip(body);
      embedded = render(body);
    }
    if (dom?.prose && embedded?.prose && normalize(dom.prose) !== normalize(embedded.prose))
      throw new Error(partial);
    const result = dom?.prose ? dom : embedded;
    if (!result?.prose) {
      if (dom?.images || dom?.media || embedded?.images || embedded?.media)
        throw new Error('文章只有图片或音视频，无法提取文字。请换一篇文字图文。');
      throw new Error(noBody);
    }
    const warnings = [];
    if (!dom?.prose) warnings.push('仅从网页内嵌数据取得正文，未能核对显示内容。');
    if (!title) warnings.push('缺少文章标题。');
    if (result.images) warnings.push('已保留图片位置，未识别图中文字。');
    if (result.media) warnings.push('音视频或嵌入内容未转写。');
    if (normalize(result.prose).length < 80) warnings.push('正文较短，请核对是否依赖图片或动态加载。');
    return { title, account, author, published, text: result.text, images: result.images, warnings };
  }

  globalThis.LeafExtract = { parse };
})();

// Extension-only transport. Standalone parser tests never install it.
if (globalThis.chrome?.runtime?.id) {
  'use strict';
  const LIMIT = 16 * 1024 * 1024;

  // Only the extension worker may ask this document for a single public article.
  async function readOnce(url) {
    if (!url || Leaf.articleURL(url) !== url) throw Error('无效的文章地址。');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const response = await fetch(url, {
        credentials:'omit', cache:'no-store', redirect:'manual',
        referrerPolicy:'no-referrer', signal:ctrl.signal
      });
      if (response.type === 'opaqueredirect' || response.redirected ||
          response.status >= 300 && response.status < 400) throw Error('页面要求跳转，可能需要验证。已停止读取。');
      if (response.status === 429) throw Error('微信提示访问频繁，已停止读取。');
      if (response.status === 401 || response.status === 403) throw Error('访问受限，未取得公开正文。');
      if (response.status !== 200 || !response.body) throw Error('无法获取文章，HTTP ' + response.status + '。');
      if (response.url !== url) throw Error('响应地址与原文不符，已停止。');
      if (!/^(text\/html|application\/xhtml\+xml)(;|$)/i.test(response.headers.get('content-type') || ''))
        throw Error('收到的内容不是文章网页。');
      if (Number(response.headers.get('content-length')) > LIMIT) throw Error('页面超过 16 MB，已停止读取。');
      const stream = response.body.getReader();
      const decoder = new TextDecoder('utf-8', {fatal:true});
      const parts = [];
      let bytes = 0;
      for (;;) {
        const {done,value} = await stream.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > LIMIT) { ctrl.abort(); throw Error('页面超过 16 MB，已停止读取。'); }
        parts.push(decoder.decode(value,{stream:true}));
      }
      parts.push(decoder.decode());
      return LeafExtract.parse(parts.join(''));
    } catch (error) {
      if (error.name === 'AbortError') throw Error('读取超过 15 秒，已取消。');
      if (error instanceof TypeError) throw Error('网络、站点权限或网页编码异常，无法读取。');
      throw error;
    } finally {
      clearTimeout(timer);
      ctrl.abort();
    }
  }

  chrome.runtime.onMessage.addListener((message,sender,respond) => {
    if (message?.kind !== 'leaf.parse' || sender.id !== chrome.runtime.id || sender.tab ||
        (sender.url && sender.url !== chrome.runtime.getURL('worker.js'))) return;
    readOnce(message.url).then(article => respond({ok:true, article}))
      .catch(error => respond({ok:false, error:error.message}));
    return true;
  });
}
