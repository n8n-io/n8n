# Component specification

A compact, filled number. Use it to show how many items are behind a tab or a section.

- **Component Name:** N8nCount
- **Figma Component:** TBD
- **Current Implementation:** Custom component

## Public API Definition

**Props**

- `count: number` - The number to show

**Events**

The component does not declare custom events.

**Slots**

The component has no slots.

## Design

- The count is 18px high. Set its height to `calc(var(--spacing--sm) + var(--spacing--5xs))` and center the text inside it.
- The inline padding is `--spacing--4xs`, the radius is `--radius--2xs`, and the colors match the `filled` badge.
- The digits use a monospace font and `tabular-nums`, so a single-digit count stays close to square.
- Set `--n8n-tabs--height` and `--n8n-tabs--tab--gap` on a consumer when its tab bar needs more room for counts.

## Usage

```vue
<N8nTabs v-model="activeTab" :options="tabs">
	<template #trailing="{ option }">
		<N8nCount v-if="option.value === 'open'" :count="openCount" />
	</template>
</N8nTabs>
```
