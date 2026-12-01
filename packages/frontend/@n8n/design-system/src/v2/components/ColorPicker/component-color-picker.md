# Component specification

Lets the user choose a color and read or type its hex value. The swatch opens a popover. A hex field sits next to the swatch. A second hex field sits inside the popover. Both fields show the current value. Both fields can change it. The value updates while the user drags the picker.

- **Component Name:** N8nColorPicker2
- **Figma Component:** none yet
- **Replaces:** [N8nColorPicker](../../../components/N8nColorPicker/ColorPicker.vue) (`Core/ColorPicker`, Element Plus `ElColorPicker`)
- **Reka UI:** [Popover](https://reka-ui.com/docs/components/popover) through `N8nPopover`. See [Reka color primitives](#reka-color-primitives).

## Reka color primitives

`reka-ui` is locked at 2.5.0 in `pnpm-lock.yaml`. That version does not export color primitives.

[Color Area](https://reka-ui.com/docs/components/color-area), [Color Field](https://reka-ui.com/docs/components/color-field), [Color Slider](https://reka-ui.com/docs/components/color-slider), [Color Swatch](https://reka-ui.com/docs/components/color-swatch), and [Color Swatch Picker](https://reka-ui.com/docs/components/color-swatch-picker) shipped in reka-ui 2.9.0. The current 2.x docs still mark each one Alpha. The [color picker example](https://reka-ui.com/examples/color-picker) composes those alpha parts. It is not a component.

reka-ui 3.0.0-alpha.0 promotes the color parts to stable. That release is a pre-release. It also changes the color value to an object model.

This component does not depend on those primitives and does not upgrade `reka-ui`.

Use `N8nPopover` for the panel and `N8nInput` for both hex fields. Implement the saturation area, the hue slider, and the opacity slider in this component. `N8nSlider` is a labeled numeric slider. It is the wrong control for a color channel.

## Current behavior to keep

`N8nColorPicker` renders an Element Plus swatch and, when `showInput` is true (the default), an `N8nInput` beside it. Callers today:

- Source control branch color uses `N8nColorPicker` with `v-model` and `size="small"`.
- Node color parameters use `ElColorPicker` directly in `ParameterInput.vue`, with `showAlpha` and a separate text field.

Element Plus 2.4.3 draws this panel:

- A saturation and brightness area.
- A vertical hue slider beside that area.
- A horizontal alpha slider when `showAlpha` is true.
- Predefined swatches when `predefine` is set.
- A text field that shows the in-progress color.
- A Clear button. It emits `null` and closes the panel.
- An OK button. It emits `update:modelValue` and `change`, then closes the panel.

A drag emits `active-change` only. Click outside and Escape close the panel and restore the last committed color. `modelValue` changes on OK and Clear.

The field beside the swatch does not show that color. `ColorPicker.vue` stores the input in a `ref` copied from `modelValue` once. OK emits `update:modelValue` and does not write that ref. Typing in the field writes the ref and does not emit. The field does not listen to `active-change`.

## Commit

`N8nColorPicker2` commits the color as the user edits it.

Both hex fields and the swatch show the committed value. A drag, a swatch click, or a full hex string updates that value immediately. A full string is 6 digits, or 8 digits when `showAlpha` is true. Shorthand (`#RGB`, and `#RGBA` when `showAlpha` is true) commits on Enter or blur. `#FFF` is a valid color and also the start of `#FFFFFF`, so a keystroke must not rewrite the focused field. The field beside the swatch has no OK button, so a finished hex typed there commits on its own.

Click outside and Escape close the popover and leave the committed value in place. They do not restore the color from when the popover opened.

Clear the color by emptying either hex field and blurring. There is no Clear button and no OK button. Element Plus emits `null` from Clear. This component emits `''`.

`active-change` is not an event. `update:modelValue` carries the live value. `change` fires when a gesture ends.

## Out of scope

- Do not change `N8nColorPicker`, `ParameterInput`, or `IconColorPicker` in the component PR.
- `IconColorPicker` is a fixed palette for node icons.
- Do not add an `rgb`, `hsl`, or `hsv` format switch. `colorFormat` on the Element Plus wrapper has no production caller. The public value is hex.
- Do not copy `packages/frontend/@n8n/design-system/src/css/color-picker.scss`. Style the new component with design tokens.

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

## Value

The committed value is a `string`.

| State | Committed value |
| --- | --- |
| No color | `''` |
| `showAlpha` false | `#RRGGBB` |
| `showAlpha` true | `#RRGGBBAA` |

Emit uppercase hex, with a leading `#`. This matches `rgbToHex` in `@n8n/utils/color/oklch`.

Accept these inputs from either hex field or from `modelValue` / `defaultValue`. Compare them case-insensitively. A missing `#` is accepted.

| Input | `showAlpha` false | `showAlpha` true |
| --- | --- | --- |
| `RGB` or `#RGB` | Expand each digit. Emit `#RRGGBB`. | Expand each digit. Append `FF`. |
| `RGBA` or `#RGBA` | Expand the RGB digits. Drop alpha. | Expand each digit. |
| `RRGGBB` or `#RRGGBB` | Emit `#RRGGBB`. | Append `FF`. |
| `RRGGBBAA` or `#RRGGBBAA` | Emit `#RRGGBB`. Drop alpha. | Emit `#RRGGBBAA`. |
| `''` | Emit `''`. | Emit `''`. |
| Anything else | Reject. | Reject. |

`rgb()`, `hsl()`, and named colors are rejected.

Reuse `hexToRgb` and `rgbToHex` from `@n8n/utils/color/oklch` for 6-digit RGB only. Implement shorthand, alpha, and HSV next to this component. Do not add HSV to the oklch module. Do not change `isValidHexColor` in `src/utils/colorUtils.ts`. That helper stays a 6-digit check.

An empty committed value leaves both hex fields empty and the swatch with no fill. When `showAlpha` is true, a checkerboard sits behind the fill. An empty swatch and a fully transparent color both show that checkerboard. The hex field shows which one it is: `''` or `#RRGGBB00`. When `showAlpha` is false, the swatch has no checkerboard.

Opening the popover does not write a color. With no committed color, the area and the hue slider preview `#FF0000`. That preview is not committed until the user changes the area, a slider, a swatch, or a hex field.

## Controlled and uncontrolled

Follow the design-system rule in `packages/frontend/@n8n/design-system/AGENTS.md`.

Support both modes for the color and for the popover. Detect a controlled color by the presence of `modelValue` on the vnode (`modelValue` or `model-value`). An omitted prop selects uncontrolled mode. Set the prop default to `undefined`. Do not treat `''` as omitted. `''` is a controlled empty color.

Do the same for `open`.

Keep one mode for the life of the instance. The caller remounts with a new `key` to reset uncontrolled state.

Do not copy `modelValue` into a `ref` and render that copy. Do not watch `defaultValue` or `defaultOpen`.

`defaultValue` and `defaultOpen` apply only before the first user change.

### Color

- Uncontrolled. Start from `defaultValue`. Then the component owns the value. Emit `update:modelValue` on every commit.
- Controlled. Render `modelValue`. Emit `update:modelValue` on every user commit. When the parent does not apply the emit, render `modelValue` again after the gesture ends.
- During a pointer drag, render the drag color so the thumb tracks the pointer. On pointerup, render `modelValue` when the parent left it unchanged.

### Popover

- Uncontrolled. Start from `defaultOpen`.
- Controlled. Render `open`. Emit `update:open`. A parent that ignores the emit keeps the popover as it is.

## How the value stays in sync

One committed value feeds the swatch, both hex fields, the area, and the sliders.

| User action | Result |
| --- | --- |
| Drag the area or a slider | Update the committed value on each move. Both hex fields show that hex. Emit `update:modelValue` on each move. Emit `change` once on pointerup. |
| Click a swatch | Commit that color. Update both hex fields. Emit `update:modelValue` and `change`. |
| Type 6 hex digits (8 when `showAlpha` is true) in either field | Commit it. Update the swatch, the other field, the area, and the sliders. Keep the focused field's text until blur, then show the canonical hex. Emit `update:modelValue`. |
| Type shorthand (`#RGB`, or `#RGBA` when `showAlpha` is true) | Keep the draft in the focused field. Do not emit yet. |
| Type an incomplete or invalid string | Keep the draft in the focused field only. Leave the committed value, the swatch, and the other field unchanged. Do not emit. |
| Blur a shorthand draft, or an 8-digit draft when `showAlpha` is false | Commit the normalized value. Emit `update:modelValue` and `change`. Leave the popover open. |
| Blur an invalid draft | Discard the draft. Show the committed value again. Leave the popover open. |
| Press Enter on a shorthand draft or a full hex draft | Commit the normalized value, then emit `change`. |
| Clear a hex field and blur | Commit `''`. Clear the swatch fill. Emit `update:modelValue` and `change`. |
| Press Escape | Discard an invalid draft. Close the popover. Keep the committed value. Move focus to the swatch. |

A caller that persists on each emit debounces the event. Node color parameters already debounce their text field. This component does not debounce.

## Public API Definition

**Props**

- `id?: string` — Id of the hex field next to the swatch. When `showInput` is false, id of the swatch button. Falls back to a generated id.
- `name?: string` — Form field name. A hidden input submits the committed value. The visible hex fields do not use this name. A draft must not be submitted.
- `modelValue?: string` — Controlled color. Bind with `v-model`. `undefined` means uncontrolled. `''` means no color.
- `defaultValue?: string` — Initial color when uncontrolled. Default `''`. Ignored in controlled mode. Later changes do not reset the value.
- `open?: boolean` — Controlled popover state. Bind with `v-model:open`.
- `defaultOpen?: boolean` — Initial popover state when uncontrolled. Default `false`.
- `disabled?: boolean` — Block the swatch, both hex fields, and the panel. The popover does not open. Default `false`.
- `showInput?: boolean` — Render the hex field next to the swatch. Default `true`.
- `showAlpha?: boolean` — Show the opacity slider and read and write `#RRGGBBAA`. Default `false`.
- `swatches?: string[]` — Hex colors shown in the popover. This replaces Element Plus `predefine`. Invalid entries are dropped. Default none.
- `size?: 'mini' | 'small' | 'medium' | 'large' | 'xlarge'` — Size of the swatch and the hex field next to it. The panel uses a fixed size. Default `'large'`, matching `N8nColorPicker`.
- `side?: 'top' | 'right' | 'bottom' | 'left'` — Popover side. Default `'bottom'`.
- `sideOffset?: number` — Popover offset in pixels. Default `4`.
- `align?: 'start' | 'center' | 'end'` — Popover alignment. Default `'start'`.
- `contentClass?: string` — Extra class on the popover content. This replaces Element Plus `popperClass`.
- `teleported?: boolean` — Teleport the popover to `body`. Default `true`. `N8nPopover` has no portal target prop, so this picker has none. Set `teleported` to `false` to keep the panel in the parent DOM.

**Events**

- `update:modelValue(value: string)` — Committed color, including each drag move and `''` when cleared.
- `update:open(value: boolean)`
- `change(value: string)` — Fired when a gesture finishes: pointerup, swatch click, Enter on a hex draft, or blur that commits a shorthand or an 8-digit value.

**Exposed**

- `focus()` — Focus the hex field next to the swatch. When `showInput` is false, focus the swatch button.

**Attributes**

- `aria-*` on the root are forwarded to the hex field next to the swatch. When `showInput` is false, they are forwarded to the swatch button.
- The placeholder is not an accessible name. Pass `aria-label` or `aria-labelledby`, or associate a `<label>` with `id`.
- Other fallthrough attributes (for example `data-test-id`) land on the root element.

**Slots**

None. The layout is fixed.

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

**Controlled popover, no field beside the swatch**

```vue
<script setup lang="ts">
import { ref } from 'vue';
import { N8nColorPicker2 } from '@n8n/design-system';

const color = ref('');
const open = ref(false);
</script>

<template>
  <N8nColorPicker2
    v-model="color"
    v-model:open="open"
    :show-input="false"
    aria-label="Branch color"
  />
</template>
```

## Interaction

- The swatch is a button. Click and Enter or Space toggle the popover.
- When the popover opens, focus the hex field inside it.
- When the popover closes, return focus to the swatch.
- Click outside and Escape close the popover.
- `disabled` removes the swatch and the hex fields from the tab order.

The saturation area uses HSV. The horizontal axis is saturation. The vertical axis is brightness. The hue slider sets hue. The opacity slider sets alpha when `showAlpha` is true.

| Key | Area | Hue slider | Opacity slider |
| --- | --- | --- | --- |
| ArrowLeft / ArrowRight | Saturation, 1 step | Hue, 1 step | Opacity, 1 step |
| ArrowUp / ArrowDown | Brightness, 1 step | Hue, 1 step | Opacity, 1 step |
| Shift + arrow | 10 steps | 10 steps | 10 steps |
| Home / End | Minimum / maximum on that axis | Minimum / maximum hue | Minimum / maximum opacity |

One step is 1% for saturation, brightness, and opacity, and 1 degree for hue.

Set `touch-action: none` on the area and the sliders so a drag does not scroll the page.

## Accessibility

Add these strings to `packages/frontend/@n8n/design-system/src/locale/lang/en.ts`.

| Key | String | Use |
| --- | --- | --- |
| `colorPicker.chooseColor` | Choose color | Swatch button name |
| `colorPicker.noColor` | No color selected | Swatch name when the value is empty and `showInput` is false |
| `colorPicker.hex` | Hex color | Accessible name of both hex fields |
| `colorPicker.hue` | Hue | Hue slider name |
| `colorPicker.saturationBrightness` | Saturation and brightness | Area name |
| `colorPicker.opacity` | Opacity | Opacity slider name |
| `colorPicker.swatch` | Select {color} | One predefined swatch. `{color}` is the hex value. |

When `showInput` is false and a color is set, the swatch accessible name is `Choose color, #RRGGBB` (or `#RRGGBBAA`). When the value is empty, the name is `No color selected`. When `showInput` is true, the hex field carries the value, and the swatch name stays `Choose color`. The color is part of the accessible name. It is not a separate description.

The opacity slider is named Opacity. The prop stays `showAlpha` so callers of the old `show-alpha` option can map it directly.

`data-test-id` values:

- `color-picker-trigger`
- `color-picker-input`
- `color-picker-panel`
- `color-picker-panel-input`
- `color-picker-area`
- `color-picker-hue`
- `color-picker-alpha`
- `color-picker-swatch`

Each test id is a single value. Repeat `color-picker-swatch` per swatch and distinguish items by their accessible name.

## Visual

- Use color, spacing, radius, and typography tokens. Public overrides use `--n8n-color-picker--<property>`.
- The panel width defaults through `--n8n-color-picker--panel-width`. The Element Plus panel is 300px wide. Match that width with the variable.
- The selected predefined swatch shows a selected outline.
- The empty swatch has no fill. The checkerboard rule is in [Value](#value).

## Files

```
src/v2/components/ColorPicker/
├── ColorPicker.vue
├── ColorPicker.types.ts
├── ColorPicker.stories.ts
├── ColorPicker.test.ts
├── color.ts
├── color.test.ts
└── component-color-picker.md
```

Export `N8nColorPicker2` from `src/v2/components/ColorPicker/index.ts` and from `src/index.ts`. Leave the `N8nColorPicker` export in place.

Story title: `Experimental/ColorPicker`, matching `Experimental/Select` and `Experimental/Combobox`. Leave the Element Plus story on `Core/ColorPicker` until the migration PR removes it.

## Tests

Test from `@n8n/design-system` with `pnpm test src/v2/components/ColorPicker --maxWorkers=1`.

Cover:

- Controlled color, including `''`, a parent update, and a parent that ignores an emit.
- Uncontrolled color, and a `defaultValue` change after mount (no reset).
- Controlled and uncontrolled `open`.
- Both hex fields show the committed value after a drag and after a swatch click.
- Typing `#FFF` does not commit. Blur or Enter expands it to `#FFFFFF` and commits.
- Typing `#FFFFFF` commits on the sixth digit and does not rewrite the focused field before then.
- With `showAlpha`, typing commits on the eighth digit. `#FFFF` waits for blur or Enter.
- An invalid draft reverts on blur and does not emit.
- Clearing a field commits `''`.
- With `showAlpha` false, an 8-digit paste commits `#RRGGBB` on blur.
- `disabled` blocks open and typing.
- A value without `#` is accepted. `rgb()` is rejected.

## Related components

- **N8nColorPicker** — Element Plus wrapper. Stays until call sites move to `N8nColorPicker2`.
- **N8nInput** — Both hex fields.
- **N8nPopover** — Panel.
- **IconColorPicker** — Fixed icon palette. A different component.

## Implementation TODO

- [ ] Add `color.ts` for shorthand hex, alpha, and HSV. Reuse `hexToRgb` and `rgbToHex` for 6-digit RGB.
- [ ] Add `N8nColorPicker2` with controlled and uncontrolled color and popover state.
- [ ] Bind both hex fields to the committed value. Update that value during a drag.
- [ ] Add the saturation area, hue slider, optional opacity slider, and swatches.
- [ ] Add locale strings.
- [ ] Add stories under `Experimental/ColorPicker`.
- [ ] Add unit tests listed above.
- [ ] Export `N8nColorPicker2` from the package entry.
- [ ] Migrate `N8nColorPicker` and the `ParameterInput` color field in a later PR.
