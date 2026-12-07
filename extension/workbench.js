import {
  PLATFORMS,
  validateTask,
  initialResults,
  retryable,
  scheduleNeedsReview,
  canFillCurrent,
  TERMINAL,
  platformsFor,
  isAssist,
  X_REPLY_ENABLED,
  shownMessage,
  episodeGroupKey,
  groupVideoTasks,
  validSha256,
  videoFingerprintKey,
} from "./shared/model.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { put, get } from "./shared/storage.js";
import { extractTitle, renderArticle, imagePaths } from "./shared/content.js";
import { copyWechatArticle, copyArticleTitle } from "./shared/clipboard.js";
const extension = Boolean(globalThis.chrome?.runtime?.id);
const app = document.querySelector("#app");
const urls = new Map();
const videoFingerprints = new Map();
let fingerprintRequestKey = "";
let jobs = [],
  error = "",
  bridge = { connected: false };
let saveTimer;
const targetTabId = Number(
  new URLSearchParams(location.search).get("targetTab"),
);
let currentTarget;
function currentView() {
  if (!currentTarget?.platform) return "";
  const p = currentTarget.platform;
  const choices = jobs.filter(
    (j) => j.kind === (p === "wechat" ? "article" : "video"),
  );
  return `<section class="panel" style="margin-bottom:24px" aria-label="当前页面填充"><div class="panel-body"><h2>填入刚才的${esc(PLATFORMS[p].name)}页面</h2><p>选择一份内容，填入正文或上传视频。原页面已有内容时停止。所有平台仅准备草稿，检查封面和内容后，由你亲自提交发布。</p>${
    choices.length
      ? choices
          .map(
            (j) =>
              `<div class="job-card"><strong>${esc(j.overrides?.[p]?.title || j.title)}</strong>${j.published?.[p] ? `<span class="pill success">已发布</span>` : ""}<p>${esc(j.results[p]?.message || "等待处理")}</p><button class="primary" data-fill-current="${esc(j.id)}" ${currentTarget.role !== "editor" || !canFillCurrent(p, j.results[p], j.kind) ? "disabled" : ""}>填入原页面</button><div class="job-actions">${j.assets
                .filter((a) => a.role.startsWith("cover"))
                .map(
                  (a) =>
                    `<button class="quiet" data-cover-job="${esc(j.id)}" data-cover-id="${esc(a.id)}">查看 / 下载${a.role === "cover-landscape" ? "横屏" : a.role === "cover-portrait" ? "竖屏" : ""}封面</button>`,
                )
                .join("")}</div></div>`,
          )
          .join("")
      : "<p>还没有此平台可填充的内容。请用 CLI 的 --stage 交接任务。</p>"
  }</div></section>`;
}
const seed = {
  screen: "library",
  libraryKind: "video",
  step: 1,
  kind: "article",
  title: "",
  markdown: "",
  description: "",
  platforms: ["wechat", "xiaohongshu", "x"],
  assets: [],
  overrides: {},
  previewPlatform: "wechat",
  tailorPlatform: "wechat",
  aiGenerated: false,
  jobId: null,
  selectedVersions: {},
  selectedCollection: "",
  collectionQuery: "",
};
let state = { ...seed };
const icons = {
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
  upload: '<path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  shield:
    '<path d="m12 3 8 4v5c0 5-8 9-8 9s-8-4-8-9V7z"/><path d="m8 12 3 3 5-6"/>',
  spark:
    '<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z"/>',
  link: '<path d="m10 13 4-4m-6 6-2 2a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0m2 3 2-2a4 4 0 0 1 6 6l-5 5a4 4 0 0 1-6 0"/>',
};
function icon(name) {
  return (
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    (icons[name] || icons.file) +
    "</svg>"
  );
}
function esc(s = "") {
  return String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
}
function badge(id) {
  const p = PLATFORMS[id];
  return `<span class="platform-icon" style="background:${p.color}">${p.glyph}</span>`;
}
async function send(type, data = {}) {
  if (!extension)
    throw new Error("当前是界面预览。加载 Chrome 扩展后即可推送草稿。");
  const r = await chrome.runtime.sendMessage({ type, ...data });
  if (!r?.ok) throw new Error(r?.error || "扩展连接失败");
  return r;
}
function job() {
  return jobs.find((j) => j.id === state.jobId);
}
function hasSource() {
  return (
    state.title.trim() &&
    (state.kind === "article"
      ? state.markdown.trim()
      : state.assets.some((a) => a.role === "video"))
  );
}
function stageLabel(n) {
  return ["", "导入内容", "平台适配", "推送草稿", "继续编辑"][n];
}
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (extension) chrome.storage.local.set({ workbench: state });
    else localStorage.setItem("publisher-preview", JSON.stringify(state));
  }, 300);
}
function connectionMarkup() {
  const text = bridge.connected ? "本地服务已连接" : "本地服务未启动";
  return `<i class="status-dot ${bridge.connected ? "online" : ""}"></i>${text}`;
}
function headerBar() {
  return `<header class="top"><div class="brand"><span class="brand-mark">O</span><span>Omnipost</span><span class="top-label">PUBLISH, THEN REFINE.</span></div><div class="top-actions">${!extension ? '<span class="preview-mode">界面预览</span>' : ""}<button class="quiet" data-action="library">内容列表</button><span class="connection" title="运行 omnipost serve 启动本地服务与 MCP 接口">${connectionMarkup()}</span></div></header>`;
}
function coverAsset(job) {
  const covers = (job?.assets || []).filter((a) => a.role?.startsWith("cover"));
  return (
    covers.find((a) => a.role === "cover-portrait") ||
    covers.find((a) => a.role === "cover") ||
    covers[0] ||
    null
  );
}
function articleCopyButtons(id = "current") {
  return `<div class="article-copy"><p>手动粘贴到公众号：正文保留排版，标题单独复制。</p><div class="job-actions"><button class="quiet" data-copy-article="${esc(id)}" data-copy-mode="title">复制标题</button><button class="primary" data-copy-article="${esc(id)}" data-copy-mode="body">复制微信正文</button><button class="quiet" data-copy-article="${esc(id)}" data-copy-mode="no-images">复制微信正文（无图）</button></div><p role="status" aria-live="polite"></p></div>`;
}
function formatLikes(value) {
  if (!Number.isFinite(value)) return "";
  if (value >= 10000) {
    const shown =
      value >= 100000
        ? Math.round(value / 10000)
        : Math.round(value / 1000) / 10;
    return String(shown).replace(/\.0$/, "") + "万赞";
  }
  return value + "赞";
}
function checkLine(j) {
  const parts = Object.entries(j.checks || {}).flatMap(([id, check]) => {
    if (!PLATFORMS[id]) return [];
    const name = PLATFORMS[id].short;
    if (check.found)
      return [
        name +
          (formatLikes(check.likes)
            ? " " + formatLikes(check.likes)
            : " 已发布"),
      ];
    return [name + " " + (check.reason || "未找到")];
  });
  if (!parts.length) return "";
  return `<p class="check-line">${esc(parts.join(" · "))}</p>`;
}
function formatDay(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.getMonth() + 1 + "/" + d.getDate();
}
function notableMessage(result) {
  const message = shownMessage(result?.message || "");
  if (
    !message ||
    message === "等待推送" ||
    message === "尚未写入草稿" ||
    message === "打开发布页后，在侧栏选择这条内容" ||
    message.startsWith("素材已接收") ||
    message.startsWith("尚未同步到") ||
    message.includes("需在发布页填充")
  )
    return "";
  return message;
}
const shortLabels = {
  absent: "未同步",
  ready: "待填充",
  queued: "等待",
  opening: "打开中",
  uploading: "上传中",
  filling: "填写中",
  saving: "保存中",
  submitting: "提交定时中",
  draft_ready: "草稿已存",
  schedule_ready: "定时已写入",
  scheduled: "定时已提交",
  schedule_unconfirmed: "待核对提交结果",
  needs_attention: "待处理",
  failed: "未完成",
  review_ready: "待审阅",
};
function platformTask(variants, platform) {
  const resultPriority = [
    "scheduled",
    "schedule_unconfirmed",
    "submitting",
    "schedule_ready",
    "draft_ready",
    "saving",
    "filling",
    "uploading",
    "opening",
  ];
  return (
    variants.find((v) => v.published?.[platform]) ||
    resultPriority
      .map((state) =>
        variants.find((v) => v.results?.[platform]?.state === state),
      )
      .find(Boolean) ||
    variants.find((v) => v.platforms.includes(platform)) ||
    variants[0]
  );
}
function scheduleLabel(schedule) {
  return schedule?.at
    ? `定时 ${schedule.at.slice(0, 16).replace("T", " ")}`
    : "";
}
function contentCard(j, variants = [j], nested = false, parentGroupKey = "") {
  const requested = [...new Set(variants.flatMap((v) => v.platforms))];
  const ids = [
    ...requested,
    ...(!nested
      ? platformsFor(j.kind).filter((id) => !requested.includes(id))
      : []),
  ];
  const publishedIds = ids.filter((id) =>
    variants.some((v) => v.published?.[id]),
  );
  const rows = ids
    .map((p) => {
      const j = platformTask(variants, p);
      const included = j.platforms.includes(p);
      const r = included
        ? j.results?.[p] || { state: "queued", message: "等待推送" }
        : {
            state: "absent",
            message: isAssist(p)
              ? "打开发布页后，在侧栏选择这条内容"
              : "尚未写入草稿",
          };
      const published = Boolean(j.published?.[p]);
      const done = ["draft_ready", "schedule_ready", "scheduled"].includes(
        r.state,
      );
      const attention = [
        "needs_attention",
        "failed",
        "schedule_unconfirmed",
      ].includes(r.state);
      const busy = [
        "opening",
        "uploading",
        "filling",
        "saving",
        "submitting",
      ].includes(r.state);
      const action =
        r.state === "scheduled" ||
        r.state === "schedule_unconfirmed" ||
        (variants.length > 1 && published)
          ? ""
          : done || (r.state === "needs_attention" && scheduleNeedsReview(r))
            ? `<button class="quiet" data-sync="open" data-job="${esc(j.id)}" data-platform="${p}">${r.scheduledAt ? "打开定时编辑页" : "打开草稿"}</button>`
            : isAssist(p)
              ? `<button class="quiet" data-sync="goto" data-job="${esc(j.id)}" data-platform="${p}">打开发布页</button>`
              : busy
                ? ""
                : `<button class="primary" data-sync="run" data-job="${esc(j.id)}" data-platform="${p}">写入草稿</button>`;
      const detail = notableMessage(r);
      const day = published ? formatDay(j.published[p]) : "";
      const likes = published ? formatLikes(j.checks?.[p]?.likes) : "";
      const stateText = published
        ? "已发布" + (likes ? " · " + likes : day ? " " + day : "")
        : shortLabels[r.state] || r.state;
      const stateClass = published || done ? "ok" : attention ? "warn" : "";
      return `<div class="sync-row${published ? " published" : ""}" title="${esc(PLATFORMS[p].name + (r.message ? " · " + shownMessage(r.message) : ""))}"><span class="job-platform">${badge(p)}<span>${esc(PLATFORMS[p].short)}</span></span><span class="sync-meta"><span class="sync-state ${stateClass}">${esc(stateText)}</span>${detail ? `<span class="sync-detail">${esc(detail)}</span>` : ""}</span><span class="sync-actions">${action}<button type="button" class="mark-published${published ? " on" : ""}" data-publish="${esc(j.id)}" data-platform="${p}" aria-pressed="${published ? "true" : "false"}" title="${published ? "取消这条发布记录" : "记下你已经在这个平台发布"}">${published ? "已发" : "记下"}</button></span></div>`;
    })
    .join("");
  const controls =
    j.kind === "article"
      ? `${articleCopyButtons(j.id)}<div class="platform-sync">${rows}</div>`
      : nested
        ? `<div class="platform-sync">${rows}</div>`
        : `<div class="video-card-layout"><div class="video-stage" data-preview-for="${esc(j.id)}"></div><div class="platform-sync" aria-label="平台操作">${rows}</div></div>`;
  const body =
    j.kind === "article"
      ? `<div class="article-card-layout"><div class="article-controls">${controls}</div><aside class="article-preview" aria-label="文章预览"><div class="article-preview-label">文章预览 <span>公众号排版</span></div><div class="phone"><div class="phone-bar"><span>‹</span><strong>微信公众号</strong><span>•••</span></div><div class="phone-content" data-article-preview="${esc(j.id)}" tabindex="0" role="region" aria-label="文章正文预览"></div></div><p class="preview-foot">可滚动查看全文 · 最终样式以平台编辑器为准</p></aside></div>`
      : controls;
  const summary = publishedIds.length
    ? `<p class="publish-line">已发布 ${publishedIds.map((id) => `<b>${esc(PLATFORMS[id].short)}</b>`).join(" ")}</p>`
    : "";
  const groupKey = episodeGroupKey(j, videoFingerprints);
  const otherVersions = !nested && variants.length > 1 ? variants.slice(1) : [];
  const tasks = otherVersions.length
    ? `<details class="history-list"><summary>同集其他版本 (${otherVersions.length} 个)</summary>${otherVersions.map((entry) => contentCard(entry, [entry], true, groupKey)).join("")}</details>`
    : "";
  const selectVersionButton =
    nested && parentGroupKey
      ? `<button class="primary" data-select-version="${esc(j.id)}" data-group-key="${esc(parentGroupKey)}">设为当前版本</button>`
      : "";
  const deleteButton =
    variants.length === 1
      ? `<button class="quiet danger" data-delete="${esc(j.id)}">删除</button>`
      : "";
  const activeTag =
    !nested && variants.length > 1
      ? `<span class="pill success" style="margin-left:8px;vertical-align:middle">当前选用 · 共 ${variants.length} 版</span>`
      : "";
  const titleTag = nested ? "h3" : "h2";
  const stamp = [
    j.createdAt ? new Date(j.createdAt).toLocaleString("zh-CN") : "",
    ...(nested ? [scheduleLabel(j.schedule), j.id] : []),
  ]
    .filter(Boolean)
    .join(" · ");
  return `<article class="${nested ? "job-card" : "content-card"}"><div class="card-head"><div class="card-title"><${titleTag}>${esc(j.title)}${activeTag}</${titleTag}><p class="saved">${esc(stamp)}</p>${summary}${checkLine(j)}</div><div class="card-actions">${selectVersionButton}<button class="quiet" data-check="${esc(j.id)}">核对已发</button><button class="quiet" data-history="${esc(j.id)}">查看内容</button>${deleteButton}</div></div>${body}${tasks}</article>`;
}
function inferCollectionName(variants = []) {
  for (const v of variants) {
    if (v?.schedule?.collection?.trim()) return v.schedule.collection.trim();
    for (const o of Object.values(v?.overrides || {})) {
      if (o?.collection?.trim()) return o.collection.trim();
    }
  }
  const text = variants
    .map((v) => `${v?.title || ""} ${v?.description || ""}`)
    .join(" ");
  if (
    /金刚经|佛教|三教合一|三世观|一世、二世|小乘和大乘|佛陀|三时判教|破幻见真|般若/.test(
      text,
    )
  ) {
    return "金刚经：破幻见真";
  }
  if (
    /人体的河流|经络|气血|肺经|大肠经|胃经|脾经|心经|小肠经|膀胱经|肾经|心包经|三焦经|胆经|肝经|督脉|任脉|营卫|虚与实|麻木与不仁|手足三阴三阳/.test(
      text,
    )
  ) {
    return "人体的河流：经络与气血";
  }
  return "未归类单集";
}
function libraryMain() {
  const kind = state.libraryKind === "article" ? "article" : "video";
  const list = jobs.filter((j) => j.kind === kind);
  if (kind !== "video" || !list.length) {
    return `<main class="library ${kind === "article" ? "library-articles" : "library-videos"}">${currentView()}<div class="library-head"><div class="segmented" role="tablist" aria-label="内容类型"><button role="tab" data-library="video" aria-selected="${kind === "video"}" class="${kind === "video" ? "active" : ""}">视频</button><button role="tab" data-library="article" aria-selected="${kind === "article"}" class="${kind === "article" ? "active" : ""}">文章</button></div><button class="primary" data-action="compose">导入新内容</button></div>${
      list.length
        ? list.map((item) => contentCard(item, [item])).join("")
        : `<p class="library-empty">${kind === "video" ? "还没有视频。" : "还没有文章。"}导入一份，或通过本地服务推送到这里。每条内容下面是各平台的同步状态。</p>`
    }${repliesSection()}</main>`;
  }

  const allGroups = groupVideoTasks(
    list,
    videoFingerprints,
    state.selectedVersions || {},
  );
  const byCollection = new Map();
  for (const group of allGroups) {
    const col = inferCollectionName(group);
    const arr = byCollection.get(col) || [];
    arr.push(group);
    byCollection.set(col, arr);
  }
  const collections = [...byCollection.entries()]
    .sort((a, b) => {
      if (a[0] === "未归类单集") return 1;
      if (b[0] === "未归类单集") return -1;
      return b[1].length - a[1].length;
    })
    .map(([name, groups]) => ({ name, groups }));

  const validNames = new Set(["__all__", ...collections.map((c) => c.name)]);
  const activeCol = validNames.has(state.selectedCollection)
    ? state.selectedCollection
    : collections[0]?.name || "__all__";
  const currentGroups =
    activeCol === "__all__"
      ? allGroups
      : byCollection.get(activeCol) || [];
  const q = String(state.collectionQuery || "").trim().toLowerCase();
  const visibleGroups = q
    ? currentGroups.filter((g) =>
        String(g[0]?.title || "").toLowerCase().includes(q),
      )
    : currentGroups;

  const rail = `<aside class="collection-rail" aria-label="合集目录"><div class="collection-rail-title">合集目录</div><button type="button" class="collection-item${activeCol === "__all__" ? " active" : ""}" data-collection="__all__"><span class="collection-name">全部视频</span><span class="collection-count">${allGroups.length}</span></button>${collections
    .map(
      (c) =>
        `<button type="button" class="collection-item${activeCol === c.name ? " active" : ""}" data-collection="${esc(c.name)}"><span class="collection-name">${esc(c.name)}</span><span class="collection-count">${c.groups.length}</span></button>`,
    )
    .join("")}</aside>`;

  const stageTitle = activeCol === "__all__" ? "全部视频" : activeCol;
  const stage = `<section class="collection-stage"><div class="collection-stage-head"><div><h2 class="collection-stage-title">${esc(stageTitle)}</h2><span class="collection-stage-sub">共 ${currentGroups.length} 集${q ? ` · 匹配 ${visibleGroups.length} 集` : ""}</span></div><input type="search" class="collection-search" data-collection-search="1" value="${esc(state.collectionQuery || "")}" placeholder="搜索本合集标题..."></div>${
    visibleGroups.length
      ? visibleGroups.map((group) => contentCard(group[0], group)).join("")
      : `<p class="library-empty">本合集下没有匹配的视频。</p>`
  }</section>`;

  return `<main class="library library-videos">${currentView()}<div class="library-head"><div class="segmented" role="tablist" aria-label="内容类型"><button role="tab" data-library="video" aria-selected="true" class="active">视频</button><button role="tab" data-library="article" aria-selected="false">文章</button></div><button class="primary" data-action="compose">导入新内容</button></div><div class="collection-layout">${rail}${stage}</div>${repliesSection()}</main>`;
}
function render() {
  if (state.screen !== "compose") {
    app.innerHTML = headerBar() + libraryMain();
    mountPreviews();
    return;
  }
  app.innerHTML =
    headerBar() +
    `<main><section class="intro"><div><div class="eyebrow">YOUR CONTENT, EVERYWHERE</div><h1>写一份，在每个平台继续打磨。</h1><p>文章与视频统一导入，自动适配到草稿。最后一点表达，留在平台里完成。</p></div><span class="local-label">${icon("shield")} 素材保存在本地</span></section>${currentView()}<nav class="steps" aria-label="发布步骤">${[1, 2, 3, 4].map((n) => `<button class="step ${state.step === n ? "active" : state.step > n ? "done" : ""}" data-step="${n}" aria-current="${state.step === n ? "step" : "false"}"><span class="step-num">${state.step > n ? "✓" : String(n).padStart(2, "0")}</span><span><span class="step-title">${stageLabel(n)}</span><span class="step-desc">${["", "文章、图片或视频", "预览与轻量调整", "保存到各平台", "打开草稿继续编辑"][n]}</span></span></button>`).join("")}</nav><div id="error">${error ? `<div role="alert" class="error">${esc(error)}</div>` : ""}</div><div class="workspace"><section class="panel"><div class="panel-head"><span class="panel-title">${icon(state.step === 1 ? "file" : state.step === 4 ? "link" : "spark")}${["", "开始准备你的内容", "为每个平台，稍作调整", "把内容送到草稿箱", "草稿就绪，接着打磨"][state.step]}</span><span class="panel-note">STEP ${String(state.step).padStart(2, "0")} / 04</span></div><div class="panel-body">${[null, importView, tailorView, pushView, resultView][state.step]()}</div><footer class="panel-footer"><span class="saved">${state.step === 1 ? "修改自动保存在当前浏览器" : state.step === 2 ? "原文保留，每个平台单独调整" : state.step === 3 ? "仅生成草稿，不公开发布" : "表达的最后一步，留给你"}</span><div style="display:flex;gap:10px">${state.step > 1 ? '<button class="quiet" data-action="back">上一步</button>' : ""}${state.step < 3 ? `<button class="primary" data-action="next">${state.step === 1 ? "选择发布平台" : "准备推送草稿"} ${icon("arrow")}</button>` : state.step === 3 ? `<button class="primary" data-action="push" ${job() || !extension ? "disabled" : ""}>${job() ? "正在处理 / 已处理" : "推送到所选草稿"} ${icon("arrow")}</button>` : '<button class="primary" data-action="new">准备下一份内容 ＋</button>'}</div></footer></section><aside><section class="panel preview-panel"><div class="panel-head"><span class="panel-title">平台预览</span><span class="panel-note">呈现效果参考</span></div><div class="panel-body"><div class="preview-switches">${Object.keys(
      PLATFORMS,
    )
      .filter((p) => PLATFORMS[p].kinds.includes(state.kind))
      .map(
        (p) =>
          `<button class="${state.previewPlatform === p ? "active" : ""}" data-preview="${p}">${PLATFORMS[p].short}</button>`,
      )
      .join(
        "",
      )}</div><div class="phone"><div class="phone-bar"><span>‹</span><strong>${PLATFORMS[state.previewPlatform]?.name || "内容预览"}</strong><span>•••</span></div><div class="phone-content" id="platform-preview"></div></div>${state.kind === "article" ? articleCopyButtons() : ""}<div class="preview-foot">最终样式以平台编辑器为准 · 原文始终保留</div></div></section><section class="ai-note"><h3>${icon("spark")} 支持本地服务与 MCP</h3><p>启动本地服务后，可通过 MCP 或 CLI 推送草稿，再把编辑入口交还给你。</p><code class="code">omnipost serve</code></section></aside></div><div id="job-history">${historyView()}</div><p class="bottom-note">一份内容，几处草稿。打开平台，再做一点自己的调整。</p></main><input hidden id="files" type="file" accept=".md,.markdown,image/*,video/*" multiple><input hidden id="folder" type="file" webkitdirectory multiple>`;
  renderPreview();
  bindFiles();
}
function importView() {
  return `<div class="segmented" role="tablist"><button role="tab" aria-selected="${state.kind === "article"}" class="${state.kind === "article" ? "active" : ""}" data-kind="article">文章 / 图文</button><button role="tab" aria-selected="${state.kind === "video"}" class="${state.kind === "video" ? "active" : ""}" data-kind="video">视频</button></div><div class="dropzone" id="dropzone" tabindex="0" role="button" aria-label="导入文章与素材"><div class="drop-icon">${icon("upload")}</div><strong>${state.assets.length || state.markdown ? "继续添加内容与素材" : "把内容放在这里"}</strong><small>${state.kind === "article" ? "Markdown 文章与配图，或直接选择所在文件夹" : "视频、封面和文案，支持 MP4 / MOV，单文件最大 1GB"}</small><div class="drop-actions"><label class="file-label" for="files">选择文件</label>${state.kind === "article" ? '<label class="file-label" for="folder">选择文件夹</label>' : ""}</div></div><label class="field-label" for="title">标题 <small>${state.title.length} 字</small></label><input class="text-input" id="title" data-field="title" value="${esc(state.title)}" placeholder="给这份内容起个标题"><label class="field-label" for="body">${state.kind === "article" ? "正文" : "简介"} <small>${state.kind === "article" ? "MARKDOWN" : "视频说明 / 标签"}</small></label><textarea id="body" data-field="${state.kind === "article" ? "markdown" : "description"}" placeholder="${state.kind === "article" ? "在这里粘贴正文，也可以导入 Markdown 文件。" : "讲讲这段视频的内容。"}">${esc(state.kind === "article" ? state.markdown : state.description)}</textarea>${state.assets.length ? `<div class="field-label">已导入素材 <small>${state.assets.length} 个</small></div><div class="assets">${state.assets.map((a) => `<div class="asset-thumb" title="${esc(a.path || a.name)}">${urls.has(a.id) && a.type.startsWith("image/") ? `<img src="${urls.get(a.id)}" alt="${esc(a.name)}">` : icon("file")}<span>${esc(a.name)}</span></div>`).join("")}</div>` : ""}<p class="tip">${icon("shield")}<span><b>配图会随正文一起处理。</b> ${state.kind === "article" ? "选择文章所在文件夹，可以保留图片的相对路径。" : "视频文件保存在本地，按平台顺序上传。"}</span></p>`;
}
function tailorView() {
  const p = state.tailorPlatform;
  const o = state.overrides[p] || {};
  return `<div class="platform-grid">${Object.entries(PLATFORMS)
    .map(([id, c]) => {
      const supported = c.kinds.includes(state.kind);
      return `<label class="platform-card ${state.platforms.includes(id) ? "selected" : ""} ${supported ? "" : "disabled"}">${badge(id)}<input type="checkbox" data-platform="${id}" ${state.platforms.includes(id) ? "checked" : ""} ${supported ? "" : "disabled"}><strong>${c.name}</strong><small>${supported ? c.caption : "支持视频内容"}</small></label>`;
    })
    .join(
      "",
    )}</div><div class="tailor-tabs">${state.platforms.map((id) => `<button class="${id === p ? "active" : ""}" data-tailor="${id}">${PLATFORMS[id].short}</button>`).join("")}</div>${state.platforms.length ? `<label class="field-label" for="platform-title">${PLATFORMS[p].short}标题 <small>不修改其他平台</small></label><input class="text-input" id="platform-title" data-override="title" value="${esc(o.title ?? state.title)}"><label class="field-label" for="platform-desc">${state.kind === "article" ? "摘要 / 简介" : "视频简介"} <small>支持单独微调</small></label><textarea style="min-height:100px" id="platform-desc" data-override="description" placeholder="可选，填入适合这个平台的说明">${esc(o.description ?? state.description)}</textarea>${p === "bilibili" || p === "youtube" ? `<label class="field-label" for="platform-tags">标签 <small>空格或逗号分隔</small></label><input class="text-input" id="platform-tags" data-override="tags" value="${esc(o.tags || "")}" placeholder="人工智能, 代理">` : ""}` : ""}<label class="check-row"><input type="checkbox" id="aiGenerated" ${state.aiGenerated ? "checked" : ""}>内容包含 AI 生成部分（向支持的平台传递声明）</label><div class="info">接下来会上传到各平台草稿。你可以在平台里调整封面、文字、标签和排版，再自行发布。</div>`;
}
const labels = {
  absent: "未同步",
  ready: "素材已接收，待填充",
  queued: "等待推送",
  opening: "打开平台",
  uploading: "上传素材",
  filling: "填写内容",
  saving: "保存中",
  draft_ready: "草稿已保存",
  submitting: "提交定时中",
  schedule_ready: "定时已写入",
  scheduled: "定时已提交",
  schedule_unconfirmed: "待核对提交结果",
  needs_attention: "需要处理",
  failed: "未完成",
};
function cards() {
  const j = job();
  const results = j?.results || initialResults({ platforms: state.platforms });
  return `<div class="job-list">${state.platforms
    .map((p) => {
      const r = results[p] || { state: "queued", message: "等待推送" };
      const done = r.state === "draft_ready";
      const attention = ["needs_attention", "failed"].includes(r.state);
      return `<section class="job-card"><div class="job-top"><span class="job-platform">${badge(p)} ${PLATFORMS[p].name}</span><span class="pill ${done ? "success" : attention ? "warn" : ""}">${labels[r.state] || r.state}</span></div><p class="job-message">${esc(shownMessage(r.message) || "等待推送")}${r.evidence ? "<br>" + esc(r.evidence) : ""}${r.warnings?.length ? "<br>" + r.warnings.map(esc).join("<br>") : ""}</p>${j ? `<div class="job-actions">${r.tabId || r.draftUrl || r.editorUrl ? `<button class="quiet" data-open="${p}">${done ? "打开草稿，继续编辑" : "打开平台处理"} ↗</button>` : ""}${retryable(r) ? `<button class="quiet" data-retry="${p}">仅重试此平台</button>` : ""}</div>` : ""}</section>`;
    })
    .join("")}</div>`;
}
function pushView() {
  const j = job();
  const done = j
    ? Object.values(j.results).filter((r) => TERMINAL.has(r.state)).length
    : 0;
  return `<div class="info">${extension ? "准备好后，一次推送所选平台。每个平台单独保存，成功的草稿不会重复创建。" : "当前是界面预览。加载 Chrome 扩展后，即可推送真实草稿。"}</div><div class="progress-track"><div class="progress-fill" style="width:${state.platforms.length ? (done / state.platforms.length) * 100 : 0}%"></div></div><p class="saved" style="margin-bottom:20px">${j ? done + " / " + state.platforms.length + " 个平台已处理" : "尚未发起推送"}</p>${cards()}${j && done === state.platforms.length ? '<button class="primary" style="margin-top:22px" data-step="4">查看草稿与编辑入口 →</button>' : ""}`;
}
function resultView() {
  const count = Object.values(job()?.results || {}).filter(
    (r) => r.state === "draft_ready",
  ).length;
  return `<div class="completion"><div class="big-success">${count ? "✓" : "…"}</div><h2>${count ? count + " 份草稿，等待你的最后一点调整" : "还没有生成草稿"}</h2><p>${count ? "在各个平台里，保留最适合那里的表达。" : "完成前三步后，草稿的编辑入口会出现在这里。"}</p></div>${cards()}`;
}
function repliesSection() {
  if (!X_REPLY_ENABLED) return "";
  const replies = jobs.filter((j) => j.kind === "x_reply");
  if (!replies.length) return "";
  return `<section class="history-list" aria-label="X 回复待审阅"><p class="saved">X 回复待审阅</p>${replies
    .map(
      (j) => `
        <details class="job-card">
          <summary>${esc(j.title)} · ${new Date(j.createdAt).toLocaleString("zh-CN")}</summary>
          <p class="job-message" style="white-space:pre-wrap">${esc(j.description)}</p>
          <div class="job-actions">
            <button class="quiet" data-copy-reply="${esc(j.id)}">复制回复</button>
            <a href="${esc(j.targetUrl)}" target="_blank" rel="noopener noreferrer">打开 X 原帖 ↗</a>
          </div>
          <p class="saved" role="status"></p>
        </details>`,
    )
    .join("")}</section>`;
}
function historyView() {
  const review = repliesSection();
  const list = jobs
    .filter((j) => j.kind !== "x_reply" && j.id !== state.jobId)
    .slice(0, 4);
  return (
    review +
    (list.length
      ? `<section class="history-list"><p class="saved">最近的草稿任务</p>${list.map((j) => `<div class="history-item"><span>${esc(j.title)} · ${new Date(j.createdAt).toLocaleString("zh-CN")}</span><button class="quiet" data-history="${j.id}">查看草稿 ↗</button></div>`).join("")}</section>`
      : "")
  );
}

function renderPreview() {
  const el = document.querySelector("#platform-preview");
  if (!el) return;
  const p = state.previewPlatform;
  const title = state.overrides[p]?.title ?? state.title;
  try {
    if (state.kind === "article" && state.markdown) {
      const out = renderArticle(state.markdown, state.assets);
      el.innerHTML = out[p] || out.wechat;
      for (let n = 0; n < out.media.length; n++) {
        const marker = [...el.querySelectorAll("span")].find(
          (e) => e.textContent === "【待插入配图 " + (n + 1) + "】",
        );
        if (marker) {
          const image = document.createElement("img");
          image.setAttribute("data-asset-id", out.media[n].id);
          image.alt = out.media[n].alt;
          marker.replaceWith(image);
        }
      }
      const h = el.querySelector('[data-md-h="1"]');
      if (h) h.textContent = title || extractTitle(state.markdown);
      else if (title) {
        const t = document.createElement("h1");
        t.textContent = title;
        el.prepend(t);
      }
      el.querySelectorAll("img[data-asset-id]").forEach((img) => {
        const url = urls.get(img.dataset.assetId);
        if (url) img.src = url;
        else img.remove();
      });
    } else if (state.kind === "video" && hasSource()) {
      el.replaceChildren();
      const video = state.assets.find((a) => a.role === "video");
      const cover = state.assets.find(
        (a) => a.role?.startsWith("cover") && urls.has(a.id),
      );
      if (video && urls.has(video.id)) {
        const player = document.createElement("video");
        player.src = urls.get(video.id);
        player.controls = true;
        player.muted = true;
        player.preload = "metadata";
        if (cover) player.poster = urls.get(cover.id);
        el.append(player);
      } else if (cover) {
        const img = document.createElement("img");
        img.src = urls.get(cover.id);
        el.append(img);
      } else if (video) {
        const note = document.createElement("p");
        note.textContent = previewMiss(video);
        el.append(note);
      }
      const h = document.createElement("h1");
      h.textContent = title;
      const desc = document.createElement("p");
      desc.textContent = state.overrides[p]?.description ?? state.description;
      el.append(h, desc);
    } else
      el.innerHTML =
        '<div class="preview-empty">' +
        icon("file") +
        "你的内容会出现在这里<br>先导入一篇文章或一段视频</div>";
  } catch (e) {
    el.innerHTML = '<div class="preview-empty">' + esc(e.message) + "</div>";
  }
}
function fail(e) {
  error = e.message || String(e);
  const el = document.querySelector("#error");
  if (el)
    el.innerHTML = '<div role="alert" class="error">' + esc(error) + "</div>";
}
async function chooseArticle(files) {
  return new Promise((resolve, reject) => {
    const dialog = document.createElement("dialog");
    dialog.innerHTML =
      '<h2>选择要导入的文章</h2><p>文件夹中有多篇文章，请选择这次要推送的一篇。</p><form method="dialog"><select class="text-input" name="article">' +
      files
        .map(
          (f, i) =>
            '<option value="' +
            i +
            '">' +
            esc(f.webkitRelativePath || f.name) +
            "</option>",
        )
        .join("") +
      '</select><footer><button class="quiet" value="cancel">取消</button><button class="primary" value="choose">导入选中文章</button></footer></form>';
    document.body.append(dialog);
    dialog.addEventListener(
      "close",
      () => {
        const selected = files[Number(dialog.querySelector("select").value)];
        dialog.returnValue === "choose"
          ? resolve(selected)
          : reject(new Error("已取消导入"));
        dialog.remove();
      },
      { once: true },
    );
    dialog.showModal();
  });
}
async function hashVideo(file) {
  const hash = sha256.create();
  const reader = file.stream().getReader();
  try {
    for (
      let chunk = await reader.read();
      !chunk.done;
      chunk = await reader.read()
    )
      hash.update(chunk.value);
    return bytesToHex(hash.digest());
  } finally {
    reader.releaseLock();
  }
}
async function importFiles(files) {
  error = "";
  try {
    const list = [...files];
    const articles = list.filter((f) => /\.m(arkdown|d)$/i.test(f.name));
    const md =
      articles.length > 1 ? await chooseArticle(articles) : articles[0];
    let root = "";
    if (md) {
      if (md.size > 2 * 1024 ** 2) throw new Error("文章文件超过2MB");
      state.assets = [];
      state.markdown = await md.text();
      state.title = extractTitle(state.markdown) || state.title;
      state.kind = "article";
      root = (md.webkitRelativePath || "").split("/").slice(0, -1).join("/");
    }
    if (!md && list.some((f) => f.type.startsWith("video/")))
      state.kind = "video";
    const wanted = md ? imagePaths(state.markdown) : null;
    for (const f of list.filter((f) =>
      md
        ? f.type.startsWith("image/") &&
          wanted.some((p) => p.split("/").pop() === f.name)
        : /^(image|video)\//.test(f.type),
    )) {
      if (f.size > 1024 ** 3) throw new Error(f.name + "超过1GB");
      const relative = f.webkitRelativePath || f.name;
      const path =
        root && relative.startsWith(root + "/")
          ? relative.slice(root.length + 1)
          : relative;
      const role = f.type.startsWith("video/")
        ? "video"
        : state.kind === "video"
          ? "cover"
          : "image";
      if (role === "video") {
        state.kind = "video";
        state.platforms = platformsFor("video");
      }
      const previous = state.assets.find((a) => a.path === path);
      const fingerprint = role === "video" ? await hashVideo(f) : null;
      const reusable =
        previous && (!fingerprint || previous.sha256 === fingerprint);
      const id = reusable ? previous.id : crypto.randomUUID();
      const a = {
        id,
        name: f.name,
        path,
        size: f.size,
        type: f.type,
        role,
        ...(fingerprint ? { sha256: fingerprint } : {}),
      };
      await put("assets", f, id);
      state.assets = state.assets.filter((a) => a.id !== previous?.id);
      if (role === "video")
        state.assets = state.assets.filter((a) => a.role !== "video");
      state.assets.push(a);
      if (urls.has(id)) URL.revokeObjectURL(urls.get(id));
      urls.set(id, URL.createObjectURL(f));
    }
    if (md)
      state.platforms = state.platforms.filter((p) =>
        PLATFORMS[p].kinds.includes(state.kind),
      );
    if (!state.platforms.length) state.platforms = platformsFor(state.kind);
    state.previewPlatform = state.platforms[0];
    state.tailorPlatform = state.platforms[0];
    state.jobId = null;
    persist();
    render();
  } catch (e) {
    fail(e);
  }
}
function bindFiles() {
  document.querySelector("#files").onchange = (e) =>
    importFiles(e.target.files);
  document.querySelector("#folder").onchange = (e) =>
    importFiles(e.target.files);
  const drop = document.querySelector("#dropzone");
  if (drop) {
    drop.onclick = (e) => {
      if (!e.target.closest("label")) document.querySelector("#files").click();
    };
    drop.ondragover = (e) => {
      e.preventDefault();
      drop.classList.add("drag");
    };
    drop.ondragleave = () => drop.classList.remove("drag");
    drop.ondrop = (e) => {
      e.preventDefault();
      importFiles(e.dataTransfer.files);
    };
    drop.onkeydown = (e) => {
      if (e.key === "Enter") document.querySelector("#files").click();
    };
  }
}
app.addEventListener("input", (e) => {
  if (e.target.dataset.collectionSearch) {
    state.collectionQuery = e.target.value;
    const pos = e.target.selectionStart;
    render();
    const nextInput = document.querySelector("[data-collection-search]");
    if (nextInput) {
      nextInput.focus();
      if (pos != null) nextInput.setSelectionRange(pos, pos);
    }
    return;
  }
  if (e.target.dataset.field) {
    state[e.target.dataset.field] = e.target.value;
    state.jobId = null;
    persist();
    renderPreview();
  }
  if (e.target.dataset.override) {
    const id = state.tailorPlatform;
    state.overrides[id] ??= {};
    state.overrides[id][e.target.dataset.override] = e.target.value;
    state.jobId = null;
    persist();
    renderPreview();
  }
});
app.addEventListener("change", (e) => {
  const id = e.target.dataset.platform;
  if (id) {
    if (e.target.checked) state.platforms.push(id);
    else state.platforms = state.platforms.filter((p) => p !== id);
    state.platforms = [...new Set(state.platforms)];
    if (!state.platforms.includes(state.tailorPlatform))
      state.tailorPlatform = state.platforms[0];
    state.jobId = null;
    persist();
    render();
  }
  if (e.target.id === "aiGenerated") {
    state.aiGenerated = e.target.checked;
    persist();
  }
});
app.addEventListener("click", async (e) => {
  const b = e.target.closest("button,[data-kind]");
  if (!b) return;
  try {
    error = "";
    if (b.dataset.copyArticle) {
      const item =
        b.dataset.copyArticle === "current"
          ? state
          : jobs.find((j) => j.id === b.dataset.copyArticle);
      if (!item || item.kind !== "article") throw new Error("文章不存在");
      const status = b
        .closest(".article-copy")
        .querySelector('[role="status"]');
      b.disabled = true;
      status.textContent = "正在准备复制…";
      try {
        if (b.dataset.copyMode === "title") {
          await copyArticleTitle(item);
          status.textContent = "已复制标题，请粘贴到公众号标题栏。";
        } else {
          const images = b.dataset.copyMode !== "no-images";
          await copyWechatArticle(item, {
            images,
            readAsset: async (asset) => {
              const local = await get("assets", asset.id);
              if (local) return local;
              const stored = jobs.find((j) => j.id === item.jobId) || item;
              const r = await send("UI_ASSET", {
                id: stored.id,
                assetId: asset.id,
              });
              return blobFromChunks(r.chunks, asset.type);
            },
          });
          status.textContent = images
            ? "已复制微信正文（保留排版），请粘贴到公众号正文并核对配图；若图片未接收，请用无图版本并上传原图。"
            : "已复制无图正文（保留排版），请粘贴后在对应段落上传配图。";
        }
      } catch (e) {
        status.textContent = e.message;
      } finally {
        b.disabled = false;
      }
      return;
    }
    if (b.dataset.delete) {
      if (b.dataset.armed !== "1") {
        b.dataset.armed = "1";
        b.textContent = "确认删除";
        return;
      }
      await send("DELETE_JOB", { id: b.dataset.delete });
      if (state.jobId === b.dataset.delete) {
        state.jobId = null;
        state.screen = "library";
        persist();
      }
      await refresh();
      return;
    }
    if (b.dataset.collection) {
      state.selectedCollection = b.dataset.collection;
      state.collectionQuery = "";
      persist();
      render();
      return;
    }
    if (b.dataset.selectVersion) {
      state.selectedVersions = {
        ...(state.selectedVersions || {}),
        [b.dataset.groupKey]: b.dataset.selectVersion,
      };
      persist();
      render();
      return;
    }
    if (b.dataset.library) {
      state.libraryKind = b.dataset.library;
      persist();
      render();
      return;
    }
    if (b.dataset.check) {
      const item = jobs.find((j) => j.id === b.dataset.check);
      if (!item) throw new Error("任务不存在");
      b.disabled = true;
      for (const platform of platformsFor(item.kind)) {
        b.textContent = "正在看" + PLATFORMS[platform].short;
        try {
          await send("CHECK_PUBLISHED", { id: item.id, platform });
        } catch (err) {
          error = err.message;
        }
      }
      await refresh();
      return;
    }
    if (b.dataset.publish) {
      await send("MARK_PUBLISHED", {
        id: b.dataset.publish,
        platform: b.dataset.platform,
        published: b.getAttribute("aria-pressed") !== "true",
      });
      await refresh();
      return;
    }
    if (b.dataset.sync) {
      const id = b.dataset.job;
      const platform = b.dataset.platform;
      if (b.dataset.sync === "goto") {
        const item = jobs.find((j) => j.id === id);
        const opened = await send("OPEN_PLATFORM", {
          platform,
          kind: item?.kind || "video",
          jobId: id,
        });
        if (opened.tabId && chrome.sidePanel?.open) {
          try {
            await chrome.sidePanel.open({ tabId: opened.tabId });
          } catch {}
        }
      } else if (b.dataset.sync === "open")
        await send("OPEN", { id, platform });
      else await send("RUN_PLATFORM", { id, platform });
      await refresh();
      return;
    }
    if (b.dataset.fillCurrent) {
      await send("FILL_CURRENT", {
        id: b.dataset.fillCurrent,
        tabId: targetTabId,
      });
      await refresh();
      return;
    }
    if (b.dataset.coverId) {
      const j = jobs.find((j) => j.id === b.dataset.coverJob);
      const a = j.assets.find((a) => a.id === b.dataset.coverId);
      const r = await send("UI_ASSET", { id: j.id, assetId: a.id });
      const blob = new Blob(
        r.chunks.map((chunk) =>
          Uint8Array.from(atob(chunk), (c) => c.charCodeAt(0)),
        ),
        { type: a.type },
      );
      const url = URL.createObjectURL(blob);
      const dialog = document.createElement("dialog");
      dialog.innerHTML = `<img src="${url}" alt="封面预览" style="max-width:70vw;max-height:70vh;display:block"><a href="${url}" download="${esc(a.name)}">下载封面</a> <button>关闭</button>`;
      document.body.append(dialog);
      dialog.querySelector("button").onclick = () => dialog.close();
      dialog.addEventListener(
        "close",
        () => {
          URL.revokeObjectURL(url);
          dialog.remove();
        },
        { once: true },
      );
      dialog.showModal();
      return;
    }
    if (b.dataset.copyReply) {
      const reply = jobs.find(
        (j) => j.kind === "x_reply" && j.id === b.dataset.copyReply,
      );
      if (!reply) throw new Error("回复任务不存在");
      await navigator.clipboard.writeText(reply.description);
      b.closest("details").querySelector('[role="status"]').textContent =
        "已复制。请在 X 核对账号与原帖后发布。";
      return;
    }
    if (b.dataset.step) {
      const n = +b.dataset.step;
      if (n > 1 && !hasSource()) throw new Error("先导入内容或填写标题与正文");
      state.step = n;
      persist();
      render();
      window.scrollTo(0, 0);
      return;
    }
    if (b.dataset.preview) {
      state.previewPlatform = b.dataset.preview;
      render();
      return;
    }
    if (b.dataset.tailor) {
      state.tailorPlatform = b.dataset.tailor;
      state.previewPlatform = b.dataset.tailor;
      render();
      return;
    }
    if (b.dataset.kind) {
      state.kind = b.dataset.kind;
      state.platforms = platformsFor(state.kind);
      state.previewPlatform = state.tailorPlatform = state.platforms[0];
      state.jobId = null;
      persist();
      render();
      return;
    }
    if (b.dataset.open) {
      await send("OPEN", { id: state.jobId, platform: b.dataset.open });
      return;
    }
    if (b.dataset.retry) {
      await send("RETRY", { id: state.jobId, platform: b.dataset.retry });
      await refresh();
      return;
    }
    if (b.dataset.history) {
      const j = jobs.find((j) => j.id === b.dataset.history);
      state = {
        ...seed,
        ...j,
        screen: "compose",
        libraryKind: j.kind === "article" ? "article" : "video",
        jobId: j.id,
        step: 2,
      };
      await hydrate();
      render();
      return;
    }
    switch (b.dataset.action) {
      case "library":
        state.screen = "library";
        persist();
        render();
        break;
      case "compose":
        state = {
          ...seed,
          screen: "compose",
          libraryKind: state.libraryKind,
          step: 1,
          assets: [],
          overrides: {},
          jobId: null,
        };
        persist();
        render();
        window.scrollTo(0, 0);
        break;
      case "next":
        if (!hasSource()) throw new Error("先导入内容或填写标题与正文");
        if (state.kind === "article")
          renderArticle(state.markdown, state.assets);
        if (!state.platforms.length) throw new Error("请选择平台");
        if (state.step === 2) validateTask({ ...state, mode: "draft" });
        state.step++;
        persist();
        render();
        window.scrollTo(0, 0);
        break;
      case "back":
        state.step = Math.max(1, state.step - 1);
        persist();
        render();
        window.scrollTo(0, 0);
        break;
      case "push": {
        const task = validateTask({
          ...state,
          id: crypto.randomUUID(),
          mode: "draft",
          prepared:
            state.kind === "article"
              ? renderArticle(state.markdown, state.assets)
              : undefined,
        });
        const r = await send("START", { task });
        state.jobId = r.id;
        persist();
        await refresh();
        break;
      }
      case "new":
        state = {
          ...seed,
          screen: "compose",
          libraryKind: state.libraryKind,
          assets: [],
          overrides: {},
          step: 1,
        };
        error = "";
        persist();
        render();
        break;
    }
  } catch (e) {
    fail(e);
  }
});
function previewMiss(asset) {
  if (asset.size > 32 * 1024 ** 2)
    return "视频超过 32MB，列表里不内嵌播放。填充发布页时仍使用原文件。";
  return "浏览器里没有这份视频。它在本地桥接的源文件中；桥接服务运行且文件未改动时，刷新后可以预览。";
}
async function blobFromChunks(chunks, type) {
  return new Blob(
    chunks.map((chunk) => Uint8Array.from(atob(chunk), (c) => c.charCodeAt(0))),
    { type },
  );
}
async function mediaUrl(job, asset) {
  if (!asset || urls.has(asset.id)) return urls.get(asset.id) || "";
  const local = await get("assets", asset.id);
  if (local) {
    const url = URL.createObjectURL(local);
    urls.set(asset.id, url);
    return url;
  }
  if (!extension || !job?.bridgeJob || asset.size > 32 * 1024 ** 2) return "";
  const r = await send("UI_ASSET", { id: job.id, assetId: asset.id });
  const url = URL.createObjectURL(await blobFromChunks(r.chunks, asset.type));
  urls.set(asset.id, url);
  return url;
}
let previewToken = 0;
async function mountArticlePreview(el, token) {
  const job = jobs.find((j) => j.id === el.dataset.articlePreview);
  if (!job) return;
  try {
    const html = job.markdown
      ? renderArticle(job.markdown, job.assets || []).wechat
      : job.prepared?.wechat;
    if (!html) throw new Error("暂无正文，请点击「查看内容」补充文章。");
    // Keep unresolved extension asset URLs out of the live DOM while loading images.
    const body = document.createElement("div");
    body.innerHTML = html;
    const images = [...body.querySelectorAll("img")].map((img) => {
      const id =
        img.getAttribute("data-asset-id") ||
        img.getAttribute("src")?.replace(/^publisher-asset:/, "");
      img.removeAttribute("src");
      return { img, asset: job.assets?.find((asset) => asset.id === id) };
    });
    const title = document.createElement("h1");
    title.textContent = job.overrides?.wechat?.title ?? job.title;
    el.replaceChildren(title, ...body.childNodes);
    for (const { img, asset } of images) {
      let url = "";
      try {
        if (asset) url = await mediaUrl(job, asset);
      } catch {}
      if (token !== previewToken) return;
      if (url) img.src = url;
      else {
        const note = document.createElement("p");
        note.className = "article-image-missing";
        note.textContent =
          "配图暂不可预览：" + (img.alt || asset?.name || "图片");
        img.replaceWith(note);
      }
    }
  } catch (error) {
    el.textContent = error.message;
  }
}
async function mountPreviews() {
  const token = ++previewToken;
  await Promise.all(
    [...document.querySelectorAll("[data-article-preview]")].map((el) =>
      mountArticlePreview(el, token),
    ),
  );
  if (!extension || token !== previewToken) return;
  for (const el of document.querySelectorAll("[data-preview-for]")) {
    if (token !== previewToken) return;
    const job = jobs.find((j) => j.id === el.dataset.previewFor);
    const video = job?.assets?.find((a) => a.role === "video");
    const cover = coverAsset(job);
    el.replaceChildren();
    if (!video && !cover) continue;
    let coverUrl = "";
    let videoUrl = "";
    let videoError = "";
    if (cover) {
      try {
        coverUrl = await mediaUrl(job, cover);
      } catch {}
    }
    if (token !== previewToken) return;
    if (video) {
      try {
        videoUrl = await mediaUrl(job, video);
      } catch (e) {
        videoError = e.message;
      }
    }
    if (token !== previewToken) return;
    if (videoUrl) {
      const player = document.createElement("video");
      player.controls = true;
      player.preload = "metadata";
      player.src = videoUrl;
      if (coverUrl) player.poster = coverUrl;
      el.append(player);
    } else if (coverUrl) {
      const img = document.createElement("img");
      img.src = coverUrl;
      img.alt = cover.name || "封面";
      el.append(img);
      if (video) {
        const note = document.createElement("p");
        note.textContent = videoError || previewMiss(video);
        el.append(note);
      }
    } else if (video) {
      const note = document.createElement("p");
      note.textContent = videoError || previewMiss(video);
      el.append(note);
    }
  }
}
async function hydrate() {
  const job =
    jobs.find((j) => j.id === state.jobId) || (state.bridgeJob ? state : null);
  for (const a of state.assets) {
    if (urls.has(a.id)) continue;
    try {
      await mediaUrl(job, a);
    } catch {}
  }
}
function refreshVideoFingerprints() {
  if (!bridge.connected) {
    fingerprintRequestKey = "";
    return;
  }
  const missing = jobs.flatMap((job) => {
    const video =
      job.bridgeJob &&
      job.kind === "video" &&
      job.assets?.find((asset) => asset.role === "video");
    if (!video || validSha256(video.sha256)) return [];
    const key = videoFingerprintKey(job, video);
    return videoFingerprints.has(key) ? [] : [key];
  });
  const key = missing.join("\n");
  if (!key || key === fingerprintRequestKey) return;
  fingerprintRequestKey = key;
  const requested = new Set(missing);
  send("VIDEO_FINGERPRINTS")
    .then((result) => {
      let changed = false;
      for (const [jobId, assetId, sha] of result.fingerprints || []) {
        const name = videoFingerprintKey({ id: jobId }, { id: assetId });
        if (!requested.has(name) || !validSha256(sha)) continue;
        videoFingerprints.set(name, sha);
        changed = true;
      }
      if (
        changed &&
        state.screen === "library" &&
        state.libraryKind === "video"
      )
        render();
    })
    // Older bridges and unavailable legacy source files keep their separate cards.
    .catch(() => {});
}
async function refresh() {
  if (!extension) return;
  try {
    const r = await send("STATE");
    if (targetTabId && !currentTarget)
      currentTarget = (await send("TARGET", { tabId: targetTabId })).target;
    const previousJobIds = jobs.map((j) => j.id).join("\n");
    jobs = r.jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    bridge = r.bridge;
    refreshVideoFingerprints();
    const previousStep = state.step;
    if (
      state.jobId &&
      state.step === 3 &&
      job() &&
      Object.values(job().results).every((r) => TERMINAL.has(r.state))
    )
      state.step = 4;
    if (
      state.screen !== "compose" ||
      currentTarget ||
      [3, 4].includes(state.step) ||
      previousStep !== state.step
    )
      render();
    else {
      if (previousJobIds !== jobs.map((j) => j.id).join("\n")) {
        app.querySelector("#job-history").innerHTML = historyView();
      }
      const label = app.querySelector(".connection");
      if (label) label.innerHTML = connectionMarkup();
    }
  } catch (e) {
    fail(e);
  }
}
async function init() {
  try {
    const saved = extension
      ? (await chrome.storage.local.get("workbench")).workbench
      : JSON.parse(localStorage.getItem("publisher-preview") || "null");
    if (saved) {
      state = { ...seed, ...saved };
      if (saved.screen == null && saved.step) state.screen = "compose";
    }
    await hydrate();
  } catch {}
  if (new URLSearchParams(location.search).has("demo")) {
    state = {
      ...seed,
      title: "一座城市，从代码到画面",
      markdown:
        "# 一座城市，从代码到画面\n\n把城市的建筑与水系放进 Three.js，再让镜头沿着时间轴移动。一份代码，慢慢长成一段视频。\n\n![城市画面](sample.svg)\n\n*示例配图 · 用代码描绘城市*\n\n## 从十几秒的样片开始\n\n先确定画面与节奏，再把故事讲完整。导入原文后，你可以在不同平台继续调整。",
      assets: [
        {
          id: "sample",
          name: "sample.svg",
          path: "sample.svg",
          type: "image/svg+xml",
          size: 0,
          role: "image",
        },
      ],
      overrides: {},
      step: 1,
    };
    urls.set("sample", new URL("sample.svg", location.href).href);
  }
  render();
  await refresh();
  if (extension) {
    chrome.storage.onChanged.addListener((c) => {
      if (c["publisher.lastUpdate"]) refresh();
    });
    if (typeof setInterval === "function")
      setInterval(() => {
        if (bridge.connected) return;
        send("ENSURE_BRIDGE")
          .then((r) => {
            if (!r?.bridge) return;
            const changed = r.bridge.connected !== bridge.connected;
            bridge = r.bridge;
            if (!changed) return;
            const label = document.querySelector(".connection");
            if (label) label.innerHTML = connectionMarkup();
            refreshVideoFingerprints();
          })
          .catch(() => {});
      }, 3000);
  }
}
init();
