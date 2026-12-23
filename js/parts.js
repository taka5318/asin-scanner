// =====================================================================
//  商品1件分のグラフ・表・利益の部品
//
//  候補のカード・バリエーションのカード・結果画面で、同じものを同じ見た目で使う。
// =====================================================================
import { TimeChart } from './chart.js';
import { $, externalLink, h } from './dom.js';
import { num, people, rank, yen } from './format.js';
import { averageSummary, sliceSince } from './keepa.js';
import { calcProfit } from './profit.js';
import { DAY_MS, rangeStart, state } from './state.js';

export const keepaProductUrl = (asin) => 'https://keepa.com/#!product/5-' + encodeURIComponent(asin);

// 線の色は意味ごとに固定（app.css の --c-*。カート＝青、新品＝赤紫、FBA＝青緑の破線、Amazon＝黄、
// ランキング＝緑、買取＝紫）。どのグラフでも同じ色なので、見比べるときに迷わない。
// 色そのものではなく var() を渡すので、凡例（CSS）もグラフ（描くたびに読む）も画面の色の切り替えに付いてくる
export function chartColor(name) {
  return `var(--c-${name})`;
}

// 凡例。破線の線は凡例も破線にする。この期間にデータの無い線も「（なし）」と書いて残す
// （黙って消すと「Amazonの線が無い＝表示の不具合」に見える。本当に売っていなかったと分かるように）
export function legendItems(series) {
  return series.map((s) => {
    const empty = !s.points.some((x) => x.v !== null);
    return h('span', { class: empty ? 'is-empty' : null },
      h('i', { class: s.dashed ? 'is-dashed' : null, style: (s.dashed ? 'border-color:' : 'background:') + s.color }),
      empty ? (s.emptyLabel || `${s.label}（なし）`) : s.label);
  });
}

// 横軸の範囲。どのグラフも「表示期間の始まり〜今」にそろえ、上下に並べて見比べられるようにする
export function timeDomain(p) {
  const starts = Object.values(p.series).filter((s) => s.length).map((s) => s[0].t);
  return { from: rangeStart() || Math.min(Date.now() - 90 * DAY_MS, ...starts), to: Date.now() };
}

// 出品者数のグラフの目盛り。人数なので小数は出さない（表の平均は people で小数1桁まで出す）
export const wholePeople = (v) => Math.round(v) + '人';

// 小さいグラフ用の canvas。高さは TimeChart が固定する
const chartCanvas = (height, label) => h('canvas', { height, 'aria-label': label });

// 候補の右側に、keepa.comと同じく「価格（カート・新品・Amazon）」と「ランキング」を小さく描く。
// 検索で取れたKeepaの数字から描くので、トークンは使わない。
// 見えない間は描かず、一覧が表示されて幅が付いたときに描く（TimeChartの決まり）
export function candidateCharts(p) {
  const since = rangeStart();
  const cut = (series) => sliceSince(series, since);
  // 商品名検索ではカート価格を頼んでいない（選ぶと引き直して出す）
  const noCartData = p.current.buyBox === null && !p.series.buyBox.length;
  const priceSeries = [
    { key: 'buyBox', label: 'カート', color: chartColor('cart'), points: cut(p.series.buyBox),
      emptyLabel: noCartData ? 'カート（選ぶと表示）' : '' },
    { key: 'new', label: '新品', color: chartColor('new'), points: cut(p.series.newPrice) },
    { key: 'amazon', label: 'Amazon', color: chartColor('amazon'), points: cut(p.series.amazon) },
  ];
  const rankSeries = [{ key: 'rank', label: 'ランキング', color: chartColor('rank'), points: cut(p.series.rank) }];

  const name = p.title || p.asin;
  const priceCanvas = chartCanvas(110, `${name} の価格推移`);
  const rankCanvas = chartCanvas(70, `${name} のランキング推移`);
  const legend = h('div', { class: 'legend' },
    legendItems([...priceSeries, ...rankSeries.map((s) => ({ ...s, label: 'ランキング（下）' }))]));
  const box = h('div', { class: 'candidate-charts' }, legend, priceCanvas, rankCanvas,
    sellerChart(p, state.candidateCharts), externalLink(keepaProductUrl(p.asin), 'Keepaで開く', 'keepa-open'));

  const priceChart = new TimeChart(priceCanvas, { format: yen, minHeight: 0 });
  const rankChart = new TimeChart(rankCanvas, { format: rank, invertY: true, minHeight: 0 });
  priceChart.setSeries(priceSeries, timeDomain(p));
  rankChart.setSeries(rankSeries, timeDomain(p));
  state.candidateCharts.push(priceChart, rankChart);
  return box;
}

// 新品出品者数の推移（うちFBAは破線）。仕入れキャプチャの候補カードと同じく、
// 増えてきている＝価格競争が始まりそう、を見るためのもの。描いたグラフは owner に入れて後で片付ける
export function sellerChart(p, owner) {
  const since = rangeStart();
  const now = p.current.countNew;
  const series = [
    { key: 'countNew', label: now === null ? '新品出品者' : `新品出品者 ${now}人`, color: chartColor('new'),
      points: sliceSince(p.series.countNew, since) },
    { key: 'countNewFba', label: 'うちFBA', color: chartColor('fba'), dashed: true,
      points: sliceSince(p.series.countNewFba, since) },
  ];
  const legend = h('div', { class: 'legend' }, legendItems(series));
  const canvas = chartCanvas(80, `${p.title || p.asin} の新品出品者数の推移`);
  const chart = new TimeChart(canvas, { format: wholePeople, minHeight: 0 });
  chart.setSeries(series, timeDomain(p));
  owner.push(chart);
  return h('div', { class: 'seller-chart' }, legend, canvas);
}

// Keepa公式グラフの線。Keepaの既定は「Amazon・新品・中古」だけで、カート価格(bb)と
// 売れ筋ランキング(salesrank)は頼まないと描かれない。中古は新品の仕入れ判断に使わないので消す。
// 名前はKeepaのグラフ画像APIと同じ（amazon / new / used / bb / salesrank）
export function graphImageUrl(asin) {
  // domain は数字の5（日本）。'co.jp' だと価格は描くがランキングを描かなかった（仕入れキャプチャは5で描けている）
  return 'https://graph.keepa.com/pricehistory.png?' + new URLSearchParams({
    asin, domain: '5', range: String(state.rangeDays || 365),
    amazon: '1', new: '1', used: '0', bb: '1', salesrank: '1',
    width: '600', height: '250',
  });
}

// タップでKeepaの商品ページを開くグラフ画像。読めなければ壊れた画像の代わりに一言出す
export function keepaFigure(asin, title) {
  const unavailable = h('span', { class: 'hint', hidden: true },
    'グラフ画像を表示できません。Keepaで開いて確認してください。');
  // loading は src より先に決める（後だと、遅延させずに全部の画像を一度に読みにいく）
  const image = h('img', {
    loading: 'lazy', decoding: 'async', alt: `${title || asin} のKeepa価格推移グラフ`,
    onerror: () => { image.hidden = true; unavailable.hidden = false; },
    src: graphImageUrl(asin),
  });
  const link = externalLink(keepaProductUrl(asin), '');
  link.append(image, unavailable);
  return h('figure', { class: 'keepa-shot' }, link);
}

/**
 * ランキング・カート価格・新品出品者・Amazon本体の「現在／平均」の表。
 * compact は候補カード用（現在／30日／90日）。カートを取っていない候補は新品の値段で並べる
 */
export function averageTableHtml(p, { compact = false } = {}) {
  const a = averageSummary(p);
  const rate = (v) => (v === null || v === undefined ? '—' : `${Math.round(v)}%`);
  const cols = compact ? ['d30', 'd90'] : ['d7', 'd30', 'd90'];
  const heads = compact ? { d30: '30日', d90: '90日' } : { d7: '7日平均', d30: '30日平均', d90: '90日平均' };
  const cell = (text, tone, now) => `<td class="${[now ? 'now' : '', tone ? 'is-' + tone : ''].join(' ').trim()}">${text}</td>`;
  const row = (label, r, fmt, nowText, nowTone) => `<tr><th scope="row">${label}</th>`
    + cell(nowText ?? fmt(r.current), nowTone, true)
    + cols.map((c) => cell(fmt(r[c]))).join('') + '</tr>';

  const hasCart = p.current.buyBox !== null || p.series.buyBox.length > 0;
  const countTone = p.current.countNew === null ? null
    : (p.current.countNew > state.settings.maxCountNew ? 'critical' : 'good');
  const amazonNow = p.current.amazon === null ? '不在' : 'いる';
  return '<thead><tr><th scope="col"></th><th scope="col">現在</th>'
    + cols.map((c) => `<th scope="col">${heads[c]}</th>`).join('') + '</tr></thead><tbody>'
    + row('ランキング', a.rank, rank)
    + (compact && !hasCart ? row('新品', a.newPrice, yen) : row(compact ? 'カート' : 'カート価格', a.buyBox, yen))
    + row('新品出品者', a.countNew, people, null, countTone)
    + row(compact ? 'Amazon' : 'Amazon本体', a.amazon, rate, amazonNow, p.current.amazon === null ? 'good' : 'critical')
    + '</tbody>';
}

export function compactTable(p) {
  const table = h('table', { class: 'avg-table compact', 'aria-label': `${p.title || p.asin} の現在と平均` });
  table.innerHTML = averageTableHtml(p, { compact: true });
  return table;
}

// 候補の比べどころ。商品名検索ではKeepaがカート価格を返さない（トークン節約のため頼んでいない）ので、
// そのときは新品最安を出す
export function candidateStats(p) {
  const c = p.current;
  const price = c.buyBox ? `カート ${yen(c.buyBox)}` : (c.newPrice ? `新品 ${yen(c.newPrice)}` : '価格不明');
  return h('div', { class: 'candidate-stats' }, [
    price,
    c.rank === null ? 'ランキング —' : `ランキング #${num(c.rank)}`,
    `30日 ${p.drops30 ?? '—'}回`,
    c.countNew === null ? '出品者 —' : `出品者 ${c.countNew}人`,
    c.amazon === null ? 'Amazonなし' : 'Amazonあり',
  ].map((text) => h('span', {}, text)));
}

// 手残り（カートが無ければ新品の値段で計算）。候補の上の「仕入値」を入れると、利益・率・ROIを出す
const moneyRowProduct = new WeakMap();   // どの行がどの商品か。行が消えれば一緒に消える

export function moneyRow(p) {
  const row = h('div', { class: 'money-row' });
  moneyRowProduct.set(row, p);
  renderMoney(row, p);
  return row;
}

function renderMoney(row, p) {
  const price = p.current.buyBox ?? p.current.newPrice;
  if (!price) {
    row.className = 'money-row';
    row.textContent = '売れている値段が分からないので、手残りを計算できません';
    return;
  }
  const cost = Number($('cand-cost').value) || 0;
  const f = calcProfit({
    price, cost,
    otherCost: state.settings.defaultOtherCost || 0,
    referralPercent: p.referralPercent,
    fbaFee: p.fbaFee,
    includeReferralTax: state.settings.includeReferralTax !== false,
  });
  const priceText = `${p.current.buyBox ? 'カート' : '新品'}${yen(price)}`;
  const feeGap = f.feesUnknown.length ? `（${f.feesUnknown.join('と')}が分からないので、実際はこれより少ない）` : '';
  if (cost) {
    // 手数料が分からないのに緑で「利益が出る」と見せない
    const tone = f.profit <= 0 ? ' is-critical' : (feeGap ? '' : ' is-good');
    row.className = 'money-row' + tone;
    row.replaceChildren(
      h('strong', { class: 'money-main' }, `利益 ${yen(f.profit)}`),
      h('span', { class: 'money-chip' }, `率 ${f.marginPct === null ? '—' : f.marginPct.toFixed(1) + '%'}`),
      h('span', { class: 'money-chip' }, `ROI ${f.roiPct === null ? '—' : f.roiPct.toFixed(0) + '%'}`),
      h('small', {}, `${priceText} − 手数料等${yen(f.totalFee)} − 仕入${yen(cost)}${feeGap}`));
  } else {
    row.className = 'money-row';
    row.replaceChildren(
      h('strong', { class: 'money-main' }, `手残り ${yen(f.net)}`),
      h('small', {}, `${priceText} − 手数料等${yen(f.totalFee)}${feeGap}。上の「仕入値」を入れると利益を出します`));
  }
}

export function refreshMoneyRows() {
  document.querySelectorAll('.money-row').forEach((row) => renderMoney(row, moneyRowProduct.get(row)));
}
