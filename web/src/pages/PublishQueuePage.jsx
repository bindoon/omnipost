import React, { useState } from "react";
import { App as AntdApp, Button, Card, Empty, Space, Tag } from "antd";
import {
  CheckCircleOutlined,
  CheckOutlined,
  ExportOutlined,
  ReloadOutlined,
} from "@ant-design/icons";
import { PLATFORM_LIST, api } from "../api.js";
import { PlatformLogo } from "../components/PlatformBadges.jsx";

const PLATFORM_NAMES = Object.fromEntries(
  PLATFORM_LIST.map((p) => [p.id, p.label]),
);

const STATE_LABELS = {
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

export function PublishQueuePage({ jobs = [], health, onReloadAll }) {
  const { message } = AntdApp.useApp();
  const [checkingAll, setCheckingAll] = useState(false);
  const [checkingJobId, setCheckingJobId] = useState(null);

  async function handleRefreshAndCheck() {
    setCheckingAll(true);
    try {
      if (health?.connected && jobs.length > 0) {
        try {
          const res = await api("/jobs/check-published", "POST", {});
          await onReloadAll?.();
          const checkedPlats = (res.checked || []).length;
          if (res.matchedCount > 0) {
            message.success(
              `已自动核对 ${checkedPlats} 个平台，确认 ${res.matchedCount} 条已发布`,
            );
          } else {
            message.success(
              checkedPlats > 0
                ? `已核对 ${checkedPlats} 个平台并刷新最新状态`
                : "已刷新最新状态",
            );
          }
          return;
        } catch (err) {
          await onReloadAll?.();
          message.warning(`状态已刷新（自动核对跳过：${err.message}）`);
          return;
        }
      }
      await onReloadAll?.();
      message.success("已刷新最新状态");
    } catch (e) {
      message.error(e.message);
    } finally {
      setCheckingAll(false);
    }
  }

  async function handleCheckSingle(jobId) {
    setCheckingJobId(jobId);
    try {
      const res = await api(
        `/jobs/${encodeURIComponent(jobId)}/check-published`,
        "POST",
        {},
      );
      await onReloadAll?.();
      if (res.matchedCount > 0) {
        message.success(`核对完成：已确认发布（匹配 ${res.matchedCount} 项）`);
      } else {
        const reasons = (res.checked || [])
          .map((c) => c.reason || c.error)
          .filter(Boolean);
        message.info(
          reasons.length
            ? `核对完成：暂未匹配到发布记录（${reasons.join("；")}）`
            : "核对完成：暂未在平台作品列表匹配到该视频",
        );
      }
    } catch (e) {
      message.error(e.message);
    } finally {
      setCheckingJobId(null);
    }
  }

  async function handleOpen(jobId, platform) {
    try {
      await api(
        `/jobs/${encodeURIComponent(jobId)}/open/${encodeURIComponent(platform)}`,
        "POST",
        {},
      );
      message.success("已通知 Chrome 扩展打开平台页面");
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
      message.success("已重新派发该平台");
    } catch (e) {
      message.error(e.message);
    }
  }

  return (
    <div className="h-full overflow-y-auto bg-white px-7 py-6">
      <div className="max-w-4xl">
        <Card
          title={`发布与定时队列 (${jobs.length})`}
          extra={
            <Button
              size="small"
              type={health?.connected ? "primary" : "default"}
              icon={<ReloadOutlined spin={checkingAll} />}
              loading={checkingAll}
              onClick={handleRefreshAndCheck}
            >
              {health?.connected ? "刷新并核对已发布" : "刷新状态"}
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
                    <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-neutral-900">
                      <span>{j.title || j.id}</span>
                      <span className="text-xs font-normal text-neutral-400">
                        ({j.kind === "article" ? "公众号文章" : j.kind === "video" ? "视频" : j.kind}
                        {j.schedule?.at
                          ? ` · 平台定时 ${j.schedule.at.slice(0, 16).replace("T", " ")}`
                          : " · 立即推送"}
                        )
                      </span>
                    </div>
                    <div className="mt-2 space-y-1.5">
                      {Object.entries(j.results || {}).map(([plat, r]) => {
                        const isPublished = Boolean(j.published?.[plat]);
                        const check = j.checks?.[plat];
                        const effectiveState = isPublished ? "published" : r.state;
                        const cfg = STATE_LABELS[effectiveState] || {
                          label: effectiveState,
                          color: "default",
                        };
                        return (
                          <div
                            key={plat}
                            className="flex flex-wrap items-center gap-2"
                          >
                            <span className="inline-flex w-20 shrink-0 items-center gap-1.5 text-xs font-medium text-neutral-800">
                              <PlatformLogo platform={plat} size={16} />
                              <span>{PLATFORM_NAMES[plat] || plat}</span>
                            </span>
                            <Tag
                              className="!m-0"
                              color={cfg.color}
                              icon={isPublished ? <CheckOutlined /> : null}
                            >
                              {cfg.label}
                              {isPublished && Number.isFinite(check?.likes)
                                ? ` · ${check.likes}赞`
                                : ""}
                            </Tag>
                            {!isPublished &&
                            [
                              "ready",
                              "draft_ready",
                              "schedule_ready",
                              "needs_attention",
                            ].includes(r.state) ? (
                              <Button
                                size="small"
                                icon={<ExportOutlined />}
                                onClick={() => handleOpen(j.id, plat)}
                              >
                                打开发布页
                              </Button>
                            ) : null}
                            {!isPublished &&
                            ["failed", "needs_attention"].includes(r.state) ? (
                              <Button
                                size="small"
                                onClick={() => handleRetry(j.id, plat)}
                              >
                                重试
                              </Button>
                            ) : null}
                            {isPublished && check?.href ? (
                              <Button
                                size="small"
                                type="link"
                                href={check.href}
                                target="_blank"
                                className="!px-1 !text-xs"
                              >
                                查看作品
                              </Button>
                            ) : null}
                            {!isPublished && r.message ? (
                              <span className="text-xs text-neutral-500">
                                {r.message}
                              </span>
                            ) : !isPublished && check?.reason ? (
                              <span className="text-xs text-neutral-400">
                                核对：{check.reason}
                              </span>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  <Space direction="vertical" align="end" size={6} className="shrink-0">
                    <span className="text-xs text-neutral-400">
                      {String(j.createdAt || "").slice(0, 16).replace("T", " ")}
                    </span>
                    {health?.connected ? (
                      <Button
                        size="small"
                        icon={<CheckCircleOutlined />}
                        loading={checkingJobId === j.id}
                        onClick={() => handleCheckSingle(j.id)}
                      >
                        核对已发
                      </Button>
                    ) : null}
                  </Space>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
