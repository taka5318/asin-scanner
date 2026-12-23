// ラベルに出す文字を決める。商品名は途中で切れてよいので、「見て何か分かる」部分を前に出す
import { extractModelNumber, isAsin } from '../js/model.js';

// 買い物サイトの商品名にある宣伝文句。ラベルの狭い場所を使わせない
const PROMO = /送料無料|送料込み?|ポイント\s*\d*\s*倍?|\d+\s*倍|クーポン|セール|SALE|OFF|割引|円引|即納|即日|当日発送|翌日|あす楽|最短|在庫あり|正規品|正規代理店|公式|楽天|Yahoo|限定価格|期間限定|お買い?得|激安|特価|ランキング|レビュー|新品|未開封|未使用|ギフト|プレゼント|ラッピング|父の日|母の日|クリスマス|お歳暮|お中元|まとめ買い|あわせ買い|まもなく終了|本日/i;
const BRACKETS = /【[^】]*】|\[[^\]]*\]|《[^》]*》|≪[^≫]*≫|〈[^〉]*〉|＼[^／]*／|★[^★]*★|◆[^◆]*◆/g;
const LEADING_PROMO = /^(?:[\s★☆◆■●♪!！/／|｜,、・*＊]+|送料無料|送料込み?|(?:国内)?正規品|即納|新品(?:未開封|未使用)?|未開封品?|未使用品?|公式|あす楽(?:対応)?|ポイント\d+倍|在庫あり)+/;

/** 宣伝文句を省いた商品名。省くと何も残らないときは、元の名前のまま */
export function shortName(name) {
  const text = String(name || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  const short = text.replace(BRACKETS, (part) => (PROMO.test(part) ? ' ' : part))
    .replace(LEADING_PROMO, '').replace(/\s+/g, ' ').trim();
  return short || text;
}

// ハイフンの無い型番（CFI2000A01 など）。容量や寸法（128GB・1000ML）は型番ではない
const PLAIN = /(?:^|[^A-Z0-9-])([A-Z]{1,6}\d{3,}[A-Z0-9]*)(?![A-Z0-9-])/g;

/** 商品名の後ろの方にある型番。名前が切れても分かるよう、別の行に出す */
export function modelLine(name, size = '') {
  const text = shortName(name).toUpperCase();
  const model = extractModelNumber({ title: text })
    || [...text.matchAll(PLAIN)].map((m) => m[1]).find((m) => !isAsin(m)) || '';
  // 名前の頭に見えている型番は、もう一度出さない
  const hidden = model && text.indexOf(model) + model.length > 24 ? model : '';
  return [hidden, String(size || '').trim()].filter(Boolean).join(' / ');
}
