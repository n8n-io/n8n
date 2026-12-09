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
- Standard component pages use `DocsLayout`, then present the primary demo, import, usage, examples, rules, and API reference.
- Use tokens from `@n8n/design-system` over hard-coded values
- Use mixins from `@n8n/design-system` for utilities (e.g focus, scroll mask, truncate)
- Server-side Astro code imports `lib/component-registry.ts`.
- Choose hydration by behavior: `client:only="vue"` for demos, `client:load` for page-shell components that must work at once (nav, search, theme, table of contents), and `client:visible` for other docs components.
- Every navigation is a full page load. The site does not use view transitions, so do not listen for Astro lifecycle events such as `astro:page-load`.
- Use `<style module>` in Vue components. Module CSS does not scope element selectors, so give each styled element a class.
- When adding new components ALWAYS use `src/pages/components/_template.mdx` as the starting point
- Give an explicit, page-unique `id` to DS components that link a label with `useId()` (e.g `N8nRadioGroupItem`). Each Astro island is a separate Vue app, so `useId()` values collide across demos and label clicks go to the wrong element.
- When referencing components, patterns, or foundations use `CodeLink` to link to the relevant page.
- Always write in the active voice.
