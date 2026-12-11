import { LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";
import styles from "./workbench.module.css";

export function LoadingSpinner({ size = 15 }: { size?: number }) {
  return (
    <LoaderCircle size={size} className={styles.spinner} aria-hidden="true" />
  );
}

export function LoadingLabel({
  active,
  pending,
  children,
}: {
  active: boolean;
  pending: string;
  children: ReactNode;
}) {
  return (
    <span className={styles.loadingLabel}>
      <span aria-hidden={active}>{children}</span>
      <span aria-hidden={!active}>
        <LoadingSpinner />
        {pending}
      </span>
    </span>
  );
}
