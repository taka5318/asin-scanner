// =====================================================================
//  最近使ったものだけを覚えておく入れ物
//
//  引いた商品を全部覚えていると、店内で何百件も読むうちにメモリが増え続ける
//  （iPhoneはメモリが足りなくなると、画面を勝手に読み直す）。数と時間で上限を付ける。
//  時間の上限は、開きっぱなしの端末で古い相場を「現在」として出さないためでもある。
// =====================================================================
export class RecentMap {
  constructor({ max, ttlMs, now = Date.now }) {
    this.max = max;
    this.ttlMs = ttlMs;
    this.now = now;
    this.items = new Map();   // 並び順 = 最後に使った順（古いものが先頭）
  }

  get(key) {
    const hit = this.items.get(key);
    if (!hit) return undefined;
    this.items.delete(key);
    if (this.now() - hit.at > this.ttlMs) return undefined;
    this.items.set(key, hit);   // 使ったものは後ろへ回す
    return hit.value;
  }

  has(key) {
    return this.get(key) !== undefined;
  }

  set(key, value) {
    this.items.delete(key);
    this.items.set(key, { value, at: this.now() });
    if (this.items.size > this.max) this.items.delete(this.items.keys().next().value);
  }

  get size() {
    return this.items.size;
  }
}
