// =====================================================================
//  棚卸しの画面。JANと在庫QRを続けて読んで数え、スプシ「在庫一覧」との差を出す
//
//  ・数は1回読むごとに端末へ保存する。閉じても続きから数えられる
//  ・在庫を書き換えることはしない（差を見せるだけ）
//  ・在庫QRの中身のうち、端末に残すのは商品名・JAN・ASIN・何個入りか、だけ。金額は残さない
// =====================================================================
import { $, downloadCsv, h } from './dom.js';
import { errorText, isoDate, num } from './format.js';
import { fetchInventory, fetchStock } from './keepa.js';
import { isAsin, toStockNo } from './model.js';
import { BarcodeScanner, isValidGtin, normalizeCode, unlockFeedbackAudio } from './scanner.js';
import { state } from './state.js';
import { loadCount, saveCount } from './store.js';
import { KINDS, addRead, changeQty, compare, piecesOf, tallyCsv } from './tally.js';
import { backToScan, onViewChange, showView } from './view.js';

const REPEAT_MS = 2000;     // 同じバーコードは、この間カメラから外れたら「次の1個」とみなす
const DOUBLE_MS = 3000;     // この間にQRとJANを続けて読んだら、同じ1個かもしれない
const UNDO_MAX = 30;

let { counts, info } = loadCount();
let undo = [];              // 直す前の counts
let result = null;          // 在庫一覧と比べた結果
let book = { url: '', items: [] };   // 商品名を出すために覚えておく在庫一覧
let camera = null;
let cameraOn = false;
let reads = [];             // 直前の2回 [{ code, at }]
const notes = new Map();    // 在庫QRの商品が分からない理由（端末には残さない）
const rows = new Map();     // コード → 一覧の行。読むたびに作り直すと、入力中の数が消える

export function bindCountView() {
  $('btn-count').addEventListener('click', () => showView('count'));
  $('btn-count-back').addEventListener('click', backToScan);
  $('btn-count-cam').addEventListener('click', () => (cameraOn ? stopCamera() : startCamera()));
  $('btn-count-undo').addEventListener('click', () => {
    if (!undo.length) return;
    counts = undo.pop();
    reads = [];
    changed();
    resolveStock();
  });
  $('btn-count-diff').addEventListener('click', showDiff);
  $('btn-count-csv').addEventListener('click', () => downloadCsv(tallyCsv(counts, info, result), `棚卸し_${isoDate(Date.now())}.csv`));
  $('btn-count-clear').addEventListener('click', () => {
    if (!confirm('数えた数を全部消して、最初から数え直しますか？（元に戻せません）')) return;
    [counts, info, undo, reads] = [[], {}, [], []];
    notes.clear();
    setNotice('');
    changed();
  });
  $('btn-count-setup').addEventListener('click', () => $('btn-settings').click());
  $('form-count').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const value = $('count-code').value.normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (value) takeCode(value);
    $('count-code').value = '';
  });
  onViewChange((name) => (name === 'count' ? opened() : stopCamera()));
  // iPhoneは別のアプリへ移るとカメラを止める。戻ったときに黒い画面のままにしない
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !cameraOn) return;
    camera.stop();
    startCamera();
  });
  renderButton();
}

function opened() {
  render();
  notes.clear();
  resolveStock();
  loadNames();
}

// ---------- 読み取り ----------

const typing = () => !!document.activeElement && document.activeElement.classList.contains('count-qty');

async function startCamera() {
  unlockFeedbackAudio();
  setNotice('');
  cameraOn = true;
  renderCamera();
  try {
    if (!camera) {
      camera = new BarcodeScanner({
        video: $('count-video'),
        onResult: count,
        onStatus: (text) => { $('count-status').textContent = text; },
        repeatMs: REPEAT_MS,
        isPaused: typing,   // 数を打っている間に、写ったままの商品を足さない
      });
    }
    await camera.start();
  } catch (e) {
    cameraOn = false;
    renderCamera();
    setNotice(`カメラを開けませんでした: ${errorText(e)}（下の欄にJANを入れても数えられます）`);
  }
}

function stopCamera() {
  if (!cameraOn) return;
  cameraOn = false;
  camera.stop();
  renderCamera();
}

/** 手入力とバーコードリーダーの読み取りを引き受ける。棚卸しの画面でなければ false を返す */
export function takeCode(value) {
  if ($('view-count').hidden) return false;
  const jan = normalizeCode(value);
  const code = toStockNo(value) || (isAsin(value) && value) || (isValidGtin(jan) && jan);
  if (code) count(code);
  else setNotice(`「${value}」は数えられません。JAN・ASIN・在庫QRの番号のどれでもないか、検算が合いません。`);
  return true;
}

function count(code) {
  setNotice('');
  remember(code);
  replaceCounts(addRead(counts, code));
  reads = [...reads.slice(-1), { code, at: Date.now() }];
  warnDouble();
  resolveStock();
}

// JAN・ASINの商品名は在庫一覧から取る（Keepaのトークンを使わない）
function remember(code) {
  if (toStockNo(code)) return;
  const own = isAsin(code) ? { asin: code } : { jan: code };
  const same = book.items.find((b) => (own.asin ? b.asin === code : b.jan && normalizeCode(b.jan) === code));
  const name = (same && same.name) || (info[code] && info[code].name) || '';
  info[code] = { name, jan: '', asin: '', ...own };
}

// 箱のJANと自分で貼ったQRを続けて読むと、1個を2個と数えてしまう。別の1個かもしれないので、数は変えずに知らせる
function warnDouble() {
  const [a, b] = reads;
  if (!a || !b || b.at - a.at > DOUBLE_MS || !toStockNo(a.code) === !toStockNo(b.code)) return;
  const [x, y] = [info[a.code] || {}, info[b.code] || {}];
  if (!((x.jan && x.jan === y.jan) || (x.asin && x.asin === y.asin))) return;
  setNotice('同じ商品のQRとJANを続けて読みました。1個を2回数えていたら「1つ戻す」を押してください。');
  reads = [];
}

// ---------- 商品を調べる ----------

// 在庫QRの商品を仕入れシートに聞く。1件に数秒かかるので、数えるのは待たせず裏で順に調べる
let resolving = null;
function resolveStock() {
  resolving = resolving || askStock().finally(() => { resolving = null; render(); });
  return resolving;
}

async function askStock() {
  for (;;) {
    const next = counts.find((c) => toStockNo(c.code) && !info[c.code] && !notes.has(c.code));
    if (!next) return;
    if (!state.settings.stockPass) {
      notes.set(next.code, '合言葉が未設定です。「スキャンに戻る」で在庫QRを1回読み、合言葉を入れてください');
      continue;
    }
    const { items, error, code } = await fetchStock(next.code, state.settings.stockPass, state.settings.gasUrl);
    if (items && items.length) {
      const { name, size, jan, asin, sellQty, planQty } = items[0];
      // ラベルは1出品に1枚。ただし1出品に足りない数しか買っていない行は、1個に1枚で印刷される
      const unit = planQty >= 1 && sellQty > 1 ? sellQty : 1;
      info[next.code] = { name: [name, size].filter(Boolean).join(' '), jan: normalizeCode(jan), asin: String(asin || '').toUpperCase(), unit };
      warnDouble();
    } else {
      notes.set(next.code, error || '仕入れシートに無い番号です');
    }
    changed();
    if (code) {   // 合言葉の間違いは、続けて聞くと10分止められる
      for (const c of counts) if (toStockNo(c.code) && !info[c.code]) notes.set(c.code, error);
      return;
    }
  }
}

let loadingBook = null;   // 読んでいる途中の { url, promise }。二重に聞かない
function loadBook() {
  const url = state.settings.inventoryUrl;
  if (loadingBook && loadingBook.url === url) return loadingBook.promise;
  const mine = { url };
  mine.promise = fetchInventory(url).then((loaded) => {
    book = { url, items: loaded.items };
    for (const c of counts) remember(c.code);
    changed();
    return loaded;
  }).finally(() => { if (loadingBook === mine) loadingBook = null; });
  loadingBook = mine;
  return mine.promise;
}

// 商品名を出すためだけなので、読めなくても黙っておく（差を見るときに理由を出す）
function loadNames() {
  const url = state.settings.inventoryUrl;
  if (url && book.url !== url) loadBook().catch(() => {});
}

async function showDiff() {
  if (!state.settings.inventoryUrl) {
    $('count-setup').hidden = false;
    $('count-setup').scrollIntoView({ block: 'center' });
    return;
  }
  stopCamera();
  setNotice('');
  notes.clear();
  $('btn-count-diff').disabled = true;
  $('btn-count-diff').textContent = '在庫一覧を確認中…';
  try {
    const [loaded] = await Promise.all([loadBook(), resolveStock()]);
    result = { ...compare(counts, info, loaded.items), updatedAt: loaded.updatedAt };
  } catch (e) {
    setNotice(errorText(e));
  }
  $('btn-count-diff').textContent = '在庫との差を見る';
  render();
  if (result) $('count-result').scrollIntoView({ block: 'start' });
}

// ---------- 画面 ----------

function setNotice(text) {
  $('count-notice').hidden = !text;
  $('count-notice').textContent = text;
}

function replaceCounts(next) {
  undo = [...undo.slice(1 - UNDO_MAX), counts];
  counts = next;
  changed();
}

function changed() {
  result = null;   // 数が変わったら、前に比べた結果は古い
  if (!saveCount({ counts, info })) setNotice('この端末に保存できません。画面を閉じると数えた数が消えるので、CSVで書き出してください。');
  render();
}

const total = () => counts.reduce((sum, c) => sum + piecesOf(c, info[c.code]), 0);

function renderButton() {
  $('btn-count').textContent = counts.length ? `棚卸しの続き（${num(total())}個）` : '棚卸し（数を数える）';
}

function renderCamera() {
  $('count-frame').hidden = !cameraOn;
  $('btn-count-cam').textContent = cameraOn ? 'カメラを止める' : 'カメラで数える';
}

function render() {
  renderButton();
  $('count-total').textContent = counts.length ? `${num(counts.length)}種類・${num(total())}個` : 'まだ数えていません';
  $('count-setup').hidden = !!state.settings.inventoryUrl;
  $('btn-count-undo').disabled = !undo.length;
  $('btn-count-diff').disabled = $('btn-count-csv').disabled = $('btn-count-clear').disabled = !counts.length;
  renderRows();
  renderResult();
}

function renderRows() {
  const list = $('count-list');
  for (const [code, row] of rows) {
    if (!counts.some((c) => c.code === code)) { row.node.remove(); rows.delete(code); }
  }
  counts.forEach((c, i) => {
    if (!rows.has(c.code)) rows.set(c.code, makeRow(c.code));
    const row = rows.get(c.code);
    const item = info[c.code] || {};
    const isQr = !!toStockNo(c.code);
    row.name.textContent = item.name || (isQr ? '商品を確認中…' : '商品名なし（在庫一覧にない商品）');
    if (isQr && !info[c.code] && notes.has(c.code)) row.name.textContent = '商品が分かりません';
    row.sub.textContent = [isQr ? `QR ${c.code}` : c.code, item.unit > 1 && `${item.unit}個セット × ${c.qty} = ${num(piecesOf(c, item))}個`,
      !info[c.code] && notes.get(c.code)].filter(Boolean).join(' · ');
    if (document.activeElement !== row.input) row.input.value = c.qty;
    row.node.classList.toggle('is-latest', i === 0);
    if (list.children[i] !== row.node) list.insertBefore(row.node, list.children[i] || null);
  });
}

function makeRow(code) {
  const qtyOf = () => (counts.find((c) => c.code === code) || { qty: 0 }).qty;
  const step = (n) => () => replaceCounts(changeQty(counts, code, qtyOf() + n));
  const name = h('span', { class: 'count-name' });
  const sub = h('span', { class: 'history-sub' });
  const input = h('input', { type: 'number', class: 'count-qty', inputMode: 'numeric', min: '0', step: '1', 'aria-label': '数' });
  input.addEventListener('focus', () => input.select());
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') input.blur(); });
  input.addEventListener('change', () => {
    const qty = input.valueAsNumber;
    if (!Number.isInteger(qty) || qty < 0) { input.value = qtyOf(); return; }
    if (qty !== qtyOf()) replaceCounts(changeQty(counts, code, qty));
  });
  const node = h('li', { class: 'count-item' },
    h('span', { class: 'history-main' }, name, sub),
    h('span', { class: 'count-stepper' },
      h('button', { type: 'button', class: 'pill', 'aria-label': '1つ減らす', onclick: step(-1) }, '−'),
      input,
      h('button', { type: 'button', class: 'pill', 'aria-label': '1つ増やす', onclick: step(1) }, '＋')));
  return { node, name, sub, input };
}

function renderResult() {
  const box = $('count-result');
  box.hidden = !result;
  if (!result) return;
  const line = (r) => h('li', { class: 'count-item' },
    h('span', { class: 'history-main' }, h('span', { class: 'count-name' }, r.name || '商品名なし'), h('span', { class: 'history-sub' }, r.jan || r.asin)),
    h('span', { class: 'count-diff' }, h('b', null, `${r.diff > 0 ? '+' : ''}${num(r.diff)}`), h('small', null, `在庫 ${num(r.book)} → 数 ${num(r.counted)}`)));
  const groups = KINDS.map(({ id, label }) => ({ id, label, rows: result.rows.filter((r) => r.kind === id) })).filter((g) => g.rows.length);
  const allMatch = !result.unknown.length && groups.every((g) => g.id === 'match');
  box.replaceChildren(
    h('h2', null, '在庫との差'),
    h('p', { class: 'hint' }, `スプシの在庫一覧と比べました${result.updatedAt ? `（最後に反映 ${result.updatedAt.slice(0, 16)}）` : ''}。在庫の数は書き換えていません。`),
    ...(allMatch ? [h('p', { class: 'notice notice-ok' }, 'すべて一致しました。')] : []),
    ...(result.unknown.length ? [h('p', { class: 'notice notice-warn' },
      `商品が分からない在庫QRが${result.unknown.length}件あり、差に入っていません（${result.unknown.map((c) => c.code).join('、')}）。`)] : []),
    ...groups.map((g) => h('details', { class: `count-group is-${g.id}`, open: g.id !== 'match' },
      h('summary', null, `${g.label} ${num(g.rows.length)}件`), h('ul', { class: 'history-list' }, g.rows.map(line)))));
}
