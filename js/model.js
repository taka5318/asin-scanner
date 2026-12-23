// Keepaのmodel/partNumber、または商品名にある「HQ1996-001」型の品番を拾う。
// サイズ (25.0cm) やASINを型番と誤認しないよう、タイトルではハイフン付きだけを対象にする。
const HYPHENS = /[‐‑‒–—−ー－]/g;
// ハイフンでつながった品番は、つながっている所まで丸ごと1つとして読む。
// 途中で切ると「WH-1000XM5-B（黒）」が「WH-1000XM5」になり、-S（銀）とも一致してしまう。
// 2つ目以降は1文字（色記号）も許し、区切りは3つまで。それより長い塊は品番として扱わない
const MODEL_IN_TITLE = /(?:^|[^A-Z0-9-])([A-Z0-9]{2,12}(?:-[A-Z0-9]{1,12}){1,3})(?=$|[^A-Z0-9-]|-(?![A-Z0-9]))/g;
const PLAIN_MODEL = /(?:^|[^A-Z0-9])([A-Z0-9]{5,20})(?=$|[^A-Z0-9])/g;
const ASIN = /^(B[0-9A-Z]{9}|\d{9}[\dX])$/;

export const isAsin = (value) => ASIN.test(String(value || '').toUpperCase());

// 在庫QRの管理番号（K7F3-Q9XM）。仕入れシートのGAS（newStockNos_）と同じ決まりで、1文字目は必ず英字なので
// JAN（数字だけ）・ASIN（10文字）と取り違えない。番号でなければ ''
const STOCK_NO = /^([BCDFGHJKMNPQRSTVWXYZ][2-9BCDFGHJKMNPQRSTVWXYZ]{3})-?([2-9BCDFGHJKMNPQRSTVWXYZ]{4})$/;
export function toStockNo(value) {
  const match = STOCK_NO.exec(canonical(value).trim());
  return match ? `${match[1]}-${match[2]}` : '';
}

const canonical = (value) => String(value || '').normalize('NFKC').toUpperCase().replace(HYPHENS, '-');
const looksLikeModel = (value) => /[A-Z]/.test(value) && /\d/.test(value) && !ASIN.test(value);

function firstModel(value, pattern) {
  for (const match of canonical(value).matchAll(pattern)) {
    if (looksLikeModel(match[1])) return match[1];
  }
  return '';
}

export function extractModelNumber(product, fallbackTitle = '') {
  for (const field of [product.model, product.partNumber]) {
    const model = firstModel(field, MODEL_IN_TITLE) || firstModel(field, PLAIN_MODEL);
    if (model) return model;
  }
  return firstModel(product.title, MODEL_IN_TITLE)
    || firstModel(fallbackTitle, MODEL_IN_TITLE);
}

export function matchesModel(product, model) {
  const normalized = canonical(model);
  if (!normalized || !looksLikeModel(normalized)) return false;
  const compact = normalized.replace(/-/g, '');
  return [product.model, product.partNumber, product.title].some((field) => {
    const text = canonical(field);
    if (!text) return false;
    // Amazonタイトルでは品番のハイフンが省かれることもあるが、前方一致は誤商品を拾う。
    return [...text.matchAll(MODEL_IN_TITLE), ...text.matchAll(PLAIN_MODEL)]
      .some((match) => match[1].replace(/-/g, '') === compact);
  });
}

export function variationEntries(rawVariations) {
  if (!Array.isArray(rawVariations)) return [];
  const seen = new Set();
  return rawVariations.flatMap((item) => {
    const asin = canonical(item && item.asin);
    if (!ASIN.test(asin) || seen.has(asin)) return [];
    seen.add(asin);
    const attributes = Array.isArray(item.attributes) ? item.attributes : [];
    const label = attributes
      .map((attr) => [attr && attr.dimension, attr && attr.value]
        .filter(Boolean).map(String).join(': '))
      .filter(Boolean).join(' / ');
    return [{ asin, label }];
  });
}
