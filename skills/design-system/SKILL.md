---
name: design-system
description: >
  Effectively use the @n8n/design-system.
  Use before creatings or editing any .vue|css|scss files.
  Triggers when a task mentions layout, styling, spacing, colour, icons,
  or UI components, or when you answer questions about the design system.
---

# Design System

This skill checks the design system documentation when working on the frontend.

## Rules

- **Must** ALWAYS search the documentation first before `grep` or `rg` local files. Patterns aren't always the best examples of how to use the component.
- **Must** never invent component APIs, guidelines, or rules. If it's not documented, it doesn't exist.
- **Must** review documentation before creating custom primitives. If custom component is used, explain gap in design system.

## Documentation

All documentation returns as Markdown. Run `scripts/docs.mjs` (relative to this skill). Inside the n8n monorepo it reads the local source, so it includes uncommitted changes. Everywhere else it uses the public documentation site.

```bash
# Get documentation index. ALWAYS run first.
node scripts/docs.mjs index

# Get component documentation. Replace with component name or index path.
node scripts/docs.mjs component [component]

# Get foundation documentation. Replace with page name or index path.
node scripts/docs.mjs foundation [page]
```
