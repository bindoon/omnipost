import React, { useEffect, useMemo, useState } from "react";
import {
  App as AntdApp,
  Button,
  Card,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
} from "antd";
import {
  CopyOutlined,
  DeleteOutlined,
  EditOutlined,
  ImportOutlined,
  PlusOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import { api } from "../api.js";

const CATEGORY_LABELS = {
  polyphone: "多音字",
  terminology: "专有名词",
  foreign: "外文音译",
  sandhi: "连读变调",
  other: "其他",
};

const CATEGORY_COLORS = {
  polyphone: "blue",
  terminology: "purple",
  foreign: "cyan",
  sandhi: "gold",
  other: "default",
};

export function LexiconPanel({
  scope,
  scopeId,
  projectSlug = "",
  title,
  description,
}) {
  const { message } = AntdApp.useApp();
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [catFilter, setCatFilter] = useState("all");

  // Add/Edit modal
  const [editOpen, setEditOpen] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [word, setWord] = useState("");
  const [indextts, setIndextts] = useState("");
  const [edge, setEdge] = useState("");
  const [alignHint, setAlignHint] = useState("");
  const [category, setCategory] = useState(
    scope === "project" ? "terminology" : "polyphone",
  );
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  // Batch JSON import modal
  const [importOpen, setImportOpen] = useState(false);
  const [importJson, setImportJson] = useState("");
  const [importing, setImporting] = useState(false);

  async function loadEntries() {
    if (!scopeId) return;
    setLoading(true);
    try {
      const data = await api(
        `/api/lexicon?scope=${encodeURIComponent(scope)}&scopeId=${encodeURIComponent(scopeId)}`,
      );
      setEntries(data.entries || []);
    } catch (e) {
      message.error(e.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadEntries();
  }, [scope, scopeId]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (catFilter !== "all" && e.category !== catFilter) return false;
      if (!q) return true;
      return (
        e.word.toLowerCase().includes(q) ||
        (e.indextts || "").toLowerCase().includes(q) ||
        (e.edge || "").toLowerCase().includes(q) ||
        (e.note || "").toLowerCase().includes(q)
      );
    });
  }, [entries, query, catFilter]);

  function openNew() {
    setEditingId(null);
    setWord("");
    setIndextts("");
    setEdge("");
    setAlignHint("");
    setCategory(scope === "project" ? "terminology" : "polyphone");
    setNote("");
    setEditOpen(true);
  }

  function openEdit(record) {
    setEditingId(record.id);
    setWord(record.word || "");
    setIndextts(record.indextts || "");
    setEdge(record.edge || "");
    setAlignHint(record.alignHint || "");
    setCategory(record.category || "polyphone");
    setNote(record.note || "");
    setEditOpen(true);
  }

  async function handleSave() {
    if (!word.trim()) return message.warning("请填写原词（字幕展示字）");
    setSaving(true);
    try {
      await api("/api/lexicon", "POST", {
        scope,
        scopeId,
        id: editingId || undefined,
        word: word.trim(),
        indextts: indextts.trim(),
        edge: edge.trim(),
        alignHint: alignHint.trim(),
        category,
        note: note.trim(),
      });
      setEditOpen(false);
      await loadEntries();
      message.success(editingId ? "词条已更新" : "词条已添加");
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id) {
    try {
      await api(`/api/lexicon/${encodeURIComponent(id)}`, "DELETE");
      await loadEntries();
      message.success("已删除词条");
    } catch (e) {
      message.error(e.message);
    }
  }

  async function handleImport() {
    if (!importJson.trim()) return message.warning("请粘贴 JSON 内容");
    setImporting(true);
    try {
      const parsed = JSON.parse(importJson);
      const list = Array.isArray(parsed) ? parsed : parsed.entries;
      if (!Array.isArray(list) || !list.length) {
        throw new Error("未找到 entries 数组");
      }
      const res = await api("/api/lexicon", "POST", {
        scope,
        scopeId,
        entries: list,
      });
      setImportOpen(false);
      setImportJson("");
      await loadEntries();
      message.success(`已导入 / 更新 ${res.count} 条正音词条`);
    } catch (e) {
      message.error(e.message);
    } finally {
      setImporting(false);
    }
  }

  async function handleCopyExport() {
    try {
      let data;
      if (scope === "project" && projectSlug) {
        data = await api(`/api/projects/${encodeURIComponent(projectSlug)}/lexicon`);
      } else {
        data = {
          schema: "omnipost-lexicon-v1",
          entries: entries.map(({ word: w, indextts: idx, edge: ed, alignHint: ah, category: cat, note: n }) => ({
            word: w,
            indextts: idx,
            edge: ed,
            ...(ah ? { alignHint: ah } : {}),
            category: cat,
            note: n,
          })),
        };
      }
      await navigator.clipboard.writeText(JSON.stringify(data, null, 2));
      message.success(
        scope === "project"
          ? "已复制合并后的完整词库 JSON（含人设通用词 + 本系列专名）"
          : "已复制词库 JSON",
      );
    } catch (e) {
      message.error(e.message);
    }
  }

  return (
    <>
      <Card
        title={
          <div className="flex items-center gap-2">
            <span>{title}</span>
            <span className="text-xs font-normal text-neutral-400">
              {entries.length} 条
            </span>
          </div>
        }
        extra={
          <Space size={6}>
            <Button
              size="small"
              icon={<CopyOutlined />}
              onClick={handleCopyExport}
            >
              {scope === "project" ? "复制合并 JSON" : "复制 JSON"}
            </Button>
            <Button
              size="small"
              icon={<ImportOutlined />}
              onClick={() => setImportOpen(true)}
            >
              导入 JSON
            </Button>
            <Button
              size="small"
              type="primary"
              icon={<PlusOutlined />}
              onClick={openNew}
            >
              新增词条
            </Button>
          </Space>
        }
        className="mt-4"
      >
        {description ? (
          <p className="mb-3 mt-0 text-xs text-neutral-500">{description}</p>
        ) : null}

        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Input
            size="small"
            prefix={<SearchOutlined className="text-neutral-400" />}
            placeholder="搜索原词、拼音覆写或说明..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            allowClear
            className="w-64"
          />
          <Select
            size="small"
            value={catFilter}
            onChange={setCatFilter}
            className="w-32"
            options={[
              { value: "all", label: "全部分类" },
              ...Object.entries(CATEGORY_LABELS).map(([k, v]) => ({
                value: k,
                label: v,
              })),
            ]}
          />
        </div>

        <Table
          size="small"
          rowKey="id"
          loading={loading}
          dataSource={filtered}
          pagination={{ pageSize: 12, hideOnSinglePage: true }}
          columns={[
            {
              title: "原词（字幕保留）",
              dataIndex: "word",
              width: 140,
              render: (v) => (
                <span className="font-medium text-neutral-900">{v}</span>
              ),
            },
            {
              title: "IndexTTS-2.5 拼音覆写",
              dataIndex: "indextts",
              render: (v) => (
                <code className="rounded bg-neutral-100 px-1.5 py-0.5 text-xs text-neutral-800">
                  {v || "—"}
                </code>
              ),
            },
            {
              title: "Edge 同音覆写",
              dataIndex: "edge",
              width: 120,
              render: (v) => (
                <span className="text-xs text-neutral-600">{v || "—"}</span>
              ),
            },
            {
              title: "分类",
              dataIndex: "category",
              width: 90,
              render: (c) => (
                <Tag color={CATEGORY_COLORS[c] || "default"} className="!m-0">
                  {CATEGORY_LABELS[c] || c}
                </Tag>
              ),
            },
            {
              title: "读音说明",
              dataIndex: "note",
              render: (v, row) => (
                <span className="text-xs text-neutral-500">
                  {v}
                  {row.alignHint ? ` · Qwen对齐: ${row.alignHint}` : ""}
                </span>
              ),
            },
            {
              title: "操作",
              width: 88,
              render: (_, row) => (
                <Space size={4}>
                  <Button
                    size="small"
                    type="text"
                    icon={<EditOutlined />}
                    onClick={() => openEdit(row)}
                  />
                  <Popconfirm
                    title="确认删除该词条？"
                    onConfirm={() => handleDelete(row.id)}
                  >
                    <Button
                      size="small"
                      type="text"
                      danger
                      icon={<DeleteOutlined />}
                    />
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
        />
      </Card>

      <Modal
        open={editOpen}
        title={editingId ? "编辑正音词条" : "新增正音词条"}
        onCancel={() => setEditOpen(false)}
        onOk={handleSave}
        confirmLoading={saving}
        okText="保存"
      >
        <div className="space-y-3 pt-2">
          <div>
            <label className="mb-1 block text-xs text-neutral-500">
              原词（字幕始终保留原字）*
            </label>
            <Input
              value={word}
              onChange={(e) => setWord(e.target.value)}
              placeholder="如：般若 / 一死百了 / nirvāṇa"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-neutral-500">
              IndexTTS-2.5 原生拼音标注（如 &lt;般若|BO1 RE3&gt;）
            </label>
            <Input
              value={indextts}
              onChange={(e) => setIndextts(e.target.value)}
              placeholder="<般若|BO1 RE3>"
              className="!font-mono !text-xs"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-neutral-500">
                Edge TTS 同音字覆写（可选）
              </label>
              <Input
                value={edge}
                onChange={(e) => setEdge(e.target.value)}
                placeholder="如：波惹"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-neutral-500">
                分类
              </label>
              <Select
                className="w-full"
                value={category}
                onChange={setCategory}
                options={Object.entries(CATEGORY_LABELS).map(([k, v]) => ({
                  value: k,
                  label: v,
                }))}
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs text-neutral-500">
              Qwen3 逐字对齐提示（外文音译或易漂移词，可选）
            </label>
            <Input
              value={alignHint}
              onChange={(e) => setAlignHint(e.target.value)}
              placeholder="如：尼尔瓦纳"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-neutral-500">
              读音备注（可选）
            </label>
            <Input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="如：佛学专名 bō rě"
            />
          </div>
        </div>
      </Modal>

      <Modal
        open={importOpen}
        title="批量导入正音词库 JSON"
        onCancel={() => setImportOpen(false)}
        onOk={handleImport}
        confirmLoading={importing}
        okText="导入"
        width={620}
      >
        <p className="mb-2 mt-1 text-xs text-neutral-500">
          兼容 <code>pronunciation-lexicon.json</code> 格式（支持含{" "}
          <code>entries</code> 的对象或词条数组），同词自动更新覆盖。
        </p>
        <Input.TextArea
          rows={12}
          value={importJson}
          onChange={(e) => setImportJson(e.target.value)}
          placeholder='{"entries": [{"word": "般若", "indextts": "<般若|BO1 RE3>", "edge": "波惹", "note": "佛学专名 bō rě"}]}'
          className="!font-mono !text-xs"
        />
      </Modal>
    </>
  );
}
