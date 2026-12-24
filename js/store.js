// =====================================================================
//  設定とスキャン履歴の保存（端末内のlocalStorageのみ）
//
//  ページ自体は公開リポジトリで配信するので、鍵もGASのURLも一切埋め込まない。
//  GASの /exec は認証なしで叩けるため、URLも「持っている人だけが使える鍵」として扱う
//  （既定値に書くと公開サイトのソースから誰でも拾える）。
// =====================================================================

export const SETTINGS_KEY = 'asinScanner.settings.v1';
export const HISTORY_KEY = 'asinScanner.history.v1';
const COUNT_KEY = 'asinScanner.count.v1';
const HISTORY_LIMIT = 300;
const RANGE_DAYS = [30, 90, 180, 0];   // グラフの期間。0 は全期間

const DEFAULT_SETTINGS = {
  // 手入力のKeepaキー。空でよい（空ならKeepaはGAS経由で引き、キーは端末に置かない）
  keepaApiKey: '',
  gasUrl: '',
  stockPass: '',            // 在庫QRの合言葉（スプシで決めたもの）。端末ごとに1回だけ入れる
  inventoryUrl: '',         // 棚卸しアプリのスプシ連携GAS（在庫一覧を読む）
  preferProxy: false,       // 手入力キーがあっても、KeepaをGAS経由で引きたいとき
  fetchOffers: false,       // 出品者一覧まで取る（Keepaのトークンを多く消費する）
  includeReferralTax: true, // 紹介料に消費税10%を足す
  defaultOtherCost: 0,      // 送料・梱包などの既定値
  rangeDays: 90,
  compactCandidates: false,
  theme: 'auto',            // 画面の色: auto=端末に合わせる / light=通常 / dark=ダーク
  minMarginPct: 15,
  minProfitYen: 300,
  minDrops30: 3,
  maxCountNew: 15,
};

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (e) {
    return false;   // 保存を止めているブラウザ・容量切れ
  }
}

// 保存してある設定。無い・読めないときは null
function readSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY));
    if (!saved || typeof saved !== 'object') return null;
    // 以前の版はGASから降りてきたKeepaキーを syncedKeepaKey として端末に保存していた。
    // 今はキーを端末に置かない方針なので、残っていたら消して保存し直す
    if ('syncedKeepaKey' in saved) {
      delete saved.syncedKeepaKey;
      write(SETTINGS_KEY, saved);
    }
    return saved;
  } catch (e) {
    return null;
  }
}

function complete(settings) {
  const all = { ...DEFAULT_SETTINGS, ...settings };
  if (!RANGE_DAYS.includes(all.rangeDays)) all.rangeDays = DEFAULT_SETTINGS.rangeDays;
  return all;
}

export function loadSettings() {
  return complete(readSettings());
}

let writable = true;

/**
 * 設定を一部だけ変えて保存する。戻り値は { settings: 変えた後の全部, saved: 保存できたか }。
 * 別のタブで変えた設定を、このタブが持っている古い値で上書きしないよう、
 * 保存の直前に読み直して、変えた項目だけを差し替える。
 * 保存できない端末では、このタブが持っている値（current）を元にする
 */
export function patchSettings(current, patch) {
  const settings = complete({ ...((writable && readSettings()) || current), ...patch });
  writable = write(SETTINGS_KEY, settings);
  return { settings, saved: writable };
}

export function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

/**
 * 履歴に1件足す。保存できたかを返す。
 * 同じASINを何度もスキャンしたら、古い行を消して1件にまとめる。
 * ただし仕入値を入れずに見直しただけのときは、前に入れた仕入値の行を消さない
 */
export function addHistory(entry) {
  const others = loadHistory().filter((x) => x.asin !== entry.asin || (x.cost && !entry.cost));
  return write(HISTORY_KEY, [entry, ...others].slice(0, HISTORY_LIMIT));
}

export function clearHistory() {
  try { localStorage.removeItem(HISTORY_KEY); } catch (e) { /* 保存を止めているブラウザ */ }
}

/** 数えている途中の棚卸し。{ counts, info }。端末を閉じても続きから数えられる */
export function loadCount() {
  try {
    const saved = JSON.parse(localStorage.getItem(COUNT_KEY));
    if (saved && Array.isArray(saved.counts) && saved.info) return { counts: saved.counts, info: saved.info };
  } catch (e) { /* 読めない・壊れている */ }
  return { counts: [], info: {} };
}

export const saveCount = ({ counts, info }) => write(COUNT_KEY, { counts, info });

// 「-196℃」「=…」のような商品名は、表計算ソフトが数式と思ってエラーになる
// （よそから来た商品名に数式が仕込まれていても動かないように、文字だと示す ' を付ける）
export const asText = (v) => (/^[=+\-@\t\r]/.test(v) ? "'" + v : v);

/** 行の並びをCSVにする。Excel(cp932)でも文字化けしないようBOMを付ける */
export function csvText(rows) {
  const esc = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return '\ufeff' + rows.map((r) => r.map(esc).join(',')).join('\r\n');
}

/** 履歴をCSVにする */
export function historyToCsv(list) {
  const head = ['日時', 'JAN', 'ASIN', '商品名', '判定', '出品規制',
    '想定売価', '仕入値', '粗利', '利益率%', '30日販売数', '新品出品者数'];
  const rows = list.map((x) => [
    x.ts ? new Date(x.ts).toLocaleString('ja-JP') : '',
    x.jan || '', x.asin || '', asText(x.title || ''),
    x.judgeLabel || '', x.restriction || '',
    // 仕入値なしの粗利は手残りそのもの。古い履歴に残っていても粗利として書き出さない
    round(x.price), round(x.cost), x.cost ? round(x.profit) : '',
    !x.cost || x.marginPct === null || x.marginPct === undefined ? '' : x.marginPct.toFixed(1),
    x.drops30 ?? '', x.countNew ?? '',
  ]);
  return csvText([head, ...rows]);
}

function round(v) {
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : '';
}
