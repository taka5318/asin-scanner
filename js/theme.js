// =====================================================================
//  画面の色（通常／ダーク）
//
//  設定は auto（端末に合わせる）／light（通常）／dark（ダーク）。
//  起動直後の色は index.html の最初のスクリプトが決めている（同じ決め方をここでもする）。
// =====================================================================
import { $ } from './dom.js';
import { state, updateSettings } from './state.js';

// 設定は auto（端末に合わせる）／light（通常）／dark（ダーク）。
// 起動直後の色は index.html の最初のスクリプトが決めている（同じ決め方をここでもする）
const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

const THEME_SURFACE = { light: '#fcfcfb', dark: '#1a1a19' };   // app.css の --surface-1 と同じ

// 設定で「通常」「ダーク」を選んでいればその色。「端末に合わせる」なら null
const fixedTheme = () => (['light', 'dark'].includes(state.settings.theme) ? state.settings.theme : null);

function currentTheme() {
  return fixedTheme() || (darkQuery && darkQuery.matches ? 'dark' : 'light');
}

export function applyTheme() {
  const theme = currentTheme();
  const root = document.documentElement;
  const changed = root.getAttribute('data-theme') !== theme;
  root.setAttribute('data-theme', theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_SURFACE[theme]);
  $('btn-theme').setAttribute('aria-pressed', String(theme === 'dark'));
  $('set-theme').value = fixedTheme() || 'auto';
  // canvas は自分では色が変わらない。いま見えているグラフを描き直す（隠れている分は表示されたときに描く）
  if (changed) {
    for (const chart of [...Object.values(state.charts), ...state.candidateCharts, ...state.explorerCharts]) chart.draw();
  }
}

function setTheme(theme) {
  updateSettings({ theme });
  applyTheme();
}

export function bindTheme() {
  applyTheme();
  $('btn-theme').addEventListener('click', () => setTheme(currentTheme() === 'dark' ? 'light' : 'dark'));
  $('set-theme').addEventListener('change', (ev) => setTheme(ev.target.value));
  // 「端末に合わせる」の間は、端末側の切り替え（夜に自動でダーク等）にも付いていく
  if (darkQuery && darkQuery.addEventListener) {
    darkQuery.addEventListener('change', () => { if (!fixedTheme()) applyTheme(); });
  }
}
