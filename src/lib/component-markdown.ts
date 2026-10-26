import { parseFrontmatter } from "@astrojs/markdown-remark";
import { z } from "astro/zod";
import type { CssVariable } from "./component-registry";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkMdx from "remark-mdx";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkStringify from "remark-stringify";
import type { Root, RootContent } from "mdast";
import { getDemoSource } from "./demo-sources";
import { getReferenceGroups } from "./component-registry";

const frontmatterSchema = z.object({
  cssVariables: z.array(z.object({ name: z.string(), description: z.string() })).default([]),
});

const processor = unified()
  .use(remarkParse)
  .use(remarkMdx)
  .use(remarkFrontmatter)
  .use(remarkGfm)
  .use(remarkStringify, { fences: true });

/** Convert MDX nodes without evaluating imports, expressions, or demos. */
function convertNodes(nodes: RootContent[], cssVariables: CssVariable[]): RootContent[] {
  return nodes.flatMap((node): RootContent[] => {
    if (node.type === "yaml") {
      const source = node.value.match(/^source: .+$/m)?.[0];

      return source ? [{ type: "yaml", value: source }] : [];
    }

    if (node.type === "mdxjsEsm") {
      return [];
    }

    if (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") {
      if (node.name === "MarkdownOnly") {
        return convertNodes(node.children, cssVariables);
      }

      if (node.name === "RefTable") {
        const attribute = node.attributes.find(
          (entry) => entry.type === "mdxJsxAttribute" && entry.name === "component",
        );

        if (!attribute || attribute.type !== "mdxJsxAttribute" || typeof attribute.value !== "string") {
          throw new Error("RefTable needs a literal component name for Markdown output");
        }

        const variablesAttribute = node.attributes.find(
          (entry) => entry.type === "mdxJsxAttribute" && entry.name === "cssVariables",
        );
        const usesFrontmatter = variablesAttribute?.type === "mdxJsxAttribute" &&
          typeof variablesAttribute.value === "object" && variablesAttribute.value !== null &&
          variablesAttribute.value.value.trim() === "frontmatter.cssVariables";

        if (variablesAttribute && !usesFrontmatter) {
          throw new Error("RefTable cssVariables must reference frontmatter.cssVariables for Markdown output");
        }

        return getReferenceGroups(attribute.value, usesFrontmatter ? cssVariables : []).flatMap((group): RootContent[] => group.rows.length ? [
          ...(group.key === "props" ? [] : [{ type: "heading" as const, depth: 3 as const, children: [{ type: "text" as const, value: group.title }] }]),
          {
            type: "table",
            children: [
              { type: "tableRow", children: group.columns.map((value) => ({
                type: "tableCell", children: [{ type: "text", value }],
              })) },
              ...group.rows.map((row) => ({
                type: "tableRow" as const,
                children: row.map((cell) => ({
                  type: "tableCell" as const,
                  children: [{ type: cell.code ? "inlineCode" as const : "text" as const, value: `${cell.value.replace(/\r?\n/g, " ")}${cell.required ? " (Required)" : ""}` }],
                })),
              })),
            ],
          },
        ] : []);
      }

      if (node.name === "CodeExample") {
        const attribute = node.attributes.find(
          (entry) => entry.type === "mdxJsxAttribute" && entry.name === "code",
        );

        if (!attribute || attribute.type !== "mdxJsxAttribute" || typeof attribute.value !== "string") {
          throw new Error("CodeExample needs a literal code name for Markdown output");
        }

        return [{ type: "code", lang: "vue", value: getDemoSource(attribute.value).trimEnd() }];
      }

      throw new Error(`Unsupported MDX element in Markdown output: ${node.name ?? "fragment"}`);
    }

    if (node.type === "mdxFlowExpression" || node.type === "mdxTextExpression") {
      throw new Error("MDX expressions need an explicit Markdown conversion");
    }

    if ("children" in node) {
      const children = convertNodes(node.children, cssVariables);

      /** Keep each container's narrower child types without an unsafe cast. */
      if (node.type === "paragraph" || node.type === "heading" || node.type === "emphasis" ||
          node.type === "strong" || node.type === "delete" || node.type === "link" ||
          node.type === "linkReference" || node.type === "tableCell") {
        node.children = children.map((child) => {
          if (child.type === "text" || child.type === "emphasis" || child.type === "strong" ||
              child.type === "delete" || child.type === "inlineCode" || child.type === "break" ||
              child.type === "link" || child.type === "linkReference" || child.type === "image" ||
              child.type === "imageReference" || child.type === "html") {
            return child;
          }

          throw new Error("Block content must not appear inside inline Markdown content");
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
  const { cssVariables } = frontmatterSchema.parse(parseFrontmatter(source).frontmatter);
  tree.children = convertNodes(tree.children, cssVariables);

  return processor.stringify(tree);
}
