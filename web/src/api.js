import {
  PLATFORMS,
  TERMINAL,
  assertPlatformCopy,
  charLength,
  fitVideoTitle,
  isAssist,
  retryable,
  sanitizePlatformOverrides,
  scheduleWindowIssue,
  shownMessage,
} from "../../extension/shared/model.js";
import { editorUrl } from "../../extension/shared/target.js";

export {
  PLATFORMS,
  TERMINAL,
  assertPlatformCopy,
  charLength,
  editorUrl,
  fitVideoTitle,
  isAssist,
  retryable,
  sanitizePlatformOverrides,
  scheduleWindowIssue,
  shownMessage,
};

export const PLATFORM_LIST = [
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

export const PLATFORM_LABELS = Object.fromEntries(
  PLATFORM_LIST.map((p) => [p.id, p.label]),
);

export const VIDEO_PLATFORM_LIST = PLATFORM_LIST.filter(
  (p) => p.id !== "wechat",
);

export const JOB_STATE_META = {
  queued: { label: "排队等待扩展", color: "processing", active: true },
  opening: { label: "正在打开平台", color: "processing", active: true },
  uploading: { label: "正在上传视频", color: "processing", active: true },
  filling: { label: "正在填写文案", color: "processing", active: true },
  saving: { label: "正在保存草稿", color: "processing", active: true },
  submitting: { label: "正在提交定时", color: "processing", active: true },
  ready: { label: "素材已就绪 · 待页内填充", color: "blue", active: false },
  draft_ready: { label: "草稿已生成", color: "green", active: false },
  schedule_ready: { label: "定时已写入（待确认）", color: "green", active: false },
  scheduled: { label: "平台定时已提交", color: "green", active: false },
  schedule_unconfirmed: {
    label: "定时提交待核对",
    color: "orange",
    active: false,
  },
  review_ready: { label: "待审阅", color: "blue", active: false },
  needs_attention: { label: "需在平台页确认", color: "orange", active: false },
  failed: { label: "未完成", color: "red", active: false },
};

export function isJobActive(job) {
  if (!job?.results) return false;
  return Object.values(job.results).some(
    (r) => r?.state && !TERMINAL.has(r.state),
  );
}

export async function openJobPlatform({
  jobId,
  platform,
  result,
  health,
  kind = "video",
}) {
  const hasSavedTarget = Boolean(
    result?.draftUrl || result?.editorUrl || result?.tabId,
  );
  const canUseExtension =
    Boolean(health?.connected) &&
    (hasSavedTarget || Boolean(health?.openReadyPlatform));

  if (canUseExtension) {
    try {
      await api(
        `/jobs/${encodeURIComponent(jobId)}/open/${encodeURIComponent(platform)}`,
        "POST",
        {},
      );
      return { via: "extension" };
    } catch (err) {
      const fallback =
        result?.draftUrl || result?.editorUrl || editorUrl(platform, kind);
      if (fallback) {
        window.open(fallback, "_blank", "noopener,noreferrer");
        return { via: "window" };
      }
      throw err;
    }
  }

  const target =
    result?.draftUrl || result?.editorUrl || editorUrl(platform, kind);
  if (!target) {
    throw new Error("未找到该平台发布页地址");
  }
  window.open(target, "_blank", "noopener,noreferrer");
  return { via: "window" };
}

export const ASSET_KIND_LABELS = {
  model_3d: "3D 模型",
  sfx: "音效",
  intro: "固定片头",
  outro: "固定片尾",
  voice: "音色参考",
  reference_video: "参考样片",
  image: "图片素材",
  other: "其他",
};

export const DOC_CATEGORY_LABELS = {
  guide: "写作规范",
  reference: "背景资料",
  checklist: "审核清单",
  other: "其他文档",
};

export const EPISODE_STATUS_LABELS = {
  scripting: "写稿中",
  producing: "制作中",
  ready: "待发布",
  published: "已发布",
};

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + " MB";
  if (bytes >= 1024) return Math.round(bytes / 1024) + " KB";
  return bytes + " B";
}

export async function api(path, method = "GET", body) {
  const res = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "请求失败");
  return data;
}

export async function uploadFileToOss(file, params = {}) {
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
