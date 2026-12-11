import React, { useEffect, useState } from "react";
import { App as AntdApp, Button, Input, Modal, Tag, Upload } from "antd";
import {
  CloudUploadOutlined,
  DeleteOutlined,
  PictureOutlined,
  VideoCameraOutlined,
} from "@ant-design/icons";
import { api, formatBytes, uploadFileToOss } from "../api.js";

function CoverSlot({
  label,
  hint,
  aspectClass,
  file,
  previewUrl,
  onSelectFile,
  onClearFile,
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-neutral-600">{label}</span>
        <span className="text-[11px] text-neutral-400">{hint}</span>
      </div>

      {previewUrl ? (
        <div className="group relative overflow-hidden rounded-lg border border-neutral-200 bg-neutral-50">
          <img
            src={previewUrl}
            alt={label}
            className={`block w-full object-cover ${aspectClass}`}
          />
          <div className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100">
            <Button
              size="small"
              danger
              icon={<DeleteOutlined />}
              onClick={onClearFile}
            >
              移除封面
            </Button>
          </div>
          <div className="truncate bg-white/95 px-2 py-1 text-[11px] text-neutral-500">
            {file?.name}
          </div>
        </div>
      ) : (
        <Upload
          showUploadList={false}
          accept="image/jpeg,image/png,image/webp"
          beforeUpload={(f) => {
            onSelectFile(f);
            return false;
          }}
          className="block w-full [&_.ant-upload]:!block [&_.ant-upload]:!w-full"
        >
          <div
            className={`flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-neutral-300 bg-neutral-50/70 px-3 py-4 text-center transition-colors hover:border-neutral-900 hover:bg-neutral-50 ${aspectClass}`}
          >
            <PictureOutlined className="mb-1.5 text-lg text-neutral-400" />
            <div className="text-xs text-neutral-600">点击选择封面图</div>
            <div className="mt-0.5 text-[11px] text-neutral-400">
              JPG / PNG / WebP
            </div>
          </div>
        </Upload>
      )}
    </div>
  );
}

export function VideoUploadModal({
  open,
  episodeId,
  episodeTitle,
  ossEnabled,
  onClose,
  onUploaded,
}) {
  const { message } = AntdApp.useApp();
  const [videoFile, setVideoFile] = useState(null);
  const [coverLFile, setCoverLFile] = useState(null);
  const [coverLPreview, setCoverLPreview] = useState("");
  const [coverPFile, setCoverPFile] = useState(null);
  const [coverPPreview, setCoverPPreview] = useState("");
  const [label, setLabel] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!coverLFile) {
      setCoverLPreview("");
      return;
    }
    const url = URL.createObjectURL(coverLFile);
    setCoverLPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [coverLFile]);

  useEffect(() => {
    if (!coverPFile) {
      setCoverPPreview("");
      return;
    }
    const url = URL.createObjectURL(coverPFile);
    setCoverPPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [coverPFile]);

  function resetForm() {
    setVideoFile(null);
    setCoverLFile(null);
    setCoverPFile(null);
    setLabel("");
    setNote("");
  }

  function handleCancel() {
    if (submitting) return;
    resetForm();
    onClose?.();
  }

  async function handleSubmit() {
    if (!episodeId) return;
    if (!videoFile) {
      return message.warning("请先选择视频文件");
    }

    setSubmitting(true);
    try {
      let coverLandscapeKey;
      let coverPortraitKey;

      if (coverLFile) {
        const upL = await uploadFileToOss(coverLFile, {
          kind: "cover",
          episodeId,
          slot: "landscape",
        });
        coverLandscapeKey = upL.storageKey;
      }
      if (coverPFile) {
        const upP = await uploadFileToOss(coverPFile, {
          kind: "cover",
          episodeId,
          slot: "portrait",
        });
        coverPortraitKey = upP.storageKey;
      }

      const up = await uploadFileToOss(videoFile, {
        kind: "video",
        episodeId,
      });

      const payload = {
        storageDriver: up.storageDriver || (ossEnabled ? "oss" : "local_fs"),
        storageKey: up.storageKey,
        filePath: up.storageDriver === "local_fs" ? up.storageKey : undefined,
        byteSize: up.byteSize,
        contentHash: up.contentHash,
        mimeType: up.mimeType,
        label: label.trim() || videoFile.name.replace(/\.[^.]+$/, ""),
        coverLandscape: coverLandscapeKey,
        coverPortrait: coverPortraitKey,
        note: note.trim(),
      };

      const created = await api(
        `/api/episodes/${encodeURIComponent(episodeId)}/videos`,
        "POST",
        payload,
      );
      resetForm();
      onClose?.();
      await onUploaded?.(created);
      message.success(
        `已${ossEnabled ? "上传至 OSS 并" : "保存到本地并"}登记视频版本 v${created.versionNo}`,
      );
    } catch (err) {
      message.error(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={open}
      onCancel={handleCancel}
      onOk={handleSubmit}
      okText={ossEnabled ? "上传至 OSS 并登记" : "保存到本地并登记"}
      cancelText="取消"
      confirmLoading={submitting}
      maskClosable={!submitting}
      width={600}
      title={
        <div className="flex items-center gap-2">
          <span>登记新视频版本</span>
          <Tag
            color={ossEnabled ? "green" : "default"}
            className="!m-0 !text-[11px]"
          >
            {ossEnabled ? "当前存储：阿里云 OSS" : "当前存储：本地路径"}
          </Tag>
        </div>
      }
    >
      <div className="space-y-4 pt-2">
        {episodeTitle ? (
          <div className="text-xs text-neutral-500">
            目标分集：
            <span className="font-medium text-neutral-800">{episodeTitle}</span>
          </div>
        ) : null}

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-neutral-600">
              视频文件 <span className="text-red-500">*</span>
            </span>
            <span className="text-[11px] text-neutral-400">
              {ossEnabled
                ? "已开启 OSS，选中文件后将自动直传云端"
                : "未开启 OSS，选中文件后将自动指向本地路径"}
            </span>
          </div>

          {videoFile ? (
            <div className="flex items-center justify-between rounded-lg border border-neutral-200 bg-neutral-50 px-3.5 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <VideoCameraOutlined className="text-base text-neutral-600" />
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-neutral-900">
                    {videoFile.name}
                  </div>
                  <div className="text-xs text-neutral-400">
                    {formatBytes(videoFile.size)}
                  </div>
                </div>
              </div>
              <Button
                size="small"
                type="text"
                danger
                icon={<DeleteOutlined />}
                onClick={() => setVideoFile(null)}
              >
                重选
              </Button>
            </div>
          ) : (
            <Upload.Dragger
              maxCount={1}
              showUploadList={false}
              accept="video/mp4,video/quicktime,video/webm"
              beforeUpload={(file) => {
                setVideoFile(file);
                if (!label) {
                  setLabel(file.name.replace(/\.[^.]+$/, ""));
                }
                return false;
              }}
            >
              <p className="mb-1 text-2xl text-neutral-400">
                <CloudUploadOutlined />
              </p>
              <p className="mb-0.5 text-sm font-medium text-neutral-800">
                点击或拖拽视频文件到此处
              </p>
              <p className="m-0 text-xs text-neutral-400">
                支持 MP4 / MOV / WebM，自动保存至
                {ossEnabled ? "阿里云 OSS " : "本地存储路径"}
                并登记为本集新版本
              </p>
            </Upload.Dragger>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-neutral-600">
              版本标签（可选）
            </label>
            <Input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="如：v6 终版 / 竖版剪辑"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-neutral-600">
              版本备注（可选）
            </label>
            <Input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="如：修复第 2 句口播音画同步"
            />
          </div>
        </div>

        <div className="space-y-2 border-t border-neutral-100 pt-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-neutral-700">
              封面图（可选，严格 4:3 / 3:4 · 1080p）
            </span>
            <span className="text-[11px] text-neutral-400">
              留空则默认使用视频首帧
            </span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[16fr_9fr]">
            <CoverSlot
              label="横版封面"
              hint="4:3 · 1440×1080"
              aspectClass="aspect-[4/3]"
              file={coverLFile}
              previewUrl={coverLPreview}
              onSelectFile={setCoverLFile}
              onClearFile={() => setCoverLFile(null)}
            />
            <CoverSlot
              label="竖版封面"
              hint="3:4 · 1080×1440"
              aspectClass="aspect-[3/4]"
              file={coverPFile}
              previewUrl={coverPPreview}
              onSelectFile={setCoverPFile}
              onClearFile={() => setCoverPFile(null)}
            />
          </div>
        </div>
      </div>
    </Modal>
  );
}
