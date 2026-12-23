// =====================================================================
//  数字と日付の書き方。どの画面でも同じ見え方にするため、ここにまとめる
// =====================================================================

const missing = (v) => v === null || v === undefined;

// 例外を、画面に出す文字にする
export const errorText = (e) => String((e && e.message) || e);

// 負の金額は「-¥500」。「¥-500」だと、内訳の「-¥372」と書き方が食い違う
export function yen(v) {
  if (missing(v) || !Number.isFinite(v)) return '—';
  const n = Math.round(v);
  return (n < 0 ? '-¥' : '¥') + Math.abs(n).toLocaleString('ja-JP');
}

export const num = (v) => (missing(v) ? '—' : Number(v).toLocaleString('ja-JP'));
export const rank = (v) => (missing(v) ? '—' : '#' + num(Math.round(v)));
export const people = (v) => (missing(v) ? '—' : `${Math.round(v * 10) / 10}人`);

const pad = (n) => String(n).padStart(2, '0');

// 端末の時刻での日付。toISOString() は世界標準時なので、日本では朝9時まで前日になる
export function isoDate(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function monthKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}`;
}
export function monthDay(ms) {
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
