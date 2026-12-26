import type { Issue, PageData } from "./types.ts";

/** Checks that need no AI, so they are free and give the same answer every time. */
export function checkPage(page: PageData, phoneOverflow = false): Issue[] {
  const issues: Issue[] = [];
  const add = (title: string, why: string, fix: string) => issues.push({ title, why, fix });
  if (!page.title) add("The page has no title", "Tabs, search results and shared links show it.", "Add a <title> that names the product and what it does.");
  if (!page.description) add("No description for search and link previews", "Shared links may show random text.", "Add a meta description of one sentence.");
  if (!page.hasViewport) add("No mobile viewport setting", "Phones will show a shrunken desktop page.", 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.');
  if (!page.headings.some((h) => h.level === 1)) add("No main heading", "Visitors look for one line that says what this is.", "Add one <h1> stating what the product does.");
  if (phoneOverflow) add("The page scrolls sideways on a phone", "Content is cut off on small screens.", "Find the element wider than the screen and let it wrap or shrink.");
  if (page.imagesMissingAlt) add(`${page.imagesMissingAlt} image(s) have no alt text`, "Screen reader users cannot tell what they show.", "Describe each image in its alt attribute.");
  if (page.text.length < 200) add("Very little readable text", "If the page is built in the browser, search engines and previews may see nothing.", "Render the headline and summary in the HTML itself.");
  return issues;
}
