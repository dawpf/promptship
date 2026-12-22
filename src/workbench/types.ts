export type Version = {
  number: number;
  summary: string;
  previewUrl: string;
  createdAt: string;
  hasSource: boolean;
};

export type Generation = {
  id: string;
  prompt: string;
  status: "pending" | "succeeded" | "failed" | "cancelled";
  phase:
    | "queued"
    | "requesting"
    | "waiting"
    | "correcting"
    | "building"
    | "saving"
    | null;
  attempts: number;
  startedAt: string;
  retryAt: string | null;
  baseVersion: number | null;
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
