// =====================================================================
//  JAN・ASINから商品を調べる流れ
// =====================================================================
import { showCandidates } from './candidates.js';
import { $ } from './dom.js';
import { errorText } from './format.js';
import { isKaitoriJan } from './kaitori.js';
import { fetchJanName, fetchKaitoriHistory, fetchProducts, fetchRestriction } from './keepa.js';
import { isAsin, toStockNo } from './model.js';
import { showProduct } from './result.js';
import { isValidGtin, normalizeCode } from './scanner.js';
import { showStock } from './stock.js';
import { dropPending, forgetPrefetched, keepaOpts, prefetch, rememberProducts, state } from './state.js';
import { setLoading, showError, showInputError, showView } from './view.js';

let takeCode = () => false;

// takeCode(value): 読んだコードを先に引き受ける画面（棚卸し）があれば true を返す。app.js が渡す
export function bindLookup(actions) {
  takeCode = actions.takeCode;
  $('btn-retry').addEventListener('click', () => { if (state.query) lookup(state.query); });
}

// 入力された文字がASIN・JAN・在庫QRの管理番号のどれかを見分けて調べに行く。
// value は半角の大文字・数字にそろえたもの（reader.js の normalizeScannerText）
export function submitCode(value) {
  if (takeCode(value)) return undefined;
  if (isAsin(value)) return lookup({ asin: value });
  const stockNo = toStockNo(value);
  if (stockNo) return showStock(stockNo);
  const code = normalizeCode(value);
  if (/^\d{8,14}$/.test(code)) {
    if (!isValidGtin(code)) return showInputError(`「${value}」はJANの検算が合いません。入力を確認してください。`);
    return lookup({ code });
  }
  showInputError(`「${value}」はJANコードにもASINにも在庫QRの番号にも見えません。`);
}

/**
 * 商品を調べて結果画面に出す。
 *   query: { code: JAN } / { asin } 。履歴から開き直すときは { asin, jan, cost }
 *   （買取照会のためのJANと、前に入れた仕入値を持ち越す）
 */
export async function lookup(query) {
  dropPending();
  showView('result');
  const request = state.lookupRequest;
  state.query = query;
  for (const id of ['error-box', 'fallback-note', 'candidates', 'result']) $(id).hidden = true;
  setLoading('Keepaに問い合わせ中…');

  const jan = query.code || query.jan || '';
  state.jan = jan;
  state.foundBy = null;
  const gasUrl = state.settings.gasUrl;
  forgetPrefetched();
  if (isKaitoriJan(jan)) prefetch('kaitori', jan, () => fetchKaitoriHistory(jan, gasUrl));
  if (query.asin) prefetch('restriction', query.asin, () => fetchRestriction(query.asin, gasUrl));

  $('cand-cost').value = query.cost || '';   // 前の商品で入れた候補共通の仕入値は消す
  try {
    const { products } = await fetchProducts({ code: query.code, asin: query.asin }, keepaOpts());
    if (request !== state.lookupRequest) return;   // 待っている間に次の商品を読んだ
    rememberProducts(products);

    if (products.length === 0) {
      // JANがKeepaに無い商品は珍しくないので、商品名から探し直す
      if (query.code) return await lookupByName(query.code, request);
      showError(`${query.asin} の情報を取得できませんでした。`, { retry: true });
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
    showError(errorText(e), { retry: true });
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
      + `商品名からの検索もできません（${errorText(e)}）`, { retry: true });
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
    showError(errorText(e), { retry: true });
  }
}
