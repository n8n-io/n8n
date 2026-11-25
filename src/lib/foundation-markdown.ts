import * as colours from "../components/docs/colour-tokens.ts";
import { radii, shadows, steps, weights, examples } from "../components/docs/foundation-examples.ts";
import { componentMarkdown } from "./component-markdown.ts";

/** Values and step mappings from the design system primitives and N8nText styles. */
const typographySteps = {
  "2xl": { fontSize: "1.75rem", lineHeight: "1.5", lineHeightToken: "xl" },
  xl: { fontSize: "1.25rem", lineHeight: "1.5", lineHeightToken: "xl" },
  lg: { fontSize: "1.125rem", lineHeight: "1.5", lineHeightToken: "xl" },
  md: { fontSize: "1rem", lineHeight: "1.35", lineHeightToken: "lg" },
  sm: { fontSize: "0.875rem", lineHeight: "1.35", lineHeightToken: "lg" },
  xs: { fontSize: "0.8125rem", lineHeight: "1.3", lineHeightToken: "md" },
  "2xs": { fontSize: "0.75rem", lineHeight: "1.3", lineHeightToken: "md" },
  "3xs": { fontSize: "0.625rem", lineHeight: "1.25", lineHeightToken: "sm" },
  "4xs": { fontSize: "0.5rem", lineHeight: "1", lineHeightToken: "xs" },
} satisfies Record<typeof steps[number], {
  fontSize: string;
  lineHeight: string;
  lineHeightToken: string;
}>;

/** Format the same data used by the visual examples as a Markdown table. */
function table(headers: string[], rows: string[][]): string {
  return [headers, headers.map(() => "---"), ...rows]
    .map((row) => `| ${row.join(" | ")} |`)
    .join("\n");
}

/** Keep CSS tokens and example code distinct from descriptive names. */
function code(value: string): string {
  return `\`${value}\``;
}

/** Replace visual foundation examples with their text equivalents. */
export function foundationMarkdown(source: string): string {
  const colourGroups = { ...colours };
  const expanded = source.replace(
    /<(ColourDemoSmall|ColourDemo|RadiusDemo|ShadowDemo|TypeDemo|MotionExamples)\b([^>]*?)\/>/g,
    (_match, name: string, attributes: string): string => {
      switch (name) {
        case "ColourDemo":
        case "ColourDemoSmall": {
          const group = attributes.match(/colours=\{(\w+)\}/)?.[1];
          const entry = Object.entries(colourGroups).find(([key]) => key === group);

          if (!entry) {
            throw new Error(`Unknown colour example: ${group}`);
          }

          return table(["Name", "Token"], entry[1].map(({ name, token }) => [name, code(token)]));
        }
        case "RadiusDemo":
          return table(["Name", "Token", "Value"], radii.map(({ name, token, value }) => [
            name, code(token ? `--radius--${token}` : "--radius"), value,
          ]));
        case "ShadowDemo":
          return table(["Name", "Token"], shadows.map(({ name, token }) => [name, code(token)]));
        case "MotionExamples":
          return table(["Name", "SCSS"], examples.map(({ name, mixin }) => [name, code(`@include motion.${mixin};`)]));
        case "TypeDemo":
          if (/variant="weights"/.test(attributes)) {
            return table(["Weight", "Token"], weights.map((weight) => [weight, code(`--font-weight--${weight}`)]));
          }

          if (/variant="mono"/.test(attributes)) {
            return "```vue\n<N8nText step=\"md\" style=\"font-family: var(--font-family--monospace)\">\n  The quick brown fox jumps over the lazy dog. 0123456789\n</N8nText>\n```";
          }

          return table(["Size", "Font size", "Line height", "Vue example"], steps.map((step) => {
            const { fontSize, lineHeight, lineHeightToken } = typographySteps[step];

            return [
              step,
              `${code(`--font-size--${step}`)} (${fontSize})`,
              `${code(`--line-height--${lineHeightToken}`)} (${lineHeight})`,
              code(`<N8nText step="${step}">The quick brown fox jumps over the lazy dog.</N8nText>`),
            ];
          }));
        default:
          throw new Error(`Unknown foundation example: ${name}`);
      }
    },
  );

  return componentMarkdown(expanded);
}
