"use client";

import { Check, ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { LoadingSpinner } from "./loading-indicator";
import type { ProjectListItem } from "./types";
import styles from "./workbench.module.css";

export function ProjectPicker({
  projects,
  selected,
  disabled,
  loading,
  onSelect,
}: {
  projects: ProjectListItem[];
  selected?: string;
  disabled: boolean;
  loading: boolean;
  onSelect: (id: string) => void;
}) {
  const listId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const visible = open && !disabled;
  const active = projects.find((item) => item.id === selected);

  useEffect(() => {
    if (!visible) return;
    const selectedOption = list.current?.querySelector<HTMLButtonElement>(
      '[aria-selected="true"]',
    );
    (selectedOption ?? list.current?.querySelector("button"))?.focus();

    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        setOpen(false);
    }
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [visible]);

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const options = Array.from(list.current?.querySelectorAll("button") ?? []);
    const index = options.findIndex(
      (option) => option === document.activeElement,
    );
    event.preventDefault();
    if (event.key === "Home") options[0]?.focus();
    else if (event.key === "End") options.at(-1)?.focus();
    else {
      const direction = event.key === "ArrowDown" ? 1 : -1;
      options[
        Math.max(0, Math.min(index + direction, options.length - 1))
      ]?.focus();
    }
  }

  return (
    <div
      ref={root}
      className={styles.projectPicker}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className={styles.button + " " + styles.pickerTrigger}
        aria-label={
          loading
            ? "正在加载项目"
            : active
              ? "切换项目，当前为 " + active.title
              : "切换项目"
        }
        aria-busy={loading || undefined}
        aria-haspopup="listbox"
        aria-expanded={visible}
        aria-controls={visible ? listId : undefined}
        disabled={disabled}
        onClick={() => setOpen(!visible)}
        onKeyDown={(event) => {
          if (
            !visible &&
            (event.key === "ArrowDown" || event.key === "ArrowUp")
          ) {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span>{active?.title ?? "选择项目"}</span>
        {loading ? (
          <LoadingSpinner />
        ) : (
          <ChevronDown size={15} aria-hidden="true" />
        )}
      </button>
      {visible && (
        <div
          id={listId}
          ref={list}
          className={styles.pickerList}
          role="listbox"
          aria-label="项目列表"
          onKeyDown={navigate}
        >
          {projects.map(({ id, title }) => (
            <button
              key={id}
              type="button"
              role="option"
              aria-selected={id === selected}
              title={title}
              tabIndex={-1}
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
                if (id !== selected) onSelect(id);
              }}
            >
              <span>{title}</span>
              {id === selected && <Check size={15} aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
