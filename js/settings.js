// =====================================================================
//  設定画面と、GASへの接続（つながるか・Keepaキーがあるか・リンクでの引き継ぎ）
// =====================================================================
import { $ } from './dom.js';
import { errorText } from './format.js';
import { fetchSharedConfig } from './keepa.js';
import { applySettingsToResult } from './result.js';
import { effectiveKeepaKey, state, updateSettings } from './state.js';
import * as store from './store.js';
import { showView } from './view.js';

function openSettings() {
  state.returnTo = ['result', 'stock', 'count'].find((name) => !$('view-' + name).hidden) || 'scan';
  fillSettingsForm();
  showView('settings');
}

/**
 * GASに「Keepaキーが登録済みか」だけ訊く。キーそのものは受け取らない。
 * 仕入れSKUキャプチャが保存したキーをGASが中継で使うので、
 * スキャナ側で入力するのはGASのURLだけで済む。
 */
export async function syncFromGas() {
  const url = state.settings.gasUrl;
  if (!url) return;
  try {
    const cfg = await fetchSharedConfig(url);
    if (state.settings.gasUrl !== url) return;
    state.gasHasKeepaKey = cfg.keepaKeySet;
    state.gasVersion = cfg.gasVersion;
    state.gasError = '';
  } catch (e) {
    if (state.settings.gasUrl !== url) return;
    state.gasError = errorText(e);
  }
  checkSetup();
  updateKeepaKeyStatus();
}

// 新しいリンクはフラグメントに接続先を入れる（PagesへのHTTP要求に含まれない）。
// 以前の ?gas= リンクも取り込む。
export function adoptGasUrlFromLink() {
  try {
    const params = new URLSearchParams(location.search);
    const fragment = new URLSearchParams(location.hash.slice(1));
    const gas = fragment.get('gas') || params.get('gas');
    if (params.has('gas') || fragment.has('gas')) {
      params.delete('gas');
      const rest = params.toString();
      history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '') + (fragment.has('gas') ? '' : location.hash));
    }
    if (!gas || !/^https:\/\/script\.google\.com\//.test(gas)) return false;
    // 接続先が変わると、相場も出品規制も別の相手の返事になる。設定済みの端末では、
    // リンクを開いただけで黙って切り替えない
    const current = state.settings.gasUrl;
    if (current && current !== gas && !confirm('このリンクの接続先（GAS）に切り替えますか？\n'
      + '自分で作ったリンクでなければ「キャンセル」を押してください。今の接続先をそのまま使います。')) return false;
    if (!updateSettings({ gasUrl: gas })) $('transfer-import-note').hidden = false;
    return true;
  } catch (e) {
    return false;   // 取り込めなくても手入力で使える
  }
}

// 設定が足りないときは、何が足りないかを最初の画面で言う
export function checkSetup() {
  const box = $('setup-warning');
  $('profile-setup').hidden = Boolean(state.settings.gasUrl || effectiveKeepaKey());
  if (!state.settings.gasUrl) {
    box.hidden = true;
    return;
  }
  // 登録なしと分かったときだけ言う。まだ訊いていない(null)ときは黙る
  if (!effectiveKeepaKey() && state.gasHasKeepaKey === false) {
    box.hidden = false;
    box.textContent = 'GASにKeepaのAPIキーが登録されていません。'
      + '仕入れSKUキャプチャの⚙でKeepaキーを保存すると、ここでも使えるようになります。';
    return;
  }
  box.hidden = true;
}

// Keepaキーがどこから来ているかを設定画面に出す。
// 「入れたつもりで効いていない」を防ぐため、出どころを必ず明示する
function updateKeepaKeyStatus() {
  const el = $('keepa-key-status');
  if (!el) return;
  const tail = (k) => '…' + String(k).slice(-4);
  if (state.settings.keepaApiKey) {
    el.className = 'key-status is-ok';
    el.textContent = `この端末に直接入力したキーを使っています（${tail(state.settings.keepaApiKey)}）`;
  } else if (!state.settings.gasUrl) {
    el.className = 'key-status';
    el.textContent = '上のGASのURLを入れると、GAS経由でKeepaを引けるようになります。';
  } else if (state.gasError) {
    el.className = 'key-status is-warn';
    el.textContent = `GASを確かめられません。${state.gasError}`;
  } else if (state.gasHasKeepaKey === false) {
    el.className = 'key-status is-warn';
    el.textContent = 'GASにKeepaキーが未登録です。仕入れSKUキャプチャの⚙でKeepaキーを保存してください。';
  } else {
    el.className = 'key-status is-ok';
    el.textContent = `GAS経由でKeepaを引きます${state.gasVersion ? `（GAS v${state.gasVersion}）` : ''}。`
      + 'キーはGASの中だけにあり、この端末には置きません。入力は不要です。';
  }
}

export function fillSettingsForm() {
  const s = state.settings;
  $('set-keepa').value = s.keepaApiKey || '';
  $('set-gas').value = s.gasUrl || '';
  $('set-inventory').value = s.inventoryUrl || '';
  updateKeepaKeyStatus();
  $('set-proxy').checked = !!s.preferProxy;
  $('set-offers').checked = !!s.fetchOffers;
  $('set-tax').checked = s.includeReferralTax !== false;
  $('set-other').value = s.defaultOtherCost || 0;
  $('set-margin').value = s.minMarginPct;
  $('set-profit').value = s.minProfitYen;
  $('set-drops').value = s.minDrops30;
  $('set-sellers').value = s.maxCountNew;
  $('settings-saved').hidden = true;
  refreshTransfer();
}

function refreshTransfer() {
  const saved = store.loadSettings().gasUrl;
  const deployment = /^https:\/\/script\.google\.com\/(?:a\/(?:macros\/)?[\w.-]+\/)?(?:macros\/)?(?:u\/\d+\/)?s\/[\w-]+\/exec\/?$/;
  $('copy-setup-link').disabled = !deployment.test(saved) || saved !== $('set-gas').value.trim();
  $('transfer-status').textContent = $('copy-setup-link').disabled ? '末尾が /exec のGASウェブアプリURLを入力して保存してください。' : '';
  $('transfer-manual').hidden = true;
  $('transfer-manual').value = '';
}

async function copySetupLink() {
  const url = new URL(location.pathname, location.origin);
  url.hash = new URLSearchParams({ gas: state.settings.gasUrl }).toString();
  try {
    await navigator.clipboard.writeText(url.href);
    $('transfer-status').textContent = '設定用リンクをコピーしました。';
  } catch {
    const input = $('transfer-manual');
    input.value = url.href;
    input.hidden = false;
    input.select();
    $('transfer-status').textContent = '下のリンクを選択してコピーしてください。';
  }
}

export function bindSettingsView() {
  $('btn-settings').addEventListener('click', () => { if ($('view-settings').hidden) openSettings(); });
  $('setup-manually').addEventListener('click', () => {
    openSettings();
    $('set-gas').focus();
  });
  $('set-gas').addEventListener('input', refreshTransfer);
  $('copy-setup-link').addEventListener('click', copySetupLink);
  $('btn-settings-back').addEventListener('click', () => showView(state.returnTo));
  $('form-settings').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const before = state.settings;
    const saved = updateSettings({
      keepaApiKey: $('set-keepa').value.trim(),
      gasUrl: $('set-gas').value.trim(),
      inventoryUrl: $('set-inventory').value.trim(),
      preferProxy: $('set-proxy').checked,
      fetchOffers: $('set-offers').checked,
      includeReferralTax: $('set-tax').checked,
      defaultOtherCost: Number($('set-other').value) || 0,
      minMarginPct: Number($('set-margin').value) || 0,
      minProfitYen: Number($('set-profit').value) || 0,
      minDrops30: Number($('set-drops').value) || 0,
      maxCountNew: Number($('set-sellers').value) || 0,
    });
    applySettingsToResult(before);
    if (saved) $('transfer-import-note').hidden = true;
    $('settings-saved').textContent = saved ? '保存しました。' : 'このプロファイルに保存できませんでした。ブラウザの保存設定を確認してください。';
    $('settings-saved').hidden = false;
    refreshTransfer();
    checkSetup();
    // GASのURLを入れ直したら、その場でKeepaキーを取りに行く
    syncFromGas();
  });
}
