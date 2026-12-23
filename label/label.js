// 仕入れシートの「QR印刷」から開くラベル印刷画面。
// #id=管理番号&q=枚数&n=商品名&s=サイズ を、商品の数だけ繰り返して受け取る
import { h, $ } from '../js/dom.js';
import { toStockNo } from '../js/model.js';
import { modelLine, shortName } from './text.js';

const MAX_COPIES = 200;
let items = [];

function readItems() {
  const p = new URLSearchParams(location.hash.slice(1));
  const [n, s, q] = ['n', 's', 'q'].map((key) => p.getAll(key));
  return p.getAll('id').map((id, i) => ({
    id: toStockNo(id), name: shortName(n[i]), extra: modelLine(n[i], s[i]), copies: clampCopies(q[i]),
  })).filter((item) => item.id);
}
const clampCopies = (v) => Math.min(MAX_COPIES, Math.max(0, Math.floor(Number(v ?? 1)) || 0));

// 9文字なので一番小さいQR（21×21マス）で、汚れに一番強い設定（H）にできる
function qrSvg(text) {
  const qr = window.qrcode(1, 'H');
  qr.addData(text, 'Alphanumeric');
  qr.make();
  const size = qr.getModuleCount(), quiet = 3;
  let d = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (qr.isDark(y, x)) d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size + quiet * 2} ${size + quiet * 2}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.append(document.createElementNS(ns, 'path'));
  svg.firstChild.setAttribute('d', d);
  return svg;
}

const labelOf = (item) => h('div', { class: item.extra ? 'label has-extra' : 'label' },
  h('div', { class: 'label-code' }, qrSvg(item.id), h('div', { class: 'label-no' }, item.id)),
  h('div', { class: 'label-text' }, h('div', { class: 'label-name' }, item.name),
    item.extra && h('div', { class: 'label-model' }, item.extra)));

function refresh() {
  const total = items.reduce((sum, item) => sum + item.copies, 0);
  $('btn-print').textContent = total ? `🖨 ${total}枚を印刷` : '枚数を入れてください';
  $('btn-print').disabled = !total;
  $('sheet').replaceChildren(...items.flatMap((item) =>
    Array.from({ length: item.copies }, () => h('div', { class: 'sheet-page' }, labelOf(item)))));
}

function itemRow(item) {
  const preview = labelOf(item);
  return h('li', null, preview, h('div', { class: 'fields' },
    h('label', null, 'ラベルの商品名（直せます。シートは変わりません）', h('input', { type: 'text', class: 'name', value: item.name,
      oninput: (ev) => { item.name = ev.target.value; preview.querySelector('.label-name').textContent = item.name; refresh(); } })),
    h('label', null, '枚数', h('input', { type: 'number', class: 'copies', min: 0, max: MAX_COPIES, value: item.copies,
      oninput: (ev) => { item.copies = clampCopies(ev.target.value); refresh(); } }))));
}

function setRotated(on) {
  document.documentElement.classList.toggle('is-rotated', on);
  $('page-size').textContent = `@page { size: ${on ? '29mm 62mm' : '62mm 29mm'}; margin: 0; }`;
}

function render() {
  items = readItems();
  $('work').hidden = !items.length;
  $('error').hidden = !!items.length;
  $('error').textContent = '印刷する商品がありません。仕入れシートの「QR印刷」のリンクから開いてください。';
  $('items').replaceChildren(...items.map(itemRow));
  refresh();
  if (items.length) $('btn-print').focus();   // Enterだけで印刷に進める
}

const ROTATE_KEY = 'stockLabel.rotate';
try { $('rotate').checked = localStorage.getItem(ROTATE_KEY) === '1'; } catch (e) { /* 覚えられないだけ */ }
setRotated($('rotate').checked);
$('rotate').addEventListener('change', () => {
  setRotated($('rotate').checked);
  try { localStorage.setItem(ROTATE_KEY, $('rotate').checked ? '1' : ''); } catch (e) { /* 同上 */ }
});
$('btn-print').addEventListener('click', () => window.print());
window.addEventListener('hashchange', render);
render();
