// =====================================================================
//  USB/Bluetoothのバーコードリーダー（キーボードとして届く）
// =====================================================================
import { $ } from './dom.js';
import { submitCode } from './lookup.js';
import { isAsin, toStockNo } from './model.js';
import { isValidGtin } from './scanner.js';
import { onViewChange } from './view.js';

export const normalizeScannerText = (value) => String(value || '').normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '');

const isScannableCode = (value) => isAsin(value) || !!toStockNo(value) || (/^\d{8,14}$/.test(value) && isValidGtin(value));

// 入力欄を選んでいないときに、続けて届いているキー
let readerBuffer = '';
let readerLastKeyAt = 0;
let readerTimer = null;

export function clearReaderBuffer() {
  readerBuffer = '';
  readerLastKeyAt = 0;
  clearTimeout(readerTimer);
  readerTimer = null;
}

// キー1つ分の英数字。日本語入力がキーを変えてしまう端末では、押した場所（code）から読む
function readerChar(ev) {
  const char = normalizeScannerText(ev.key);
  if (/^[A-Z0-9]$/.test(char)) return char;
  const code = ev.code || '';
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^(Digit|Numpad)[0-9]$/.test(code)) return code.slice(-1);
  return '';
}

// 金額の欄（仕入値・売価・手数料）と、棚卸しの数の欄。ここにカーソルがあるままリーダーで次の商品を読むと、
// バーコードの数字が金額の後ろに足されてしまう
const MONEY_FIELDS = '.count-qty, #cand-cost, #in-cost, #in-price, #in-referral, #in-fba, #in-other';

const READER_GAP_MS = 60;    // リーダーは1文字5〜50ミリ秒で送る。人はこの速さで3文字続けて打てない
const READER_STALL_MS = 500; // 途中で空くことのある間（店内のBluetoothは、ときどき一瞬途切れる）
let burst = null;            // 金額の欄に続けて届いているキー { field, text, before, at, timer }

// リーダーの速さで始まり、8文字以上続いたら読み取りとみなす。欄を読む前の金額に戻し、
// 正しいJAN/ASINなら検索する。手で打った金額は、今までどおりそのまま入る
function watchMoneyField(ev, field) {
  if (ev.key === 'Shift') return;   // リーダーは大文字の前に Shift を送る
  // 端末が重いと処理が遅れてまとめて届くので、処理した時刻ではなくキーが届いた時刻で測る
  const gap = burst && burst.field === field ? ev.timeStamp - burst.at : Infinity;
  const continues = gap < (burst && burst.text.length >= 3 ? READER_STALL_MS : READER_GAP_MS);
  const finish = () => {
    const { text, before } = burst;
    clearTimeout(burst.timer);
    burst = null;
    if (text.length < 8) return false;
    field.value = before;
    if (field.matches('.count-qty')) field.blur();
    field.dispatchEvent(new Event('input'));   // 金額が変わったので、利益も計算し直す
    if (isScannableCode(text)) submitCode(text);
    return true;
  };
  if (continues && (ev.key === 'Enter' || ev.key === 'Tab')) {
    if (finish()) { ev.preventDefault(); ev.stopPropagation(); }   // 欄の「Enterで閉じる」は人が打ったときだけ
    return;
  }
  if (burst) clearTimeout(burst.timer);
  const char = readerChar(ev);
  if (!char) { burst = null; return; }   // 1文字消す・カーソルを動かす、は人の操作
  if (!continues) burst = { field, text: '', before: field.value };
  burst.text += char;
  burst.at = ev.timeStamp;
  burst.timer = setTimeout(finish, READER_STALL_MS);   // 最後にEnterを送らないリーダー
}

// USB/BluetoothのHIDバーコードリーダーはキー入力として届く。
// 入力欄を選ばずに読めるよう、編集欄以外で届いた連続キーを表示・検索する。
export function bindKeyboardReader() {
  onViewChange(clearReaderBuffer);   // 前の画面での読みかけを持ち越さない
  document.addEventListener('keydown', (ev) => {
    if (!$('view-settings').hidden || ev.ctrlKey || ev.altKey || ev.metaKey || ev.repeat) return;
    const target = ev.target instanceof Element ? ev.target : document.body;
    const field = target.closest(MONEY_FIELDS);
    if (field) return watchMoneyField(ev, field);
    if (target.closest('input, textarea, select, [contenteditable]')) return;

    if (ev.key === 'Enter' || ev.key === 'Tab') {
      if (!readerBuffer) return;
      // リーダーは文字の直後にEnter/Tabを送る。間が空いたのは人の操作なので、
      // 読み残しの断片で検索せず、Tabでのフォーカス移動も邪魔しない
      if (ev.timeStamp - readerLastKeyAt > 1000) {
        clearReaderBuffer();
        $('input-code').value = '';
        return;
      }
      ev.preventDefault();
      const code = readerBuffer;
      clearReaderBuffer();
      $('input-code').value = '';
      // 結果画面で、欄を選ばずに金額を打ってEnterを押しただけのとき。8文字未満のJAN/ASIN/管理番号は無いので、
      // 「JANに見えません」のエラーで見ている結果を消さない
      if (code.length < 8 && $('view-scan').hidden) return;
      submitCode(code);
      return;
    }

    const char = readerChar(ev);
    if (!char) return;
    ev.preventDefault();
    if (ev.timeStamp - readerLastKeyAt > 1000 || readerBuffer.length >= 32) readerBuffer = '';
    readerBuffer += char;
    readerLastKeyAt = ev.timeStamp;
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
