import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  App as AntdApp,
  Button,
  Card,
  Empty,
  Image,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Slider,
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
  ThunderboltOutlined,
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

const SPEED_PRESETS = [0.9, 1.0, 1.05, 1.1, 1.15, 1.2];
const BASE_REF_CPS = 3.95;

export function BrandKitPanel({
  scope,
  scopeId,
  title,
  assets = [],
  ossEnabled = false,
  voiceConfig = null,
  onSaveVoiceConfig = null,
  onChanged,
}) {
  const { message } = AntdApp.useApp();

  // Filter state
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState("all");

  // Add Modal state
  const [addOpen, setAddOpen] = useState(false);
  const [kind, setKind] = useState("model_3d");
  const [name, setName] = useState("");
  const [usageNote, setUsageNote] = useState("");
  const [selectedFile, setSelectedFile] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  // Preview Modal state
  const [previewAsset, setPreviewAsset] = useState(null);
  const [mvReady, setMvReady] = useState(false);
  const [mvError, setMvError] = useState("");
  const [textContent, setTextContent] = useState("");

  // Audio speed preview & global voiceConfig editor state
  const modalAudioRef = useRef(null);
  const cardAudioRefs = useRef({});
  const [cardRates, setCardRates] = useState({});
  const [previewRate, setPreviewRate] = useState(1.0);
  const [vcSpeedRate, setVcSpeedRate] = useState(1.0);
  const [vcTargetCps, setVcTargetCps] = useState(3.95);
  const [vcMinCps, setVcMinCps] = useState(3.7);
  const [vcMaxDurationFactor, setVcMaxDurationFactor] = useState(1.05);
  const [vcBenchmark, setVcBenchmark] = useState("");
  const [vcNote, setVcNote] = useState("");
  const [savingVoice, setSavingVoice] = useState(false);

  // Alibaba Cloud Bailian CosyVoice cloud TTS state
  const [ttsStatus, setTtsStatus] = useState(null);
  const [ttsModel, setTtsModel] = useState("cosyvoice-v3.5-plus");
  const [ttsCloning, setTtsCloning] = useState(false);
  const [ttsSampleText, setTtsSampleText] = useState(
    "一切有为法，如梦幻泡影。我们用云端复刻音色试听一下自然语速与停顿。",
  );
  const [ttsSynthesizing, setTtsSynthesizing] = useState(false);
  const [ttsResult, setTtsResult] = useState(null);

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
    } else if (ptype === "audio") {
      const cfg = voiceConfig || {};
      const initRate = Number(cfg.speedRate) || 1.0;
      setPreviewRate(initRate);
      setVcSpeedRate(initRate);
      setVcTargetCps(Number(cfg.targetCharsPerSec) || 3.95);
      setVcMinCps(Number(cfg.minCharsPerSec) || 3.7);
      setVcMaxDurationFactor(Number(cfg.maxDurationFactor) || 1.05);
      setVcBenchmark(
        cfg.benchmark ||
          "金刚经 EP04（实测 3.95 字/秒 · 237 字/分，duration_factor=1.0）",
      );
      setVcNote(
        cfg.note ||
          "以原声自然语速（1.0x）和 EP04 节奏为全局基准；严禁在 index-voice-controls.json 中使用超过 1.05 的 duration_factor 拉慢语速。",
      );
      setTtsModel(cfg.cosyVoiceModel || "cosyvoice-v3.5-plus");
      setTtsResult(null);
      if (scope === "persona" && previewAsset.kind === "voice") {
        api("/api/tts/status")
          .then((st) => {
            setTtsStatus(st);
            if (st?.activeModel) setTtsModel(st.activeModel);
          })
          .catch(() => setTtsStatus(null));
      }
    }
  }, [previewAsset, voiceConfig, scope]);

  async function handleCloneCosyVoice() {
    if (!previewAsset) return;
    setTtsCloning(true);
    try {
      const res = await api("/api/tts/voices/clone", "POST", {
        assetId: previewAsset.id,
        model: ttsModel,
        saveToPersona: true,
      });
      message.success(
        res.cached
          ? `已命中缓存音色：${res.voiceId}`
          : `云端音色复刻完成：${res.voiceId}`,
      );
      const st = await api("/api/tts/status").catch(() => null);
      if (st) setTtsStatus(st);
      await onChanged?.();
    } catch (err) {
      message.error(err.message);
    } finally {
      setTtsCloning(false);
    }
  }

  async function handleSynthesizePreview() {
    if (!previewAsset) return;
    if (!ttsSampleText.trim()) return message.warning("请输入试听文本");
    setTtsSynthesizing(true);
    try {
      const res = await api("/api/tts/synthesize", "POST", {
        text: ttsSampleText.trim(),
        assetId: previewAsset.id,
        model: ttsModel,
        rate: Number(vcSpeedRate) || 1.0,
        saveToPersona: true,
      });
      setTtsResult(res);
      message.success(
        `云端合成完成（${res.durationSeconds ?? "-"}s · ${res.charsPerSec ?? "-"} 字/秒）`,
      );
      const st = await api("/api/tts/status").catch(() => null);
      if (st) setTtsStatus(st);
      await onChanged?.();
    } catch (err) {
      message.error(err.message);
    } finally {
      setTtsSynthesizing(false);
    }
  }

  useEffect(() => {
    if (modalAudioRef.current) {
      modalAudioRef.current.playbackRate = previewRate;
      modalAudioRef.current.preservesPitch = true;
    }
  }, [previewRate, previewAsset]);

  function setCardPlaybackRate(assetId, rate) {
    setCardRates((prev) => ({ ...prev, [assetId]: rate }));
    const el = cardAudioRefs.current[assetId];
    if (el) {
      el.playbackRate = rate;
      el.preservesPitch = true;
    }
  }

  async function handleSaveGlobalVoiceConfig() {
    if (!onSaveVoiceConfig || !previewAsset) return;
    setSavingVoice(true);
    try {
      await onSaveVoiceConfig({
        ...(voiceConfig || {}),
        ttsEngine: voiceConfig?.ttsEngine || "IndexTTS-2.5",
        referenceAssetId: previewAsset.id,
        speedRate: Number(vcSpeedRate) || 1.0,
        durationFactor: Number((1 / (Number(vcSpeedRate) || 1.0)).toFixed(2)),
        maxDurationFactor: Number(vcMaxDurationFactor) || 1.05,
        targetCharsPerSec: Number(vcTargetCps) || 3.95,
        minCharsPerSec: Number(vcMinCps) || 3.7,
        maxCharsPerSec: Number(voiceConfig?.maxCharsPerSec) || 4.3,
        benchmark: vcBenchmark.trim(),
        note: vcNote.trim(),
      });
    } catch (err) {
      message.error(err.message);
    } finally {
      setSavingVoice(false);
    }
  }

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
    setKind("model_3d");
    setName("");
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
    if (!selectedFile) {
      return message.warning("请先选择资产文件");
    }
    setSubmitting(true);
    try {
      const up = await uploadFileToOss(selectedFile, {
        kind: "asset",
        scope,
        scopeId,
      });
      const payload = {
        scope,
        scopeId,
        kind,
        name: name.trim(),
        storageDriver: up.storageDriver || (ossEnabled ? "oss" : "local_fs"),
        storageKey: up.storageKey,
        filePath: up.storageDriver === "local_fs" ? up.storageKey : undefined,
        byteSize: up.byteSize,
        contentHash: up.contentHash,
        mimeType: up.mimeType,
        usageNote: usageNote.trim(),
      };
      await api("/api/assets", "POST", payload);
      resetAddForm();
      setAddOpen(false);
      message.success(
        `资产已${ossEnabled ? "上传至 OSS 并" : "保存到本地并"}登记`,
      );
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
                            className="flex w-full flex-col items-center justify-center gap-2 px-4"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="flex items-center gap-2">
                              <CustomerServiceOutlined className="text-xl text-white/80" />
                              {a.kind === "voice" && voiceConfig ? (
                                <span className="rounded-full bg-amber-400/20 px-2 py-0.5 text-[11px] font-medium text-amber-200">
                                  AI 基准 {Number(voiceConfig.speedRate || 1).toFixed(2)}x · {voiceConfig.targetCharsPerSec || 3.95} 字/秒
                                </span>
                              ) : null}
                            </div>
                            <audio
                              ref={(el) => {
                                cardAudioRefs.current[a.id] = el;
                                if (el) {
                                  const r = cardRates[a.id] ?? Number(voiceConfig?.speedRate || 1.0);
                                  el.playbackRate = r;
                                  el.preservesPitch = true;
                                }
                              }}
                              controls
                              preload="metadata"
                              src={mediaUrl}
                              className="h-8 w-full"
                            />
                            <div className="flex flex-wrap items-center justify-center gap-1">
                              {SPEED_PRESETS.map((r) => {
                                const cur = cardRates[a.id] ?? Number(voiceConfig?.speedRate || 1.0);
                                const active = Math.abs(cur - r) < 0.01;
                                return (
                                  <button
                                    key={r}
                                    type="button"
                                    onClick={() => setCardPlaybackRate(a.id, r)}
                                    className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] font-mono transition-colors ${
                                      active
                                        ? "bg-white text-neutral-950 font-semibold"
                                        : "bg-white/10 text-white/75 hover:bg-white/20"
                                    }`}
                                  >
                                    {r}x
                                  </button>
                                );
                              })}
                            </div>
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
                            icon={ptype === "audio" && a.kind === "voice" && onSaveVoiceConfig ? <ThunderboltOutlined /> : <EyeOutlined />}
                            className="!px-1.5 !text-xs !text-neutral-700 hover:!text-neutral-950"
                            onClick={() => setPreviewAsset(a)}
                          >
                            {ptype === "3d"
                              ? "3D 预览"
                              : ptype === "audio" && a.kind === "voice" && onSaveVoiceConfig
                                ? "语速预览与配置"
                                : ptype === "audio"
                                  ? "变速试听"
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
        okText={ossEnabled ? "上传至 OSS 并登记" : "保存到本地并登记"}
        cancelText="取消"
        confirmLoading={submitting}
        maskClosable={!submitting}
        width={560}
        title={
          <div className="flex items-center gap-2">
            <span>新增 Brand Kit 资产</span>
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
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-neutral-600">
              资产文件 <span className="text-red-500">*</span>
            </span>
            <span className="text-[11px] text-neutral-400">
              {ossEnabled
                ? "已开启 OSS，选中文件后自动直传云端"
                : "未开启 OSS，选中文件后自动保存至本地路径"}
            </span>
          </div>

          {selectedFile ? (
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
            <div className="space-y-4">
              <div className="rounded-xl bg-neutral-950 px-6 py-6 text-white">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-white/70">
                    原声参考实时变速试听（保持音高不变）
                  </span>
                  <span className="rounded-full bg-white/10 px-2.5 py-0.5 font-mono text-xs font-semibold text-amber-300">
                    {previewRate.toFixed(2)}x · 预估约 {(BASE_REF_CPS * previewRate).toFixed(2)} 字/秒（{Math.round(BASE_REF_CPS * previewRate * 60)} 字/分）
                  </span>
                </div>
                <audio
                  ref={modalAudioRef}
                  src={previewUrl}
                  controls
                  autoPlay
                  onLoadedMetadata={(e) => {
                    e.currentTarget.playbackRate = previewRate;
                    e.currentTarget.preservesPitch = true;
                  }}
                  className="w-full"
                />
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <div className="flex flex-wrap gap-1.5">
                    {SPEED_PRESETS.map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => {
                          setPreviewRate(r);
                          setVcSpeedRate(r);
                          setVcTargetCps(Number((BASE_REF_CPS * r).toFixed(2)));
                        }}
                        className={`cursor-pointer rounded-md px-2.5 py-1 font-mono text-xs transition-colors ${
                          Math.abs(previewRate - r) < 0.01
                            ? "bg-white text-neutral-950 font-semibold"
                            : "bg-white/10 text-white/80 hover:bg-white/20"
                        }`}
                      >
                        {r}x
                      </button>
                    ))}
                  </div>
                  <div className="min-w-[180px] flex-1 px-2">
                    <Slider
                      min={0.8}
                      max={1.4}
                      step={0.05}
                      value={previewRate}
                      tooltip={{ formatter: (v) => `${Number(v).toFixed(2)}x` }}
                      onChange={(v) => {
                        setPreviewRate(v);
                        setVcSpeedRate(v);
                        setVcTargetCps(Number((BASE_REF_CPS * v).toFixed(2)));
                      }}
                    />
                  </div>
                </div>
              </div>

              {scope === "persona" && previewAsset.kind === "voice" && onSaveVoiceConfig ? (
                <div className="rounded-xl border border-neutral-200 bg-neutral-50/70 p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-neutral-900">
                        全局 AI 配音语速基准（通过 MCP 下发给所有视频制作任务）
                      </div>
                      <div className="text-xs text-neutral-500">
                        此音频为原声参考；下方配置定义 AI 克隆配音时的目标倍速、语速下限与 duration_factor 红线。
                      </div>
                    </div>
                    <Button
                      type="primary"
                      size="small"
                      loading={savingVoice}
                      onClick={handleSaveGlobalVoiceConfig}
                    >
                      保存为全局语速配置
                    </Button>
                  </div>

                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div>
                      <label className="mb-1 block text-xs text-neutral-500">
                        目标倍速 (speedRate)
                      </label>
                      <InputNumber
                        size="small"
                        min={0.8}
                        max={1.4}
                        step={0.05}
                        value={vcSpeedRate}
                        onChange={(v) => {
                          const val = Number(v) || 1.0;
                          setVcSpeedRate(val);
                          setPreviewRate(val);
                          setVcTargetCps(Number((BASE_REF_CPS * val).toFixed(2)));
                        }}
                        addonAfter="x"
                        className="w-full"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs text-neutral-500">
                        目标语速 (字/秒)
                      </label>
                      <InputNumber
                        size="small"
                        min={2.5}
                        max={6.0}
                        step={0.05}
                        value={vcTargetCps}
                        onChange={(v) => setVcTargetCps(Number(v) || 3.95)}
                        className="w-full"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs text-neutral-500">
                        最低语速警戒 (字/秒)
                      </label>
                      <InputNumber
                        size="small"
                        min={2.0}
                        max={5.0}
                        step={0.05}
                        value={vcMinCps}
                        onChange={(v) => setVcMinCps(Number(v) || 3.7)}
                        className="w-full"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs text-neutral-500">
                        duration_factor 上限
                      </label>
                      <InputNumber
                        size="small"
                        min={0.8}
                        max={1.2}
                        step={0.05}
                        value={vcMaxDurationFactor}
                        onChange={(v) => setVcMaxDurationFactor(Number(v) || 1.05)}
                        className="w-full"
                      />
                    </div>
                  </div>

                  <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs text-neutral-500">
                        标杆参考集
                      </label>
                      <Input
                        size="small"
                        value={vcBenchmark}
                        onChange={(e) => setVcBenchmark(e.target.value)}
                        placeholder="如：金刚经 EP04（实测 3.95 字/秒）"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs text-neutral-500">
                        给 AI 的语速执行规范
                      </label>
                      <Input
                        size="small"
                        value={vcNote}
                        onChange={(e) => setVcNote(e.target.value)}
                        placeholder="如：禁止使用 duration_factor > 1.05 拉慢语速"
                      />
                    </div>
                  </div>
                </div>
              ) : null}

              {scope === "persona" && previewAsset.kind === "voice" ? (
                <div className="rounded-xl border border-neutral-200 bg-white p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
                        <span>阿里云百炼 CosyVoice 云端配音</span>
                        <Tag
                          color={ttsStatus?.configured ? "green" : "orange"}
                          className="!m-0 !text-[11px]"
                        >
                          {ttsStatus?.configured
                            ? `已配置 · ${ttsStatus.region === "singapore" ? "新加坡" : "北京"}`
                            : "未配置 DASHSCOPE_API_KEY"}
                        </Tag>
                      </div>
                      <div className="text-xs text-neutral-500">
                        替代本地 IndexTTS-2.5：一次复刻保存 voice_id，跨机器通过 MCP 直接输入文本出配音。
                      </div>
                    </div>
                    <Space size={6}>
                      <Select
                        size="small"
                        value={ttsModel}
                        onChange={setTtsModel}
                        className="w-44"
                        options={(
                          ttsStatus?.models || [
                            "cosyvoice-v3.5-plus",
                            "cosyvoice-v3.5-flash",
                            "cosyvoice-v3-flash",
                          ]
                        ).map((m) => ({ value: m, label: m }))}
                      />
                      <Button
                        size="small"
                        type="primary"
                        loading={ttsCloning}
                        disabled={!ttsStatus?.configured}
                        onClick={handleCloneCosyVoice}
                      >
                        复刻云端音色
                      </Button>
                    </Space>
                  </div>

                  {ttsStatus?.activeVoiceId || voiceConfig?.cosyVoiceId ? (
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs">
                      <span className="text-emerald-800">
                        当前已绑定云端音色：
                        <code className="ml-1 rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-emerald-900">
                          {ttsStatus?.activeVoiceId || voiceConfig?.cosyVoiceId}
                        </code>
                      </span>
                      <span className="text-emerald-700">
                        模型：{ttsStatus?.activeModel || voiceConfig?.cosyVoiceModel || ttsModel}
                      </span>
                    </div>
                  ) : null}

                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <Input
                        size="small"
                        value={ttsSampleText}
                        onChange={(e) => setTtsSampleText(e.target.value)}
                        placeholder="输入一句口播稿测试云端合成效果（自动应用正音词库）..."
                      />
                      <Button
                        size="small"
                        loading={ttsSynthesizing}
                        disabled={!ttsStatus?.configured}
                        onClick={handleSynthesizePreview}
                      >
                        云端试听
                      </Button>
                    </div>
                    {ttsResult?.audioUrl ? (
                      <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-2.5">
                        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-neutral-600">
                          <span>
                            时长 {ttsResult.durationSeconds ?? "-"}s · {ttsResult.charCount} 字 · 实测{" "}
                            <strong>{ttsResult.charsPerSec ?? "-"} 字/秒</strong>
                            {ttsResult.usedSsml ? " · 已启用 SSML 正音" : ""}
                          </span>
                          <Tag
                            color={
                              ttsResult.speechRateBenchmark?.status === "ok"
                                ? "green"
                                : ttsResult.speechRateBenchmark?.status === "too_slow"
                                  ? "red"
                                  : "gold"
                            }
                            className="!m-0 !text-[10px]"
                          >
                            {ttsResult.speechRateBenchmark?.status === "ok"
                              ? "语速达标"
                              : ttsResult.speechRateBenchmark?.status === "too_slow"
                                ? "偏慢"
                                : ttsResult.speechRateBenchmark?.status === "too_fast"
                                  ? "偏快"
                                  : "已合成"}
                          </Tag>
                        </div>
                        <audio
                          key={ttsResult.audioUrl}
                          src={ttsResult.audioUrl}
                          controls
                          autoPlay
                          className="h-8 w-full"
                        />
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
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
