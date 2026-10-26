import type { APIRoute, GetStaticPaths, InferGetStaticPropsType } from "astro";
import { componentMarkdown } from "../../lib/component-markdown";

const pages = import.meta.glob<string>("./*.mdx", {
  query: "?raw",
  import: "default",
});

/** Publish Markdown only for known, public foundation pages. */
export const getStaticPaths = (async function getStaticPaths() {
  const paths = [];

  for (const [path, load] of Object.entries(pages)) {
    const name = path.slice(2, -4);

    if (name.startsWith("_")) {
      continue;
    }

    paths.push({ params: { slug: name }, props: { source: await load() } });
  }

  return paths;
}) satisfies GetStaticPaths;

type Props = InferGetStaticPropsType<typeof getStaticPaths>;

/** Serve the same Markdown in development and static builds. */
export const GET: APIRoute<Props> = function GET({ props }) {
  return new Response(componentMarkdown(
    props.source.replace(/<(?:ColourDemo|ColourDemoSmall|MotionExamples|RadiusDemo|ShadowDemo|TypeDemo)\b[^>]*\/>/g, ""),
  ), {
    headers: { "Content-Type": "text/markdown; charset=utf-8" },
  });
};
