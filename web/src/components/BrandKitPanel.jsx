import React, { useEffect, useMemo, useState } from "react";
import {
  App as AntdApp,
  Button,
  Card,
  Empty,
  Image,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Tag,
  Tooltip,
  Upload,
} from "antd";
import {
  CloudUploadOutlined,
  CustomerServiceOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EyeOutlined,
  FileOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import {
  ASSET_KIND_LABELS,
  api,
  formatBytes,
  uploadFileToOss,
} from "../api.js";

function detectPreviewType(asset) {
  const mime = String(asset.mimeType || "").toLowerCase();
  const key = String(asset.storageKey || "").toLowerCase();
  if (
    asset.kind === "model_3d" ||
    key.endsWith(".glb") ||
    key.endsWith(".gltf") ||
    mime.includes("gltf")
  )
    return "3d";
  if (mime.startsWith("image/") || /\.(png|jpe?g|webp|gif|svg)$/.test(key))
    return "image";
  if (
    asset.kind === "voice" ||
    asset.kind === "sfx" ||
    mime.startsWith("audio/") ||
    /\.(m4a|mp3|wav|ogg|aac|flac)$/.test(key)
  )
    return "audio";
  if (
    asset.kind === "intro" ||
    asset.kind === "outro" ||
    asset.kind === "reference_video" ||
    mime.startsWith("video/") ||
    /\.(mp4|mov|webm|m4v)$/.test(key)
  )
    return "video";
  if (
    mime.startsWith("text/") ||
    mime.includes("json") ||
    /\.(md|txt|json|srt|vtt|csv)$/.test(key)
  )
    return "text";
  return "other";
}

function guessKindFromFilename(filename = "") {
  const lower = filename.toLowerCase();
  if (/\.(glb|gltf|fbx|obj)$/.test(lower)) return "model_3d";
  if (/\.(m4a|mp3|wav|ogg|aac|flac)$/.test(lower)) return "voice";
  if (/\.(png|jpe?g|webp|gif|svg)$/.test(lower)) return "image";
  if (/\.(mp4|mov|webm|m4v)$/.test(lower)) return "reference_video";
  return "other";
}

let modelViewerPromise = null;
function ensureModelViewer() {
  if (window.customElements?.get("model-viewer")) return Promise.resolve();
  if (modelViewerPromise) return modelViewerPromise;
  const urls = [
    "https://unpkg.com/@google/model-viewer@4.0.0/dist/model-viewer.min.js",
    "https://cdn.jsdelivr.net/npm/@google/model-viewer@4.0.0/dist/model-viewer.min.js",
  ];
  modelViewerPromise = new Promise((resolve, reject) => {
    let idx = 0;
    const tryNext = () => {
      if (idx >= urls.length) {
        modelViewerPromise = null;
        reject(new Error("无法加载 3D 预览组件（请检查网络）"));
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
  return modelViewerPromise;
}

export function BrandKitPanel({
  scope,
  scopeId,
  title,
  assets = [],
  ossEnabled = false,
  onChanged,
}) {
  const { message } = AntdApp.useApp();

  // Filter state
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState("all");

  // Add Modal state
  const [addOpen, setAddOpen] = useState(false);
  const [sourceMode, setSourceMode] = useState("upload");
  const [kind, setKind] = useState("model_3d");
  const [name, setName] = useState("");
  const [filePath, setFilePath] = useState("");
  const [usageNote, setUsageNote] = useState("");
  const [selectedFile, setSelectedFile] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  // Preview Modal state
  const [previewAsset, setPreviewAsset] = useState(null);
  const [mvReady, setMvReady] = useState(false);
  const [mvError, setMvError] = useState("");
  const [textContent, setTextContent] = useState("");

  useEffect(() => {
    if (!previewAsset) return;
    const ptype = detectPreviewType(previewAsset);
    const url = `/api/media/asset/${encodeURIComponent(previewAsset.id)}`;
    if (ptype === "3d") {
      setMvReady(false);
      setMvError("");
      ensureModelViewer()
        .then(() => setMvReady(true))
        .catch((err) => setMvError(err.message));
    } else if (ptype === "text") {
      setTextContent("正在读取内容...");
      fetch(url)
        .then((r) => r.text())
        .then((t) => setTextContent(t))
        .catch((err) => setTextContent("读取失败：" + err.message));
    }
  }, [previewAsset]);

  const filteredAssets = useMemo(() => {
    const q = query.trim().toLowerCase();
    return assets.filter((a) => {
      if (kindFilter !== "all" && a.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        String(a.name || "").toLowerCase().includes(q) ||
        String(a.usageNote || "").toLowerCase().includes(q) ||
        String(a.storageKey || "").toLowerCase().includes(q)
      );
    });
  }, [assets, query, kindFilter]);

  function resetAddForm() {
    setSourceMode("upload");
    setKind("model_3d");
    setName("");
    setFilePath("");
    setUsageNote("");
    setSelectedFile(null);
  }

  function handleCloseAdd() {
    if (submitting) return;
    resetAddForm();
    setAddOpen(false);
  }

  async function handleAddSubmit() {
    if (!name.trim()) return message.warning("请填写资产名称");
    const useUpload = sourceMode === "upload";
    if (useUpload && !selectedFile) {
      return message.warning("请先选择要上传的资产文件");
    }
    if (!useUpload && !filePath.trim()) {
      return message.warning("请填写资产本机绝对路径");
    }
    setSubmitting(true);
    try {
      let payload;
      if (useUpload && selectedFile) {
        const up = await uploadFileToOss(selectedFile, {
          kind: "asset",
          scope,
          scopeId,
        });
        payload = {
          scope,
          scopeId,
          kind,
          name: name.trim(),
          storageDriver: up.storageDriver || "local_fs",
          storageKey: up.storageKey,
          filePath: up.storageDriver === "local_fs" ? up.storageKey : undefined,
          byteSize: up.byteSize,
          contentHash: up.contentHash,
          mimeType: up.mimeType,
          usageNote: usageNote.trim(),
        };
      } else {
        payload = {
          scope,
          scopeId,
          kind,
          name: name.trim(),
          filePath: filePath.trim(),
          usageNote: usageNote.trim(),
        };
      }
      await api("/api/assets", "POST", payload);
      resetAddForm();
      setAddOpen(false);
      message.success("资产已登记");
      await onChanged?.();
    } catch (err) {
      message.error(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(id) {
    try {
      await api(`/api/assets/${encodeURIComponent(id)}`, "DELETE");
      message.success("已移除资产索引");
      await onChanged?.();
    } catch (err) {
      message.error(err.message);
    }
  }

  const previewUrl = previewAsset
    ? `/api/media/asset/${encodeURIComponent(previewAsset.id)}`
    : "";
  const previewType = previewAsset ? detectPreviewType(previewAsset) : "other";

  return (
    <>
      <Card
        title={
          <div className="flex items-center gap-2">
            <span>{title}</span>
            <span className="text-xs font-normal text-neutral-400">
              {assets.length} 项
            </span>
          </div>
        }
        extra={
          <Button
            size="small"
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => setAddOpen(true)}
          >
            新增资产
          </Button>
        }
        className="mt-4"
      >
        {assets.length > 0 ? (
          <>
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <Input
                size="small"
                prefix={<SearchOutlined className="text-neutral-400" />}
                placeholder="搜索资产名或使用说明..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                allowClear
                className="w-64"
              />
              <Select
                size="small"
                value={kindFilter}
                onChange={setKindFilter}
                className="w-32"
                options={[
                  { value: "all", label: "全部类型" },
                  ...Object.entries(ASSET_KIND_LABELS).map(([k, v]) => ({
                    value: k,
                    label: v,
                  })),
                ]}
              />
            </div>

            {filteredAssets.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="没有匹配的资产"
              />
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {filteredAssets.map((a) => {
                  const ptype = detectPreviewType(a);
                  const mediaUrl = `/api/media/asset/${encodeURIComponent(a.id)}`;
                  return (
                    <article
                      key={a.id}
                      className="group flex flex-col overflow-hidden rounded-xl border border-neutral-200/90 bg-white transition-all hover:border-neutral-300 hover:shadow-md"
                    >
                      {/* Visual preview stage */}
                      <div
                        onClick={
                          ptype === "image"
                            ? undefined
                            : () => setPreviewAsset(a)
                        }
                        className={`relative flex aspect-[16/10] items-center justify-center overflow-hidden ${
                          ptype === "image"
                            ? "bg-neutral-100 [&_.ant-image]:!block [&_.ant-image]:!h-full [&_.ant-image]:!w-full"
                            : "cursor-pointer bg-neutral-950 text-white"
                        }`}
                      >
                        {ptype === "image" ? (
                          <Image
                            src={mediaUrl}
                            alt={a.name}
                            width="100%"
                            height="100%"
                            className="!h-full !w-full object-cover"
                            preview={{ mask: "放大预览" }}
                          />
                        ) : ptype === "video" ? (
                          <video
                            src={mediaUrl}
                            muted
                            playsInline
                            preload="metadata"
                            className="h-full w-full object-cover"
                          />
                        ) : ptype === "3d" ? (
                          <div className="flex flex-col items-center gap-1.5 text-center">
                            <span className="rounded-lg border border-white/15 bg-white/10 px-3 py-1 font-mono text-sm font-semibold tracking-widest text-white">
                              3D · GLB
                            </span>
                            <span className="text-[11px] text-white/55">
                              点击交互旋转预览
                            </span>
                          </div>
                        ) : ptype === "audio" ? (
                          <div
                            className="flex w-full flex-col items-center justify-center gap-2.5 px-4"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <CustomerServiceOutlined className="text-2xl text-white/80" />
                            <audio
                              controls
                              preload="metadata"
                              src={mediaUrl}
                              className="h-8 w-full"
                            />
                          </div>
                        ) : (
                          <div className="flex flex-col items-center gap-1 text-white/70">
                            <FileOutlined className="text-2xl" />
                            <span className="text-[11px]">点击查看</span>
                          </div>
                        )}

                        {/* Top-left tags */}
                        <div className="pointer-events-none absolute left-2.5 top-2.5 flex flex-wrap gap-1.5">
                          <span className="rounded bg-black/60 px-1.5 py-0.5 text-[11px] text-white backdrop-blur-xs">
                            {ASSET_KIND_LABELS[a.kind] || a.kind}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[11px] backdrop-blur-xs ${
                              a.storageDriver === "oss"
                                ? "bg-emerald-500/85 text-white"
                                : "bg-black/60 text-white/85"
                            }`}
                          >
                            {a.storageDriver === "oss" ? "OSS" : "本地"}
                          </span>
                        </div>

                        {ptype === "video" ? (
                          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/20">
                            <PlayCircleOutlined className="text-3xl text-white/90 drop-shadow" />
                          </div>
                        ) : null}
                      </div>

                      {/* Info & Actions */}
                      <div className="flex flex-1 flex-col justify-between p-3.5">
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <Tooltip title={a.name}>
                              <h4 className="m-0 line-clamp-1 text-[13.5px] font-semibold text-neutral-900">
                                {a.name}
                              </h4>
                            </Tooltip>
                            {a.byteSize ? (
                              <span className="shrink-0 text-[11px] text-neutral-400">
                                {formatBytes(a.byteSize)}
                              </span>
                            ) : null}
                          </div>
                          <p className="mb-0 mt-1.5 line-clamp-2 min-h-[32px] text-xs leading-relaxed text-neutral-500">
                            {a.usageNote || "暂无使用说明"}
                          </p>
                        </div>

                        <div className="mt-3 flex items-center justify-between border-t border-neutral-100 pt-2.5">
                          <Button
                            size="small"
                            type="text"
                            icon={<EyeOutlined />}
                            className="!px-1.5 !text-xs !text-neutral-700 hover:!text-neutral-950"
                            onClick={() => setPreviewAsset(a)}
                          >
                            {ptype === "3d"
                              ? "3D 预览"
                              : ptype === "audio"
                                ? "弹窗试听"
                                : "预览详情"}
                          </Button>
                          <Space size={2}>
                            <Tooltip title="下载原文件">
                              <Button
                                size="small"
                                type="text"
                                icon={<DownloadOutlined />}
                                href={mediaUrl}
                                download={a.name}
                                target="_blank"
                              />
                            </Tooltip>
                            <Popconfirm
                              title="确认移除该资产索引？"
                              onConfirm={() => handleDelete(a.id)}
                            >
                              <Button
                                size="small"
                                type="text"
                                danger
                                icon={<DeleteOutlined />}
                              />
                            </Popconfirm>
                          </Space>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="暂无登记资产，可上传 3D 模型、参考图、音色或音效"
          >
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => setAddOpen(true)}
            >
              新增第一个资产
            </Button>
          </Empty>
        )}
      </Card>

      {/* Add Asset Modal */}
      <Modal
        open={addOpen}
        onCancel={handleCloseAdd}
        onOk={handleAddSubmit}
        okText={sourceMode === "upload" ? "上传并登记" : "登记资产"}
        cancelText="取消"
        confirmLoading={submitting}
        maskClosable={!submitting}
        width={560}
        title={
          <div className="flex items-center gap-2">
            <span>新增 Brand Kit 资产</span>
            <Tag color="default" className="!m-0 !text-[11px]">
              {ossEnabled ? "阿里云 OSS" : "本地存储"}
            </Tag>
          </div>
        }
      >
        <div className="space-y-4 pt-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-neutral-600">
              资产文件 <span className="text-red-500">*</span>
            </span>
            <Segmented
              size="small"
              value={sourceMode}
              onChange={setSourceMode}
              options={[
                {
                  label: ossEnabled ? "选择文件直传 OSS" : "选择本地文件上传",
                  value: "upload",
                },
                { label: "填写本机路径", value: "local" },
              ]}
            />
          </div>

          {sourceMode === "upload" ? (
            selectedFile ? (
              <div className="flex items-center justify-between rounded-lg border border-neutral-200 bg-neutral-50 px-3.5 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <FileOutlined className="text-base text-neutral-600" />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-neutral-900">
                      {selectedFile.name}
                    </div>
                    <div className="text-xs text-neutral-400">
                      {formatBytes(selectedFile.size)}
                    </div>
                  </div>
                </div>
                <Button
                  size="small"
                  type="text"
                  danger
                  icon={<DeleteOutlined />}
                  onClick={() => setSelectedFile(null)}
                >
                  重选
                </Button>
              </div>
            ) : (
              <Upload.Dragger
                maxCount={1}
                showUploadList={false}
                beforeUpload={(file) => {
                  setSelectedFile(file);
                  if (!name) setName(file.name.replace(/\.[^.]+$/, ""));
                  setKind(guessKindFromFilename(file.name));
                  return false;
                }}
              >
                <p className="mb-1 text-2xl text-neutral-400">
                  <CloudUploadOutlined />
                </p>
                <p className="mb-0.5 text-sm font-medium text-neutral-800">
                  点击或拖拽资产文件到此处
                </p>
                <p className="m-0 text-xs text-neutral-400">
                  支持 .glb 3D 模型、音色/音效、图片、参考视频等，自动识别资产类型
                </p>
              </Upload.Dragger>
            )
          ) : (
            <Input
              value={filePath}
              onChange={(e) => setFilePath(e.target.value)}
              placeholder="/Volumes/.../model.glb 或音频/图片绝对路径"
            />
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-neutral-600">
                资产类型
              </label>
              <Select
                value={kind}
                onChange={setKind}
                className="w-full"
                options={Object.entries(ASSET_KIND_LABELS).map(([k, v]) => ({
                  value: k,
                  label: v,
                }))}
              />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-medium text-neutral-600">
                资产名称 <span className="text-red-500">*</span>
              </label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="如：人体经络 3D 模型 / 钱陈主讲音色参考"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-neutral-600">
              使用说明 / 给 AI 的触发规则（可选）
            </label>
            <Input.TextArea
              rows={3}
              value={usageNote}
              onChange={(e) => setUsageNote(e.target.value)}
              placeholder="说明该资产的适用场景与复用规则（如：所有经络流光镜头优先复用此基模）"
            />
          </div>
        </div>
      </Modal>

      {/* Asset Preview Modal */}
      <Modal
        open={Boolean(previewAsset)}
        onCancel={() => setPreviewAsset(null)}
        width={820}
        destroyOnHidden
        title={
          previewAsset ? (
            <div>
              <div className="text-[15px] font-semibold">
                {previewAsset.name}
              </div>
              <div className="text-xs font-normal text-neutral-500">
                {ASSET_KIND_LABELS[previewAsset.kind] || previewAsset.kind}
                {previewAsset.byteSize
                  ? ` · ${formatBytes(previewAsset.byteSize)}`
                  : ""}
                {previewAsset.usageNote ? ` · ${previewAsset.usageNote}` : ""}
              </div>
            </div>
          ) : null
        }
        footer={
          previewAsset ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="max-w-md truncate font-mono text-[11px] text-neutral-400">
                {previewType === "3d"
                  ? "鼠标左键拖拽旋转 · 滚轮缩放 · 右键平移"
                  : previewAsset.storageKey}
              </span>
              <Space>
                <Button
                  icon={<DownloadOutlined />}
                  href={previewUrl}
                  download={previewAsset.name}
                  target="_blank"
                >
                  下载原文件
                </Button>
                <Button onClick={() => setPreviewAsset(null)}>关闭</Button>
              </Space>
            </div>
          ) : null
        }
      >
        {previewAsset ? (
          previewType === "3d" ? (
            <div className="flex h-[62vh] w-full items-center justify-center overflow-hidden rounded-lg bg-neutral-900 text-sm text-neutral-400">
              {mvError ? (
                <span>{mvError}</span>
              ) : mvReady ? (
                <model-viewer
                  src={previewUrl}
                  alt={previewAsset.name}
                  camera-controls=""
                  auto-rotate=""
                  shadow-intensity="1"
                  exposure="1.05"
                  style={{
                    width: "100%",
                    height: "100%",
                    background: "#141414",
                  }}
                />
              ) : (
                <span>正在加载 3D 模型预览...</span>
              )}
            </div>
          ) : previewType === "image" ? (
            <div className="flex max-h-[68vh] items-center justify-center overflow-hidden rounded-lg bg-neutral-950 p-2">
              <Image
                src={previewUrl}
                alt={previewAsset.name}
                style={{ maxHeight: "64vh", objectFit: "contain" }}
              />
            </div>
          ) : previewType === "video" ? (
            <video
              src={previewUrl}
              controls
              autoPlay
              className="block max-h-[68vh] w-full rounded-lg bg-black"
            />
          ) : previewType === "audio" ? (
            <div className="flex items-center justify-center rounded-lg bg-neutral-950 px-6 py-10">
              <audio
                src={previewUrl}
                controls
                autoPlay
                className="w-full max-w-lg"
              />
            </div>
          ) : previewType === "text" ? (
            <pre className="max-h-[64vh] overflow-auto whitespace-pre-wrap rounded-lg border border-neutral-200 bg-neutral-50 p-4 font-mono text-xs">
              {textContent}
            </pre>
          ) : (
            <Empty
              description={`该文件类型为 ${previewAsset.mimeType || "二进制文件"}，请点击下方下载查看`}
            />
          )
        ) : null}
      </Modal>
    </>
  );
}
