'use strict';
const byId = id => document.getElementById(id);
const input = byId('url'), toggle = byId('enabled'), statusLine = byId('status');
const result = byId('result'), draft = byId('draft');
let revision = 0;
chrome.storage.local.get({enabled:true}).then(settings => {
  toggle.checked = settings.enabled;
  toggle.disabled = false;
}).catch(() => { statusLine.textContent = '无法读取设置，请检查扩展状态。'; });

toggle.onchange = async () => {
  try { await chrome.storage.local.set({enabled:toggle.checked}); }
  catch { toggle.checked = !toggle.checked; statusLine.textContent = '保存设置失败。'; }
};

function reset() {
  ++revision;
  statusLine.textContent = '';
  result.hidden = true;
  draft.value = '';
  byId('copy').textContent = '复制草稿';
  byId('read').disabled = false;
  byId('read').textContent = '读取正文';
}
input.oninput = reset;
byId('form').onsubmit = async event => {
  event.preventDefault();
  reset();
  const id = revision;
  byId('read').textContent = '正在读取…';
  byId('read').disabled = true;
  try {
    const item = await Leaf.ask(input.value);
    if (id !== revision) return;
    draft.value = item.draft;
    byId('details').textContent = Leaf.count(item.text) + ' 字符 · ' + item.images + ' 张图';
    statusLine.textContent = item.warnings.join(' ');
    result.hidden = false;
  } catch (error) {
    if (id === revision) statusLine.textContent = error.message;
  } finally {
    if (id === revision) {
      byId('read').disabled = false;
      byId('read').textContent = '重新读取';
    }
  }
};
byId('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(draft.value);
    byId('copy').textContent = '已复制';
  } catch {
    draft.focus();
    draft.select();
    statusLine.textContent = '已选中草稿，请手动复制。';
  }
};
byId('save').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([draft.value], {type:'text/plain;charset=utf-8'}));
  a.download = 'wechat-article.txt';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href),3000);
};
