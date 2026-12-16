import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  App as AntdApp,
  Button,
  Card,
  Checkbox,
  Dropdown,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Tag,
  Tooltip,
} from "antd";
import {
  BookOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  CopyOutlined,
  DeleteOutlined,
  ExportOutlined,
  FileImageOutlined,
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined,
  SearchOutlined,
  SendOutlined,
} from "@ant-design/icons";
import {
  copyImageToClipboard,
  copyPlainText,
  copyWechatArticle,
  renderWechatMarkdown,
} from "../utils/wechatCopy.js";
import {
  DOC_CATEGORY_LABELS,
  JOB_STATE_META,
  api,
  charLength,
  openJobPlatform,
  uploadFileToOss,
} from "../api.js";
import { MarkdownPreview } from "../components/MarkdownPreview.jsx";
import { PlatformLogo } from "../components/PlatformBadges.jsx";

const ARTICLE_STATUS_LABELS = {
  drafting: { label: "写稿中", color: "default" },
  ready: { label: "待发布", color: "blue" },
  published: { label: "已发布", color: "green" },
};

function renderWechatPreviewHtml(markdown, articleId, assets = []) {
  const rendered = renderWechatMarkdown(markdown, articleId, assets);
  if (!rendered) {
    return '<p style="color:#9ca3af;font-size:14px;">在左侧输入 Markdown 正文，这里将实时呈现微信公众号排版效果。</p>';
  }
  return rendered;
}

export function ArticlesPage({
  articles = [],
  projects = [],
  persona,
  health,
  onReloadAll,
}) {
  const { message } = AntdApp.useApp();
  const navigate = useNavigate();
  const { articleId } = useParams();

  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [viewMode, setViewMode] = useState("split");
  const [showPersonaRef, setShowPersonaRef] = useState(true);
  const [selectedDocId, setSelectedDocId] = useState(null);

  const [detail, setDetail] = useState(null);
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [contentMarkdown, setContentMarkdown] = useState("");
  const [projectId, setProjectId] = useState("");
  const [status, setStatus] = useState("drafting");
  const [assets, setAssets] = useState([]);
  const [dirty, setDirty] = useState(false);

  const [saving, setSaving] = useState(false);
  const [copying, setCopying] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [uploadingImg, setUploadingImg] = useState(false);
  const [stageOnly, setStageOnly] = useState(false);
  const [aiGenerated, setAiGenerated] = useState(
    Boolean(persona?.publishConfig?.defaultAiGenerated),
  );

  // New article modal
  const [newOpen, setNewOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newProjectId, setNewProjectId] = useState("");

  const fileInputRef = useRef(null);
  const textareaRef = useRef(null);

  const personaDocs = persona?.docs || [];
  useEffect(() => {
    if (!personaDocs.length) return;
    if (selectedDocId && personaDocs.some((d) => d.id === selectedDocId)) return;
    const articleGuide =
      personaDocs.find((d) => d.slug === "article-guide") ||
      personaDocs.find((d) => /文章/.test(d.title)) ||
      personaDocs[0];
    setSelectedDocId(articleGuide?.id || null);
  }, [personaDocs, selectedDocId]);

  const activeDoc =
    personaDocs.find((d) => d.id === selectedDocId) || personaDocs[0] || null;

  const filteredArticles = useMemo(() => {
    return articles.filter((a) => {
      if (statusFilter !== "all" && a.status !== statusFilter) return false;
      if (query.trim()) {
        const q = query.trim().toLowerCase();
        if (
          !String(a.title || "").toLowerCase().includes(q) &&
          !String(a.summary || "").toLowerCase().includes(q)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [articles, statusFilter, query]);

  const activeSummary = useMemo(() => {
    if (articleId) {
      const matched = articles.find(
        (a) => a.id === articleId || a.slug === articleId,
      );
      if (matched) return matched;
      return null;
    }
    return articles[0] || null;
  }, [articles, articleId]);

  const targetArticleId = activeSummary?.id || articleId || null;

  async function loadDetail(id) {
    if (!id) {
      setDetail(null);
      return;
    }
    const data = await api(`/api/articles/${encodeURIComponent(id)}`);
    setDetail(data);
    setTitle(data.title || "");
    setSummary(data.summary || "");
    setContentMarkdown(data.contentMarkdown || "");
    setProjectId(data.projectId || "");
    setStatus(data.status || "drafting");
    setAssets(Array.isArray(data.assets) ? data.assets : []);
    setDirty(false);
    return data;
  }

  useEffect(() => {
    if (!targetArticleId) {
      setDetail(null);
      return;
    }
    loadDetail(targetArticleId)
      .then((data) => {
        if (data && !articles.some((a) => a.id === data.id)) {
          onReloadAll?.();
        }
      })
      .catch((e) => message.error(e.message));
  }, [targetArticleId]);

  useEffect(() => {
    if (!articleId && activeSummary) {
      navigate(`/articles/${encodeURIComponent(activeSummary.id)}`, {
        replace: true,
      });
    }
  }, [articleId, activeSummary?.id]);

  // Cmd/Ctrl + S to save
  useEffect(() => {
    function onKeyDown(e) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        if (detail) {
          e.preventDefault();
          handleSave();
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  async function handleCreateArticle() {
    if (!newTitle.trim()) return message.warning("请填写文章标题");
    try {
      const created = await api("/api/articles", "POST", {
        title: newTitle.trim(),
        projectId: newProjectId || null,
        contentMarkdown: `# ${newTitle.trim()}\n\n`,
      });
      setNewOpen(false);
      setNewTitle("");
      setNewProjectId("");
      await onReloadAll?.();
      navigate(`/articles/${encodeURIComponent(created.id)}`);
      message.success("文章已创建");
    } catch (e) {
      message.error(e.message);
    }
  }

  async function handleSave(extraPatch = {}) {
    if (!detail) return null;
    if (!title.trim()) {
      message.warning("文章标题不能为空");
      return null;
    }
    setSaving(true);
    try {
      const updated = await api(
        `/api/articles/${encodeURIComponent(detail.id)}`,
        "PATCH",
        {
          title: title.trim(),
          summary,
          contentMarkdown,
          projectId: projectId || null,
          status,
          assets,
          ...extraPatch,
        },
      );
      setDetail((prev) => ({
        ...updated,
        publishes: prev?.publishes || updated.publishes || [],
      }));
      setDirty(false);
      await onReloadAll?.();
      if (!extraPatch._silent) message.success("文章已同步保存");
      return updated;
    } catch (e) {
      message.error(e.message);
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!detail) return;
    try {
      await api(`/api/articles/${encodeURIComponent(detail.id)}`, "DELETE");
      await onReloadAll?.();
      navigate("/articles", { replace: true });
      message.success("文章已删除");
    } catch (e) {
      message.error(e.message);
    }
  }

  async function handleUploadImage(file) {
    if (!detail || !file) return;
    if (!file.type.startsWith("image/")) {
      return message.warning("请选择图片文件（PNG / JPG / WebP / GIF）");
    }
    setUploadingImg(true);
    try {
      const uploaded = await uploadFileToOss(file, {
        kind: "article",
        scope: "persona",
        scopeId: persona?.id || "default",
      });
      const id =
        (crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : String(Date.now()));
      const safeName = file.name.replace(/[^\p{L}\p{N}._-]+/gu, "-");
      const source = `assets/${id}-${safeName}`;
      const newAsset = {
        id,
        name: file.name,
        source,
        storageDriver: uploaded.storageDriver,
        storageKey: uploaded.storageKey,
        mimeType: uploaded.mimeType || file.type,
        byteSize: uploaded.byteSize || file.size,
      };
      const nextAssets = [...assets, newAsset];
      const snippet = `\n![${file.name.replace(/\.[^.]+$/, "")}](${source})\n`;
      const nextMd = contentMarkdown + snippet;
      setAssets(nextAssets);
      setContentMarkdown(nextMd);
      await handleSave({
        assets: nextAssets,
        contentMarkdown: nextMd,
        _silent: true,
      });
      message.success("配图已上传并插入正文");
    } catch (e) {
      message.error("上传配图失败：" + e.message);
    } finally {
      setUploadingImg(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function handleRemoveAsset(assetId) {
    const nextAssets = assets.filter((a) => a.id !== assetId);
    setAssets(nextAssets);
    setDirty(true);
    await handleSave({ assets: nextAssets, _silent: true });
  }

  async function handlePublishToWechat() {
    if (!detail) return;
    if (!title.trim()) return message.warning("请先填写文章标题");
    if (charLength(title.trim()) > 64) {
      return message.warning("微信公众号标题不能超过 64 个字符");
    }
    if (charLength(summary) > 120) {
      return message.warning("微信公众号摘要不能超过 120 个字符");
    }
    if (!contentMarkdown.trim()) return message.warning("请先填写文章正文");

    setPublishing(true);
    try {
      // Save latest edits to platform first so platform always has an up-to-date copy
      const saved = await handleSave({ _silent: true });
      if (!saved) return;
      const res = await api(
        `/api/articles/${encodeURIComponent(detail.id)}/publish`,
        "POST",
        {
          stage: stageOnly,
          aiGenerated,
        },
      );
      setDetail(res.article);
      setStatus(res.article.status || "ready");
      await onReloadAll?.();
      message.success(
        stageOnly
          ? "文章已同步保存并交接到扩展侧栏（仅微信公众号）"
          : "文章已同步保存并推送至微信公众号草稿箱",
      );
    } catch (e) {
      message.error(e.message);
    } finally {
      setPublishing(false);
    }
  }

  async function handleToggleWechatPublished() {
    if (!detail) return;
    const nextPublishedAt = detail.wechatPublishedAt
      ? null
      : new Date().toISOString();
    const nextStatus = nextPublishedAt ? "published" : "ready";
    setStatus(nextStatus);
    await handleSave({
      wechatPublishedAt: nextPublishedAt,
      status: nextStatus,
      _silent: true,
    });
    await loadDetail(detail.id);
    message.success(
      nextPublishedAt ? "已标记为微信公众号已发布" : "已取消已发布标记",
    );
  }

  async function handleOpenWechatJob(jobId, result) {
    try {
      const opened = await openJobPlatform({
        jobId,
        platform: "wechat",
        result,
        health,
        kind: "article",
      });
      message.success(
        opened.via === "extension"
          ? "已通知 Chrome 扩展打开微信公众号页面"
          : "已在新标签页打开微信公众号",
      );
    } catch (e) {
      message.error(e.message);
    }
  }

  async function handleRetryWechatJob(jobId) {
    try {
      await api(`/jobs/${encodeURIComponent(jobId)}/retry/wechat`, "POST", {});
      await loadDetail(detail.id);
      await onReloadAll?.();
      message.success("已重新派发到微信公众号");
    } catch (e) {
      message.error(e.message);
    }
  }

  async function handleCopyWechat(images = true) {
    if (!contentMarkdown.trim()) {
      return message.warning("请先填写文章正文");
    }
    setCopying(true);
    try {
      const { imageCount } = await copyWechatArticle({
        markdown: contentMarkdown,
        articleId: detail?.id,
        assets,
        images,
      });
      message.success(
        images
          ? imageCount > 0
            ? `已复制微信正文（含 ${imageCount} 张图），直接粘贴到公众号编辑器后请核对配图`
            : "已复制微信正文，可直接粘贴到公众号编辑器"
          : "已复制微信正文（无图），粘贴后可在对应段落上传配图",
      );
    } catch (e) {
      message.error(e.message || "复制失败");
    } finally {
      setCopying(false);
    }
  }

  async function handleCopyTitle() {
    try {
      await copyPlainText(title.trim());
      message.success("已复制文章标题");
    } catch (e) {
      message.error(e.message || "标题为空");
    }
  }

  async function handleCopyAssetImage(asset) {
    if (!detail?.id || !asset?.id) return;
    const src = `/api/media/article/${encodeURIComponent(detail.id)}/${encodeURIComponent(asset.id)}`;
    try {
      await copyImageToClipboard(src);
      message.success(`已复制配图「${asset.name}」，可在公众号对应段落直接粘贴`);
    } catch (e) {
      message.error(e.message || "图片复制失败");
    }
  }

  const titleLen = charLength(title.trim());
  const summaryLen = charLength(summary);
  const bodyChars = charLength(contentMarkdown.replace(/\s+/g, ""));
  const projectMap = useMemo(
    () => Object.fromEntries(projects.map((p) => [p.id, p])),
    [projects],
  );
  const previewHtml = useMemo(
    () => renderWechatPreviewHtml(contentMarkdown, detail?.id, assets),
    [contentMarkdown, detail?.id, assets],
  );
  const wechatChannel = persona?.publishConfig?.channels?.wechat || {};

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Sub-header toolbar */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-neutral-100 bg-white px-5">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5 text-[15px] font-semibold text-neutral-900">
            <PlatformLogo platform="wechat" size={18} />
            <span>公众号文章</span>
          </span>
          <Tag color="green" className="!m-0 !text-[11px]">
            仅发布至微信公众号
          </Tag>
          {detail ? (
            <Segmented
              size="small"
              value={viewMode}
              onChange={setViewMode}
              options={[
                { label: "仅编辑", value: "edit" },
                { label: "分栏预览", value: "split" },
                { label: "公众号预览", value: "preview" },
              ]}
            />
          ) : null}
        </div>

        <Space size={8}>
          <Button
            size="small"
            icon={<BookOutlined />}
            type={showPersonaRef ? "default" : "text"}
            onClick={() => setShowPersonaRef((v) => !v)}
          >
            {showPersonaRef ? "收起人设规范" : "人设规范参考"}
          </Button>
          {detail ? (
            <>
              <Button
                size="small"
                icon={<SaveOutlined />}
                loading={saving}
                onClick={() => handleSave()}
              >
                {dirty ? "保存改动*" : "已保存"}
              </Button>
              <Dropdown.Button
                size="small"
                icon={<CopyOutlined />}
                loading={copying}
                onClick={() => handleCopyWechat(true)}
                menu={{
                  items: [
                    {
                      key: "wechat-no-img",
                      label: "复制微信正文（无图）",
                      onClick: () => handleCopyWechat(false),
                    },
                    {
                      key: "title",
                      label: "复制文章标题",
                      onClick: handleCopyTitle,
                    },
                  ],
                }}
              >
                复制微信正文
              </Dropdown.Button>
              <Button
                size="small"
                type="primary"
                icon={<SendOutlined />}
                loading={publishing}
                onClick={handlePublishToWechat}
              >
                推送到微信公众号
              </Button>
            </>
          ) : null}
        </Space>
      </div>

      {/* Main 3-pane body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left: Article List Pane */}
        <div className="flex w-[276px] shrink-0 flex-col border-r border-neutral-100 bg-[#fcfcfc]">
          <div className="space-y-2 border-b border-neutral-100 p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-neutral-500">
                文章库 ({articles.length})
              </span>
              <Space size={2}>
                <Tooltip title="刷新文章列表">
                  <Button
                    size="small"
                    type="text"
                    icon={<ReloadOutlined />}
                    onClick={() => onReloadAll?.()}
                  />
                </Tooltip>
                <Button
                  size="small"
                  type="text"
                  icon={<PlusOutlined />}
                  onClick={() => setNewOpen(true)}
                >
                  新建文章
                </Button>
              </Space>
            </div>
            <Input
              size="small"
              prefix={<SearchOutlined className="text-neutral-400" />}
              placeholder="搜索标题或摘要..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              allowClear
            />
            <Segmented
              size="small"
              block
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { label: "全部", value: "all" },
                { label: "写稿", value: "drafting" },
                { label: "待发", value: "ready" },
                { label: "已发", value: "published" },
              ]}
            />
          </div>

          <div className="flex-1 space-y-1 overflow-y-auto p-2">
            {filteredArticles.map((a) => {
              const isSelected = a.id === activeSummary?.id;
              const stMeta =
                ARTICLE_STATUS_LABELS[a.status] || ARTICLE_STATUS_LABELS.drafting;
              const linkedProj = a.projectId ? projectMap[a.projectId] : null;
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() =>
                    navigate(`/articles/${encodeURIComponent(a.id)}`)
                  }
                  className={`flex w-full cursor-pointer flex-col items-start gap-1 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                    isSelected
                      ? "border-neutral-200 bg-white shadow-2xs"
                      : "border-transparent bg-transparent hover:bg-neutral-100/80"
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-1.5">
                    <span className="truncate text-[13px] font-medium text-neutral-900">
                      {a.title}
                    </span>
                    {a.wechatPublishedAt || a.status === "published" ? (
                      <Tooltip title="已发布到微信公众号">
                        <span className="shrink-0">
                          <PlatformLogo platform="wechat" size={14} />
                        </span>
                      </Tooltip>
                    ) : null}
                  </div>
                  <div className="flex w-full flex-wrap items-center justify-between gap-1 text-[11px] text-neutral-400">
                    <span className="flex items-center gap-1.5">
                      <Tag
                        color={stMeta.color}
                        className="!m-0 !px-1.5 !text-[10px] !leading-4"
                      >
                        {stMeta.label}
                      </Tag>
                      {linkedProj ? (
                        <span className="truncate max-w-[100px]">
                          {linkedProj.title}
                        </span>
                      ) : null}
                    </span>
                    <span>
                      {String(a.updatedAt || "").slice(5, 16).replace("T", " ")}
                    </span>
                  </div>
                </button>
              );
            })}
            {filteredArticles.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={articles.length ? "无匹配文章" : "暂无文章"}
              >
                {!articles.length ? (
                  <Button
                    size="small"
                    type="primary"
                    icon={<PlusOutlined />}
                    onClick={() => setNewOpen(true)}
                  >
                    写第一篇公众号文章
                  </Button>
                ) : null}
              </Empty>
            ) : null}
          </div>
        </div>

        {/* Center: Article Editor & WeChat Preview */}
        <div className="flex min-w-0 flex-1 flex-col overflow-y-auto bg-white px-6 py-5">
          {!detail ? (
            <div className="flex flex-1 items-center justify-center">
              <Empty description="在左侧选择一篇文章，或新建一篇参考人设规范的公众号文章">
                <Button
                  type="primary"
                  icon={<PlusOutlined />}
                  onClick={() => setNewOpen(true)}
                >
                  新建公众号文章
                </Button>
              </Empty>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Title, Summary & Meta Controls */}
              <div className="space-y-2.5 rounded-xl border border-neutral-200/80 bg-[#fafafa] p-4">
                <div className="flex items-center gap-2">
                  <Input
                    value={title}
                    onChange={(e) => {
                      setTitle(e.target.value);
                      setDirty(true);
                    }}
                    placeholder="微信公众号文章标题（建议 64 字以内）"
                    className="!text-[15px] !font-semibold"
                    suffix={
                      <span
                        className={`text-xs ${
                          titleLen > 64 ? "text-red-500" : "text-neutral-400"
                        }`}
                      >
                        {titleLen}/64
                      </span>
                    }
                  />
                  <Select
                    value={status}
                    onChange={(val) => {
                      setStatus(val);
                      setDirty(true);
                    }}
                    className="w-28 shrink-0"
                    options={[
                      { value: "drafting", label: "写稿中" },
                      { value: "ready", label: "待发布" },
                      { value: "published", label: "已发布" },
                    ]}
                  />
                </div>

                <Input
                  value={summary}
                  onChange={(e) => {
                    setSummary(e.target.value);
                    setDirty(true);
                  }}
                  placeholder="公众号摘要（可选，最多 120 字，会同步写入公众号摘要栏）"
                  suffix={
                    <span
                      className={`text-xs ${
                        summaryLen > 120 ? "text-red-500" : "text-neutral-400"
                      }`}
                    >
                      {summaryLen}/120
                    </span>
                  }
                />

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <Space wrap size={10}>
                    <Select
                      size="small"
                      allowClear
                      placeholder="关联系列项目（可选）"
                      value={projectId || undefined}
                      onChange={(val) => {
                        setProjectId(val || "");
                        setDirty(true);
                      }}
                      className="w-44"
                      options={projects.map((p) => ({
                        value: p.id,
                        label: p.title,
                      }))}
                    />
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => handleUploadImage(e.target.files?.[0])}
                    />
                    <Button
                      size="small"
                      icon={<FileImageOutlined />}
                      loading={uploadingImg}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      上传并插入配图
                    </Button>
                    <Checkbox
                      checked={stageOnly}
                      onChange={(e) => setStageOnly(e.target.checked)}
                    >
                      <span className="text-xs text-neutral-600">
                        仅交接到侧栏手动填
                      </span>
                    </Checkbox>
                    <Checkbox
                      checked={aiGenerated}
                      onChange={(e) => setAiGenerated(e.target.checked)}
                    >
                      <span className="text-xs text-neutral-600">
                        含 AI 辅助声明
                      </span>
                    </Checkbox>
                  </Space>

                  <Space size={8}>
                    <span className="text-xs text-neutral-400">
                      正文 {bodyChars} 字
                    </span>
                    <Button
                      size="small"
                      type={detail.wechatPublishedAt ? "default" : "text"}
                      icon={<CheckCircleOutlined />}
                      onClick={handleToggleWechatPublished}
                    >
                      {detail.wechatPublishedAt ? "已发公众号" : "标记已发"}
                    </Button>
                    <Popconfirm
                      title="确认删除这篇文章？"
                      onConfirm={handleDelete}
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

                {/* Attached images strip */}
                {assets.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2 border-t border-neutral-200/70 pt-2.5">
                    <span className="text-[11px] text-neutral-400">
                      本文配图 ({assets.length})：
                    </span>
                    {assets.map((a) => (
                      <div
                        key={a.id}
                        className="flex items-center gap-1.5 rounded-md border border-neutral-200 bg-white px-2 py-1 text-xs"
                      >
                        <img
                          src={`/api/media/article/${encodeURIComponent(detail.id)}/${encodeURIComponent(a.id)}`}
                          alt={a.name}
                          className="h-5 w-5 rounded object-cover"
                        />
                        <button
                          type="button"
                          title="点击再次插入引用到正文末尾"
                          onClick={() => {
                            setContentMarkdown(
                              (prev) => `${prev}\n![${a.name}](${a.source})\n`,
                            );
                            setDirty(true);
                          }}
                          className="max-w-[120px] cursor-pointer truncate border-0 bg-transparent p-0 text-left text-xs text-neutral-700 hover:text-neutral-950"
                        >
                          {a.name}
                        </button>
                        <Tooltip title="复制这张图片到剪贴板，可直接粘贴进公众号">
                          <button
                            type="button"
                            onClick={() => handleCopyAssetImage(a)}
                            className="cursor-pointer border-0 bg-transparent p-0 text-[11px] text-neutral-400 hover:text-emerald-600"
                          >
                            <CopyOutlined />
                          </button>
                        </Tooltip>
                        <button
                          type="button"
                          onClick={() => handleRemoveAsset(a.id)}
                          className="cursor-pointer border-0 bg-transparent p-0 text-neutral-400 hover:text-red-500"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>

              {/* Editor & Preview Pane */}
              <div
                className={`grid gap-4 ${
                  viewMode === "split"
                    ? "grid-cols-1 xl:grid-cols-2"
                    : "grid-cols-1"
                }`}
              >
                {viewMode !== "preview" ? (
                  <div className="flex flex-col">
                    <Input.TextArea
                      ref={textareaRef}
                      rows={22}
                      value={contentMarkdown}
                      onChange={(e) => {
                        setContentMarkdown(e.target.value);
                        setDirty(true);
                      }}
                      placeholder="使用 Markdown 撰写文章正文（参考右侧人设 Soul 与文章写作规范）..."
                      className="!font-mono !text-[13.5px] !leading-relaxed"
                    />
                  </div>
                ) : null}

                {viewMode !== "edit" ? (
                  <div className="min-h-[520px] rounded-xl border border-neutral-200 bg-white px-6 py-5">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-neutral-100 pb-2">
                      <span className="text-xs font-medium text-neutral-500">
                        微信公众号排版预览
                        <span className="ml-2 text-[11px] font-normal text-neutral-400">
                          {persona?.name || "默认人设"}
                        </span>
                      </span>
                      <Space size={6}>
                        <Button
                          size="small"
                          type="text"
                          onClick={handleCopyTitle}
                        >
                          复制标题
                        </Button>
                        <Button
                          size="small"
                          type="text"
                          loading={copying}
                          onClick={() => handleCopyWechat(false)}
                        >
                          复制无图
                        </Button>
                        <Button
                          size="small"
                          icon={<CopyOutlined />}
                          loading={copying}
                          onClick={() => handleCopyWechat(true)}
                          className="!border-[#07c160] !text-[#07c160] hover:!bg-emerald-50"
                        >
                          复制微信正文
                        </Button>
                      </Space>
                    </div>
                    {title.trim() ? (
                      <h1 className="mb-4 mt-0 text-[22px] font-bold leading-snug text-[#1a1a1a]">
                        {title}
                      </h1>
                    ) : null}
                    <div
                      className="wechat-preview"
                      dangerouslySetInnerHTML={{ __html: previewHtml }}
                    />
                  </div>
                ) : null}
              </div>

              {/* WeChat Sync & Publish History */}
              <Card
                size="small"
                title={
                  <span className="inline-flex items-center gap-1.5 text-[13px]">
                    <PlatformLogo platform="wechat" size={16} />
                    <span>微信公众号推送记录 ({detail.publishes?.length || 0})</span>
                  </span>
                }
                extra={
                  <Button
                    size="small"
                    type="text"
                    icon={<ReloadOutlined />}
                    onClick={() => loadDetail(detail.id)}
                  >
                    刷新状态
                  </Button>
                }
              >
                {!detail.publishes?.length ? (
                  <div className="text-xs text-neutral-400">
                    尚未推送到微信公众号。点击右上角「推送到微信公众号」会自动保存一份资料在平台并推送至公众号草稿箱。
                  </div>
                ) : (
                  <div className="divide-y divide-neutral-100">
                    {detail.publishes.map((item) => {
                      const wxRes = item.job?.results?.wechat || {};
                      const isPub =
                        Boolean(item.job?.published?.wechat) ||
                        Boolean(detail.wechatPublishedAt);
                      const stateMeta = isPub
                        ? { label: "已发布", color: "green" }
                        : JOB_STATE_META[wxRes.state] || {
                            label: wxRes.state || "已提交",
                            color: "default",
                          };
                      return (
                        <div
                          key={item.id}
                          className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <Tag
                              color={stateMeta.color}
                              icon={isPub ? <CheckOutlined /> : null}
                              className="!m-0"
                            >
                              {stateMeta.label}
                            </Tag>
                            <span className="text-xs text-neutral-400">
                              {item.mode === "stage" ? "侧栏手动填" : "自动存草稿"} ·{" "}
                              {String(item.createdAt || "")
                                .slice(0, 16)
                                .replace("T", " ")}
                            </span>
                            {wxRes.message ? (
                              <span className="text-xs text-neutral-500">
                                {wxRes.message}
                              </span>
                            ) : null}
                          </div>
                          <Space size={6}>
                            <Button
                              size="small"
                              icon={<ExportOutlined />}
                              onClick={() =>
                                handleOpenWechatJob(item.jobId, wxRes)
                              }
                            >
                              打开公众号页
                            </Button>
                            {["failed", "needs_attention"].includes(
                              wxRes.state,
                            ) ? (
                              <Button
                                size="small"
                                onClick={() => handleRetryWechatJob(item.jobId)}
                              >
                                重试
                              </Button>
                            ) : null}
                          </Space>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>
            </div>
          )}
        </div>

        {/* Right: Collapsible Persona & Writing Guide Reference Panel */}
        {showPersonaRef ? (
          <div className="flex w-[320px] shrink-0 flex-col overflow-y-auto border-l border-neutral-100 bg-[#fafafa] p-4">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-xs font-semibold text-neutral-700">
                人设与写作规范参考
              </span>
              <Button
                size="small"
                type="link"
                className="!h-auto !p-0 !text-xs"
                onClick={() => navigate("/persona/docs")}
              >
                去编辑规范
              </Button>
            </div>

            <div className="space-y-3">
              {/* Persona Soul Summary */}
              <div className="rounded-xl border border-neutral-200/80 bg-white p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-[13px] font-semibold text-neutral-900">
                    {persona?.name || "默认人设"}
                  </span>
                  <Tag className="!m-0 !text-[10px]">Soul</Tag>
                </div>
                {persona?.tagline ? (
                  <p className="mb-2 mt-1 text-xs text-neutral-500">
                    {persona.tagline}
                  </p>
                ) : null}
                <div className="max-h-44 overflow-y-auto rounded-lg bg-neutral-50 p-2.5 text-xs leading-relaxed text-neutral-600 whitespace-pre-wrap">
                  {persona?.soulMarkdown || "暂未填写 Soul 原则"}
                </div>
              </div>

              {/* Persona Writing Guide Doc */}
              <div className="rounded-xl border border-neutral-200/80 bg-white p-3.5">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-neutral-700">
                    规范文档
                  </span>
                  {personaDocs.length > 0 ? (
                    <Select
                      size="small"
                      value={activeDoc?.id}
                      onChange={setSelectedDocId}
                      className="min-w-[155px]"
                      options={personaDocs.map((d) => ({
                        value: d.id,
                        label: d.title,
                      }))}
                    />
                  ) : null}
                </div>
                {activeDoc ? (
                  <div className="max-h-[340px] overflow-y-auto [&_.studio-md]:!border-0 [&_.studio-md]:!bg-neutral-50 [&_.studio-md]:!px-3 [&_.studio-md]:!py-2.5 [&_.studio-md]:!text-xs">
                    <div className="mb-1.5 text-[11px] text-neutral-400">
                      {DOC_CATEGORY_LABELS[activeDoc.category] ||
                        activeDoc.category}{" "}
                      · {activeDoc.slug}
                    </div>
                    <MarkdownPreview content={activeDoc.contentMarkdown} />
                  </div>
                ) : (
                  <div className="text-xs text-neutral-400">
                    暂无人设规范文档，可在「人设设置 → 规范与资料文档」添加。
                  </div>
                )}
              </div>

              {/* WeChat Channel Config */}
              {wechatChannel.collection ||
              wechatChannel.defaultTags ||
              wechatChannel.copyStyle ? (
                <div className="rounded-xl border border-neutral-200/80 bg-white p-3.5">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-neutral-700">
                    <PlatformLogo platform="wechat" size={14} />
                    <span>微信公众号渠道规范</span>
                  </div>
                  <div className="space-y-1.5 text-xs text-neutral-600">
                    {wechatChannel.collection ? (
                      <div>
                        <span className="text-neutral-400">默认合集：</span>
                        {wechatChannel.collection}
                      </div>
                    ) : null}
                    {wechatChannel.defaultTags ? (
                      <div>
                        <span className="text-neutral-400">默认标签：</span>
                        {wechatChannel.defaultTags}
                      </div>
                    ) : null}
                    {wechatChannel.copyStyle ? (
                      <div>
                        <span className="text-neutral-400">风格备注：</span>
                        {wechatChannel.copyStyle}
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      {/* New Article Modal */}
      <Modal
        open={newOpen}
        title="新建微信公众号文章"
        onCancel={() => setNewOpen(false)}
        onOk={handleCreateArticle}
        okText="创建"
      >
        <div className="space-y-3 pt-2">
          <Input
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="文章标题（64 字以内），如：为什么越用力，反而越看不清自己？"
            onPressEnter={handleCreateArticle}
          />
          <Select
            allowClear
            className="w-full"
            value={newProjectId || undefined}
            onChange={(v) => setNewProjectId(v || "")}
            placeholder="关联系列项目（可选，如从某系列衍生图文）"
            options={projects.map((p) => ({ value: p.id, label: p.title }))}
          />
        </div>
      </Modal>
    </div>
  );
}
