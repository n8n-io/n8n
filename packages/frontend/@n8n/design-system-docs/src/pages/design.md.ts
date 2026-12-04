import type { APIRoute } from "astro";
import { getDesignMarkdown } from "../lib/docs-markdown.ts";

/** Serve one Markdown file with all design tokens and icon names. */
export const GET: APIRoute = function GET() {
  return new Response(getDesignMarkdown(), {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
};
