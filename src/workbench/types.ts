export type Version = {
  number: number;
  summary: string;
  previewUrl: string;
  createdAt: string;
  hasSource: boolean;
};

export type SandboxReport = {
  name: string;
  image: string;
  exitCode: number | null;
  elapsed: number;
  cleanupMs: number;
  cleaned: boolean;
  compileMs?: number;
  peak?: number;
};
export type BuildDetails = {
  digest: string;
  inputs: string[];
  outputs?: { path: string; bytes: number; sha256: string }[];
  report?: SandboxReport;
  error?: string;
};
export type SandboxBuild = BuildDetails & {
  id: string;
  startedAt: string;
  finishedAt: string | null;
};
export type Generation = {
  sandbox: SandboxBuild[];
  retryable: boolean;
  id: string;
  prompt: string;
  status: "pending" | "succeeded" | "failed" | "cancelled";
  version: number | null;
  detail: string | null;
};

export type ProjectListItem = {
  id: string;
  title: string;
  updatedAt: string;
  publishedVersion: number | null;
  latestVersion: number | null;
  busy: boolean;
};

export type ApkBuild = {
  id: string;
  version: number;
  status: "queued" | "building" | "ready" | "failed";
  detail: string | null;
};

export type Project = Pick<
  ProjectListItem,
  "id" | "title" | "publishedVersion"
> & {
  slug: string | null;
  publishUrl: string | null;
  versions: Version[];
  generations: Generation[];
  builds: ApkBuild[];
};
