// =====================================================================
//  スキャン画面（カメラ・写真・手入力）
// =====================================================================
import { $ } from './dom.js';
import { errorText } from './format.js';
import { lookup, submitCode } from './lookup.js';
import { bindKeyboardReader, clearReaderBuffer, normalizeScannerText } from './reader.js';
import { BarcodeScanner, decodeImageFile, unlockFeedbackAudio } from './scanner.js';
import { state } from './state.js';
import { onViewChange, reloadIfIdle, showInputError, showScanNotice } from './view.js';

export function bindScanView() {
  bindKeyboardReader();
  // 見えていないカメラを動かし続けない（電池を食うだけでなく、写った別のバーコードで画面が勝手に変わる）
  onViewChange((name) => { if (name !== 'scan') stopCamera({ keepFlag: true }); });
  $('btn-start-cam').addEventListener('click', startCamera);
  $('btn-stop-cam').addEventListener('click', () => { stopCamera(); reloadIfIdle(); });
  $('btn-torch').addEventListener('click', toggleTorch);

  $('input-photo').addEventListener('change', async (ev) => {
    const file = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    unlockFeedbackAudio();
    try {
      const code = await decodeImageFile(file);
      lookup({ code });
    } catch (e) {
      showInputError(errorText(e));
    }
  });

  $('form-manual').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const raw = normalizeScannerText($('input-code').value);
    if (!raw) return;
    clearReaderBuffer();
    $('input-code').value = '';
    submitCode(raw);
  });

  const input = $('input-code');
  const normalizeInput = () => {
    const before = input.value;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const after = normalizeScannerText(before);
    if (after === before) return;
    input.value = after;
    if (start !== null && end !== null) {
      input.setSelectionRange(normalizeScannerText(before.slice(0, start)).length,
        normalizeScannerText(before.slice(0, end)).length);
    }
  };
  input.addEventListener('focus', clearReaderBuffer);
  input.addEventListener('input', (ev) => { if (!ev.isComposing) normalizeInput(); });
  input.addEventListener('compositionend', normalizeInput);
}

export async function startCamera() {
  // iOSは「操作の中」で作ったAudioContextしか鳴らせないので、ここで解錠しておく
  unlockFeedbackAudio();
  showScanNotice('');
  $('scanner-frame').hidden = false;
  try {
    if (!state.scanner) {
      state.scanner = new BarcodeScanner({
        video: $('video'),
        onResult: (code) => {
          stopCamera({ keepFlag: true });
          lookup({ code });
        },
        onStatus: (msg) => { $('scan-status').textContent = msg; },
      });
    }
    await state.scanner.start();
    if (!state.scanner.running) return;   // 開いている途中で停止された
    state.cameraWasOn = true;
    $('btn-torch').hidden = !state.scanner.hasTorch();
  } catch (e) {
    $('scanner-frame').hidden = true;
    state.cameraWasOn = false;
    showScanNotice(`カメラを開けませんでした: ${errorText(e)}（「写真を撮って読む」か、JAN直接入力なら使えます）`);
  }
}

function stopCamera(opts) {
  if (state.scanner) state.scanner.stop();
  $('scanner-frame').hidden = true;
  // カメラを閉じるとライトも消える。次に開いたとき「点灯中」と表示しない
  $('btn-torch').setAttribute('aria-pressed', 'false');
  if (!(opts && opts.keepFlag)) state.cameraWasOn = false;
}

async function toggleTorch() {
  if (!state.scanner) return;
  const btn = $('btn-torch');
  const on = btn.getAttribute('aria-pressed') !== 'true';
  const ok = await state.scanner.setTorch(on);
  if (ok) btn.setAttribute('aria-pressed', String(on));
}
