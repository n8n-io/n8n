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

- The count is 18px high. The height comes from `--spacing--5xs` block padding, `--line-height--xs`, and a 1px border. No height token is 18px.
- The inline padding is `--spacing--4xs`, the radius is `--radius--2xs`, and the colors match the `filled` badge.
- The digits use `tabular-nums`, so a single-digit count stays close to square.
- In `N8nTabs`, a medium tab bar that contains a count uses `--height--lg`. A tab that contains a count uses a `--spacing--3xs` gap. Other tabs keep their default sizes.

## Usage

```vue
<N8nTabs v-model="activeTab" :options="tabs">
	<template #trailing="{ option }">
		<N8nCount v-if="option.value === 'open'" :count="openCount" />
	</template>
</N8nTabs>
```
