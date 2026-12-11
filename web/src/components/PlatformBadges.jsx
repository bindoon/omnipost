import React from "react";
import { Button, Popover, Tooltip } from "antd";
import { CheckOutlined, PlusOutlined } from "@ant-design/icons";
import { PLATFORM_LIST, VIDEO_PLATFORM_LIST } from "../api.js";

const PLATFORM_META = Object.fromEntries(PLATFORM_LIST.map((p) => [p.id, p]));

const STATE_INFO = {
  published: { label: "已发布", dot: "bg-emerald-500" },
  scheduled: { label: "已平台定时", dot: "bg-emerald-500" },
  schedule_ready: { label: "定时待确认", dot: "bg-sky-500" },
  draft_ready: { label: "草稿已就绪", dot: "bg-sky-500" },
  ready: { label: "待发布页填充", dot: "bg-amber-400" },
  failed: { label: "推送失败", dot: "bg-red-500" },
  needs_attention: { label: "需处理", dot: "bg-orange-500" },
};

export function PlatformLogo({ platform, size = 18, className = "" }) {
  const s = size;
  const common = {
    width: s,
    height: s,
    viewBox: "0 0 24 24",
    className: `inline-block shrink-0 ${className}`,
    "aria-hidden": true,
  };

  switch (platform) {
    case "xiaohongshu":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="6" fill="#FF2442" />
          <text
            x="12"
            y="16.2"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="11.5"
            fontWeight="700"
            fontFamily="-apple-system, BlinkMacSystemFont, PingFang SC, sans-serif"
          >
            红
          </text>
        </svg>
      );
    case "douyin":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="6" fill="#141414" />
          <path
            d="M14.3 5.2v8.4a3.2 3.2 0 1 1-2.5-3.1v2a1.3 1.3 0 1 0 .8 1.2V5.2h1.7c.4 1.6 1.5 2.7 3.1 3v1.8c-1.3-.1-2.4-.7-3.1-1.5Z"
            fill="#25F4EE"
            transform="translate(-0.7 -0.4)"
          />
          <path
            d="M14.3 5.2v8.4a3.2 3.2 0 1 1-2.5-3.1v2a1.3 1.3 0 1 0 .8 1.2V5.2h1.7c.4 1.6 1.5 2.7 3.1 3v1.8c-1.3-.1-2.4-.7-3.1-1.5Z"
            fill="#FE2C55"
            transform="translate(0.7 0.4)"
          />
          <path
            d="M14.3 5.2v8.4a3.2 3.2 0 1 1-2.5-3.1v2a1.3 1.3 0 1 0 .8 1.2V5.2h1.7c.4 1.6 1.5 2.7 3.1 3v1.8c-1.3-.1-2.4-.7-3.1-1.5Z"
            fill="#FFFFFF"
          />
        </svg>
      );
    case "channels":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="6" fill="#FA9D3B" />
          <path
            d="M12 5.4c3.6 0 6.6 2.9 6.6 6.6 0 3.6-2.9 6.6-6.6 6.6S5.4 15.6 5.4 12c0-3.6 2.9-6.6 6.6-6.6Zm0 2.1a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9Zm-.9 2.3 3.4 2.2-3.4 2.2V9.8Z"
            fill="#FFFFFF"
          />
        </svg>
      );
    case "bilibili":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="6" fill="#FB7299" />
          <path
            d="M8.3 5.8 10.2 7.7h3.6l1.9-1.9 1.1 1.1-1.3 1.3h1.2c1.2 0 2.1.9 2.1 2.1v5.6c0 1.2-.9 2.1-2.1 2.1H7.3c-1.2 0-2.1-.9-2.1-2.1v-5.6c0-1.2.9-2.1 2.1-2.1h1.2L7.2 6.9l1.1-1.1Zm-.8 4a.8.8 0 0 0-.8.8v5c0 .4.4.8.8.8h9c.4 0 .8-.4.8-.8v-5a.8.8 0 0 0-.8-.8h-9Zm2.3 2.1c.6 0 1 .5 1 1.1s-.4 1.1-1 1.1-1-.5-1-1.1.4-1.1 1-1.1Zm4.4 0c.6 0 1 .5 1 1.1s-.4 1.1-1 1.1-1-.5-1-1.1.4-1.1 1-1.1Z"
            fill="#FFFFFF"
          />
        </svg>
      );
    case "youtube":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="6" fill="#FF0000" />
          <path d="M10 8.5 16.2 12 10 15.5V8.5Z" fill="#FFFFFF" />
        </svg>
      );
    case "wechat":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="6" fill="#07C160" />
          <path
            d="M9.6 7.2c-2.6 0-4.7 1.7-4.7 3.8 0 1.2.7 2.2 1.8 2.9l-.5 1.6 1.8-.9c.5.1 1 .2 1.6.2.3 0 .6 0 .9-.1-.2-.5-.3-1-.3-1.5 0-2 1.9-3.6 4.2-3.6h.5c-.5-1.4-2.3-2.4-5.3-2.4Zm5 3.6c-2.1 0-3.8 1.4-3.8 3.1s1.7 3.1 3.8 3.1c.5 0 .9-.1 1.3-.2l1.4.7-.4-1.3c.9-.6 1.5-1.4 1.5-2.3 0-1.7-1.7-3.1-3.8-3.1Z"
            fill="#FFFFFF"
          />
        </svg>
      );
    case "x":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="6" fill="#141414" />
          <path
            d="M13.6 10.9 18.2 5.6h-1.1l-4 4.6-3.2-4.6H6.2l4.8 7-4.8 5.6h1.1l4.2-4.9 3.4 4.9h3.7l-5-7.3Zm-1.5 1.7-.5-.7-3.9-5.5h1.7l3.1 4.4.5.7 4 5.8h-1.7l-3.2-4.7Z"
            fill="#FFFFFF"
          />
        </svg>
      );
    case "tiktok":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="6" fill="#010101" />
          <path
            d="M14.2 5.5v8.2a3 3 0 1 1-2.4-2.9v1.8a1.2 1.2 0 1 0 .7 1.1V5.5h1.7c.4 1.5 1.4 2.6 2.9 2.9v1.7c-1.2-.1-2.2-.6-2.9-1.4Z"
            fill="#FFFFFF"
          />
        </svg>
      );
    case "instagram":
      return (
        <svg {...common}>
          <defs>
            <linearGradient id="igGrad" x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#F58529" />
              <stop offset="50%" stopColor="#DD2A7B" />
              <stop offset="100%" stopColor="#8134AF" />
            </linearGradient>
          </defs>
          <rect width="24" height="24" rx="6" fill="url(#igGrad)" />
          <rect
            x="6.2"
            y="6.2"
            width="11.6"
            height="11.6"
            rx="3.4"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.6"
          />
          <circle
            cx="12"
            cy="12"
            r="2.8"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.6"
          />
          <circle cx="15.4" cy="8.6" r="0.9" fill="#FFFFFF" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="6" fill="#525252" />
          <text
            x="12"
            y="16"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="11"
            fontWeight="600"
          >
            {String(platform || "?").slice(0, 1).toUpperCase()}
          </text>
        </svg>
      );
  }
}

/**
 * Derive per-platform status map for an episode (or a specific videoVersionId).
 * Combines manual marks in episode.platformOverrides.published with live publish jobs.
 */
export function getEpisodePlatformStatuses(episode, videoVersionId = null) {
  const map = new Map();
  if (!episode) return [];

  const isActiveVersion =
    !videoVersionId || episode.activeVideoVersionId === videoVersionId;

  // 1. Live publish records (oldest -> newest so newer overrides older)
  const publishes = [...(episode.publishes || [])].reverse();
  for (const pub of publishes) {
    if (
      videoVersionId &&
      pub.videoVersionId &&
      pub.videoVersionId !== videoVersionId
    ) {
      continue;
    }
    if (videoVersionId && !pub.videoVersionId && !isActiveVersion) {
      continue;
    }
    const results = pub.job?.results || {};
    const publishedMap = pub.job?.published || {};
    const checksMap = pub.job?.checks || {};
    const plats = [
      ...new Set([
        ...Object.keys(results),
        ...Object.keys(publishedMap),
        ...(Array.isArray(pub.platforms) ? pub.platforms : []),
      ]),
    ];
    for (const plat of plats) {
      const r = results[plat];
      const pubTs = publishedMap[plat];
      const check = checksMap[plat];
      const state = pubTs
        ? "published"
        : r?.state || (pub.scheduleAt ? "scheduled" : "ready");
      map.set(plat, {
        platform: plat,
        state,
        source: "job",
        jobId: pub.jobId,
        at: pubTs || pub.scheduleAt || r?.updatedAt || pub.createdAt || "",
        scheduleAt: pub.scheduleAt || r?.scheduledAt || "",
        likes: Number.isFinite(check?.likes) ? check.likes : null,
        href: check?.href || "",
        message: r?.message || (check?.reason && !pubTs ? check.reason : ""),
      });
    }
  }

  // 2. Manual published marks (shown on episode level and on the active video version)
  if (isActiveVersion) {
    const manual = episode.platformOverrides?.published || {};
    for (const [plat, ts] of Object.entries(manual)) {
      if (!ts) continue;
      const prev = map.get(plat);
      map.set(plat, {
        ...(prev || {}),
        platform: plat,
        state: "published",
        source: prev?.source || "manual",
        at: typeof ts === "string" ? ts : prev?.at || "",
        message: prev?.message || "已标记发布",
      });
    }
  }

  return [...map.values()];
}

export function PlatformLogoStrip({ items = [], size = 16 }) {
  if (!items.length) return null;
  return (
    <div className="inline-flex flex-wrap items-center gap-1">
      {items.map((item) => {
        const plat = typeof item === "string" ? item : item.platform;
        const state = typeof item === "string" ? "published" : item.state;
        const meta = PLATFORM_META[plat];
        const info = STATE_INFO[state] || { label: state, dot: "bg-neutral-400" };
        const tip = [
          meta?.label || plat,
          info.label,
          typeof item === "object" && item.at
            ? item.at.slice(0, 16).replace("T", " ")
            : "",
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <Tooltip key={plat} title={tip}>
            <span className="relative inline-flex items-center">
              <PlatformLogo platform={plat} size={size} />
              <span
                className={`absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full ring-1 ring-white ${info.dot}`}
              />
            </span>
          </Tooltip>
        );
      })}
    </div>
  );
}

export function EpisodePlatformBar({ episode, onTogglePlatform }) {
  const items = getEpisodePlatformStatuses(episode);
  const manualMap = episode?.platformOverrides?.published || {};

  const popoverContent = (
    <div className="w-52 space-y-1">
      <div className="mb-1.5 text-[11px] text-neutral-400">
        点击标记/取消该集已发布平台
      </div>
      {VIDEO_PLATFORM_LIST.map((p) => {
        const isManual = Boolean(manualMap[p.id]);
        const fromJob = items.find((i) => i.platform === p.id && i.source === "job");
        return (
          <button
            key={p.id}
            type="button"
            onClick={() => onTogglePlatform?.(p.id, !isManual)}
            className="flex w-full cursor-pointer items-center justify-between rounded-md border-0 bg-transparent px-2 py-1.5 text-left text-xs text-neutral-800 transition-colors hover:bg-neutral-100"
          >
            <span className="flex items-center gap-2">
              <PlatformLogo platform={p.id} size={18} />
              <span>{p.label}</span>
              {fromJob && !isManual ? (
                <span className="text-[10px] text-neutral-400">
                  ({STATE_INFO[fromJob.state]?.label || fromJob.state})
                </span>
              ) : null}
            </span>
            {isManual ? (
              <CheckOutlined className="text-emerald-600" />
            ) : null}
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="flex flex-wrap items-center gap-2">
      {items.length ? (
        <PlatformLogoStrip items={items} size={20} />
      ) : (
        <span className="text-xs text-neutral-400">暂未发布到任何平台</span>
      )}
      {onTogglePlatform ? (
        <Popover
          trigger="click"
          placement="bottomRight"
          content={popoverContent}
        >
          <Button size="small" type="text" icon={<PlusOutlined />}>
            标记平台
          </Button>
        </Popover>
      ) : null}
    </div>
  );
}
