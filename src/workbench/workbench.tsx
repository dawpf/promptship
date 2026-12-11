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
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ProjectPicker } from "./project-picker";
import type { Project, ProjectListItem } from "./types";
import styles from "./workbench.module.css";

const examples = [
  ["旅行预算器", "做一个旅行预算器，可以添加支出、按类别筛选并显示剩余预算。"],
  ["待办清单", "做一个待办清单，可以添加、完成和删除任务，按完成状态筛选。"],
  [
    "乒乓球计分板",
    "做一个乒乓球计分板，能给两名选手分别加分、撤销和开始下一局。",
  ],
];
const projectKey = "promptship:last-project";

class UnconfirmedResponse extends Error {
  constructor() {
    super("服务暂时无法响应，请重试。");
  }
}

async function api<T>(
  path: string,
  method = "GET",
  value?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch("/promptship" + path, {
    method,
    signal,
    cache: "no-store",
    ...(value === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(value),
        }),
  }).catch(() => {
    throw new UnconfirmedResponse();
  });
  if (!response.headers.get("content-type")?.includes("application/json")) {
    throw new UnconfirmedResponse();
  }
  const body = await response.json().catch(() => {
    throw new UnconfirmedResponse();
  });
  if (!response.ok)
    throw new Error(
      typeof body?.error === "string" ? body.error : "操作失败，请重试。",
    );
  return body as T;
}

async function recoverGeneration(projectId: string, generationId: string) {
  const deadline = Date.now() + 125_000;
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
      if (!generation)
        throw new Error("未查到这次生成记录，请检查项目后重试。");
      if (generation.status !== "pending") return { latest, generation };
    } catch (error) {
      if (!(error instanceof UnconfirmedResponse)) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  } while (Date.now() < deadline);
  throw new Error("暂时无法确认生成状态，请重新打开此项目查看。");
}

function updateProjectList(
  list: ProjectListItem[],
  { id, title }: ProjectListItem,
) {
  return [{ id, title }, ...list.filter((item) => item.id !== id)];
}

function rememberProject(id?: string) {
  try {
    if (id) localStorage.setItem(projectKey, id);
    else return localStorage.getItem(projectKey);
  } catch {
    // The workbench can still restore the latest server-side project.
  }
  return null;
}

type View = "draft" | "versions" | "live";

export function Workbench() {
  const [projects, setProjects] = useState<ProjectListItem[]>([]);
  const [project, setProject] = useState<Project | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [view, setView] = useState<View>("draft");
  const [phone, setPhone] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [sent, setSent] = useState("");
  const [operation, setOperation] = useState<
    "opening" | "generating" | "renaming" | "publishing" | "packaging" | null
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
        const list = await api<ProjectListItem[]>("/api/projects");
        if (!current) return;
        setProjects(list);
        const last = rememberProject();
        const id = list.find((item) => item.id === last)?.id ?? list[0]?.id;
        if (!id) return;
        const recovered = await api<Project>("/api/projects/" + id);
        if (current) {
          setProject(recovered);
          setProjects((items) => updateProjectList(items, recovered));
          setSelected(recovered.versions[0]?.number ?? null);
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
  }, []);

  const historyLength = project?.generations.length;
  useEffect(() => {
    const list = dialogue.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [historyLength, sent]);

  const draft = project?.versions.find(
    (version) => version.number === selected,
  );
  const online = view === "live" && project?.publishedVersion;
  const apkVersion = online || draft?.number;
  const apkBuild = project?.builds.find((build) => build.version === apkTarget);
  const building =
    apkBuild?.status === "queued" || apkBuild?.status === "building";
  const generating = project?.generations.some(
    (generation) => generation.status === "pending",
  );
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
        const latest = await api<Project>("/api/projects/" + activeProject);
        if (!current || busy.current) return;
        setProject(latest);
        setProjects((items) => updateProjectList(items, latest));
        if (
          generating &&
          !latest.generations.some(
            (generation) => generation.status === "pending",
          )
        ) {
          setSelected(latest.versions[0]?.number ?? null);
        }
      } catch {
        // Keep the current version available while the API recovers.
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
    setProject(item);
    setSelected(pick === undefined ? (item.versions[0]?.number ?? null) : pick);
    setProjects((list) => updateProjectList(list, item));
    rememberProject(item.id);
  }

  async function run(
    kind: NonNullable<typeof operation>,
    task: () => Promise<void>,
    onError = setError,
  ) {
    if (busy.current) return;
    busy.current = true;
    setOperation(kind);
    onError("");
    try {
      await task();
    } catch (error) {
      onError(error instanceof Error ? error.message : "操作失败，请重试。");
    } finally {
      setOperation(null);
      busy.current = false;
    }
  }

  function openProject(id?: string) {
    void run("opening", async () => {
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

  function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || generating || !prompt.trim()) return;
    void run("generating", async () => {
      const request = prompt.trim();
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
            baseVersion: selected,
            generationId,
          },
        );
        showProject(next);
        setPrompt("");
      } catch (error) {
        if (target && error instanceof UnconfirmedResponse) {
          const { latest, generation } = await recoverGeneration(
            target.id,
            generationId,
          );
          if (generation.status === "succeeded") {
            showProject(latest, generation.version);
            setPrompt("");
            return;
          }
          showProject(latest, selected);
          throw new Error(generation.detail ?? "生成失败，请重试。", {
            cause: error,
          });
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
          {projects.length > 0 && (
            <ProjectPicker
              projects={projects}
              selected={project?.id}
              disabled={locked}
              onSelect={openProject}
            />
          )}
          <button
            type="button"
            className={styles.button}
            disabled={locked}
            onClick={() => openProject()}
          >
            <Plus size={16} aria-hidden="true" /> 新建项目
          </button>
        </div>
      </header>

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
              >
                {operation === "renaming" ? "保存中" : "保存"}
              </button>
              <button
                type="button"
                className={styles.tab}
                disabled={locked}
                onClick={closeTitleEditor}
              >
                取消
              </button>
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
              ) : (
                "未命名项目"
              )}
            </h2>
          )}
          <div className={styles.row} aria-live="polite">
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
                      {generation.status === "pending"
                        ? "正在生成应用…"
                        : generation.detail}
                    </p>
                  </div>
                </div>
              </div>
            ))}
            {sent && (
              <div className={styles.exchange}>
                <p className={styles.user}>{sent}</p>
                <p className={styles.muted}>正在生成并检查网页代码…</p>
              </div>
            )}
            {!project?.generations.length && !sent && (
              <p className={styles.muted}>
                描述你想做的应用，生成后可在右侧直接操作。
              </p>
            )}
          </div>
          <form className={styles.composer} onSubmit={generate}>
            {!draft && (
              <div className={styles.row}>
                {examples.map(([name, value]) => (
                  <button
                    type="button"
                    className={styles.chip}
                    key={name}
                    disabled={locked}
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
                disabled={locked || generating}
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
              <button
                type="submit"
                className={styles.button + " " + styles.primary}
                disabled={locked || generating || !prompt.trim()}
              >
                {operation === "generating" || generating ? "生成中" : "发送"}{" "}
                <ArrowUp size={15} aria-hidden="true" />
              </button>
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
          <div className={styles.stage}>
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
                  sandbox="allow-scripts allow-forms"
                  referrerPolicy="no-referrer"
                />
              </div>
            ) : (
              <div className={styles.empty}>
                <Monitor size={27} aria-hidden="true" />
                <h3>
                  {operation === "generating" || generating
                    ? "正在构建应用"
                    : "从一句需求开始"}
                </h3>
                <p className={styles.muted}>生成的应用会出现在这里。</p>
              </div>
            )}
          </div>
        </section>
      </div>

      <dialog
        className={styles.dialog}
        ref={dialog}
        aria-labelledby="publish-title"
        onClose={() => setPublishTarget(null)}
      >
        <form onSubmit={publish}>
          <h3 id="publish-title">发布到线上</h3>
          <p className={styles.muted}>版本 V{publishTarget}</p>
          <p className={styles.address}>
            {project?.publishUrl ?? "独立发布域名尚未配置。"}
          </p>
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
            >
              {operation === "publishing" ? "正在发布…" : "确认发布"}
            </button>
          </div>
        </form>
      </dialog>
      <dialog
        className={styles.dialog}
        ref={apkDialog}
        aria-labelledby="apk-title"
        onClose={() => setApkTarget(null)}
      >
        <div className={styles.dialogContent}>
          <h3 id="apk-title">导出 Android APK</h3>
          <p className={styles.muted}>版本 V{apkTarget}</p>
          <p className={styles.address}>
            {project?.slug ?? "promptship"}-v{apkTarget}.apk
          </p>
          {building && (
            <p className={styles.muted} role="status">
              {apkBuild.status === "queued" ? "正在排队…" : "正在构建安装包…"}
            </p>
          )}
          {(apkError || apkBuild?.detail) && (
            <p className={styles.error} role="alert">
              {apkError || apkBuild?.detail}
            </p>
          )}
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.button}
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
                disabled={locked || building}
                onClick={queueApk}
              >
                {apkBuild?.status === "failed" ? "重试打包" : "开始打包"}
              </button>
            )}
          </div>
        </div>
      </dialog>
    </main>
  );
}
