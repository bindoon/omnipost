import React, { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  App as AntdApp,
  Button,
  Card,
  Empty,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Select,
  Space,
  Tabs,
  Tag,
} from "antd";
import {
  CloudUploadOutlined,
  PlusOutlined,
  SearchOutlined,
  StarFilled,
  StarOutlined,
} from "@ant-design/icons";
import { EPISODE_STATUS_LABELS, api } from "../api.js";
import { VideoVersionCard } from "../components/VideoVersionCard.jsx";
import { VideoPlayerModal } from "../components/VideoPlayerModal.jsx";
import { VideoUploadModal } from "../components/VideoUploadModal.jsx";
import {
  EpisodePlatformBar,
  PlatformLogoStrip,
  getEpisodePlatformStatuses,
} from "../components/PlatformBadges.jsx";
import { EpisodePublishPanel } from "../components/EpisodePublishPanel.jsx";
import { BrandKitPanel } from "../components/BrandKitPanel.jsx";
import { LexiconPanel } from "../components/LexiconPanel.jsx";
import { MarkdownPreview } from "../components/MarkdownPreview.jsx";

export function ProjectsPage({
  projects,
  persona,
  health,
  onReloadAll,
  mode = "episodes",
}) {
  const { message } = AntdApp.useApp();
  const navigate = useNavigate();
  const { projectSlug, episodeNo, epTab } = useParams();

  const activeProjectSummary = useMemo(() => {
    if (!projects.length) return null;
    if (projectSlug) {
      return (
        projects.find((p) => p.slug === projectSlug || p.id === projectSlug) ||
        projects[0]
      );
    }
    return projects[0];
  }, [projects, projectSlug]);

  const [projectDetail, setProjectDetail] = useState(null);
  const [episodeDetail, setEpisodeDetail] = useState(null);
  const [episodeQuery, setEpisodeQuery] = useState("");
  const [videoAspect, setVideoAspect] = useState("portrait");
  const [playingVideo, setPlayingVideo] = useState(null);
  const [uploadModalOpen, setUploadModalOpen] = useState(false);

  // New episode modal
  const [newEpOpen, setNewEpOpen] = useState(false);
  const [newEpTitle, setNewEpTitle] = useState("");
  const [newEpSummary, setNewEpSummary] = useState("");

  // Playbook edit state
  const [projDesc, setProjDesc] = useState("");
  const [projRecipe, setProjRecipe] = useState("");
  const [projTemplateId, setProjTemplateId] = useState("");

  // Script edit state
  const [selectedScriptId, setSelectedScriptId] = useState(null);
  const [scriptText, setScriptText] = useState("");
  const [scriptNote, setScriptNote] = useState("");

  // Storyboard edit state
  const [selectedSbId, setSelectedSbId] = useState(null);
  const [sbView, setSbView] = useState("preview");
  const [sbText, setSbText] = useState("");
  const [sbStage, setSbStage] = useState("rough");
  const [sbDuration, setSbDuration] = useState(null);
  const [sbNote, setSbNote] = useState("");

  const currentEpTab = ["videos", "script", "storyboard", "publish"].includes(
    epTab,
  )
    ? epTab
    : "videos";

  async function loadProject(projId) {
    if (!projId) return setProjectDetail(null);
    const data = await api(`/api/projects/${encodeURIComponent(projId)}`);
    setProjectDetail(data);
    setProjDesc(data.description || "");
    setProjRecipe(data.styleRecipe || "");
    setProjTemplateId(data.templateEpisodeId || "");
    if (data.slug === "diamond-sutra") setVideoAspect("landscape");
    else setVideoAspect("portrait");
    return data;
  }

  useEffect(() => {
    if (!activeProjectSummary) return;
    loadProject(activeProjectSummary.id).catch((e) => message.error(e.message));
  }, [activeProjectSummary?.id]);

  const activeEpisodeSummary = useMemo(() => {
    const eps = projectDetail?.episodes || [];
    if (!eps.length) return null;
    if (episodeNo) {
      const no = Number(episodeNo);
      return eps.find((e) => e.episodeNo === no) || eps[0];
    }
    return eps[0];
  }, [projectDetail, episodeNo]);

  async function loadEpisode(epId) {
    if (!epId) return setEpisodeDetail(null);
    const ep = await api(`/api/episodes/${encodeURIComponent(epId)}`);
    setEpisodeDetail(ep);
    const sv =
      ep.scriptVersions?.find((s) => s.id === ep.activeScriptVersionId) ||
      ep.scriptVersions?.[0] ||
      null;
    setSelectedScriptId(sv?.id || null);
    setScriptText(sv?.contentMarkdown || "");
    const sb =
      ep.storyboardVersions?.find(
        (s) => s.id === ep.activeStoryboardVersionId,
      ) ||
      ep.storyboardVersions?.[0] ||
      null;
    setSelectedSbId(sb?.id || null);
    setSbText(sb?.contentMarkdown || "");
    setSbStage(sb?.stage || "rough");
    setSbDuration(sb?.audioDurationSeconds ?? null);
    return ep;
  }

  useEffect(() => {
    if (mode !== "episodes" || !activeEpisodeSummary) return;
    loadEpisode(activeEpisodeSummary.id).catch((e) => message.error(e.message));
  }, [activeEpisodeSummary?.id, mode]);

  // Keep canonical URL synced when landing on / or /projects/:slug
  useEffect(() => {
    if (!activeProjectSummary) return;
    const slug = encodeURIComponent(activeProjectSummary.slug);
    if (mode === "playbook" || mode === "assets" || mode === "lexicon") {
      if (projectSlug !== activeProjectSummary.slug) {
        navigate(`/projects/${slug}/${mode}`, { replace: true });
      }
      return;
    }
    if (activeEpisodeSummary) {
      const epPad = String(activeEpisodeSummary.episodeNo).padStart(2, "0");
      const target = `/projects/${slug}/episodes/${epPad}/${currentEpTab}`;
      if (
        projectSlug !== activeProjectSummary.slug ||
        episodeNo !== epPad ||
        epTab !== currentEpTab
      ) {
        navigate(target, { replace: true });
      }
    }
  }, [
    activeProjectSummary?.slug,
    activeEpisodeSummary?.episodeNo,
    mode,
    currentEpTab,
  ]);

  if (!activeProjectSummary || !projectDetail) {
    return (
      <div className="flex h-full items-center justify-center p-10">
        <Empty description="暂无系列项目，请在左侧点击「+ 新建」创建" />
      </div>
    );
  }

  const slug = encodeURIComponent(projectDetail.slug);
  const allEpisodes = projectDetail.episodes || [];
  const filteredEpisodes = episodeQuery.trim()
    ? allEpisodes.filter(
        (e) =>
          e.title.toLowerCase().includes(episodeQuery.trim().toLowerCase()) ||
          String(e.episodeNo).padStart(2, "0").includes(episodeQuery.trim()),
      )
    : allEpisodes;

  async function handleSavePlaybook() {
    try {
      const updated = await api(
        `/api/projects/${encodeURIComponent(projectDetail.id)}`,
        "PATCH",
        {
          description: projDesc,
          styleRecipe: projRecipe,
          templateEpisodeId: projTemplateId || null,
        },
      );
      setProjectDetail(updated);
      message.success("系列 Playbook 已保存");
    } catch (e) {
      message.error(e.message);
    }
  }

  async function handleToggleTemplateEpisode(epId) {
    try {
      const nextId = projectDetail.templateEpisodeId === epId ? null : epId;
      const updated = await api(
        `/api/projects/${encodeURIComponent(projectDetail.id)}`,
        "PATCH",
        { templateEpisodeId: nextId },
      );
      setProjectDetail(updated);
      setProjTemplateId(nextId || "");
      message.success(nextId ? "已设为系列标杆样片" : "已取消标杆样片标记");
    } catch (e) {
      message.error(e.message);
    }
  }

  async function handleCreateEpisode() {
    if (!newEpTitle.trim()) return message.warning("请填写分集标题");
    try {
      const created = await api(
        `/api/projects/${encodeURIComponent(projectDetail.id)}/episodes`,
        "POST",
        { title: newEpTitle.trim(), summary: newEpSummary.trim() },
      );
      setNewEpOpen(false);
      setNewEpTitle("");
      setNewEpSummary("");
      await loadProject(projectDetail.id);
      const pad = String(created.episodeNo).padStart(2, "0");
      navigate(`/projects/${slug}/episodes/${pad}/script`);
      message.success("分集已添加");
    } catch (e) {
      message.error(e.message);
    }
  }

  async function handleSaveScript() {
    if (!episodeDetail) return;
    try {
      const created = await api(
        `/api/episodes/${encodeURIComponent(episodeDetail.id)}/scripts`,
        "POST",
        { contentMarkdown: scriptText, changeNote: scriptNote },
      );
      setScriptNote("");
      await loadProject(projectDetail.id);
      await loadEpisode(episodeDetail.id);
      message.success(`已保存口播稿新版本 v${created.versionNo}`);
    } catch (e) {
      message.error(e.message);
    }
  }

  async function handleSaveStoryboard() {
    if (!episodeDetail) return;
    try {
      const created = await api(
        `/api/episodes/${encodeURIComponent(episodeDetail.id)}/storyboards`,
        "POST",
        {
          contentMarkdown: sbText,
          stage: sbStage,
          audioDurationSeconds: sbDuration ?? undefined,
          changeNote: sbNote,
        },
      );
      setSbNote("");
      setSbView("preview");
      await loadProject(projectDetail.id);
      await loadEpisode(episodeDetail.id);
      message.success(`已保存分镜表新版本 v${created.versionNo}`);
    } catch (e) {
      message.error(e.message);
    }
  }

  async function handleActivateVideo(versionId) {
    if (!episodeDetail) return;
    try {
      await api(
        `/api/episodes/${encodeURIComponent(episodeDetail.id)}`,
        "PATCH",
        { activeVideoVersionId: versionId },
      );
      await loadEpisode(episodeDetail.id);
      message.success("已切换当前选用视频版本");
    } catch (e) {
      message.error(e.message);
    }
  }

  async function handleTogglePublishedPlatform(platformId, checked) {
    if (!episodeDetail) return;
    try {
      const prevOverrides = episodeDetail.platformOverrides || {};
      const nextPublished = { ...(prevOverrides.published || {}) };
      if (checked) {
        nextPublished[platformId] = new Date().toISOString();
      } else {
        delete nextPublished[platformId];
      }
      await api(
        `/api/episodes/${encodeURIComponent(episodeDetail.id)}`,
        "PATCH",
        {
          platformOverrides: {
            ...prevOverrides,
            published: nextPublished,
          },
        },
      );
      await loadEpisode(episodeDetail.id);
      await loadProject(projectDetail.id);
      message.success(checked ? "已标记该平台发布状态" : "已取消该平台发布标记");
    } catch (e) {
      message.error(e.message);
    }
  }

  const activeVideo = episodeDetail?.videoVersions?.find(
    (v) => v.id === episodeDetail.activeVideoVersionId,
  );
  const selectedSb =
    episodeDetail?.storyboardVersions?.find((s) => s.id === selectedSbId) ||
    episodeDetail?.storyboardVersions?.[0] ||
    null;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Sub-header for Project-level mode switch */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-neutral-100 bg-white px-6">
        <div className="flex items-center gap-3">
          <span className="text-[15px] font-semibold text-neutral-900">
            {projectDetail.title}
          </span>
          <Segmented
            size="small"
            value={mode}
            onChange={(val) => {
              if (val === "playbook" || val === "assets" || val === "lexicon") {
                navigate(`/projects/${slug}/${val}`);
              } else {
                const epPad = activeEpisodeSummary
                  ? String(activeEpisodeSummary.episodeNo).padStart(2, "0")
                  : "01";
                navigate(`/projects/${slug}/episodes/${epPad}/${currentEpTab}`);
              }
            }}
            options={[
              { label: "分集工作台", value: "episodes" },
              { label: "系列 Playbook", value: "playbook" },
              {
                label: `系列资产 (${projectDetail.assets?.length || 0})`,
                value: "assets",
              },
              { label: "正音词库", value: "lexicon" },
            ]}
          />
        </div>

        {mode === "episodes" && episodeDetail ? (
          <Button
            size="small"
            icon={
              projectDetail.templateEpisodeId === episodeDetail.id ? (
                <StarFilled className="text-amber-500" />
              ) : (
                <StarOutlined />
              )
            }
            onClick={() => handleToggleTemplateEpisode(episodeDetail.id)}
          >
            {projectDetail.templateEpisodeId === episodeDetail.id
              ? "当前标杆样片"
              : "设为标杆样片"}
          </Button>
        ) : null}
      </div>

      {mode === "playbook" ? (
        <div className="flex-1 overflow-y-auto px-7 py-6">
          <div className="max-w-4xl">
            <Card
              title="系列 Playbook（全系列共用制作规矩）"
              extra={
                <Button type="primary" onClick={handleSavePlaybook}>
                  保存 Playbook
                </Button>
              }
            >
              <p className="mb-4 mt-0 text-xs text-neutral-500">
                管这一整个系列共用的画幅、美术语言、灯光气质、叙事套路、复用资产规则与内容红线；单集具体画面与时间在「分集工作台 → 分镜表」维护。
              </p>
              <div className="space-y-4">
                <div>
                  <label className="mb-1 block text-xs font-medium text-neutral-500">
                    系列定位与简介
                  </label>
                  <Input
                    value={projDesc}
                    onChange={(e) => setProjDesc(e.target.value)}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-neutral-500">
                    标杆样片集（AI 制作新集时自动对齐该集的口播、分镜与成片质感）
                  </label>
                  <Select
                    className="w-full"
                    value={projTemplateId || ""}
                    onChange={setProjTemplateId}
                    options={[
                      { value: "", label: "暂不指定" },
                      ...allEpisodes.map((e) => ({
                        value: e.id,
                        label: `EP${String(e.episodeNo).padStart(2, "0")} · ${e.title}`,
                      })),
                    ]}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-neutral-500">
                    系列 Playbook 文档（Markdown）
                  </label>
                  <Input.TextArea
                    rows={12}
                    value={projRecipe}
                    onChange={(e) => setProjRecipe(e.target.value)}
                    className="!font-mono !text-[13px]"
                  />
                </div>
              </div>
            </Card>
          </div>
        </div>
      ) : mode === "assets" ? (
        <div className="flex-1 overflow-y-auto px-7 py-6">
          <div className="max-w-4xl [&_.ant-card]:!mt-0">
            <BrandKitPanel
              scope="project"
              scopeId={projectDetail.id}
              title="项目专属 Brand Kit 资产（如本系列 3D 人体模型 .glb、专属参考图）"
              assets={projectDetail.assets || []}
              ossEnabled={Boolean(health?.ossEnabled)}
              onChanged={() => loadProject(projectDetail.id)}
            />
          </div>
        </div>
      ) : mode === "lexicon" ? (
        <div className="flex-1 overflow-y-auto px-7 py-6">
          <div className="max-w-5xl [&_.ant-card]:!mt-0">
            <LexiconPanel
              scope="project"
              scopeId={projectDetail.id}
              projectSlug={projectDetail.slug}
              title="系列专名正音词库（仅本系列生效，导出时自动合并人设通用词库）"
              description="存放本系列专有名词、古籍/经文读音与外文音译（如般若、大乘、穴位专名）；字幕始终保持原字。"
            />
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Episode List Pane */}
          <div className="flex w-[276px] shrink-0 flex-col border-r border-neutral-100 bg-[#fcfcfc]">
            <div className="space-y-2 border-b border-neutral-100 p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-neutral-500">
                  分集目录 ({allEpisodes.length})
                </span>
                <Button
                  size="small"
                  type="text"
                  icon={<PlusOutlined />}
                  onClick={() => setNewEpOpen(true)}
                >
                  分集
                </Button>
              </div>
              <Input
                size="small"
                prefix={<SearchOutlined className="text-neutral-400" />}
                placeholder="搜索期数或标题..."
                value={episodeQuery}
                onChange={(e) => setEpisodeQuery(e.target.value)}
                allowClear
              />
            </div>

            <div className="flex-1 space-y-0.5 overflow-y-auto p-2">
              {filteredEpisodes.map((e) => {
                const isSelected = e.id === activeEpisodeSummary?.id;
                const epPad = String(e.episodeNo).padStart(2, "0");
                const epManualPlatforms = Object.entries(
                  e.platformOverrides?.published || {},
                )
                  .filter(([, ts]) => Boolean(ts))
                  .map(([plat, ts]) => ({
                    platform: plat,
                    state: "published",
                    at: typeof ts === "string" ? ts : "",
                  }));
                const epBadges = isSelected
                  ? getEpisodePlatformStatuses(episodeDetail)
                  : epManualPlatforms.length
                    ? epManualPlatforms
                    : (e.publishedPlatforms || []).map((plat) => ({
                        platform: plat,
                        state: "published",
                      }));
                return (
                  <button
                    key={e.id}
                    type="button"
                    onClick={() =>
                      navigate(
                        `/projects/${slug}/episodes/${epPad}/${currentEpTab}`,
                      )
                    }
                    className={`flex w-full cursor-pointer flex-col items-start gap-1 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                      isSelected
                        ? "border-neutral-200 bg-white shadow-2xs"
                        : "border-transparent bg-transparent hover:bg-neutral-100/80"
                    }`}
                  >
                    <div className="flex w-full items-center gap-1.5">
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold ${
                          isSelected
                            ? "bg-neutral-900 text-white"
                            : "bg-neutral-200/80 text-neutral-600"
                        }`}
                      >
                        {epPad}
                      </span>
                      <span className="truncate text-[13px] font-medium text-neutral-900">
                        {e.title}
                      </span>
                    </div>
                    <div className="flex w-full items-center justify-between gap-2 pl-0.5 text-[11px] text-neutral-400">
                      <span className="truncate">
                        {EPISODE_STATUS_LABELS[e.status] || e.status} ·{" "}
                        {e.videoVersionCount} 版视频 · {e.scriptVersionCount} 版口播
                        {projectDetail.templateEpisodeId === e.id ? " · ★样片" : ""}
                      </span>
                      {epBadges.length ? (
                        <PlatformLogoStrip items={epBadges} size={14} />
                      ) : null}
                    </div>
                  </button>
                );
              })}
              {filteredEpisodes.length === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="无匹配分集"
                />
              ) : null}
            </div>
          </div>

          {/* Episode Detail Stage */}
          <div className="min-w-0 flex-1 overflow-y-auto bg-white px-7 py-5">
            {!episodeDetail ? (
              <Empty description="请选择一个分集" />
            ) : (
              <div>
                <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="m-0 text-base font-semibold text-neutral-900">
                      EP{String(episodeDetail.episodeNo).padStart(2, "0")} ·{" "}
                      {episodeDetail.title}
                    </h2>
                    {episodeDetail.summary ? (
                      <p className="mb-0 mt-1 text-xs text-neutral-500">
                        {episodeDetail.summary}
                      </p>
                    ) : null}
                  </div>
                  <EpisodePlatformBar
                    episode={episodeDetail}
                    onTogglePlatform={handleTogglePublishedPlatform}
                  />
                </div>

                <Tabs
                  activeKey={currentEpTab}
                  onChange={(key) => {
                    const epPad = String(episodeDetail.episodeNo).padStart(
                      2,
                      "0",
                    );
                    navigate(`/projects/${slug}/episodes/${epPad}/${key}`);
                  }}
                  items={[
                    {
                      key: "videos",
                      label: `视频多版本 (${episodeDetail.videoVersions?.length || 0})`,
                      children: (
                        <div>
                          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs text-neutral-500">
                              悬停卡片自动预览，点击放大播放。共{" "}
                              {episodeDetail.videoVersions?.length || 0} 个版本。
                            </span>
                            <Space size={8}>
                              <Segmented
                                size="small"
                                value={videoAspect}
                                onChange={setVideoAspect}
                                options={[
                                  { label: "竖版卡片", value: "portrait" },
                                  { label: "横版卡片", value: "landscape" },
                                ]}
                              />
                              <Button
                                size="small"
                                type="primary"
                                icon={<CloudUploadOutlined />}
                                onClick={() => setUploadModalOpen(true)}
                              >
                                上传 / 登记视频
                              </Button>
                            </Space>
                          </div>

                          {episodeDetail.videoVersions?.length ? (
                            <div
                              className={`grid gap-4 ${
                                videoAspect === "landscape"
                                  ? "grid-cols-[repeat(auto-fill,minmax(300px,1fr))]"
                                  : "grid-cols-[repeat(auto-fill,minmax(210px,1fr))]"
                              }`}
                            >
                              {episodeDetail.videoVersions.map((v) => (
                                <VideoVersionCard
                                  key={v.id}
                                  version={v}
                                  isActive={
                                    v.id === episodeDetail.activeVideoVersionId
                                  }
                                  landscape={videoAspect === "landscape"}
                                  platformStatuses={getEpisodePlatformStatuses(
                                    episodeDetail,
                                    v.id,
                                  )}
                                  onPlay={setPlayingVideo}
                                  onActivate={handleActivateVideo}
                                />
                              ))}
                            </div>
                          ) : (
                            <Empty description="本集尚未登记视频版本">
                              <Button
                                type="primary"
                                icon={<CloudUploadOutlined />}
                                onClick={() => setUploadModalOpen(true)}
                              >
                                上传 / 登记第一个视频版本
                              </Button>
                            </Empty>
                          )}
                        </div>
                      ),
                    },
                    {
                      key: "script",
                      label: `口播稿 (${episodeDetail.scriptVersions?.length || 0})`,
                      children: (
                        <div className="max-w-4xl space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <Space>
                              <span className="text-xs text-neutral-500">
                                版本：
                              </span>
                              <Select
                                size="small"
                                className="min-w-[260px]"
                                value={selectedScriptId}
                                onChange={(id) => {
                                  setSelectedScriptId(id);
                                  const found =
                                    episodeDetail.scriptVersions?.find(
                                      (s) => s.id === id,
                                    );
                                  setScriptText(found?.contentMarkdown || "");
                                }}
                                options={(
                                  episodeDetail.scriptVersions || []
                                ).map((v) => ({
                                  value: v.id,
                                  label: `v${v.versionNo} · ${v.source === "mcp" ? "MCP" : "人工"}${v.changeNote ? " · " + v.changeNote : ""}`,
                                }))}
                              />
                            </Space>
                            <Space>
                              <Input
                                size="small"
                                value={scriptNote}
                                onChange={(e) => setScriptNote(e.target.value)}
                                placeholder="改动说明（可选）"
                                className="w-48"
                              />
                              <Button
                                size="small"
                                type="primary"
                                onClick={handleSaveScript}
                              >
                                保存为新版本
                              </Button>
                            </Space>
                          </div>
                          <Input.TextArea
                            rows={18}
                            value={scriptText}
                            onChange={(e) => setScriptText(e.target.value)}
                            placeholder="纯口播正文（可直接用于 TTS 配音与人工顺读）..."
                            className="!font-mono !text-[13.5px] !leading-relaxed"
                          />
                        </div>
                      ),
                    },
                    {
                      key: "storyboard",
                      label: `分镜表 (${episodeDetail.storyboardVersions?.length || 0})`,
                      children: (
                        <div className="max-w-4xl space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <Space wrap>
                              {selectedSb ? (
                                selectedSb.stage === "timed" ? (
                                  <Tag color="green">
                                    精分镜 · 已对齐音频
                                    {selectedSb.audioDurationSeconds
                                      ? ` (${Math.round(selectedSb.audioDurationSeconds)}s)`
                                      : ""}
                                  </Tag>
                                ) : (
                                  <Tag color="orange">
                                    粗分镜 · 按口播锚点（未锁精确时间）
                                  </Tag>
                                )
                              ) : (
                                <Tag>尚未创建分镜表</Tag>
                              )}
                              {episodeDetail.storyboardVersions?.length ? (
                                <Select
                                  size="small"
                                  className="min-w-[240px]"
                                  value={selectedSbId}
                                  onChange={(id) => {
                                    setSelectedSbId(id);
                                    const found =
                                      episodeDetail.storyboardVersions?.find(
                                        (s) => s.id === id,
                                      );
                                    setSbText(found?.contentMarkdown || "");
                                    setSbStage(found?.stage || "rough");
                                    setSbDuration(
                                      found?.audioDurationSeconds ?? null,
                                    );
                                  }}
                                  options={episodeDetail.storyboardVersions.map(
                                    (v) => ({
                                      value: v.id,
                                      label: `v${v.versionNo} · ${v.stage === "timed" ? "精分镜" : "粗分镜"}${v.changeNote ? " · " + v.changeNote : ""}`,
                                    }),
                                  )}
                                />
                              ) : null}
                            </Space>
                            <Segmented
                              size="small"
                              value={sbView}
                              onChange={setSbView}
                              options={[
                                { label: "表格预览", value: "preview" },
                                { label: "编辑 Markdown", value: "edit" },
                              ]}
                            />
                          </div>

                          {sbView === "preview" && selectedSb ? (
                            <MarkdownPreview content={sbText} />
                          ) : (
                            <div className="space-y-2.5">
                              <div className="flex flex-wrap gap-2">
                                <Select
                                  size="small"
                                  value={sbStage}
                                  onChange={setSbStage}
                                  className="w-44"
                                  options={[
                                    {
                                      value: "rough",
                                      label: "粗分镜（未锁时间）",
                                    },
                                    {
                                      value: "timed",
                                      label: "精分镜（已对齐音频）",
                                    },
                                  ]}
                                />
                                <InputNumber
                                  size="small"
                                  value={sbDuration}
                                  onChange={setSbDuration}
                                  placeholder="音频总秒数"
                                  className="w-32"
                                />
                                <Input
                                  size="small"
                                  value={sbNote}
                                  onChange={(e) => setSbNote(e.target.value)}
                                  placeholder="改动说明（可选）"
                                  className="min-w-[160px] flex-1"
                                />
                                <Button
                                  size="small"
                                  type="primary"
                                  onClick={handleSaveStoryboard}
                                >
                                  保存为新版本
                                </Button>
                              </div>
                              <Input.TextArea
                                rows={18}
                                value={sbText}
                                onChange={(e) => setSbText(e.target.value)}
                                className="!font-mono !text-[13px] !leading-relaxed"
                              />
                            </div>
                          )}
                        </div>
                      ),
                    },
                    {
                      key: "publish",
                      label: "发布与定时",
                      children: (
                        <EpisodePublishPanel
                          episode={episodeDetail}
                          persona={persona}
                          activeVideo={activeVideo}
                          onReloadEpisode={() => loadEpisode(episodeDetail.id)}
                          onReloadAll={onReloadAll}
                          onTogglePublished={handleTogglePublishedPlatform}
                        />
                      ),
                    },
                  ]}
                />
              </div>
            )}
          </div>
        </div>
      )}

      {/* Video Player Modal */}
      <VideoPlayerModal
        version={playingVideo}
        episode={episodeDetail}
        onClose={() => setPlayingVideo(null)}
        onSelectVersion={setPlayingVideo}
        onActivate={handleActivateVideo}
      />

      {/* Upload Video Version Modal */}
      <VideoUploadModal
        open={uploadModalOpen}
        episodeId={episodeDetail?.id}
        episodeTitle={
          episodeDetail
            ? `EP${String(episodeDetail.episodeNo).padStart(2, "0")} · ${episodeDetail.title}`
            : ""
        }
        ossEnabled={Boolean(health?.ossEnabled)}
        onClose={() => setUploadModalOpen(false)}
        onUploaded={async () => {
          await loadProject(projectDetail.id);
          await loadEpisode(episodeDetail.id);
          await onReloadAll?.();
        }}
      />

      {/* New Episode Modal */}
      <Modal
        open={newEpOpen}
        title="添加新分集"
        onCancel={() => setNewEpOpen(false)}
        onOk={handleCreateEpisode}
        okText="添加"
      >
        <div className="space-y-3 pt-2">
          <Input
            value={newEpTitle}
            onChange={(e) => setNewEpTitle(e.target.value)}
            placeholder="分集标题，如：第37集 总结"
          />
          <Input
            value={newEpSummary}
            onChange={(e) => setNewEpSummary(e.target.value)}
            placeholder="一句话大纲（可选）"
          />
        </div>
      </Modal>
    </div>
  );
}
