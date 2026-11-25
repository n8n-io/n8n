import type { APIRoute, GetStaticPaths } from "astro";
import { listPages } from "../../lib/docs-files.ts";
import { getPageMarkdown } from "../../lib/docs-markdown.ts";

/** Publish Markdown only for known, public foundation pages. */
export const getStaticPaths = (function getStaticPaths() {
  return listPages("foundations").map(({ slug }) => ({ params: { slug } }));
}) satisfies GetStaticPaths;

/** Serve the same Markdown in development, static builds, and the CLI. */
export const GET: APIRoute = function GET({ params }) {
  const markdown = getPageMarkdown("foundations", params.slug ?? "");

  if (markdown === undefined) {
    return new Response(null, { status: 404 });
  }

  return new Response(markdown, {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
};
