// =====================================================================
//  棚卸しの集計（画面に触らない）
//
//  counts: 読んだコードごとの数 [{ code, qty }]（新しく読んだものが先頭）
//  info  : コードごとの商品 { [code]: { name, jan, asin, unit, missing } }
//          在庫QRは1枚が1出品なので、2個セットなら unit = 2（1枚読むと2個）
//  book  : スプシ「在庫一覧」の行 [{ name, asin, jan, quantity }]
// =====================================================================
import { asText, csvText } from './store.js';

const MAX_QTY = 99999;

const setQty = (counts, code, qty) => counts.map((c) => (c.code === code ? { ...c, qty } : c)).filter((c) => c.qty > 0);
const clamp = (qty) => Math.min(MAX_QTY, Math.max(0, Math.floor(Number(qty) || 0)));

/** 1回読んだ。同じコードなら足し、先頭へ動かす */
export function addRead(counts, code) {
  const before = counts.find((c) => c.code === code);
  return [{ code, qty: clamp((before ? before.qty : 0) + 1) }, ...counts.filter((c) => c.code !== code)];
}

/** 数を直す。0にした行は消える */
export const changeQty = (counts, code, qty) => setQty(counts, code, clamp(qty));

export const piecesOf = (count, info) => count.qty * ((info && info.unit) || 1);

const janKey = (v) => String(v || '').replace(/\D/g, '').replace(/^0+/, '');
const asinKey = (v) => String(v || '').trim().toUpperCase();

// 在庫一覧は仕入れ（購入日・金額）ごとに行が分かれているので、商品ごとにまとめる。
// JANの無い行は、同じASINの商品が1つに決まるときだけそこへ足す
function groupBook(book) {
  const groups = [];
  const byJan = new Map();
  const byAsin = new Map();   // asin -> 商品の集まり（JAN違いで複数あることがある）
  const open = (row) => {
    const group = { name: row.name || '', jan: row.jan || '', asin: row.asin || '', book: 0, counted: 0 };
    groups.push(group);
    return group;
  };
  const link = (asin, group) => {
    if (!asin) return;
    if (!byAsin.has(asin)) byAsin.set(asin, new Set());
    byAsin.get(asin).add(group);
  };
  const add = (group, row) => {
    group.book += Number(row.quantity) || 0;
    if (!group.name) group.name = row.name || '';
    if (!group.asin) group.asin = row.asin || '';
  };
  for (const row of book.filter((r) => janKey(r.jan))) {
    const key = janKey(row.jan);
    if (!byJan.has(key)) byJan.set(key, open(row));
    add(byJan.get(key), row);
    link(asinKey(row.asin), byJan.get(key));
  }
  const only = (asin) => { const set = byAsin.get(asin); return set && set.size === 1 ? [...set][0] : null; };
  for (const row of book.filter((r) => !janKey(r.jan))) {
    const asin = asinKey(row.asin);
    let group = asin && only(asin);
    if (!group) { group = open(row); link(asin, group); }
    add(group, row);
  }
  const find = ({ jan, asin }) => (janKey(jan) && byJan.get(janKey(jan))) || (asinKey(asin) && only(asinKey(asin))) || null;
  return { groups, find };
}

export const KINDS = [
  { id: 'short', label: '足りない' },
  { id: 'unread', label: '読んでいない' },
  { id: 'over', label: '多い' },
  { id: 'unlisted', label: '在庫一覧にない' },
  { id: 'nocode', label: 'バーコードが無い（目で確認）' },
  { id: 'match', label: '一致' },
];

function kindOf(g) {
  if (g.unlisted) return 'unlisted';
  if (g.book === g.counted) return 'match';
  if (g.counted > g.book) return 'over';
  if (g.counted) return 'short';
  return g.jan || g.asin ? 'unread' : 'nocode';
}

/**
 * 数えた数と在庫一覧を、商品ごとに比べる。
 * 戻り値 { rows: [{ name, jan, asin, book, counted, diff, kind }], unknown: 商品が分からなかった在庫QR }
 */
export function compare(counts, info, book) {
  const { groups, find } = groupBook(book);
  const unlisted = new Map();
  const unknown = [];
  for (const count of counts) {
    const item = info[count.code] || {};
    if (!item.jan && !item.asin) { unknown.push(count); continue; }
    let group = find(item);
    if (!group) {
      const key = janKey(item.jan) || asinKey(item.asin);
      if (!unlisted.has(key)) unlisted.set(key, { name: item.name || '', jan: item.jan || '', asin: item.asin || '', book: 0, counted: 0, unlisted: true });
      group = unlisted.get(key);
      if (!group.name) group.name = item.name || '';
    }
    group.counted += piecesOf(count, item);
  }
  const rows = [...groups.filter((g) => g.book || g.counted), ...unlisted.values()]
    .map((g) => ({ name: g.name, jan: g.jan, asin: g.asin, book: g.book, counted: g.counted, diff: g.counted - g.book, kind: kindOf(g) }));
  const order = Object.fromEntries(KINDS.map((k, i) => [k.id, i]));
  rows.sort((a, b) => order[a.kind] - order[b.kind] || Math.abs(b.diff) - Math.abs(a.diff));
  return { rows, unknown };
}

/** 差の一覧のCSV。まだ比べていなければ、数えた数だけを出す */
export function tallyCsv(counts, info, result) {
  if (!result) {
    return csvText([['商品名', 'JAN', 'ASIN', '在庫QR', '数えた数'], ...counts.map((c) => {
      const item = info[c.code] || {};
      return [asText(item.name || ''), item.jan, item.asin, item.jan === c.code ? '' : c.code, piecesOf(c, item)];
    })]);
  }
  const label = Object.fromEntries(KINDS.map((k) => [k.id, k.label]));
  return csvText([['区分', '商品名', 'JAN', 'ASIN', '在庫数', '数えた数', '差'],
    ...result.rows.map((r) => [label[r.kind], asText(r.name), r.jan, r.asin, r.book, r.counted, r.diff]),
    ...result.unknown.map((c) => ['商品が分からない在庫QR', c.code, '', '', '', piecesOf(c, info[c.code]), ''])]);
}
