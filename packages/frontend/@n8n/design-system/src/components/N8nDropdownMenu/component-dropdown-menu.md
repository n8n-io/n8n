# Component specification

A flexible dropdown menu component that provides contextual actions and options. It powers `ActionDropdown` and offers a unified interface for dropdown menus across n8n.

It's built on Reka UI's `DropdownMenu` for accessibility and interaction patterns.

- **Component Name:** N8nDropdownMenu
- **Figma Component:** [Figma](https://www.figma.com/design/8zib7Trf2D2CHYXrEGPHkg/n8n-Design-System-V3?node-id=3032-32988&t=JYq4tGqgF2VFYTr7-03)
- **Reka UI Component:** [DropdownMenu](https://reka-ui.com/docs/components/dropdown-menu)

## Public API Definition

### Props

- `id?: string` Unique identifier for the dropdown
- `items: Array<DropdownMenuItem<T>>` Array of menu items to display
- `modelValue?: boolean` The controlled open state of the dropdown. Can be bind as `v-model`
- `defaultOpen?: boolean` The open state of the dropdown when initially rendered
- `placement?: 'top' | 'top-start' | 'top-end' | 'bottom' | 'bottom-start' | 'bottom-end' | 'left' | 'left-start' | 'left-end' | 'right' | 'right-start' | 'right-end'` Dropdown placement relative to trigger | `default: 'bottom'`
- `trigger?: 'click' | 'hover'` How the dropdown is triggered | `default: 'click'`
- `activatorIcon?: IconOrEmoji` Icon or emoji for the default trigger button | `default: { type: 'icon', value: 'ellipsis' }`
- `disabled?: boolean` When `true`, prevents the user from interacting with dropdown
- `teleported?: boolean` Whether to teleport the dropdown to body | `default: true`
- `reference?: DropdownMenuContentProps['reference']` Element or virtual element used to position the menu instead of its trigger
- `maxHeight?: string | number` Maximum height of the dropdown menu
- `loading?: boolean` Whether to show loading state
- `loadingItemCount?: number` Number of skeleton items to show when loading | `default: 3`
- `hasMore?: boolean` More items exist than the menu shows. The menu shows a loading row at the end of the list and emits `load-more` near the end | `default: false`
- `loadingMore?: boolean` A request for the next page is in progress. The menu does not emit `load-more` until it ends | `default: false`
- `extraPopperClass?: string` Additional CSS class for the dropdown popper


**Search-specific Props**
- `searchable?: boolean` Enable search functionality
- `searchMode?: 'internal' | 'external'` Select whether the menu or an external text control owns search focus | `default: 'internal'`
- `externalFocusTarget?: HTMLElement | null` Text control that owns focus in external search mode: an input, a textarea or a rich editor (`contenteditable`)
- `searchPlaceholder?: string` Search input placeholder
- `searchDebounce?: number` Debounce delay in ms | `default: 0`


**Events**

- `update:modelValue(open: boolean)` Emitted when dropdown open state changes
- `select(value: T)` Emitted when a menu item is selected
- `search(searchTerm: string, itemId?: T)` Emitted when search input changes (debounced). `itemId` is undefined for root-level search, or the item's ID for sub-menu search
- `submenu:toggle(itemId: T, open: boolean)` Emitted when a sub-menu opens or closes. Useful for lazy loading sub-menu content
- `load-more(itemId?: T)` Emitted when the end of a list that has more items comes near the visible area. `itemId` is undefined for the root list, or the item's ID for a sub-menu. It does not fire while `loadingMore` is true

**Exposed Methods**

- `open()` Programmatically opens the dropdown
- `close()` Programmatically closes the dropdown
- `highlightFirstItem()` Highlights the first enabled item in a searchable menu
- `handleExternalKeydown(event: KeyboardEvent): boolean` Handles menu keys from an external text control and returns whether the menu handled the key

**Slots**

- `trigger` Custom trigger element (replaces default button)
- `content` Complete custom dropdown content (replaces item list)
- `item` Custom item rendering (replaces default N8nDropdownMenuItem) `{ item: DropdownMenuItemProps<T> }`
- `item-leading` Pass-through to N8nDropdownMenuItem `{ item: DropdownMenuItemProps<T>, ui: { class: string } }`
- `item-trailing` Pass-through to N8nDropdownMenuItem `{ item: DropdownMenuItemProps<T>, ui: { class: string } }`
- `loading` Custom loading state
- `empty` Custom empty state when no items
- `footer` Static content after the item list, such as an info notice. Do not put actions in this slot. See [Actions after the list](#actions-after-the-list).

**Keyboard**

- Tab and Shift+Tab move focus between the search input and the controls in item slots, for example a button in `item-trailing`. Tab closes the menu when no control is left in that direction.
- Enter on a button in an item slot clicks that button. The menu does not handle the key itself.
- A click on a button in an item slot also reaches the item and selects it. This applies to a pointer click and to the click that Enter sends. Stop the click in the slot (`@click.stop`) when the button must not select the item.

**Types**

```typescript
type IconOrEmoji =
  | { type: 'icon'; value: IconName }
  | { type: 'emoji'; value: string };

type DropdownMenuItemProps<T = string> = {
  id: T;
  label: string;
  icon?: IconOrEmoji;
  disabled?: boolean;
  divided?: boolean; // Shows separator above item
  checked?: boolean; // Shows checkmark
  class?: string | Record<string, boolean> | Array<string>;
  // Sub-menu support
  children?: Array<DropdownMenuItemProps<T>>;
  loading?: boolean;
  loadingItemCount?: number;
  hasMore?: boolean; // More children exist; the sub-menu emits load-more with this item's ID
  loadingMore?: boolean; // A request for the next page of children is in progress
  searchable?: boolean;
  selectable?: boolean; // Lets a sub-menu parent label select the parent
  searchPlaceholder?: string;
}
```

### N8nDropdownMenuItem

A companion component for rendering individual dropdown items with full slot-based customization.

**Props**

- `id: T` Unique identifier for the item
- `label?: string` Display text for the item
- `icon?: IconOrEmoji` Icon or emoji displayed before the label
- `disabled?: boolean` Whether the item is disabled
- `divided?: boolean` Whether to show a separator above the item (from `ActionDropdownItem`)
- `checked?: boolean` Whether to show a checkmark indicator (from `ActionDropdownItem`)
- `class?: string` Additional CSS classes
- `children?: Array<DropdownMenuItemProps<T>>` Nested menu items (creates a sub-menu)
- `loading?: boolean` Whether to show loading state in sub-menu
- `loadingItemCount?: number` Number of skeleton items when loading | `default: 3`
- `hasMore?: boolean` More children exist than the sub-menu shows
- `loadingMore?: boolean` A request for the next page of children is in progress
- `searchable?: boolean` Enable search functionality for this item's children
- `selectable?: boolean` Allow the sub-menu parent label and Enter key to select the parent
- `searchPlaceholder?: string` Search input placeholder

**Events**

- `select(value: T)` Emitted when item or child is selected
- `search(searchTerm: string, itemId: T)` Emitted when sub-menu search changes
- `load-more(itemId: T)` Emitted when the end of a sub-menu that has more children comes near the visible area
- `update:subMenuOpen(open: boolean)` Emitted when sub-menu open state changes

**Slots**

- `item-leading` Content before the label (default: icon if provided) `{ item: DropdownMenuItemProps, ui: { class: string } }`
- `item-trailing` Content after the label (badges, shortcuts, etc.) `{ item: DropdownMenuItemProps, ui: { class: string } }`

### Examples

**Basic example with items**

```vue
<script setup lang="ts">
const dropdownItems = ref([
  { id: 'edit', label: 'Edit', icon: { type: 'icon', value: 'pen' } },
  { id: 'duplicate', label: 'Duplicate', icon: { type: 'icon', value: 'copy' } },
  { id: 'delete', label: 'Delete', icon: { type: 'icon', value: 'trash' }, divided: true }
])

const handleSelect = (action: string) => {
  console.log('Selected:', action)
}
</script>

<template>
  <N8nDropdownMenu
    :items="dropdownItems"
    @select="handleSelect"
  />
</template>
```

**With custom trigger**

```vue
<script setup lang="ts">
const isOpen = ref(false)
const items = ref([
  { id: 'profile', label: 'Profile', icon: { type: 'icon', value: 'user' } },
  { id: 'settings', label: 'Settings', icon: { type: 'icon', value: 'cog' } },
  { id: 'logout', label: 'Sign out', icon: { type: 'icon', value: 'sign-out' }, divided: true }
])
</script>

<template>
  <N8nDropdownMenu
    v-model="isOpen"
    :items="items"
    placement="bottom-end"
  >
    <template #trigger>
      <N8nButton variant="secondary" icon="user">
        Account
      </N8nButton>
    </template>
  </N8nDropdownMenu>
</template>
```

**With emoji activator**

```vue
<script setup lang="ts">
const items = ref([
  { id: 'option-1', label: 'Option 1' },
  { id: 'option-2', label: 'Option 2' }
])
</script>

<template>
  <N8nDropdownMenu
    :items="items"
    :activator-icon="{ type: 'emoji', value: '🎉' }"
    @select="handleSelect"
  />
</template>
```

**With badges and shortcuts using slots**

```vue
<script setup lang="ts">
const items = ref([
  { id: 'save', label: 'Save', icon: { type: 'icon', value: 'save' } },
  { id: 'share', label: 'Share', icon: { type: 'icon', value: 'share' } },
  { id: 'pro', label: 'Pro Feature', icon: { type: 'icon', value: 'star' }, disabled: true }
])

const handleUpgrade = () => {
  // Show upgrade modal
}
</script>

<template>
  <N8nDropdownMenu
    :items="items"
    :activator-icon="{ type: 'icon', value: 'ellipsis' }"
    @select="handleSelect"
  >
    <template #item-trailing="{ item, ui }">
      <N8nKeyboardShortcut
        v-if="item.id === 'save'"
        :keys="['S']"
        modifier="cmd"
        :class="ui.class"
      />
      <N8nBadge
        v-if="item.id === 'share'"
        theme="success"
        bold
        :class="ui.class"
      >
        New
      </N8nBadge>
      <N8nBadge
        v-if="item.id === 'pro'"
        theme="primary"
        :class="ui.class"
        @click.stop="handleUpgrade"
      >
        PRO
      </N8nBadge>
    </template>
  </N8nDropdownMenu>
</template>
```

**Sub-menu example**

```vue
<script setup lang="ts">
const items = ref([
  { id: 'file', label: 'File', icon: { type: 'icon', value: 'file' } },
  {
    id: 'export',
    label: 'Export as...',
    icon: { type: 'icon', value: 'download' },
    children: [
      { id: 'pdf', label: 'PDF' },
      { id: 'csv', label: 'CSV' },
      { id: 'json', label: 'JSON' }
    ]
  },
])
</script>

<template>
  <N8nDropdownMenu :items="items" @select="handleSelect" />
</template>
```

**Searchable sub-menu (async search)**

```vue
<script setup lang="ts">
const users = ref([])
const loading = ref(false)

const items = computed(() => [
  {
    id: 'select-user',
    label: 'Assign to...',
    searchable: true,
    searchPlaceholder: 'Search users...',
    loading: loading.value,
    children: users.value
  },
])

const handleSearch = async (term: string, itemId?: string) => {
  if (itemId === 'select-user') {
    loading.value = true
    users.value = await fetchUsers(term)
    loading.value = false
  }
}
</script>

<template>
  <N8nDropdownMenu
    :items="items"
    @select="handleSelect"
    @search="handleSearch"
  />
</template>
```

**Paged async search**

Set `hasMore` when the server has more results than the menu shows. Set it on the menu for the root list, or on an item for its sub-menu. The menu shows a loading row with a spinner after the current items. It emits `load-more` before the user scrolls to the end. Set `loadingMore` while the request runs, then append the next page to the items. The menu checks the end of the list again when the item count changes and `loadingMore` is false. If a request fails or adds no items, the user can retry by scrolling away from the end and back, or by reopening the menu. The current items stay visible while the next page loads. Use `loading` only for the first page of a search term, because it replaces the items with skeletons.

```vue
<script setup lang="ts">
const users = ref([])
const loading = ref(false)
const loadingMore = ref(false)
const hasMore = ref(false)
let term = ''
let request = 0

const items = computed(() => [
  {
    id: 'select-user',
    label: 'Assign to...',
    searchable: true,
    searchPlaceholder: 'Search users...',
    loading: loading.value,
    hasMore: hasMore.value,
    loadingMore: loadingMore.value,
    children: users.value
  },
])

const handleSearch = async (searchTerm: string) => {
  term = searchTerm
  const id = ++request
  loading.value = true
  loadingMore.value = false
  try {
    const page = await fetchUsers(term, { offset: 0 })
    if (id !== request) return
    users.value = page.items
    hasMore.value = page.hasMore
  } finally {
    if (id === request) loading.value = false
  }
}

const handleLoadMore = async (itemId?: string) => {
  if (itemId !== 'select-user' || loading.value) return
  const id = request
  loadingMore.value = true
  try {
    const page = await fetchUsers(term, { offset: users.value.length })
    if (id !== request) return
    users.value = [...users.value, ...page.items]
    hasMore.value = page.hasMore
  } finally {
    if (id === request) loadingMore.value = false
  }
}
</script>

<template>
  <N8nDropdownMenu
    :items="items"
    @select="handleSelect"
    @search="handleSearch"
    @load-more="handleLoadMore"
  />
</template>
```

**Search with an external text control**

Use external mode when a text control outside the menu owns the query. Pass each keydown event to `handleExternalKeydown()`. Invoke it before the text control's other keydown handlers, such as from an ancestor capture listener. The method handles ArrowUp, ArrowDown, Enter, Tab, Escape, ArrowRight, and ArrowLeft. It stops handled events from continuing through the propagation path. Tab keeps its browser default so focus can move. The method ignores modified editing keys and keys during input method editor (IME) composition.

```vue
<script setup lang="ts">
import type { DropdownMenuExposed, DropdownMenuItemProps } from '@n8n/design-system'
import { ref } from 'vue'

const dropdown = ref<DropdownMenuExposed>()
const textarea = ref<HTMLTextAreaElement>()
const isOpen = ref(false)
const items = ref<Array<DropdownMenuItemProps<string>>>([
  { id: 'workflow-1', label: 'Customer orders' },
  { id: 'workflow-2', label: 'Payment reminders' }
])

const handleKeydown = (event: KeyboardEvent) => {
  dropdown.value?.handleExternalKeydown(event)
}

const handleSelect = (itemId: string) => {
  console.log('Selected:', itemId)
}
</script>

<template>
  <textarea ref="textarea" @focus="isOpen = true" @keydown="handleKeydown" />
  <N8nDropdownMenu
    ref="dropdown"
    v-model="isOpen"
    :items="items"
    :external-focus-target="textarea"
    searchable
    search-mode="external"
    @select="handleSelect"
  />
</template>
```

**Actions after the list**

Put an action, such as "Create", "Load more" or "Retry", in `items` as the last item. Do not put it in the `#footer` slot. Use `#footer` for static content only.

Keyboard navigation does not reach the `#footer` slot. In a searchable menu, focus stays in the search input, and ArrowUp, ArrowDown and Enter move only through `items`. Tab closes the menu. An action in `items` gets keyboard access, a highlight and screen reader support.

- Add `divided: true` to show a separator above the action.
- Handle the action in the `select` event, by its `id`.
- Add `keepOpen: true` when the menu must stay open after the action, for example for "Load more".
- In a filtered menu, add the action after the filter. If you add it before, the filter can remove it.

The action scrolls with the list. It is not shown in the loading state, and the `empty` slot does not show while the action is in `items`.

```vue
<script setup lang="ts">
import { useDropdownSearch, type DropdownMenuItemProps } from '@n8n/design-system'
import { computed } from 'vue'

const CREATE_ID = 'create'

const agents = computed<Array<DropdownMenuItemProps<string>>>(() => [
  { id: 'support', label: 'Customer support' },
  { id: 'sales', label: 'Sales assistant' }
])

const { filteredItems, handleSearch } = useDropdownSearch(agents)

// Add the action after the filter, so that a search does not remove it.
const items = computed(() => [
  ...filteredItems.value,
  { id: CREATE_ID, label: 'New agent', icon: { type: 'icon', value: 'plus' }, divided: true }
])

const handleSelect = (id: string) => {
  if (id === CREATE_ID) createAgent()
  else openAgent(id)
}
</script>

<template>
  <N8nDropdownMenu :items="items" searchable @search="handleSearch" @select="handleSelect" />
</template>
```

**Loading state**

```vue
<script setup lang="ts">
const loading = ref(true)
const items = ref([])

onMounted(async () => {
  // Fetch items
  items.value = await fetchMenuItems()
  loading.value = false
})
</script>

<template>
  <N8nDropdownMenu
    :items="items"
    :loading="loading"
    :loading-item-count="5"
  />
</template>
```

**Lazy loading sub-menu items**

```vue
<script setup lang="ts">
const recentFilesLoading = ref(true)
const recentFiles = ref([])

const items = computed(() => [
  { id: 'new', label: 'New File', icon: { type: 'icon', value: 'plus' } },
  {
    id: 'recent',
    label: 'Recent Files',
    icon: { type: 'icon', value: 'clock' },
    loading: recentFilesLoading.value,
    loadingItemCount: 4,
    children: recentFiles.value
  },
  { id: 'settings', label: 'Settings', icon: { type: 'icon', value: 'cog' } }
])

const handleSubmenuToggle = async (itemId: string, open: boolean) => {
  // Only fetch when sub-menu opens and data hasn't been loaded
  if (itemId === 'recent' && open && recentFilesLoading.value) {
    recentFiles.value = await fetchRecentFiles()
    recentFilesLoading.value = false
  }
}

// Reset on dropdown close to show loading again next time
const handleOpenChange = (open: boolean) => {
  if (!open) {
    recentFilesLoading.value = true
    recentFiles.value = []
  }
}
</script>

<template>
  <N8nDropdownMenu
    :items="items"
    @select="handleSelect"
    @update:model-value="handleOpenChange"
    @submenu:toggle="handleSubmenuToggle"
  />
</template>
```

**Using N8nDropdownMenuItem for full control**

```vue
<script setup lang="ts">
const items = ref([
  { id: 'option-1', label: 'Option 1' },
  { id: 'option-2', label: 'Option 2' }
])
</script>

<template>
  <N8nDropdownMenu :items="items" @select="handleSelect">
    <template #item="{ item }">
      <N8nDropdownMenuItem v-bind="item">
        <template #item-leading="{ ui }">
          <MyCustomIcon :class="ui.class" />
        </template>
        <template #item-trailing="{ ui }">
          <N8nBadge :class="ui.class">Custom</N8nBadge>
        </template>
      </N8nDropdownMenuItem>
    </template>
  </N8nDropdownMenu>
</template>
```

## Migration Guide

### From ActionDropdown

```vue
<!-- Before -->
<N8nActionDropdown
  :items="items"
  placement="bottom-start"
  :activator-icon="icon"
  @select="onSelect"
  @badge-click="onBadgeClick"
/>

<!-- After -->
<N8nDropdownMenu
  :items="items"
  placement="bottom-start"
  :activator-icon="{ type: 'icon', value: icon }"
  @select="onSelect"
>
  <!-- Badge functionality now handled via slots -->
  <template #item-trailing="{ item, ui }">
    <N8nBadge
      v-if="item.badge"
      :class="ui.class"
      @click.stop="onBadgeClick(item.id)"
    >
      {{ item.badge }}
    </N8nBadge>
  </template>
</N8nDropdownMenu>
```

## Implementation Notes

- The new `update:modelValue` replaces both `visible-change` and `visibleChange` events
- Search is opt-in via `searchable` prop. Both root-level and sub-menu search are supported
- Search filtering is not built-in - use the `search` event to filter items externally (e.g., for async search)
- Paging is not built-in - use `hasMore`, `loadingMore` and the `load-more` event to append pages. A new search term replaces the items and resets paging
- External search mode does not render a search input or emit search text. The consumer updates `items` from its text control.
- External search mode uses non-modal menu content so the external text control can keep focus.
- Set `reference` when the menu must be positioned against a different element than its trigger.
- A selectable sub-menu parent uses Enter or a label click for selection. Use ArrowRight or the chevron to open its children. In external search mode, a keyboard open highlights the first child; a pointer open leaves the highlight where it is.
- The `icon` prop now accepts `IconOrEmoji` type: `{ type: 'icon', value: 'pen' }` or `{ type: 'emoji', value: '🎉' }`
- Keyboard navigation in searchable menus uses virtual highlighting (focus stays in search input)
- Non-searchable menus use Reka UI's built-in roving focus for keyboard navigation
