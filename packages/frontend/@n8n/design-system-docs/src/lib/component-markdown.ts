import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkMdx from "remark-mdx";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkStringify from "remark-stringify";
import type { Root, RootContent } from "mdast";
import { getDemoSource } from "./demo-sources.ts";

const processor = unified()
  .use(remarkParse)
  .use(remarkMdx)
  .use(remarkFrontmatter)
  .use(remarkGfm)
  .use(remarkStringify, { fences: true });

/** Read one plain `key: value` line from the frontmatter. */
function frontmatterField(yaml: string, key: string): string | undefined {
  return yaml.match(new RegExp(`^${key}: (.+)$`, "m"))?.[1]?.trim();
}

/** Keep the source link and add the title and description as body text. */
function pageHeader(yaml: string): RootContent[] {
  const source = frontmatterField(yaml, "source");
  const title = frontmatterField(yaml, "title");
  const description = frontmatterField(yaml, "description");
  const nodes: RootContent[] = [];

  if (source) {
    nodes.push({ type: "yaml", value: `source: ${source}` });
  }

  if (title) {
    nodes.push({ type: "heading", depth: 1, children: [{ type: "text", value: title }] });
  }

  if (description) {
    nodes.push({ type: "paragraph", children: [{ type: "text", value: description }] });
  }

  return nodes;
}

/** Convert MDX nodes without evaluating imports, expressions, or demos. */
function convertNodes(nodes: RootContent[]): RootContent[] {
  let omittedSectionDepth: number | undefined;

  return nodes.flatMap((node): RootContent[] => {
    if (node.type === "heading") {
      if (
        omittedSectionDepth !== undefined &&
        node.depth <= omittedSectionDepth
      ) {
        omittedSectionDepth = undefined;
      }

      const title = node.children
        .map((child) => ("value" in child ? child.value : ""))
        .join("");

      /** Omit the API reference from .md endpoint as agents don't need it. They can get it easier from the code. */
      if (/^api reference$/i.test(title.trim())) {
        omittedSectionDepth = node.depth;
      }
    }

    if (omittedSectionDepth !== undefined) {
      return [];
    }

    if (node.type === "yaml") {
      return pageHeader(node.value);
    }

    if (node.type === "mdxjsEsm") {
      return [];
    }

    if (
      node.type === "mdxJsxFlowElement" ||
      node.type === "mdxJsxTextElement"
    ) {
      if (node.name === "MarkdownOnly") {
        return convertNodes(node.children);
      }

      if (node.name === "CodeLink") {
        const href = node.attributes.find(
          (entry) => entry.type === "mdxJsxAttribute" && entry.name === "href",
        );

        if (href?.type !== "mdxJsxAttribute" || typeof href.value !== "string") {
          throw new Error("CodeLink needs a literal href for Markdown output");
        }

        const value = node.children
          .map((child) => ("value" in child ? child.value : ""))
          .join("");

        return [
          {
            type: "link",
            url: href.value,
            children: [{ type: "inlineCode", value }],
          },
        ];
      }

      if (node.name === "RefTable") {
        return [];
      }

      /** The gallery is interactive. Point agents to the typed icon names instead. */
      if (node.name === "IconGalery") {
        return [
          {
            type: "paragraph",
            children: [
              { type: "text", value: "For the list of icon names, see the " },
              { type: "inlineCode", value: "IconName" },
              { type: "text", value: " type in " },
              { type: "inlineCode", value: "@n8n/design-system" },
              { type: "text", value: "." },
            ],
          },
        ];
      }

      if (node.name === "CodeExample") {
        const attribute = node.attributes.find(
          (entry) => entry.type === "mdxJsxAttribute" && entry.name === "code",
        );

        /** Visual-only examples (no code attribute) have no source to output. */
        if (!attribute) {
          return [];
        }

        if (
          attribute.type !== "mdxJsxAttribute" ||
          typeof attribute.value !== "string"
        ) {
          throw new Error(
            "CodeExample needs a literal code name for Markdown output",
          );
        }

        return [
          {
            type: "code",
            lang: "vue",
            value: getDemoSource(attribute.value).trimEnd(),
          },
        ];
      }

      throw new Error(
        `Unsupported MDX element in Markdown output: ${node.name ?? "fragment"}`,
      );
    }

    if (
      node.type === "mdxFlowExpression" ||
      node.type === "mdxTextExpression"
    ) {
      /** MDX comments, such as `{/* note *\/}`, have no Markdown output. */
      if (/^\/\*[\s\S]*\*\/$/.test(node.value.trim())) {
        return [];
      }

      throw new Error("MDX expressions need an explicit Markdown conversion");
    }

    if ("children" in node) {
      const children = convertNodes(node.children);

      /** Keep each container's narrower child types without an unsafe cast. */
      if (
        node.type === "paragraph" ||
        node.type === "heading" ||
        node.type === "emphasis" ||
        node.type === "strong" ||
        node.type === "delete" ||
        node.type === "link" ||
        node.type === "linkReference" ||
        node.type === "tableCell"
      ) {
        node.children = children.map((child) => {
          if (
            child.type === "text" ||
            child.type === "emphasis" ||
            child.type === "strong" ||
            child.type === "delete" ||
            child.type === "inlineCode" ||
            child.type === "break" ||
            child.type === "link" ||
            child.type === "linkReference" ||
            child.type === "image" ||
            child.type === "imageReference" ||
            child.type === "html"
          ) {
            return child;
          }

          throw new Error(
            "Block content must not appear inside inline Markdown content",
          );
        });
      } else {
        /** SAFETY: Conversion retains block containers and only replaces MDX flow nodes with blocks. */
        node.children = children as typeof node.children;
      }
    }

    return [node];
  });
}

/** Produce plain Markdown with example source and Markdown-only guidance. */
export function componentMarkdown(source: string): string {
  const tree: Root = processor.parse(source);
  tree.children = convertNodes(tree.children);

  return processor.stringify(tree);
}
