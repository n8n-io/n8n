# Component specification

Allows users to search and choose one or more options from a list. All comboboxes filter as the user types and open the dropdown on input focus. Supports single and multiple selection, grouped lists (groups and separators), and is suited to larger datasets where a plain Select is not enough.

Single selection shows the chosen label in the field. Focus selects that label. The next key replaces the label and starts a search. A second click places the caret so the label can be edited. Focus leaves any other text in the field, including a search query kept when resetSearchTermOnBlur is false. Multiple selection keeps the search field empty. Tags show the chosen values.

- **Component Name:** N8nCombobox
- **Figma Component:** [ComboBox](https://www.figma.com/design/8zib7Trf2D2CHYXrEGPHkg/n8n-Design-System-V3?node-id=2631-7139&m=dev)
- **Reka UI Component:** [Combobox](https://reka-ui.com/docs/components/combobox)

## Component structure

```
Combobox (N8nCombobox)
├── ComboboxAnchor (trigger chrome)
│   ├── Single: leading icon + ComboboxInput + clear + chevron
│   │   └── `loading`: N8nSpinner replaces the clear button and the chevron
│   └── Multiple: N8nTagsInput2 (embedded) + clear + chevron
│       ├── #input slot: ComboboxInput as-child → TagsInputInput
│       └── #trailing slot: N8nSpinner while `loading` (clear + chevron hide)
└── ComboboxContent (portaled dropdown, role="listbox", max-height 500px by default)
    └── ComboboxViewport (scrollable list area)
        ├── ComboboxEmpty
        └── ComboboxGroup (one per `type: 'group'`, or batched top-level options)
            ├── ComboboxLabel (optional section heading)
            └── N8nComboboxItem (reka-ui ComboboxItem + default row: icon, label, check)
```

There are no header/footer slots. Reka applies `role="listbox"` to `ComboboxContent`, so non-option content (buttons, links, freeform markup) would break the ARIA listbox pattern. For section headings use `type: 'group'` with an optional `label`; for actionable chrome (e.g. “Create new…”) add a selectable option — see [Header and footer actions](#header-and-footer-actions).

When `multiple` is true, selected values render via embedded `N8nTagsInput2` (shared chip/layout styles; Combobox keeps the field chrome). Freeform tag creation is disabled — values are only added from the dropdown.

Use `type: 'group'` for sections. The `label` is optional. Each group maps to its own reka `ComboboxGroup`, so heading DOM `id`s stay unique and `aria-labelledby` points at the correct label. Top-level options (outside any group) are batched into an unlabeled group. Dividers are CSS between consecutive *visible* groups (`:not([hidden]) ~ :not([hidden])`), so they disappear when Reka hides a group that has no filter matches. `{ type: 'separator' }` is only a split marker for unlabeled options — it is not rendered as a DOM node (Reka would not filter a separator element).

## Public API Definition

**Props**

- `id?: string` — Applied to the combobox input. Falls back to a generated id when omitted so the field always has an `id` for label association and browser a11y checks
- `name?: string` — Form field name passed to reka-ui root
- `placeholder?: string` — Shown in the input when no value is selected | `default: t('combobox.placeholder')`
- `emptyText?: string` — Shown when filtering returns no matches | `default: t('combobox.emptyText')`
- `maxlength?: number` — Maximum number of characters allowed in the search input
- `autoFocus?: boolean` — Focus the input on mount
- `items?: ComboboxItem[]` — Array of options to render (see [Item shapes](#item-shapes) below). If `modelValue` is set before items resolve, the input shows the raw value until a matching item is available, then updates to that item's `label`. There is no skeleton list. Set `loading` to show a spinner in the field while a parent replaces `items`.
- `defaultValue?: ComboboxValue | ComboboxValue[]` — Initial value when uncontrolled. Seeds the selection used for tags, the clear button, leading icon, and `data-empty` (same as a controlled `modelValue`).
- `modelValue?: ComboboxValue | ComboboxValue[]` — Controlled value. Bind with `v-model`
- `multiple?: boolean` — Allow selecting multiple options. Selected values render as removable tags via embedded `N8nTagsInput2` (search input stays empty; filtering still works while typing). Set `--tags-input--max-height` on a parent to cap the field. The tags scroll inside that height.
- `open?: boolean` — Controlled open state. Bind with `v-model:open`
- `defaultOpen?: boolean` — Initial open state when uncontrolled
- `disabled?: boolean` — Disable interaction
- `required?: boolean` — Mark the field as required (reka-ui root)
- `icon?: IconOrEmoji` — Leading visual in the trigger when no selected item icon is available. An object is an icon or an emoji.
- `itemOverflow?: 'wrap' | 'truncate'` — How a menu item label fits when it is wider than the menu. `truncate` keeps the label on one line and ends it with an ellipsis. `wrap` breaks the label onto more than one line. Default: `truncate`. The closed field stays on one line. `N8nComboboxItem` accepts the same prop when the `item` slot replaces the default row.
- `menuWidth?: 'trigger' | 'content'` — How the menu width is chosen. `trigger` matches the input width. `content` sizes the menu to its item labels and keeps it at least `--spacing--4xl` wide. Default: `trigger`. The content width tokens override either value.
- `resetSearchTermOnBlur?: boolean` — Reset search text on blur | reka default: `true`
- `resetSearchTermOnSelect?: boolean` — Reset search text on select | reka default: `true`
- `openOnClick?: boolean` — Open dropdown when input is clicked | reka default: `false`
- `highlightOnHover?: boolean` — Highlight items on hover (reka-ui root)
- `clearable?: boolean` — When `true`, shows a clear button (×) when a value is selected. Hidden when disabled, empty, or `loading`. Default: `false`
- `loading?: boolean` — Show `N8nSpinner` (dots, medium) in place of the clear button and the popup button. In multiple mode the spinner stays at the end of the tags field while the tags scroll. The anchor sets `aria-busy`. The spinner's accessible name is "Searching". Set this while replacing `items` from a remote search. Default: `false`
- `teleported?: boolean` — Whether to teleport the dropdown to body. Default: `true`
- `portalTarget?: string | HTMLElement` — Portal target element (e.g. pop-out window's `document.body`). When set, portals content to the specified element.

**Content tokens**

Set a token on the dropdown content, or on an ancestor of the menu, to override `menuWidth`. When a token is unset, the menu uses `menuWidth`.

- `--n8n-combobox--content-width` Width of the menu. | `trigger`: the input width. `content`: `max-content`
- `--n8n-combobox--content-min-width` Minimum width of the menu. | `trigger`: the smaller of the width token (or the input width) and the max-width token (or the input width). `content`: `--spacing--4xl`
- `--n8n-combobox--content-max-width` Maximum width of the menu. | `trigger`: the input width. `content`: `none`

**UI Props**

- `size?`: `'mini' | 'small' | 'medium' | 'large' | 'xlarge'` | `default: 'large'` — Applies to the trigger/input only. Dropdown items use a fixed size aligned with `DropdownMenu`.
- `side?`: `'top' | 'right' | 'bottom' | 'left'` | `default: 'bottom'`
- `sideOffset?`: `number` | `default: 4`
- `align?`: `'start' | 'center' | 'end'` | `default: 'start'`
- `contentClass?`: `string` — Additional class(es) on the portaled dropdown content

The dropdown content defaults to a max height of **500px** with vertical scrolling on the viewport. Override by setting the CSS variable on a custom class:

```css
.my-combobox-content {
  --combobox-content--max-height: 300px;
}
```

**Events**

- `update:modelValue(value: ComboboxValue | ComboboxValue[])` — For single selection, clearing emits `undefined`. For multiple selection, clearing emits `[]`.
- `update:open(value: boolean)`
- `update:searchTerm(value: string)` — Text in the input. Fires as the user types and when a selection resets that text. Replace `items` from this event for a remote search.
- `escape()` — Escape was pressed in the combobox input
- `highlight(payload: { ref: HTMLElement; value: ComboboxValue } | undefined)` — reka-ui root

**Exposed**

- `anchorRef` — Ref to the `ComboboxAnchor` element
- `focusOnInput()` — Focus the combobox input

**Attributes**

- `aria-*` fallthrough attributes are forwarded to the combobox input. The placeholder is never used as an accessible name — associate a `<label>` via the input `id` (generated when omitted, or pass an explicit `id`), or pass `aria-label` / `aria-labelledby`.
- Other non-prop attributes (e.g. `data-test-id`) fall through to `ComboboxAnchor`, not the root.

**Slots**

- `item`: `{ item: ComboboxOptionBase }` — Custom item rendering (replaces default `N8nComboboxItem`). Prefer `#item-leading` / `#item-label` / `#item-trailing` for content customization. If you use `#item`, you must re-render `N8nComboboxItem` (or an equivalent Reka `ComboboxItem`) yourself — otherwise the option loses selection, highlighting, filtering, and accessibility semantics.
- `item-leading`: `{ item: ComboboxOptionBase; ui: { class: string } }` — Pass-through to `N8nComboboxItem`
- `item-label`: `{ item: ComboboxOptionBase }` — Pass-through to `N8nComboboxItem`
- `item-trailing`: `{ item: ComboboxOptionBase; ui: { class: string } }` — Pass-through to `N8nComboboxItem`
- `label`: `{ item: ComboboxGroupItem }` — Section heading for `type: 'group'` entries that have a `label`

### Item shapes

Selectable items must include a non-empty `label` and `value`. Map source data at the call site; the component does not support `valueKey` / `labelKey` or primitive string items. In development, missing/empty `value` or `label` are skipped with a console warning; in production builds they are dropped silently.

```typescript
type ComboboxValue = string;

type ComboboxOptionBase<TValue extends ComboboxValue = ComboboxValue> = {
  type?: 'item';
  value: TValue; // required — must not be ''
  label: string; // required
  icon?: IconOrEmoji;
  disabled?: boolean;
  /** Filter text when it should differ from `label` (e.g. slot-rendered label). Defaults to `label`. */
  textValue?: string;
  /** Extra strings matched during filtering (e.g. synonyms). Checked alongside `textValue` / `label`. */
  keywords?: string[];
  /** Keep this item in the menu while the search filters the other items. Default: `false`. */
  alwaysVisible?: boolean;
  /** Call `event.preventDefault()` to run an action without updating the selection. */
  onSelect?: (event: Event) => void;
};

type ComboboxItem =
  | ComboboxOptionBase
  | { type: 'group'; label?: string; items: ComboboxOptionBase[] }
  | { type: 'separator' };
```

Consumers that need extra fields can extend the base type:

```typescript
interface CustomOption extends ComboboxOptionBase<string> {
  description: string;
}
```

- **Object items** (e.g. `{ label: 'Option 1', value: 'option1' }`) — `modelValue` stores `value`; the input displays `label`. Missing/empty `value` or `label` are skipped (with a console warning in development) — empty string values are never passed to reka (they would kill the dropdown).
- **Groups** — `{ type: 'group', label?: 'Fruits', items: [...] }` — optional section heading plus nested options. Label may be omitted for an unlabeled group. Consecutive visible groups always get a decorative divider.
- **Separators** — `{ type: 'separator' }` — splits unlabeled top-level options into sibling groups (so they get a divider). Not a DOM node; two explicit `type: 'group'` entries already divide.

Object items may also include an `icon` property (`{ type: 'icon', value, color? }` or `{ type: 'emoji', value }`). When no custom `#item-leading` slot is provided, that visual is rendered automatically. The same `#item-leading` slot (or default visual) is also used for the selected value in the trigger.

### Template usage examples

**Object items**

```vue
<script setup lang="ts">
import { ref } from 'vue';
import { N8nCombobox } from '@n8n/design-system';

const items = ref([
  { label: 'Backlog', value: 'backlog' },
  { label: 'Todo', value: 'todo' },
  { label: 'In Progress', value: 'in_progress' },
  { label: 'Done', value: 'done' },
]);
const value = ref('backlog');
</script>

<template>
  <N8nCombobox v-model="value" :items="items" placeholder="Search status..." />
</template>
```

**Object items with icons**

```vue
<script setup lang="ts">
import { ref } from 'vue';
import { N8nCombobox, N8nIcon } from '@n8n/design-system';

const items = ref([
  { value: 'light', label: 'Light', icon: { type: 'icon' as const, value: 'wrench' } },
  { value: 'dark', label: 'Dark', icon: { type: 'icon' as const, value: 'filled-square' } },
]);
const value = ref('light');
</script>

<template>
  <N8nCombobox v-model="value" :items="items">
    <template #item-leading="{ item, ui }">
      <N8nIcon v-if="item.icon?.type === 'icon'" :icon="item.icon.value" color="primary" v-bind="ui" />
    </template>
  </N8nCombobox>
</template>
```

**Using N8nComboboxItem for full control**

`#item` replaces the default item renderer entirely (same escape hatch as `N8nSelect2` / `N8nDropdownMenu`). Re-render `N8nComboboxItem` so the option keeps Reka semantics — use this when you need to compose around the item (e.g. wrap it in a popover), not for ordinary content customization.

```vue
<script setup lang="ts">
import { ref } from 'vue';
import { N8nCombobox, N8nComboboxItem, N8nBadge } from '@n8n/design-system';

const items = ref([
  { label: 'Option 1', value: 'option1' },
  { label: 'Option 2', value: 'option2' },
]);
const value = ref<string | undefined>();
</script>

<template>
  <N8nCombobox v-model="value" :items="items">
    <template #item="{ item }">
      <N8nComboboxItem v-bind="item">
        <template #item-trailing="{ ui }">
          <N8nBadge :class="ui.class">Custom</N8nBadge>
        </template>
      </N8nComboboxItem>
    </template>
  </N8nCombobox>
</template>
```

**Grouped list with groups and separators**

```vue
<script setup lang="ts">
import { ref } from 'vue';
import { N8nCombobox } from '@n8n/design-system';

const items = ref([
  {
    type: 'group',
    label: 'Fruits',
    items: [
      { label: 'Apple', value: 'apple' },
      { label: 'Banana', value: 'banana' },
    ],
  },
  { type: 'separator' },
  {
    type: 'group',
    label: 'Vegetables',
    items: [{ label: 'Carrot', value: 'carrot' }],
  },
]);
const value = ref<string | undefined>();
</script>

<template>
  <N8nCombobox v-model="value" :items="items" placeholder="Select a food..." />
</template>
```

**Header and footer actions**

Do not place buttons or other freeform interactive controls in the popup — they sit inside `role="listbox"` and break the ARIA pattern. Model actions as selectable options instead: use `type: 'group'` for labeled sections, `{ type: 'separator' }` (or a second group) to visually pin an action, and `onSelect` with `event.preventDefault()` so the action does not become the field value. Set `alwaysVisible: true` on an action item so it stays in the menu while the search filters the other items.

```vue
<script setup lang="ts">
import { computed, ref } from 'vue';
import { N8nCombobox } from '@n8n/design-system';

const options = [
  { label: 'Apple', value: 'apple' },
  { label: 'Banana', value: 'banana' },
  { label: 'Orange', value: 'orange' },
];

const open = ref(false);
const createOpen = ref(false);
const value = ref<string | undefined>();

const items = computed(() => [
  {
    type: 'group' as const,
    label: 'Fruits',
    items: options,
  },
  { type: 'separator' as const },
  {
    label: 'Create new fruit',
    value: '__create__',
    icon: { type: 'icon' as const, value: 'plus' },
    onSelect: (event: Event) => {
      event.preventDefault();
      open.value = false;
      createOpen.value = true;
    },
  },
]);
</script>

<template>
  <N8nCombobox
    v-model="value"
    v-model:open="open"
    :items="items"
    placeholder="Select a fruit..."
  />
</template>
```

**Controlled value and open state**

```vue
<script setup lang="ts">
import { ref } from 'vue';
import { N8nCombobox } from '@n8n/design-system';

const items = [
  { label: 'Workflows', value: 'workflows' },
  { label: 'Credentials', value: 'credentials' },
];
const value = ref<string | undefined>('workflows');
const open = ref(false);
</script>

<template>
  <N8nCombobox
    v-model="value"
    v-model:open="open"
    :items="items"
    placeholder="Search..."
  />
</template>
```

**Clearable selection**

```vue
<script setup lang="ts">
import { ref } from 'vue';
import { N8nCombobox } from '@n8n/design-system';

const items = [
  { label: 'Option 1', value: 'option1' },
  { label: 'Option 2', value: 'option2' },
  { label: 'Option 3', value: 'option3' },
];
const value = ref<string | undefined>('option1');
</script>

<template>
  <N8nCombobox
    v-model="value"
    :items="items"
    clearable
    placeholder="Search..."
  />
</template>
```

When the clear button is clicked, single selection emits `undefined`, multiple selection emits `[]`, and the input is refocused. Clearing the input text to search again does **not** clear the committed selection — abandon the search (Escape / blur) to restore the display via `resetSearchTermOnBlur`.

**Multiple selection (tags)**

```vue
<script setup lang="ts">
import { ref } from 'vue';
import { N8nCombobox } from '@n8n/design-system';

const items = [
  { label: 'Apple', value: 'apple' },
  { label: 'Banana', value: 'banana' },
  { label: 'Orange', value: 'orange' },
];
const value = ref<string[]>(['apple']);
</script>

<template>
  <N8nCombobox
    v-model="value"
    :items="items"
    multiple
    clearable
    placeholder="Select fruits..."
  />
</template>
```

**Custom dropdown max height**

```vue
<N8nCombobox
  :items="items"
  content-class="narrow-combobox"
/>
```

```css
.narrow-combobox {
  --combobox-content--max-height: 300px;
}
```

**Remote search**

Replace `items` when `update:searchTerm` fires. Keep each selected option in `items` so the field can show its label.

Set `loading` while the request runs. The spinner replaces the clear button and the popup button. Set `emptyText` to the message for an empty menu.

```vue
<N8nCombobox
  v-model="value"
  :items="items"
  :loading="loading"
  :empty-text="loading ? 'Searching…' : 'No results found.'"
  multiple
  clearable
  @update:search-term="onSearchTerm"
/>
```

## Related components

- **N8nSelect2** — Use for short static lists without search (fewer than ~10 items).
- **N8nComboboxItem** — Reka-ui combobox item with the default row layout (icon, label, check indicator). Used inside `N8nCombobox`.
