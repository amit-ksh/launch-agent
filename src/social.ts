// Publishing and reading replies. Without app credentials a channel is "manual":
// the UI opens the site's own compose box and the user posts it.
// X uses our own developer app. LinkedIn, Reddit, YouTube, Instagram and TikTok can go through Composio.
import { createHash, randomBytes } from "node:crypto";
import { createComposio } from "./composio.ts";
import type { Config } from "./config.ts";

export const CHANNELS = ["X", "LinkedIn", "Reddit", "Indie Hackers"] as const;
export type Channel = (typeof CHANNELS)[number];
export type Provider = "x" | "linkedin" | "reddit" | "youtube" | "instagram" | "tiktok";
export const PROVIDERS: Provider[] = ["x", "linkedin", "reddit", "youtube", "instagram", "tiktok"];
export type VideoProvider = "youtube" | "instagram" | "tiktok";
export const PRIVACY = ["private", "unlisted", "public"] as const;
/** Where a comment's reply can be sent, and how long each allows it to be */
export const REPLIES: Record<string, { provider: Provider; limit: number } | undefined> = {
  X: { provider: "x", limit: 280 },
  Reddit: { provider: "reddit", limit: 10_000 },
  YouTube: { provider: "youtube", limit: 10_000 },
  Instagram: { provider: "instagram", limit: 300 },
};

export const LIMITS: Record<Channel, number> = { X: 280, LinkedIn: 3000, Reddit: 10_000, "Indie Hackers": 10_000 };

/**
 * LinkedIn reads post text as its own markup and cuts a post short at a stray bracket,
 * so its reserved characters are escaped. "#word" is left alone to stay a hashtag.
 */
export const linkedinText = (text: string) => text.replace(/[\\|{}@\[\]()<>*_~]|#(?![\p{L}\p{N}_])/gu, "\\$&");

/** The id in a reddit.com or redd.it post link */
export const redditPostId = (url: string) => url.match(/^https?:\/\/(?:[\w-]+\.)?(?:reddit\.com\/(?:r\/[\w-]+\/)?comments\/|redd\.it\/)([a-z0-9]+)/i)?.[1];

const URL_PATTERN = /https?:\/\/\S+/g;
export const hasLink = (text: string) => /https?:\/\/\S+/.test(text);
/** X counts every link as 23 characters */
export const postLength = (channel: Channel, text: string) =>
  channel === "X" ? [...text.replace(URL_PATTERN, "x".repeat(23))].length : [...text].length;

export function composeUrl(channel: Channel, title: string, body: string): string {
  const q = encodeURIComponent;
  if (channel === "X") return `https://x.com/intent/tweet?text=${q(body)}`;
  if (channel === "LinkedIn") return `https://www.linkedin.com/feed/?shareActive=true&text=${q(body)}`;
  if (channel === "Reddit") return `https://www.reddit.com/submit?type=TEXT&title=${q(title)}&text=${q(body)}`;
  return "https://www.indiehackers.com/new-post";
}

export interface Token {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  accountId?: string;
  label: string;
  /** Set when Composio holds the sign-in: its connected account id */
  composio?: string;
}

export function createSocial(config: Config, fetchImpl: typeof fetch = fetch) {
  const redirectUri = (provider: Provider) => `${config.publicUrl}/connect/${provider}/callback`;
  const composio = config.composio ? createComposio(config.composio, fetchImpl) : undefined;
  /** Which way a channel connects: our own app keys first, then Composio. */
  const via = (provider: Provider): "direct" | "composio" | undefined =>
    (provider === "x" && config.x) || (provider === "linkedin" && config.linkedin) ? "direct" : composio && provider !== "x" ? "composio" : undefined;

  async function call(url: string, init: RequestInit, what: string): Promise<{ json: any; headers: Headers }> {
    const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(20_000) }).catch(() => {
      // A network error message means nothing to the person posting.
      throw new Error(`${what} failed: the service could not be reached. Try again`);
    });
    const text = await res.text();
    let json: any = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {}
    if (!res.ok) {
      const detail = json.detail ?? json.message ?? json.error_description ?? "";
      throw new Error(`${what} failed (${res.status})${detail ? `: ${String(detail).slice(0, 200)}` : ""}`);
    }
    return { json, headers: res.headers };
  }

  function authorize(provider: Provider) {
    const state = randomBytes(16).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const url =
      provider === "x"
        ? `https://x.com/i/oauth2/authorize?${new URLSearchParams({
            response_type: "code", client_id: config.x!.clientId, redirect_uri: redirectUri("x"),
            scope: "tweet.read tweet.write users.read offline.access", state, code_challenge: challenge, code_challenge_method: "S256",
          })}`
        : `https://www.linkedin.com/oauth/v2/authorization?${new URLSearchParams({
            response_type: "code", client_id: config.linkedin!.clientId, redirect_uri: redirectUri("linkedin"),
            scope: "openid profile w_member_social", state,
          })}`;
    return { url, state, verifier };
  }

  function xHeaders(): Record<string, string> {
    const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded" };
    if (config.x!.clientSecret) {
      headers.authorization = `Basic ${Buffer.from(`${config.x!.clientId}:${config.x!.clientSecret}`).toString("base64")}`;
    }
    return headers;
  }

  async function exchange(provider: Provider, code: string, verifier: string): Promise<Token> {
    if (provider === "x") {
      const { json } = await call("https://api.x.com/2/oauth2/token", {
        method: "POST",
        headers: xHeaders(),
        body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri("x"), code_verifier: verifier, client_id: config.x!.clientId }),
      }, "X sign-in");
      const me = await call("https://api.x.com/2/users/me", { headers: { authorization: `Bearer ${json.access_token}` } }, "Reading your X profile");
      return {
        accessToken: json.access_token, refreshToken: json.refresh_token, expiresAt: Date.now() + json.expires_in * 1000,
        accountId: me.json.data.id, label: `@${me.json.data.username}`,
      };
    }
    const { json } = await call("https://www.linkedin.com/oauth/v2/accessToken", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code", code, redirect_uri: redirectUri("linkedin"),
        client_id: config.linkedin!.clientId, client_secret: config.linkedin!.clientSecret,
      }),
    }, "LinkedIn sign-in");
    const me = await call("https://api.linkedin.com/v2/userinfo", { headers: { authorization: `Bearer ${json.access_token}` } }, "Reading your LinkedIn profile");
    return { accessToken: json.access_token, expiresAt: Date.now() + json.expires_in * 1000, accountId: me.json.sub, label: me.json.name ?? "LinkedIn" };
  }

  /** Returns a usable token, refreshing X's two-hour ones */
  async function fresh(provider: Provider, token: Token): Promise<Token> {
    if (token.composio || token.expiresAt > Date.now() + 60_000) return token;
    if (provider !== "x" || !token.refreshToken) throw new Error("The connection expired. Connect the account again");
    const { json } = await call("https://api.x.com/2/oauth2/token", {
      method: "POST",
      headers: xHeaders(),
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: token.refreshToken, client_id: config.x!.clientId }),
    }, "Refreshing the X connection");
    return { ...token, accessToken: json.access_token, refreshToken: json.refresh_token ?? token.refreshToken, expiresAt: Date.now() + json.expires_in * 1000 };
  }

  function composioFor(token: Token) {
    if (!composio || !token.composio) throw new Error("This connection is no longer set up. Connect the account again");
    return composio;
  }

  /** Who this LinkedIn connection is, for the post's author field and the Account page */
  async function linkedinProfile(userId: string, accountId: string): Promise<{ id?: string; name?: string }> {
    const data = await composio!.execute(userId, accountId, "LINKEDIN_GET_MY_INFO", {});
    const me = data.response_dict ?? data;
    const id = String(me.author_id ?? me.sub ?? me.id ?? "").replace(/^urn:li:person:/, "");
    const name = me.name ?? [me.localizedFirstName, me.localizedLastName].filter(Boolean).join(" ");
    return { id: id || undefined, name: name || undefined };
  }

  const redditName = async (accountId: string): Promise<string | undefined> => (await composio!.get(accountId, "https://oauth.reddit.com/api/v1/me"))?.name;

  /** Posts a text post. With no subreddit it goes to the person's own profile. */
  async function redditSubmit(userId: string, token: Token, post: { title: string; text: string; subreddit?: string }): Promise<{ id: string; url: string }> {
    const reddit = composioFor(token);
    let subreddit = (post.subreddit ?? "").trim().replace(/^\/?(r\/)?/, "");
    if (!subreddit) {
      const name = token.accountId ?? (await redditName(token.composio!));
      if (!name) throw new Error("Reddit did not say who you are. Type a subreddit");
      subreddit = `u_${name}`;
    }
    if (!/^[\w-]{2,30}$/.test(subreddit)) throw new Error("That is not a subreddit name");
    const data = await reddit.execute(userId, token.composio!, "REDDIT_CREATE_REDDIT_POST", { subreddit, title: post.title, kind: "self", text: post.text });
    const refused = data.json?.errors?.[0];
    if (refused) throw new Error(`Reddit refused it: ${[].concat(refused).slice(0, 2).join(" ").slice(0, 200)}`);
    const made = data.json?.data ?? data.data ?? data;
    const id = String(made.id ?? made.name ?? "").replace(/^t3_/, "");
    const url = typeof made.url === "string" && redditPostId(made.url) ? made.url : id ? `https://www.reddit.com/comments/${id}` : `https://www.reddit.com/r/${subreddit}`;
    return { id, url };
  }

  /** Sends a finished video. Only ever called from the publish button. */
  async function publishVideo(userId: string, provider: VideoProvider, token: Token, video: { title: string; description: string; privacy: string; data: Buffer }): Promise<{ id: string; url: string }> {
    const via = composioFor(token);
    const account = token.composio!;
    if (provider === "youtube") {
      // One request for the file and its details. The two-step upload action left YouTube unable to process the video.
      const file = await via.upload("youtube", "YOUTUBE_MULTIPART_UPLOAD_VIDEO", "launch-demo.mp4", "video/mp4", video.data);
      const data = await via.execute(userId, account, "YOUTUBE_MULTIPART_UPLOAD_VIDEO", {
        title: video.title, description: video.description, tags: [], categoryId: "28", privacyStatus: video.privacy, videoFile: file,
      }, 300_000);
      const id = String(data.response_data?.id ?? data.video?.id ?? data.id ?? "");
      if (!id) throw new Error("YouTube did not confirm the upload. Check your channel before trying again");
      return { id, url: `https://youtu.be/${id}` };
    }
    if (provider === "tiktok") {
      const file = await via.upload("tiktok", "TIKTOK_UPLOAD_VIDEO", "launch.mp4", "video/mp4", video.data);
      // By default the video waits in the creator's TikTok inbox for them to finish and post. Posting
      // straight to the profile is limited to "Only me" for apps TikTok has not audited.
      const data = await via.execute(userId, account, "TIKTOK_UPLOAD_VIDEO", video.privacy === "private"
        ? { file_to_upload: file, publish: true, privacy_level: "SELF_ONLY", caption: video.description.slice(0, 2200) }
        : { file_to_upload: file, publish: false }, 300_000);
      const id = String(data.publish_id ?? data.data?.publish_id ?? data.response_data?.publish_id ?? "");
      if (!id) throw new Error("TikTok did not confirm the upload. Check the TikTok app before trying again");
      return { id, url: "https://www.tiktok.com/" };
    }
    const me = await instagramId(userId, token);
    const file = await via.upload("instagram", "INSTAGRAM_POST_IG_USER_MEDIA", "launch-demo.mp4", "video/mp4", video.data);
    const container = await via.execute(userId, account, "INSTAGRAM_POST_IG_USER_MEDIA", {
      ig_user_id: me, media_type: "REELS", video_file: file, caption: instagramCaption(video.description), share_to_feed: true,
    }, 120_000);
    return publishContainer(userId, token, me, String(container.id));
  }

  // Composio asks for "#" to be written as %23 in captions.
  const instagramCaption = (text: string) => text.replace(/#/g, "%23");

  async function instagramId(userId: string, token: Token): Promise<string> {
    const me = token.accountId ?? String((await composioFor(token).execute(userId, token.composio!, "INSTAGRAM_GET_USER_INFO", { ig_user_id: "me" })).id ?? "");
    if (!me) throw new Error("Instagram did not say who you are. It needs a professional account");
    return me;
  }

  /** Makes a prepared Instagram post public */
  async function publishContainer(userId: string, token: Token, me: string, container: string): Promise<{ id: string; url: string }> {
    const via = composioFor(token);
    const account = token.composio!;
    const published = await via.execute(userId, account, "INSTAGRAM_POST_IG_USER_MEDIA_PUBLISH", { ig_user_id: me, creation_id: container, max_wait_seconds: 180 }, 240_000);
    const id = String(published.id ?? "");
    if (!id) throw new Error("Instagram did not confirm the post. Check your profile before trying again");
    // The link to the post itself. It is already published, so a failed lookup only means a plainer link.
    const media = await via.execute(userId, account, "INSTAGRAM_GET_IG_MEDIA", { ig_media_id: id, fields: "permalink" }).catch(() => ({}) as any);
    const url = String(media.permalink ?? "");
    return { id, url: url.startsWith("https://www.instagram.com/") ? url : "https://www.instagram.com/" };
  }

  /** Sends finished slides as one Instagram carousel. Only ever called from the publish button. */
  async function publishCarousel(userId: string, token: Token, post: { caption: string; slides: { data: Buffer; alt: string }[] }): Promise<{ id: string; url: string }> {
    const via = composioFor(token);
    const account = token.composio!;
    const me = await instagramId(userId, token);
    // Each slide becomes a container of its own first. Their order here is the order people swipe.
    const children = await Promise.all(post.slides.map(async ({ data, alt }, i) => {
      const file = await via.upload("instagram", "INSTAGRAM_POST_IG_USER_MEDIA", `slide-${i + 1}.jpg`, "image/jpeg", data);
      const child = await via.execute(userId, account, "INSTAGRAM_POST_IG_USER_MEDIA", { ig_user_id: me, image_file: file, is_carousel_item: true, alt_text: alt.slice(0, 1000) }, 120_000);
      if (!child.id) throw new Error(`Instagram did not accept slide ${i + 1}`);
      return String(child.id);
    }));
    const container = await via.execute(userId, account, "INSTAGRAM_POST_IG_USER_MEDIA", {
      ig_user_id: me, media_type: "CAROUSEL", children, caption: instagramCaption(post.caption),
    }, 120_000);
    return publishContainer(userId, token, me, String(container.id));
  }

  /** The connection to keep once Composio says the account is signed in */
  async function composioToken(userId: string, provider: Provider, accountId: string): Promise<Token> {
    const token: Token = { accessToken: "", expiresAt: Number.MAX_SAFE_INTEGER, composio: accountId, label: "Connected" };
    if (provider === "reddit") {
      const name = await redditName(accountId).catch(() => undefined);
      return name ? { ...token, accountId: name, label: `u/${name}` } : token;
    }
    if (provider === "instagram") {
      const me = await composio!.execute(userId, accountId, "INSTAGRAM_GET_USER_INFO", { ig_user_id: "me" }).catch(() => ({}) as any);
      return me.id ? { ...token, accountId: String(me.id), label: me.username ? `@${me.username}` : "Connected" } : token;
    }
    if (provider === "tiktok") {
      const data = await composio!.execute(userId, accountId, "TIKTOK_GET_USER_STATS", { fields: ["open_id", "display_name", "username"] }).catch(() => ({}) as any);
      const me = data.data?.user ?? data.user ?? data;
      return { ...token, accountId: me.open_id ? String(me.open_id) : undefined, label: me.username ? `@${me.username}` : String(me.display_name ?? "Connected") };
    }
    if (provider !== "linkedin") return token;
    // The name is only for show, and publishing looks the id up again if this failed.
    const me = await linkedinProfile(userId, accountId).catch(() => ({ id: undefined, name: undefined }));
    return { ...token, accountId: me.id, label: me.name ?? "Connected" };
  }

  async function publish(provider: Provider, token: Token, text: string, replyTo?: string, userId = ""): Promise<{ id: string; url: string }> {
    if (provider === "linkedin" && token.composio) {
      const author = token.accountId ?? (await linkedinProfile(userId, token.composio)).id;
      if (!author) throw new Error("LinkedIn did not say who you are. Connect the account again");
      const data = await composioFor(token).execute(userId, token.composio, "LINKEDIN_CREATE_LINKED_IN_POST", {
        author: `urn:li:person:${author}`, commentary: linkedinText(text), visibility: "PUBLIC", lifecycleState: "PUBLISHED",
      });
      const id = String(data.x_restli_id ?? data.share_id ?? data.id ?? data.response_dict?.id ?? "");
      return { id, url: id.startsWith("urn:") ? `https://www.linkedin.com/feed/update/${id}` : "https://www.linkedin.com/feed/" };
    }
    if (provider !== "x" && provider !== "linkedin") throw new Error("Post this one yourself");
    const auth = { authorization: `Bearer ${token.accessToken}`, "content-type": "application/json" };
    if (provider === "x") {
      const body = replyTo ? { text, reply: { in_reply_to_tweet_id: replyTo } } : { text };
      const { json } = await call("https://api.x.com/2/tweets", { method: "POST", headers: auth, body: JSON.stringify(body) }, "Posting to X");
      return { id: json.data.id, url: `https://x.com/i/status/${json.data.id}` };
    }
    const { headers } = await call("https://api.linkedin.com/v2/ugcPosts", {
      method: "POST",
      headers: { ...auth, "x-restli-protocol-version": "2.0.0" },
      body: JSON.stringify({
        author: `urn:li:person:${token.accountId}`,
        lifecycleState: "PUBLISHED",
        specificContent: { "com.linkedin.ugc.ShareContent": { shareCommentary: { text }, shareMediaCategory: "NONE" } },
        visibility: { "com.linkedin.ugc.MemberNetworkVisibility": "PUBLIC" },
      }),
    }, "Posting to LinkedIn");
    const id = headers.get("x-restli-id") ?? "";
    return { id, url: id ? `https://www.linkedin.com/feed/update/${id}` : "https://www.linkedin.com/feed/" };
  }

  async function xReplies(token: Token, postId: string) {
    const query = new URLSearchParams({ query: `conversation_id:${postId}`, max_results: "50", "post.fields": "author_id,created_at", expansions: "author_id", "user.fields": "username" });
    const { json } = await call(`https://api.x.com/2/tweets/search/recent?${query}`, { headers: { authorization: `Bearer ${token.accessToken}` } }, "Reading X replies");
    const names = new Map<string, string>((json.includes?.users ?? []).map((u: any) => [u.id, `@${u.username}`]));
    return ((json.data ?? []) as any[])
      .filter((reply) => reply.author_id !== token.accountId)
      .map((reply) => ({ externalId: String(reply.id), author: names.get(reply.author_id) ?? "", body: String(reply.text) }));
  }

  async function youtubeComments(video: string, connection?: { userId: string; token: Token }) {
    const id = video.match(/(?:v=|youtu\.be\/|shorts\/|^)([\w-]{11})(?:$|[?&#/])/)?.[1];
    if (!id) throw new Error("Enter a YouTube video link");
    const wanted = { part: "snippet", videoId: id, maxResults: 50, textFormat: "plainText" };
    let json: any;
    if (connection) {
      const data = await composioFor(connection.token).execute(connection.userId, connection.token.composio!, "YOUTUBE_LIST_COMMENT_THREADS2", wanted);
      json = data.response_data ?? data;
    } else {
      const query = new URLSearchParams({ ...wanted, maxResults: "50", key: config.youtubeKey! });
      ({ json } = await call(`https://youtube.googleapis.com/youtube/v3/commentThreads?${query}`, {}, "Reading YouTube comments"));
    }
    return ((json.items ?? []) as any[]).map((item) => {
      const snippet = item.snippet.topLevelComment.snippet;
      return { externalId: String(item.id), author: String(snippet.authorDisplayName), body: String(snippet.textDisplay) };
    });
  }

  async function redditComments(userId: string, token: Token, postUrl: string) {
    const article = redditPostId(postUrl);
    if (!article) return [];
    const data = await composioFor(token).execute(userId, token.composio!, "REDDIT_RETRIEVE_POST_COMMENTS", { article, limit: 50, depth: 2 });
    const found: { externalId: string; author: string; body: string }[] = [];
    // Replies are nested inside each comment; "more" placeholders carry no text.
    const walk = (listing: any): void => {
      const children = Array.isArray(listing) ? listing : (listing?.data?.children ?? []);
      for (const child of children) {
        const c = child.data ?? child;
        if (c.body && c.body !== "[deleted]" && c.body !== "[removed]") found.push({ externalId: String(c.id), author: c.author ? `u/${c.author}` : "", body: String(c.body) });
        if (c.replies) walk(c.replies);
      }
    };
    walk(data.comments_listing);
    return found.slice(0, 100);
  }

  /** Comments on the account's latest posts, leaving out its own */
  async function instagramComments(userId: string, token: Token) {
    const via = composioFor(token);
    const media = await via.execute(userId, token.composio!, "INSTAGRAM_GET_IG_USER_MEDIA", { ig_user_id: token.accountId ?? "me", limit: 5, fields: "id" });
    const own = token.label.replace(/^@/, "");
    const found: { externalId: string; author: string; body: string }[] = [];
    for (const post of (media.data ?? []).slice(0, 5)) {
      const list = await via.execute(userId, token.composio!, "INSTAGRAM_GET_IG_MEDIA_COMMENTS", { ig_media_id: String(post.id), limit: 50, fields: "id,text,username,from" });
      for (const comment of list.data ?? []) {
        const name = String(comment.username ?? comment.from?.username ?? "");
        if (comment.text && name !== own) found.push({ externalId: String(comment.id), author: name ? `@${name}` : "", body: String(comment.text) });
      }
    }
    return { posts: (media.data ?? []).slice(0, 5).length, comments: found };
  }

  const count = (value: unknown) => (value === undefined || value === null || value === "" || !Number.isFinite(Number(value)) ? null : Number(value));

  /** Views and likes for posts this account published. A post that cannot be read is left out. */
  async function postNumbers(userId: string, provider: "youtube" | "instagram" | "reddit", token: Token, ids: string[]) {
    const call = (tool: string, args: Record<string, unknown>) => composioFor(token).execute(userId, token.composio!, tool, args);
    const found = new Map<string, { views: number | null; likes: number | null; comments: number | null; shares: number | null }>();
    if (provider === "youtube") {
      const data = await call("YOUTUBE_GET_VIDEO_DETAILS_BATCH", { id: ids, parts: ["statistics"] });
      for (const item of data.response_data?.items ?? data.items ?? []) {
        const n = item.statistics ?? {};
        found.set(String(item.id), { views: count(n.viewCount), likes: count(n.likeCount), comments: count(n.commentCount), shares: null });
      }
    } else if (provider === "reddit") {
      const data = await call("REDDIT_GET_POSTS_BY_FULLNAME", { fullnames: ids.map((id) => `t3_${id.replace(/^t3_/, "")}`) });
      // Reddit tells an author the score and the number of comments, not how many saw it.
      for (const child of data.data?.children ?? data.children ?? []) {
        const post = child.data ?? child;
        found.set(String(post.id), { views: count(post.view_count), likes: count(post.score), comments: count(post.num_comments), shares: null });
      }
    } else {
      for (const id of ids) {
        try {
          const media = await call("INSTAGRAM_GET_IG_MEDIA", { ig_media_id: id, fields: "like_count,comments_count" });
          const insights = await call("INSTAGRAM_GET_IG_MEDIA_INSIGHTS", { ig_media_id: id, metric: ["views", "shares"] }).catch(() => ({}) as any);
          const metric = (name: string) => {
            const entry = (insights.data ?? []).find((m: any) => m.name === name);
            return count(entry?.values?.[0]?.value ?? entry?.total_value?.value);
          };
          found.set(id, { views: metric("views"), likes: count(media.like_count), comments: count(media.comments_count), shares: metric("shares") });
        } catch (error) {
          if (!found.size && id === ids.at(-1)) throw error;
        }
      }
    }
    return found;
  }

  /** The account's own public TikTok videos, with their numbers */
  async function tiktokVideos(userId: string, token: Token) {
    const data = await composioFor(token).execute(userId, token.composio!, "TIKTOK_LIST_VIDEOS", { max_count: 20 });
    return ((data.data?.videos ?? data.videos ?? []) as any[]).map((v) => ({
      id: String(v.id),
      label: String(v.title || v.video_description || "TikTok video"),
      url: typeof v.share_url === "string" && v.share_url.startsWith("https://www.tiktok.com/") ? v.share_url : "https://www.tiktok.com/",
      views: count(v.view_count), likes: count(v.like_count), comments: count(v.comment_count), shares: count(v.share_count),
    }));
  }

  /** Answers one comment. Only ever called after the person confirms the text. */
  async function sendReply(userId: string, provider: Provider, token: Token, commentId: string, text: string): Promise<void> {
    if (provider === "x") {
      await publish("x", token, text, commentId);
      return;
    }
    const call = (tool: string, args: Record<string, unknown>) => composioFor(token).execute(userId, token.composio!, tool, args);
    if (provider === "youtube") {
      await call("YOUTUBE_CREATE_COMMENT_REPLY", { parentId: commentId, textOriginal: text });
    } else if (provider === "instagram") {
      await call("INSTAGRAM_POST_IG_COMMENT_REPLIES", { ig_comment_id: commentId, message: text });
    } else if (provider === "reddit") {
      // "t1_" is Reddit's prefix for a comment
      const data = await call("REDDIT_POST_REDDIT_COMMENT", { thing_id: `t1_${commentId.replace(/^t1_/, "")}`, text });
      const refused = data.json?.errors?.[0];
      if (refused) throw new Error(`Reddit refused it: ${[].concat(refused).slice(0, 2).join(" ").slice(0, 200)}`);
    } else {
      throw new Error("Copy the reply and post it yourself");
    }
  }

  return { via, authorize, exchange, fresh, publish, publishVideo, publishCarousel, postNumbers, tiktokVideos, sendReply, instagramComments, redditSubmit, xReplies, youtubeComments, redditComments, composio, composioToken };
}

export type Social = ReturnType<typeof createSocial>;
