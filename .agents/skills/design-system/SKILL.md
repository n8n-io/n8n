---
name: n8n:design-system
description: >
  Reads the @n8n/design-system docs (components, patterns, tokens, and icons)
  as Markdown. Use before you create or edit .vue, .css, or .scss files.
  Triggers when a task mentions layout, styling, spacing, colour, icons,
  or UI components, or when you answer questions about the design system.
---

# Design System

This skill checks the design system documentation when working on the frontend.

## Rules

- **Must** ALWAYS search the documentation before you search local files with `grep` or `rg`. Local code is not always a good example of how to use a component.
- **Must** not invent component APIs, guidelines, or rules. Do not use an API that the documentation does not show.
- **Must** read the documentation before you create a custom primitive. If you use a custom component, tell which gap in the design system it fills.

## Documentation

All documentation returns as Markdown. Run these commands from the n8n repository root to read the local source, including uncommitted changes. Outside the monorepo, use the path to `scripts/docs.mjs` in the installed skill and set `N8N_DS_DOCS_URL` to the address of the docs site.

```bash
# Get the documentation index of patterns and components. ALWAYS run first.
node .agents/skills/design-system/scripts/docs.mjs index

# Get pattern documentation by name.
node .agents/skills/design-system/scripts/docs.mjs pattern forms

# Get component documentation by name.
node .agents/skills/design-system/scripts/docs.mjs component button

# Use a Markdown path from the index as the only argument.
node .agents/skills/design-system/scripts/docs.mjs /components/button.md

# Get design tokens and icon names.
node .agents/skills/design-system/scripts/docs.mjs design
```

### When to use each

- **Pattern:** Read the pattern first when the task builds a flow from many components, such as a form.
- **Component:** Read the component page before you use or change a component.
- **DESIGN.md:** Read it before you write CSS or select an icon. Use only the tokens and icon names in it. Do not use hard-coded values.
