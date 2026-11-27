// =====================================================================
//  ASINスキャナ — 画面まわりの制御
// =====================================================================
import { averageSummary, fetchJanName, fetchProducts, fetchRestriction, fetchSharedConfig, fetchKaitoriHistory, sliceSince } from './keepa.js';
import { calcProfit, judge, judgeLabel } from './profit.js';
import { TimeChart } from './chart.js';
import { BarcodeScanner, decodeImageFile, isCameraAvailable, isValidGtin, normalizeCode, unlockFeedbackAudio } from './scanner.js';
import { extractModelNumber, matchesModel, variationEntries } from './model.js';
import * as store from './store.js';

// 直したらここを上げる。ヘッダーに出るので「更新したつもりで古いまま」に気づける
export const APP_VERSION = '1.11.0';

const ASIN_RE = /^(B[0-9A-Z]{9}|\d{9}[\dX])$/i;
const KAITORI_JAN = /^\d{8}$|^\d{13}$/;
const DAY_MS = 86400000;

const $ = (id) => document.getElementById(id);
const yen = (v) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : '¥' + Math.round(v).toLocaleString('ja-JP'));
const num = (v) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('ja-JP'));
const errorText = (e) => String((e && e.message) || e);
const normalizeScannerText = (value) => String(value || '').normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '');
const isScannableCode = (value) => ASIN_RE.test(value) || (/^\d{8,14}$/.test(value) && isValidGtin(value));
const keepaProductUrl = (asin) => 'https://keepa.com/#!product/5-' + encodeURIComponent(asin);
// 表示期間（30日・90日…）の左端。全期間は 0
const rangeStart = () => (state.rangeDays ? Date.now() - state.rangeDays * DAY_MS : 0);

// グラフの目盛り・吹き出しの数字の書き方
const FMT = {
  yen: (v) => '¥' + Math.round(v).toLocaleString('ja-JP'),
  rank: (v) => '#' + Math.round(v).toLocaleString('ja-JP'),
  people: (v) => Math.round(v) + '人',
};

/**
 * 要素を組み立てる。h('a', { class: 'x', href, onclick }, '文字', 子要素…)
 * 文字の子は textContent として入る（innerHTML を使わないので、商品名に < や " が入っていても崩れない）。
 * null・undefined・false・'' の子は飛ばすので、条件付きの部品は `cond && h(...)` / `cond ? h(...) : null` で書ける
 */
function h(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false && c !== ''));
  return node;
}

// 新しいタブで開く外部リンク（Keepa・Amazonなど）
const externalLink = (href, text, className) =>
  h('a', { href, class: className, target: '_blank', rel: 'noopener noreferrer' }, text);

let readerBuffer = '';
let readerLastKeyAt = 0;
let readerTimer = null;

function clearReaderBuffer() {
  readerBuffer = '';
  readerLastKeyAt = 0;
  clearTimeout(readerTimer);
  readerTimer = null;
}

const state = {
  settings: store.loadSettings(),
  product: null,
  restriction: null,
  jan: '',
  rangeDays: 90,
  charts: {},
  scanner: null,
  cameraWasOn: false,
  explorerRequest: 0,
  kaitori: null,
  kaitoriRequest: 0,
  // 遅れて返った前の商品の応答で、今の画面を上書きしないための番号。
  // lookupRequest は検索ごと、productRequest は商品を表示するたびに進める
  lookupRequest: 0,
  productRequest: 0,
  candidateCharts: [],   // 候補一覧の小さいグラフ。一覧を作り直すときに片付ける
  explorerCharts: [],    // 型番検索・バリエーションの小さいグラフ。開き直すときに片付ける
  foundBy: null,         // 商品名から探し直したときの手がかり（JANと一致する保証が無いことを出し続ける）
  verdict: null,         // 今の判定と利益（履歴に保存するときに使う）
  profit: null,
  gasHasKeepaKey: null,  // GASにKeepaキーが登録済みか（null = まだ訊いていない）
  gasVersion: '',
  gasError: '',
};

// 捨てるグラフの見張りを外して、空の入れ物を返す
function destroyCharts(list) {
  list.forEach((chart) => chart.destroy());
  return [];
}

// 引いたことのある商品。バリエーション一覧を開き直しても、同じASINでトークンを使わない
const productCache = new Map();
function rememberProducts(products) {
  for (const p of products || []) if (p && p.asin) productCache.set(p.asin, p);
}

// 新しい版が届いたが、入力の途中なので読み直しを待っている
let reloadWhenIdle = false;

// GASへの問い合わせは1回1〜3秒かかる。Keepaの応答を待たずに、分かっている分は先に聞いておく
// （買取価格はJAN、出品規制はASINで引ける）。使うときに相手が同じなら、その応答を受け取る
const prefetched = { kaitori: null, restriction: null };

function prefetch(kind, key, start) {
  prefetched[kind] = { key, promise: start() };
}

function takePrefetched(kind, key, start) {
  const hit = prefetched[kind];
  prefetched[kind] = null;
  return hit && hit.key === key ? hit.promise : start();
}

/* =============================== 起動 =============================== */

function init() {
  $('app-version').textContent = 'v' + APP_VERSION;
  state.rangeDays = state.settings.rangeDays || 90;

  adoptGasUrlFromLink();
  window.addEventListener('hashchange', () => {
    if (adoptGasUrlFromLink()) {
      if (!$('view-settings').hidden) fillSettingsForm();
      checkSetup();
      syncFromGas();
    }
  });

  bindTheme();
  buildCharts();
  bindScanView();
  bindResultView();
  bindCandidateDensity();
  bindSettingsView();
  renderHistory();
  checkSetup();
  syncFromGas();

  if ('serviceWorker' in navigator) {
    // 初めて入れたときの clients.claim() でも controllerchange が来る。
    // 中身は今読んだものと同じなので、そこでは読み直さない
    let hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) { hadController = true; return; }
      reloadWhenIdle = true;
      reloadIfIdle();
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
      const checkForUpdates = () => reg.update().catch(() => {});
      checkForUpdates();
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) checkForUpdates();
      });
    }).catch(() => { /* オフライン化は無くても動く */ });
  }
}

// この端末で直接Keepaを叩くためのキー。手入力したときだけ存在する。
// 空ならKeepaはGAS経由（?action=keepa）で引き、キーはGASの中から出ない
function effectiveKeepaKey() {
  return state.settings.keepaApiKey || '';
}

/**
 * GASに「Keepaキーが登録済みか」だけ訊く。キーそのものは受け取らない。
 * 仕入れSKUキャプチャが保存したキーをGASが中継で使うので、
 * スキャナ側で入力するのはGASのURLだけで済む。
 */
async function syncFromGas() {
  const url = state.settings.gasUrl;
  if (!url) return;
  try {
    const cfg = await fetchSharedConfig(url);
    if (state.settings.gasUrl !== url) return;
    state.gasHasKeepaKey = cfg.keepaKeySet;
    state.gasVersion = cfg.gasVersion;
    state.gasError = '';
  } catch (e) {
    if (state.settings.gasUrl !== url) return;
    state.gasError = errorText(e);
  }
  checkSetup();
  updateKeepaKeyStatus();
}

// 新しいリンクはフラグメントに接続先を入れる（PagesへのHTTP要求に含まれない）。
// 以前の ?gas= リンクも取り込む。
function adoptGasUrlFromLink() {
  try {
    const params = new URLSearchParams(location.search);
    const fragment = new URLSearchParams(location.hash.slice(1));
    const gas = fragment.get('gas') || params.get('gas');
    if (params.has('gas') || fragment.has('gas')) {
      params.delete('gas');
      const rest = params.toString();
      history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '') + (fragment.has('gas') ? '' : location.hash));
    }
    if (gas && /^https:\/\/script\.google\.com\//.test(gas)) {
      state.settings.gasUrl = gas;
      if (!store.saveSettings(state.settings)) {
        $('transfer-import-note').hidden = false;
      }
      return true;
    }
  } catch (e) { /* 取り込めなくても手入力で使える */ }
}

// 設定が足りないときは、何が足りないかを最初の画面で言う
function checkSetup() {
  const box = $('setup-warning');
  $('profile-setup').hidden = Boolean(state.settings.gasUrl || effectiveKeepaKey());
  if (!state.settings.gasUrl) {
    box.hidden = true;
    return;
  }
  // 登録なしと分かったときだけ言う。まだ訊いていない(null)ときは黙る
  if (!effectiveKeepaKey() && state.gasHasKeepaKey === false) {
    box.hidden = false;
    box.textContent = 'GASにKeepaのAPIキーが登録されていません。'
      + '仕入れSKUキャプチャの⚙でKeepaキーを保存すると、ここでも使えるようになります。';
    return;
  }
  box.hidden = true;
}

function showView(name) {
  clearReaderBuffer();
  // 画面を切り替えたら、待っている検索の応答はもう表示しない（入力ミスのエラー表示も含む）
  state.lookupRequest++;
  if (name !== 'result') state.explorerRequest++;
  for (const v of ['scan', 'result', 'settings']) {
    $('view-' + v).hidden = v !== name;
  }
  window.scrollTo(0, 0);
  reloadIfIdle();
}

// 新しい版への切り替えは、スキャン画面にいるときだけ。
// 結果画面で入れかけた仕入値や、設定画面の入力を読み直しで消さない
function reloadIfIdle() {
  if (reloadWhenIdle && !$('view-scan').hidden) location.reload();
}

/* ============================ スキャン画面 ============================ */

function bindScanView() {
  bindKeyboardReader();
  $('btn-start-cam').addEventListener('click', startCamera);
  $('btn-stop-cam').addEventListener('click', stopCamera);
  $('btn-torch').addEventListener('click', toggleTorch);

  $('input-photo').addEventListener('change', async (ev) => {
    const file = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    unlockFeedbackAudio();
    try {
      const code = await decodeImageFile(file);
      lookup({ code });
    } catch (e) {
      showView('result');
      showError(errorText(e));
    }
  });

  $('form-manual').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const raw = normalizeScannerText($('input-code').value);
    if (!raw) return;
    clearReaderBuffer();
    $('input-code').value = '';
    submitCode(raw);
  });

  const input = $('input-code');
  const normalizeInput = () => {
    const before = input.value;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const after = normalizeScannerText(before);
    if (after === before) return;
    input.value = after;
    if (start !== null && end !== null) {
      input.setSelectionRange(normalizeScannerText(before.slice(0, start)).length,
        normalizeScannerText(before.slice(0, end)).length);
    }
  };
  input.addEventListener('focus', clearReaderBuffer);
  input.addEventListener('input', (ev) => { if (!ev.isComposing) normalizeInput(); });
  input.addEventListener('compositionend', normalizeInput);

  $('btn-export').addEventListener('click', exportCsv);
  $('btn-clear-history').addEventListener('click', () => {
    if (!confirm('スキャン履歴を全部消しますか？')) return;
    store.clearHistory();
    renderHistory();
  });

  $('btn-settings').addEventListener('click', () => { fillSettingsForm(); showView('settings'); });
  $('setup-manually').addEventListener('click', () => {
    $('btn-settings').click();
    $('set-gas').focus();
  });
}

// USB/BluetoothのHIDバーコードリーダーはキー入力として届く。
// 入力欄を選ばずに読めるよう、編集欄以外で届いた連続キーを表示・検索する。
function bindKeyboardReader() {
  document.addEventListener('keydown', (ev) => {
    if (!$('view-settings').hidden || ev.ctrlKey || ev.altKey || ev.metaKey || ev.repeat) return;
    const target = ev.target;
    if (target instanceof Element && (target.closest('input, textarea, select, [contenteditable]'))) return;
    if ($('view-scan').hidden && $('view-result').hidden) return;

    if (ev.key === 'Enter' || ev.key === 'Tab') {
      if (!readerBuffer) return;
      // リーダーは文字の直後にEnter/Tabを送る。間が空いたのは人の操作なので、
      // 読み残しの断片で検索せず、Tabでのフォーカス移動も邪魔しない
      if (performance.now() - readerLastKeyAt > 1000) {
        clearReaderBuffer();
        $('input-code').value = '';
        return;
      }
      ev.preventDefault();
      const code = readerBuffer;
      clearReaderBuffer();
      $('input-code').value = '';
      submitCode(code);
      return;
    }

    let char = normalizeScannerText(ev.key);
    if (char.length !== 1) {
      const code = ev.code || '';
      if (/^Key[A-Z]$/.test(code)) char = code.slice(3);
      else if (/^(Digit|Numpad)[0-9]$/.test(code)) char = code.slice(-1);
    }
    if (!/^[A-Z0-9]$/.test(char)) return;
    ev.preventDefault();
    const now = performance.now();
    if (now - readerLastKeyAt > 1000 || readerBuffer.length >= 32) readerBuffer = '';
    readerBuffer += char;
    readerLastKeyAt = now;
    $('input-code').value = readerBuffer;
    clearTimeout(readerTimer);
    readerTimer = setTimeout(() => {
      const code = readerBuffer;
      if (!isScannableCode(code)) return;
      clearReaderBuffer();
      $('input-code').value = '';
      submitCode(code);
    }, 450);
  }, true);
}

// 入力された文字列がASINかJANかを見分けて調べに行く
function submitCode(raw) {
  const value = normalizeScannerText(raw);
  if (ASIN_RE.test(value)) return lookup({ asin: value.toUpperCase() });
  const code = normalizeCode(value);
  if (/^\d{8,14}$/.test(code)) {
    if (!isValidGtin(code)) {
      showView('result');
      showError(`「${value}」はJANの検算が合いません。入力を確認してください。`);
      return;
    }
    return lookup({ code });
  }
  showView('result');
  showError(`「${raw}」はJANコードにもASINにも見えません。`);
}

async function startCamera() {
  // iOSは「操作の中」で作ったAudioContextしか鳴らせないので、ここで解錠しておく
  unlockFeedbackAudio();
  $('scanner-frame').hidden = false;
  try {
    if (!state.scanner) {
      state.scanner = new BarcodeScanner({
        video: $('video'),
        onResult: (code) => {
          stopCamera({ keepFlag: true });
          lookup({ code });
        },
        onStatus: (msg) => { $('scan-status').textContent = msg; },
      });
    }
    await state.scanner.start();
    if (!state.scanner.running) return;   // 開いている途中で停止された
    state.cameraWasOn = true;
    $('btn-torch').hidden = !state.scanner.hasTorch();
  } catch (e) {
    $('scanner-frame').hidden = true;
    state.cameraWasOn = false;
    const msg = errorText(e);
    $('setup-warning').hidden = false;
    $('setup-warning').textContent = 'カメラを開けませんでした: ' + msg
      + '（「写真を撮って読む」か、JAN直接入力なら使えます）';
  }
}

function stopCamera(opts) {
  if (state.scanner) state.scanner.stop();
  $('scanner-frame').hidden = true;
  // カメラを閉じるとライトも消える。次に開いたとき「点灯中」と表示しない
  $('btn-torch').setAttribute('aria-pressed', 'false');
  if (!(opts && opts.keepFlag)) state.cameraWasOn = false;
}

async function toggleTorch() {
  if (!state.scanner) return;
  const btn = $('btn-torch');
  const on = btn.getAttribute('aria-pressed') !== 'true';
  const ok = await state.scanner.setTorch(on);
  if (ok) btn.setAttribute('aria-pressed', String(on));
}

/* ============================ 取得と表示 ============================ */

function keepaOpts() {
  return {
    apiKey: effectiveKeepaKey(),
    gasUrl: state.settings.gasUrl,
    preferProxy: state.settings.preferProxy,
    offers: state.settings.fetchOffers,
  };
}

async function lookup(query) {
  showView('result');
  const request = ++state.lookupRequest;
  state.explorerRequest++;
  for (const id of ['error-box', 'fallback-note', 'candidates', 'result']) $(id).hidden = true;
  setLoading('Keepaに問い合わせ中…');

  // 履歴から開き直すときはASINで引くが、買取照会のためにJANは持ち越す
  const jan = query.code || query.jan || '';
  state.jan = jan;
  state.foundBy = null;
  const gasUrl = state.settings.gasUrl;
  prefetched.kaitori = prefetched.restriction = null;   // 前の検索で使われなかった分は古いので捨てる
  if (KAITORI_JAN.test(jan)) prefetch('kaitori', jan, () => fetchKaitoriHistory(jan, gasUrl));
  if (query.asin) prefetch('restriction', query.asin, () => fetchRestriction(query.asin, gasUrl));

  $('cand-cost').value = '';   // 候補共通の仕入値は、別の商品を読んだら消す
  try {
    const { products } = await fetchProducts(query, keepaOpts());
    if (request !== state.lookupRequest) return;   // 待っている間に次の商品を読んだ
    rememberProducts(products);

    if (products.length === 0) {
      // JANがKeepaに無い商品は珍しくないので、商品名から探し直す
      if (query.code) return await lookupByName(query.code, request);
      showError(`${query.asin} の情報を取得できませんでした。`);
      return;
    }
    if (products.length > 1) {
      setLoading('');
      showCandidates(products);
      return;
    }
    await showProduct(products[0]);
  } catch (e) {
    if (request !== state.lookupRequest) return;
    showError(errorText(e));
  }
}

/**
 * JANがKeepaに登録されていないときの回り道。
 *   JAN →（GAS経由で Yahoo!/楽天/Google/AI から）商品名 → その名前でKeepaを検索
 *
 * 名前で引いた結果は「JANが一致している保証が無い」ので、1件しか出なくても
 * 黙って確定させず、必ず断り書き付きの候補として人に選ばせる。
 */
async function lookupByName(code, request) {
  let found;
  try {
    setLoading('Keepaに無い商品。商品名を調べています…');
    found = await fetchJanName(code, state.settings.gasUrl);
  } catch (e) {
    if (request !== state.lookupRequest) return;
    showError(`JAN ${code} はKeepaに登録がありませんでした。`
      + `商品名からの検索もできません（${errorText(e)}）`);
    return;
  }
  if (request !== state.lookupRequest) return;

  try {
    // AmazonカタログがASINを返したときは推測ではないので、候補に並べず直行する
    const byAsin = !!found.asin;
    setLoading(byAsin ? `${found.asin} をKeepaで確認中…` : `「${found.term}」でKeepaを検索中…`);
    const { products } = await fetchProducts(
      byAsin ? { asin: found.asin } : { term: found.term }, keepaOpts());
    if (request !== state.lookupRequest) return;
    setLoading('');
    if (products.length === 0) {
      showError(byAsin
        ? `JAN ${code} は${found.source}で ${found.asin} と分かりましたが、`
          + 'Keepaにその商品のデータがありませんでした。'
        : `JAN ${code} はKeepaに登録がありません。`
          + `${found.source}で調べた商品名「${found.name || found.term}」でも見つかりませんでした。`);
      return;
    }
    state.foundBy = found;
    if (byAsin) {
      await showProduct(products[0]);
      return;
    }
    // 商品名検索は最大40件返る。棚の前で見比べられる数に絞る
    showCandidates(products.slice(0, 12), found);
  } catch (e) {
    if (request !== state.lookupRequest) return;
    showError(errorText(e));
  }
}

function showCandidates(products, found) {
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

// 小さいグラフ用の canvas。高さは TimeChart が固定する
const chartCanvas = (height, label) => h('canvas', { height, 'aria-label': label });

// 候補の右側に、keepa.comと同じく「価格（カート・新品・Amazon）」と「ランキング」を小さく描く。
// 検索で取れたKeepaの数字から描くので、トークンは使わない。
// 見えない間は描かず、一覧が表示されて幅が付いたときに描く（TimeChartの決まり）
function candidateCharts(p) {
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

  const price = new TimeChart(priceCanvas, { format: FMT.yen, minHeight: 0 });
  const rank = new TimeChart(rankCanvas, { format: FMT.rank, invertY: true, minHeight: 0 });
  price.setSeries(priceSeries);
  rank.setSeries(rankSeries);
  state.candidateCharts.push(price, rank);
  return box;
}

// 新品出品者数の推移（うちFBAは破線）。仕入れキャプチャの候補カードと同じく、
// 増えてきている＝価格競争が始まりそう、を見るためのもの。描いたグラフは owner に入れて後で片付ける
function sellerChart(p, owner) {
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
  const chart = new TimeChart(canvas, { format: FMT.people, minHeight: 0 });
  chart.setSeries(series);
  owner.push(chart);
  return h('div', { class: 'seller-chart' }, legend, canvas);
}

// 手残り（カートが無ければ新品の値段で計算）。候補の上の「仕入値」を入れると、利益・率・ROIを出す
function moneyRow(p) {
  const row = h('div', { class: 'money-row', dataset: { asin: p.asin } });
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
    referralPercent: p.referralPercent ?? 0,
    fbaFee: p.fbaFee ?? 0,
    includeReferralTax: state.settings.includeReferralTax !== false,
  });
  const priceText = `${p.current.buyBox ? 'カート' : '新品'}${yen(price)}`;
  const feeGap = p.referralPercent === null || p.fbaFee === null ? '（手数料の一部が分からない）' : '';
  if (cost) {
    row.className = 'money-row is-' + (f.profit > 0 ? 'good' : 'critical');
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

function refreshMoneyRows() {
  document.querySelectorAll('.money-row[data-asin]').forEach((row) => {
    const p = productCache.get(row.dataset.asin);
    if (p) renderMoney(row, p);
  });
}

function compactTable(p) {
  const table = h('table', { class: 'avg-table compact', 'aria-label': `${p.title || p.asin} の現在と平均` });
  table.innerHTML = averageTableHtml(p, { compact: true });
  return table;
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

// 候補の比べどころ。商品名検索ではKeepaがカート価格を返さない（トークン節約のため頼んでいない）ので、
// そのときは新品最安を出す
function candidateStats(p) {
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

function hasVariationsHint(product) {
  return product.productType === 5
    || variationEntries(product.raw && product.raw.variations).length > 1
    || (ASIN_RE.test(product.parentAsin || '') && product.parentAsin !== product.asin);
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

// Keepa公式グラフの線。Keepaの既定は「Amazon・新品・中古」だけで、カート価格(bb)と
// 売れ筋ランキング(salesrank)は頼まないと描かれない。中古は新品の仕入れ判断に使わないので消す。
// 名前はKeepaのグラフ画像APIと同じ（amazon / new / used / bb / salesrank）
function graphImageUrl(asin) {
  // domain は数字の5（日本）。'co.jp' だと価格は描くがランキングを描かなかった（仕入れキャプチャは5で描けている）
  return 'https://graph.keepa.com/pricehistory.png?' + new URLSearchParams({
    asin, domain: '5', range: String(state.rangeDays || 365),
    amazon: '1', new: '1', used: '0', bb: '1', salesrank: '1',
    width: '600', height: '250',
  });
}

// タップでKeepaの商品ページを開くグラフ画像。読めなければ壊れた画像の代わりに一言出す
function keepaFigure(asin, title) {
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

// バリエーションの数字をまとめて1回で引く（カートと評価は頼まないので1件1トークン）。
// 引いたことのあるASINは引き直さない
async function fillVariantCards(cards, asins, request) {
  const missing = asins.filter((asin) => !productCache.has(asin));
  let failure = '';
  if (missing.length) {
    const waiting = `Keepaの数字を取得中…（${missing.length}件・1件1トークン）`;
    cards.forEach((card, i) => { if (!productCache.has(asins[i])) card.setStatus(waiting); });
    try {
      const { products } = await fetchProducts({ asin: missing.join(',') },
        { ...keepaOpts(), buybox: false, rating: false, offers: false });
      rememberProducts(products);
    } catch (error) {
      failure = errorText(error);
    }
    if (request !== state.explorerRequest) return;
  }
  cards.forEach((card, i) => {
    const p = productCache.get(asins[i]);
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
  let entries = variationEntries(product.raw && product.raw.variations);
  const list = openExplorer('バリエーション別のKeepaグラフ', entries.length > 1
    ? 'バリエーションを表示中…'
    : '親ASINをKeepaで確認中…（追加トークンを使用します）');
  try {
    if (entries.length < 2) {
      const parentAsin = ASIN_RE.test(product.parentAsin || '') ? product.parentAsin : product.asin;
      // 開き直したときは、この画面で一度引いた親の一覧を使う（トークンを使わない）
      const cached = productCache.get(parentAsin);
      entries = variationEntries(cached && cached.raw.variations);
      if (entries.length < 2) {
        // 明示的に一覧を開いた時だけlive offersを使い、親の最新バリエーションを取得する。
        const response = await fetchProducts({ asin: parentAsin }, { ...keepaOpts(), offers: true });
        if (request !== state.explorerRequest) return;
        rememberProducts(response.products);
        const parent = response.products.find((p) => p.asin === parentAsin);
        entries = variationEntries(parent && parent.raw.variations);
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

async function showProduct(product) {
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
  setRange(state.rangeDays);
}

async function loadKaitoriHistory(jan) {
  const request = ++state.kaitoriRequest;
  state.kaitori = null;

  const box = $('kaitori-box');
  const validJan = KAITORI_JAN.test(String(jan || ''));
  box.hidden = !validJan;
  if (!validJan) return;

  $('kaitori-jan').textContent = `JAN ${jan}`;
  $('kaitori-note').textContent = '買取価格を確認中…';
  $('kaitori-history-note').textContent = '';
  $('kaitori-chart-box').hidden = true;
  state.charts.kaitori.setSeries([]);

  const result = await takePrefetched('kaitori', jan, () => fetchKaitoriHistory(jan, state.settings.gasUrl));
  if (request !== state.kaitoriRequest || state.jan !== jan) return;
  state.kaitori = result;
  renderKaitori(result);
}

function renderKaitori(result) {
  const note = $('kaitori-note');
  const historyNote = $('kaitori-history-note');
  const chartBox = $('kaitori-chart-box');

  if (!result) {
    note.textContent = '買取価格を取得できませんでした。GASのURLと接続状態を確認してください。';
    historyNote.textContent = '';
    chartBox.hidden = true;
    state.charts.kaitori.setSeries([]);
    return;
  }

  const best = result.best;
  note.textContent = best
    ? `現在の買取最高 ${yen(Number(best.price))}${best.shop ? `（${best.shop}）` : ''}`
    : '現在の買取価格は見つかりませんでした。';

  const since = rangeStart();
  const points = (result.points || [])
    .filter((p) => Number.isFinite(Number(p.t)) && Number(p.v) > 0 && Number(p.t) >= since)
    .map((p) => ({ t: Number(p.t), v: Number(p.v), shop: p.shop || '' }))
    .sort((a, b) => a.t - b.t);

  if (points.length < 2) {
    chartBox.hidden = true;
    historyNote.textContent = '価格推移は「買取履歴」が2日分以上たまると表示されます。';
    state.charts.kaitori.setSeries([]);
    return;
  }

  chartBox.hidden = false;
  historyNote.textContent = `${points.length}日分の最高買取価格`;
  const series = [{ key: 'kaitori', label: '買取最高値', color: chartColor('kaitori'), points }];
  state.charts.kaitori.setSeries(series);
  $('legend-kaitori').replaceChildren(...legendItems(series));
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

/**
 * ランキング・カート価格・新品出品者・Amazon本体の「現在／平均」の表。
 * compact は候補カード用（現在／30日／90日）。カートを取っていない候補は新品の値段で並べる
 */
function averageTableHtml(p, { compact = false } = {}) {
  const a = averageSummary(p);
  const rank = (v) => (v === null || v === undefined ? '—' : '#' + num(Math.round(v)));
  const people = (v) => (v === null || v === undefined ? '—' : `${Math.round(v * 10) / 10}人`);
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

/* ------- 利益と判定（入力のたびに引き直す） ------- */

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
  $('bd-net').textContent = yen(profit.net);
  $('bd-cost').textContent = profit.cost ? '-' + yen(profit.cost) : '—';

  // 粗利は判定の下（すぐ見る用）と内訳の最後（計算の確かめ用）の2か所
  const tone = profit.cost ? (profit.profit > 0 ? 'is-good' : 'is-critical') : '';
  for (const id of ['bd-profit', 'bd-gross']) {
    $(id).textContent = profit.cost ? yen(profit.profit) : '—';
    $(id).className = tone;
  }
  $('bd-margin').textContent = profit.marginPct === null || !profit.cost ? '—' : profit.marginPct.toFixed(1) + '%';
  $('bd-roi').textContent = profit.roiPct === null ? '—' : profit.roiPct.toFixed(0) + '%';
  // 仕入値を入れる前は「— — —」を並べず、上限だけ出す
  $('cost-result').hidden = !profit.cost;
  $('cost-limit').textContent = costLimitText(profit);

  renderRestriction(state.restriction);
  const verdict = judge(p, profit, state.restriction, {
    minMarginPct: Number(state.settings.minMarginPct),
    minProfitYen: Number(state.settings.minProfitYen),
    minDrops30: Number(state.settings.minDrops30),
    maxCountNew: Number(state.settings.maxCountNew),
  });
  state.verdict = verdict;
  state.profit = profit;

  const box = $('verdict');
  box.className = 'verdict verdict-' + verdict.level;
  $('verdict-icon').textContent = { good: '◎', warning: '△', critical: '✕' }[verdict.level];
  $('verdict-label').textContent = judgeLabel(verdict);
  $('reasons').replaceChildren(...verdict.reasons.map((r) => h('li', { class: 'r-' + r.level }, r.text)));
}

// 仕入れてよい上限。設定の「目標利益率」と「最低粗利」を両方満たす仕入値の最大（棚の前で値札と見比べる用）
function costLimitText(profit) {
  if (!profit.price) return '売価が分からないので、仕入値の上限を出せません（手数料の欄に売価を入れてください）';
  const minMargin = Number(state.settings.minMarginPct) || 0;
  const minProfit = Number(state.settings.minProfitYen) || 0;
  const goal = `利益率${minMargin}%・粗利${yen(minProfit)}以上`;
  const limit = Math.floor(profit.net - Math.max(minProfit, (profit.price * minMargin) / 100));
  return limit > 0 ? `${goal}なら、仕入値 ${yen(limit)} まで` : `この売価では、${goal}に届きません`;
}

/* ------------------------------ グラフ ------------------------------ */

function buildCharts() {
  const chart = (name, opts) => {
    const c = new TimeChart($('chart-' + name), opts);
    c.setTooltipEl($('tip-' + name));
    return c;
  };
  state.charts.price = chart('price', { format: FMT.yen });
  state.charts.sellers = chart('sellers', { format: FMT.people });
  // ランキングは数字が小さいほど良いので、上下を反転して「上＝売れている」にする
  state.charts.rank = chart('rank', { format: FMT.rank, invertY: true });
  state.charts.kaitori = chart('kaitori', { format: FMT.yen });

  for (const btn of $('range-tabs').querySelectorAll('button')) {
    btn.addEventListener('click', () => setRange(Number(btn.dataset.days)));
  }
}

function setRange(days) {
  state.rangeDays = days;
  state.settings.rangeDays = days;
  store.saveSettings(state.settings);
  for (const btn of $('range-tabs').querySelectorAll('button')) {
    btn.setAttribute('aria-pressed', String(Number(btn.dataset.days) === days));
  }
  drawCharts();   // 買取のグラフも drawCharts の中で描き直す
}

// 線の色は意味ごとに固定（app.css の --c-*。カート＝青、新品＝赤紫、FBA＝青緑の破線、Amazon＝黄、
// ランキング＝緑、買取＝紫）。どのグラフでも同じ色なので、見比べるときに迷わない。
// 色そのものではなく var() を渡すので、凡例（CSS）もグラフ（描くたびに読む）も画面の色の切り替えに付いてくる
function chartColor(name) {
  return `var(--c-${name})`;
}

/* ============================ 画面の色 ============================ */
// 設定は auto（端末に合わせる）／light（通常）／dark（ダーク）。
// 起動直後の色は index.html の最初のスクリプトが決めている（同じ決め方をここでもする）
const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
const THEME_SURFACE = { light: '#fcfcfb', dark: '#1a1a19' };   // app.css の --surface-1 と同じ

// 設定で「通常」「ダーク」を選んでいればその色。「端末に合わせる」なら null
const fixedTheme = () => (['light', 'dark'].includes(state.settings.theme) ? state.settings.theme : null);

function currentTheme() {
  return fixedTheme() || (darkQuery && darkQuery.matches ? 'dark' : 'light');
}

function applyTheme() {
  const theme = currentTheme();
  const root = document.documentElement;
  const changed = root.getAttribute('data-theme') !== theme;
  root.setAttribute('data-theme', theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_SURFACE[theme]);
  $('btn-theme').setAttribute('aria-pressed', String(theme === 'dark'));
  $('set-theme').value = fixedTheme() || 'auto';
  // canvas は自分では色が変わらない。いま見えているグラフを描き直す（隠れている分は表示されたときに描く）
  if (changed) {
    for (const chart of [...Object.values(state.charts), ...state.candidateCharts, ...state.explorerCharts]) chart.draw();
  }
}

function setTheme(theme) {
  state.settings.theme = theme;
  store.saveSettings(state.settings);
  applyTheme();
}

function bindTheme() {
  applyTheme();
  $('btn-theme').addEventListener('click', () => setTheme(currentTheme() === 'dark' ? 'light' : 'dark'));
  $('set-theme').addEventListener('change', (ev) => setTheme(ev.target.value));
  // 「端末に合わせる」の間は、端末側の切り替え（夜に自動でダーク等）にも付いていく
  if (darkQuery && darkQuery.addEventListener) {
    darkQuery.addEventListener('change', () => { if (!fixedTheme()) applyTheme(); });
  }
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

function drawCharts() {
  const p = state.product;
  if (!p) return;
  renderKeepaGraph(p);
  const since = rangeStart();
  const cut = (s) => sliceSince(s, since);

  // keepa.comの3段（価格・ランキング・出品者数）と同じ中身。FBAは同じ色の破線で、元の線との関係が分かるように
  const priceSeries = [
    { key: 'buyBox', label: 'カート価格', color: chartColor('cart'), points: cut(p.series.buyBox) },
    { key: 'new', label: '新品最安', color: chartColor('new'), points: cut(p.series.newPrice) },
    { key: 'newFba', label: '新品FBA', color: chartColor('fba'), dashed: true, points: cut(p.series.newFba) },
    { key: 'amazon', label: 'Amazon本体', color: chartColor('amazon'), points: cut(p.series.amazon) },
  ];
  state.charts.price.setSeries(priceSeries);
  // 凡例は色だけに頼らないための保険。線が1本でも出しておく
  $('legend-price').replaceChildren(...legendItems(priceSeries));

  const sellerSeries = [
    { key: 'countNew', label: '新品（合計）', color: chartColor('new'), points: cut(p.series.countNew) },
    { key: 'countNewFba', label: 'うちFBA', color: chartColor('fba'), dashed: true, points: cut(p.series.countNewFba) },
  ];
  state.charts.sellers.setSeries(sellerSeries);
  $('legend-sellers').replaceChildren(...legendItems(sellerSeries));
  state.charts.rank.setSeries([
    { key: 'rank', label: 'ランキング', color: chartColor('rank'), points: cut(p.series.rank) },
  ]);

  if (state.kaitori) renderKaitori(state.kaitori);

  renderDataTable(p, since);
}

// 凡例。破線の線は凡例も破線にする。この期間にデータの無い線も「（なし）」と書いて残す
// （黙って消すと「Amazonの線が無い＝表示の不具合」に見える。本当に売っていなかったと分かるように）
function legendItems(series) {
  return series.map((s) => {
    const empty = !s.points.some((x) => x.v !== null);
    return h('span', { class: empty ? 'is-empty' : null },
      h('i', { class: s.dashed ? 'is-dashed' : null, style: (s.dashed ? 'border-color:' : 'background:') + s.color }),
      empty ? (s.emptyLabel || `${s.label}（なし）`) : s.label);
  });
}

// グラフが読めない/読みにくいときのための数値表。月ごとにまとめる
function renderDataTable(p, since) {
  const months = new Map();
  const bucket = (key, series) => {
    for (const pt of series) {
      if (pt.v === null || pt.t < since) continue;
      const d = new Date(pt.t);
      const k = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}`;
      if (!months.has(k)) months.set(k, {});
      const row = months.get(k);
      if (!row[key]) row[key] = [];
      row[key].push(pt.v);
    }
  };
  bucket('buyBox', p.series.buyBox);
  bucket('countNew', p.series.countNew);
  bucket('rank', p.series.rank);

  const avg = (a) => (a && a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const rows = [...months.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `
    <tr><td>${k}</td>
    <td>${v.buyBox ? yen(Math.min(...v.buyBox)) : '—'}</td>
    <td>${v.buyBox ? yen(avg(v.buyBox)) : '—'}</td>
    <td>${v.countNew ? Math.round(avg(v.countNew)) + '人' : '—'}</td>
    <td>${v.rank ? '#' + num(Math.round(avg(v.rank))) : '—'}</td></tr>`);

  $('data-table').innerHTML = `<thead><tr>
      <th>月</th><th>カート最安</th><th>カート平均</th><th>出品者数(平均)</th><th>ランキング(平均)</th>
    </tr></thead><tbody>${rows.join('') || '<tr><td colspan="5">この期間のデータがありません</td></tr>'}</tbody>`;
}

/* ============================ 結果画面の操作 ============================ */

// 候補一覧の「コンパクト表示」（グラフと表を隠して数を並べる）。端末ごとに覚える
function bindCandidateDensity() {
  const button = $('candidate-density');
  const apply = () => {
    const compact = state.settings.compactCandidates === true;
    $('candidate-list').classList.toggle('is-compact', compact);
    button.setAttribute('aria-pressed', String(compact));
  };
  apply();
  button.addEventListener('click', () => {
    state.settings.compactCandidates = !state.settings.compactCandidates;
    store.saveSettings(state.settings);
    apply();
  });
}

function bindResultView() {
  for (const id of ['in-price', 'in-cost', 'in-referral', 'in-fba', 'in-other']) {
    $(id).addEventListener('input', renderProfitAndVerdict);
  }
  $('in-tax').addEventListener('change', renderProfitAndVerdict);
  // スマホのキーボードの「完了」で閉じる（入力欄はフォームではないので、Enterでは何も起きない）
  $('in-cost').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') ev.target.blur(); });
  // 候補共通の仕入値。入れるたびに、候補とバリエーションのカードの利益を出し直す
  $('cand-cost').addEventListener('input', refreshMoneyRows);

  $('btn-back').addEventListener('click', () => showView('scan'));
  $('btn-save').addEventListener('click', saveAndNext);
}

function saveAndNext() {
  const p = state.product;
  if (!p) return;
  // 仕入値が無いと「粗利」は手残りそのものになる。粗利として残さない
  const costed = !!(state.profit && state.profit.cost);
  store.addHistory({
    ts: Date.now(),
    jan: state.jan,
    asin: p.asin,
    title: p.title,
    image: p.image,
    price: state.profit ? state.profit.price : null,
    cost: costed ? state.profit.cost : null,
    profit: costed ? state.profit.profit : null,
    marginPct: costed ? state.profit.marginPct : null,
    judgeLabel: state.verdict ? judgeLabel(state.verdict) : '',
    judgeLevel: state.verdict ? state.verdict.level : '',
    restriction: state.restriction ? state.restriction.status : '?',
    drops30: p.drops30,
    countNew: p.current.countNew,
  });
  renderHistory();
  showView('scan');
  // 続けてスキャンできるよう、カメラを使っていたなら開き直す（新版への読み直し中は開かない）
  if (state.cameraWasOn && !reloadWhenIdle) startCamera();
}

// 読み込み中の表示。文字を渡すと出し、空なら消す
function setLoading(text) {
  $('loading').hidden = !text;
  if (text) $('loading-text').textContent = text;
}

function showError(msg) {
  setLoading('');
  const box = $('error-box');
  box.hidden = false;
  box.textContent = msg;
  $('result').hidden = true;
}

/* ============================== 履歴 ============================== */

function renderHistory() {
  const list = store.loadHistory();
  $('history-block').hidden = list.length === 0;
  $('history-list').replaceChildren(...list.slice(0, 50).map((x) => h('li', { class: 'history-item' },
    h('button', { type: 'button', class: 'history-open', onclick: () => lookup({ asin: x.asin, jan: x.jan }) },
      x.image && h('img', { src: x.image, alt: '' }),
      h('span', { class: 'history-main' },
        h('span', { class: 'history-title' }, x.title || x.asin),
        h('span', { class: 'history-sub' },
          [x.asin, x.cost ? '粗利 ' + yen(x.profit) : '仕入値未入力', new Date(x.ts).toLocaleDateString('ja-JP')].join(' · ')))),
    h('span', { class: 'history-badge badge-' + (x.judgeLevel || 'warning') }, x.judgeLabel || '—'))));
}

function exportCsv() {
  const list = store.loadHistory();
  if (list.length === 0) return;
  const blob = new Blob([store.historyToCsv(list)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: `asinスキャナ_${new Date().toISOString().slice(0, 10)}.csv` });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ============================== 設定 ============================== */

// Keepaキーがどこから来ているかを設定画面に出す。
// 「入れたつもりで効いていない」を防ぐため、出どころを必ず明示する
function updateKeepaKeyStatus() {
  const el = $('keepa-key-status');
  if (!el) return;
  const tail = (k) => '…' + String(k).slice(-4);
  if (state.settings.keepaApiKey) {
    el.className = 'key-status is-ok';
    el.textContent = `この端末に直接入力したキーを使っています（${tail(state.settings.keepaApiKey)}）`;
  } else if (!state.settings.gasUrl) {
    el.className = 'key-status';
    el.textContent = '上のGASのURLを入れると、GAS経由でKeepaを引けるようになります。';
  } else if (state.gasError) {
    el.className = 'key-status is-warn';
    el.textContent = `GASに繋がりませんでした（${state.gasError}）。URLを確認してください。`;
  } else if (state.gasHasKeepaKey === false) {
    el.className = 'key-status is-warn';
    el.textContent = 'GASにKeepaキーが未登録です。仕入れSKUキャプチャの⚙でKeepaキーを保存してください。';
  } else {
    el.className = 'key-status is-ok';
    el.textContent = 'GAS経由でKeepaを引きます。キーはGASの中だけにあり、この端末には置きません。入力は不要です。';
  }
}

function fillSettingsForm() {
  const s = state.settings;
  $('set-keepa').value = s.keepaApiKey || '';
  $('set-gas').value = s.gasUrl || '';
  updateKeepaKeyStatus();
  $('set-proxy').checked = !!s.preferProxy;
  $('set-offers').checked = !!s.fetchOffers;
  $('set-tax').checked = s.includeReferralTax !== false;
  $('set-other').value = s.defaultOtherCost || 0;
  $('set-margin').value = s.minMarginPct;
  $('set-profit').value = s.minProfitYen;
  $('set-drops').value = s.minDrops30;
  $('set-sellers').value = s.maxCountNew;
  $('settings-saved').hidden = true;
  refreshTransfer();
}

function refreshTransfer() {
  const saved = store.loadSettings().gasUrl;
  const deployment = /^https:\/\/script\.google\.com\/(?:a\/(?:macros\/)?[\w.-]+\/)?(?:macros\/)?(?:u\/\d+\/)?s\/[\w-]+\/exec\/?$/;
  $('copy-setup-link').disabled = !deployment.test(saved) || saved !== $('set-gas').value.trim();
  $('transfer-status').textContent = $('copy-setup-link').disabled ? '末尾が /exec のGASウェブアプリURLを入力して保存してください。' : '';
  $('transfer-manual').hidden = true;
  $('transfer-manual').value = '';
}

async function copySetupLink() {
  const url = new URL(location.pathname, location.origin);
  url.hash = new URLSearchParams({ gas: state.settings.gasUrl }).toString();
  try {
    await navigator.clipboard.writeText(url.href);
    $('transfer-status').textContent = '設定用リンクをコピーしました。';
  } catch {
    const input = $('transfer-manual');
    input.value = url.href;
    input.hidden = false;
    input.select();
    $('transfer-status').textContent = '下のリンクを選択してコピーしてください。';
  }
}

function bindSettingsView() {
  $('set-gas').addEventListener('input', refreshTransfer);
  $('copy-setup-link').addEventListener('click', copySetupLink);
  $('btn-settings-back').addEventListener('click', () => showView('scan'));
  $('form-settings').addEventListener('submit', (ev) => {
    ev.preventDefault();
    state.settings = {
      ...state.settings,
      keepaApiKey: $('set-keepa').value.trim(),
      gasUrl: $('set-gas').value.trim(),
      preferProxy: $('set-proxy').checked,
      fetchOffers: $('set-offers').checked,
      includeReferralTax: $('set-tax').checked,
      defaultOtherCost: Number($('set-other').value) || 0,
      minMarginPct: Number($('set-margin').value) || 0,
      minProfitYen: Number($('set-profit').value) || 0,
      minDrops30: Number($('set-drops').value) || 0,
      maxCountNew: Number($('set-sellers').value) || 0,
    };
    const saved = store.saveSettings(state.settings);
    if (saved) $('transfer-import-note').hidden = true;
    $('settings-saved').textContent = saved ? '保存しました。' : 'このプロファイルに保存できませんでした。ブラウザの保存設定を確認してください。';
    $('settings-saved').hidden = false;
    refreshTransfer();
    checkSetup();
    // GASのURLを入れ直したら、その場でKeepaキーを取りに行く
    syncFromGas();
  });
}

init();
