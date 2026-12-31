/* An inert tree for reader.js in runtimes without a browser DOM.
 * Only supports the reader's selectors and common article markup. No HTML
 * serialization, URL loading, script evaluation, event dispatch or layout. */
function createInertDocument() {
  'use strict';
  const voidTags = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
  const rawTags = new Set('script style title textarea noscript iframe xmp noembed noframes'.split(' '));
  const wanted = new Set('id class style hidden aria-hidden property name content'.split(' '));
  const entities = Object.freeze({
    amp:'&', AMP:'&', lt:'<', LT:'<', gt:'>', GT:'>', quot:'"', QUOT:'"', apos:"'",
    nbsp:'\u00a0', ensp:'\u2002', emsp:'\u2003', thinsp:'\u2009', copy:'©', reg:'®',
    hellip:'…', ndash:'–', mdash:'—', lsquo:'‘', rsquo:'’', ldquo:'“', rdquo:'”',
    bull:'•', middot:'·', laquo:'«', raquo:'»', times:'×', divide:'÷', euro:'€',
    pound:'£', yen:'¥', trade:'™', deg:'°', plusmn:'±', larr:'←', rarr:'→',
    le:'≤', ge:'≥', ne:'≠', zwj:'\u200d', zwnj:'\u200c'
  });
  const tooLarge = () => { throw new Error('页面过大或结构过深，无法可靠提取。'); };
  const malformed = () => { throw new Error('网页结构异常或正文不完整，已停止导入。'); };
  function decode(s) {
    if (!s.includes('&')) return s;
    return s.replace(/&(#(?:[xX][\da-fA-F]{1,8}|\d{1,10})|[a-zA-Z][a-zA-Z0-9]{1,30});/g,
      (whole, name) => {
        if (name[0] !== '#') return Object.hasOwn(entities,name) ? entities[name] : whole;
        const cp = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2),16) : Number(name.slice(1));
        return cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? '\ufffd' : String.fromCodePoint(cp);
      });
  }

  function matcher(css) {
    const tests = css.split(',').map(item => {
      const s = item.trim(), v = s.slice(1);
      if (s[0] === '#') return n => n.attrs.id === v;
      if (s[0] === '.') return n => n.attrs.class && n.attrs.class.split(/\s+/).includes(v);
      const meta = /^meta\[(name|property)="([^"]+)"\]$/.exec(s);
      if (meta) return n => n.localName === 'meta' && n.attrs[meta[1]] === meta[2];
      if (/^[a-z][\w-]*$/.test(s)) return n => n.localName === s;
      throw new Error('正文选择器不受支持。');
    });
    return n => tests.some(test => test(n));
  }

  class Element {
    constructor(tag, attrs) {
      this.localName = tag;
      this.attrs = attrs;
      this.nodeType = tag ? 1 : 11;
      this.childNodes = [];
    }
    get hidden() { return 'hidden' in this.attrs; }
    getAttribute(key) { return this.attrs[key] ?? null; }
    get children() { return this.childNodes.filter(n => n.nodeType === 1); }
    get textContent() {
      const texts = [];
      function collect(n) {
        if (n.nodeType === 3) texts.push(n.data);
        else for (const child of n.childNodes) collect(child);
      }
      collect(this);
      return texts.join('');
    }
    find(css, first) {
      const test = matcher(css), found = [];
      function visit(n) {
        // Content of inert containers is not article metadata.
        if (n.localName === 'template' || n.localName === 'object' || n.localName === 'svg') return null;
        for (const child of n.childNodes) {
          if (child.nodeType !== 1) continue;
          if (test(child)) {
            if (first) return child;
            found.push(child);
          }
          const match = visit(child);
          if (match) return match;
        }
        return null;
      }
      const match = visit(this);
      return first ? match : found;
    }
    querySelector(css) { return this.find(css,true); }
    querySelectorAll(css) { return this.find(css,false); }
    // Keep detached subtrees intact so the reader can render them. Stable
    // slots avoid repeated array splices for pages with many script elements.
    remove() { this.replaceWith(''); }
    replaceWith(s) {
      if (!this.parent) return;
      this.parent.childNodes[this.slot] = {nodeType:3,data:String(s)};
      this.parent = null;
    }
  }

  function parse(html) {
    const limit = 10 * 1024 * 1024;
    if (typeof html !== 'string' || html.length > limit) tooLarge();
    // Count UTF-8 bytes without materializing a second large byte buffer.
    if (html.length > limit / 3) {
      let bytes = html.length;
      for (let i = 0; i < html.length; i++) {
        const cp = html.charCodeAt(i);
        if (cp < 128) continue;
        if (cp >= 0xd800 && cp <= 0xdbff && html.charCodeAt(i+1) >= 0xdc00 && html.charCodeAt(i+1) <= 0xdfff) i++;
        bytes += cp < 2048 ? 1 : 2;
        if (bytes > limit) tooLarge();
      }
    }
    const root = new Element('', Object.create(null)), stack = [root];
    const tag = /<(\/?)([a-z][\w:.-]*)(?=[\s/>])/iy;
    const attr = /[^\s=<>/"']+/y;
    const unquoted = /[^\s>]+/y;
    let pos = 0, count = 0, tokens = 0;
    function append(child) {
      if (++count > 60000) tooLarge();
      const parent = stack.at(-1);
      if (child.nodeType === 1) {
        child.parent = parent;
        child.slot = parent.childNodes.length;
      }
      parent.childNodes.push(child);
    }
    function text(raw) {
      if (raw) append({nodeType:3,data:decode(raw)});
    }
    function skipSpace() { while (pos < html.length && /\s/.test(html[pos])) pos++; }
    function through(needle) {
      const end = html.indexOf(needle,pos);
      if (end < 0) malformed();
      pos = end + needle.length;
    }
    while (pos < html.length) {
      if (++tokens > 125000) tooLarge();
      const next = html.indexOf('<',pos);
      if (next < 0) { text(html.slice(pos)); break; }
      text(html.slice(pos,next));
      pos = next;
      if (html.startsWith('<!--',pos)) { through('-->'); continue; }
      if (html.startsWith('<!',pos) || html.startsWith('<?',pos)) { through('>'); continue; }
      tag.lastIndex = pos;
      const t = tag.exec(html);
      if (!t) { text('<'); pos++; continue; }
      if (t[2].length > 120) tooLarge();
      const name = t[2].toLowerCase();
      pos = tag.lastIndex;
      if (t[1]) {
        through('>');
        for (let i = stack.length - 1; i > 0; i--) {
          if (stack[i].localName === name) { stack.length = i; break; }
        }
        continue;
      }

      const attrs = Object.create(null);
      let selfClosing = false, num = 0;
      while (true) {
        skipSpace();
        if (pos >= html.length) malformed();
        if (html[pos] === '>') { pos++; break; }
        if (html.startsWith('/>',pos)) { pos += 2; selfClosing = true; break; }
        if (++num > 192) tooLarge();
        attr.lastIndex = pos;
        const a = attr.exec(html);
        if (!a) malformed();
        if (a[0].length > 256) tooLarge();
        const key = a[0].toLowerCase();
        pos = attr.lastIndex;
        skipSpace();
        let value = '';
        if (html[pos] === '=') {
          pos++;
          skipSpace();
          const q = html[pos];
          if (q === '"' || q === "'") {
            const end = html.indexOf(q,++pos);
            if (end < 0) malformed();
            value = html.slice(pos,end);
            pos = end + 1;
          } else {
            unquoted.lastIndex = pos;
            const u = unquoted.exec(html);
            if (!u) malformed();
            value = u[0];
            pos = unquoted.lastIndex;
          }
        }
        if (wanted.has(key) && !(key in attrs)) {
          if (value.length > 65536) tooLarge();
          attrs[key] = decode(value);
        }
      }
      const node = new Element(name,attrs);
      append(node);
      if (rawTags.has(name)) {
        // A script is always data, even if its text contains HTML-like tags.
        const close = new RegExp('</'+name+'[\\t\\r\\n\\f ]*/?>','ig');
        close.lastIndex = pos;
        const end = close.exec(html);
        if (!end) malformed();
        if (name === 'script' || name === 'title' || name === 'textarea') {
          const raw = html.slice(pos,end.index);
          node.childNodes.push({nodeType:3,data:name === 'script' ? raw : decode(raw)});
        }
        pos = close.lastIndex;
      } else if (!voidTags.has(name) && !selfClosing) {
        if (stack.length >= 160) tooLarge();
        stack.push(node);
      }
    }
    if (stack.some(n => n.attrs.id === 'js_content' || n.attrs.class?.split(/\s+/).includes('rich_media_content'))) malformed();
    return root;
  }
  return {
    createElement(name) {
      if (name !== 'template') malformed();
      return {set innerHTML(source) { this.content = parse(source); }};
    }
  };
}
