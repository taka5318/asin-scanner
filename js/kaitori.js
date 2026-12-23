// =====================================================================
//  買取スキャナーの欄に出す内容
//
//  「買取の登録が無い」と「取得元から読めない」を取り違えると、買い取ってもらえる商品を
//  「買取なし」と思わせてしまう。分かっていることだけを言い、分からないときは最後の記録を出す
//  （2026-12-20 から、取得元のカイトリスキャナーが外からの読み取りを止めている）。
// =====================================================================
import { monthDay, yen } from './format.js';

// 人が開いて調べるための公式の検索ページ（JANを渡して開くURLは無いので、貼り付けて使う）
export const KAITORI_SEARCH_URL = 'https://hikaku-342505.firebaseapp.com/search';

// 買取価格を引けるのはJAN（8桁・13桁）だけ。ASINから開いた商品にはJANが無い
export const isKaitoriJan = (jan) => /^\d{8}$|^\d{13}$/.test(String(jan || ''));

// 「買取履歴」の記録を、時刻順のグラフの点にする
export function kaitoriPoints(result) {
  return ((result && result.points) || [])
    .map((p) => ({ t: Number(p.t), v: Number(p.v), shop: p.shop || '' }))
    .filter((p) => Number.isFinite(p.t) && p.v > 0)
    .sort((a, b) => a.t - b.t);
}

/**
 * fetchKaitoriHistory の結果 → 画面に出す言葉
 *   { text, known, last }
 *   known: 今の買取価格が分かったか / last: 分からないときに代わりに出す最後の記録（'' なら無し）
 */
export function describeKaitori(result) {
  const shop = (name) => (name ? `（${name}）` : '');
  if (result.best) {
    return { text: `現在の買取最高 ${yen(Number(result.best.price))}${shop(result.best.shop)}`, known: true, last: '' };
  }
  const latest = kaitoriPoints(result).at(-1);
  const last = latest ? `最後の記録は ${monthDay(latest.t)} の ${yen(latest.v)}${shop(latest.shop)}` : '';
  const unknown = (text) => ({ text, known: false, last });
  if (result.error) return unknown(`買取価格を取得できませんでした。${result.error}`);
  // GAS 12.5 から理由が付く。'' は「読めたが登録が無い」、undefined は理由を返さない古いGAS
  if (result.bestReason === '') return unknown('カイトリスキャナーに買取の登録がありません');
  return unknown(`現在の買取価格は分かりません。${result.bestReason || '登録が無いか、カイトリスキャナーを読めませんでした'}`);
}
