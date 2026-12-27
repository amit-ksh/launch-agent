// A claim survives only if its quote really is in the file or page it names.
// This proves the quote exists, not that it supports the claim: the user still judges that.
import type { Claim, Draft, Kit, Slide, SourceFile, VerifiedClaim } from "./types.ts";

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

export function findLine(text: string, quote: string): number | undefined {
  const words = squash(quote).split(" ").map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const match = new RegExp(words.join("\\s+")).exec(text);
  return match ? text.slice(0, match.index).split("\n").length : undefined;
}

export function verifyClaims(claims: Claim[], sources: SourceFile[]): VerifiedClaim[] {
  const seen = new Set<string>();
  const verified: VerifiedClaim[] = [];
  for (const claim of claims) {
    const source = sources.find((entry) => entry.id === claim.source);
    if (!source || seen.has(claim.id) || squash(claim.quote).length < 8) continue;
    const line = findLine(source.text, claim.quote);
    if (line === undefined) continue;
    seen.add(claim.id);
    const anchor = source.id === "page" ? "" : /\.mdx?$/i.test(source.id) ? `?plain=1#L${line}` : `#L${line}`;
    verified.push({ ...claim, link: source.url + anchor });
  }
  return verified;
}

const numbers = (text: string) => text.match(/\d+(?:[.,]\d+)*/g) ?? [];

/** The same checks as a kit draft, for one post on its own */
export function checkDraft(name: string, draft: Draft, claims: VerifiedClaim[]): string[] {
  const known = new Map(claims.map((claim) => [claim.id, claim]));
  const warnings: string[] = [];
  if (!draft.claimIds.length) warnings.push(`${name} cites no source. Check it by hand`);
  const supported = new Set(draft.claimIds.flatMap((id) => numbers(`${known.get(id)?.quote ?? ""} ${known.get(id)?.text ?? ""}`)));
  const loose = numbers(draft.text.replace(/https?:\/\/\S+/g, "")).filter((n) => !supported.has(n));
  if (loose.length) warnings.push(`${name} states ${[...new Set(loose)].join(", ")}, which its sources do not show`);
  return warnings;
}

/** Flags drafts that cite nothing, cite unknown claims, or state numbers no source contains. */
export function checkKit(kit: Kit, claims: VerifiedClaim[]): string[] {
  const known = new Map(claims.map((claim) => [claim.id, claim]));
  const drafts: [string, Draft][] = [
    ["README", kit.readme],
    ["Headline", kit.headline],
    ["Subheading", kit.subhead],
    ...kit.posts.map((post): [string, Draft] => [`${post.channel} post`, post]),
    ...kit.demo.map((step, i): [string, Draft] => [`Demo step ${i + 1}`, step]),
  ];
  const warnings: string[] = [];
  for (const [name, draft] of drafts) {
    const unknown = draft.claimIds.filter((id) => !known.has(id));
    if (unknown.length) warnings.push(`${name} cites a claim that was removed or never verified`);
    if (!draft.claimIds.length && name !== "Headline") warnings.push(`${name} cites no source. Check it by hand`);
    const supported = new Set(
      draft.claimIds.flatMap((id) => numbers(`${known.get(id)?.quote ?? ""} ${known.get(id)?.text ?? ""}`)),
    );
    const loose = numbers(draft.text.replace(/^\s*(\d+\.|#+)\s/gm, "")).filter((n) => !supported.has(n));
    if (loose.length) warnings.push(`${name} states ${[...new Set(loose)].join(", ")}, which its sources do not show`);
  }
  return warnings;
}

/**
 * Slides may open with a feeling or a question, which needs no source. What they say about
 * the product does, and so does any figure: "80% of people" is a claim wherever it appears.
 */
export function checkSlides(slides: Slide[], caption: string, claims: VerifiedClaim[], product: string): string[] {
  const known = new Map(claims.map((claim) => [claim.id, claim]));
  const evidence = (ids: string[]) => new Set(ids.flatMap((id) => numbers(`${known.get(id)?.quote ?? ""} ${known.get(id)?.text ?? ""}`)));
  const warnings: string[] = [];
  const check = (name: string, text: string, ids: string[], aboutProduct: boolean) => {
    if (aboutProduct && !ids.length) warnings.push(`${name} is about ${product} but cites no source. Check it by hand`);
    const supported = evidence(ids);
    // "3 things to try" and "2. Turn it off" count the slides themselves.
    const loose = (text.replace(/^\s*(?:step\s+)?\d+[.):]\s/i, "").match(/\d+(?:[.,]\d+)*%?/g) ?? [])
      .filter((n) => !supported.has(n.replace("%", "")) && (aboutProduct || !/^\d$/.test(n)));
    if (loose.length) warnings.push(`${name} states ${[...new Set(loose)].join(", ")}, which its sources do not show`);
  };
  const names = (text: string) => product.length > 1 && text.toLowerCase().includes(product.toLowerCase());
  slides.forEach((slide, i) => check(`Slide ${i + 1}`, slide.text, slide.claimIds.filter((id) => known.has(id)), names(slide.text) || Boolean(slide.picture)));
  // The caption lists no sources of its own, so its figures are held against every kept claim.
  check("The caption", caption, claims.map((claim) => claim.id), false);
  return warnings;
}
