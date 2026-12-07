import React, { useRef, useState } from "react";
import { Button } from "antd";
import {
  CheckOutlined,
  ExpandOutlined,
  MutedOutlined,
  SoundOutlined,
} from "@ant-design/icons";
import { formatBytes } from "../api.js";
import { PlatformLogoStrip } from "./PlatformBadges.jsx";

export function VideoVersionCard({
  version,
  isActive,
  landscape,
  platformStatuses = [],
  onPlay,
  onActivate,
}) {
  const videoRef = useRef(null);
  const [muted, setMuted] = useState(true);

  const videoUrl = "/api/media/video/" + encodeURIComponent(version.id);
  const poster = landscape
    ? version.coverLandscapeKey
      ? `/api/media/cover/${encodeURIComponent(version.id)}/landscape`
      : version.coverPortraitKey
        ? `/api/media/cover/${encodeURIComponent(version.id)}/portrait`
        : ""
    : version.coverPortraitKey
      ? `/api/media/cover/${encodeURIComponent(version.id)}/portrait`
      : version.coverLandscapeKey
        ? `/api/media/cover/${encodeURIComponent(version.id)}/landscape`
        : "";

  function handleEnter() {
    videoRef.current?.play().catch(() => {});
  }

  function handleLeave() {
    if (!videoRef.current) return;
    videoRef.current.pause();
    videoRef.current.currentTime = 0;
  }

  return (
    <article
      className={`group relative min-w-0 overflow-hidden rounded-xl bg-neutral-950 transition-all hover:shadow-lg ${
        isActive ? "ring-2 ring-neutral-900" : "ring-1 ring-black/10"
      }`}
    >
      <div
        className={`relative cursor-pointer overflow-hidden bg-neutral-900 ${
          landscape ? "aspect-[16/10]" : "aspect-[9/14]"
        }`}
        onMouseEnter={handleEnter}
        onMouseLeave={handleLeave}
        onClick={() => onPlay(version)}
      >
        <video
          ref={videoRef}
          src={videoUrl}
          poster={poster || undefined}
          muted={muted}
          loop
          playsInline
          preload="metadata"
          className="absolute inset-0 h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
        />

        <div className="pointer-events-none absolute left-2.5 top-2.5 right-10 z-10 flex flex-wrap gap-1.5">
          {isActive ? (
            <span className="inline-flex items-center rounded border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium leading-4 text-emerald-700">
              当前选用
            </span>
          ) : null}
          <span className="rounded bg-black/55 px-1.5 py-0.5 text-[11px] leading-4 text-white backdrop-blur-xs">
            v{version.versionNo}
          </span>
          {version.storageDriver === "oss" ? (
            <span className="rounded bg-black/55 px-1.5 py-0.5 text-[11px] leading-4 text-white backdrop-blur-xs">
              OSS
            </span>
          ) : null}
        </div>

        <button
          type="button"
          aria-label={muted ? "取消静音" : "静音"}
          onClick={(e) => {
            e.stopPropagation();
            const next = !muted;
            setMuted(next);
            if (videoRef.current) videoRef.current.muted = next;
          }}
          className="absolute right-2.5 top-2.5 z-20 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-black/50 text-xs text-white backdrop-blur-xs hover:bg-black/75"
        >
          {muted ? <MutedOutlined /> : <SoundOutlined />}
        </button>

        <div
          className="absolute inset-x-2.5 top-1/2 z-20 flex -translate-y-1/2 items-center gap-1.5 rounded-lg bg-neutral-900/90 p-2 opacity-0 backdrop-blur-xs transition-opacity group-hover:opacity-100"
          onClick={(e) => e.stopPropagation()}
        >
          <Button
            size="small"
            icon={<ExpandOutlined />}
            className="flex-1 !border-white/20 !bg-white/15 !text-white hover:!bg-white/25"
            onClick={() => onPlay(version)}
          >
            播放
          </Button>
          {!isActive ? (
            <Button
              size="small"
              type="primary"
              icon={<CheckOutlined />}
              className="flex-1 !border-white !bg-white !text-neutral-900 hover:!bg-neutral-200"
              onClick={() => onActivate(version.id)}
            >
              选用
            </Button>
          ) : null}
        </div>

        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/95 via-black/60 to-transparent px-3 pb-3 pt-10 text-white">
          {platformStatuses.length ? (
            <div className="pointer-events-auto mb-1.5">
              <PlatformLogoStrip items={platformStatuses} size={16} />
            </div>
          ) : null}
          <div className="mb-1 line-clamp-2 text-[13px] font-medium leading-snug">
            {version.label || `v${version.versionNo}`}
          </div>
          <div className="flex items-center justify-between text-[11px] text-white/65">
            <span>
              {formatBytes(version.byteSize)}
              {version.durationSeconds
                ? ` · ${Math.round(version.durationSeconds)}s`
                : ""}
            </span>
            <span>{String(version.createdAt || "").slice(0, 10)}</span>
          </div>
        </div>
      </div>
    </article>
  );
}
