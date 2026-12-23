// =====================================================================
//  候補の一覧と、型番検索・バリエーション別の一覧
// =====================================================================
import { $, h } from './dom.js';
import { errorText } from './format.js';
import { fetchProducts } from './keepa.js';
import { extractModelNumber, isAsin, matchesModel, variationEntries } from './model.js';
import { candidateCharts, candidateStats, compactTable, keepaFigure, moneyRow, sellerChart } from './parts.js';
import { showProduct } from './result.js';
import { destroyCharts, keepaOpts, productCache, rememberProducts, state, updateSettings } from './state.js';
import { setLoading } from './view.js';

export function showCandidates(products, found) {
  state.explorerRequest++;
  rememberProducts(products);
  state.candidateCharts = destroyCharts(state.candidateCharts);
  closeExplorer();
  if (found) {
    $('candidates-title').textContent = `商品名から探した候補（${products.length}件）`;
    $('candidates-hint').textContent = `JAN ${state.jan} はKeepaに登録がありませんでした。`
      + `${found.source}で調べた「${found.name || found.term}」を`
      + `「${found.term}」として検索した結果です。`
      + 'JANが一致する保証はないので、現物と見比べてから選んでください。';
  } else {
    $('candidates-title').textContent = `候補が複数あります（${products.length}件）`;
    $('candidates-hint').textContent = 'このJANに複数のASINが紐づいています。出品するものを選んでください。';
  }
  $('candidate-list').replaceChildren(...products.map((p) => candidateItem(p, found)));
  $('candidates').hidden = false;
}

// 候補1件 = 左に商品名と数字、右にKeepaのグラフ（狭い画面では縦に並ぶ）
function candidateItem(p, found) {
  const model = found ? extractModelNumber(p, found.name) : '';
  const actions = [
    model && h('button', { type: 'button', class: 'pill model-search', onclick: () => searchByModel(model, p) },
      `型番 ${model} でKeepa再検索`),
    hasVariationsHint(p) && variationButton(p),
  ].filter(Boolean);
  const select = h('button', { type: 'button', class: 'candidate-select', onclick: () => selectCandidate(p) },
    p.image && h('img', { src: p.image, alt: '' }),
    h('span', {}, h('strong', {}, p.title || p.asin), h('br'), h('small', { class: 'mono' }, p.asin)));
  const info = h('div', { class: 'candidate-info' },
    select, candidateStats(p), moneyRow(p), compactTable(p),
    actions.length ? h('div', { class: 'candidate-actions' }, actions) : null);
  return h('li', { class: 'candidate' }, h('div', { class: 'candidate-body' }, info, candidateCharts(p)));
}

// 商品名検索の候補はカート価格を持っていない（検索でカートまで頼むと、1件ごとに2トークン余計にかかる）。
// 選んだ1件だけカート込みで引き直して、結果画面にカート価格とその推移を出す
async function selectCandidate(p) {
  state.explorerRequest++;
  $('candidates').hidden = true;
  let product = p;
  if (p.current.buyBox === null && !p.series.buyBox.length) {
    const request = state.lookupRequest;
    setLoading('カート価格をKeepaで確認中…');
    try {
      const { products } = await fetchProducts({ asin: p.asin }, keepaOpts());
      rememberProducts(products);
      product = products.find((x) => x.asin === p.asin) || p;
    } catch (e) { /* 引き直せなくても、検索で取れた分で表示する */ }
    if (request !== state.lookupRequest) return;   // 待っている間に戻った・次を読んだ
  }
  showProduct(product);
}

function hasVariationsHint(product) {
  return product.productType === 5
    || variationEntries(product.variations).length > 1
    || (isAsin(product.parentAsin) && product.parentAsin !== product.asin);
}

function variationButton(product) {
  return h('button', { type: 'button', class: 'pill variant-graphs', onclick: () => showVariations(product) },
    'バリエーション別グラフを見る');
}

// 型番検索・バリエーションの一覧を空にして閉じる（グラフの見張りも外す）
function closeExplorer() {
  state.explorerCharts = destroyCharts(state.explorerCharts);
  const panel = $('model-explorer');
  panel.hidden = true;
  panel.querySelectorAll('.btn-more').forEach((button) => button.remove());
  $('model-graph-list').replaceChildren();
}

function openExplorer(title, status) {
  closeExplorer();
  const panel = $('model-explorer');
  $('model-explorer-title').textContent = title;
  $('model-explorer-status').textContent = status;
  panel.hidden = false;
  panel.scrollIntoView({ block: 'nearest' });
  return $('model-graph-list');
}

/**
 * 型番検索・バリエーションの比較カード。仕入れキャプチャのASIN候補と同じくらいの情報:
 * Keepaのグラフ（ランキング・カート・新品・Amazon）・新品出品者数の推移・手残り（仕入値を入れれば利益）・
 * 現在／30日／90日の表。バリエーションはASINしか分からないので、数字は後から fill() で入れる
 */
function graphCard({ asin, title, subtitle, product }) {
  const data = h('div', { class: 'variant-data' });
  const actions = h('div', { class: 'variant-actions' });
  const card = h('article', { class: 'model-graph-card' },
    h('h4', {}, title || asin),
    h('p', { class: 'hint' }, [asin, subtitle].filter(Boolean).join(' · ')),
    keepaFigure(asin, title), data, actions);
  card.setStatus = (text) => data.replaceChildren(h('p', { class: 'hint' }, text));
  card.fill = (p) => {
    data.replaceChildren(sellerChart(p, state.explorerCharts), moneyRow(p), compactTable(p));
    actions.replaceChildren(...[
      h('button', { type: 'button', class: 'pill', onclick: () => selectCandidate(p) }, 'この商品の詳細を見る'),
      hasVariationsHint(p) && variationButton(p),
    ].filter(Boolean));
  };
  if (product) card.fill(product);
  return card;
}

// バリエーションの数字をまとめて1回で引く（カートは頼まないので1件1トークン）。
// 引いたことのあるASINは引き直さない
async function fillVariantCards(cards, asins, request) {
  const known = new Map(asins.map((asin) => [asin, productCache.get(asin)]).filter(([, p]) => p));
  const missing = asins.filter((asin) => !known.has(asin));
  let failure = '';
  if (missing.length) {
    const waiting = `Keepaの数字を取得中…（${missing.length}件・1件1トークン）`;
    cards.forEach((card, i) => { if (!known.has(asins[i])) card.setStatus(waiting); });
    try {
      const { products } = await fetchProducts({ asin: missing.join(',') },
        { ...keepaOpts(), buybox: false, offers: false });
      rememberProducts(products);
      for (const p of products) known.set(p.asin, p);
    } catch (error) {
      failure = errorText(error);
    }
    if (request !== state.explorerRequest) return;
  }
  cards.forEach((card, i) => {
    const p = known.get(asins[i]);
    if (p) card.fill(p);
    else card.setStatus(failure ? `数字を取得できませんでした（${failure}）。グラフだけ表示しています` : 'Keepaにこの商品の数字がありませんでした');
  });
}

async function searchByModel(model, source) {
  const request = ++state.explorerRequest;
  const list = openExplorer(`型番 ${model} のKeepa検索`, '型番で再検索中…');
  try {
    const { products } = await fetchProducts({ term: model }, keepaOpts());
    if (request !== state.explorerRequest) return;
    rememberProducts(products);
    const matched = products.filter((p) => matchesModel(p, model));
    if (!matched.length) {
      $('model-explorer-status').textContent = '型番が一致する検索結果はありませんでした。元の候補のグラフを表示します。JAN・型番との一致は未確認です。';
      list.appendChild(graphCard({ asin: source.asin, title: source.title, product: source }));
      return;
    }
    $('model-explorer-status').textContent = `${matched.length}件の型番一致候補です。JANが一致する保証はないため、サイズ・色も確認してください。`;
    for (const p of matched) {
      list.appendChild(graphCard({
        asin: p.asin, title: p.title,
        subtitle: [p.color, p.size].filter(Boolean).join(' / '), product: p,
      }));
    }
  } catch (error) {
    if (request !== state.explorerRequest) return;
    $('model-explorer-status').textContent = `型番で再検索できませんでした（${errorText(error)}）。元の候補のグラフを表示します。`;
    list.appendChild(graphCard({ asin: source.asin, title: source.title, product: source }));
  }
}

async function showVariations(product) {
  const request = ++state.explorerRequest;
  let entries = variationEntries(product.variations);
  const list = openExplorer('バリエーション別のKeepaグラフ', entries.length > 1
    ? 'バリエーションを表示中…'
    : '親ASINをKeepaで確認中…（追加トークンを使用します）');
  try {
    if (entries.length < 2) {
      const parentAsin = isAsin(product.parentAsin) ? product.parentAsin : product.asin;
      // 開き直したときは、この画面で一度引いた親の一覧を使う（トークンを使わない）
      const cached = productCache.get(parentAsin);
      entries = variationEntries(cached && cached.variations);
      if (entries.length < 2) {
        // 明示的に一覧を開いた時だけlive offersを使い、親の最新バリエーションを取得する。
        const response = await fetchProducts({ asin: parentAsin }, { ...keepaOpts(), offers: true });
        if (request !== state.explorerRequest) return;
        rememberProducts(response.products);
        const parent = response.products.find((p) => p.asin === parentAsin);
        entries = variationEntries(parent && parent.variations);
      }
    }
    if (request !== state.explorerRequest) return;
    if (entries.length < 2) {
      $('model-explorer-status').textContent = 'Keepaからバリエーション一覧を取得できませんでした。元の商品のグラフを表示します。';
      list.appendChild(graphCard({ asin: product.asin, title: product.title, product }));
      return;
    }
    $('model-explorer-status').textContent = `${entries.length}件のバリエーションがあります。型番だけでなく、現物のサイズ・色・JANを確認してください。`;
    let shown = 0;
    const more = h('button', { type: 'button', class: 'btn btn-ghost btn-more' });
    const appendBatch = () => {
      const batch = entries.slice(shown, shown + 20);
      const cards = batch.map((entry) => {
        const card = graphCard({ asin: entry.asin, title: entry.label || 'バリエーション', subtitle: entry.label ? '' : product.title });
        list.appendChild(card);
        return card;
      });
      shown = Math.min(shown + 20, entries.length);
      more.textContent = `さらに表示（${shown}/${entries.length}件）`;
      more.hidden = shown >= entries.length;
      fillVariantCards(cards, batch.map((entry) => entry.asin), request);
    };
    more.addEventListener('click', appendBatch);
    appendBatch();
    list.after(more);
  } catch (error) {
    if (request !== state.explorerRequest) return;
    $('model-explorer-status').textContent = `バリエーションを取得できませんでした（${errorText(error)}）。元の商品のグラフを表示します。`;
    list.appendChild(graphCard({ asin: product.asin, title: product.title, product }));
  }
}

// 候補一覧の「コンパクト表示」（グラフと表を隠して数を並べる）。端末ごとに覚える
export function bindCandidateDensity() {
  applyDensity();
  $('candidate-density').addEventListener('click', () => {
    updateSettings({ compactCandidates: !state.settings.compactCandidates });
    applyDensity();
  });
}

export function applyDensity() {
  const compact = state.settings.compactCandidates === true;
  $('candidate-list').classList.toggle('is-compact', compact);
  $('candidate-density').setAttribute('aria-pressed', String(compact));
}
