import React, { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  App as AntdApp,
  Button,
  Card,
  Checkbox,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Tabs,
  Tag,
} from "antd";
import {
  CopyOutlined,
  DeleteOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import { DOC_CATEGORY_LABELS, PLATFORM_LIST, api } from "../api.js";
import { BrandKitPanel } from "../components/BrandKitPanel.jsx";
import { LexiconPanel } from "../components/LexiconPanel.jsx";

export function PersonaSettingsPage({ persona, health, onReloadAll }) {
  const { message } = AntdApp.useApp();
  const navigate = useNavigate();
  const { personaTab = "soul", docSlug } = useParams();

  const activeTab = [
    "soul",
    "docs",
    "channels",
    "brandkit",
    "lexicon",
    "mcp",
  ].includes(personaTab)
    ? personaTab
    : "soul";

  // Soul state
  const [name, setName] = useState("");
  const [tagline, setTagline] = useState("");
  const [soulMarkdown, setSoulMarkdown] = useState("");
  const [savingSoul, setSavingSoul] = useState(false);

  // Docs state
  const docs = persona?.docs || [];
  const activeDoc =
    docs.find((d) => d.slug === docSlug || d.id === docSlug) || docs[0] || null;
  const [docTitle, setDocTitle] = useState("");
  const [docCategory, setDocCategory] = useState("guide");
  const [docSlugInput, setDocSlugInput] = useState("");
  const [docContent, setDocContent] = useState("");
  const [newDocOpen, setNewDocOpen] = useState(false);
  const [newDocTitle, setNewDocTitle] = useState("");
  const [newDocCat, setNewDocCat] = useState("guide");

  // Channels state
  const [defaultMode, setDefaultMode] = useState("draft");
  const [defaultAiGenerated, setDefaultAiGenerated] = useState(false);
  const [defaultSubmitScheduled, setDefaultSubmitScheduled] = useState(false);
  const [channelsState, setChannelsState] = useState({});
  const [savingChannels, setSavingChannels] = useState(false);

  useEffect(() => {
    if (!persona) return;
    setName(persona.name || "");
    setTagline(persona.tagline || "");
    setSoulMarkdown(persona.soulMarkdown || "");

    const cfg = persona.publishConfig || {};
    setDefaultMode(cfg.defaultMode || "draft");
    setDefaultAiGenerated(Boolean(cfg.defaultAiGenerated));
    setDefaultSubmitScheduled(Boolean(cfg.defaultSubmitScheduled));
    const defaults = new Set(cfg.defaultPlatforms || ["xiaohongshu", "douyin"]);
    const nextCh = {};
    for (const p of PLATFORM_LIST) {
      const ch = cfg.channels?.[p.id] || {};
      nextCh[p.id] = {
        enabled: defaults.has(p.id),
        collection: ch.collection || "",
        defaultTags: ch.defaultTags || "",
        copyStyle: ch.copyStyle || "",
      };
    }
    setChannelsState(nextCh);
  }, [persona]);

  useEffect(() => {
    if (!activeDoc) return;
    setDocTitle(activeDoc.title || "");
    setDocCategory(activeDoc.category || "guide");
    setDocSlugInput(activeDoc.slug || "");
    setDocContent(activeDoc.contentMarkdown || "");
  }, [activeDoc?.id]);

  if (!persona) return null;

  async function handleSaveSoul() {
    setSavingSoul(true);
    try {
      await api(`/api/personas/${encodeURIComponent(persona.id)}`, "PATCH", {
        name,
        tagline,
        soulMarkdown,
      });
      await onReloadAll?.();
      message.success("人设与 Soul 已保存");
    } catch (e) {
      message.error(e.message);
    } finally {
      setSavingSoul(false);
    }
  }

  async function handleCreateDoc() {
    if (!newDocTitle.trim()) return message.warning("请填写文档标题");
    try {
      const created = await api(
        `/api/personas/${encodeURIComponent(persona.id)}/docs`,
        "POST",
        {
          title: newDocTitle.trim(),
          category: newDocCat,
          contentMarkdown: `# ${newDocTitle.trim()}\n\n`,
        },
      );
      setNewDocOpen(false);
      setNewDocTitle("");
      await onReloadAll?.();
      navigate(`/persona/docs/${encodeURIComponent(created.slug)}`);
      message.success("文档已创建");
    } catch (e) {
      message.error(e.message);
    }
  }

  async function handleSaveDoc() {
    if (!activeDoc) return;
    try {
      const updated = await api(
        `/api/personas/${encodeURIComponent(persona.id)}/docs/${encodeURIComponent(activeDoc.id)}`,
        "PATCH",
        {
          title: docTitle,
          category: docCategory,
          slug: docSlugInput,
          contentMarkdown: docContent,
        },
      );
      await onReloadAll?.();
      navigate(`/persona/docs/${encodeURIComponent(updated.slug)}`, {
        replace: true,
      });
      message.success(`文档「${docTitle}」已保存`);
    } catch (e) {
      message.error(e.message);
    }
  }

  async function handleDeleteDoc(id) {
    try {
      await api(
        `/api/personas/${encodeURIComponent(persona.id)}/docs/${encodeURIComponent(id)}`,
        "DELETE",
      );
      await onReloadAll?.();
      navigate("/persona/docs", { replace: true });
      message.success("文档已删除");
    } catch (e) {
      message.error(e.message);
    }
  }

  async function handleSaveChannels() {
    setSavingChannels(true);
    try {
      const defaultPlatforms = Object.entries(channelsState)
        .filter(([, v]) => v.enabled)
        .map(([k]) => k);
      await api(`/api/personas/${encodeURIComponent(persona.id)}`, "PATCH", {
        publishConfig: {
          ...(persona.publishConfig || {}),
          defaultPlatforms,
          defaultMode,
          defaultAiGenerated,
          defaultSubmitScheduled,
          channels: channelsState,
        },
      });
      await onReloadAll?.();
      message.success("多渠道发布配置已保存");
    } catch (e) {
      message.error(e.message);
    } finally {
      setSavingChannels(false);
    }
  }

  async function handleSaveVoiceConfig(nextVoiceConfig) {
    await api(`/api/personas/${encodeURIComponent(persona.id)}`, "PATCH", {
      publishConfig: {
        ...(persona.publishConfig || {}),
        voiceConfig: nextVoiceConfig,
      },
    });
    await onReloadAll?.();
    message.success("全局 AI 配音语速配置已保存");
  }

  const mcpUrl = `${location.origin}/mcp`;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-white">
      <div className="border-b border-neutral-100 px-7">
        <Tabs
          activeKey={activeTab}
          className="[&_.ant-tabs-nav]:!mb-0"
          onChange={(key) => navigate(`/persona/${key}`)}
          items={[
            { key: "soul", label: "基础与灵魂 (Soul)" },
            { key: "docs", label: `规范与资料文档 (${docs.length})` },
            {
              key: "channels",
              label: `多渠道发布配置 (${(persona.publishConfig?.defaultPlatforms || []).length})`,
            },
            {
              key: "brandkit",
              label: `Brand Kit 资产 (${persona.assets?.length || 0})`,
            },
            { key: "lexicon", label: "通用正音词库" },
            { key: "mcp", label: "MCP 接入" },
          ]}
        />
      </div>

      <div className="flex-1 overflow-y-auto px-7 py-6">
        {activeTab === "soul" ? (
          <div className="max-w-4xl">
            <Card
              title="基础信息与灵魂（Soul）"
              extra={
                <Button
                  type="primary"
                  loading={savingSoul}
                  onClick={handleSaveSoul}
                >
                  保存基础与 Soul
                </Button>
              }
            >
              <div className="space-y-4">
                <div>
                  <label className="mb-1 block text-xs font-medium text-neutral-500">
                    人设名称
                  </label>
                  <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-neutral-500">
                    一句话定位（做这个账号想干什么）
                  </label>
                  <Input
                    value={tagline}
                    onChange={(e) => setTagline(e.target.value)}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-neutral-500">
                    Soul 文档（Markdown：语调、品味、叙事原则、红线）
                  </label>
                  <Input.TextArea
                    rows={14}
                    value={soulMarkdown}
                    onChange={(e) => setSoulMarkdown(e.target.value)}
                    className="!font-mono !text-[13px] !leading-relaxed"
                  />
                </div>
              </div>
            </Card>
          </div>
        ) : null}

        {activeTab === "docs" ? (
          <div className="grid max-w-5xl grid-cols-1 gap-5 md:grid-cols-[250px_minmax(0,1fr)]">
            <Card
              size="small"
              title={`规范与资料 (${docs.length})`}
              extra={
                <Button
                  size="small"
                  type="text"
                  icon={<PlusOutlined />}
                  onClick={() => setNewDocOpen(true)}
                >
                  新建
                </Button>
              }
            >
              <div className="space-y-1">
                {docs.map((d) => {
                  const isSelected = activeDoc?.id === d.id;
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() =>
                        navigate(`/persona/docs/${encodeURIComponent(d.slug)}`)
                      }
                      className={`flex w-full cursor-pointer flex-col items-start rounded-lg border px-3 py-2 text-left transition-colors ${
                        isSelected
                          ? "border-neutral-200 bg-neutral-100"
                          : "border-transparent bg-transparent hover:bg-neutral-50"
                      }`}
                    >
                      <span className="text-[13px] font-medium text-neutral-900">
                        {d.title}
                      </span>
                      <span className="text-[11px] text-neutral-400">
                        {DOC_CATEGORY_LABELS[d.category] || d.category} ·{" "}
                        {d.slug}
                      </span>
                    </button>
                  );
                })}
                {docs.length === 0 ? (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="暂无文档"
                  />
                ) : null}
              </div>
            </Card>

            {activeDoc ? (
              <Card
                title={activeDoc.title}
                extra={
                  <Space>
                    <Popconfirm
                      title="确认删除该文档？"
                      onConfirm={() => handleDeleteDoc(activeDoc.id)}
                    >
                      <Button size="small" danger icon={<DeleteOutlined />}>
                        删除
                      </Button>
                    </Popconfirm>
                    <Button
                      size="small"
                      type="primary"
                      onClick={handleSaveDoc}
                    >
                      保存文档
                    </Button>
                  </Space>
                }
              >
                <div className="mb-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-xs text-neutral-500">
                      文档标题
                    </label>
                    <Input
                      value={docTitle}
                      onChange={(e) => setDocTitle(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-neutral-500">
                      分类
                    </label>
                    <Select
                      className="w-full"
                      value={docCategory}
                      onChange={setDocCategory}
                      options={Object.entries(DOC_CATEGORY_LABELS).map(
                        ([k, v]) => ({ value: k, label: v }),
                      )}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-neutral-500">
                      标识（slug）
                    </label>
                    <Input
                      value={docSlugInput}
                      onChange={(e) => setDocSlugInput(e.target.value)}
                    />
                  </div>
                </div>
                <Input.TextArea
                  rows={16}
                  value={docContent}
                  onChange={(e) => setDocContent(e.target.value)}
                  className="!font-mono !text-[13px] !leading-relaxed"
                />
              </Card>
            ) : (
              <Card>
                <Empty description="在左侧选择或新建一份规范文档" />
              </Card>
            )}
          </div>
        ) : null}

        {activeTab === "channels" ? (
          <div className="max-w-4xl space-y-4">
            <Card
              title="全局默认发布策略"
              extra={
                <Button
                  type="primary"
                  loading={savingChannels}
                  onClick={handleSaveChannels}
                >
                  保存渠道配置
                </Button>
              }
            >
              <div className="space-y-3">
                <div className="w-60">
                  <label className="mb-1 block text-xs text-neutral-500">
                    默认发布模式
                  </label>
                  <Select
                    className="w-full"
                    value={defaultMode}
                    onChange={setDefaultMode}
                    options={[
                      { value: "draft", label: "生成平台草稿（draft）" },
                      { value: "stage", label: "仅交接到扩展侧栏（stage）" },
                      { value: "schedule", label: "原生定时发布（schedule）" },
                    ]}
                  />
                </div>
                <Space wrap size={16}>
                  <Checkbox
                    checked={defaultAiGenerated}
                    onChange={(e) => setDefaultAiGenerated(e.target.checked)}
                  >
                    默认勾选「声明含 AI 生成内容」
                  </Checkbox>
                  <Checkbox
                    checked={defaultSubmitScheduled}
                    onChange={(e) =>
                      setDefaultSubmitScheduled(e.target.checked)
                    }
                  >
                    定时发布时默认授权提交原生定时
                  </Checkbox>
                </Space>
              </div>
            </Card>

            <Card title="多渠道独立配置">
              <div className="divide-y divide-neutral-100">
                {PLATFORM_LIST.map((plat) => {
                  const ch = channelsState[plat.id] || {
                    enabled: false,
                    collection: "",
                    defaultTags: "",
                    copyStyle: "",
                  };
                  const updateCh = (patch) =>
                    setChannelsState((prev) => ({
                      ...prev,
                      [plat.id]: { ...ch, ...patch },
                    }));
                  return (
                    <div key={plat.id} className="py-3.5 first:pt-0 last:pb-0">
                      <div className="mb-2.5 flex items-center justify-between">
                        <Space>
                          <Checkbox
                            checked={ch.enabled}
                            onChange={(e) =>
                              updateCh({ enabled: e.target.checked })
                            }
                          >
                            <span className="font-medium text-neutral-900">
                              {plat.label}
                            </span>
                          </Checkbox>
                          <Tag className="!m-0">{plat.kinds}</Tag>
                        </Space>
                        <span className="text-xs text-neutral-400">
                          {ch.enabled ? "默认发布" : "按需勾选"}
                        </span>
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                        <Input
                          value={ch.collection}
                          onChange={(e) =>
                            updateCh({ collection: e.target.value })
                          }
                          placeholder="默认合集 / 专栏名"
                        />
                        <Input
                          value={ch.defaultTags}
                          onChange={(e) =>
                            updateCh({ defaultTags: e.target.value })
                          }
                          placeholder="默认话题标签，如 #传统医学 #科普"
                        />
                        <Input
                          value={ch.copyStyle}
                          onChange={(e) =>
                            updateCh({ copyStyle: e.target.value })
                          }
                          placeholder="渠道文案风格 / 账号备注"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </Card>
          </div>
        ) : null}

        {activeTab === "brandkit" ? (
          <div className="max-w-4xl">
            <BrandKitPanel
              scope="persona"
              scopeId={persona.id}
              title="账号级 Brand Kit 资产（跨系列通用：片头/片尾、叮音效、克隆音色）"
              assets={persona.assets || []}
              ossEnabled={Boolean(health?.ossEnabled)}
              voiceConfig={persona.publishConfig?.voiceConfig}
              onSaveVoiceConfig={handleSaveVoiceConfig}
              onChanged={onReloadAll}
            />
          </div>
        ) : null}

        {activeTab === "lexicon" ? (
          <div className="max-w-5xl">
            <LexiconPanel
              scope="persona"
              scopeId={persona.id}
              title="全局通用正音词库（跨所有系列复用）"
              description="存放跨系列通用的中文多音字、连读变调与易错词；配音时自动与各系列专名词库合并，字幕始终保持原字。"
            />
          </div>
        ) : null}

        {activeTab === "mcp" ? (
          <div className="max-w-3xl">
            <Card
              title="标准 MCP 接入端点"
              extra={
                <Button
                  size="small"
                  icon={<CopyOutlined />}
                  onClick={async () => {
                    await navigator.clipboard.writeText(mcpUrl);
                    message.success("已复制到剪贴板");
                  }}
                >
                  复制地址
                </Button>
              }
            >
              <p className="mt-0 text-xs text-neutral-500">
                Workbuddy / Codex / Claude 等客户端连接此端点后，可直接读取人设
                Soul、写作规范文档、渠道配置、系列 Playbook、Brand Kit
                资产，并同步口播稿、分镜表与多版本视频：
              </p>
              <div className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2.5 font-mono text-xs">
                {mcpUrl}
              </div>
              <p className="mb-0 mt-3 text-xs text-neutral-500">
                本地 stdio 代理命令：<code>npm run mcp</code>（或{" "}
                <code>node cli.mjs mcp</code>）
              </p>
            </Card>
          </div>
        ) : null}
      </div>

      <Modal
        open={newDocOpen}
        title="新建规范 / 资料文档"
        onCancel={() => setNewDocOpen(false)}
        onOk={handleCreateDoc}
        okText="创建"
      >
        <div className="space-y-3 pt-2">
          <Input
            value={newDocTitle}
            onChange={(e) => setNewDocTitle(e.target.value)}
            placeholder="文档名，如：短视频钩子规范"
          />
          <Select
            className="w-full"
            value={newDocCat}
            onChange={setNewDocCat}
            options={Object.entries(DOC_CATEGORY_LABELS).map(([k, v]) => ({
              value: k,
              label: v,
            }))}
          />
        </div>
      </Modal>
    </div>
  );
}
