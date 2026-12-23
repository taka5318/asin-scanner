// =====================================================================
//  ASINスキャナ — 起動
//
//  画面ごとのファイルをつなぐだけ。中身は各ファイルにある（一覧は README の「ファイル」）。
// =====================================================================
import { applyDensity, bindCandidateDensity } from './candidates.js';
import { $ } from './dom.js';
import { bindHistory, renderHistory } from './history.js';
import { bindLookup } from './lookup.js';
import { applySettingsToResult, bindResultView, buildCharts } from './result.js';
import { bindScanView, startCamera } from './scan.js';
import { adoptGasUrlFromLink, bindSettingsView, checkSetup, fillSettingsForm, syncFromGas } from './settings.js';
import { state } from './state.js';
import * as store from './store.js';
import { applyTheme, bindTheme } from './theme.js';
import { backToScan, isReloadWaiting, reloadIfIdle, reloadWhenIdle, showScanNotice } from './view.js';

// 直したらここを上げる。ヘッダーに出るので「更新したつもりで古いまま」に気づける
export const APP_VERSION = '1.12.1';

function init() {
  $('app-version').textContent = 'v' + APP_VERSION;
  state.rangeDays = state.settings.rangeDays;

  adoptGasUrlFromLink();
  window.addEventListener('hashchange', () => {
    if (adoptGasUrlFromLink()) {
      if (!$('view-settings').hidden) fillSettingsForm();
      checkSetup();
      syncFromGas();
    }
  });

  bindTheme();
  buildCharts();
  bindScanView();
  bindLookup();
  bindResultView({ onSaved: continueScanning });
  bindCandidateDensity();
  bindSettingsView();
  bindHistory();
  checkSetup();
  syncFromGas();
  followOtherTabs();

  if ('serviceWorker' in navigator) {
    // 初めて入れたときの clients.claim() でも controllerchange が来る。
    // 中身は今読んだものと同じなので、そこでは読み直さない
    let hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) { hadController = true; return; }
      reloadWhenIdle();
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
      const checkForUpdates = () => reg.update().catch(() => {});
      checkForUpdates();
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) return;
        checkForUpdates();
        reloadIfIdle();
      });
    }).catch(() => { /* オフライン化は無くても動く */ });
  }
}

// 履歴に保存したら、次のスキャンへ進む
function continueScanning(saved) {
  renderHistory();
  backToScan();
  // 続けてスキャンできるよう、カメラを使っていたなら開き直す（新版への読み直し中は開かない）
  if (state.cameraWasOn && !isReloadWaiting()) startCamera();
  showScanNotice(saved ? '' : '履歴を保存できませんでした。ブラウザの保存設定か、端末の空き容量を確認してください。');
}

// 別のタブで設定や履歴を変えたら、このタブにも反映する
function followOtherTabs() {
  window.addEventListener('storage', (ev) => {
    if (ev.key === null || ev.key === store.HISTORY_KEY) renderHistory();
    if (ev.key === null || ev.key === store.SETTINGS_KEY) {
      const before = state.settings;
      state.settings = store.loadSettings();
      applyTheme();
      applyDensity();
      applySettingsToResult(before);
      checkSetup();
      if (state.settings.gasUrl !== before.gasUrl) syncFromGas();
    }
  });
}

init();
