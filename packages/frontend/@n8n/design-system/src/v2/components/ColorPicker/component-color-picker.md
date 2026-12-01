# Component specification

Lets the user choose a color. A swatch opens a popover. A hex field sits next to the swatch, and another sits inside the popover. Both fields show the current value. Either field can change it. The value updates while the user drags the picker.

- **Component Name:** N8nColorPicker2
- **Figma Component:** none yet
- **Reka UI Component:** [Popover](https://reka-ui.com/docs/components/popover), through `N8nPopover`

The saturation area, the hue slider, and the opacity slider are part of this component. Reka color primitives are Alpha and are not exported by `reka-ui` 2.5.0.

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

One committed value feeds the swatch, both hex fields, the area, and the sliders. Dragging the area or a slider updates that value on each move and emits `update:modelValue`. `change` fires once on pointerup. Clicking a swatch commits that color and emits both events.

A typed value commits on the 6th hex digit, or the 8th when `showAlpha` is true. Shorthand (`#RGB`, and `#RGBA` when `showAlpha` is true) commits on Enter or blur. `#FFF` is a valid color and also the start of `#FFFFFF`, so a keystroke does not rewrite the focused field. An invalid draft stays in the focused field and reverts on blur. Emptying a field and blurring commits `''`.

There is no OK button and no Clear button. Click outside and Escape close the popover and leave the committed value in place. Escape also discards an invalid draft and returns focus to the swatch. Opening the popover focuses the hex field inside it and does not write a color. With no committed color, the area and the hue slider preview `#FF0000` until the user changes the area, a slider, a swatch, or a hex field.

When `showAlpha` is true, a checkerboard sits behind the swatch fill. An empty swatch and a fully transparent color both show that checkerboard. The hex field shows which one it is: `''` or `#RRGGBB00`. When `showAlpha` is false, the swatch has no checkerboard.

The swatch accessible name is `Choose color`. When `showInput` is false and a color is set, the name is `Choose color, #RRGGBB` (or `#RRGGBBAA`). When `showInput` is false and the value is empty, the name is `No color selected`. Both hex fields are named `Hex color`. The hue slider is named `Hue`, the area `Saturation and brightness`, the opacity slider `Opacity`, and each preset swatch `Select {color}`.

## Public API Definition

**Props**

- `id?: string` — Id of the hex field next to the swatch. When `showInput` is false, id of the swatch button. Falls back to a generated id
- `name?: string` — Form field name on a hidden input that submits the committed value. The visible hex fields do not use this name
- `modelValue?: string` — Controlled color. Bind with `v-model`. Omitted means uncontrolled. `''` means no color
- `defaultValue?: string` — Initial color when uncontrolled | `default: ''`
- `open?: boolean` — Controlled popover state. Bind with `v-model:open`
- `defaultOpen?: boolean` — Initial popover state when uncontrolled | `default: false`
- `disabled?: boolean` — Disable the swatch, both hex fields, and the panel. The popover does not open | `default: false`
- `showInput?: boolean` — Render the hex field next to the swatch | `default: true`
- `showAlpha?: boolean` — Show the opacity slider and read and write `#RRGGBBAA` | `default: false`
- `swatches?: string[]` — Hex colors shown in the popover. Invalid entries are dropped
- `teleported?: boolean` — Teleport the popover to `body` | `default: true`

**UI Props**

- `size?`: `'mini' | 'small' | 'medium' | 'large' | 'xlarge'` | `default: 'large'` — Applies to the swatch and the hex field next to it. The panel uses a fixed size
- `side?`: `'top' | 'right' | 'bottom' | 'left'` | `default: 'bottom'`
- `sideOffset?`: `number` | `default: 4`
- `align?`: `'start' | 'center' | 'end'` | `default: 'start'`
- `contentClass?`: `string` — Additional class on the popover content

The panel width defaults through `--n8n-color-picker--panel-width` (300px). Override it on `contentClass`.

**Events**

- `update:modelValue(value: string)` — Committed color, including each drag move and `''` when cleared
- `update:open(value: boolean)`
- `change(value: string)` — Pointerup, swatch click, Enter on a hex draft, or blur that commits shorthand or an 8-digit value

**Exposed**

- `focus()` — Focus the hex field next to the swatch. When `showInput` is false, focus the swatch button

**Attributes**

- `aria-*` fallthrough attributes are forwarded to the hex field next to the swatch. When `showInput` is false, they are forwarded to the swatch button. Associate a `<label>` via `id`, or pass `aria-label` / `aria-labelledby`.
- Other non-prop attributes (e.g. `data-test-id`) fall through to the root element.

**Slots**

None. The layout is fixed.

### Value

The committed value is a `string`. Emit uppercase hex with a leading `#`.

| State | Committed value |
| --- | --- |
| No color | `''` |
| `showAlpha` false | `#RRGGBB` |
| `showAlpha` true | `#RRGGBBAA` |

Accept these from either hex field, `modelValue`, or `defaultValue`. Compare them case-insensitively. A missing `#` is accepted.

| Input | `showAlpha` false | `showAlpha` true |
| --- | --- | --- |
| `RGB` or `#RGB` | `#RRGGBB` | `#RRGGBBFF` |
| `RGBA` or `#RGBA` | `#RRGGBB` (alpha dropped) | `#RRGGBBAA` |
| `RRGGBB` or `#RRGGBB` | `#RRGGBB` | `#RRGGBBFF` |
| `RRGGBBAA` or `#RRGGBBAA` | `#RRGGBB` (alpha dropped) | `#RRGGBBAA` |
| `''` | `''` | `''` |

`rgb()`, `hsl()`, and named colors are rejected. An omitted `modelValue` is uncontrolled. `''` is a controlled empty color. `defaultValue` and `defaultOpen` apply only before the first user change.

### Template usage examples

**Uncontrolled**

```vue
<script setup lang="ts">
import { N8nColorPicker2 } from '@n8n/design-system';
</script>

<template>
  <N8nColorPicker2 default-value="#FF6D5A" />
</template>
```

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

**Opacity and swatches**

```vue
<script setup lang="ts">
import { ref } from 'vue';
import { N8nColorPicker2 } from '@n8n/design-system';

const color = ref('#FF6D5AFF');
const swatches = ['#FF6D5A', '#4098FF', '#31C49F', '#9B6BFF'];
</script>

<template>
  <N8nColorPicker2 v-model="color" show-alpha :swatches="swatches" />
</template>
```

## Related components

- **N8nColorPicker** — Element Plus wrapper this component replaces. Stays until call sites move.
- **N8nInput** — Both hex fields.
- **N8nPopover** — Panel.
