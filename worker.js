'use strict';
importScripts('common.js');

const allowedOrigins = new Set(chrome.runtime.getManifest().content_scripts[0].matches
  .map(pattern => new URL(pattern).origin));
const offscreenURL = chrome.runtime.getURL('reader.html');
const inFlight = new Map();
let starting;

async function ensureReader() {
  if (starting) return starting;
  starting = (async () => {
    const found = await chrome.runtime.getContexts({
      contextTypes:['OFFSCREEN_DOCUMENT'], documentUrls:[offscreenURL]
    });
    if (!found.length) {
      await chrome.offscreen.createDocument({
        url:'reader.html', reasons:['DOM_PARSER'],
        justification:'在扩展隔离页面内解析公开图文，返回纯文字，不打开文章标签页。'
      });
    }
  })();
  try { await starting; } finally { starting = undefined; }
}

function allowed(sender) {
  if (sender.id !== chrome.runtime.id) return false;
  if (sender.url === chrome.runtime.getURL('popup.html')) return true;
  return sender.tab && sender.frameId === 0 && allowedOrigins.has(sender.origin);
}

async function read(url) {
  await ensureReader();
  return await chrome.runtime.sendMessage({kind:'leaf.parse', url});
}

chrome.runtime.onMessage.addListener((request, sender, respond) => {
  if (request?.kind !== 'leaf.read' || !allowed(sender)) return;
  const url = Leaf.articleURL(request.url);
  if (!url || url !== request.url) {
    respond({ok:false, error:'链接格式不受支持。'}); return;
  }
  if (!inFlight.has(url)) {
    if (inFlight.size >= 3) {
      respond({ok:false, error:'已有多篇文章正在读取，请稍候。'}); return;
    }
    inFlight.set(url, read(url).catch(() => ({
      ok:false, error:'无法启动本地解析，请检查扩展权限和浏览器版本。'
    })).finally(() => inFlight.delete(url)));
  }
  inFlight.get(url).then(respond);
  return true;
});

// Draw the toolbar mark at native size. No external artwork or remote code.
function draw(size) {
  const ctx = new OffscreenCanvas(size, size).getContext('2d');
  ctx.scale(size / 128, size / 128);
  ctx.fillStyle = '#123f37';
  ctx.beginPath(); ctx.roundRect(0,0,128,128,32); ctx.fill();
  ctx.fillStyle = '#f8f9e9';
  ctx.fill(new Path2D('M28 30h29c11 0 17 6 17 17v52c-9-6-13-7-22-7H28z'));
  ctx.fillStyle = '#bdec73';
  ctx.fill(new Path2D('M61 102V55c0-20 16-29 44-32v36c0 23-13 35-44 43Z'));
  ctx.lineWidth = 6; ctx.lineCap = 'round'; ctx.strokeStyle = '#123f37';
  ctx.stroke(new Path2D('M61 102c1-21 11-43 28-59M38 46h12m-12 14h8'));
  return ctx.getImageData(0, 0, size, size);
}
if (typeof OffscreenCanvas !== 'undefined' && typeof Path2D !== 'undefined') {
  chrome.action.setIcon({imageData:{16:draw(16),32:draw(32)}}).catch(() => {});
}
