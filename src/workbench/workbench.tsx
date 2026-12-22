"use client";

import {
  ArrowUp,
  Download,
  ExternalLink,
  Monitor,
  Pencil,
  Plus,
  Smartphone,
  Upload,
} from "lucide-react";
import {
  useEffectEvent,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { LoadingLabel, LoadingSpinner } from "./loading-indicator";
import { api, MissingProject, UnconfirmedResponse } from "./api";
import { ProjectPicker } from "./project-picker";
import type { Generation, Project, ProjectListItem } from "./types";
import styles from "./workbench.module.css";

const examples = [
  ["旅行预算器", "做一个旅行预算器，可以添加支出、按类别筛选并显示剩余预算。"],
  [
    "品牌官网",
    "做一个简洁精致的品牌官网，包含醒目的首屏、产品亮点、精选案例和联系区，适配手机。",
  ],
  [
    "管理后台",
    "做一个清晰的订单管理后台，包含侧栏、统计卡片和可搜索筛选的订单表格。使用演示数据，支持更新订单状态。",
  ],
];
const projectKey = "promptship:last-project";

async function recoverGeneration(projectId: string, generationId: string) {
  const deadline = Date.now() + 15_000;
  do {
    try {
      const latest = await api<Project>(
        "/api/projects/" + projectId,
        "GET",
        undefined,
        AbortSignal.timeout(5_000),
      );
      const generation = latest.generations.find(
        ({ id }) => id === generationId,
      );
      if (generation) return { latest, generation };
    } catch (error) {
      if (!(error instanceof UnconfirmedResponse)) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  } while (Date.now() < deadline);
  throw new Error("暂时无法确认生成状态，请重新打开此项目查看。");
}

const stages = {
  queued: "等待生成",
  requesting: "正在生成代码",
  waiting: "准备自动重试",
  correcting: "正在自动纠错",
  building: "正在校验和构建",
  saving: "正在保存版本",
};
function Progress({ job }: { job: Generation }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const elapsed = Math.max(
    0,
    Math.floor((now - Date.parse(job.startedAt)) / 1000),
  );
  const wait = job.retryAt
    ? Math.ceil((Date.parse(job.retryAt) - now) / 1000)
    : 0;
  return (
    <span className={styles.progress}>
      <span className={styles.loadingStatus} role="status">
        <LoadingSpinner />
        {job.phase === "waiting" && job.detail
          ? job.detail
          : job.phase
            ? stages[job.phase]
            : "正在生成应用"}
      </span>
      <span>
        {job.attempts > 0 && `第 ${job.attempts}/3 次 · `}已用 {elapsed} 秒
        {wait > 0 && ` · ${wait} 秒后重试`}
      </span>
      <span>可切换项目或关闭页面，稍后回来查看。</span>
    </span>
  );
}

function rememberProject(id?: string | null) {
  try {
    if (id === null) localStorage.removeItem(projectKey);
    else if (id) localStorage.setItem(projectKey, id);
    else return localStorage.getItem(projectKey);
  } catch {
    // The workbench can still restore the latest server-side project.
  }
  return null;
}

type View = "draft" | "versions" | "live";

export function Workbench() {
  const [removed, setRemoved] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [project, setProject] = useState<Project | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [view, setView] = useState<View>("draft");
  const [phone, setPhone] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [sent, setSent] = useState("");
  const [operation, setOperation] = useState<
    | "opening"
    | "creating"
    | "generating"
    | "stopping"
    | "recovering"
    | "renaming"
    | "publishing"
    | "packaging"
    | null
  >("opening");
  const [error, setError] = useState("");
  const [publishError, setPublishError] = useState("");
  const [publishTarget, setPublishTarget] = useState<number | null>(null);
  const [apkTarget, setApkTarget] = useState<number | null>(null);
  const [apkError, setApkError] = useState("");
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const [renameError, setRenameError] = useState("");
  const busy = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const apkDialog = useRef<HTMLDialogElement>(null);
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const dialogue = useRef<HTMLDivElement>(null);
  const titleButton = useRef<HTMLButtonElement>(null);
  const returnTitleFocus = useRef(false);

  useEffect(() => {
    if (titleDraft === null && !operation && returnTitleFocus.current) {
      returnTitleFocus.current = false;
      titleButton.current?.focus();
    }
  }, [titleDraft, operation]);

  useEffect(() => {
    let current = true;
    async function restore() {
      try {
        const last = removed ? null : rememberProject();
        let recovered: Project | undefined;
        if (last && /^[0-9a-f-]{36}$/.test(last)) {
          try {
            recovered = await api<Project>(
              "/api/projects/" + encodeURIComponent(last),
            );
          } catch (error) {
            if (!(error instanceof MissingProject)) throw error;
          }
        }
        if (!recovered) {
          const [first] = await api<ProjectListItem[]>("/api/projects");
          if (first)
            recovered = await api<Project>("/api/projects/" + first.id);
        }
        if (current) {
          rememberProject(recovered?.id ?? null);
          setProject(recovered ?? null);
          setSelected(recovered?.versions[0]?.number ?? null);
        }
      } catch (error) {
        if (current)
          setError(error instanceof Error ? error.message : "项目恢复失败。");
      } finally {
        if (current) setOperation(null);
      }
    }
    void restore();
    return () => {
      current = false;
    };
  }, [removed]);

  const historyLength = project?.generations.length;
  useEffect(() => {
    const list = dialogue.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [historyLength, sent]);

  const draft = project?.versions.find(
    (version) => version.number === selected,
  );
  const online = view === "live" && project?.publishedVersion;
  const sourceVersion = online
    ? project?.versions.find((version) => version.number === online)
    : draft;
  const apkVersion = online || draft?.number;
  const apkBuild = project?.builds.find((build) => build.version === apkTarget);
  const building =
    apkBuild?.status === "queued" || apkBuild?.status === "building";
  const pending = project?.generations.find(
    (generation) => generation.status === "pending",
  );
  const generating = pending?.id;
  const [disconnected, setDisconnected] = useState(false);
  const opening = operation === "opening";
  const creating = operation === "creating";
  const recovering = operation === "recovering";
  const generationBusy =
    operation === "generating" || recovering || !!generating;
  const generationStatus = recovering
    ? "正在确认生成结果"
    : draft
      ? "正在生成新版本"
      : "正在生成应用";
  const projectStatus = creating
    ? "正在新建项目"
    : opening
      ? "正在加载项目"
      : null;
  const workspaceStatus =
    projectStatus ??
    (pending?.phase
      ? stages[pending.phase]
      : generationBusy
        ? generationStatus
        : null);
  const showingContent = view === "versions" || !!online || !!draft;
  const renaming = operation === "renaming";
  const publishing = operation === "publishing";
  const packaging = operation === "packaging";
  const apkBusy = packaging || building;
  const apkStatus = packaging
    ? "正在提交打包请求"
    : apkBuild?.status === "queued"
      ? "正在排队"
      : apkBuild?.status === "building"
        ? "正在构建安装包"
        : null;
  const activeProject = project?.id;
  const locked = operation !== null;

  useEffect(() => {
    if (!activeProject || (!building && !generating) || locked) return;
    let current = true;
    let reading = false;
    const refresh = setInterval(async () => {
      if (reading || busy.current) return;
      reading = true;
      try {
        const latest = await api<Project>(
          "/api/projects/" + activeProject,
          "GET",
          undefined,
          AbortSignal.timeout(8000),
        );
        if (!current || busy.current) return;
        setDisconnected(false);
        setProject(latest);
        const done = latest.generations.find((item) => item.id === generating);
        if (done?.status === "succeeded") setSelected(done.version);
      } catch (error) {
        if (!current || busy.current) return;
        if (error instanceof MissingProject) handleRemoteDelete(activeProject);
        else setDisconnected(true);
      } finally {
        reading = false;
      }
    }, 2_000);
    return () => {
      current = false;
      clearInterval(refresh);
    };
  }, [activeProject, building, generating, locked]);

  function showProject(item: Project, pick?: number | null) {
    setNotice("");
    setDisconnected(false);
    setProject(item);
    setSelected(pick === undefined ? (item.versions[0]?.number ?? null) : pick);
    rememberProject(item.id);
  }

  async function run(
    kind: NonNullable<typeof operation>,
    task: () => Promise<void>,
    onError = setError,
  ) {
    if (busy.current) return;
    busy.current = true;
    let restoring = false;
    setOperation(kind);
    onError("");
    try {
      await task();
    } catch (error) {
      if (
        error instanceof MissingProject &&
        activeProject &&
        kind !== "opening"
      ) {
        restoring = true;
        projectRemoved(activeProject, true);
      } else
        onError(error instanceof Error ? error.message : "操作失败，请重试。");
    } finally {
      if (!restoring) setOperation(null);
      busy.current = false;
    }
  }

  function projectRemoved(id: string, remote = false) {
    if (id !== activeProject) return;
    dialog.current?.close();
    apkDialog.current?.close();
    setOperation("opening");
    rememberProject(null);
    setProject(null);
    setView("draft");
    setPrompt("");
    setTitleDraft(null);
    setSelected(null);
    setError("");
    setNotice(remote ? "当前项目已在其他页面删除。" : "项目已永久删除。");
    setRemoved(id);
  }
  const handleRemoteDelete = useEffectEvent((id: string) =>
    projectRemoved(id, true),
  );

  const deletionChannel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (!("BroadcastChannel" in window)) return;
    const channel = new BroadcastChannel("promptship:deleted");
    deletionChannel.current = channel;
    channel.onmessage = ({ data }) => {
      if (typeof data === "string") handleRemoteDelete(data);
    };
    return () => {
      channel.close();
      deletionChannel.current = null;
    };
  }, []);

  function openProject(id?: string) {
    void run(id ? "opening" : "creating", async () => {
      const item = id
        ? await api<Project>("/api/projects/" + id)
        : await api<Project>("/api/projects", "POST");
      showProject(item);
      setView("draft");
      setPrompt("");
      setTitleDraft(null);
      setRenameError("");
    });
  }

  function closeTitleEditor() {
    returnTitleFocus.current = true;
    setTitleDraft(null);
    setRenameError("");
  }

  function saveTitle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!project || !titleDraft?.trim()) return;
    void run(
      "renaming",
      async () => {
        const next = await api<Project>(
          "/api/projects/" + project.id,
          "PATCH",
          {
            title: titleDraft.trim(),
          },
        );
        showProject(next, selected);
        closeTitleEditor();
      },
      setRenameError,
    );
  }

  function stop() {
    if (!pending || !activeProject) return;
    void run("stopping", async () => {
      const latest = await api<Project>(
        "/api/projects/" + activeProject + "/generate",
        "DELETE",
        { generationId: pending.id },
        AbortSignal.timeout(10000),
      );
      showProject(latest, selected);
    });
  }
  function generate(request = prompt.trim(), baseVersion = selected) {
    if (locked || generating || !request) return;
    void run("generating", async () => {
      const generationId = crypto.randomUUID();
      setView("draft");
      setSent(request);
      let target = project;
      try {
        if (!target) {
          target = await api<Project>("/api/projects", "POST");
          showProject(target);
        }
        const next = await api<Project>(
          "/api/projects/" + target.id + "/generate",
          "POST",
          {
            prompt: request,
            baseVersion,
            generationId,
          },
          AbortSignal.timeout(12000),
        );
        showProject(
          next,
          next.generations.find((g) => g.id === generationId)?.version ??
            baseVersion,
        );
        setPrompt("");
      } catch (error) {
        if (target && error instanceof UnconfirmedResponse) {
          setOperation("recovering");
          const { latest, generation } = await recoverGeneration(
            target.id,
            generationId,
          );
          showProject(latest, generation.version ?? baseVersion);
          setPrompt("");
          return;
        }
        if (target) {
          try {
            showProject(
              await api<Project>("/api/projects/" + target.id),
              selected,
            );
          } catch {
            // Preserve the current preview if the API remains unreachable.
          }
        }
        throw error;
      } finally {
        setSent("");
      }
    });
  }

  function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!project || !publishTarget) return;
    void run(
      "publishing",
      async () => {
        const next = await api<Project>(
          "/api/projects/" + project.id + "/publish",
          "POST",
          { version: publishTarget },
        );
        showProject(next, selected);
        setView("live");
        dialog.current?.close();
      },
      setPublishError,
    );
  }

  function queueApk() {
    if (!project || !apkTarget) return;
    void run(
      "packaging",
      async () => {
        const next = await api<Project>(
          "/api/projects/" + project.id + "/apk",
          "POST",
          { version: apkTarget },
        );
        showProject(next, selected);
      },
      setApkError,
    );
  }

  return (
    <main className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.brand + " " + styles.row}>
          <span className={styles.logo} aria-hidden="true" />
          <h1>PromptShip</h1>
        </div>
        <div className={styles.row}>
          {project && (
            <ProjectPicker
              active={project}
              key={project.id}
              disabled={locked}
              loading={opening}
              onSelect={openProject}
              onRenamed={(item) => {
                if (item.id === project.id) {
                  setProject(item);
                  setTitleDraft(null);
                }
              }}
              onDeleted={(id) => {
                deletionChannel.current?.postMessage(id);
                if (id === project.id) projectRemoved(id);
                else setNotice("项目已永久删除。");
              }}
            />
          )}
          <button
            type="button"
            className={styles.button}
            disabled={locked}
            aria-busy={creating || undefined}
            onClick={() => openProject()}
          >
            <LoadingLabel active={creating} pending="新建中">
              <Plus size={16} aria-hidden="true" /> 新建项目
            </LoadingLabel>
          </button>
        </div>
      </header>

      {notice && (
        <div role="status" className={styles.notice}>
          {notice}
          <button className={styles.tab} onClick={() => setNotice("")}>
            知道了
          </button>
        </div>
      )}
      <div className={styles.projectBar}>
        <div className={styles.projectHeading}>
          {titleDraft !== null ? (
            <form className={styles.titleEditor} onSubmit={saveTitle}>
              <input
                aria-label="项目名称"
                autoFocus
                maxLength={80}
                value={titleDraft}
                disabled={locked}
                onChange={(event) => setTitleDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") closeTitleEditor();
                }}
              />
              <button
                type="submit"
                className={styles.button}
                disabled={locked || !titleDraft.trim()}
                aria-busy={renaming || undefined}
              >
                <LoadingLabel active={renaming} pending="保存中">
                  保存
                </LoadingLabel>
              </button>
              <button
                type="button"
                className={styles.tab}
                disabled={locked}
                onClick={closeTitleEditor}
              >
                取消
              </button>
              <span className={styles.srOnly} role="status">
                {renaming ? "正在保存项目名称" : null}
              </span>
              {renameError && (
                <p className={styles.error} role="alert">
                  {renameError}
                </p>
              )}
            </form>
          ) : (
            <h2>
              {project ? (
                <button
                  ref={titleButton}
                  type="button"
                  className={styles.titleButton}
                  aria-label={"修改项目名：" + project.title}
                  title={project.title}
                  disabled={locked}
                  onClick={() => setTitleDraft(project.title)}
                >
                  <span>{project.title}</span>
                  <Pencil size={14} aria-hidden="true" />
                </button>
              ) : projectStatus ? (
                "工作台"
              ) : (
                "未命名项目"
              )}
            </h2>
          )}
          <div
            className={
              styles.row +
              (projectStatus && !project ? " " + styles.hiddenMeta : "")
            }
            aria-live="polite"
          >
            <span className={styles.muted}>
              {draft ? "草稿 V" + draft.number : "待生成"}
            </span>
            <span
              className={
                project?.publishedVersion ? styles.livePill : styles.pill
              }
            >
              {project?.publishedVersion
                ? "线上 V" + project.publishedVersion
                : "未发布"}
            </span>
          </div>
        </div>
        <div className={styles.row}>
          {sourceVersion?.hasSource && project && (
            <a
              className={styles.button}
              href={`/promptship/api/projects/${project.id}/versions/${sourceVersion.number}/source`}
              download
            >
              <Download size={16} aria-hidden="true" /> 下载源码 V
              {sourceVersion.number}
            </a>
          )}
          <button
            type="button"
            className={styles.button}
            disabled={!apkVersion || locked}
            onClick={() => {
              if (apkVersion) {
                setApkTarget(apkVersion);
                setApkError("");
                apkDialog.current?.showModal();
              }
            }}
          >
            <Download size={16} aria-hidden="true" /> Android APK
          </button>
          <button
            type="button"
            className={styles.button + " " + styles.primary}
            disabled={
              !draft || locked || draft.number === project?.publishedVersion
            }
            onClick={() => {
              if (draft) {
                setPublishTarget(draft.number);
                setPublishError("");
                dialog.current?.showModal();
              }
            }}
          >
            <Upload size={16} aria-hidden="true" />{" "}
            {project?.publishedVersion ? "更新发布" : "发布应用"}
          </button>
        </div>
      </div>

      <div className={styles.layout}>
        <section className={styles.sidebar} aria-label="构建对话">
          <h3>构建对话</h3>
          <div className={styles.dialogue} ref={dialogue} aria-live="polite">
            {project?.generations.map((generation) => (
              <div className={styles.exchange} key={generation.id}>
                <p className={styles.user}>{generation.prompt}</p>
                <div className={styles.agent}>
                  <span className={styles.logoSmall} aria-hidden="true" />
                  <div>
                    <strong>PromptShip</strong>
                    <p
                      className={
                        generation.status === "failed"
                          ? styles.error
                          : styles.muted
                      }
                    >
                      {generation.status === "pending" ? (
                        <Progress job={generation} />
                      ) : (
                        generation.detail
                      )}
                    </p>
                    {generation === project.generations.at(-1) &&
                      (generation.status === "failed" ||
                        generation.status === "cancelled") && (
                        <button
                          type="button"
                          disabled={locked || !!prompt.trim()}
                          className={styles.chip}
                          onClick={() =>
                            generate(generation.prompt, generation.baseVersion)
                          }
                        >
                          重新生成
                          {generation.baseVersion &&
                            `（基于 V${generation.baseVersion}）`}
                        </button>
                      )}
                  </div>
                </div>
              </div>
            ))}
            {sent && (
              <div className={styles.exchange}>
                <p className={styles.user}>{sent}</p>
                <p className={styles.loadingStatus}>
                  <LoadingSpinner />
                  {generationStatus}
                </p>
              </div>
            )}
            {!project?.generations.length && !sent && !projectStatus && (
              <p className={styles.muted}>
                描述你想做的应用，生成后可在右侧直接操作。
              </p>
            )}
          </div>
          <form
            className={styles.composer}
            onSubmit={(event) => {
              event.preventDefault();
              generate();
            }}
          >
            {!draft && (
              <div className={styles.row}>
                {examples.map(([name, value]) => (
                  <button
                    type="button"
                    className={styles.chip}
                    key={name}
                    disabled={locked || generationBusy}
                    onClick={() => {
                      setPrompt(value);
                      promptInput.current?.focus();
                    }}
                  >
                    {name}
                  </button>
                ))}
              </div>
            )}
            <div className={styles.inputBox}>
              <label className={styles.srOnly} htmlFor="prompt">
                应用需求
              </label>
              <textarea
                id="prompt"
                ref={promptInput}
                value={prompt}
                rows={3}
                maxLength={2_000}
                disabled={locked || generationBusy}
                placeholder={
                  draft ? "描述你想改的地方…" : "例如，做一个旅行预算器…"
                }
                onChange={(event) => setPrompt(event.target.value)}
              />
            </div>
            <div className={styles.composerActions}>
              {error && (
                <p className={styles.error} role="alert">
                  {error}
                </p>
              )}
              {pending ? (
                <>
                  {disconnected && (
                    <span role="status" className={styles.muted}>
                      连接中断，正在恢复任务状态…
                    </span>
                  )}
                  <button
                    className={styles.button}
                    type="button"
                    disabled={locked}
                    onClick={stop}
                  >
                    <LoadingLabel
                      active={operation === "stopping"}
                      pending="停止中"
                    >
                      停止生成
                    </LoadingLabel>
                  </button>
                </>
              ) : (
                <button
                  type="submit"
                  className={styles.button + " " + styles.primary}
                  disabled={locked || generationBusy || !prompt.trim()}
                  aria-busy={generationBusy || undefined}
                >
                  <LoadingLabel active={generationBusy} pending="生成中">
                    发送 <ArrowUp size={15} aria-hidden="true" />
                  </LoadingLabel>
                </button>
              )}
            </div>
          </form>
        </section>

        <section className={styles.workspace} aria-label="应用工作区">
          <div className={styles.toolbar}>
            <div className={styles.row} role="group" aria-label="工作区">
              <button
                type="button"
                className={styles.tab}
                aria-pressed={view === "draft"}
                onClick={() => setView("draft")}
              >
                预览
              </button>
              <button
                type="button"
                className={styles.tab}
                aria-pressed={view === "versions"}
                disabled={!project?.versions.length}
                onClick={() => setView("versions")}
              >
                版本记录
              </button>
              {!!project?.publishedVersion && (
                <button
                  type="button"
                  className={styles.tab}
                  aria-pressed={view === "live"}
                  onClick={() => setView("live")}
                >
                  线上版本
                </button>
              )}
            </div>
            <div className={styles.toolbarEnd}>
              {showingContent && workspaceStatus && (
                <span className={styles.loadingStatus} aria-hidden="true">
                  <LoadingSpinner />
                  {workspaceStatus}
                </span>
              )}
              <div className={styles.row} role="group" aria-label="预览宽度">
                <button
                  type="button"
                  className={styles.tab}
                  aria-label="桌面预览"
                  aria-pressed={!phone}
                  onClick={() => setPhone(false)}
                >
                  <Monitor size={16} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={styles.tab}
                  aria-label="手机预览"
                  aria-pressed={phone}
                  onClick={() => setPhone(true)}
                >
                  <Smartphone size={16} aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
          <span className={styles.srOnly} role="status">
            {projectStatus}
          </span>
          <div
            className={styles.stage}
            aria-busy={!!workspaceStatus || undefined}
          >
            {view === "versions" ? (
              <ol className={styles.versions}>
                {project?.versions.map((version) => (
                  <li key={version.number}>
                    <div className={styles.row}>
                      <strong>V{version.number}</strong>
                      {version.number === project.publishedVersion && (
                        <span className={styles.livePill}>线上</span>
                      )}
                    </div>
                    <p className={styles.muted}>{version.summary}</p>
                    <button
                      type="button"
                      className={styles.button}
                      disabled={locked}
                      onClick={() => {
                        setSelected(version.number);
                        setView("draft");
                      }}
                    >
                      预览 V{version.number}
                    </button>
                  </li>
                ))}
              </ol>
            ) : online && project?.publishUrl ? (
              <div
                className={styles.preview + (phone ? " " + styles.phone : "")}
              >
                <div className={styles.previewBar}>
                  <a href={project.publishUrl} target="_blank" rel="noreferrer">
                    {project.publishUrl}
                    <ExternalLink size={14} aria-hidden="true" />
                  </a>
                  <span className={styles.livePill}>线上 V{online}</span>
                </div>
                <iframe
                  key={online}
                  src={project.publishUrl}
                  title={"线上应用 V" + online}
                  sandbox="allow-scripts allow-same-origin allow-forms"
                  referrerPolicy="no-referrer"
                />
              </div>
            ) : draft ? (
              <div
                className={styles.preview + (phone ? " " + styles.phone : "")}
              >
                <iframe
                  key={draft.previewUrl}
                  src={draft.previewUrl}
                  title={"草稿预览 V" + draft.number}
                  sandbox="allow-scripts allow-same-origin allow-forms"
                  referrerPolicy="no-referrer"
                />
              </div>
            ) : (
              <div className={styles.empty}>
                {workspaceStatus ? (
                  <LoadingSpinner size={24} />
                ) : (
                  <Monitor size={27} aria-hidden="true" />
                )}
                <h3>{workspaceStatus ?? "从一句需求开始"}</h3>
                {!workspaceStatus && (
                  <p className={styles.muted}>生成的应用会出现在这里。</p>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      <dialog
        className={styles.dialog}
        ref={dialog}
        aria-labelledby="publish-title"
        onCancel={(event) => {
          if (publishing) event.preventDefault();
        }}
        onClose={() => setPublishTarget(null)}
      >
        <form onSubmit={publish}>
          <h3 id="publish-title">发布到线上</h3>
          <p className={styles.muted}>版本 V{publishTarget}</p>
          <p className={styles.address}>
            {project?.publishUrl ?? "独立发布域名尚未配置。"}
          </p>
          <span className={styles.srOnly} role="status">
            {publishing ? "正在发布应用" : null}
          </span>
          {publishError && (
            <p className={styles.error} role="alert">
              {publishError}
            </p>
          )}
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.button}
              disabled={locked}
              onClick={() => dialog.current?.close()}
            >
              关闭
            </button>
            <button
              type="submit"
              className={styles.button + " " + styles.primary}
              disabled={locked || !project?.publishUrl}
              aria-busy={publishing || undefined}
            >
              <LoadingLabel active={publishing} pending="发布中">
                确认发布
              </LoadingLabel>
            </button>
          </div>
        </form>
      </dialog>
      <dialog
        className={styles.dialog}
        ref={apkDialog}
        aria-labelledby="apk-title"
        onCancel={(event) => {
          if (packaging) event.preventDefault();
        }}
        onClose={() => setApkTarget(null)}
      >
        <div className={styles.dialogContent}>
          <h3 id="apk-title">导出 Android APK</h3>
          <p className={styles.muted}>版本 V{apkTarget}</p>
          <p className={styles.address}>
            {project?.slug ?? "promptship"}-v{apkTarget}.apk
          </p>
          <p className={apkStatus ? styles.muted : styles.srOnly} role="status">
            {apkStatus}
          </p>
          {(apkError || apkBuild?.detail) && (
            <p className={styles.error} role="alert">
              {apkError || apkBuild?.detail}
            </p>
          )}
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.button}
              disabled={packaging}
              onClick={() => apkDialog.current?.close()}
            >
              关闭
            </button>
            {apkBuild?.status === "ready" && project ? (
              <a
                className={styles.button + " " + styles.primary}
                href={
                  "/promptship/api/projects/" +
                  project.id +
                  "/apk/" +
                  apkBuild.id
                }
              >
                下载 APK
              </a>
            ) : (
              <button
                type="button"
                className={styles.button + " " + styles.primary}
                disabled={locked || apkBusy}
                aria-busy={apkBusy || undefined}
                onClick={queueApk}
              >
                <LoadingLabel active={apkBusy} pending="正在打包">
                  {apkBuild?.status === "failed" ? "重试打包" : "开始打包"}
                </LoadingLabel>
              </button>
            )}
          </div>
        </div>
      </dialog>
    </main>
  );
}
