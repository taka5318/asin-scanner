// =====================================================================
//  在庫QRの画面（FBAへ送る前に商品へ貼ったラベル）
//
//  QRには意味のない管理番号しか入っていない。購入日・仕入値などは、合言葉を入れた端末だけが
//  GASから受け取る（ラベルは貼ったままお客さんに届くため）。
//  受け取った中身は画面に出すだけで、端末には保存しない。
// =====================================================================
import { $, h } from './dom.js';
import { num, yen } from './format.js';
import { fetchStock } from './keepa.js';
import { dropPending, state, updateSettings } from './state.js';
import { backToScan, showView } from './view.js';

let currentNo = '';
let openProduct = () => {};

// onNext: 次のスキャンへ進む / openProduct: 商品を相場の画面で開く（どちらも app.js が渡す）
export function bindStockView(actions) {
  openProduct = actions.openProduct;
  $('btn-stock-back').addEventListener('click', backToScan);
  $('btn-stock-next').addEventListener('click', actions.onNext);
  $('btn-stock-retry').addEventListener('click', () => showStock(currentNo));
  $('form-stock-pass').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const pass = $('stock-pass').value.trim();
    if (pass) showStock(currentNo, pass);
  });
}

const show = (part) => {
  for (const id of ['stock-loading', 'stock-error', 'form-stock-pass', 'stock-items']) $(id).hidden = id !== part;
};

function askPass(note) {
  $('stock-pass-note').textContent = note;
  $('stock-pass').value = '';
  show('form-stock-pass');
  $('stock-pass').focus();
}

function showStockError(text) {
  $('stock-error-text').textContent = text;
  show('stock-error');
}

/** 管理番号の商品を仕入れシートから出す。pass を渡すと、合っていたときだけ端末に覚える */
export async function showStock(no, pass = state.settings.stockPass) {
  dropPending();
  currentNo = no;
  showView('stock');
  if (!state.settings.gasUrl) return showStockError('GASのURLが未設定です。右上の「設定」で入れてください。');
  if (!pass) return askPass(`${no} を読みました。`);
  show('stock-loading');
  const request = state.stockRequest;
  const { items, error, code } = await fetchStock(no, pass, state.settings.gasUrl);
  if (request !== state.stockRequest) return;   // 待っている間に次を読んだ・戻った
  if (code === 'pass_wrong') return askPass(`${error}もう一度入れてください。`);
  if (error) return showStockError(error);
  if (pass !== state.settings.stockPass) updateSettings({ stockPass: pass });
  if (!items.length) return showStockError(`${no} は仕入れシートにありません。行を消したか、管理番号を書き換えた可能性があります。`);
  $('stock-items').replaceChildren(
    ...(items.length > 1 ? [h('p', { class: 'notice notice-warn' }, `同じ管理番号の行が ${items.length} 件あります（行をコピーした可能性）。`)] : []),
    ...items.map(stockCard));
  show('stock-items');
}

const has = (v) => v !== null && v !== undefined && v !== '';

function stockCard(item) {
  const qty = [has(item.buyQty) && `${num(item.buyQty)}個`,
    item.sellQty > 1 && `${num(item.sellQty)}個で1出品`, item.planQty >= 1 && item.sellQty > 1 && `${num(item.planQty)}出品`].filter(Boolean);
  const row = (label, value, note, className) => h('tr', { class: className }, h('th', null, label, note && h('small', null, note)), h('td', null, value || '—'));
  const profitClass = has(item.profit) ? (item.profit >= 0 ? 'is-good' : 'is-critical') : '';
  return h('div', { class: 'card stock-card' },
    h('p', { class: 'hint mono' }, item.no),
    h('h1', null, item.name || '（商品名なし）'),
    item.size && h('p', { class: 'stock-size' }, item.size),
    h('table', { class: 'breakdown' }, h('tbody', null,
      row('購入日', item.date),
      row('仕入れ金額', yen(item.price), '（1出品あたり）'),
      row('ポイント差引後', yen(item.cost), '（1出品あたり）'),
      has(item.paid) && item.paid !== item.price && row('支払った合計', yen(item.paid)),
      row('購入数', qty.join('・')),
      row('売却先', item.route || '未選択'),
      has(item.salePrice) && row('想定売却価格', yen(item.salePrice)),
      h('tr', { class: 'row-strong' }, h('th', null, '想定利益', h('small', null, '（1出品あたり）')),
        h('td', { class: profitClass }, has(item.profit) ? yen(item.profit) : '未計算')),
      has(item.profit) && item.planQty > 1 && row('想定利益の合計', yen(item.profit * item.planQty), `（${num(item.planQty)}出品分）`))),
    item.profitNote && h('p', { class: 'hint' }, item.profitNote),
    h('p', { class: 'hint' }, [[item.mall, item.shop].filter(Boolean).join(' / '), item.received ? '受取済' : '未受取',
      item.use === '自己使用' && '自己使用'].filter(Boolean).join('・')),
    item.memo && h('p', { class: 'hint' }, `メモ: ${item.memo}`),
    (item.asin || item.jan) && h('button', { type: 'button', class: 'pill',
      onclick: () => openProduct({ ...(item.asin ? { asin: item.asin, jan: item.jan } : { code: item.jan }), cost: item.cost || '' }) }, '今の相場を見る'));
}
