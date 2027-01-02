# @n8n/design-system-docs

Custom Astro documentation with MDX and Vue for `@n8n/design-system`. Inspired by the structure of Cloudflare's Kumo docs, without copying its code or adding a docs theme. The build output is a static site in `dist`.

## Design system package

The docs use the design system source in `packages/frontend/@n8n/design-system/src`, as Storybook does. `astro.config.ts` aliases `@n8n/design-system` to that folder. You do not have to build the design system first, and changes to it reload the docs.

Demos and code samples keep the public import path `@n8n/design-system`, because readers copy them.

`RefTable` reads the props, emits, and slots of a component from the design system source with `vue-component-meta` (`src/lib/component-registry.ts`). The first read loads the design system program and takes a few seconds. The dev server keeps the result, so restart it to see API changes.

`@astrojs/vue` is pinned to `7.1.2`. Later versions need a newer `astro` than the version in the workspace catalog.

## Commands

Run from the repository root:

```sh
pnpm docs:design-system
```

Run from this folder:

```sh
pnpm dev
pnpm build
pnpm preview
pnpm test
pnpm lint
pnpm typecheck
```

- `pnpm lint`: Oxlint checks the TypeScript and the Astro frontmatter. Vize checks the Vue templates.
- `pnpm format` / `pnpm format:check`: Biome formats TypeScript and JSON. Prettier formats Vue and styles.
- `pnpm typecheck`: Astro checks the Astro files. TypeScript uses the Vize content mapper to check the Vue files.
- `pnpm docs:md <index | design | component <name> | pattern <name>>`: Print a Markdown page without a server.

The default `pnpm build` of the monorepo does not build this package. `turbo.json` opts it out, as Storybook does.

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
astro.config.ts    Astro, MDX, Vue, and custom plugin configuration
```

- `src/layouts/Layout.astro` owns the HTML shell, metadata, and shared styles.
- `src/layouts/DocsLayout.astro` adds docs navigation, content, and docs-only styles.
- `src/components/demos/` contains runnable examples. Registry code generation is not yet configured.
- `src/components/docs/` contains documentation UI, not design system examples.
- `src/lib/` contains shared logic, separate from UI components.
- `src/styles/global.scss` loads design system styles.
- `src/styles/docs.css` contains docs-only rules. Use docs-prefixed selectors to protect component examples.

Consider adding an isolated preview route when examples need different themes or global styles.

## DS Tasks

These are tasks that, after writing documentation, must be done in the DS package:

- [x] Add JSDoc to each motion mixin explaining which CSS variables you can override.
