import React, { useEffect, useMemo, useState } from "react";
import {
  App as AntdApp,
  Button,
  Card,
  Checkbox,
  Collapse,
  DatePicker,
  Input,
  Radio,
  Space,
  Tag,
} from "antd";
import {
  CheckOutlined,
  ClockCircleOutlined,
  ExportOutlined,
  ReloadOutlined,
  SendOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import { VIDEO_PLATFORM_LIST, api, formatBytes } from "../api.js";
import { PlatformLogo } from "./PlatformBadges.jsx";

const STATE_CONFIG = {
  absent: { label: "未同步", color: "default" },
  ready: { label: "待填充", color: "gold" },
  queued: { label: "等待推送", color: "processing" },
  opening: { label: "打开中", color: "processing" },
  uploading: { label: "上传中", color: "processing" },
  filling: { label: "填写中", color: "processing" },
  saving: { label: "保存中", color: "processing" },
  submitting: { label: "提交定时中", color: "processing" },
  draft_ready: { label: "草稿已存", color: "cyan" },
  schedule_ready: { label: "定时已写入", color: "blue" },
  scheduled: { label: "定时已提交", color: "green" },
  schedule_unconfirmed: { label: "待核对定时", color: "orange" },
  needs_attention: { label: "待处理", color: "orange" },
  failed: { label: "未完成", color: "red" },
  published: { label: "已发布", color: "green" },
};

const STATE_PRIORITY = [
  "scheduled",
  "schedule_unconfirmed",
  "submitting",
  "schedule_ready",
  "draft_ready",
  "saving",
  "filling",
  "uploading",
  "opening",
  "queued",
  "ready",
  "needs_attention",
  "failed",
];

const BUSY_STATES = new Set([
  "queued",
  "opening",
  "uploading",
  "filling",
  "saving",
  "submitting",
]);

const DONE_STATES = new Set([
  "published",
  "scheduled",
  "schedule_ready",
  "draft_ready",
]);

function formatLocalIso(dateObj) {
  if (!dateObj) return undefined;
  const d = dateObj instanceof Date ? dateObj : dateObj.toDate();
  const pad = (n) => String(n).padStart(2, "0");
  const offsetMin = -d.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const absOff = Math.abs(offsetMin);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:00` +
    `${sign}${pad(Math.floor(absOff / 60))}:${pad(absOff % 60)}`
  );
}

function resolveChannelRecord(episode, platformId) {
  const publishes = episode?.publishes || [];
  const manualAt = episode?.platformOverrides?.published?.[platformId] || "";

  let bestPub = null;
  let bestResult = null;
  let bestRank = 999;

  for (const pub of publishes) {
    const hasInResults = Boolean(pub.job?.results?.[platformId]);
    const hasInList =
      Array.isArray(pub.platforms) && pub.platforms.includes(platformId);
    if (!hasInResults && !hasInList) continue;

    const r = pub.job?.results?.[platformId] || {
      state: pub.scheduleAt ? "scheduled" : "ready",
      message: "",
    };
    const rank = STATE_PRIORITY.indexOf(r.state);
    const effectiveRank = rank === -1 ? 500 : rank;

    if (!bestPub || effectiveRank < bestRank) {
      bestPub = pub;
      bestResult = r;
      bestRank = effectiveRank;
    }
  }

  return {
    platformId,
    published: Boolean(manualAt),
    publishedAt: typeof manualAt === "string" ? manualAt : "",
    pub: bestPub,
    result: bestResult,
    state: manualAt ? "published" : bestResult?.state || "absent",
    scheduleAt: bestResult?.scheduledAt || bestPub?.scheduleAt || "",
    message: bestResult?.message || "",
    updatedAt: bestResult?.updatedAt || bestPub?.createdAt || "",
  };
}

export function EpisodePublishPanel({
  episode,
  persona,
  activeVideo,
  onReloadEpisode,
  onReloadAll,
  onTogglePublished,
}) {
  const { message } = AntdApp.useApp();

  const [selectedPlatforms, setSelectedPlatforms] = useState([]);
  const [pubMode, setPubMode] = useState("immediate"); // "immediate" | "schedule"
  const [pubScheduleDate, setPubScheduleDate] = useState(null);
  const [pubCollection, setPubCollection] = useState("");
  const [pubStage, setPubStage] = useState(false);
  const [pubSubmitScheduled, setPubSubmitScheduled] = useState(true);
  const [pubAiGenerated, setPubAiGenerated] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [busyPlatform, setBusyPlatform] = useState(null);
  const [refreshing, setRefreshing] = useState(false);

  const channelRows = useMemo(
    () =>
      VIDEO_PLATFORM_LIST.map((p) => {
        const record = resolveChannelRecord(episode, p.id);
        const selectable =
          !record.published &&
          !DONE_STATES.has(record.state) &&
          !BUSY_STATES.has(record.state);
        return { ...p, record, selectable };
      }),
    [episode],
  );

  const selectableIds = useMemo(
    () => channelRows.filter((c) => c.selectable).map((c) => c.id),
    [channelRows],
  );

  // Sync defaults from persona & pre-select default unpublished platforms when episode changes
  useEffect(() => {
    const cfg = persona?.publishConfig || {};
    setPubStage(cfg.defaultMode === "stage");
    setPubSubmitScheduled(
      cfg.defaultSubmitScheduled !== undefined
        ? Boolean(cfg.defaultSubmitScheduled)
        : true,
    );
    setPubAiGenerated(Boolean(cfg.defaultAiGenerated));
    const col = Object.values(cfg.channels || {}).find(
      (c) => c?.collection,
    )?.collection;
    if (col) setPubCollection(col);

    const defaults = Array.isArray(cfg.defaultPlatforms)
      ? cfg.defaultPlatforms.filter((id) => id !== "wechat")
      : ["xiaohongshu", "douyin"];
    setSelectedPlatforms(defaults.filter((id) => selectableIds.includes(id)));
  }, [episode?.id, persona]);

  // Drop platforms from selection once they become published/done
  useEffect(() => {
    setSelectedPlatforms((prev) =>
      prev.filter((id) => selectableIds.includes(id)),
    );
  }, [selectableIds]);

  function toggleSelect(platformId, checked) {
    setSelectedPlatforms((prev) => {
      if (checked) return prev.includes(platformId) ? prev : [...prev, platformId];
      return prev.filter((id) => id !== platformId);
    });
  }

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await onReloadEpisode?.();
      await onReloadAll?.();
      message.success("已刷新各频道最新状态");
    } catch (e) {
      message.error(e.message);
    } finally {
      setRefreshing(false);
    }
  }

  async function handleOpen(jobId, platform) {
    try {
      await api(
        `/jobs/${encodeURIComponent(jobId)}/open/${encodeURIComponent(platform)}`,
        "POST",
        {},
      );
      message.success("已通知 Chrome 扩展打开平台发布页");
    } catch (e) {
      message.error(e.message);
    }
  }

  async function handleRetry(jobId, platform) {
    setBusyPlatform(platform);
    try {
      await api(
        `/jobs/${encodeURIComponent(jobId)}/retry/${encodeURIComponent(platform)}`,
        "POST",
        {},
      );
      await onReloadEpisode?.();
      await onReloadAll?.();
      message.success("已重新派发该频道");
    } catch (e) {
      message.error(e.message);
    } finally {
      setBusyPlatform(null);
    }
  }

  async function handlePublishSelected(e) {
    e.preventDefault();
    if (!episode) return;
    if (!selectedPlatforms.length) {
      return message.warning("请先在上方勾选要发布的频道");
    }
    if (pubMode === "schedule" && !pubScheduleDate) {
      return message.warning("请选择定时发布时间");
    }
    setSubmitting(true);
    try {
      const scheduleAt =
        pubMode === "schedule" ? formatLocalIso(pubScheduleDate) : undefined;
      const res = await api(
        `/api/episodes/${encodeURIComponent(episode.id)}/publish`,
        "POST",
        {
          platforms: selectedPlatforms,
          scheduleAt,
          collection: pubCollection.trim() || undefined,
          stage: pubStage,
          submitScheduled: pubMode === "schedule" ? pubSubmitScheduled : false,
          aiGenerated: pubAiGenerated,
        },
      );
      await onReloadEpisode?.();
      await onReloadAll?.();
      message.success(`已提交发布（任务 ${res.job.id.slice(0, 8)}）`);
    } catch (err) {
      message.error(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  const publishedCount = channelRows.filter(
    (c) => c.record.published || DONE_STATES.has(c.record.state),
  ).length;
  const allSelectableChecked =
    selectableIds.length > 0 &&
    selectableIds.every((id) => selectedPlatforms.includes(id));

  return (
    <div className="max-w-4xl space-y-4">
      <Card
        title={
          <div className="flex flex-wrap items-center gap-2.5">
            <span>各媒体频道发布</span>
            <span className="text-xs font-normal text-neutral-400">
              已同步/发布 {publishedCount} / {channelRows.length}
            </span>
          </div>
        }
        extra={
          <Space size={8}>
            {activeVideo ? (
              <Tag color="green" className="!m-0">
                v{activeVideo.versionNo} · {formatBytes(activeVideo.byteSize)}
              </Tag>
            ) : (
              <Tag color="orange" className="!m-0">
                尚未选用视频
              </Tag>
            )}
            <Button
              size="small"
              icon={<ReloadOutlined spin={refreshing} />}
              onClick={handleRefresh}
            >
              刷新
            </Button>
          </Space>
        }
      >
        {/* Select-all strip */}
        {selectableIds.length > 0 ? (
          <div className="mb-2 flex items-center justify-between border-b border-neutral-100 pb-2 text-xs text-neutral-500">
            <Checkbox
              checked={allSelectableChecked}
              indeterminate={
                selectedPlatforms.length > 0 && !allSelectableChecked
              }
              onChange={(e) =>
                setSelectedPlatforms(e.target.checked ? selectableIds : [])
              }
            >
              <span className="text-xs text-neutral-500">
                全选未发布频道 ({selectableIds.length})
              </span>
            </Checkbox>
            <span>勾选下方未发布或未成功的频道后，在底部一键推送</span>
          </div>
        ) : null}

        {/* Unified channel rows */}
        <div className="divide-y divide-neutral-100">
          {channelRows.map(({ id, label, record, selectable }) => {
            const cfg = STATE_CONFIG[record.state] || {
              label: record.state,
              color: "default",
            };
            const isBusy = busyPlatform === id || BUSY_STATES.has(record.state);
            const canOpen =
              Boolean(record.pub?.jobId) &&
              [
                "ready",
                "draft_ready",
                "schedule_ready",
                "needs_attention",
                "schedule_unconfirmed",
              ].includes(record.state);
            const canRetry =
              Boolean(record.pub?.jobId) &&
              ["failed", "needs_attention"].includes(record.state);
            const checked = selectedPlatforms.includes(id);

            return (
              <div
                key={id}
                className={`flex flex-wrap items-center justify-between gap-3 py-2.5 transition-colors ${
                  record.published
                    ? "-mx-2 rounded-lg bg-emerald-50/35 px-2"
                    : checked
                      ? "-mx-2 rounded-lg bg-neutral-50/80 px-2"
                      : ""
                }`}
              >
                {/* Left: Checkbox + Logo + Name */}
                <div className="flex w-36 shrink-0 items-center gap-2.5">
                  <Checkbox
                    checked={checked}
                    disabled={!selectable}
                    onChange={(e) => toggleSelect(id, e.target.checked)}
                  />
                  <PlatformLogo platform={id} size={22} />
                  <span className="text-sm font-medium text-neutral-900">
                    {label}
                  </span>
                </div>

                {/* Middle: Status + Schedule time + Message */}
                <div className="min-w-[200px] flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Tag
                      color={cfg.color}
                      icon={
                        isBusy ? (
                          <SyncOutlined spin />
                        ) : record.state === "published" ? (
                          <CheckOutlined />
                        ) : record.scheduleAt ? (
                          <ClockCircleOutlined />
                        ) : null
                      }
                      className="!m-0"
                    >
                      {cfg.label}
                    </Tag>

                    {record.scheduleAt ? (
                      <span className="text-xs font-medium text-neutral-600">
                        定时 {record.scheduleAt.slice(0, 16).replace("T", " ")}
                      </span>
                    ) : null}

                    {record.published && record.publishedAt ? (
                      <span className="text-xs text-neutral-400">
                        {record.publishedAt.slice(0, 10)}
                      </span>
                    ) : null}

                    {record.message ? (
                      <span className="text-xs text-neutral-500">
                        {record.message}
                      </span>
                    ) : null}
                  </div>
                </div>

                {/* Right: Minimal contextual actions */}
                <div className="flex shrink-0 items-center gap-1.5">
                  {canOpen ? (
                    <Button
                      size="small"
                      icon={<ExportOutlined />}
                      onClick={() => handleOpen(record.pub.jobId, id)}
                    >
                      {record.state === "draft_ready"
                        ? "打开草稿"
                        : record.state === "schedule_ready"
                          ? "打开定时页"
                          : "打开发布页"}
                    </Button>
                  ) : null}

                  {canRetry ? (
                    <Button
                      size="small"
                      loading={busyPlatform === id}
                      onClick={() => handleRetry(record.pub.jobId, id)}
                    >
                      重试
                    </Button>
                  ) : null}

                  <Button
                    size="small"
                    type={record.published ? "primary" : "text"}
                    ghost={record.published}
                    className={
                      record.published
                        ? "!border-emerald-500 !text-emerald-600 hover:!border-emerald-600 hover:!text-emerald-700"
                        : "!text-neutral-500 hover:!text-neutral-900"
                    }
                    onClick={() => onTogglePublished?.(id, !record.published)}
                  >
                    {record.published ? "已发" : "记下"}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>

        {/* Unified Compact Action Bar */}
        <form
          onSubmit={handlePublishSelected}
          className="mt-4 space-y-3 border-t border-neutral-100 pt-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Radio.Group
              value={pubMode}
              onChange={(e) => setPubMode(e.target.value)}
              options={[
                { label: "立即发布", value: "immediate" },
                { label: "定时发布（写入平台原生定时）", value: "schedule" },
              ]}
            />

            {pubMode === "schedule" ? (
              <Space wrap size={10}>
                <DatePicker
                  size="small"
                  showTime={{ format: "HH:mm" }}
                  format="YYYY-MM-DD HH:mm"
                  placeholder="选择平台定时时间"
                  value={pubScheduleDate}
                  onChange={setPubScheduleDate}
                />
                <Checkbox
                  checked={pubSubmitScheduled}
                  onChange={(e) => setPubSubmitScheduled(e.target.checked)}
                >
                  <span className="text-xs">自动提交平台定时</span>
                </Checkbox>
              </Space>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <Space wrap size={12}>
              <Input
                size="small"
                value={pubCollection}
                onChange={(e) => setPubCollection(e.target.value)}
                placeholder="合集名称（可选）"
                className="w-40"
              />
              <Checkbox
                checked={pubStage}
                onChange={(e) => setPubStage(e.target.checked)}
              >
                <span className="text-xs text-neutral-600">仅交接侧栏</span>
              </Checkbox>
              <Checkbox
                checked={pubAiGenerated}
                onChange={(e) => setPubAiGenerated(e.target.checked)}
              >
                <span className="text-xs text-neutral-600">含 AI 生成内容</span>
              </Checkbox>
            </Space>

            <Button
              type="primary"
              htmlType="submit"
              icon={<SendOutlined />}
              disabled={!activeVideo || selectedPlatforms.length === 0}
              loading={submitting}
            >
              {pubMode === "schedule"
                ? `设置平台定时 (${selectedPlatforms.length})`
                : `立即发布 (${selectedPlatforms.length})`}
            </Button>
          </div>
        </form>
      </Card>

      {/* Collapsible raw job log */}
      {episode?.publishes?.length ? (
        <Collapse
          size="small"
          items={[
            {
              key: "history",
              label: `底层推送记录 (${episode.publishes.length} 次)`,
              children: (
                <div className="divide-y divide-neutral-100">
                  {episode.publishes.map((pub) => (
                    <div
                      key={pub.id}
                      className="flex items-start justify-between gap-3 py-2.5 text-xs first:pt-0 last:pb-0"
                    >
                      <div className="space-y-1">
                        <div className="font-medium text-neutral-800">
                          任务 {pub.jobId.slice(0, 8)} ·{" "}
                          {pub.scheduleAt
                            ? `平台定时 ${pub.scheduleAt.slice(0, 16).replace("T", " ")}`
                            : pub.mode === "stage"
                              ? "侧栏交接"
                              : "立即推送"}
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {Object.entries(pub.job?.results || {}).map(
                            ([plat, r]) => (
                              <Tag key={plat} className="!m-0">
                                {plat}:{" "}
                                {STATE_CONFIG[r.state]?.label || r.state}
                              </Tag>
                            ),
                          )}
                        </div>
                      </div>
                      <span className="shrink-0 text-neutral-400">
                        {pub.createdAt.slice(0, 16).replace("T", " ")}
                      </span>
                    </div>
                  ))}
                </div>
              ),
            },
          ]}
        />
      ) : null}
    </div>
  );
}
