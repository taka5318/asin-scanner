// =====================================================================
//  結果画面（判定・商品・いまの状況・買取・手数料・グラフ・履歴への保存）
// =====================================================================
import { TimeChart } from './chart.js';
import { $, h } from './dom.js';
import { rank, yen } from './format.js';
import { describeKaitori, isKaitoriJan, KAITORI_SEARCH_URL, kaitoriPoints } from './kaitori.js';
import { fetchKaitoriHistory, fetchRestriction, monthlySummary, sliceSince } from './keepa.js';
import { averageTableHtml, chartColor, graphImageUrl, keepaProductUrl, legendItems, refreshMoneyRows, timeDomain, wholePeople } from './parts.js';
import { calcProfit, costLimit, judge, judgeLabel } from './profit.js';
import { rangeStart, state, takePrefetched, updateSettings } from './state.js';
import * as store from './store.js';
import { backToScan, setLoading } from './view.js';

export async function showProduct(product) {
  // 候補の選び直しも別の商品なので、前の商品の規制結果を受け付けない
  const request = ++state.productRequest;
  state.product = product;

  // 商品名から辿り着いた商品は、スキャンしたJANの商品とは限らない。
  // 結果画面でも出どころを出し続ける（候補画面の断り書きは隠れてしまうため）
  const found = state.foundBy;
  const note = $('fallback-note');
  note.hidden = !found;
  if (found && found.exact) {
    // AmazonカタログのJAN→ASINは推測ではないので、警告ではなく事実として出す
    note.className = 'notice notice-ok';
    note.textContent = `JAN ${state.jan} はKeepaに登録がありませんでしたが、`
      + `${found.source}でこのASINと判明しました。`;
  } else if (found) {
    note.className = 'notice notice-warn';
    note.textContent = `JAN ${state.jan} ではKeepaに見つからず、`
      + `${found.source}で調べた商品名「${found.term}」から探した商品です。`
      + '現物とJANが一致しているか確かめてください。';
  }

  // 規制の問い合わせが遅くても、商品の中身は先に描いて待たせない。
  // ただしcanvasは「表示されてから」でないと幅が0のまま描かれるので、
  // 先にカードを出してから renderProduct を呼ぶ（順番を入れ替えないこと）
  setLoading('');
  $('result').hidden = false;
  renderProduct(product);
  // 候補の上で入れた仕入値は、選んだ商品の利益計算にもそのまま使う
  if ($('cand-cost').value) $('in-cost').value = $('cand-cost').value;
  loadKaitoriHistory(state.jan);

  state.restriction = { status: '?', code: 'PENDING', message: '確認中' };
  renderProfitAndVerdict();

  const restriction = await takePrefetched('restriction', product.asin,
    () => fetchRestriction(product.asin, state.settings.gasUrl));
  if (request !== state.productRequest) return;   // 前の商品の規制で今の判定を書き換えない
  state.restriction = restriction;
  renderProfitAndVerdict();
}

function renderProduct(p) {
  const img = $('product-image');
  if (p.image) { img.src = p.image; img.alt = p.title || ''; img.hidden = false; } else { img.hidden = true; }
  $('product-title').textContent = p.title || '(タイトル不明)';
  $('product-asin').textContent = p.asin;
  $('product-brand').textContent = p.brand || '';
  $('product-category').textContent = p.category || '';

  $('link-amazon').href = 'https://www.amazon.co.jp/dp/' + p.asin;
  $('link-keepa').href = keepaProductUrl(p.asin);
  $('link-seller').href = 'https://sellercentral.amazon.co.jp/productsearch?q=' + p.asin;
  const pritarHash = 'fba_autoasin=' + encodeURIComponent(p.asin)
    + (p.title ? '&fba_autoname=' + encodeURIComponent(p.title) : '');
  $('link-pricetar').href = 'https://jp3.pricetar.com/seller/market/choice?fbaApply=1#' + pritarHash;

  // 入力欄の初期値。売価はカート価格→新品最安の順で拾う
  const price = p.current.buyBox ?? p.current.newPrice ?? 0;
  $('in-price').value = price ? Math.round(price) : '';
  $('in-referral').value = p.referralPercent ?? '';
  $('in-fba').value = p.fbaFee ?? '';
  $('in-other').value = state.settings.defaultOtherCost || 0;
  $('in-tax').checked = state.settings.includeReferralTax !== false;
  $('in-cost').value = '';

  $('fee-source').textContent = [
    p.referralPercent ? `紹介料${p.referralPercent}%はKeepaの実データ` : '紹介料はKeepaに無いので手入力してください',
    p.fbaFee !== null ? 'FBA手数料もKeepaの実データ' : 'FBA手数料はKeepaに無いので手入力してください',
  ].join(' / ') + '。';

  renderStats(p);
  drawCharts();
}

// 「いまの状況」: ランキング・カート価格・新品出品者・Amazon本体の「現在／7日／30日／90日」の表と、
// 表に入らない2つ（新品最安・30日の販売数）
function renderStats(p) {
  $('avg-table').innerHTML = averageTableHtml(p);
  const stat = (label, value, note, tone) => h('div', { class: 'stat' },
    h('span', { class: 'stat-label' }, label),
    h('span', { class: 'stat-value' + (tone ? ' is-' + tone : '') }, value),
    note && h('span', { class: 'stat-note' }, note));
  $('stats').replaceChildren(
    stat('新品最安', yen(p.current.newPrice)),
    stat('30日の販売数', p.drops30 === null ? '—' : `約${p.drops30}回`,
      p.drops90 === null ? '' : `90日で約${p.drops90}回`,
      p.drops30 === null ? null : (p.drops30 >= state.settings.minDrops30 ? 'good' : 'critical')));
}

// 出品規制は判定の理由にも出るが、商品を見た瞬間に分かるよう表の上にも出す
const RESTRICTION_VIEW = {
  '◯': ['good', '出品可'],
  '△': ['warning', '要申請（規制あり）'],
  '✕': ['critical', '出品不可（規制）'],
};

function renderRestriction(r) {
  const badge = $('restriction-badge');
  const [tone, text] = RESTRICTION_VIEW[r && r.status]
    || ['warning', r && r.code === 'PENDING' ? '確認中…'
      : `未確認${r && r.message ? `（${r.message}）` : ''}`];
  badge.className = 'status-badge badge-' + tone;
  badge.textContent = text;
}

function renderProfitAndVerdict() {
  const p = state.product;
  if (!p) return;

  const profit = calcProfit({
    price: $('in-price').value,
    cost: $('in-cost').value,
    otherCost: $('in-other').value,
    referralPercent: $('in-referral').value,
    fbaFee: $('in-fba').value,
    includeReferralTax: $('in-tax').checked,
  });

  $('bd-price').textContent = yen(profit.price);
  $('bd-referral').textContent = '-' + yen(profit.referralFee);
  $('bd-fba').textContent = '-' + yen(profit.fbaFee);
  $('bd-other').textContent = '-' + yen(profit.otherCost);
  const priced = profit.price > 0;
  $('bd-net').textContent = priced ? yen(profit.net) : '—';
  $('bd-cost').textContent = profit.cost ? '-' + yen(profit.cost) : '—';

  // 粗利は判定の下（すぐ見る用）と内訳の最後（計算の確かめ用）の2か所
  // 手数料が分からないのに緑で「利益が出る」と見せない。売価が分からなければ計算そのものを出さない
  const calculable = priced && profit.cost > 0;
  const tone = !calculable ? '' : profit.profit <= 0 ? 'is-critical' : (profit.feesUnknown.length ? '' : 'is-good');
  for (const id of ['bd-profit', 'bd-gross']) {
    $(id).textContent = calculable ? yen(profit.profit) : '—';
    $(id).className = tone;
  }
  $('bd-margin').textContent = calculable ? profit.marginPct.toFixed(1) + '%' : '—';
  $('bd-roi').textContent = calculable ? profit.roiPct.toFixed(0) + '%' : '—';
  // 仕入値を入れる前は「— — —」を並べず、上限だけ出す
  $('cost-result').hidden = !calculable;
  renderCostLimit(profit);

  renderRestriction(state.restriction);
  const verdict = judge(p, profit, state.restriction, thresholds());
  state.verdict = verdict;
  state.profit = profit;

  const box = $('verdict');
  box.className = 'verdict verdict-' + verdict.level;
  $('verdict-icon').textContent = { good: '◎', warning: '△', critical: '✕' }[verdict.level];
  $('verdict-label').textContent = judgeLabel(verdict);
  $('reasons').replaceChildren(...verdict.reasons.map((r) => h('li', { class: 'r-' + r.level }, r.text)));
}

// 設定画面の「仕入れ判定のライン」
function thresholds() {
  const { minMarginPct, minProfitYen, minDrops30, maxCountNew } = state.settings;
  return {
    minMarginPct: Number(minMarginPct) || 0,
    minProfitYen: Number(minProfitYen) || 0,
    minDrops30: Number(minDrops30) || 0,
    maxCountNew: Number(maxCountNew) || 0,
  };
}

// 目標を満たす仕入値の上限。出せないときは、何を入れれば出せるかを言い、その欄へ移るボタンを出す
function renderCostLimit(profit) {
  const th = thresholds();
  const { limit, why } = costLimit(profit, th);
  const goal = `利益率${th.minMarginPct}%・粗利${yen(th.minProfitYen)}以上`;
  $('cost-limit').textContent = why === 'price' ? '売価が分からないので、仕入値の上限を出せません。'
    : why === 'fees' ? `${profit.feesUnknown.join('と')}が分からないので、仕入値の上限を出せません（自己発送なら0を入れてください）。`
      : limit > 0 ? `${goal}なら、仕入値 ${yen(limit)} まで` : `この売価では、${goal}に届きません`;
  const missing = why === 'price' ? ['in-price', '売価を入れる']
    : why === 'fees' ? [profit.feesUnknown[0] === '紹介料' ? 'in-referral' : 'in-fba', '手数料を入れる'] : null;
  const button = $('btn-fill-missing');
  button.hidden = !missing;
  if (missing) [button.dataset.field, button.textContent] = missing;
}

async function loadKaitoriHistory(jan) {
  const request = ++state.kaitoriRequest;
  state.kaitori = null;

  const box = $('kaitori-box');
  const validJan = isKaitoriJan(jan);
  box.hidden = !validJan;
  if (!validJan) return;

  $('kaitori-jan').textContent = `JAN ${jan}`;
  $('kaitori-note').textContent = '買取価格を確認中…';
  $('kaitori-note').className = 'kaitori-best is-unknown';
  for (const id of ['kaitori-last', 'kaitori-search', 'kaitori-chart-box']) $(id).hidden = true;
  $('kaitori-history-note').textContent = '';
  state.charts.kaitori.setSeries([]);

  const result = await takePrefetched('kaitori', jan, () => fetchKaitoriHistory(jan, state.settings.gasUrl));
  if (request !== state.kaitoriRequest || state.jan !== jan) return;
  state.kaitori = result;
  renderKaitori(result);
}

function renderKaitori(result) {
  const { text, known, last } = describeKaitori(result);
  $('kaitori-note').textContent = text;
  $('kaitori-note').className = 'kaitori-best' + (known ? '' : ' is-unknown');
  $('kaitori-last').hidden = !last;
  $('kaitori-last').textContent = last;
  $('kaitori-search').hidden = known;   // 自動で取れないときは、人が開いて調べられるようにする

  const since = rangeStart();
  const points = kaitoriPoints(result).filter((p) => p.t >= since);
  const drawable = points.length >= 2;
  $('kaitori-chart-box').hidden = !drawable;
  $('kaitori-history-note').textContent = drawable
    ? `${points.length}日分の最高買取価格`
    : '価格推移は「買取履歴」が2日分以上たまると表示されます。';
  // 毎日の記録なので、最後の記録より後は分からない（hold: false で線を伸ばさない）
  const series = [{ key: 'kaitori', label: '買取最高値', color: chartColor('kaitori'), points, hold: false }];
  state.charts.kaitori.setSeries(drawable ? series : [],
    drawable ? { from: since || points[0].t, to: Date.now() } : null);
  $('legend-kaitori').replaceChildren(...legendItems(series));
}

export function buildCharts() {
  const chart = (name, opts) => {
    const c = new TimeChart($('chart-' + name), opts);
    c.setTooltipEl($('tip-' + name));
    return c;
  };
  state.charts.price = chart('price', { format: yen });
  state.charts.sellers = chart('sellers', { format: wholePeople });
  // ランキングは数字が小さいほど良いので、上下を反転して「上＝売れている」にする
  state.charts.rank = chart('rank', { format: rank, invertY: true });
  state.charts.kaitori = chart('kaitori', { format: yen });

  for (const btn of $('range-tabs').querySelectorAll('button')) {
    btn.addEventListener('click', () => {
      state.rangeDays = Number(btn.dataset.days);
      updateSettings({ rangeDays: state.rangeDays });
      drawCharts();
    });
  }
}

// 表示期間に合わせて、結果画面のグラフと表をまとめて描き直す（買取のグラフも）
function drawCharts() {
  const p = state.product;
  if (!p) return;
  for (const btn of $('range-tabs').querySelectorAll('button')) {
    btn.setAttribute('aria-pressed', String(Number(btn.dataset.days) === state.rangeDays));
  }
  renderKeepaGraph(p);
  const since = rangeStart();
  const domain = timeDomain(p);
  const cut = (s) => sliceSince(s, since);

  // keepa.comの3段（価格・ランキング・出品者数）と同じ中身。FBAは同じ色の破線で、元の線との関係が分かるように
  const priceSeries = [
    { key: 'buyBox', label: 'カート価格', color: chartColor('cart'), points: cut(p.series.buyBox) },
    { key: 'new', label: '新品最安', color: chartColor('new'), points: cut(p.series.newPrice) },
    { key: 'newFba', label: '新品FBA', color: chartColor('fba'), dashed: true, points: cut(p.series.newFba) },
    { key: 'amazon', label: 'Amazon本体', color: chartColor('amazon'), points: cut(p.series.amazon) },
  ];
  state.charts.price.setSeries(priceSeries, domain);
  // 凡例は色だけに頼らないための保険。線が1本でも出しておく
  $('legend-price').replaceChildren(...legendItems(priceSeries));

  const sellerSeries = [
    { key: 'countNew', label: '新品（合計）', color: chartColor('new'), points: cut(p.series.countNew) },
    { key: 'countNewFba', label: 'うちFBA', color: chartColor('fba'), dashed: true, points: cut(p.series.countNewFba) },
  ];
  state.charts.sellers.setSeries(sellerSeries, domain);
  $('legend-sellers').replaceChildren(...legendItems(sellerSeries));
  state.charts.rank.setSeries([
    { key: 'rank', label: 'ランキング', color: chartColor('rank'), points: cut(p.series.rank) },
  ], domain);

  if (state.kaitori) renderKaitori(state.kaitori);

  renderDataTable(p, domain);
}

/**
 * Keepa公式のグラフ画像を出す。
 * キー不要の公開URL（graph.keepa.com）なのでAPIトークンを消費せず、
 * GAS経由設定(preferProxy)でも同じように出る。
 * 届いたら表示する。駄目なら壊れた画像は出さず、読めなかったことと開き方を書く
 * （黙って消すと「グラフが無い商品」と見分けがつかない）。
 */
function renderKeepaGraph(p) {
  const img = $('keepa-graph');
  const status = $('keepa-graph-status');
  $('keepa-graph-link').href = keepaProductUrl(p.asin);
  img.hidden = true;
  status.hidden = false;
  status.textContent = 'Keepaのグラフを読み込み中…';
  const shown = () => { img.hidden = false; status.hidden = true; };
  const failed = () => {
    img.hidden = true;
    status.textContent = 'Keepaのグラフ画像を読み込めませんでした。商品名の下の「Keepa」から開くか、「推移」のグラフで確認してください。';
  };
  img.onload = shown;
  img.onerror = failed;
  // 同じURLを入れ直しても読み込みは起き直さない（onloadもonerrorも来ない）。
  // 読み終わっている絵は、その結果をそのまま出す
  const url = graphImageUrl(p.asin);
  if (img.getAttribute('src') === url) {
    if (img.complete) (img.naturalWidth > 0 ? shown : failed)();
    return;
  }
  img.src = url;
}

// グラフが読めない/読みにくいときのための数値表。月ごとの最安と、値が続いた時間で重みを付けた平均
function renderDataTable(p, { from, to }) {
  const [cart, sellers, ranks] = [p.series.buyBox, p.series.countNew, p.series.rank]
    .map((series) => monthlySummary(series, from, to));
  const months = [...new Set([...cart.keys(), ...sellers.keys(), ...ranks.keys()])].sort();
  const rows = months.map((month) => {
    const [c, n, r] = [cart, sellers, ranks].map((m) => m.get(month));
    return `<tr><td>${month}</td><td>${c ? yen(c.min) : '—'}</td><td>${c ? yen(c.avg) : '—'}</td>`
      + `<td>${n ? wholePeople(n.avg) : '—'}</td><td>${r ? rank(r.avg) : '—'}</td></tr>`;
  });
  $('data-table').innerHTML = '<thead><tr>'
    + '<th>月</th><th>カート最安</th><th>カート平均</th><th>出品者数(平均)</th><th>ランキング(平均)</th></tr></thead>'
    + `<tbody>${rows.join('') || '<tr><td colspan="5">この期間のデータがありません</td></tr>'}</tbody>`;
}

// onSaved(保存できたか): 履歴に保存したあと、次へ進む処理（スキャン画面のことは知らないので app.js が渡す）
export function bindResultView({ onSaved }) {
  for (const id of ['in-price', 'in-cost', 'in-referral', 'in-fba', 'in-other']) {
    $(id).addEventListener('input', renderProfitAndVerdict);
  }
  $('in-tax').addEventListener('change', renderProfitAndVerdict);
  // スマホのキーボードの「完了」で閉じる（入力欄はフォームではないので、Enterでは何も起きない）
  $('in-cost').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') ev.target.blur(); });
  // 候補共通の仕入値。入れるたびに、候補とバリエーションのカードの利益を出し直す
  $('cand-cost').addEventListener('input', refreshMoneyRows);

  $('btn-back').addEventListener('click', backToScan);
  $('btn-save').addEventListener('click', () => onSaved(saveToHistory()));
  // 売価や手数料が分からないとき、下の「手数料と手残り」の欄まで連れていく
  $('btn-fill-missing').addEventListener('click', (ev) => {
    const input = $(ev.currentTarget.dataset.field);
    input.scrollIntoView({ block: 'center' });
    input.focus({ preventScroll: true });
  });
  // 公式の検索ページにはJANを渡せないので、貼り付けられるようにコピーしておく
  $('kaitori-search').href = KAITORI_SEARCH_URL;
  $('kaitori-search').addEventListener('click', () => {
    if (navigator.clipboard) navigator.clipboard.writeText(state.jan).catch(() => {});
  });
}

// 保存できたかを返す
function saveToHistory() {
  const p = state.product;
  // 仕入値が無いと「粗利」は手残りそのもの、売価が無いと赤字、手数料が分からないと多めの金額になる。
  // どれも粗利として残さない
  const { price, cost, feesUnknown } = state.profit;
  const costed = cost > 0 && price > 0 && !feesUnknown.length;
  return store.addHistory({
    ts: Date.now(),
    jan: state.jan,
    asin: p.asin,
    title: p.title,
    image: p.image,
    price: price || null,
    cost: cost || null,
    profit: costed ? state.profit.profit : null,
    marginPct: costed ? state.profit.marginPct : null,
    judgeLabel: judgeLabel(state.verdict),
    judgeLevel: state.verdict.level,
    restriction: state.restriction.status,
    drops30: p.drops30,
    countNew: p.current.countNew,
  });
}

// 結果や候補を開いたまま設定を変えたら、判定・利益に反映する（「戻る」で元の画面へ戻れるため）。
// 「その他費用」と消費税は商品ごとに手で変えられるので、既定値のままのときだけ差し替える
export function applySettingsToResult(before) {
  refreshMoneyRows();
  if (!state.product) return;
  const now = state.settings;
  if (Number($('in-other').value) === Number(before.defaultOtherCost || 0)) $('in-other').value = now.defaultOtherCost || 0;
  if ($('in-tax').checked === (before.includeReferralTax !== false)) $('in-tax').checked = now.includeReferralTax !== false;
  renderStats(state.product);
  renderProfitAndVerdict();
}
