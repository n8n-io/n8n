# n8n-ds-docs

Custom Astro documentation with MDX and Vue. Inspired by the structure of Cloudflare's Kumo docs, without copying its code or adding a docs theme.

## Design system package

Use `@n8n/design-system` from the `beta` channel for now.
TODO: Move back to `latest` when the 2.44 release series reaches stable.

## Commands

Use Node 22.12 or later and pnpm.

```sh
pnpm install
pnpm dev
pnpm build
pnpm preview
pnpm check
```

- `pnpm lint`: Oxlint checks supported source files.
- `pnpm format` / `pnpm format:check`: Oxfmt write / check.
- `pnpm typecheck:ts`: Astro type generation and tsgo.
- `pnpm typecheck`: Also runs Astro diagnostics and vue-tsc. tsgo alone does not check Astro or Vue templates.

Oxfmt and Oxlint only cover their supported file formats; they do not replace Astro and Vue template diagnostics.

## Markdown component pages

Each public `src/pages/components/*.mdx` page also has a Markdown URL:
`/components/button.md`, for example. Files whose names start with `_` are excluded.

The Markdown route preserves prose and usage code blocks. Each `CodeExample` becomes
a fenced Vue code block with the complete source of its named demo. The live demo
inside the wrapper is ignored.

To add guidance that appears only on the Markdown route, import `MarkdownOnly`:

```mdx
import MarkdownOnly from "../../components/docs/MarkdownOnly.astro";

<MarkdownOnly>

## Guidance for agents

Read `path/to/example.vue` in the `owner/repository` repository for an example
of loading and disabled states. Replace this path with a verified reference.

</MarkdownOnly>
```

The HTML page does not include this content. The content must still be valid MDX.
Page-level imports and frontmatter are omitted from Markdown; imports inside
fenced code blocks are retained. Unsupported MDX elements and expressions cause
an error rather than silently losing content.

## Structure

```text
src/
├── components/
│   ├── demos/     Executable Vue examples; future registry code generation input
│   └── docs/      MDX and Astro documentation building blocks
├── layouts/       Base shell, navigation, and document layouts
├── lib/           Shared utilities and registry code
├── pages/         MDX and Astro routes
└── styles/        Shared and docs-only styles
astro.config.mjs   Astro, MDX, Vue, and custom plugin configuration
```

- `src/layouts/Layout.astro` owns the HTML shell, metadata, and shared styles.
- `src/layouts/DocsLayout.astro` adds docs navigation, content, and docs-only styles.
- `src/components/demos/` contains runnable examples. Registry code generation is not yet configured.
- `src/components/docs/` contains documentation UI, not design system examples.
- `src/lib/` contains shared logic, separate from UI components.
- `src/styles/global.css` loads design system styles.
- `src/styles/docs.css` contains docs-only rules. Use docs-prefixed selectors to protect component examples.

Consider adding an isolated preview route when examples need different themes or global styles.

## DS Tasks

These are tasks that, after writing documentation, need to done on the DS package:

- [x] Add JSDoc to each motion mixin explaining what css varibles we can overwrite.
