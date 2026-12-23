// =====================================================================
//  スキャン履歴の一覧とCSV
// =====================================================================
import { $, h } from './dom.js';
import { isoDate, yen } from './format.js';
import { lookup } from './lookup.js';
import * as store from './store.js';

const HISTORY_SHOWN = 50;   // 画面に出す件数。保存は300件まであり、CSVには全部入る

export function bindHistory() {
  $('btn-export').addEventListener('click', exportCsv);
  $('btn-clear-history').addEventListener('click', () => {
    if (!confirm('スキャン履歴を全部消しますか？')) return;
    store.clearHistory();
    renderHistory();
  });
  renderHistory();
}

export function renderHistory() {
  const list = store.loadHistory();
  $('history-block').hidden = list.length === 0;
  $('history-count').textContent = list.length > HISTORY_SHOWN
    ? `${list.length}件のうち新しい${HISTORY_SHOWN}件（CSVには全部入ります）` : '';
  $('history-list').replaceChildren(...list.slice(0, HISTORY_SHOWN).map((x) => {
    const money = !x.cost ? '仕入値未入力' : Number.isFinite(x.profit) ? '粗利 ' + yen(x.profit) : '仕入値 ' + yen(x.cost);
    return h('li', { class: 'history-item' },
      h('button', { type: 'button', class: 'history-open', onclick: () => lookup({ asin: x.asin, jan: x.jan, cost: x.cost }) },
        x.image && h('img', { src: x.image, alt: '' }),
        h('span', { class: 'history-main' },
          h('span', { class: 'history-title' }, x.title || x.asin),
          h('span', { class: 'history-sub' }, [x.asin, money, new Date(x.ts).toLocaleDateString('ja-JP')].join(' · ')))),
      h('span', { class: 'history-badge badge-' + (x.judgeLevel || 'warning') }, x.judgeLabel || '—'));
  }));
}

function exportCsv() {
  const list = store.loadHistory();
  if (list.length === 0) return;
  const blob = new Blob([store.historyToCsv(list)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: `asinスキャナ_${isoDate(Date.now())}.csv` });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
