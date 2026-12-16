import { marked } from "marked";

/**
 * WeChat Official Account rich-text renderer & clipboard helper.
 * Referenced from myskills/tools/md-preview/cli.mjs:
 * WeChat OA editor strips <style>/class and resets h1–h3 to body text,
 * so every element needs inline styles and headings are rendered as <p><strong>.
 */
const WX = {
  font: "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif",
  ink: "#1a1a1a",
  muted: "#555555",
  link: "#576b95",
  line: "#e8e8e8",
  codeBg: "#f6f6f6",
};

function css(decls) {
  return Object.entries(decls)
    .map(
      ([k, v]) => `${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}:${v}`,
    )
    .join(";");
}

const HEADING = {
  1: {
    wrap: css({
      margin: "0 0 20px",
      padding: "0",
      lineHeight: "1.4",
      textAlign: "left",
    }),
    text: css({
      fontSize: "24px",
      fontWeight: "bold",
      color: WX.ink,
      lineHeight: "1.4",
      fontFamily: WX.font,
    }),
  },
  2: {
    wrap: css({
      margin: "32px 0 12px",
      padding: "0",
      lineHeight: "1.4",
      textAlign: "left",
    }),
    text: css({
      fontSize: "20px",
      fontWeight: "bold",
      color: WX.ink,
      lineHeight: "1.4",
      fontFamily: WX.font,
    }),
  },
  3: {
    wrap: css({
      margin: "24px 0 10px",
      padding: "0",
      lineHeight: "1.4",
      textAlign: "left",
    }),
    text: css({
      fontSize: "17px",
      fontWeight: "bold",
      color: WX.ink,
      lineHeight: "1.4",
      fontFamily: WX.font,
    }),
  },
};

const S = {
  p: css({
    margin: "0 0 14px",
    padding: "0",
    fontSize: "16px",
    lineHeight: "1.75",
    color: WX.ink,
    fontFamily: WX.font,
  }),
  caption: css({
    margin: "8px 0 24px",
    fontSize: "13px",
    lineHeight: "1.6",
    color: "#78828c",
    textAlign: "center",
    fontFamily: WX.font,
  }),
  list: css({
    margin: "0 0 14px",
    paddingLeft: "1.4em",
    fontSize: "16px",
    lineHeight: "1.75",
    color: WX.ink,
    fontFamily: WX.font,
  }),
  li: css({
    margin: "4px 0",
    fontSize: "16px",
    lineHeight: "1.75",
    color: WX.ink,
    fontFamily: WX.font,
  }),
  blockquote: css({
    margin: "0 0 14px",
    padding: "4px 0 4px 14px",
    borderLeft: "3px solid #dddddd",
    color: WX.muted,
    fontSize: "16px",
    lineHeight: "1.75",
    fontFamily: WX.font,
  }),
  code: css({
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    fontSize: "14px",
    background: WX.codeBg,
    padding: "1px 5px",
    borderRadius: "4px",
    color: WX.ink,
  }),
  pre: css({
    background: WX.codeBg,
    padding: "14px",
    maxWidth: "100%",
    boxSizing: "border-box",
    overflowX: "auto",
    overflowY: "hidden",
    WebkitOverflowScrolling: "touch",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    overflowWrap: "anywhere",
    borderRadius: "8px",
    margin: "0 0 14px",
    fontSize: "14px",
    lineHeight: "1.6",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  }),
  preCode: css({
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    fontSize: "14px",
    background: "transparent",
    padding: "0",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  }),
  img: css({
    maxWidth: "100%",
    height: "auto",
    borderRadius: "6px",
  }),
  imgWrap: css({
    margin: "18px 0",
    padding: "0",
    textAlign: "center",
  }),
  a: css({
    color: WX.link,
    textDecoration: "none",
  }),
  hr: css({
    border: "none",
    borderTop: `1px solid ${WX.line}`,
    margin: "28px 0",
  }),
  table: css({
    width: "100%",
    borderCollapse: "collapse",
    margin: "0 0 16px",
    fontSize: "14px",
    color: WX.ink,
  }),
  th: css({
    border: "1px solid #e5e5e5",
    padding: "8px 10px",
    textAlign: "left",
    background: "#fafafa",
    fontWeight: "bold",
  }),
  td: css({
    border: "1px solid #e5e5e5",
    padding: "8px 10px",
    textAlign: "left",
  }),
  strong: css({ fontWeight: "bold" }),
};

function escapeAttr(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function headingHtml(depth, text) {
  const spec = HEADING[depth] || HEADING[3];
  return `<p data-md-h="${depth}" style="${spec.wrap}"><strong style="${spec.text}">${text}</strong></p>\n`;
}

function resolveAssetHref(href, articleId, assetMap) {
  const raw = String(href || "").trim();
  if (!raw || /^(https?:|data:|blob:|\/api\/)/i.test(raw)) return raw;
  const clean = raw.replace(/^\.\//, "");
  const found = assetMap.get(clean) || assetMap.get(clean.split("/").pop());
  if (found && articleId) {
    return `/api/media/article/${encodeURIComponent(articleId)}/${encodeURIComponent(found.id)}`;
  }
  return raw;
}

export function renderWechatMarkdown(markdown, articleId, assets = []) {
  const cleaned = String(markdown || "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();
  if (!cleaned) return "";

  const assetMap = new Map();
  for (const a of assets || []) {
    if (a.source) assetMap.set(a.source.replace(/^\.\//, ""), a);
    if (a.name) assetMap.set(a.name, a);
  }

  const renderer = new marked.Renderer();

  renderer.heading = function ({ tokens, depth }) {
    return headingHtml(depth, this.parser.parseInline(tokens));
  };

  renderer.paragraph = function ({ tokens }) {
    const real = tokens.filter((t) => !(t.type === "text" && !t.raw.trim()));
    if (real.length === 1 && real[0].type === "image") {
      return `<p style="${S.imgWrap}">${this.parser.parseInline(tokens)}</p>\n`;
    }
    if (real.length === 1 && real[0].type === "em") {
      return `<p data-md-caption="true" style="${S.caption}">${this.parser.parseInline(real[0].tokens)}</p>\n`;
    }
    return `<p style="${S.p}">${this.parser.parseInline(tokens)}</p>\n`;
  };

  renderer.blockquote = function ({ tokens }) {
    return `<blockquote style="${S.blockquote}">${this.parser.parse(tokens)}</blockquote>\n`;
  };

  renderer.list = function (token) {
    const html = marked.Renderer.prototype.list.call(this, token);
    const tag = token.ordered ? "ol" : "ul";
    return html.replace(`<${tag}`, `<${tag} style="${S.list}"`);
  };

  renderer.listitem = function (item) {
    const html = marked.Renderer.prototype.listitem.call(this, item);
    return html.replace("<li>", `<li style="${S.li}">`);
  };

  renderer.code = function ({ text, escaped }) {
    const body = escaped ? text : escapeHtml(text);
    return `<pre style="${S.pre}"><code style="${S.preCode}">${body}</code></pre>\n`;
  };

  renderer.codespan = function ({ text }) {
    return `<code style="${S.code}">${escapeHtml(text)}</code>`;
  };

  renderer.hr = function () {
    return `<hr style="${S.hr}" />\n`;
  };

  renderer.strong = function ({ tokens }) {
    return `<strong style="${S.strong}">${this.parser.parseInline(tokens)}</strong>`;
  };

  renderer.link = function ({ href, title, tokens }) {
    const text = this.parser.parseInline(tokens);
    const t = title ? ` title="${escapeAttr(title)}"` : "";
    return `<a href="${escapeAttr(href)}"${t} style="${S.a}">${text}</a>`;
  };

  renderer.image = function ({ href, title, text }) {
    const src = resolveAssetHref(href, articleId, assetMap);
    const t = title ? ` title="${escapeAttr(title)}"` : "";
    return `<img src="${escapeAttr(src)}" alt="${escapeAttr(text || "")}"${t} style="${S.img}" />`;
  };

  renderer.table = function (token) {
    const html = marked.Renderer.prototype.table.call(this, token);
    return html
      .replace(/<table>/g, `<table style="${S.table}">`)
      .replace(/<th(\s[^>]*)?>/g, `<th$1 style="${S.th}">`)
      .replace(/<td(\s[^>]*)?>/g, `<td$1 style="${S.td}">`);
  };

  return marked.parse(cleaned, {
    gfm: true,
    breaks: false,
    renderer,
  });
}

function blobToDataUri(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("图片读取失败"));
    reader.readAsDataURL(blob);
  });
}

function measureImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () =>
      resolve({ w: img.naturalWidth || 0, h: img.naturalHeight || 0 });
    img.onerror = () => resolve({ w: 0, h: 0 });
    img.src = src;
  });
}

function textFromHtml(html) {
  const container = document.createElement("div");
  container.innerHTML = html;
  return (container.innerText || container.textContent || "").trim();
}

export async function buildWechatClipboardPayload({
  markdown,
  articleId,
  assets = [],
  images = true,
}) {
  const rendered = renderWechatMarkdown(markdown, articleId, assets);
  if (!rendered) {
    throw new Error("文章正文为空，暂无可复制内容");
  }
  const doc = new DOMParser().parseFromString(
    `<html><body><article>${rendered}</article></body></html>`,
    "text/html",
  );
  const root = doc.querySelector("article");
  // WeChat has a separate Title field; strip leading H1 to avoid duplicating it in body.
  root.querySelector('[data-md-h="1"]')?.remove();

  const imgs = [...root.querySelectorAll("img")];
  for (const img of imgs) {
    if (!images) {
      const paragraph = img.closest("p");
      if (paragraph && !paragraph.textContent.trim()) paragraph.remove();
      else img.remove();
      continue;
    }
    const src = img.getAttribute("src") || "";
    if (!src) continue;
    let finalSrc = src;
    if (!/^data:/i.test(src)) {
      try {
        const res = await fetch(src);
        if (res.ok) {
          const blob = await res.blob();
          finalSrc = await blobToDataUri(blob);
          img.setAttribute("src", finalSrc);
        }
      } catch {
        // Keep original src if remote fetch fails (e.g., CORS)
      }
    }
    const dims = await measureImage(finalSrc);
    if (dims.w && dims.h) {
      img.setAttribute("data-ratio", (dims.h / dims.w).toFixed(4));
      img.setAttribute("data-w", String(dims.w));
      img.removeAttribute("width");
      img.removeAttribute("height");
    }
  }

  const wrapStyle = css({
    fontSize: "16px",
    lineHeight: "1.75",
    color: WX.ink,
    fontFamily: WX.font,
  });
  const html = `<section style="${wrapStyle}">${root.innerHTML}</section>`;
  return { html, text: textFromHtml(html), imageCount: images ? imgs.length : 0 };
}

function fallbackCopyHtml(html) {
  const container = document.createElement("div");
  container.contentEditable = "true";
  container.style.cssText = "position:fixed;left:-9999px;top:0;";
  container.innerHTML = html;
  const selection = window.getSelection();
  const prevRanges = [];
  if (selection) {
    for (let i = 0; i < selection.rangeCount; i++) {
      prevRanges.push(selection.getRangeAt(i).cloneRange());
    }
  }
  document.body.appendChild(container);
  try {
    container.focus();
    const range = document.createRange();
    range.selectNodeContents(container);
    selection?.removeAllRanges();
    selection?.addRange(range);
    const ok = document.execCommand("copy");
    if (!ok) throw new Error("复制失败，请手动选中预览正文按 Cmd/Ctrl+C");
  } finally {
    container.remove();
    selection?.removeAllRanges();
    prevRanges.forEach((r) => selection?.addRange(r));
  }
}

export function copyWechatArticle({
  markdown,
  articleId,
  assets = [],
  images = true,
}) {
  const prepared = buildWechatClipboardPayload({
    markdown,
    articleId,
    assets,
    images,
  });
  // Promise-backed ClipboardItem keeps write() inside the click user gesture while images load.
  if (navigator.clipboard?.write && globalThis.ClipboardItem) {
    const item = new ClipboardItem({
      "text/html": prepared.then(
        ({ html }) => new Blob([html], { type: "text/html" }),
      ),
      "text/plain": prepared.then(
        ({ text }) => new Blob([text], { type: "text/plain" }),
      ),
    });
    return navigator.clipboard
      .write([item])
      .then(() => prepared)
      .catch(async () => {
        const payload = await prepared;
        fallbackCopyHtml(payload.html);
        return payload;
      });
  }
  return prepared.then((payload) => {
    fallbackCopyHtml(payload.html);
    return payload;
  });
}

export async function copyPlainText(text) {
  const value = String(text || "").trim();
  if (!value) throw new Error("内容为空");
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // fall through
    }
  }
  fallbackCopyHtml(`<p>${escapeHtml(value)}</p>`);
}

export async function copyImageToClipboard(src) {
  if (!navigator.clipboard?.write || !globalThis.ClipboardItem) {
    throw new Error("当前浏览器不支持直接复制图片，请右键保存后上传");
  }
  const pngBlobPromise = (async () => {
    const res = await fetch(src);
    if (!res.ok) throw new Error("图片加载失败");
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = objectUrl;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext("2d").drawImage(img, 0, 0);
      return await new Promise((resolve, reject) =>
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("图片转换失败"))),
          "image/png",
        ),
      );
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  })();
  await navigator.clipboard.write([
    new ClipboardItem({ "image/png": pngBlobPromise }),
  ]);
}
