// =====================================================================
//  画面の部品を組み立てる小さな道具
// =====================================================================

export const $ = (id) => document.getElementById(id);

/**
 * 要素を組み立てる。h('a', { class: 'x', href, onclick }, '文字', 子要素…)
 * 文字の子は textContent として入る（innerHTML を使わないので、商品名に < や " が入っていても崩れない）。
 * null・undefined・false・'' の子は飛ばすので、条件付きの部品は `cond && h(...)` / `cond ? h(...) : null` で書ける
 */
export function h(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false && c !== ''));
  return node;
}

// CSVを端末に保存する
export function downloadCsv(text, filename) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = h('a', { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// 新しいタブで開く外部リンク（Keepa・Amazonなど）
export const externalLink = (href, text, className) =>
  h('a', { href, class: className, target: '_blank', rel: 'noopener noreferrer' }, text);
