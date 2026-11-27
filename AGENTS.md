# n8n Design System Docs

Public facing documentation on how to use our design system, including UX patterns and icons

### Commands

```
pnpm dev
pnpm build
pnpm test
pnpm typecheck
pnpm lint
```

### Golden rules
- ALWAYS write in ASD-STE100 technical english. Keep things obvious and simple.
- Use `@n8n/design-system` for imports from DS
- Standard component pages use `DocLayout`, then present the primary demo, installation, usage, examples, and changelog.
- Use tokens from `@n8n/design-system` over hard-coded values
- Use mixins from `@n8n/design-system` for utilities (e.g focus, scroll mask, truncate)
- Server-side Astro code imports `lib/component-registry.ts`.
- Choose hydration by behavior: client:only="vue" for demos, client:visible for docs components.
- View transitions persist parts of the page shell. Browser state that follows navigation must listen for Astro lifecycle events.
- When adding new components ALWAYS use `src/pages/components/_template.mdx` as the starting point
- Give an explicit, page-unique `id` to DS components that link a label with `useId()` (e.g `N8nRadioGroupItem`). Each Astro island is a separate Vue app, so `useId()` values collide across demos and label clicks go to the wrong element.
- When referencing components, patterns, or foundations use `CodeLink` to link to the relevant page.
- Always write in the active voice.
