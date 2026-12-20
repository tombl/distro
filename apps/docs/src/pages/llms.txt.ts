import type { APIRoute } from "astro";

import { getPublishedDocs } from "../lib/docs";

export const GET: APIRoute = async ({ site }) => {
  const docs = await getPublishedDocs();
  const sectionOrder = ["chapters", "reference", "questions"];
  const links = docs
    .toSorted(
      (a, b) =>
        sectionOrder.indexOf(a.data.section) - sectionOrder.indexOf(b.data.section) ||
        a.data.order - b.data.order ||
        a.data.title.localeCompare(b.data.title),
    )
    .map((entry) => {
      const url = new URL(`/${entry.id}.md`, site);
      return `- [${entry.data.title}](${url}): ${entry.data.description}`;
    });
  const body = [
    "# Lowland documentation",
    "",
    "> Run and control WebAssembly Linux machines in browsers and Node.js.",
    "",
    "## Documentation",
    "",
    ...links,
    "",
  ].join("\n");

  return new Response(body, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
};
