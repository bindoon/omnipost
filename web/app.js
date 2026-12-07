const app = document.querySelector("#app");

const PLATFORM_LIST = [
  { id: "xiaohongshu", label: "小红书", kinds: "视频 / 图文" },
  { id: "douyin", label: "抖音", kinds: "视频" },
  { id: "channels", label: "视频号", kinds: "视频" },
  { id: "bilibili", label: "B 站", kinds: "视频" },
  { id: "youtube", label: "YouTube", kinds: "视频" },
  { id: "wechat", label: "公众号", kinds: "文章" },
  { id: "x", label: "X", kinds: "视频 / 图文" },
  { id: "tiktok", label: "TikTok", kinds: "视频" },
  { id: "instagram", label: "Instagram", kinds: "视频" },
];

const VIDEO_PLATFORM_LIST = PLATFORM_LIST.filter((p) => p.id !== "wechat");

const ASSET_KIND_LABELS = {
  model_3d: "3D 模型",
  sfx: "音效",
  intro: "固定片头",
  outro: "固定片尾",
  voice: "音色参考",
  reference_video: "参考样片",
  image: "图片素材",
  other: "其他",
};

const DOC_CATEGORY_LABELS = {
  guide: "写作规范",
  reference: "背景资料",
  checklist: "审核清单",
  other: "其他文档",
};

const EPISODE_STATUS_LABELS = {
  scripting: "写稿中",
  producing: "制作中",
  ready: "待发布",
  published: "已发布",
};

const VALID_EPISODE_TABS = new Set(["videos", "script", "storyboard", "publish"]);
const VALID_PERSONA_TABS = new Set(["soul", "docs", "channels", "brandkit", "mcp"]);

const ICONS = {
  projects: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></svg>`,
  queue: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>`,
  back: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>`,
  soundOn: `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/></svg>`,
  soundOff: `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>`,
};

const state = {
  tab: "projects", // projects | queue | persona
  prevTab: "projects",
  projectMode: "episodes", // episodes | playbook
  personaTab: "soul", // soul | docs | channels | brandkit | mcp
  activeDocId: null,
  showNewDoc: false,
  health: null,
  activePersonaId: "default",
  personaDetail: null,
  projects: [],
  activeProjectId: null,
  projectDetail: null,
  activeEpisodeId: null,
  episodeDetail: null,
  episodeTab: "videos", // videos | script | storyboard | publish
  storyboardView: "preview", // preview | edit
  selectedScriptVersionId: null,
  selectedStoryboardVersionId: null,
  episodeQuery: "",
  videoAspect: "portrait",
  showNewProject: false,
  showNewEpisode: false,
  uploading: false,
  jobs: [],
  notice: null,
};

let syncingHash = false;

function esc(s = "") {
  return String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + " MB";
  if (bytes >= 1024) return Math.round(bytes / 1024) + " KB";
  return bytes + " B";
}

// ==================== Browser History Router ====================

function parseLocationRoute() {
  // Gracefully support legacy #/... links and convert them to clean paths
  const rawPath =
    location.pathname === "/" && location.hash.startsWith("#/")
      ? location.hash.slice(1)
      : location.pathname;
  const clean = String(rawPath || "").replace(/^\/+|\/+$/g, "").trim();
  if (!clean) return { tab: "projects" };
  const parts = clean.split("/").map((p) => decodeURIComponent(p));
  if (parts[0] === "queue") {
    return { tab: "queue" };
  }
  if (parts[0] === "persona") {
    const pTab = VALID_PERSONA_TABS.has(parts[1]) ? parts[1] : "soul";
    const docSlug = pTab === "docs" && parts[2] ? parts[2] : null;
    return { tab: "persona", personaTab: pTab, docSlug };
  }
  if (parts[0] === "projects") {
    const projectSlug = parts[1] || null;
    if (parts[2] === "playbook") {
      return { tab: "projects", projectSlug, projectMode: "playbook" };
    }
    if (parts[2] === "episodes") {
      const epNo = parts[3] ? Number(parts[3]) : null;
      const epTab = VALID_EPISODE_TABS.has(parts[4]) ? parts[4] : "videos";
      return {
        tab: "projects",
        projectSlug,
        projectMode: "episodes",
        episodeNo: Number.isInteger(epNo) && epNo > 0 ? epNo : null,
        episodeTab: epTab,
      };
    }
    return { tab: "projects", projectSlug, projectMode: "episodes" };
  }
  return { tab: "projects" };
}

function buildCurrentPath() {
  if (state.tab === "queue") return "/queue";
  if (state.tab === "persona") {
    if (state.personaTab === "docs") {
      const doc = (state.personaDetail?.docs || []).find(
        (d) => d.id === state.activeDocId,
      );
      if (doc?.slug) {
        return `/persona/docs/${encodeURIComponent(doc.slug)}`;
      }
    }
    return `/persona/${encodeURIComponent(state.personaTab || "soul")}`;
  }
  const proj =
    state.projectDetail ||
    state.projects.find((p) => p.id === state.activeProjectId);
  if (!proj) return "/projects";
  const slug = encodeURIComponent(proj.slug || proj.id);
  if (state.projectMode === "playbook") {
    return `/projects/${slug}/playbook`;
  }
  const ep =
    state.episodeDetail ||
    (proj.episodes || []).find((e) => e.id === state.activeEpisodeId);
  if (ep) {
    const epNo = String(ep.episodeNo).padStart(2, "0");
    return `/projects/${slug}/episodes/${epNo}/${encodeURIComponent(state.episodeTab || "videos")}`;
  }
  return `/projects/${slug}`;
}

function syncHash(replace = false) {
  const next = buildCurrentPath();
  if (location.pathname === next && !location.hash) return;
  if (replace) {
    history.replaceState(null, "", next);
  } else {
    history.pushState(null, "", next);
  }
}

async function applyLocationRoute() {
  const route = parseLocationRoute();
  state.tab = route.tab || "projects";
  if (route.tab === "persona") {
    state.personaTab = route.personaTab || "soul";
    if (route.docSlug && state.personaDetail?.docs?.length) {
      const matchedDoc = state.personaDetail.docs.find(
        (d) => d.slug === route.docSlug || d.id === route.docSlug,
      );
      if (matchedDoc) state.activeDocId = matchedDoc.id;
    }
    render();
    syncHash(true);
    return;
  }
  if (route.tab === "queue") {
    render();
    syncHash(true);
    return;
  }
  state.projectMode = route.projectMode || "episodes";
  if (route.episodeTab) state.episodeTab = route.episodeTab;
  if (route.projectSlug && state.projects.length) {
    const matchedProj = state.projects.find(
      (p) => p.slug === route.projectSlug || p.id === route.projectSlug,
    );
    if (matchedProj && matchedProj.id !== state.activeProjectId) {
      state.activeProjectId = matchedProj.id;
      state.activeEpisodeId = null;
      await loadActiveProject();
    }
  }
  if (route.episodeNo && state.projectDetail?.episodes?.length) {
    const matchedEp = state.projectDetail.episodes.find(
      (e) => e.episodeNo === route.episodeNo,
    );
    if (matchedEp && matchedEp.id !== state.activeEpisodeId) {
      state.activeEpisodeId = matchedEp.id;
      await loadActiveEpisode();
    }
  }
  render();
  syncHash(true);
}

window.addEventListener("popstate", () => {
  applyLocationRoute().catch((err) => setNotice("err", err.message));
});

// ==================== Markdown & API Helpers ====================

function renderSimpleMarkdown(md = "") {
  const lines = String(md).replace(/\r\n/g, "\n").split("\n");
  const html = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (
      line.trim().startsWith("|") &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      const parseCells = (row) =>
        row
          .trim()
          .replace(/^\||\|$/g, "")
          .split("|")
          .map((c) => esc(c.trim()));
      const headers = parseCells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        rows.push(parseCells(lines[i]));
        i++;
      }
      html.push(
        `<table><thead><tr>${headers.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`)
          .join("")}</tbody></table>`,
      );
      continue;
    }
    if (line.startsWith("### ")) {
      html.push(`<h3>${esc(line.slice(4))}</h3>`);
      i++;
      continue;
    }
    if (line.startsWith("## ")) {
      html.push(`<h2>${esc(line.slice(3))}</h2>`);
      i++;
      continue;
    }
    if (line.startsWith("# ")) {
      html.push(`<h2>${esc(line.slice(2))}</h2>`);
      i++;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(`<li>${esc(lines[i].replace(/^\s*[-*]\s+/, ""))}</li>`);
        i++;
      }
      html.push(`<ul>${items.join("")}</ul>`);
      continue;
    }
    html.push(`<p>${esc(line)}</p>`);
    i++;
  }
  return html.join("\n") || `<p class="muted">暂无内容</p>`;
}

function setNotice(type, text) {
  state.notice = { type, text };
  render();
}

async function api(path, method = "GET", body) {
  const res = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "请求失败");
  return data;
}

async function uploadFileToOss(file, params = {}) {
  const qs = new URLSearchParams(params).toString();
  const res = await fetch(`/api/upload?${qs}`, {
    method: "POST",
    headers: {
      "Content-Type": file.type || "application/octet-stream",
      "X-File-Name": encodeURIComponent(file.name),
    },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "上传到 OSS 失败");
  return data;
}

async function loadAll(fromRoute = false) {
  const route = fromRoute ? parseLocationRoute() : null;
  const [health, personaDetail, jobsData] = await Promise.all([
    api("/health"),
    api("/api/personas/" + encodeURIComponent(state.activePersonaId)),
    api("/jobs"),
  ]);
  state.health = health;
  state.personaDetail = personaDetail;
  const docs = personaDetail.docs || [];
  if (route?.docSlug) {
    const foundDoc = docs.find(
      (d) => d.slug === route.docSlug || d.id === route.docSlug,
    );
    if (foundDoc) state.activeDocId = foundDoc.id;
  }
  if (!state.activeDocId || !docs.some((d) => d.id === state.activeDocId)) {
    state.activeDocId = docs[0]?.id || null;
  }
  state.jobs = (jobsData.jobs || []).sort((a, b) =>
    String(b.createdAt || "").localeCompare(String(a.createdAt || "")),
  );
  const projectList = await api(
    "/api/projects?personaId=" + encodeURIComponent(state.activePersonaId),
  );
  state.projects = projectList.projects || [];

  if (route) {
    state.tab = route.tab || "projects";
    if (route.personaTab) state.personaTab = route.personaTab;
    if (route.projectMode) state.projectMode = route.projectMode;
    if (route.episodeTab) state.episodeTab = route.episodeTab;
    if (route.projectSlug) {
      const matched = state.projects.find(
        (p) => p.slug === route.projectSlug || p.id === route.projectSlug,
      );
      if (matched) state.activeProjectId = matched.id;
    }
  }

  if (
    !state.activeProjectId ||
    !state.projects.some((p) => p.id === state.activeProjectId)
  ) {
    state.activeProjectId = state.projects[0]?.id || null;
  }
  await loadActiveProject(route?.episodeNo || null);
  render();
  syncHash(true);
}

async function loadActiveProject(preferredEpisodeNo = null) {
  if (!state.activeProjectId) {
    state.projectDetail = null;
    state.activeEpisodeId = null;
    state.episodeDetail = null;
    return;
  }
  state.projectDetail = await api(
    "/api/projects/" + encodeURIComponent(state.activeProjectId),
  );
  const eps = state.projectDetail.episodes || [];
  if (preferredEpisodeNo) {
    const matched = eps.find((e) => e.episodeNo === preferredEpisodeNo);
    if (matched) state.activeEpisodeId = matched.id;
  }
  if (!state.activeEpisodeId || !eps.some((e) => e.id === state.activeEpisodeId)) {
    state.activeEpisodeId = eps[0]?.id || null;
  }
  if (state.projectDetail.slug === "diamond-sutra") {
    state.videoAspect = "landscape";
  }
  await loadActiveEpisode();
}

async function loadActiveEpisode() {
  if (!state.activeEpisodeId) {
    state.episodeDetail = null;
    state.selectedScriptVersionId = null;
    state.selectedStoryboardVersionId = null;
    return;
  }
  state.episodeDetail = await api(
    "/api/episodes/" + encodeURIComponent(state.activeEpisodeId),
  );
  state.selectedScriptVersionId =
    state.episodeDetail.activeScriptVersionId ||
    state.episodeDetail.scriptVersions[0]?.id ||
    null;
  state.selectedStoryboardVersionId =
    state.episodeDetail.activeStoryboardVersionId ||
    state.episodeDetail.storyboardVersions?.[0]?.id ||
    null;
}

// ==================== Layout Renderers ====================

function renderSider() {
  const connected = Boolean(state.health?.connected);
  const dbLabel =
    state.health?.dbDriver === "postgres" ? "PostgreSQL" : "SQLite";
  const ossLabel = state.health?.ossEnabled
    ? `OSS · ${state.health.ossBucket || "taxin"}`
    : "本地存储";
  return `
    <aside class="sider">
      <div class="sider-logo">
        <span class="sider-mark">O</span>
        <div class="sider-brand-text">
          <div class="sider-brand-title">Omnipost</div>
          <div class="sider-brand-sub">Creator Studio</div>
        </div>
      </div>

      <nav class="sider-nav">
        <button class="sider-item ${state.tab === "projects" ? "active" : ""}" data-nav="projects">
          ${ICONS.projects}
          <span>项目与分集</span>
        </button>
        <button class="sider-item ${state.tab === "queue" ? "active" : ""}" data-nav="queue">
          ${ICONS.queue}
          <span>发布队列</span>
          ${state.jobs.length ? `<span class="sider-count">${state.jobs.length}</span>` : ""}
        </button>
      </nav>

      <div class="sider-section">
        <div class="sider-section-head">
          <span>系列项目</span>
          <button type="button" data-toggle-new-project>+ 新建</button>
        </div>

        ${
          state.showNewProject
            ? `
          <form id="new-project-form" class="inline-form">
            <div class="field" style="margin-bottom:8px">
              <input name="title" placeholder="项目名，如：人体的河流" required />
            </div>
            <div class="field" style="margin-bottom:8px">
              <input name="slug" placeholder="英文标识（可选）" />
            </div>
            <button type="submit" class="primary sm" style="width:100%">创建项目</button>
          </form>
        `
            : ""
        }

        <div class="sider-projects">
          ${
            state.projects.length
              ? state.projects
                  .map(
                    (p) => `
              <button class="sider-proj-btn ${state.tab === "projects" && p.id === state.activeProjectId ? "active" : ""}" data-select-project="${esc(p.id)}">
                <span class="sider-proj-title">${esc(p.title)}</span>
                <span class="sider-proj-meta">${p.episodeCount} 集 · ${p.videoVersionCount} 版视频</span>
              </button>
            `,
                  )
                  .join("")
              : `<div class="muted" style="padding:8px">暂无项目</div>`
          }
        </div>
      </div>

      <div class="sider-footer">
        <div class="sider-status" title="Chrome 扩展执行器在线状态">
          <i class="dot ${connected ? "online" : ""}"></i>
          <span>${connected ? "浏览器扩展在线" : "浏览器扩展未连接"}</span>
        </div>
        <div class="sider-status" style="font-size:11px;padding-top:0;color:var(--text-tertiary)">
          <span>${esc(dbLabel)} · ${esc(ossLabel)}</span>
        </div>
      </div>
    </aside>
  `;
}

function renderTopRightPersonaPill() {
  const personaName = state.personaDetail?.name || "默认人设";
  const isPersonaActive = state.tab === "persona";
  return `
    <button
      type="button"
      class="persona-pill ${isPersonaActive ? "active" : ""}"
      data-open-persona
      title="全局人设设置（Soul、写作规范、多渠道发布配置、Brand Kit）"
    >
      <span class="persona-pill-avatar">${esc(personaName.slice(0, 1))}</span>
      <span>${esc(personaName)}</span>
      <span class="persona-pill-tag">人设设置</span>
    </button>
  `;
}

function renderMainHeader() {
  if (state.tab === "persona") {
    return `
      <header class="main-header">
        <div class="header-title-wrap">
          <button type="button" class="ghost sm" data-exit-persona>${ICONS.back} 返回</button>
          <h1 class="header-title">人设设置</h1>
          <span class="header-sub">${esc(state.personaDetail?.name || "")} · 全局品味、规范文档与多渠道配置</span>
        </div>
        <div class="header-actions">
          ${renderTopRightPersonaPill()}
        </div>
      </header>
    `;
  }
  if (state.tab === "queue") {
    return `
      <header class="main-header">
        <div class="header-title-wrap">
          <h1 class="header-title">发布与定时队列</h1>
          <span class="header-sub">共 ${state.jobs.length} 条任务</span>
        </div>
        <div class="header-actions">
          <button class="sm" data-refresh>刷新状态</button>
          ${renderTopRightPersonaPill()}
        </div>
      </header>
    `;
  }
  const proj = state.projectDetail;
  const ep = state.episodeDetail;
  return `
    <header class="main-header">
      <div class="header-title-wrap">
        <h1 class="header-title">${esc(proj ? proj.title : "项目与分集")}</h1>
        ${
          proj
            ? `
          <div class="segmented" style="margin-left:8px">
            <button type="button" class="${state.projectMode === "episodes" ? "active" : ""}" data-project-mode="episodes">分集工作台</button>
            <button type="button" class="${state.projectMode === "playbook" ? "active" : ""}" data-project-mode="playbook">系列 Playbook 与资产 (${proj.assets?.length || 0})</button>
          </div>
        `
            : ""
        }
      </div>
      <div class="header-actions">
        ${
          proj && ep && state.projectMode === "episodes"
            ? `<button class="sm" data-set-template-episode="${esc(ep.id)}">${proj.templateEpisodeId === ep.id ? "★ 标杆样片" : "设为标杆样片"}</button>`
            : ""
        }
        ${renderTopRightPersonaPill()}
      </div>
    </header>
  `;
}

// ==================== Persona Views ====================

function renderPersonaView() {
  const p = state.personaDetail;
  if (!p) {
    return `<div class="main-scroll"><div class="muted">正在加载人设...</div></div>`;
  }
  const docsCount = (p.docs || []).length;
  const assetsCount = (p.assets || []).length;
  const enabledChannelsCount = (p.publishConfig?.defaultPlatforms || []).length;

  return `
    <div class="persona-settings-shell">
      <div class="persona-tabs-bar">
        <div class="tabs">
          <button class="${state.personaTab === "soul" ? "active" : ""}" data-persona-tab="soul">基础与灵魂 (Soul)</button>
          <button class="${state.personaTab === "docs" ? "active" : ""}" data-persona-tab="docs">规范与资料文档 (${docsCount})</button>
          <button class="${state.personaTab === "channels" ? "active" : ""}" data-persona-tab="channels">多渠道发布配置 (${enabledChannelsCount})</button>
          <button class="${state.personaTab === "brandkit" ? "active" : ""}" data-persona-tab="brandkit">Brand Kit 资产 (${assetsCount})</button>
          <button class="${state.personaTab === "mcp" ? "active" : ""}" data-persona-tab="mcp">MCP 接入</button>
        </div>
      </div>

      <div class="main-scroll">
        ${
          state.personaTab === "soul"
            ? renderPersonaSoulTab(p)
            : state.personaTab === "docs"
              ? renderPersonaDocsTab(p)
              : state.personaTab === "channels"
                ? renderPersonaChannelsTab(p)
                : state.personaTab === "brandkit"
                  ? renderPersonaBrandKitTab(p)
                  : renderPersonaMcpTab()
        }
      </div>
    </div>
  `;
}

function renderPersonaSoulTab(p) {
  return `
    <div class="section-block">
      <div class="card">
        <div class="card-head">
          <div>
            <h2>基础信息与灵魂（Soul）</h2>
            <div class="muted">所有人设下的系列项目（如人体的河流、金刚经、易经）共享这一份品味与表达底色。</div>
          </div>
          <button class="primary" data-save-persona>保存基础与 Soul</button>
        </div>
        <div class="field">
          <label for="persona-name">人设名称</label>
          <input id="persona-name" value="${esc(p.name)}" />
        </div>
        <div class="field">
          <label for="persona-tagline">一句话定位（做这个账号想干什么）</label>
          <input id="persona-tagline" value="${esc(p.tagline)}" placeholder="例如：以经典原典为锚，用克制而有电影感的视听语言做科普" />
        </div>
        <div class="field" style="margin-bottom:0">
          <label for="persona-soul">Soul 文档（Markdown：语调、品味、叙事原则、红线）</label>
          <textarea id="persona-soul" style="min-height:300px;font-family:var(--font-mono);line-height:1.7">${esc(p.soulMarkdown)}</textarea>
        </div>
      </div>
    </div>
  `;
}

function renderPersonaDocsTab(p) {
  const docs = p.docs || [];
  const activeDoc = docs.find((d) => d.id === state.activeDocId) || docs[0] || null;
  return `
    <div class="docs-split">
      <div class="card" style="padding:14px">
        <div class="card-head" style="margin-bottom:10px">
          <h3>资料与规范 (${docs.length})</h3>
          <button type="button" class="sm" data-toggle-new-doc>+ 新建</button>
        </div>

        ${
          state.showNewDoc
            ? `
          <form id="new-persona-doc-form" class="inline-form">
            <div class="field" style="margin-bottom:8px">
              <input name="title" placeholder="文档名，如：短视频钩子规范" required />
            </div>
            <div class="field" style="margin-bottom:8px">
              <select name="category">
                ${Object.entries(DOC_CATEGORY_LABELS)
                  .map(([k, v]) => `<option value="${k}">${v}</option>`)
                  .join("")}
              </select>
            </div>
            <button type="submit" class="primary sm" style="width:100%">创建文档</button>
          </form>
        `
            : ""
        }

        <div class="doc-list">
          ${
            docs.length
              ? docs
                  .map(
                    (d) => `
              <button class="doc-item ${activeDoc?.id === d.id ? "active" : ""}" data-select-doc="${esc(d.id)}">
                <span class="doc-item-title">${esc(d.title)}</span>
                <span class="doc-item-meta">${esc(DOC_CATEGORY_LABELS[d.category] || d.category)} · ${esc(d.slug)}</span>
              </button>
            `,
                  )
                  .join("")
              : `<div class="muted" style="padding:8px">暂无文档，点击「+ 新建」添加。</div>`
          }
        </div>
      </div>

      <div>
        ${
          activeDoc
            ? `
          <div class="card">
            <div class="card-head">
              <div>
                <h3>${esc(activeDoc.title)}</h3>
                <div class="muted">AI 通过 MCP 读取项目上下文时会自动携带这里的所有规范文档。</div>
              </div>
              <div class="row">
                <button type="button" class="danger sm" data-delete-doc="${esc(activeDoc.id)}">删除</button>
                <button type="button" class="primary sm" data-save-doc="${esc(activeDoc.id)}">保存文档</button>
              </div>
            </div>
            <div class="row" style="margin-bottom:12px">
              <div style="flex:2;min-width:180px">
                <label style="display:block;font-size:12px;color:var(--text-secondary);margin-bottom:4px">文档标题</label>
                <input id="doc-title" value="${esc(activeDoc.title)}" />
              </div>
              <div style="width:140px">
                <label style="display:block;font-size:12px;color:var(--text-secondary);margin-bottom:4px">文档分类</label>
                <select id="doc-category">
                  ${Object.entries(DOC_CATEGORY_LABELS)
                    .map(
                      ([k, v]) =>
                        `<option value="${k}" ${activeDoc.category === k ? "selected" : ""}>${v}</option>`,
                    )
                    .join("")}
                </select>
              </div>
              <div style="flex:1;min-width:140px">
                <label style="display:block;font-size:12px;color:var(--text-secondary);margin-bottom:4px">标识（slug）</label>
                <input id="doc-slug" value="${esc(activeDoc.slug)}" />
              </div>
            </div>
            <div class="field" style="margin-bottom:0">
              <label for="doc-content">Markdown 正文</label>
              <textarea id="doc-content" style="min-height:380px;font-family:var(--font-mono);line-height:1.7">${esc(activeDoc.contentMarkdown)}</textarea>
            </div>
          </div>
        `
            : `<div class="card"><div class="empty-state">在左侧选择或新建一份规范/资料文档（如文章写作规范、脚本写作规范）。</div></div>`
        }
      </div>
    </div>
  `;
}

function renderPersonaChannelsTab(p) {
  const cfg = p.publishConfig || {};
  const defaultPlatforms = new Set(cfg.defaultPlatforms || ["xiaohongshu", "douyin"]);
  const channels = cfg.channels || {};
  return `
    <div class="section-block">
      <form id="persona-channels-form">
        <div class="card">
          <div class="card-head">
            <div>
              <h2>全局默认发布策略</h2>
              <div class="muted">在分集「发布与定时」页面发起发布时会自动带出以下默认值。</div>
            </div>
            <button type="submit" class="primary">保存渠道配置</button>
          </div>
          <div class="row" style="margin-bottom:12px">
            <div style="width:220px">
              <label style="display:block;font-size:12px;color:var(--text-secondary);margin-bottom:4px">默认发布模式</label>
              <select name="defaultMode">
                <option value="draft" ${cfg.defaultMode === "draft" ? "selected" : ""}>生成平台草稿（draft）</option>
                <option value="stage" ${cfg.defaultMode === "stage" ? "selected" : ""}>仅交接到扩展侧栏（stage）</option>
                <option value="schedule" ${cfg.defaultMode === "schedule" ? "selected" : ""}>原生定时发布（schedule）</option>
              </select>
            </div>
          </div>
          <div class="row">
            <label class="row" style="gap:6px;font-size:13px">
              <input type="checkbox" name="defaultAiGenerated" style="width:auto" ${cfg.defaultAiGenerated ? "checked" : ""} />
              默认勾选「声明含 AI 生成内容」
            </label>
            <label class="row" style="gap:6px;font-size:13px">
              <input type="checkbox" name="defaultSubmitScheduled" style="width:auto" ${cfg.defaultSubmitScheduled ? "checked" : ""} />
              定时发布时默认授权提交原生定时
            </label>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <div>
              <h3>多渠道独立配置</h3>
              <div class="muted">勾选的渠道将作为默认发布目标；各渠道的默认合集、标签与文案偏好也会供 AI 通过 MCP 读取。</div>
            </div>
          </div>
          <div>
            ${PLATFORM_LIST.map((plat) => {
              const ch = channels[plat.id] || {};
              const enabled = defaultPlatforms.has(plat.id);
              return `
                <div class="channel-row">
                  <div class="channel-row-head">
                    <label class="channel-toggle">
                      <input type="checkbox" name="channel_enabled_${plat.id}" ${enabled ? "checked" : ""} />
                      <span>${plat.label}</span>
                      <span class="tag" style="margin-left:4px">${plat.kinds}</span>
                    </label>
                    <span class="muted">${enabled ? "默认发布" : "按需勾选"}</span>
                  </div>
                  <div class="channel-grid">
                    <div>
                      <input name="channel_collection_${plat.id}" value="${esc(ch.collection || "")}" placeholder="默认合集 / 专栏名" />
                    </div>
                    <div>
                      <input name="channel_tags_${plat.id}" value="${esc(ch.defaultTags || "")}" placeholder="默认话题标签，如 #传统医学 #科普" />
                    </div>
                    <div>
                      <input name="channel_note_${plat.id}" value="${esc(ch.copyStyle || "")}" placeholder="渠道文案风格 / 账号备注" />
                    </div>
                  </div>
                </div>
              `;
            }).join("")}
          </div>
        </div>
      </form>
    </div>
  `;
}

function renderPersonaBrandKitTab(p) {
  return `
    <div class="section-block">
      ${renderAssetsCard(
        "persona",
        p.id,
        "账号级 Brand Kit 资产（跨系列通用：片头/片尾、叮音效、克隆音色）",
        p.assets || [],
      )}
    </div>
  `;
}

function renderPersonaMcpTab() {
  const mcpUrl = location.origin + "/mcp";
  return `
    <div class="section-block">
      <div class="card">
        <div class="card-head">
          <h3>标准 MCP 接入端点</h3>
          <button class="sm" data-copy-text="${esc(mcpUrl)}">复制地址</button>
        </div>
        <p class="muted" style="margin-top:0">Workbuddy / Codex / Claude 等客户端连接此端点后，可直接读取人设 Soul、写作规范文档、渠道配置、系列 Playbook、Brand Kit 资产，并同步口播稿、分镜表与多版本视频：</p>
        <div class="code-block">${esc(mcpUrl)}</div>
        <p class="muted" style="margin:12px 0 0">本地 stdio 代理命令：<code>npm run mcp</code>（或 <code>node cli.mjs mcp</code>）</p>
      </div>
    </div>
  `;
}

// ==================== Universal Brand Kit Assets Card ====================

function detectAssetPreviewType(asset) {
  const mime = String(asset.mimeType || "").toLowerCase();
  const key = String(asset.storageKey || "").toLowerCase();
  if (
    asset.kind === "model_3d" ||
    key.endsWith(".glb") ||
    key.endsWith(".gltf") ||
    mime.includes("gltf")
  ) {
    return "3d";
  }
  if (mime.startsWith("image/") || /\.(png|jpe?g|webp|gif|svg)$/.test(key)) {
    return "image";
  }
  if (
    asset.kind === "voice" ||
    asset.kind === "sfx" ||
    mime.startsWith("audio/") ||
    /\.(m4a|mp3|wav|ogg|aac|flac)$/.test(key)
  ) {
    return "audio";
  }
  if (
    asset.kind === "intro" ||
    asset.kind === "outro" ||
    asset.kind === "reference_video" ||
    mime.startsWith("video/") ||
    /\.(mp4|mov|webm|m4v)$/.test(key)
  ) {
    return "video";
  }
  if (
    mime.startsWith("text/") ||
    mime.includes("json") ||
    /\.(md|txt|json|srt|vtt|csv)$/.test(key)
  ) {
    return "text";
  }
  return "other";
}

function findAssetById(assetId) {
  const all = [
    ...(state.personaDetail?.assets || []),
    ...(state.projectDetail?.assets || []),
  ];
  return all.find((a) => a.id === assetId) || null;
}

function renderAssetsCard(scope, scopeId, title, assets) {
  const ossEnabled = Boolean(state.health?.ossEnabled);
  return `
    <div class="card">
      <div class="card-head">
        <h3>${esc(title)}</h3>
        <span class="muted">${assets.length} 项</span>
      </div>
      <div>
        ${
          assets.length
            ? assets
                .map((a) => {
                  const ptype = detectAssetPreviewType(a);
                  const mediaUrl = "/api/media/asset/" + encodeURIComponent(a.id);
                  const thumb =
                    ptype === "image"
                      ? `<button type="button" class="asset-thumb-btn" data-preview-asset="${esc(a.id)}" title="点击放大预览"><img src="${mediaUrl}" alt="${esc(a.name)}" loading="lazy" /></button>`
                      : ptype === "3d"
                        ? `<button type="button" class="asset-thumb-btn asset-thumb-3d" data-preview-asset="${esc(a.id)}" title="点击交互式 3D 预览">3D</button>`
                        : ptype === "video"
                          ? `<button type="button" class="asset-thumb-btn asset-thumb-3d" data-preview-asset="${esc(a.id)}" title="点击播放视频">▶</button>`
                          : ptype === "audio"
                            ? `<button type="button" class="asset-thumb-btn asset-thumb-3d" data-preview-asset="${esc(a.id)}" title="点击试听音频">♪</button>`
                            : `<button type="button" class="asset-thumb-btn" data-preview-asset="${esc(a.id)}" title="点击预览">FILE</button>`;
                  const previewLabel =
                    ptype === "3d"
                      ? "3D 预览"
                      : ptype === "audio"
                        ? "弹窗试听"
                        : ptype === "video"
                          ? "播放"
                          : "预览";
                  return `
            <div class="asset-row">
              ${thumb}
              <div style="min-width:0;flex:1">
                <div>
                  <span class="tag">${esc(ASSET_KIND_LABELS[a.kind] || a.kind)}</span>
                  <span class="tag ${a.storageDriver === "oss" ? "ok" : ""}">${a.storageDriver === "oss" ? "OSS" : "本地"}</span>
                  <strong style="font-size:13px">${esc(a.name)}</strong>
                  ${a.byteSize ? `<span class="muted"> · ${formatBytes(a.byteSize)}</span>` : ""}
                </div>
                ${a.usageNote ? `<div class="muted" style="margin-top:4px">${esc(a.usageNote)}</div>` : ""}
                ${ptype === "audio" ? `<audio class="asset-audio" controls preload="metadata" src="${mediaUrl}"></audio>` : ""}
                <div class="muted" style="margin-top:3px;font-family:var(--font-mono);font-size:11px;word-break:break-all">${esc(a.storageKey)}</div>
              </div>
              <div class="row" style="gap:6px;flex-shrink:0">
                <button type="button" class="sm" data-preview-asset="${esc(a.id)}">${previewLabel}</button>
                <button class="danger sm" data-delete-asset="${esc(a.id)}">移除</button>
              </div>
            </div>
          `;
                })
                .join("")
            : `<p class="muted" style="margin:0">暂无登记资产。可在下方上传文件到 OSS 或登记本机路径。</p>`
        }
      </div>
      <form data-add-asset-scope="${esc(scope)}" data-add-asset-scope-id="${esc(scopeId)}" style="margin-top:16px;padding-top:14px;border-top:1px solid var(--border-light)">
        <div class="row" style="margin-bottom:8px">
          <div style="width:130px">
            <select name="kind">
              ${Object.entries(ASSET_KIND_LABELS)
                .map(([k, v]) => `<option value="${k}">${v}</option>`)
                .join("")}
            </select>
          </div>
          <div style="flex:1;min-width:160px">
            <input name="name" placeholder="资产名，如：人体经络3D模型 / 观点切换-叮" required />
          </div>
        </div>
        ${
          ossEnabled
            ? `<div class="field" style="margin-bottom:8px">
                <label>选择文件直传 OSS（或留空在下方填本机绝对路径）</label>
                <input type="file" name="uploadFile" />
              </div>`
            : ""
        }
        <div class="field" style="margin-bottom:8px">
          <input name="filePath" placeholder="本机绝对路径（选填，若上方已选文件则自动传 OSS）" />
        </div>
        <div class="row">
          <div style="flex:1">
            <input name="usageNote" placeholder="给 AI 看的使用规则（何时触发/如何使用）" />
          </div>
          <button type="submit" class="primary sm" ${state.uploading ? "disabled" : ""}>${state.uploading ? "上传中..." : "登记资产"}</button>
        </div>
      </form>
    </div>
  `;
}

// ==================== Projects & Episodes Views ====================

function renderProjectsView() {
  const proj = state.projectDetail;
  if (!proj) {
    return `
      <div class="main-scroll">
        <div class="empty-state">在左侧点击「+ 新建」创建系列项目，或通过 MCP 同步已有视频工程。</div>
      </div>
    `;
  }

  if (state.projectMode === "playbook") {
    return renderProjectPlaybookView(proj);
  }

  const ep = state.episodeDetail;
  const allEpisodes = proj.episodes || [];
  const q = state.episodeQuery.trim().toLowerCase();
  const episodes = q
    ? allEpisodes.filter(
        (e) =>
          e.title.toLowerCase().includes(q) ||
          String(e.episodeNo).padStart(2, "0").includes(q),
      )
    : allEpisodes;
  const selectedScript =
    ep?.scriptVersions?.find((s) => s.id === state.selectedScriptVersionId) ||
    ep?.scriptVersions?.[0] ||
    null;
  const selectedStoryboard =
    ep?.storyboardVersions?.find((s) => s.id === state.selectedStoryboardVersionId) ||
    ep?.storyboardVersions?.[0] ||
    null;

  return `
    <div class="split-workspace">
      <div class="episode-pane">
        <div class="episode-pane-top">
          <div class="episode-pane-head">
            <span>分集目录 (${allEpisodes.length})</span>
            <button class="ghost sm" data-toggle-new-episode>+ 分集</button>
          </div>
          <input
            class="episode-search"
            data-episode-search
            value="${esc(state.episodeQuery)}"
            placeholder="搜索期数或标题..."
          />
          ${
            state.showNewEpisode
              ? `
            <form id="new-episode-form" class="inline-form" style="margin-bottom:0">
              <div class="field" style="margin-bottom:8px"><input name="title" placeholder="分集标题" required /></div>
              <div class="field" style="margin-bottom:8px"><input name="summary" placeholder="一句话大纲（可选）" /></div>
              <button type="submit" class="primary sm" style="width:100%">添加分集</button>
            </form>
          `
              : ""
          }
        </div>
        <div class="episode-list">
          ${
            episodes.length
              ? episodes
                  .map(
                    (e) => `
              <button class="ep-item ${e.id === state.activeEpisodeId ? "active" : ""}" data-select-episode="${esc(e.id)}">
                <div class="ep-item-top">
                  <span class="ep-no">${String(e.episodeNo).padStart(2, "0")}</span>
                  <span class="ep-title">${esc(e.title)}</span>
                </div>
                <div class="ep-meta">
                  ${esc(EPISODE_STATUS_LABELS[e.status] || e.status)} · ${e.videoVersionCount} 版视频 · ${e.scriptVersionCount} 版口播${proj.templateEpisodeId === e.id ? " · ★样片" : ""}
                </div>
              </button>
            `,
                  )
                  .join("")
              : `<div class="empty-state" style="padding:24px 8px">没有匹配的分集</div>`
          }
        </div>
      </div>

      <div class="detail-pane">
        ${
          !ep
            ? `<div class="empty-state">请先在左侧选择一个分集</div>`
            : `
          <div style="margin-bottom:14px">
            <div style="font-size:16px;font-weight:600;color:var(--text-heading)">
              EP${String(ep.episodeNo).padStart(2, "0")} · ${esc(ep.title)}
            </div>
            ${ep.summary ? `<div class="muted" style="margin-top:3px">${esc(ep.summary)}</div>` : ""}
          </div>

          <div class="tabs">
            <button class="${state.episodeTab === "videos" ? "active" : ""}" data-ep-tab="videos">视频多版本 (${ep.videoVersions?.length || 0})</button>
            <button class="${state.episodeTab === "script" ? "active" : ""}" data-ep-tab="script">口播稿 (${ep.scriptVersions?.length || 0})</button>
            <button class="${state.episodeTab === "storyboard" ? "active" : ""}" data-ep-tab="storyboard">分镜表 (${ep.storyboardVersions?.length || 0})</button>
            <button class="${state.episodeTab === "publish" ? "active" : ""}" data-ep-tab="publish">发布与定时</button>
          </div>

          ${
            state.episodeTab === "videos"
              ? renderVideosTab(ep)
              : state.episodeTab === "script"
                ? renderScriptTab(ep, selectedScript)
                : state.episodeTab === "storyboard"
                  ? renderStoryboardTab(ep, selectedStoryboard)
                  : renderPublishTab(ep)
          }
        `
        }
      </div>
    </div>
  `;
}

function renderProjectPlaybookView(proj) {
  const episodes = proj.episodes || [];
  return `
    <div class="main-scroll">
      <div class="section-block">
        <div class="card">
          <div class="card-head">
            <div>
              <h2>系列 Playbook（全系列共用制作规矩）</h2>
              <div class="muted">管这一整个系列共用的画幅、美术语言、灯光气质、叙事套路、复用资产规则与内容红线；单集具体画面与时间在「分集工作台 → 分镜表」维护。</div>
            </div>
            <button class="primary" data-save-project-settings>保存 Playbook</button>
          </div>
          <div class="field">
            <label for="proj-desc">系列定位与简介</label>
            <input id="proj-desc" value="${esc(proj.description)}" />
          </div>
          <div class="field">
            <label for="proj-template-ep">标杆样片集（AI 制作新集时自动对齐该集的口播、分镜与成片质感）</label>
            <select id="proj-template-ep">
              <option value="">暂不指定</option>
              ${episodes
                .map(
                  (e) =>
                    `<option value="${esc(e.id)}" ${proj.templateEpisodeId === e.id ? "selected" : ""}>EP${String(e.episodeNo).padStart(2, "0")} · ${esc(e.title)}</option>`,
                )
                .join("")}
            </select>
          </div>
          <div class="field" style="margin-bottom:0">
            <label for="proj-recipe">系列 Playbook 文档（Markdown）</label>
            <textarea id="proj-recipe" style="min-height:240px;font-family:var(--font-mono);line-height:1.7">${esc(proj.styleRecipe)}</textarea>
          </div>
        </div>

        ${renderAssetsCard(
          "project",
          proj.id,
          "项目专属 Brand Kit 资产（如本系列 3D 人体模型 .glb、专属参考图）",
          proj.assets || [],
        )}
      </div>
    </div>
  `;
}

function renderScriptTab(ep, selectedScript) {
  const versions = ep.scriptVersions || [];
  return `
    <div class="section-block">
      <div class="row" style="justify-content:space-between;margin-bottom:12px">
        <div class="row">
          <span class="muted">口播版本：</span>
          ${
            versions.length
              ? `<select data-select-script-version style="width:auto;min-width:240px">
                  ${versions
                    .map(
                      (v) =>
                        `<option value="${esc(v.id)}" ${v.id === selectedScript?.id ? "selected" : ""}>v${v.versionNo} · ${esc(v.source === "mcp" ? "MCP" : "人工")}${v.changeNote ? " · " + esc(v.changeNote) : ""} (${v.createdAt.slice(0, 16).replace("T", " ")})</option>`,
                    )
                    .join("")}
                </select>`
              : `<span class="muted">尚无口播稿</span>`
          }
        </div>
        <div class="row">
          <input id="script-change-note" placeholder="改动说明（可选）" style="width:180px" />
          <button class="primary sm" data-save-script>保存为新版本</button>
        </div>
      </div>
      <div class="field">
        <textarea id="script-editor" style="min-height:420px;font-family:var(--font-mono);line-height:1.75" placeholder="纯口播正文（可直接用于 TTS 配音与人工顺读）...">${esc(selectedScript?.contentMarkdown || "")}</textarea>
      </div>
    </div>
  `;
}

function renderStoryboardTab(ep, selectedSb) {
  const versions = ep.storyboardVersions || [];
  const isTimed = selectedSb?.stage === "timed";
  const stageBadge = selectedSb
    ? isTimed
      ? `<span class="tag ok">精分镜 · 已对齐音频${selectedSb.audioDurationSeconds ? ` (${Math.round(selectedSb.audioDurationSeconds)}s)` : ""}</span>`
      : `<span class="tag warn">粗分镜 · 按口播锚点（未锁精确时间）</span>`
    : `<span class="tag">尚未创建分镜表</span>`;

  return `
    <div class="section-block">
      <div class="row" style="justify-content:space-between;margin-bottom:12px">
        <div class="row">
          ${stageBadge}
          ${
            versions.length
              ? `<select data-select-storyboard-version style="width:auto;min-width:220px">
                  ${versions
                    .map(
                      (v) =>
                        `<option value="${esc(v.id)}" ${v.id === selectedSb?.id ? "selected" : ""}>v${v.versionNo} · ${v.stage === "timed" ? "精分镜" : "粗分镜"}${v.changeNote ? " · " + esc(v.changeNote) : ""}</option>`,
                    )
                    .join("")}
                </select>`
              : ""
          }
        </div>
        <div class="segmented">
          <button type="button" class="${state.storyboardView === "preview" ? "active" : ""}" data-sb-view="preview">表格预览</button>
          <button type="button" class="${state.storyboardView === "edit" ? "active" : ""}" data-sb-view="edit">编辑 Markdown</button>
        </div>
      </div>

      ${
        state.storyboardView === "preview" && selectedSb
          ? `<div class="md-preview">${renderSimpleMarkdown(selectedSb.contentMarkdown)}</div>`
          : `
        <div class="row" style="margin-bottom:10px">
          <div style="width:170px">
            <select id="sb-stage">
              <option value="rough" ${!isTimed ? "selected" : ""}>粗分镜（未锁时间）</option>
              <option value="timed" ${isTimed ? "selected" : ""}>精分镜（已对齐音频）</option>
            </select>
          </div>
          <div style="width:150px">
            <input id="sb-duration" type="number" step="0.1" value="${selectedSb?.audioDurationSeconds ?? ""}" placeholder="音频总秒数(可选)" />
          </div>
          <div style="flex:1;min-width:160px">
            <input id="sb-change-note" placeholder="本版说明，如：微调 S02 灯光与切换节奏" />
          </div>
          <button class="primary sm" data-save-storyboard>保存为新版本</button>
        </div>
        <div class="field">
          <textarea id="sb-editor" style="min-height:400px;font-family:var(--font-mono);line-height:1.7" placeholder="| 镜号 | 口播锚点 | 画面、灯光与动效意图 | 音效/语气 | 实测时间 |&#10;| --- | --- | --- | --- | --- |">${esc(selectedSb?.contentMarkdown || "")}</textarea>
        </div>
      `
      }
    </div>
  `;
}

function renderVideosTab(ep) {
  const versions = ep.videoVersions || [];
  const isLandscape = state.videoAspect === "landscape";
  const ossEnabled = Boolean(state.health?.ossEnabled);
  return `
    <div>
      <div class="video-toolbar">
        <div class="muted">
          悬停卡片自动预览，点击可放大播放。共 ${versions.length} 个渲染版本。
        </div>
        <div class="row" style="gap:4px">
          <button class="sm ${!isLandscape ? "primary" : "ghost"}" data-video-aspect="portrait">竖版卡片</button>
          <button class="sm ${isLandscape ? "primary" : "ghost"}" data-video-aspect="landscape">横版卡片</button>
        </div>
      </div>

      ${
        versions.length
          ? `<div class="video-grid ${isLandscape ? "landscape" : ""}">
              ${versions
                .map((v) => {
                  const isActive = v.id === ep.activeVideoVersionId;
                  const videoUrl = "/api/media/video/" + encodeURIComponent(v.id);
                  const poster = isLandscape
                    ? v.coverLandscapeKey
                      ? "/api/media/cover/" + encodeURIComponent(v.id) + "/landscape"
                      : v.coverPortraitKey
                        ? "/api/media/cover/" + encodeURIComponent(v.id) + "/portrait"
                        : ""
                    : v.coverPortraitKey
                      ? "/api/media/cover/" + encodeURIComponent(v.id) + "/portrait"
                      : v.coverLandscapeKey
                        ? "/api/media/cover/" + encodeURIComponent(v.id) + "/landscape"
                        : "";
                  return `
                    <article class="video-card ${isActive ? "active" : ""}">
                      <div class="video-stage" data-hover-video data-open-video="${esc(v.id)}">
                        <video src="${videoUrl}" ${poster ? `poster="${poster}"` : ""} muted loop playsinline preload="metadata"></video>
                        <div class="video-badges">
                          <span class="v-badge ${isActive ? "active" : ""}">${isActive ? "当前选用" : "v" + v.versionNo}</span>
                          ${v.storageDriver === "oss" ? `<span class="v-badge">OSS</span>` : ""}
                        </div>
                        <button type="button" class="video-mute-btn" data-toggle-mute aria-label="切换静音">${ICONS.soundOff}</button>
                        <div class="video-hover-actions">
                          <button type="button" class="v-btn-ghost" data-play-video="${esc(v.id)}">放大播放</button>
                          ${!isActive ? `<button type="button" class="v-btn-primary" data-activate-video="${esc(v.id)}">设为选用</button>` : ""}
                        </div>
                        <div class="video-scrim">
                          <div class="video-scrim-title">${esc(v.label || "v" + v.versionNo)}</div>
                          <div class="video-scrim-meta">
                            <span>${formatBytes(v.byteSize)}${v.durationSeconds ? " · " + Math.round(v.durationSeconds) + "s" : ""}</span>
                            <span>${v.createdAt.slice(0, 10)}</span>
                          </div>
                        </div>
                      </div>
                    </article>
                  `;
                })
                .join("")}
            </div>`
          : `<div class="empty-state">本集尚未登记视频版本，可在下方上传视频到 OSS 或登记本机成片路径。</div>`
      }

      <div class="card" style="margin-top:24px;max-width:820px">
        <div class="card-head">
          <h3>上传或登记新视频版本</h3>
          <span class="muted">${ossEnabled ? "已接入阿里云 OSS (taxin)，支持直接选文件上传" : "本机路径登记模式"}</span>
        </div>
        <form id="register-video-form">
          ${
            ossEnabled
              ? `<div class="field" style="margin-bottom:8px">
                  <label>选择本地视频直传 OSS（.mp4 / .mov / .webm）</label>
                  <input type="file" name="uploadVideo" accept="video/mp4,video/quicktime,video/webm" />
                </div>`
              : ""
          }
          <div class="row" style="margin-bottom:8px">
            <div style="flex:2;min-width:240px">
              <input name="filePath" placeholder="或填本机视频绝对路径（若上方已选文件则留空）" />
            </div>
            <div style="flex:1;min-width:140px">
              <input name="label" placeholder="版本标签，如：v6 终版" />
            </div>
          </div>
          <div class="row" style="margin-bottom:8px">
            <div style="flex:1"><input name="coverLandscape" placeholder="横封面路径（可选）" /></div>
            <div style="flex:1"><input name="coverPortrait" placeholder="竖封面路径（可选）" /></div>
          </div>
          <div class="row">
            <div style="flex:1"><input name="note" placeholder="版本备注（可选）" /></div>
            <button type="submit" class="primary sm" ${state.uploading ? "disabled" : ""}>${state.uploading ? "上传中..." : "提交版本"}</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

function renderPublishTab(ep) {
  const activeVideo = ep.videoVersions?.find(
    (v) => v.id === ep.activeVideoVersionId,
  );
  const cfg = state.personaDetail?.publishConfig || {};
  const defaultPlatforms = new Set(cfg.defaultPlatforms || ["xiaohongshu", "douyin"]);
  const defaultCollection =
    Object.values(cfg.channels || {}).find((c) => c?.collection)?.collection || "";

  return `
    <div class="section-block">
      <div class="card">
        <div class="card-head">
          <div>
            <h3>推送到发布平台</h3>
            <div class="muted">默认渠道与选项继承自右上角「人设设置 → 多渠道发布配置」。</div>
          </div>
          ${
            activeVideo
              ? `<span class="tag ok">当前选用 v${activeVideo.versionNo} · ${formatBytes(activeVideo.byteSize)}</span>`
              : `<span class="tag warn">尚未选用视频版本</span>`
          }
        </div>
        <form id="publish-episode-form">
          <div class="field">
            <label>选择发布平台</label>
            <div class="platform-checks">
              ${VIDEO_PLATFORM_LIST.map(
                (p) =>
                  `<label><input type="checkbox" name="platforms" value="${p.id}" ${defaultPlatforms.has(p.id) ? "checked" : ""} />${p.label}</label>`,
              ).join("")}
            </div>
          </div>
          <div class="row" style="margin-bottom:12px">
            <div style="flex:1;min-width:220px">
              <label style="display:block;font-size:12px;color:var(--text-secondary);margin-bottom:5px">定时发布时间（可选，ISO 格式如 2026-12-10T07:00:00+08:00）</label>
              <input name="scheduleAt" placeholder="留空则直接生成草稿 / 交接" />
            </div>
            <div style="width:200px">
              <label style="display:block;font-size:12px;color:var(--text-secondary);margin-bottom:5px">合集名称（可选）</label>
              <input name="collection" value="${esc(defaultCollection)}" placeholder="如：人体的河流" />
            </div>
          </div>
          <div class="row" style="margin-bottom:14px">
            <label class="row" style="gap:6px;font-size:13px"><input type="checkbox" name="stage" style="width:auto" ${cfg.defaultMode === "stage" ? "checked" : ""} /> 仅交接到侧栏</label>
            <label class="row" style="gap:6px;font-size:13px"><input type="checkbox" name="submitScheduled" style="width:auto" ${cfg.defaultSubmitScheduled ? "checked" : ""} /> 授权提交原生定时</label>
            <label class="row" style="gap:6px;font-size:13px"><input type="checkbox" name="aiGenerated" style="width:auto" ${cfg.defaultAiGenerated ? "checked" : ""} /> 声明含 AI 生成内容</label>
          </div>
          <button type="submit" class="primary" ${activeVideo ? "" : "disabled"}>推送到所选平台</button>
        </form>
      </div>

      <div class="card">
        <div class="card-head">
          <h3>本集发布记录</h3>
          <span class="muted">${ep.publishes?.length || 0} 条</span>
        </div>
        ${
          ep.publishes?.length
            ? ep.publishes
                .map(
                  (pub) => `
            <div class="asset-row">
              <div>
                <div><strong>任务 ${esc(pub.jobId.slice(0, 8))}</strong> <span class="muted">· ${esc(pub.mode)}${pub.scheduleAt ? " · 定时 " + esc(pub.scheduleAt) : ""}</span></div>
                <div style="margin-top:6px">
                  ${Object.entries(pub.job?.results || {})
                    .map(
                      ([plat, r]) =>
                        `<span class="tag ${["draft_ready", "scheduled", "schedule_ready"].includes(r.state) ? "ok" : ["failed", "needs_attention"].includes(r.state) ? "warn" : ""}">${esc(plat)}: ${esc(r.state)}</span>`,
                    )
                    .join("")}
                </div>
              </div>
              <div class="muted">${pub.createdAt.slice(0, 16).replace("T", " ")}</div>
            </div>
          `,
                )
                .join("")
            : `<p class="muted" style="margin:0">本集尚未发起发布任务。</p>`
        }
      </div>
    </div>
  `;
}

function renderQueueView() {
  return `
    <div class="main-scroll">
      <div class="section-block">
        <div class="card">
          ${
            state.jobs.length
              ? state.jobs
                  .map(
                    (j) => `
              <div class="asset-row">
                <div style="flex:1">
                  <div><strong>${esc(j.title || j.id)}</strong> <span class="muted">(${esc(j.kind)})</span></div>
                  <div style="margin-top:6px">
                    ${Object.entries(j.results || {})
                      .map(
                        ([plat, r]) => `
                      <span class="tag ${["draft_ready", "scheduled", "schedule_ready"].includes(r.state) ? "ok" : ["failed", "needs_attention"].includes(r.state) ? "warn" : ""}" title="${esc(r.message || "")}">
                        ${esc(plat)}: ${esc(r.state)}
                      </span>
                      ${["draft_ready", "schedule_ready", "needs_attention"].includes(r.state) ? `<button class="sm" data-open-job="${esc(j.id)}" data-open-platform="${esc(plat)}" style="margin-right:4px">打开</button>` : ""}
                      ${["failed", "needs_attention"].includes(r.state) ? `<button class="sm" data-retry-job="${esc(j.id)}" data-retry-platform="${esc(plat)}" style="margin-right:8px">重试</button>` : ""}
                    `,
                      )
                      .join("")}
                  </div>
                </div>
                <div class="muted">${String(j.createdAt || "").slice(0, 16).replace("T", " ")}</div>
              </div>
            `,
                  )
                  .join("")
              : `<div class="empty-state">当前还没有发布任务。</div>`
          }
        </div>
      </div>
    </div>
  `;
}

// ==================== Modals (Video + Universal Asset Preview) ====================

let modelViewerReadyPromise = null;
function ensureModelViewerLoaded() {
  if (window.customElements?.get("model-viewer")) return Promise.resolve();
  if (modelViewerReadyPromise) return modelViewerReadyPromise;
  const urls = [
    "https://unpkg.com/@google/model-viewer@4.0.0/dist/model-viewer.min.js",
    "https://cdn.jsdelivr.net/npm/@google/model-viewer@4.0.0/dist/model-viewer.min.js",
  ];
  modelViewerReadyPromise = new Promise((resolve, reject) => {
    let idx = 0;
    const tryNext = () => {
      if (idx >= urls.length) {
        modelViewerReadyPromise = null;
        reject(new Error("无法加载 3D 预览组件（请检查网络连接）"));
        return;
      }
      const s = document.createElement("script");
      s.type = "module";
      s.src = urls[idx++];
      s.onload = () => resolve();
      s.onerror = () => tryNext();
      document.head.appendChild(s);
    };
    tryNext();
  });
  return modelViewerReadyPromise;
}

function openVideoModal(versionId) {
  const dialog = document.querySelector("#video-player-dialog");
  const url = "/api/media/video/" + encodeURIComponent(versionId);
  dialog.innerHTML = `
    <video src="${url}" controls autoplay style="width:100%;max-height:74vh;border-radius:10px;background:#000;display:block"></video>
    <div class="row" style="justify-content:flex-end;margin-top:12px">
      <button type="button" id="close-player">关闭</button>
    </div>
  `;
  dialog.querySelector("#close-player").onclick = () => dialog.close();
  dialog.addEventListener(
    "close",
    () => {
      const v = dialog.querySelector("video");
      if (v) v.pause();
    },
    { once: true },
  );
  dialog.showModal();
}

async function openAssetPreviewModal(assetId) {
  const asset = findAssetById(assetId);
  if (!asset) return;
  const dialog = document.querySelector("#video-player-dialog");
  const url = "/api/media/asset/" + encodeURIComponent(asset.id);
  const ptype = detectAssetPreviewType(asset);
  let stageHtml = "";
  let hint = "";
  if (ptype === "3d") {
    stageHtml = `<div class="asset-preview-stage" id="asset-preview-host" style="height:64vh;color:#a3a3a3;font-size:13px">正在加载 3D 模型预览...</div>`;
    hint = "鼠标左键拖拽旋转 · 滚轮缩放 · 右键平移";
  } else if (ptype === "image") {
    stageHtml = `<div class="asset-preview-stage"><img src="${url}" alt="${esc(asset.name)}" /></div>`;
  } else if (ptype === "video") {
    stageHtml = `<div class="asset-preview-stage"><video src="${url}" controls autoplay></video></div>`;
  } else if (ptype === "audio") {
    stageHtml = `<div class="asset-preview-stage" style="padding:36px 24px"><audio src="${url}" controls autoplay style="width:100%;max-width:520px"></audio></div>`;
  } else if (ptype === "text") {
    stageHtml = `<div class="code-block" id="asset-preview-host" style="max-height:64vh;overflow:auto;white-space:pre-wrap">正在读取内容...</div>`;
  } else {
    stageHtml = `<div class="empty-state">该文件类型为 ${esc(asset.mimeType || "二进制文件")}，可点击右下角下载或在新标签页打开。</div>`;
  }

  dialog.innerHTML = `
    <div class="card-head" style="margin-bottom:12px">
      <div style="min-width:0">
        <h3 style="margin:0">${esc(asset.name)}</h3>
        <div class="muted">${esc(ASSET_KIND_LABELS[asset.kind] || asset.kind)}${asset.byteSize ? " · " + formatBytes(asset.byteSize) : ""}${asset.usageNote ? " · " + esc(asset.usageNote) : ""}</div>
      </div>
      <button type="button" class="sm" id="close-asset-preview">关闭</button>
    </div>
    ${stageHtml}
    <div class="row" style="justify-content:space-between;margin-top:12px">
      <span class="muted">${esc(hint)}</span>
      <div class="row" style="gap:12px">
        <a href="${url}" target="_blank" rel="noopener" style="font-size:12px;color:var(--text-secondary)">新窗口打开</a>
        <a href="${url}" download="${esc(asset.name)}" style="font-size:12px;color:var(--text-secondary)">下载原文件</a>
      </div>
    </div>
  `;
  dialog.querySelector("#close-asset-preview").onclick = () => dialog.close();
  dialog.addEventListener(
    "close",
    () => {
      const media = dialog.querySelector("video, audio");
      if (media) media.pause();
    },
    { once: true },
  );
  dialog.showModal();

  if (ptype === "3d") {
    try {
      await ensureModelViewerLoaded();
      const host = dialog.querySelector("#asset-preview-host");
      if (host && dialog.open) {
        host.innerHTML = `<model-viewer src="${url}" alt="${esc(asset.name)}" camera-controls auto-rotate shadow-intensity="1" exposure="1.05" style="width:100%;height:100%;background:#141414"></model-viewer>`;
      }
    } catch (err) {
      const host = dialog.querySelector("#asset-preview-host");
      if (host) host.textContent = err.message;
    }
  } else if (ptype === "text") {
    try {
      const res = await fetch(url);
      const text = await res.text();
      const host = dialog.querySelector("#asset-preview-host");
      if (host && dialog.open) host.textContent = text;
    } catch (err) {
      const host = dialog.querySelector("#asset-preview-host");
      if (host) host.textContent = "读取失败：" + err.message;
    }
  }
}

// ==================== Main Render & Events ====================

function render() {
  const activeEl = document.activeElement;
  const keepSearchFocus = activeEl?.matches("[data-episode-search]");
  const searchSelStart = keepSearchFocus ? activeEl.selectionStart : null;

  app.innerHTML = `
    <div class="shell">
      ${renderSider()}
      <div class="main">
        ${renderMainHeader()}
        ${state.notice ? `<div class="banner ${state.notice.type}">${esc(state.notice.text)}</div>` : ""}
        <div class="main-body">
          ${
            state.tab === "persona"
              ? renderPersonaView()
              : state.tab === "queue"
                ? renderQueueView()
                : renderProjectsView()
          }
        </div>
      </div>
    </div>
    <dialog id="video-player-dialog"></dialog>
  `;

  if (keepSearchFocus) {
    const input = app.querySelector("[data-episode-search]");
    if (input) {
      input.focus();
      if (searchSelStart !== null) {
        input.setSelectionRange(searchSelStart, searchSelStart);
      }
    }
  }

  for (const stage of app.querySelectorAll("[data-hover-video]")) {
    const video = stage.querySelector("video");
    if (!video) continue;
    stage.addEventListener("mouseenter", () => video.play().catch(() => {}));
    stage.addEventListener("mouseleave", () => {
      video.pause();
      video.currentTime = 0;
    });
  }
}

app.addEventListener("input", (e) => {
  if (e.target.matches("[data-episode-search]")) {
    state.episodeQuery = e.target.value;
    render();
  }
});

app.addEventListener("click", async (e) => {
  const btn = e.target.closest("button");
  if (btn) {
    try {
      if (btn.dataset.toggleMute !== undefined) {
        e.stopPropagation();
        const video = btn.closest(".video-stage")?.querySelector("video");
        if (video) {
          video.muted = !video.muted;
          btn.innerHTML = video.muted ? ICONS.soundOff : ICONS.soundOn;
        }
        return;
      }
      if (btn.dataset.openPersona !== undefined) {
        if (state.tab !== "persona") state.prevTab = state.tab;
        state.tab = "persona";
        state.notice = null;
        syncHash();
        await loadAll();
        return;
      }
      if (btn.dataset.exitPersona !== undefined) {
        state.tab = state.prevTab || "projects";
        state.notice = null;
        render();
        syncHash();
        return;
      }
      if (btn.dataset.projectMode) {
        state.projectMode = btn.dataset.projectMode;
        state.notice = null;
        render();
        syncHash();
        return;
      }
      if (btn.dataset.personaTab) {
        state.personaTab = btn.dataset.personaTab;
        state.notice = null;
        render();
        syncHash();
        return;
      }
      if (btn.dataset.sbView) {
        state.storyboardView = btn.dataset.sbView;
        render();
        return;
      }
      if (btn.dataset.toggleNewDoc !== undefined) {
        state.showNewDoc = !state.showNewDoc;
        render();
        return;
      }
      if (btn.dataset.selectDoc) {
        state.activeDocId = btn.dataset.selectDoc;
        state.notice = null;
        render();
        syncHash();
        return;
      }
      if (btn.dataset.saveDoc) {
        const docId = btn.dataset.saveDoc;
        const title = document.querySelector("#doc-title").value;
        const category = document.querySelector("#doc-category").value;
        const slug = document.querySelector("#doc-slug").value;
        const contentMarkdown = document.querySelector("#doc-content").value;
        await api(
          `/api/personas/${encodeURIComponent(state.activePersonaId)}/docs/${encodeURIComponent(docId)}`,
          "PATCH",
          { title, category, slug, contentMarkdown },
        );
        await loadAll();
        state.activeDocId = docId;
        syncHash(true);
        setNotice("ok", `规范文档「${title}」已保存`);
        return;
      }
      if (btn.dataset.deleteDoc) {
        const docId = btn.dataset.deleteDoc;
        await api(
          `/api/personas/${encodeURIComponent(state.activePersonaId)}/docs/${encodeURIComponent(docId)}`,
          "DELETE",
        );
        state.activeDocId = null;
        await loadAll();
        setNotice("ok", "文档已删除");
        return;
      }
      if (btn.dataset.nav) {
        state.tab = btn.dataset.nav;
        state.notice = null;
        syncHash();
        await loadAll();
        return;
      }
      if (btn.dataset.copyText) {
        await navigator.clipboard.writeText(btn.dataset.copyText);
        setNotice("ok", "已复制到剪贴板");
        return;
      }
      if (btn.dataset.refresh !== undefined) {
        await loadAll();
        setNotice("ok", "已刷新最新状态");
        return;
      }
      if (btn.dataset.toggleNewProject !== undefined) {
        state.showNewProject = !state.showNewProject;
        render();
        return;
      }
      if (btn.dataset.toggleNewEpisode !== undefined) {
        state.showNewEpisode = !state.showNewEpisode;
        render();
        return;
      }
      if (btn.dataset.selectProject) {
        state.tab = "projects";
        state.activeProjectId = btn.dataset.selectProject;
        state.activeEpisodeId = null;
        state.episodeQuery = "";
        state.notice = null;
        await loadActiveProject();
        render();
        syncHash();
        return;
      }
      if (btn.dataset.selectEpisode) {
        state.activeEpisodeId = btn.dataset.selectEpisode;
        state.notice = null;
        await loadActiveEpisode();
        render();
        syncHash();
        return;
      }
      if (btn.dataset.epTab) {
        state.episodeTab = btn.dataset.epTab;
        render();
        syncHash();
        return;
      }
      if (btn.dataset.videoAspect) {
        state.videoAspect = btn.dataset.videoAspect;
        render();
        return;
      }
      if (btn.dataset.savePersona !== undefined) {
        const name = document.querySelector("#persona-name").value;
        const tagline = document.querySelector("#persona-tagline").value;
        const soulMarkdown = document.querySelector("#persona-soul").value;
        state.personaDetail = await api(
          "/api/personas/" + encodeURIComponent(state.activePersonaId),
          "PATCH",
          { name, tagline, soulMarkdown },
        );
        setNotice("ok", "人设与 Soul 已保存");
        return;
      }
      if (btn.dataset.saveProjectSettings !== undefined && state.projectDetail) {
        const description = document.querySelector("#proj-desc").value;
        const styleRecipe = document.querySelector("#proj-recipe").value;
        const templateEpisodeId =
          document.querySelector("#proj-template-ep")?.value || null;
        state.projectDetail = await api(
          "/api/projects/" + encodeURIComponent(state.projectDetail.id),
          "PATCH",
          { description, styleRecipe, templateEpisodeId },
        );
        setNotice("ok", "系列 Playbook 已保存");
        return;
      }
      if (btn.dataset.setTemplateEpisode && state.projectDetail) {
        const nextId =
          state.projectDetail.templateEpisodeId === btn.dataset.setTemplateEpisode
            ? null
            : btn.dataset.setTemplateEpisode;
        state.projectDetail = await api(
          "/api/projects/" + encodeURIComponent(state.projectDetail.id),
          "PATCH",
          { templateEpisodeId: nextId },
        );
        setNotice("ok", nextId ? "已设为系列标杆样片" : "已取消标杆样片标记");
        return;
      }
      if (btn.dataset.saveScript !== undefined && state.episodeDetail) {
        const contentMarkdown = document.querySelector("#script-editor").value;
        const changeNote = document.querySelector("#script-change-note").value;
        const created = await api(
          "/api/episodes/" + encodeURIComponent(state.episodeDetail.id) + "/scripts",
          "POST",
          { contentMarkdown, changeNote },
        );
        await loadActiveProject();
        state.selectedScriptVersionId = created.id;
        setNotice("ok", `已保存口播稿新版本 v${created.versionNo}`);
        return;
      }
      if (btn.dataset.saveStoryboard !== undefined && state.episodeDetail) {
        const contentMarkdown = document.querySelector("#sb-editor").value;
        const stage = document.querySelector("#sb-stage").value;
        const durRaw = document.querySelector("#sb-duration").value;
        const changeNote = document.querySelector("#sb-change-note").value;
        const created = await api(
          "/api/episodes/" + encodeURIComponent(state.episodeDetail.id) + "/storyboards",
          "POST",
          {
            contentMarkdown,
            stage,
            audioDurationSeconds: durRaw ? Number(durRaw) : undefined,
            changeNote,
          },
        );
        await loadActiveProject();
        state.selectedStoryboardVersionId = created.id;
        state.storyboardView = "preview";
        setNotice("ok", `已保存分镜表新版本 v${created.versionNo}`);
        return;
      }
      if (btn.dataset.activateVideo && state.episodeDetail) {
        e.stopPropagation();
        await api(
          "/api/episodes/" + encodeURIComponent(state.episodeDetail.id),
          "PATCH",
          { activeVideoVersionId: btn.dataset.activateVideo },
        );
        await loadActiveEpisode();
        setNotice("ok", "已切换当前选用视频版本");
        return;
      }
      if (btn.dataset.playVideo) {
        e.stopPropagation();
        openVideoModal(btn.dataset.playVideo);
        return;
      }
      if (btn.dataset.previewAsset) {
        await openAssetPreviewModal(btn.dataset.previewAsset);
        return;
      }
      if (btn.dataset.deleteAsset) {
        await api("/api/assets/" + encodeURIComponent(btn.dataset.deleteAsset), "DELETE");
        await loadAll();
        setNotice("ok", "已移除资产索引");
        return;
      }
      if (btn.dataset.openJob) {
        await api(
          `/jobs/${encodeURIComponent(btn.dataset.openJob)}/open/${encodeURIComponent(btn.dataset.openPlatform)}`,
          "POST",
          {},
        );
        setNotice("ok", "已通知 Chrome 扩展打开平台页面");
        return;
      }
      if (btn.dataset.retryJob) {
        await api(
          `/jobs/${encodeURIComponent(btn.dataset.retryJob)}/retry/${encodeURIComponent(btn.dataset.retryPlatform)}`,
          "POST",
          {},
        );
        await loadAll();
        setNotice("ok", "已重新派发该平台");
        return;
      }
    } catch (err) {
      setNotice("err", err.message);
    }
    return;
  }

  const stage = e.target.closest("[data-open-video]");
  if (stage) {
    openVideoModal(stage.dataset.openVideo);
  }
});

app.addEventListener("change", async (e) => {
  try {
    if (e.target.matches("[data-select-script-version]")) {
      state.selectedScriptVersionId = e.target.value;
      render();
      return;
    }
    if (e.target.matches("[data-select-storyboard-version]")) {
      state.selectedStoryboardVersionId = e.target.value;
      render();
    }
  } catch (err) {
    setNotice("err", err.message);
  }
});

app.addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  const fd = new FormData(form);
  try {
    if (form.id === "new-persona-doc-form") {
      const created = await api(
        `/api/personas/${encodeURIComponent(state.activePersonaId)}/docs`,
        "POST",
        {
          title: fd.get("title"),
          category: fd.get("category") || "guide",
          contentMarkdown: `# ${fd.get("title")}\n\n`,
        },
      );
      state.showNewDoc = false;
      state.activeDocId = created.id;
      await loadAll();
      setNotice("ok", "已创建文档：" + created.title);
      return;
    }
    if (form.id === "persona-channels-form") {
      const defaultPlatforms = [];
      const channels = {};
      for (const plat of PLATFORM_LIST) {
        const enabled = fd.get(`channel_enabled_${plat.id}`) === "on";
        if (enabled) defaultPlatforms.push(plat.id);
        channels[plat.id] = {
          enabled,
          collection: String(fd.get(`channel_collection_${plat.id}`) || "").trim(),
          defaultTags: String(fd.get(`channel_tags_${plat.id}`) || "").trim(),
          copyStyle: String(fd.get(`channel_note_${plat.id}`) || "").trim(),
        };
      }
      const publishConfig = {
        defaultPlatforms,
        defaultMode: String(fd.get("defaultMode") || "draft"),
        defaultAiGenerated: fd.get("defaultAiGenerated") === "on",
        defaultSubmitScheduled: fd.get("defaultSubmitScheduled") === "on",
        channels,
      };
      state.personaDetail = await api(
        "/api/personas/" + encodeURIComponent(state.activePersonaId),
        "PATCH",
        { publishConfig },
      );
      setNotice("ok", "多渠道发布配置已保存");
      return;
    }
    if (form.id === "new-project-form") {
      const created = await api("/api/projects", "POST", {
        personaId: state.activePersonaId,
        title: fd.get("title"),
        slug: fd.get("slug") || undefined,
      });
      state.showNewProject = false;
      state.activeProjectId = created.id;
      await loadAll();
      setNotice("ok", "项目已创建：" + created.title);
      return;
    }
    if (form.id === "new-episode-form" && state.projectDetail) {
      const created = await api(
        `/api/projects/${encodeURIComponent(state.projectDetail.id)}/episodes`,
        "POST",
        {
          title: fd.get("title"),
          summary: fd.get("summary") || "",
        },
      );
      state.showNewEpisode = false;
      state.activeEpisodeId = created.id;
      await loadActiveProject();
      setNotice("ok", "分集已添加：" + created.title);
      return;
    }
    if (form.id === "register-video-form" && state.episodeDetail) {
      const file = form.querySelector('input[name="uploadVideo"]')?.files?.[0];
      let payload;
      if (file) {
        state.uploading = true;
        render();
        const uploaded = await uploadFileToOss(file, {
          kind: "video",
          episodeId: state.episodeDetail.id,
        });
        state.uploading = false;
        payload = {
          storageDriver: "oss",
          storageKey: uploaded.storageKey,
          byteSize: uploaded.byteSize,
          contentHash: uploaded.contentHash,
          mimeType: uploaded.mimeType,
          label: fd.get("label") || file.name.replace(/\.[^.]+$/, ""),
          coverLandscape: fd.get("coverLandscape") || undefined,
          coverPortrait: fd.get("coverPortrait") || undefined,
          note: fd.get("note") || "",
        };
      } else {
        payload = {
          filePath: fd.get("filePath"),
          label: fd.get("label") || undefined,
          coverLandscape: fd.get("coverLandscape") || undefined,
          coverPortrait: fd.get("coverPortrait") || undefined,
          note: fd.get("note") || "",
        };
      }
      const created = await api(
        `/api/episodes/${encodeURIComponent(state.episodeDetail.id)}/videos`,
        "POST",
        payload,
      );
      await loadActiveProject();
      setNotice("ok", `已登记视频版本 v${created.versionNo} (${created.storageDriver === "oss" ? "OSS" : "本地"})`);
      return;
    }
    if (form.id === "publish-episode-form" && state.episodeDetail) {
      const platforms = fd.getAll("platforms");
      const res = await api(
        `/api/episodes/${encodeURIComponent(state.episodeDetail.id)}/publish`,
        "POST",
        {
          platforms,
          scheduleAt: fd.get("scheduleAt") || undefined,
          collection: fd.get("collection") || undefined,
          stage: fd.get("stage") === "on",
          submitScheduled: fd.get("submitScheduled") === "on",
          aiGenerated: fd.get("aiGenerated") === "on",
        },
      );
      await loadAll();
      setNotice("ok", `发布任务已提交（ID: ${res.job.id.slice(0, 8)}）`);
      return;
    }
    if (form.dataset.addAssetScope) {
      const file = form.querySelector('input[name="uploadFile"]')?.files?.[0];
      let payload;
      if (file) {
        state.uploading = true;
        render();
        const uploaded = await uploadFileToOss(file, {
          kind: "asset",
          scope: form.dataset.addAssetScope,
          scopeId: form.dataset.addAssetScopeId,
        });
        state.uploading = false;
        payload = {
          scope: form.dataset.addAssetScope,
          scopeId: form.dataset.addAssetScopeId,
          kind: fd.get("kind"),
          name: fd.get("name"),
          storageDriver: "oss",
          storageKey: uploaded.storageKey,
          byteSize: uploaded.byteSize,
          contentHash: uploaded.contentHash,
          mimeType: uploaded.mimeType,
          usageNote: fd.get("usageNote") || "",
        };
      } else {
        payload = {
          scope: form.dataset.addAssetScope,
          scopeId: form.dataset.addAssetScopeId,
          kind: fd.get("kind"),
          name: fd.get("name"),
          filePath: fd.get("filePath"),
          usageNote: fd.get("usageNote") || "",
        };
      }
      await api("/api/assets", "POST", payload);
      await loadAll();
      setNotice("ok", "Brand Kit 资产已登记");
    }
  } catch (err) {
    state.uploading = false;
    setNotice("err", err.message);
  }
});

loadAll(true).catch((err) => {
  app.innerHTML = `<div class="main-scroll"><div class="banner err">加载失败：${esc(err.message)}</div></div>`;
});
