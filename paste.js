/* Capture the editor before preventing a paste. Null means keep the original
 * paste. insert() and undo() resolve to booleans. On failure offer manual
 * copy; never retry a write automatically. Nothing here submits a message. */
(() => {
  'use strict';

  const revisions = new WeakMap();
  const richSelector = [
    '#prompt-textarea', '.ProseMirror', '.ql-editor', '[role="textbox"]',
    '[data-testid="chat-input"]', '[data-lexical-editor="true"]'
  ].join(',');

  function find(target) {
    const node = target?.nodeType === 1 ? target : target?.parentElement;
    const el = node?.closest('textarea,[contenteditable]');
    if (!el || !el.isConnected || el.disabled || el.readOnly ||
        el.closest('[inert],[hidden],[aria-hidden="true"],[aria-disabled="true"],' +
                   '[aria-readonly="true"],[role="search"],[role="searchbox"]')) return null;
    if (el.localName !== 'textarea' && !(el.isContentEditable && el.matches(richSelector))) return null;
    const labels = ['id', 'name', 'aria-label', 'placeholder', 'data-placeholder']
      .map(name => el.getAttribute(name) || '').join(' ');
    if (/\b(search|filter|rename)\b|搜索|搜尋|筛选|重命名/i.test(labels)) return null;
    const css = el.ownerDocument.defaultView.getComputedStyle(el);
    return el.getClientRects().length && css.visibility === 'visible' && css.opacity !== '0' ? el : null;
  }

  // An edit followed by a second edit restoring the original text still
  // invalidates the pending paste. No listeners retain the draft contents.
  function watch(el) {
    if (revisions.has(el)) return;
    revisions.set(el, 0);
    const bump = () => revisions.set(el, revisions.get(el) + 1);
    el.addEventListener('input', bump, true);
    el.addEventListener('compositionstart', bump, true);
  }

  const focused = el => el.contains(el.ownerDocument.activeElement);
  const value = el => el.localName === 'textarea' ? el.value : el.innerHTML;
  const mark = el => ({ value: value(el), rev: revisions.get(el) });
  const normalize = text => text.replace(/[\r\n\u200b\ufeff]/g, '').replace(/\u00a0/g, ' ');

  function snapshot(el) {
    if (!el || find(el) !== el || !focused(el)) return null;
    const doc = el.ownerDocument;
    watch(el);
    const s = { el, doc, href: doc.location.href, before: mark(el), area: el.localName === 'textarea' };
    if (s.area) {
      s.start = el.selectionStart;
      s.end = el.selectionEnd;
      s.direction = el.selectionDirection;
      return s;
    }
    const selection = doc.getSelection();
    if (selection?.rangeCount !== 1) return null;
    const r = selection.getRangeAt(0);
    if (!el.contains(r.commonAncestorContainer)) return null;
    // DOM Ranges are live. Save the actual endpoints and reject detached nodes.
    s.first = r.startContainer;
    s.start = r.startOffset;
    s.last = r.endContainer;
    s.end = r.endOffset;
    const left = doc.createRange();
    const right = doc.createRange();
    left.selectNodeContents(el);
    right.selectNodeContents(el);
    left.setEnd(s.first, s.start);
    right.setStart(s.last, s.end);
    s.left = left.toString();
    s.right = right.toString();
    s.empty = !el.textContent && simple(el);
    return s;
  }

  function matches(s, expected) {
    return !!expected && s.doc.location.href === s.href && s.el.ownerDocument === s.doc &&
      find(s.el) === s.el && revisions.get(s.el) === expected.rev && value(s.el) === expected.value;
  }

  function unchanged(s) {
    return !!s && !s.after && matches(s, s.before) &&
      (s.area || (s.el.contains(s.first) && s.el.contains(s.last)));
  }

  function simple(el) {
    return !el.querySelector('[contenteditable="false"],[role="button"],[data-mention],'+
      ':not(p,br,div,span,strong,em,b,i,code)');
  }

  function restoreFocus(s, expected) {
    if (!matches(s, expected) || s.doc.hidden) return false;
    const active = s.doc.activeElement;
    if (active && !focused(s.el) && (active.isContentEditable || active.matches('input,textarea'))) return false;
    s.el.focus({ preventScroll: true });
    return focused(s.el) && matches(s, expected);
  }

  function writeArea(s, expected, next, start, end, direction, data) {
    const win = s.doc.defaultView;
    const init = { bubbles: true, composed: true, inputType: data === null ? 'historyUndo' : 'insertText', data };
    if (s.el.maxLength >= 0 && next.length > s.el.maxLength) return false;
    if (!s.el.dispatchEvent(new win.InputEvent('beforeinput', { ...init, cancelable: true })) ||
        !focused(s.el) || !matches(s, expected)) return false;
    // Use the native setter so controlled React fields notice the input event.
    const setter = Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(s.el, next);
    s.el.setSelectionRange(start, end, direction);
    s.el.dispatchEvent(new win.InputEvent('input', init));
    return true;
  }

  function writeRich(s, text) {
    const r = s.doc.createRange();
    if (text === null) {
      r.selectNodeContents(s.el);
    } else {
      if (!unchanged(s)) return false;
      r.setStart(s.first, s.start);
      r.setEnd(s.last, s.end);
    }
    const selection = s.doc.getSelection();
    selection.removeAllRanges();
    selection.addRange(r);
    if (!focused(s.el) || !matches(s, text === null ? s.after : s.before)) return false;
    // Keep edits inside the current editor's native input / undo lifecycle.
    s.doc.execCommand(text === null ? 'delete' : 'insertText', false, text ?? '');
    return true;
  }

  async function edit(s, text) {
    const undoing = text === null;
    const expected = undoing ? s.after : s.before;
    if (!restoreFocus(s, expected)) return false;
    let next;
    if (s.area) {
      const original = s.before.value;
      next = undoing ? original : original.slice(0, s.start) + text + original.slice(s.end);
      const caret = undoing ? s.start : s.start + text.length;
      if (!writeArea(s, expected, next, caret, undoing ? s.end : caret,
                     undoing ? s.direction : 'none', text)) return false;
    } else {
      next = undoing ? '' : normalize(s.left + text + s.right);
      if (!writeRich(s, text)) return false;
    }
    const rev = revisions.get(s.el);
    // Give controlled editors a turn to reconcile or reject the input.
    await new Promise(resolve => setTimeout(resolve, 45));
    if (s.doc.location.href !== s.href || find(s.el) !== s.el || revisions.get(s.el) !== rev ||
        (s.area ? s.el.value : normalize(s.el.textContent)) !== next) return false;
    if (!undoing) s.after = mark(s.el);
    else s.after = null;
    return true;
  }

  async function insert(s, text) {
    try {
      if (!unchanged(s) || typeof text !== 'string' || !text.trim()) return false;
      return await edit(s, text.replace(/\r\n?/g, '\n'));
    } catch { return false; }
  }

  // Never use document-wide undo or inject saved HTML. Rich editors can be
  // cleared safely only if the initial editor was empty with no embedded items.
  async function undo(s) {
    try {
      if (!s?.after || !matches(s, s.after) || (!s.area && !(s.empty && simple(s.el)))) return false;
      return await edit(s, null);
    } catch { return false; }
  }

  globalThis.LeafEditor = Object.freeze({ find, snapshot, unchanged, insert, undo });
})();

// Automatic expansion is restricted to a single, trusted paste into a composer.
(() => {
  'use strict';
  let enabled = false;
  let active;
  const stop = () => {
    if (!active) return;
    clearTimeout(active.timer);
    active.host.remove();
    active = undefined;
  };

  chrome.storage.local.get({enabled:true}).then(prefs => { enabled = prefs.enabled; }).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.enabled) {
      enabled = changes.enabled.newValue === true;
      if (!enabled) stop();
    }
  });
  window.addEventListener('pagehide', stop);
  window.addEventListener('popstate', stop);
  window.addEventListener('keydown', e => {
    if (active && e.key === 'Escape') stop();
  }, true);

  function show(job, title, description, actions = [], timeout = 0) {
    if (active !== job) return;
    clearTimeout(job.timer);
    const root = job.root;
    root.replaceChildren();
    const style = document.createElement('style');
    style.textContent =
      ':host{all:initial;position:fixed;right:18px;top:70px;width:min(344px,calc(100vw - 36px));z-index:2147483647;color-scheme:light}' +
      'aside{position:relative;background:#fbfcf7;color:#123f37;font:14px/1.55 system-ui,sans-serif;border-radius:18px;' +
      'box-shadow:0 9px 46px #102f2d24;padding:17px 19px;border:1px solid #d7e1d9;text-align:left}' +
      'b{display:block;font-size:12px;font-weight:650;color:#49766b;letter-spacing:.5px} b:before{content:"";background:#80b648;' +
      'display:inline-block;width:12px;height:12px;border-radius:12px 1px 12px 1px;margin-right:7px;vertical-align:-1px}' +
      'h3{font:650 15px/1.45 system-ui,sans-serif;margin:9px 12px 5px 0;overflow-wrap:anywhere}' +
      'p{font-size:13px;color:#506760;margin:0;overflow-wrap:anywhere}' +
      'button{cursor:pointer;border:0;font:600 13px/1.5 system-ui;color:#153e35;background:#e4ede6;border-radius:9px;padding:7px 12px;margin:13px 8px 0 0}' +
      'button:first-of-type{background:#16483b;color:white}button:hover{filter:brightness(.94)}button.close{position:absolute;right:10px;top:9px;' +
      'font-size:20px;background:none!important;color:#48665b!important;margin:0;padding:0 7px}';
    const card = document.createElement('aside');
    card.setAttribute('role','status');
    const add = (tag,text) => {
      const el = document.createElement(tag);
      el.textContent = text;
      card.append(el);
      return el;
    };
    add('b','贴读  /  公众号文章');
    add('h3',title);
    add('p',description);
    for (const [label, handler] of actions) {
      const b = add('button',label);
      b.type = 'button';
      b.onclick = e => {
        if (!e.isTrusted || b.disabled || active !== job) return;
        b.disabled = true;
        Promise.resolve(handler(b)).finally(() => { b.disabled = false; });
      };
    }
    const close = add('button','×');
    close.type = 'button';
    close.className = 'close';
    close.setAttribute('aria-label','关闭');
    close.onclick = stop;
    root.append(style,card);
    if (timeout) job.timer = setTimeout(() => { if (active === job) stop(); }, timeout);
  }

  const copy = (label,text) => [label, async button => {
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = '已复制';
    } catch { button.textContent = '复制失败，请用扩展面板'; }
  }];

  async function expand(job) {
    const {snap,url} = job;
    async function linkOnly() {
      if (active !== job) return;
      if (await LeafEditor.insert(snap,url)) { if (active === job) stop(); }
      else show(job,'没有改写草稿','请检查输入框。',[copy('复制链接',url)]);
    }
    const linkAction = ['只贴链接',linkOnly];
    show(job,'正在读取公开文章…','取得文字后会填入当前草稿。按 Esc 取消填入。',[
      ['只贴链接',() => { job.skip = true; return linkOnly(); }]
    ]);
    let article;
    try { article = await Leaf.ask(url); }
    catch (error) {
      if (active === job && !job.skip) show(job,'没能读取文章',error.message,[linkAction, copy('复制链接',url)],30000);
      return;
    }
    if (active !== job || job.skip || document.location.href !== snap.href) {
      if (active === job && !job.skip) stop();
      return;
    }
    const {draft, text, images, warnings} = article;
    const stats = Leaf.count(text) + ' 字符' + (images ? ' · ' + images + ' 张图未识别' : '');
    const fallback = copy('复制带来源的正文',draft);
    const manual = () => show(job,'请核对草稿后再粘贴',stats + '。输入框已变化或拒绝自动填入。',[fallback],60000);
    const insert = async () => {
      if (active !== job) return;
      const ok = await LeafEditor.insert(snap,draft);
      if (active !== job) return;
      if (!ok) return manual();
      const actions = [];
      if (snap.area || snap.empty) actions.push(['撤销', async () => {
        const restored = await LeafEditor.undo(snap);
        if (active !== job) return;
        if (restored) stop();
        else show(job,'请在输入框中检查','草稿已变化，未自动撤销。',[],4500);
      }]);
      show(job,'已填入草稿，尚未发送',stats + '。' + (warnings[0] || '确认内容后再发送。'),actions,8000);
    };
    if (!LeafEditor.unchanged(snap) || document.hidden || !snap.el.contains(document.activeElement))
      return manual();
    if (draft.length > 24000) {
      show(job,'长文已读取',stats + '。请留意当前 AI 的输入长度限制。',
        [['填入草稿',insert],fallback,linkAction],60000);
    } else await insert();
  }

  window.addEventListener('paste', e => {
    if (!enabled || !e.isTrusted || !e.cancelable || e.defaultPrevented || !chrome.runtime?.id) return;
    const editor = LeafEditor.find(e.target);
    if (!editor || !e.clipboardData || e.clipboardData.files?.length) return;
    const url = Leaf.articleURL(e.clipboardData.getData('text/plain'));
    if (!url) return;
    const snap = LeafEditor.snapshot(editor);
    if (!snap) return;
    stop();
    const host = document.createElement('div');
    const root = host.attachShadow({mode:'closed'});
    document.documentElement.append(host);
    e.preventDefault();
    e.stopImmediatePropagation();
    const job = active = {host,root,snap,url};
    expand(job).catch(() => show(job,'无法完成自动填入','请使用工具栏面板。',[copy('复制链接',url)]));
  }, true);
})();
