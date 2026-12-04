import type { APIRoute } from "astro";
import { getIndexMarkdown } from "../lib/docs-markdown.ts";

/** Serve grouped Markdown tables for design tokens and public component pages. */
export const GET: APIRoute = function GET() {
  return new Response(getIndexMarkdown(), {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
};
