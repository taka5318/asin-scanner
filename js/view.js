// =====================================================================
//  画面の切り替え・読み込み中・エラー・お知らせ
//
//  カメラやリーダーの後片付けは、それぞれのファイルが onViewChange で受け取る
//  （ここから呼びに行くと、ファイルどうしが互いを読み込み合って絡まる）。
// =====================================================================
import { $ } from './dom.js';
import { dropPending } from './state.js';

const VIEWS = ['scan', 'result', 'stock', 'count', 'settings'];

const listeners = [];
// 画面が切り替わるときにしてほしい後片付けを登録する。listener(次の画面の名前)
export const onViewChange = (listener) => { listeners.push(listener); };

export function showView(name) {
  listeners.forEach((listener) => listener(name));
  for (const v of VIEWS) $('view-' + v).hidden = v !== name;
  window.scrollTo(0, 0);
  reloadIfIdle();
}

export function backToScan() {
  dropPending();
  showView('scan');
}

// 新しい版が届いたが、入力の途中なので読み直しを待っている
let reloadWaiting = false;
export const isReloadWaiting = () => reloadWaiting;

export function reloadWhenIdle() {
  reloadWaiting = true;
  reloadIfIdle();
}

// 新しい版への切り替えは、スキャン画面で手が空いているときだけ。結果画面で入れかけた仕入値、
// 設定画面の入力、読み取り中のカメラ、打ちかけのJANを、読み直しで消さない
export function reloadIfIdle() {
  const busy = $('view-scan').hidden || !$('scanner-frame').hidden || $('input-code').value;
  if (reloadWaiting && !busy) location.reload();
}

// 読み込み中の表示。文字を渡すと出し、空なら消す
export function setLoading(text) {
  $('loading').hidden = !text;
  if (text) $('loading-text').textContent = text;
}

// retry: 電波やKeepaのトークン切れなど、時間をおけば直るかもしれないとき「もう一度調べる」を出す
export function showError(msg, { retry = false } = {}) {
  setLoading('');
  $('error-text').textContent = msg;
  $('btn-retry').hidden = !retry;
  $('error-box').hidden = false;
  $('result').hidden = true;
}

// 読み取り・入力のまちがい。調べ直しても同じなので「もう一度調べる」は出さない
export function showInputError(msg) {
  dropPending();
  $('candidates').hidden = true;
  $('fallback-note').hidden = true;
  showView('result');
  showError(msg);
}

// スキャン画面のお知らせ（カメラが開けない・履歴を保存できない）。空なら消す
export function showScanNotice(text) {
  $('scan-notice').hidden = !text;
  $('scan-notice').textContent = text;
}
