// =====================================================================
//  画面どうしで分け合う状態と、それだけを触る小さな操作
//
//  画面（result.js・candidates.js など）は互いの中身を直接触らず、ここの state を通す。
// =====================================================================
import { RecentMap } from './recent.js';
import * as store from './store.js';

export const DAY_MS = 86400000;

export const state = {
  settings: store.loadSettings(),
  product: null,
  restriction: null,
  jan: '',
  rangeDays: 90,
  charts: {},
  scanner: null,
  cameraWasOn: false,
  explorerRequest: 0,
  stockRequest: 0,       // 在庫QRの照会ごとに進める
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
  query: null,           // 今の検索（「もう一度調べる」で引き直す）
  returnTo: 'scan',      // 設定画面の「戻る」の行き先
  gasHasKeepaKey: null,  // GASにKeepaキーが登録済みか（null = まだ訊いていない）
  gasVersion: '',
  gasError: '',
};

// 設定を一部だけ変えて保存する。保存できたかを返す
export function updateSettings(patch) {
  const { settings, saved } = store.patchSettings(state.settings, patch);
  state.settings = settings;
  return saved;
}

// 待っている検索の応答を、もう表示しない（スキャン画面へ戻る・入力ミスのエラーを出すとき）。
// 設定画面を開くだけなら捨てない。戻ったときに結果が出ているように
export function dropPending() {
  state.lookupRequest++;
  state.explorerRequest++;
  state.stockRequest++;
}

// 表示期間（30日・90日…）の左端。全期間は 0
export const rangeStart = () => (state.rangeDays ? Date.now() - state.rangeDays * DAY_MS : 0);

// 捨てるグラフの見張りを外して、空の入れ物を返す
export function destroyCharts(list) {
  list.forEach((chart) => chart.destroy());
  return [];
}

// 最近引いた商品。バリエーション一覧を開き直しても、同じASINでトークンを使わない
export const productCache = new RecentMap({ max: 120, ttlMs: 30 * 60 * 1000 });

export function rememberProducts(products) {
  for (const p of products || []) if (p && p.asin) productCache.set(p.asin, p);
}

// GASへの問い合わせは1回1〜3秒かかる。Keepaの応答を待たずに、分かっている分は先に聞いておく
// （買取価格はJAN、出品規制はASINで引ける）。使うときに相手が同じなら、その応答を受け取る
const prefetched = { kaitori: null, restriction: null };

export function prefetch(kind, key, start) {
  prefetched[kind] = { key, promise: start() };
}

// 前の検索で使われなかった分は古いので捨てる
export function forgetPrefetched() {
  prefetched.kaitori = prefetched.restriction = null;
}

export function takePrefetched(kind, key, start) {
  const hit = prefetched[kind];
  prefetched[kind] = null;
  return hit && hit.key === key ? hit.promise : start();
}

// この端末で直接Keepaを叩くためのキー。手入力したときだけ存在する。
// 空ならKeepaはGAS経由（?action=keepa）で引き、キーはGASの中から出ない
export function effectiveKeepaKey() {
  return state.settings.keepaApiKey || '';
}

export function keepaOpts() {
  return {
    apiKey: effectiveKeepaKey(),
    gasUrl: state.settings.gasUrl,
    preferProxy: state.settings.preferProxy,
    offers: state.settings.fetchOffers,
  };
}
