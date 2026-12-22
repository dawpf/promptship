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
  status: "pending" | "succeeded" | "failed";
  version: number | null;
  detail: string | null;
};

export type ProjectListItem = { id: string; title: string };

export type ApkBuild = {
  id: string;
  version: number;
  status: "queued" | "building" | "ready" | "failed";
  detail: string | null;
};

export type Project = ProjectListItem & {
  slug: string | null;
  publishedVersion: number | null;
  publishUrl: string | null;
  versions: Version[];
  generations: Generation[];
  builds: ApkBuild[];
};
