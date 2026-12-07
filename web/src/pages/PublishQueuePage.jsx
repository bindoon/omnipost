import React from "react";
import { App as AntdApp, Button, Card, Empty, Tag } from "antd";
import { ReloadOutlined, SyncOutlined } from "@ant-design/icons";
import {
  JOB_STATE_META,
  PLATFORM_LABELS,
  api,
  isJobActive,
  openJobPlatform,
  retryable,
  shownMessage,
} from "../api.js";

export function PublishQueuePage({ jobs = [], health, onReloadAll }) {
  const { message } = AntdApp.useApp();

  async function handleOpen(job, platform, result) {
    try {
      const out = await openJobPlatform({
        jobId: job.id,
        platform,
        result,
        health,
        kind: job.kind || "video",
      });
      if (out.via === "extension") {
        message.success(
          `已通知 Chrome 扩展打开${PLATFORM_LABELS[platform] || platform}页面`,
        );
      } else {
        message.info(
          `已在新标签页打开${PLATFORM_LABELS[platform] || platform}，可在页面右上角点击 Omnipost 扩展一键填充`,
        );
      }
    } catch (e) {
      message.error(e.message);
    }
  }

  async function handleRetry(jobId, platform) {
    try {
      await api(
        `/jobs/${encodeURIComponent(jobId)}/retry/${encodeURIComponent(platform)}`,
        "POST",
        {},
      );
      await onReloadAll?.();
      message.success(
        `已重新派发${PLATFORM_LABELS[platform] || platform}任务`,
      );
    } catch (e) {
      message.error(e.message);
    }
  }

  const runningCount = jobs.filter(isJobActive).length;

  return (
    <div className="h-full overflow-y-auto bg-white px-7 py-6">
      <div className="max-w-4xl">
        <Card
          title={
            <span className="inline-flex items-center gap-2">
              <span>{`发布与定时队列 (${jobs.length})`}</span>
              {runningCount > 0 ? (
                <Tag color="processing" icon={<SyncOutlined spin />}>
                  {runningCount} 条执行中
                </Tag>
              ) : null}
            </span>
          }
          extra={
            <Button
              size="small"
              icon={<ReloadOutlined />}
              onClick={async () => {
                await onReloadAll?.();
                message.success("已刷新最新状态");
              }}
            >
              刷新状态
            </Button>
          }
        >
          {jobs.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="当前还没有发布任务"
            />
          ) : (
            <div className="divide-y divide-neutral-100">
              {jobs.map((j) => (
                <div
                  key={j.id}
                  className="flex items-start justify-between gap-4 py-3.5 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-neutral-900">
                      {j.title || j.id}{" "}
                      <span className="text-xs font-normal text-neutral-400">
                        ({j.kind}
                        {j.schedule?.at
                          ? ` · 平台定时 ${j.schedule.at.slice(0, 16).replace("T", " ")}`
                          : " · 立即推送"}
                        )
                      </span>
                    </div>
                    <div className="mt-2 space-y-1.5">
                      {Object.entries(j.results || {}).map(([plat, r]) => {
                        const meta = JOB_STATE_META[r.state] || {
                          label: r.state,
                          color: "default",
                          active: false,
                        };
                        const platLabel = PLATFORM_LABELS[plat] || plat;
                        const canOpen = [
                          "ready",
                          "draft_ready",
                          "schedule_ready",
                          "needs_attention",
                          "failed",
                        ].includes(r.state);
                        const openLabel =
                          r.state === "draft_ready"
                            ? "打开草稿"
                            : r.state === "schedule_ready"
                              ? "打开定时编辑页"
                              : "打开发布页";
                        return (
                          <div
                            key={plat}
                            className="flex flex-wrap items-center gap-2"
                          >
                            <Tag
                              className="!m-0"
                              color={meta.color}
                              icon={
                                meta.active ? <SyncOutlined spin /> : undefined
                              }
                            >
                              {platLabel}: {meta.label}
                            </Tag>
                            {canOpen ? (
                              <Button
                                size="small"
                                onClick={() => handleOpen(j, plat, r)}
                              >
                                {openLabel}
                              </Button>
                            ) : null}
                            {retryable(r) ? (
                              <Button
                                size="small"
                                onClick={() => handleRetry(j.id, plat)}
                              >
                                重试
                              </Button>
                            ) : null}
                            {r.message ? (
                              <span className="text-xs text-neutral-500">
                                {shownMessage(r.message)}
                              </span>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  <span className="shrink-0 text-xs text-neutral-400">
                    {String(j.createdAt || "").slice(0, 16).replace("T", " ")}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
