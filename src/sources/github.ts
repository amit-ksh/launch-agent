import type { RepoData, SourceFile } from "../types.ts";

export function parseRepo(input: string): { owner: string; repo: string } {
  const match = input
    .trim()
    .match(/^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/)?([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/);
  if (!match || match[2] === "." || match[2] === "..") throw new Error("Enter a public GitHub repo, such as owner/name");
  return { owner: match[1], repo: match[2] };
}

const SKIP = /(^|\/)(node_modules|dist|build|out|vendor|coverage|\.git|\.next|\.venv|__pycache__)(\/|$)|\.env|secret|credential|\.pem$|\.key$|lock\.(json|yaml)$|\.lock$|\.min\./i;
const CODE = /\.(md|mdx|json|ts|tsx|js|jsx|py|go|rs|rb|svelte|vue|astro|html|toml)$/i;

function rank(path: string): number {
  if (/^readme(\.\w+)?$/i.test(path)) return 0;
  if (/^(package\.json|pyproject\.toml|cargo\.toml|go\.mod)$/i.test(path)) return 1;
  if (/(^|\/)(page|index|app|main|server|home|landing)\.\w+$/i.test(path)) return 2;
  if (/(^|\/)(pages|routes|app|components|features|docs)\//i.test(path)) return 3;
  if (/(^|\/)tests?\//i.test(path)) return 6;
  return path.startsWith("src/") ? 4 : 5;
}

export function selectFiles(tree: { path: string; type: string; size?: number }[], max = 25): string[] {
  return tree
    .filter((entry) => entry.type === "blob" && CODE.test(entry.path) && !SKIP.test(entry.path) && (entry.size ?? 0) <= 60_000)
    .map((entry) => entry.path)
    .sort((a, b) => rank(a) - rank(b) || a.split("/").length - b.split("/").length || a.localeCompare(b))
    .slice(0, max);
}

export interface GithubOptions {
  /** The connector gateway on a Sprite, or api.github.com */
  apiBase: string;
  token?: string;
  fetchImpl?: typeof fetch;
}

export async function fetchRepo(input: string, options: GithubOptions): Promise<RepoData> {
  const { owner, repo } = parseRepo(input);
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = { accept: "application/vnd.github+json", "user-agent": "LaunchAgent/0.1" };
  if (options.token) headers.authorization = `Bearer ${options.token}`;

  const get = async (path: string): Promise<any> => {
    const res = await fetchImpl(`${options.apiBase}${path}`, { headers, signal: AbortSignal.timeout(20_000) });
    if (res.status === 404) throw new Error("Repo not found, or it is private");
    if (res.status === 403 || res.status === 429) throw new Error("GitHub rate limit reached. Try again later");
    if (!res.ok) throw new Error(`GitHub returned ${res.status}`);
    return res.json();
  };

  const info = await get(`/repos/${owner}/${repo}`);
  // The connector uses the app owner's account, which can see private repos. Never read those for a visitor.
  if (info.private !== false) throw new Error("Repo not found, or it is private");

  const commit = await get(`/repos/${owner}/${repo}/commits/${encodeURIComponent(info.default_branch)}`);
  const sha: string = commit.sha;
  const tree = await get(`/repos/${owner}/${repo}/git/trees/${sha}?recursive=1`);

  const files: SourceFile[] = [];
  let total = 0;
  for (const path of selectFiles(tree.tree)) {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    const res = await fetchImpl(`https://raw.githubusercontent.com/${owner}/${repo}/${sha}/${encoded}`, {
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) continue;
    const text = (await res.text()).slice(0, 20_000);
    if (total + text.length > 180_000) break;
    total += text.length;
    files.push({ id: path, text, url: `https://github.com/${owner}/${repo}/blob/${sha}/${encoded}` });
  }
  if (!files.length) throw new Error("No readable files found in that repo");
  return { fullName: info.full_name, description: info.description ?? "", url: info.html_url, files };
}

/** Commit subjects from the last `days`, for the weekly plan. The repo was checked to be public when it was analysed. */
export async function fetchCommits(input: string, options: GithubOptions, days = 7): Promise<string[]> {
  const { owner, repo } = parseRepo(input);
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = { accept: "application/vnd.github+json", "user-agent": "LaunchAgent/0.1" };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  const signal = () => AbortSignal.timeout(20_000);
  const info = await fetchImpl(`${options.apiBase}/repos/${owner}/${repo}`, { headers, signal: signal() });
  // Check again: a repo can turn private after it was analysed.
  if (!info.ok || ((await info.json()) as { private?: boolean }).private !== false) return [];
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const res = await fetchImpl(`${options.apiBase}/repos/${owner}/${repo}/commits?since=${since}&per_page=40`, { headers, signal: signal() });
  if (!res.ok) return [];
  return ((await res.json()) as { commit: { message: string } }[]).map((c) => c.commit.message.split("\n")[0].slice(0, 160));
}
