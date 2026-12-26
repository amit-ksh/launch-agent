export interface SourceFile {
  /** Repo path, or "page" for the live app */
  id: string;
  text: string;
  url: string;
}

export interface RepoData {
  fullName: string;
  description: string;
  url: string;
  files: SourceFile[];
}

export interface PageData {
  url: string;
  title: string;
  description: string;
  hasViewport: boolean;
  headings: { level: number; text: string }[];
  actions: string[];
  imagesMissingAlt: number;
  text: string;
}

export interface Capture {
  text: string;
  phoneOverflow: boolean;
  desktop: Buffer;
  phone: Buffer;
}

export interface Claim {
  id: string;
  text: string;
  source: string;
  quote: string;
}

export interface VerifiedClaim extends Claim {
  link: string;
}

export interface Issue {
  title: string;
  why: string;
  fix: string;
}

export interface Profile {
  name: string;
  oneLiner: string;
  audience: string;
  claims: VerifiedClaim[];
  droppedClaims: number;
}

export interface Draft {
  text: string;
  claimIds: string[];
}

export interface Kit {
  readme: Draft;
  headline: Draft;
  subhead: Draft;
  posts: (Draft & { channel: string; title: string })[];
  demo: (Draft & { seconds: number; screen: string })[];
}

export interface Slide {
  text: string;
  claimIds: string[];
  /** A screenshot or added picture of this run, or "" for text alone */
  picture: string;
}

export interface Idea {
  format: string;
  why: string;
  slides: Slide[];
  /** Hashtags included */
  caption: string;
}

export interface Run {
  id: string;
  createdAt: string;
  repo: string;
  appUrl: string;
  status: "analyzing" | "ready" | "writing" | "done" | "failed";
  step: string;
  error?: string;
  profile?: Profile;
  issues?: Issue[];
  screenshots: string[];
  warnings: string[];
  kit?: Kit;
  kitWarnings?: string[];
  /** Claims the developer unticked. Nothing is written from them again. */
  excluded?: string[];
  /** Pictures of the product the developer added, next to the screenshots */
  pictures?: { name: string; label: string }[];
}

export type Model = <T>(request: { system: string; prompt: string; schema: object }) => Promise<T>;
