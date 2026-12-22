"use client";

import { Check, ChevronDown, Ellipsis, Pencil, Trash2 } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type FormEvent,
} from "react";
import { api, MissingProject } from "./api";
import { LoadingSpinner } from "./loading-indicator";
import type { Project, ProjectListItem } from "./types";
import styles from "./workbench.module.css";

type Action = { kind: "delete" | "rename"; item: ProjectListItem };

export function ProjectPicker({
  active,
  disabled,
  loading,
  onSelect,
  onRenamed,
  onDeleted,
}: {
  active: Project;
  disabled: boolean;
  loading: boolean;
  onSelect: (id: string) => void;
  onRenamed: (project: Project) => void;
  onDeleted: (id: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
  const visible = open && !disabled;
  useEffect(() => {
    if (!visible) return;
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        setOpen(false);
    }
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [visible]);
  function close() {
    setOpen(false);
    trigger.current?.focus();
  }
  return (
    <div
      ref={root}
      className={styles.projectPicker}
      onBlur={(event) => {
        if (
          event.relatedTarget &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className={styles.button + " " + styles.pickerTrigger}
        aria-label={
          loading ? "正在加载项目" : "切换项目，当前为 " + active.title
        }
        aria-busy={loading || undefined}
        aria-expanded={visible}
        disabled={disabled}
        onClick={() => setOpen(!visible)}
        onKeyDown={(event) => {
          if (!visible && ["ArrowUp", "ArrowDown"].includes(event.key)) {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span>{active.title}</span>
        {loading ? (
          <LoadingSpinner />
        ) : (
          <ChevronDown size={15} aria-hidden="true" />
        )}
      </button>
      {visible && (
        <ProjectList
          selected={active.id}
          onClose={close}
          onSelect={(id) => {
            close();
            if (id !== active.id) onSelect(id);
          }}
          onAction={(next) => {
            close();
            setAction(next);
          }}
        />
      )}
      {action && (
        <ActionDialog
          action={action}
          onClose={() => {
            setAction(null);
            trigger.current?.focus();
          }}
          onRenamed={onRenamed}
          onDeleted={onDeleted}
        />
      )}
    </div>
  );
}

function ProjectList({
  selected,
  onSelect,
  onAction,
  onClose,
}: {
  selected: string;
  onSelect: (id: string) => void;
  onAction: (action: Action) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [items, setItems] = useState<ProjectListItem[]>([]);
  const [more, setMore] = useState(false);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");
  const [menu, setMenu] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api<ProjectListItem[]>(
      "/api/projects?q=" + encodeURIComponent(query) + "&offset=" + offset,
      "GET",
      undefined,
      controller.signal,
    )
      .then((rows) => {
        if (controller.signal.aborted) return;
        setItems((list) =>
          offset
            ? [
                ...list,
                ...rows.filter(
                  (item) => !list.some((prev) => prev.id === item.id),
                ),
              ]
            : rows,
        );
        setMore(rows.length === 40);
        setPending(false);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setError(error.message);
        setPending(false);
      });
    return () => controller.abort();
  }, [query, offset]);
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      if (menu) {
        event.currentTarget
          .querySelector<HTMLButtonElement>('[aria-expanded="true"]')
          ?.focus();
        setMenu("");
      } else onClose();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    if (event.target instanceof HTMLInputElement && event.key !== "ArrowDown")
      return;
    event.preventDefault();
    const options = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(
        "button[data-project]",
      ),
    );
    const index = options.findIndex(
      (option) => option === document.activeElement,
    );
    if (event.key === "End") options.at(-1)?.focus();
    else if (event.key === "Home") options[0]?.focus();
    else
      options[
        Math.max(
          0,
          Math.min(
            index + (event.key === "ArrowDown" ? 1 : -1),
            options.length - 1,
          ),
        )
      ]?.focus();
  }
  return (
    <div
      role="group"
      aria-label="项目列表"
      className={styles.pickerList}
      onKeyDown={navigate}
    >
      <input
        type="search"
        autoFocus
        className={styles.projectInput}
        aria-label="搜索项目"
        placeholder="搜索项目"
        maxLength={80}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setMenu("");
          setOffset(0);
          setItems([]);
          setPending(true);
          setError("");
        }}
      />
      {items.map((item) => (
        <div className={styles.projectItem} key={item.id}>
          <button
            type="button"
            data-project=""
            title={item.title}
            aria-current={item.id === selected || undefined}
            onClick={() => onSelect(item.id)}
          >
            <span>
              {item.title}
              <small>
                {item.publishedVersion
                  ? "已发布 V" + item.publishedVersion
                  : item.latestVersion
                    ? "草稿 V" + item.latestVersion
                    : "待生成"}{" "}
                ·{" "}
                {new Date(item.updatedAt).toLocaleString("zh-CN", {
                  dateStyle: "short",
                  timeStyle: "short",
                })}
              </small>
            </span>
            {item.id === selected && <Check size={16} aria-hidden="true" />}
          </button>
          <button
            type="button"
            aria-label={"管理项目 " + item.title}
            aria-expanded={menu === item.id}
            onClick={() => setMenu(menu === item.id ? "" : item.id)}
          >
            <Ellipsis size={18} />
          </button>
          {menu === item.id && (
            <div className={styles.projectMenu}>
              <button
                type="button"
                onClick={() => onAction({ item, kind: "rename" })}
              >
                <Pencil size={14} />
                重命名
              </button>
              <button
                type="button"
                className={styles.deleteAction}
                onClick={() => onAction({ item, kind: "delete" })}
              >
                <Trash2 size={14} />
                删除项目
              </button>
            </div>
          )}
        </div>
      ))}
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : pending ? (
        <p className={styles.muted} role="status">
          正在加载项目…
        </p>
      ) : more ? (
        <button
          type="button"
          onClick={() => {
            setPending(true);
            setOffset(offset + 40);
          }}
        >
          查看更多项目
        </button>
      ) : !items.length ? (
        <p className={styles.muted}>没有匹配的项目</p>
      ) : null}
    </div>
  );
}

function ActionDialog({
  action: { item, kind },
  onClose,
  onRenamed,
  onDeleted,
}: {
  action: Action;
  onClose: () => void;
  onRenamed: (project: Project) => void;
  onDeleted: (id: string) => void;
}) {
  const deleting = kind === "delete";
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [value, setValue] = useState(deleting ? "" : item.title);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
    if (deleting) cancel.current?.focus();
  }, [deleting]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || (deleting && item.busy)) return;
    setPending(true);
    setError("");
    try {
      const url = "/api/projects/" + item.id;
      if (deleting) {
        await api(url, "DELETE", {
          title: item.title,
          confirmation: item.publishedVersion ? value : null,
        });
        onDeleted(item.id);
      } else onRenamed(await api<Project>(url, "PATCH", { title: value }));
      onClose();
    } catch (error) {
      if (error instanceof MissingProject) {
        onDeleted(item.id);
        onClose();
        return;
      }
      setError(error instanceof Error ? error.message : "操作失败，请重试。");
      setPending(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby="project-action-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onClose();
      }}
    >
      <form onSubmit={submit}>
        <h3 id="project-action-title">
          {deleting ? "永久删除项目？" : "重命名项目"}
        </h3>
        {deleting && (
          <>
            <strong className={styles.address}>{item.title}</strong>
            <p>
              将永久删除全部对话、历史版本、源码、构建产物和
              APK，所有预览链接将失效。此操作无法撤销，请先下载需要的源码。
            </p>
            {item.publishedVersion && (
              <p className={styles.error}>
                已发布的 V{item.publishedVersion} 将立即下线，原网址将无法访问。
              </p>
            )}
            {item.busy && (
              <p role="alert" className={styles.error}>
                项目正在生成或打包，请等待完成后再删除。
              </p>
            )}
          </>
        )}
        {(!deleting || item.publishedVersion !== null) && (
          <label>
            {deleting ? "输入完整项目名称以确认删除" : "项目名称"}
            <input
              className={styles.projectInput}
              autoFocus={!deleting}
              autoComplete="off"
              required
              maxLength={80}
              disabled={pending}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          </label>
        )}
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <div className={styles.actions}>
          <button
            ref={cancel}
            className={styles.button}
            type="button"
            disabled={pending}
            onClick={onClose}
          >
            取消
          </button>
          <button
            className={
              styles.button + " " + (deleting ? styles.danger : styles.primary)
            }
            type="submit"
            disabled={
              pending ||
              (deleting
                ? item.busy || (!!item.publishedVersion && value !== item.title)
                : !value.trim())
            }
          >
            {pending ? "处理中…" : deleting ? "永久删除" : "保存"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
