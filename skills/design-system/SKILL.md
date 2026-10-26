---
name: n8n-design-system
description: Design and build UI with the n8n design system. Use for component selection, UI features, styling, refactoring, animation, and UI reviews in n8n or other consuming repositories. Triggers on building new UI components or refactoring existing ones.
---

# Design System

Design and build UI with @n8n/design-system

## Golden rules

- Always use 14px (--font-size--sm) for content text (e.g labels, buttons, copy). Prefer 16px (--font-size--md) and up for headings.
- Always use sentence case for headings and labels
- Always add `background-clip:padding-box` to elements with borders and shadows
- When nesting elements with rounded corners, their corner radii must be mathematically concentric: outer radius = inner radius + padding.
-

## Documentation

Fetch documentation from [DOCUMENTATION_URL]. All component documentation returns as Markdown.

Get list of all components

```
https://[DOCUMENTATION_URL]/components/index.md
```

Get full component documentation (replace button with component name)

```
https://[DOCUMENTATION_URL]/components/button.md
```

Read the returned documentation before selecting props, slots, events, or variants. If the request fails, report the error. Do not invent component APIs or silently fall back to old documentation.

## References

- [Design System Documentation]()
- [WAI-ARIA Guidelines](https://www.w3.org/TR/wai-aria-1.1/)
