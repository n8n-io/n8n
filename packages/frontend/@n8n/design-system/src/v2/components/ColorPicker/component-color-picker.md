# Component specification

Lets the user choose a color. A swatch opens a popover. A hex field sits next to the swatch, and another sits inside the popover. Both fields show the current value. Either field can change it. The value updates while the user drags the picker.

- **Component Name:** N8nColorPicker2
- **Figma Component:** none yet
- **Reka UI Component:** [Popover](https://reka-ui.com/docs/components/popover), through `N8nPopover`

## Component structure

```
ColorPicker (N8nColorPicker2)
├── Swatch trigger (button, opens N8nPopover)
├── Hex field (N8nInput, omitted when showInput is false)
├── Hidden input (committed value, rendered when name is set)
└── N8nPopover
    ├── Saturation and brightness area + vertical hue slider
    ├── Horizontal opacity slider (when showAlpha is true)
    ├── Swatch list (when swatches has entries)
    └── Hex field (N8nInput)
```

## Public API Definition

**Props**

- `id?: string` — Id of the hex field next to the swatch. When `showInput` is false, id of the swatch button. Falls back to a generated id
- `name?: string` — Form field name. Submitted with the committed value
- `modelValue?: string` — Controlled hex color. Bind with `v-model`. `#RRGGBB`, or `#RRGGBBAA` when `showAlpha` is true. `''` means no color
- `defaultValue?: string` — Initial color when uncontrolled | `default: ''`
- `open?: boolean` — Controlled popover state. Bind with `v-model:open`
- `defaultOpen?: boolean` — Initial popover state when uncontrolled | `default: false`
- `disabled?: boolean` — Disable interaction | `default: false`
- `showInput?: boolean` — Render the hex field next to the swatch | `default: true`
- `showAlpha?: boolean` — Show the opacity slider. The value includes alpha | `default: false`
- `swatches?: string[]` — Hex colors shown in the popover
- `size?: 'mini' | 'small' | 'medium' | 'large' | 'xlarge'` — Size of the swatch and the hex field next to it | `default: 'large'`
- `side?: 'top' | 'right' | 'bottom' | 'left'` — Popover side | `default: 'bottom'`
- `sideOffset?: number` — Popover offset in pixels | `default: 4`
- `align?: 'start' | 'center' | 'end'` — Popover alignment | `default: 'start'`
- `contentClass?: string` — Additional class on the popover content
- `teleported?: boolean` — Teleport the popover to `body` | `default: true`

**Events**

- `update:modelValue(value: string)` — Committed color. Clearing emits `''`
- `update:open(value: boolean)`
- `change(value: string)` — Fired when the user finishes a change

**Exposed**

- `focus()` — Focus the hex field next to the swatch. When `showInput` is false, focus the swatch button

**Attributes**

- `aria-*` fallthrough attributes are forwarded to the hex field next to the swatch. When `showInput` is false, they are forwarded to the swatch button. Associate a `<label>` via `id`, or pass `aria-label` / `aria-labelledby`.
- Other non-prop attributes (e.g. `data-test-id`) fall through to the root element.

### Template usage examples

**Controlled**

```vue
<script setup lang="ts">
import { ref } from 'vue';
import { N8nColorPicker2 } from '@n8n/design-system';

const color = ref('#FF6D5A');
</script>

<template>
  <N8nColorPicker2 v-model="color" size="small" />
</template>
```

**Uncontrolled**

```vue
<template>
  <N8nColorPicker2 default-value="#FF6D5AFF" show-alpha :swatches="['#FF6D5AFF', '#4098FFFF']" />
</template>
```

## Related components

- **N8nColorPicker** — Element Plus wrapper this component replaces.
