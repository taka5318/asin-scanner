// =====================================================================
//  Keepa API クライアント + 履歴データのデコード
//
//  Keepaの価格は「そのロケールの最小通貨単位の整数」で返る。
//  日本(domain=5)の最小単位は「円」なので、割り算も掛け算も不要でそのまま円。
//  （ユーロ圏だけがセント単位で100分の1になる。ここを間違えると100倍ズレる）
// =====================================================================

import { monthKey } from './format.js';

const KEEPA_DOMAIN_JP = 5;
const DAY_MS = 86400000;

// csv[] のインデックス。使うものだけ名前を付けておく
export const CSV = {
  AMAZON: 0,        // Amazon本体の価格
  NEW: 1,           // 新品最安（送料別）
  SALES: 3,         // 売れ筋ランキング
  NEW_FBA: 10,      // 新品FBA最安
  COUNT_NEW: 11,    // 新品出品者数
  BUY_BOX: 18,      // カート価格（送料込み）
  COUNT_NEW_FBA: 34,  // 新品のFBA出品者数
};

// [時刻, 価格, 送料] の3つ組で入っている系列。
// 他は [時刻, 値] の2つ組なので、読み方を変える必要がある
const TRIPLE_INDEXES = new Set([7, 18, 19, 20, 21, 22]);

// Keepaの時刻は「2011-01-01 00:00 UTC からの分数」。unix msに直す
function keepaMinutesToMs(minutes) {
  return (minutes + 21564000) * 60000;
}

/**
 * csv[i] を [{t: unix ms, v: 値}] の配列にする。
 * v が -1（データ無し＝在庫切れ等）の点は null として残す。
 * グラフ側で null を「線を切る」目印に使いたいので捨てない。
 */
function decodeSeries(csv, index) {
  const raw = csv && csv[index];
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const step = TRIPLE_INDEXES.has(index) ? 3 : 2;
  const out = [];
  for (let i = 0; i + step - 1 < raw.length; i += step) {
    const t = keepaMinutesToMs(raw[i]);
    let v = raw[i + 1];
    if (v < 0) {
      out.push({ t, v: null });
      continue;
    }
    // 3つ組の系列は「価格＋送料」で実際の支払額になる。送料が-1なら不明として価格のみ
    if (step === 3) {
      const ship = raw[i + 2];
      if (ship > 0) v += ship;
    }
    out.push({ t, v });
  }
  return out;
}

// 系列の中で「指定時刻以降」だけ取り出す
export function sliceSince(series, sinceMs) {
  if (!sinceMs) return series;
  const out = series.filter((p) => p.t >= sinceMs);
  // 期間の左端より前の最後の点を1つ足しておくと、線が左端から始まって見た目が切れない
  const before = series.filter((p) => p.t < sinceMs).pop();
  if (before) out.unshift({ t: sinceMs, v: before.v });
  return out;
}

// 直近 days 日の平均。Keepaの履歴は「次に変わるまでその値」の階段なので、
// 値が続いた時間の長さで重みを付ける（Keepa自身の平均と同じ考え方）。在庫切れ(null)の間は数えない
export function windowAverage(series, days, now = Date.now()) {
  const start = now - days * DAY_MS;
  let sum = 0, weight = 0;
  for (let i = 0; i < series.length; i++) {
    const p = series[i];
    const from = Math.max(p.t, start);
    const to = Math.min(i + 1 < series.length ? series[i + 1].t : now, now);
    if (to <= from || p.v === null) continue;
    sum += p.v * (to - from);
    weight += to - from;
  }
  return weight ? sum / weight : null;
}

// 直近 days 日のうち、値があった（＝在庫があった）時間の割合 0〜100。履歴が無ければ null
export function presenceRate(series, days, now = Date.now()) {
  if (!series.length) return null;
  const start = Math.max(now - days * DAY_MS, series[0].t);
  if (now <= start) return null;
  let present = 0;
  for (let i = 0; i < series.length; i++) {
    const from = Math.max(series[i].t, start);
    const to = Math.min(i + 1 < series.length ? series[i + 1].t : now, now);
    if (to > from && series[i].v !== null) present += to - from;
  }
  return (present / (now - start)) * 100;
}

/**
 * 月ごとの最安と平均（「数値で見る」の表）。Map('2026/12' → {min, avg})。
 * Keepaの履歴は、値が変わったときにしか点が無い。点の平均を取ると値動きの激しい日に偏り、
 * 一度も変わらなかった月は行ごと消えてしまうので、値が続いた時間で重みを付ける
 */
export function monthlySummary(series, from, to = Date.now()) {
  const months = new Map();
  for (let i = 0; i < series.length; i++) {
    const { t, v } = series[i];
    if (v === null) continue;
    const end = Math.min(i + 1 < series.length ? series[i + 1].t : to, to);
    let start = Math.max(t, from);
    while (start < end) {
      const d = new Date(start);
      const stop = Math.min(end, new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime());
      const key = monthKey(start);
      const m = months.get(key) || { min: Infinity, sum: 0, time: 0 };
      m.min = Math.min(m.min, v);
      m.sum += v * (stop - start);
      m.time += stop - start;
      months.set(key, m);
      start = stop;
    }
  }
  return new Map([...months].map(([key, m]) => [key, { min: m.min, avg: m.sum / m.time }]));
}

/**
 * 結果画面の「現在・7日・30日・90日」の表。
 * 30日・90日はKeepaの公式の平均（keepa.comの表示と同じ数字）を使い、
 * Keepaが出さない7日平均と、公式値が欠けたときだけ履歴から計算する。
 * Amazon本体は値段ではなく「売っていた時間の割合」を出す
 */
export function averageSummary(p, now = Date.now()) {
  const avg = (series, days, official) => official ?? windowAverage(series, days, now);
  const row = (key, series = []) => ({
    current: p.current[key],
    d7: avg(series, 7, null),
    d30: avg(series, 30, p.avg30[key]),
    d90: avg(series, 90, p.avg90[key]),
  });
  // Amazonが一度も売っていない商品は、Keepaに本体の履歴そのものが無い
  const amazonRate = (days, oos) => (oos !== null && oos !== undefined ? 100 - oos
    : (p.series.amazon.length ? presenceRate(p.series.amazon, days, now) : 0));
  return {
    rank: row('rank', p.series.rank),
    buyBox: row('buyBox', p.series.buyBox),
    newPrice: row('newPrice', p.series.newPrice),
    countNew: row('countNew', p.series.countNew),
    amazon: {
      current: p.current.amazon,
      d7: amazonRate(7, null),
      d30: amazonRate(30, p.oosAmazon30),
      d90: amazonRate(90, p.oosAmazon90),
    },
  };
}

// statsの current[] などは「-1 = データ無し」。nullに正規化する
function stat(arr, index) {
  if (!Array.isArray(arr)) return null;
  const v = arr[index];
  return typeof v === 'number' && v >= 0 ? v : null;
}

/**
 * Keepaのproductオブジェクトを、アプリが使いやすい形に整える。
 * 元のオブジェクトは持たない（使わない系列も含めて1商品で数百KBあり、読むほどメモリが増える）
 */
function normalizeProduct(p) {
  const csv = p.csv || [];
  const s = p.stats || {};
  const images = String(p.imagesCSV || '').split(',').filter(Boolean);

  const series = {
    amazon: decodeSeries(csv, CSV.AMAZON),
    newPrice: decodeSeries(csv, CSV.NEW),
    buyBox: decodeSeries(csv, CSV.BUY_BOX),
    newFba: decodeSeries(csv, CSV.NEW_FBA),
    rank: decodeSeries(csv, CSV.SALES),
    countNew: decodeSeries(csv, CSV.COUNT_NEW),
    countNewFba: decodeSeries(csv, CSV.COUNT_NEW_FBA),
  };

  // 紹介料%はKeepaのバージョンによってフィールド名が違う。両方見る
  const referral = firstNumber([p.referralFeePercentage, p.referralFeePercent]);
  const fbaFee = p.fbaFees && p.fbaFees.pickAndPackFee >= 0 ? p.fbaFees.pickAndPackFee : null;

  const categoryTree = Array.isArray(p.categoryTree) ? p.categoryTree.map((c) => c.name) : [];

  return {
    asin: p.asin || '',
    title: p.title || '',
    model: p.model || '',
    partNumber: p.partNumber || '',
    parentAsin: p.parentAsin || '',
    color: p.color || '',
    size: p.size || '',
    productType: p.productType ?? null,
    brand: p.brand || p.manufacturer || '',
    image: images[0] ? 'https://images-na.ssl-images-amazon.com/images/I/' + images[0] : '',
    category: categoryTree.length ? categoryTree[categoryTree.length - 1] : '',
    variations: Array.isArray(p.variations) ? p.variations : [],
    referralPercent: referral,
    fbaFee,
    current: {
      amazon: stat(s.current, CSV.AMAZON),
      newPrice: stat(s.current, CSV.NEW),
      buyBox: s.buyBoxPrice > 0 ? s.buyBoxPrice : stat(s.current, CSV.BUY_BOX),
      rank: stat(s.current, CSV.SALES),
      countNew: stat(s.current, CSV.COUNT_NEW),
    },
    avg30: {
      buyBox: stat(s.avg30, CSV.BUY_BOX),
      newPrice: stat(s.avg30, CSV.NEW),
      rank: stat(s.avg30, CSV.SALES),
      countNew: stat(s.avg30, CSV.COUNT_NEW),
    },
    avg90: {
      buyBox: stat(s.avg90, CSV.BUY_BOX),
      newPrice: stat(s.avg90, CSV.NEW),
      rank: stat(s.avg90, CSV.SALES),
      countNew: stat(s.avg90, CSV.COUNT_NEW),
    },
    // ランキングの下落回数＝おおよその販売回数。Keepaが公式に出している指標
    drops30: numOrNull(s.salesRankDrops30),
    drops90: numOrNull(s.salesRankDrops90),
    // Amazon本体が在庫切れだった期間の割合（高いほど本体が居ない＝狙い目）
    oosAmazon30: s.outOfStockPercentage30 ? numOrNull(s.outOfStockPercentage30[CSV.AMAZON]) : null,
    oosAmazon90: s.outOfStockPercentage90 ? numOrNull(s.outOfStockPercentage90[CSV.AMAZON]) : null,
    series,
  };
}

function numOrNull(v) {
  return typeof v === 'number' && v >= 0 ? v : null;
}

function firstNumber(list) {
  for (const v of list) {
    if (typeof v === 'number' && v > 0) return v;
  }
  return null;
}

// 応答を待つ長さ（秒）。電波の悪い店内では、応答が来ないまま止まることがある。
// 商品名を調べる janname は、GASの中でAIのウェブ検索まで行くと1分以上かかる
const WAIT_SEC = { keepa: 60, janname: 150, kaitori: 45, restriction: 45, config: 30, stock: 45, list: 60 };

/**
 * JSONを取ってくる。待ちきれなければ打ち切り、画面にそのまま出せる日本語の理由を投げる。
 * GASのURLは「持っている人だけが使える鍵」なので、理由にURLを入れない
 */
async function fetchJson(url, seconds, label, init) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), seconds * 1000);
  try {
    const res = await fetch(url, { mode: 'cors', signal: abort.signal, ...init });
    if (!res.ok) throw new Error(`${label} HTTP ${res.status}`);
    return await res.json();
  } catch (e) {
    if (abort.signal.aborted) throw new Error(`${label}から${seconds}秒待っても応答がありませんでした。電波の状態を確認してください`);
    if (e instanceof SyntaxError) throw new Error(`${label}の応答を読めませんでした`);
    if (e instanceof TypeError) {   // 圏外のほか、GASのURLが間違っているときもここに来る
      throw new Error(`${label}につながりませんでした。電波の状態${label.includes('GAS') ? 'と、設定のGASのURL' : ''}を確認してください`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// GASウェブアプリの ?action=… を呼ぶ。{ok:false} は Error にする
async function callGas(gasUrl, params, failMessage) {
  const url = gasUrl + (gasUrl.includes('?') ? '&' : '?') + new URLSearchParams(params);
  const body = await fetchJson(url, WAIT_SEC[params.action], 'GAS');
  if (!body.ok) throw new Error(body.error || failMessage);
  return body;
}

/**
 * Keepaから商品を引く。
 *   query: {code: JAN} / {asin: ASIN} / {term: 商品名}
 * term は「JANがKeepaに登録されていない商品」を商品名から拾うための経路で、
 * 商品検索(/search)に切り替わる。他は商品取得(/product)。
 * まずブラウザから直接叩き、CORS等で失敗したらGAS経由に切り替える。
 * （Keepa APIキーをGAS側に置いておけば、スマホにキーを持たせずに済む）
 */
export async function fetchProducts(query, opts) {
  // buybox は1件2トークン余計にかかる。バリエーションをまとめて引くときは外して、1件1トークンに抑える。
  // rating（評価）は画面に出していないので頼まない（古いと1件1トークン余計にかかる）
  const { apiKey, gasUrl, preferProxy, offers, buybox = true } = opts || {};
  const params = {
    domain: String(KEEPA_DOMAIN_JP),
    stats: '180',
    history: '1',
  };
  if (query.term) {
    params.type = 'product';
    params.term = query.term;
  } else {
    if (buybox) params.buybox = '1';
    if (offers) params.offers = '20';
    if (query.code) params.code = query.code;
    if (query.asin) params.asin = query.asin;
  }

  const endpoint = query.term ? 'search' : 'product';
  const errors = [];

  const tryDirect = async () => {
    if (!apiKey) throw new Error('Keepa APIキーが未設定です');
    const url = `https://api.keepa.com/${endpoint}?` + new URLSearchParams({ key: apiKey, ...params });
    return fetchJson(url, WAIT_SEC.keepa, 'Keepa');
  };

  const tryProxy = async () => {
    if (!gasUrl) throw new Error('GASのURLが未設定です');
    return (await callGas(gasUrl, { action: 'keepa', ...params }, 'GAS側でKeepa取得に失敗')).data;
  };

  // キーを手入力していない端末はGAS経由だけ。キーはGASの中にしか無いので、
  // 直叩きを試みても「キー未設定」の失敗が理由欄に混ざって紛らわしいだけ
  const order = !apiKey ? [tryProxy]
    : preferProxy ? [tryProxy, tryDirect] : [tryDirect, tryProxy];
  let data = null;
  for (const fn of order) {
    try {
      data = await fn();
      break;
    } catch (e) {
      errors.push(String(e.message || e));
    }
  }
  if (!data) throw new Error(errors.join(' / '));

  if (data.error) throw new Error(data.error.message || 'Keepaがエラーを返しました');
  const products = (data.products || []).filter((p) => p && p.asin);
  return {
    products: products.map(normalizeProduct),
    tokensLeft: typeof data.tokensLeft === 'number' ? data.tokensLeft : null,
  };
}

/**
 * GASの共有設定を取ってくる。
 * KeepaのAPIキーそのものは受け取らない（GASも返さない）。Keepaは ?action=keepa
 * の中継で引くので、端末が知る必要があるのは「GASにキーが登録済みか」だけ。
 * 古い版のGASがキーを返してきても、ここで捨てて端末には残さない。
 */
export async function fetchSharedConfig(gasUrl) {
  if (!gasUrl) throw new Error('GASのURLが未設定です');
  const body = await callGas(gasUrl, { action: 'config' }, 'GASが設定を返しませんでした');
  if (!body.config) throw new Error('GASが設定を返しませんでした');
  const c = body.config;
  return {
    keepaKeySet: typeof c.keepaKeySet === 'boolean' ? c.keepaKeySet : (c.keepaKey ? true : null),
    sheetUrl: body.sheetUrl || '',
    gasVersion: body.codeVersion || body.gasVersion || '',
  };
}

/**
 * 在庫QRの管理番号から、仕入れシートの行を引く。{ items } か { error, code } を返す。
 * 合言葉がURL（履歴や記録に残る）に載らないよう、POSTの本文で送る
 */
export async function fetchStock(no, pass, gasUrl) {
  if (!gasUrl) return { error: 'GASのURLが未設定です。「設定」で入れてください。' };
  try {
    const body = await fetchJson(gasUrl, WAIT_SEC.stock, 'GAS', { method: 'POST', body: JSON.stringify({ action: 'stock', no, pass }) });
    if (body.ok && Array.isArray(body.items)) return { items: body.items };
    return { error: body.code || body.ok ? body.error : `在庫QRに未対応のGASです（v${body.codeVersion || '?'}）。12.8以上が必要です。`, code: body.code };
  } catch (e) {
    return { error: e.message };
  }
}

/**
 * 棚卸しアプリのスプシ「在庫一覧」を読む。{ items: [{ name, asin, jan, quantity }], updatedAt }。
 * 接続先は仕入れシートのGASとは別（棚卸しアプリの inventory-sheet.gs）
 */
export async function fetchInventory(url) {
  const body = await fetchJson(`${url}${url.includes('?') ? '&' : '?'}action=list`, WAIT_SEC.list, '棚卸しのGAS');
  if (body.ok && body.inventorySheet && Array.isArray(body.items)) return { items: body.items, updatedAt: body.updatedAt || '' };
  if (/^不明なaction/.test(body.error || '')) throw new Error('棚卸しのスプシのGASが古い版です。inventory-sheet.gs の v1.1.0 以上に貼り替えて、新バージョンでデプロイしてください');
  throw new Error(body.ok ? '「棚卸しのスプシURL」が、棚卸しアプリの「スプシ連携」のURLと違うようです。設定を確認してください' : body.error || '在庫一覧を読めませんでした');
}

/**
 * JANがKeepaに無かったときに、商品名をGAS経由で調べる。
 * GAS側がYahoo!ショッピング / 楽天 / Googleカスタム検索 / Claudeの順に当たり、
 * 「Keepaの商品検索に通る短い語」(term) まで作って返してくれる。
 * 戻り値 {ok, name, term, source, candidates, available, error}
 */
export async function fetchJanName(code, gasUrl) {
  if (!gasUrl) throw new Error('GASのURLが未設定のため、商品名を調べられません');
  return callGas(gasUrl, { action: 'janname', code }, '商品名を調べられませんでした');
}

/**
 * JANからカイトリスキャナーの現在最高値と、GASの「買取履歴」に保存された日次推移を取得する。
 *   { best: {price, shop} | null, bestReason, points: [{t, v, shop}] }
 * bestReason は best が null の理由（'' なら買取の登録が無い。GAS 12.4 以前は undefined）。
 * 結果画面全体を止めないよう、通信の失敗は投げずに { error } で返す
 */
export async function fetchKaitoriHistory(jan, gasUrl) {
  if (!gasUrl) return { error: 'GASのURLが未設定です' };
  try {
    return await callGas(gasUrl, { action: 'kaitori', jan }, '買取価格を取得できませんでした');
  } catch (e) {
    return { error: e.message };
  }
}

/**
 * 出品規制をGAS(SP-API)に問い合わせる。
 * GAS未設定なら「未確認」を返し、画面側でセラセンへのリンクを出す
 */
export async function fetchRestriction(asin, gasUrl) {
  if (!gasUrl) return { status: '?', code: 'NO_GAS', message: 'GAS未設定' };
  try {
    const body = await callGas(gasUrl, { action: 'restriction', asin }, '応答が不正');
    if (!body.restriction) throw new Error('応答が不正');
    return body.restriction;
  } catch (e) {
    return { status: '?', code: 'ERROR', message: String(e.message || e) };
  }
}
