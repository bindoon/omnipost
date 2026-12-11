import React, { useState } from "react";
import { App as AntdApp, Button, Image, Modal, Space, Tag, Tooltip } from "antd";
import {
  CheckCircleOutlined,
  CheckOutlined,
  DownloadOutlined,
  LeftOutlined,
  RightOutlined,
} from "@ant-design/icons";
import { PLATFORM_LIST, api, formatBytes } from "../api.js";
import {
  PlatformLogo,
  getEpisodePlatformStatuses,
} from "./PlatformBadges.jsx";

const PLATFORM_NAMES = Object.fromEntries(
  PLATFORM_LIST.map((p) => [p.id, p.label]),
);

const STATE_BADGES = {
  published: { label: "已发布", color: "green" },
  scheduled: { label: "定时已提交", color: "green" },
  schedule_ready: { label: "定时已写入", color: "blue" },
  draft_ready: { label: "草稿已存", color: "cyan" },
  ready: { label: "待填充", color: "gold" },
  queued: { label: "等待推送", color: "processing" },
  uploading: { label: "上传中", color: "processing" },
  failed: { label: "未完成", color: "red" },
  needs_attention: { label: "待处理", color: "orange" },
};

export function VideoPlayerModal({
  version,
  episode,
  onClose,
  onSelectVersion,
  onActivate,
  onReloadEpisode,
}) {
  const { message } = AntdApp.useApp();
  const [checking, setChecking] = useState(false);

  const versions = episode?.videoVersions || [];
  const currentIdx = version
    ? versions.findIndex((v) => v.id === version.id)
    : -1;
  const isActive = Boolean(
    version && episode?.activeVideoVersionId === version.id,
  );
  const videoUrl = version
    ? `/api/media/video/${encodeURIComponent(version.id)}`
    : "";
  const hasLandscapeCover = Boolean(version?.coverLandscapeKey);
  const hasPortraitCover = Boolean(version?.coverPortraitKey);
  const platformStatuses = version
    ? getEpisodePlatformStatuses(episode, version.id)
    : [];
  const latestJobId =
    platformStatuses.find((s) => s.jobId)?.jobId ||
    episode?.publishes?.[0]?.jobId ||
    null;

  const prevVersion = currentIdx > 0 ? versions[currentIdx - 1] : null;
  const nextVersion =
    currentIdx >= 0 && currentIdx < versions.length - 1
      ? versions[currentIdx + 1]
      : null;

  async function handleCheckPublished() {
    if (!latestJobId) return;
    setChecking(true);
    try {
      const res = await api(
        `/jobs/${encodeURIComponent(latestJobId)}/check-published`,
        "POST",
        {},
      );
      await onReloadEpisode?.();
      if (res.matchedCount > 0) {
        message.success(`已同步最新状态：确认 ${res.matchedCount} 个平台已发布`);
      } else {
        message.info("已核对平台作品列表并刷新状态");
      }
    } catch (e) {
      message.error(e.message);
    } finally {
      setChecking(false);
    }
  }

  return (
    <Modal
      open={Boolean(version)}
      onCancel={onClose}
      width={980}
      centered
      destroyOnHidden
      footer={null}
      styles={{ body: { paddingTop: 12 } }}
      title={
        version ? (
          <div className="flex flex-wrap items-center gap-2 pr-6">
            <span className="text-[15px] font-semibold text-neutral-900">
              v{version.versionNo} ·{" "}
              {version.label || `版本 ${version.versionNo}`}
            </span>
            {isActive ? (
              <Tag color="green" className="!m-0">
                当前选用
              </Tag>
            ) : null}
            <Tag color="default" className="!m-0">
              {version.storageDriver === "oss" ? "OSS" : "本地"}
            </Tag>
            {episode ? (
              <span className="text-xs font-normal text-neutral-400">
                EP{String(episode.episodeNo).padStart(2, "0")} · {episode.title}
              </span>
            ) : null}
          </div>
        ) : null
      }
    >
      {version ? (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,1fr)_300px]">
          {/* Left: Cinema video stage */}
          <div className="relative flex min-h-[380px] max-h-[76vh] items-center justify-center overflow-hidden rounded-xl bg-neutral-950">
            <video
              key={version.id}
              src={videoUrl}
              controls
              autoPlay
              playsInline
              className="block max-h-[74vh] max-w-full object-contain"
            />

            {versions.length > 1 ? (
              <div className="pointer-events-none absolute inset-x-3 top-3 flex items-center justify-between">
                <Tooltip
                  title={
                    prevVersion
                      ? `上一版本：v${prevVersion.versionNo}`
                      : "已是最新展示版本"
                  }
                >
                  <Button
                    size="small"
                    shape="circle"
                    icon={<LeftOutlined />}
                    disabled={!prevVersion}
                    onClick={() => prevVersion && onSelectVersion?.(prevVersion)}
                    className="pointer-events-auto !border-white/20 !bg-black/55 !text-white hover:!bg-black/80 disabled:!opacity-30"
                  />
                </Tooltip>
                <span className="rounded-full bg-black/55 px-2.5 py-0.5 text-[11px] text-white/85 backdrop-blur-xs">
                  {currentIdx + 1} / {versions.length}
                </span>
                <Tooltip
                  title={
                    nextVersion
                      ? `下一版本：v${nextVersion.versionNo}`
                      : "已是最后版本"
                  }
                >
                  <Button
                    size="small"
                    shape="circle"
                    icon={<RightOutlined />}
                    disabled={!nextVersion}
                    onClick={() => nextVersion && onSelectVersion?.(nextVersion)}
                    className="pointer-events-auto !border-white/20 !bg-black/55 !text-white hover:!bg-black/80 disabled:!opacity-30"
                  />
                </Tooltip>
              </div>
            ) : null}
          </div>

          {/* Right: Version inspector & platform sync status */}
          <div className="flex max-h-[76vh] flex-col justify-between gap-4 overflow-y-auto pr-0.5">
            <div className="space-y-4">
              {/* Metadata summary */}
              <div className="rounded-xl border border-neutral-100 bg-neutral-50/70 p-3.5 text-xs">
                <div className="grid grid-cols-2 gap-y-2 text-neutral-500">
                  <span>文件大小</span>
                  <span className="text-right font-medium text-neutral-900">
                    {formatBytes(version.byteSize) || "—"}
                  </span>
                  {version.durationSeconds ? (
                    <>
                      <span>视频时长</span>
                      <span className="text-right font-medium text-neutral-900">
                        {Math.round(version.durationSeconds)} 秒
                      </span>
                    </>
                  ) : null}
                  <span>创建时间</span>
                  <span className="text-right font-medium text-neutral-900">
                    {String(version.createdAt || "")
                      .slice(0, 16)
                      .replace("T", " ")}
                  </span>
                </div>
                {version.note ? (
                  <div className="mt-3 border-t border-neutral-200/70 pt-2.5 text-neutral-600">
                    {version.note}
                  </div>
                ) : null}
              </div>

              {/* Synced / Published Platforms status list */}
              <div className="rounded-xl border border-neutral-100 bg-white p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-medium text-neutral-600">
                    各平台同步与发布状态
                  </span>
                  {latestJobId ? (
                    <Button
                      size="small"
                      type="text"
                      icon={<CheckCircleOutlined />}
                      loading={checking}
                      onClick={handleCheckPublished}
                      className="!h-6 !px-1.5 !text-[11px]"
                    >
                      核对已发
                    </Button>
                  ) : null}
                </div>
                {platformStatuses.length > 0 ? (
                  <div className="space-y-1.5">
                    {platformStatuses.map((item) => {
                      const badge = STATE_BADGES[item.state] || {
                        label: item.state,
                        color: "default",
                      };
                      return (
                        <div
                          key={item.platform}
                          className="flex items-center justify-between gap-2 rounded-lg bg-neutral-50/80 px-2.5 py-1.5 text-xs"
                        >
                          <span className="flex items-center gap-2 font-medium text-neutral-800">
                            <PlatformLogo platform={item.platform} size={18} />
                            <span>
                              {PLATFORM_NAMES[item.platform] || item.platform}
                            </span>
                          </span>
                          <span className="flex items-center gap-1.5">
                            {item.likes != null ? (
                              <span className="text-[11px] text-neutral-400">
                                {item.likes}赞
                              </span>
                            ) : item.scheduleAt && item.state !== "published" ? (
                              <span className="text-[11px] text-neutral-400">
                                {item.scheduleAt.slice(5, 16).replace("T", " ")}
                              </span>
                            ) : null}
                            <Tag color={badge.color} className="!m-0 !text-[11px]">
                              {badge.label}
                            </Tag>
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="py-1 text-xs text-neutral-400">
                    暂未同步或发布到任何平台
                  </div>
                )}
              </div>

              {/* Cover thumbnails with Antd Image preview */}
              {hasLandscapeCover || hasPortraitCover ? (
                <div>
                  <div className="mb-1.5 text-xs font-medium text-neutral-500">
                    已绑定封面（横 4:3 / 竖 3:4，点击放大）
                  </div>
                  <Image.PreviewGroup>
                    <div
                      className={`grid gap-2 ${
                        hasLandscapeCover && hasPortraitCover
                          ? "grid-cols-[16fr_9fr]"
                          : "grid-cols-1"
                      }`}
                    >
                      {hasLandscapeCover ? (
                        <div className="space-y-1">
                          <div className="aspect-[4/3] overflow-hidden rounded-lg border border-neutral-200 bg-neutral-100 [&_.ant-image]:!block [&_.ant-image]:!h-full [&_.ant-image]:!w-full">
                            <Image
                              src={`/api/media/cover/${encodeURIComponent(version.id)}/landscape`}
                              alt="横版封面 4:3"
                              className="!h-full !w-full object-cover"
                              preview={{ mask: "横封面 4:3" }}
                            />
                          </div>
                          <div className="text-center text-[11px] text-neutral-400">
                            横封面 · 4:3
                          </div>
                        </div>
                      ) : null}
                      {hasPortraitCover ? (
                        <div className="space-y-1">
                          <div className="aspect-[3/4] overflow-hidden rounded-lg border border-neutral-200 bg-neutral-100 [&_.ant-image]:!block [&_.ant-image]:!h-full [&_.ant-image]:!w-full">
                            <Image
                              src={`/api/media/cover/${encodeURIComponent(version.id)}/portrait`}
                              alt="竖版封面 3:4"
                              className="!h-full !w-full object-cover"
                              preview={{ mask: "竖封面 3:4" }}
                            />
                          </div>
                          <div className="text-center text-[11px] text-neutral-400">
                            竖封面 · 3:4
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </Image.PreviewGroup>
                </div>
              ) : null}

              {/* Version quick switcher */}
              {versions.length > 1 ? (
                <div>
                  <div className="mb-1.5 text-xs font-medium text-neutral-500">
                    同集版本对比 ({versions.length})
                  </div>
                  <div className="max-h-40 space-y-1 overflow-y-auto pr-0.5">
                    {versions.map((v) => {
                      const selected = v.id === version.id;
                      const active = v.id === episode?.activeVideoVersionId;
                      return (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => onSelectVersion?.(v)}
                          className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors ${
                            selected
                              ? "border-neutral-900 bg-neutral-900 text-white"
                              : "border-neutral-200/80 bg-white text-neutral-800 hover:bg-neutral-50"
                          }`}
                        >
                          <span className="truncate font-medium">
                            v{v.versionNo} · {v.label || `版本 ${v.versionNo}`}
                          </span>
                          <span
                            className={`shrink-0 text-[11px] ${
                              selected
                                ? "text-emerald-300"
                                : active
                                  ? "text-emerald-600"
                                  : "text-neutral-400"
                            }`}
                          >
                            {active ? "当前选用" : formatBytes(v.byteSize)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </div>

            {/* Bottom actions */}
            <Space direction="vertical" className="w-full" size={8}>
              {!isActive ? (
                <Button
                  type="primary"
                  block
                  icon={<CheckOutlined />}
                  onClick={() => onActivate?.(version.id)}
                >
                  设为当前选用版本
                </Button>
              ) : null}
              <Button
                block
                icon={<DownloadOutlined />}
                href={videoUrl}
                download={`EP${String(episode?.episodeNo || "").padStart(2, "0")}-v${version.versionNo}.mp4`}
                target="_blank"
              >
                下载原视频
              </Button>
            </Space>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
