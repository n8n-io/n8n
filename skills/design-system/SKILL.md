---
name: n8n-design-system
description: >
  Build UI using @n8n/design-system. Contains component examples, usage guidelines, and rules.
  Use when building or refactoring UI components, answering user questions, or making UI decisions.
  Triggers when working in UI files such as .vue or .css
---

# Design System

## Documentation

All documentation returns as Markdown. Get it from the first source that works:

**1. Inside the n8n monorepo** (the `packages/frontend/@n8n/ds-docs` folder exists). Reads the local source, so it includes uncommitted changes. No server or build needed.

```bash
DOCS="pnpm --silent --dir packages/frontend/@n8n/ds-docs run docs:md"

# Get documentation index. ALWAYS run first.
$DOCS index

# Get component documentation. Replace with component name or index path.
$DOCS component [component]

# Get foundation documentation. Replace with page name or index path.
$DOCS foundation [page]
```

**2. Everywhere else.** Use the public documentation site.

```bash
# Get documentation index. ALWAYS run first.
curl -fsS https://DOCS_URL/index.md

# Get component documentation. Replace with component name.
curl -fsS https://DOCS_URL/components/[component].md

# Get foundation documentation. Replace with page name.
curl -fsS https://DOCS_URL/foundations/[page].md
```

Index paths such as `/components/button.md` work with both sources.

- Never invent component APIs, guidelines, or rules. If you don't know OR it's not documented - say so.
- Must attempt to use design-system components first before creating custom implementation. If custom is used, explain gap in component.
- Consider design system components when working on UI components that have custom implementations.

## Golden rules

- **Must** use tokens from `@n8n/design-system` over hard-coded values where applicable.
- **Consider** using 14px (--font-size--sm) for content text (e.g labels, buttons, copy), 16px (--font-size--md) and up for headings. Use smaller sizes sparingly.
- **Must** use sentence case for headings and labels.
- **Must** add `background-clip:padding-box` to elements with borders and shadows.
- When nesting elements with rounded corners, **consider** making their corner radii mathematically concentric: outer radius = inner radius + padding.
- **Consider** using colour or weight before size when contrasting text with each other.

## References

- [Reka UI](https://reka-ui.com/docs/overview/getting-started)
- [WAI-ARIA Guidelines](https://www.w3.org/TR/wai-aria-1.1/)
