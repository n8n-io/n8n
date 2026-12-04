---
name: n8n:design-system
description: >
  Effectively use the @n8n/design-system.
  Use before creating or editing any .vue|css|scss files.
  Triggers when a task mentions layout, styling, spacing, colour, icons,
  or UI components, or when you answer questions about the design system.
---

# Design System

This skill checks the design system documentation when working on the frontend.

## Rules

- **Must** ALWAYS search the documentation first before `grep` or `rg` local files. Local code is not always a good example of how to use a component.
- **Must** never invent component APIs, guidelines, or rules. If it's not documented, it doesn't exist.
- **Must** review documentation before creating custom primitives. If custom component is used, explain gap in design system.

## Documentation

All documentation returns as Markdown. Run `scripts/docs.mjs` (relative to this skill). Inside the n8n monorepo it reads the local source, so it includes uncommitted changes. Everywhere else it uses the public documentation site.

```bash
# Get the documentation index of patterns and components. ALWAYS run first.
node scripts/docs.mjs index

# Get pattern documentation, such as forms. Replace with pattern name or index path.
node scripts/docs.mjs pattern [pattern]

# Get component documentation. Replace with component name or index path.
node scripts/docs.mjs component [component]

# Get DESIGN.md: all design tokens (colour, type, radius, shadow, motion) and icon names.
node scripts/docs.mjs design
```

### When to use each

- **Pattern:** Read the pattern first when the task builds a flow from many components, such as a form.
- **Component:** Read the component page before you use or change a component.
- **DESIGN.md:** Read it before you write CSS or select an icon. Use only the tokens and icon names in it. Do not use hard-coded values.
