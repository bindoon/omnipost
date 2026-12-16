import React, { useCallback, useEffect, useState } from "react";
import {
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import {
  App as AntdApp,
  Avatar,
  Badge,
  Button,
  Input,
  Layout,
  Menu,
  Modal,
  Spin,
} from "antd";
import {
  AppstoreOutlined,
  ArrowLeftOutlined,
  FileTextOutlined,
  PlusOutlined,
  SendOutlined,
} from "@ant-design/icons";
import { api, isJobActive } from "./api.js";
import { ProjectsPage } from "./pages/ProjectsPage.jsx";
import { ArticlesPage } from "./pages/ArticlesPage.jsx";
import { PersonaSettingsPage } from "./pages/PersonaSettingsPage.jsx";
import { PublishQueuePage } from "./pages/PublishQueuePage.jsx";

const { Sider, Header, Content } = Layout;

export function App() {
  const { message } = AntdApp.useApp();
  const navigate = useNavigate();
  const location = useLocation();

  const [loading, setLoading] = useState(true);
  const [health, setHealth] = useState(null);
  const [persona, setPersona] = useState(null);
  const [projects, setProjects] = useState([]);
  const [articles, setArticles] = useState([]);
  const [jobs, setJobs] = useState([]);

  const [newProjOpen, setNewProjOpen] = useState(false);
  const [newProjTitle, setNewProjTitle] = useState("");
  const [newProjSlug, setNewProjSlug] = useState("");

  const loadAll = useCallback(async () => {
    const [h, p, projData, artData, jobsData] = await Promise.all([
      api("/health"),
      api("/api/personas/default"),
      api("/api/projects?personaId=default"),
      api("/api/articles?personaId=default").catch(() => ({ articles: [] })),
      api("/jobs"),
    ]);
    setHealth(h);
    setPersona(p);
    setProjects(projData.projects || []);
    setArticles(artData.articles || []);
    setJobs(
      (jobsData.jobs || []).sort((a, b) =>
        String(b.createdAt || "").localeCompare(String(a.createdAt || "")),
      ),
    );
    setLoading(false);
  }, []);

  useEffect(() => {
    // Gracefully upgrade legacy #/... links to clean BrowserRouter paths
    if (location.pathname === "/" && window.location.hash.startsWith("#/")) {
      navigate(window.location.hash.slice(1), { replace: true });
    }
    loadAll().catch((err) => {
      message.error("加载失败：" + err.message);
      setLoading(false);
    });
  }, [loadAll]);

  const hasRunningJobs = jobs.some(isJobActive);
  useEffect(() => {
    if (!hasRunningJobs) return;
    const timer = setInterval(() => {
      Promise.all([api("/health"), api("/jobs")])
        .then(([h, jobsData]) => {
          setHealth(h);
          setJobs(
            (jobsData.jobs || []).sort((a, b) =>
              String(b.createdAt || "").localeCompare(String(a.createdAt || "")),
            ),
          );
        })
        .catch(() => {});
    }, 2000);
    return () => clearInterval(timer);
  }, [hasRunningJobs]);

  const isPersona = location.pathname.startsWith("/persona");
  const isQueue = location.pathname.startsWith("/queue");
  const isArticles = location.pathname.startsWith("/articles");
  const activeMenuKey = isQueue
    ? "queue"
    : isArticles
      ? "articles"
      : isPersona
        ? ""
        : "projects";
  const currentProjectSlug = location.pathname.startsWith("/projects/")
    ? decodeURIComponent(location.pathname.split("/")[2] || "")
    : projects[0]?.slug || "";

  async function handleCreateProject() {
    if (!newProjTitle.trim()) return message.warning("请填写项目名");
    try {
      const created = await api("/api/projects", "POST", {
        personaId: "default",
        title: newProjTitle.trim(),
        slug: newProjSlug.trim() || undefined,
      });
      setNewProjOpen(false);
      setNewProjTitle("");
      setNewProjSlug("");
      await loadAll();
      navigate(`/projects/${encodeURIComponent(created.slug)}/playbook`);
      message.success("项目已创建：" + created.title);
    } catch (err) {
      message.error(err.message);
    }
  }

  const dbLabel = health?.dbDriver === "postgres" ? "PostgreSQL" : "SQLite";
  const ossLabel = health?.ossEnabled
    ? `OSS · ${health.ossBucket || "taxin"}`
    : "本地存储";

  return (
    <Layout className="h-full overflow-hidden">
      <Sider width={240} theme="light" className="studio-sider">
        <div className="flex h-[64px] shrink-0 items-center gap-2.5 px-1.5">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-neutral-900 text-[13px] font-semibold text-white">
            O
          </span>
          <div className="min-w-0 leading-tight">
            <div className="truncate text-[15px] font-semibold text-neutral-900">
              Omnipost
            </div>
            <div className="truncate text-[11px] text-neutral-500">
              Creator Studio
            </div>
          </div>
        </div>

        <Menu
          mode="inline"
          selectedKeys={activeMenuKey ? [activeMenuKey] : []}
          onClick={({ key }) => {
            if (key === "queue") navigate("/queue");
            else if (key === "articles") navigate("/articles");
            else if (projects[0])
              navigate(`/projects/${encodeURIComponent(projects[0].slug)}`);
            else navigate("/projects");
          }}
          items={[
            {
              key: "projects",
              icon: <AppstoreOutlined />,
              label: "视频系列",
            },
            {
              key: "articles",
              icon: <FileTextOutlined />,
              label: (
                <div className="flex items-center justify-between">
                  <span>公众号文章</span>
                  {articles.length ? (
                    <span className="rounded-full bg-black/5 px-1.5 text-[11px] text-neutral-500">
                      {articles.length}
                    </span>
                  ) : null}
                </div>
              ),
            },
            {
              key: "queue",
              icon: <SendOutlined />,
              label: (
                <div className="flex items-center justify-between">
                  <span>发布队列</span>
                  {jobs.length ? (
                    <span className="rounded-full bg-black/5 px-1.5 text-[11px] text-neutral-500">
                      {jobs.length}
                    </span>
                  ) : null}
                </div>
              ),
            },
          ]}
        />

        <div className="mt-3 flex min-h-0 flex-1 flex-col border-t border-neutral-200/80 pt-3">
          <div className="mb-1.5 flex items-center justify-between px-2">
            <span className="text-[11px] font-medium text-neutral-400">
              系列项目
            </span>
            <Button
              size="small"
              type="text"
              icon={<PlusOutlined />}
              className="!h-6 !px-1.5 !text-[11px] !text-neutral-500"
              onClick={() => setNewProjOpen(true)}
            >
              新建
            </Button>
          </div>
          <div className="flex-1 space-y-0.5 overflow-y-auto">
            {projects.map((p) => {
              const selected =
                !isQueue && !isPersona && !isArticles && p.slug === currentProjectSlug;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() =>
                    navigate(`/projects/${encodeURIComponent(p.slug)}`)
                  }
                  className={`flex w-full cursor-pointer flex-col items-start rounded-lg border-0 px-2.5 py-2 text-left transition-colors ${
                    selected
                      ? "bg-[#eeeeee]"
                      : "bg-transparent hover:bg-[#f2f2f2]"
                  }`}
                >
                  <span className="w-full truncate text-[13px] font-medium text-neutral-900">
                    {p.title}
                  </span>
                  <span className="text-[11px] text-neutral-400">
                    {p.episodeCount} 集 · {p.videoVersionCount} 版视频
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-auto space-y-1 border-t border-neutral-200/80 pt-2.5 px-2">
          <div className="flex items-center gap-2 text-xs text-neutral-500">
            <Badge status={health?.connected ? "success" : "default"} />
            <span>{health?.connected ? "浏览器扩展在线" : "浏览器扩展未连接"}</span>
          </div>
          <div className="text-[11px] text-neutral-400">
            {dbLabel} · {ossLabel}
          </div>
        </div>
      </Sider>

      <Layout className="min-w-0 overflow-hidden !bg-white">
        <Header className="!flex !h-14 !items-center !justify-between !border-b !border-neutral-100 !bg-white !px-6 !leading-none">
          <div className="flex items-center gap-2.5">
            {isPersona ? (
              <>
                <Button
                  size="small"
                  type="text"
                  icon={<ArrowLeftOutlined />}
                  onClick={() =>
                    navigate(
                      projects[0]
                        ? `/projects/${encodeURIComponent(projects[0].slug)}`
                        : "/projects",
                    )
                  }
                >
                  返回
                </Button>
                <span className="text-[15px] font-semibold text-neutral-900">
                  人设设置
                </span>
                <span className="text-xs text-neutral-400">
                  全局品味、规范文档与多渠道配置
                </span>
              </>
            ) : isArticles ? (
              <>
                <span className="text-[15px] font-semibold text-neutral-900">
                  公众号文章
                </span>
                <span className="text-xs text-neutral-400">
                  参考人设规范写作 · 仅发布至微信公众号
                </span>
              </>
            ) : isQueue ? (
              <span className="text-[15px] font-semibold text-neutral-900">
                发布与定时队列
              </span>
            ) : (
              <span className="text-xs text-neutral-400">
                创作中台 · 视频系列工作区
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => navigate("/persona/soul")}
            className={`inline-flex h-9 cursor-pointer items-center gap-2 rounded-full border pl-1.5 pr-3 text-[13px] font-medium transition-colors ${
              isPersona
                ? "border-neutral-900 bg-neutral-900 text-white"
                : "border-neutral-200 bg-[#fafafa] text-neutral-900 hover:bg-neutral-100"
            }`}
          >
            <Avatar
              size={24}
              className={
                isPersona
                  ? "!bg-white !text-neutral-900 !text-xs !font-semibold"
                  : "!bg-neutral-900 !text-white !text-xs !font-semibold"
              }
            >
              {(persona?.name || "人").slice(0, 1)}
            </Avatar>
            <span>{persona?.name || "默认人设"}</span>
            <span
              className={`text-[11px] font-normal ${
                isPersona ? "text-white/70" : "text-neutral-400"
              }`}
            >
              人设设置
            </span>
          </button>
        </Header>

        <Content className="min-h-0 flex-1 overflow-hidden">
          {loading ? (
            <div className="flex h-full items-center justify-center">
              <Spin />
            </div>
          ) : (
            <Routes>
              <Route
                path="/projects"
                element={
                  <ProjectsPage
                    projects={projects}
                    persona={persona}
                    health={health}
                    onReloadAll={loadAll}
                    mode="episodes"
                  />
                }
              />
              <Route
                path="/projects/:projectSlug"
                element={
                  <ProjectsPage
                    projects={projects}
                    persona={persona}
                    health={health}
                    onReloadAll={loadAll}
                    mode="episodes"
                  />
                }
              />
              <Route
                path="/projects/:projectSlug/playbook"
                element={
                  <ProjectsPage
                    projects={projects}
                    persona={persona}
                    health={health}
                    onReloadAll={loadAll}
                    mode="playbook"
                  />
                }
              />
              <Route
                path="/projects/:projectSlug/assets"
                element={
                  <ProjectsPage
                    projects={projects}
                    persona={persona}
                    health={health}
                    onReloadAll={loadAll}
                    mode="assets"
                  />
                }
              />
              <Route
                path="/projects/:projectSlug/lexicon"
                element={
                  <ProjectsPage
                    projects={projects}
                    persona={persona}
                    health={health}
                    onReloadAll={loadAll}
                    mode="lexicon"
                  />
                }
              />
              <Route
                path="/projects/:projectSlug/episodes/:episodeNo/:epTab"
                element={
                  <ProjectsPage
                    projects={projects}
                    persona={persona}
                    health={health}
                    onReloadAll={loadAll}
                    mode="episodes"
                  />
                }
              />
              <Route
                path="/persona"
                element={<Navigate to="/persona/soul" replace />}
              />
              <Route
                path="/persona/:personaTab"
                element={
                  <PersonaSettingsPage
                    persona={persona}
                    health={health}
                    onReloadAll={loadAll}
                  />
                }
              />
              <Route
                path="/persona/:personaTab/:docSlug"
                element={
                  <PersonaSettingsPage
                    persona={persona}
                    health={health}
                    onReloadAll={loadAll}
                  />
                }
              />
              <Route
                path="/articles"
                element={
                  <ArticlesPage
                    articles={articles}
                    projects={projects}
                    persona={persona}
                    health={health}
                    onReloadAll={loadAll}
                  />
                }
              />
              <Route
                path="/articles/:articleId"
                element={
                  <ArticlesPage
                    articles={articles}
                    projects={projects}
                    persona={persona}
                    health={health}
                    onReloadAll={loadAll}
                  />
                }
              />
              <Route
                path="/queue"
                element={
                  <PublishQueuePage
                    jobs={jobs}
                    health={health}
                    onReloadAll={loadAll}
                  />
                }
              />
              <Route
                path="*"
                element={
                  <Navigate
                    to={
                      projects[0]
                        ? `/projects/${encodeURIComponent(projects[0].slug)}`
                        : "/projects"
                    }
                    replace
                  />
                }
              />
            </Routes>
          )}
        </Content>
      </Layout>

      <Modal
        open={newProjOpen}
        title="新建系列项目"
        onCancel={() => setNewProjOpen(false)}
        onOk={handleCreateProject}
        okText="创建"
      >
        <div className="space-y-3 pt-2">
          <Input
            value={newProjTitle}
            onChange={(e) => setNewProjTitle(e.target.value)}
            placeholder="项目名，如：易经科普"
          />
          <Input
            value={newProjSlug}
            onChange={(e) => setNewProjSlug(e.target.value)}
            placeholder="英文标识（可选），如：i-ching"
          />
        </div>
      </Modal>
    </Layout>
  );
}
