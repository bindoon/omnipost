import React from "react";
import { Button, Image, Modal, Space, Tag, Tooltip } from "antd";
import {
  CheckOutlined,
  DownloadOutlined,
  LeftOutlined,
  RightOutlined,
} from "@ant-design/icons";
import { formatBytes } from "../api.js";
import {
  PlatformLogoStrip,
  getEpisodePlatformStatuses,
} from "./PlatformBadges.jsx";

export function VideoPlayerModal({
  version,
  episode,
  onClose,
  onSelectVersion,
  onActivate,
}) {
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

  const prevVersion =
    currentIdx > 0 ? versions[currentIdx - 1] : null;
  const nextVersion =
    currentIdx >= 0 && currentIdx < versions.length - 1
      ? versions[currentIdx + 1]
      : null;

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
              v{version.versionNo} · {version.label || `版本 ${version.versionNo}`}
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
        <div className="grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,1fr)_280px]">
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

          {/* Right: Version inspector & quick switcher */}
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

              {/* Published platforms for this version */}
              {platformStatuses.length > 0 ? (
                <div>
                  <div className="mb-1.5 text-xs font-medium text-neutral-500">
                    本版本已推送平台
                  </div>
                  <PlatformLogoStrip items={platformStatuses} size={20} />
                </div>
              ) : null}

              {/* Cover thumbnails with Antd Image preview */}
              {hasLandscapeCover || hasPortraitCover ? (
                <div>
                  <div className="mb-1.5 text-xs font-medium text-neutral-500">
                    已绑定封面（点击放大）
                  </div>
                  <Image.PreviewGroup>
                    <div className="grid grid-cols-2 gap-2">
                      {hasLandscapeCover ? (
                        <div className="overflow-hidden rounded-lg border border-neutral-200 bg-neutral-100 [&_.ant-image]:!block">
                          <Image
                            src={`/api/media/cover/${encodeURIComponent(version.id)}/landscape`}
                            alt="横版封面"
                            className="!h-20 !w-full object-cover"
                            preview={{ mask: "横封面" }}
                          />
                        </div>
                      ) : null}
                      {hasPortraitCover ? (
                        <div className="overflow-hidden rounded-lg border border-neutral-200 bg-neutral-100 [&_.ant-image]:!block">
                          <Image
                            src={`/api/media/cover/${encodeURIComponent(version.id)}/portrait`}
                            alt="竖版封面"
                            className="!h-20 !w-full object-cover"
                            preview={{ mask: "竖封面" }}
                          />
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
                  <div className="max-h-44 space-y-1 overflow-y-auto pr-0.5">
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
