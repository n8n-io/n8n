# Item (N8nItem)

A row that shows an optional leading visual, a title and description, and optional trailing actions. `N8nItemGroup` stacks items in a bordered surface with dividers.

- **Component names:** N8nItem, N8nItemGroup
- **Linear:** [DS-826](https://linear.app/n8n/issue/DS-826/add-n8nitem-primitive-and-rebuild-n8nsettingsrow-on-it)

## Why?

`N8nSettingsRow` is the only row component in the design system. Code outside settings uses it for its appearance. This couples that code to settings behaviour and to settings sizing. `N8nItem` holds the generic layout, text and interaction rules. `N8nSettingsRow` composes `N8nItem` and adds only the settings rules: the disclosure region, the visual tile and the settings size. The public API of `N8nSettingsRow` does not change.

A DescriptionList is not the base. Most rows hold a control (switch, select, button), not a name/value pair.

`N8nItem` uses props and named slots, not exported parts. The slots keep the order of the media, the content and the actions the same in every row. The caller imports 2 components, not 7.

## Interface

The interfaces live in `Item.types.ts`, because `N8nSettingsRow` imports them.

```typescript
/** Props for the container that stacks items and draws the dividers between them. */
interface ItemGroupProps {
  /**
   * Element of the group. Use `ul` for a list of records. Each `N8nItem` in a `ul` group renders as `li`.
   * @default 'div'
   */
  as?: 'div' | 'ul';
  /**
   * Draws a divider between adjacent items. The group owns the dividers, not the items.
   * @default 'between'
   */
  divider?: 'between' | 'none';
  /**
   * Surface of the group. Use `plain` for items in a container that already draws a surface.
   * @default 'card'
   */
  variant?: 'card' | 'plain';
}

/** Slots of the item group. */
interface ItemGroupSlots {
  /** `N8nItem` children, or any row content. */
  default: () => unknown;
}

/** Props for one row: a visual, a title and description, and actions. */
interface ItemProps {
  /** Plain-text title. The `title` slot replaces it. */
  title?: string;
  /** Plain-text description. The `description` slot replaces it. */
  description?: string;
  /**
   * Maximum visible lines of the description. Text that is longer gets an ellipsis and a tooltip.
   * @default 2
   */
  descriptionLines?: 1 | 2 | 3;
  /**
   * Places the actions beside the content (`horizontal`) or below it at full width (`vertical`).
   * `auto` is horizontal, and stacks the actions below the content when the item is narrower
   * than 34.5rem.
   * @default 'horizontal'
   */
  orientation?: 'horizontal' | 'vertical' | 'auto';
  /**
   * Sets the min-height and the vertical padding. `medium` matches the height of the current settings row.
   * @default 'medium'
   */
  size?: 'small' | 'medium';
  /**
   * `hover` hides the actions until the item is hovered or contains focus. Use it for secondary actions.
   * @default 'always'
   */
  actionsVisibility?: 'always' | 'hover';
}

/** Slots of one row. Each slot renders only when the caller fills it. */
interface ItemSlots {
  /** Leading visual, for example an icon, an avatar or a logo. The caller supplies any frame. */
  media?: () => unknown;
  /**
   * Custom title markup. Replaces the `title` prop and its default text style, so the caller
   * sets the type style. The item keeps the one-line ellipsis.
   * A link or a button in this slot makes the whole item interactive.
   */
  title?: () => unknown;
  /**
   * Custom description markup. Replaces the `description` prop and its default text style, so
   * the caller sets the type style. The item keeps the line clamp and the tooltip.
   */
  description?: () => unknown;
  /**
   * Fully custom content between the media and the actions. Replaces the title and the
   * description, with their slots and props. The item adds no ellipsis, no line clamp and no
   * stretched target, so links and buttons here stay ordinary controls.
   */
  content?: () => unknown;
  /** Trailing controls, for example a switch, a select, buttons or a chevron. */
  actions?: () => unknown;
  /**
   * Fully custom row content. When filled, the item renders it in place of
   * the media, the title, the description and the actions.
   */
  default?: () => unknown;
}
```

### Public CSS variables

The actions-width variables apply in the horizontal orientation, and in the `auto` orientation while the item is 34.5rem or wider. In the vertical orientation, the actions are always full width.

| Variable | Default | Use |
|---|---|---|
| `--n8n-item--spacing-block` | `var(--spacing--xs)`, or `var(--spacing--2xs)` when `size` is `small` | Block padding of the content. A container that has its own gap can set it to that gap, so the space around a divider matches the space between other blocks. |
| `--n8n-item--content-opacity` | `1` | Opacity of the content (the title and the description, or the `content` slot). The media and the actions keep full opacity. Use it to dim the labels of a row while its controls stay readable. |
| `--n8n-item--spacing-inline` | `var(--spacing--sm)` | Inline padding of the item, and the gap between the media, the content and the actions in the horizontal orientation. |
| `--n8n-item--actions-width` | `auto` | Width of the actions. `auto` sizes them to their content. Set a length, for example `50%`, to make the actions fill that width. When `actionFill` is `true`, `N8nSettingsRow` sets it to `40%`. The `actionMaxWidth` cap still applies. 40% leaves room for a one-line description next to an input. |
| `--n8n-item--actions-max-width` | `50%` | Caps the width of the actions. `N8nSettingsRow` maps its `actionMaxWidth` prop to it. |

```scss
.actions {
  flex: 0 0 var(--n8n-item--actions-width, auto);
  max-width: var(--n8n-item--actions-max-width, 50%);
}
```

The width is a CSS variable, not a prop, so a caller can change it in a media query.

## Structure

```plaintext
N8nItemGroup                <div | ul>  border, radius, surface (variant card), dividers
└── N8nItem                 <div | li data-item>  orientation, size
    ├── #media              <div>  leading visual
    ├── content             <div>  text-wrap: balance
    │   ├── #content            replaces the title and description wrappers when filled
    │   ├── title wrapper          <div>  one line, ellipsis
    │   │   └── #title, or <N8nText> with the title prop
    │   │       └── a link or button here is stretched over the whole item
    │   └── description wrapper    <div>  line clamp, N8nTooltip when clamped
    │       └── #description, or <N8nText> with the description prop
    ├── #actions            <div>  trailing controls
    └── #default            replaces everything above when filled

N8nSettingsRow (unchanged props/slots/emits)
└── N8nItem size="medium"
    ├── #visual   → #media, wrapped in the settings tile
    ├── #info     → #content (or title/description props)
    ├── #action   → #actions
    ├── layout="custom" → #default
    ├── N8nSettingsRowButton (disclosure trigger)
    └── #expanded → Reka Collapsible region
```

`N8nItemGroup` owns every divider between its direct children, including settings rows. An item with `data-divider="none"` has no divider below it; `N8nSettingsRow` sets this for `showDivider=false`. An item with `data-hoverable` hides the dividers on its edges on hover, like an interactive item. `N8nSettingsRow` draws its own divider only outside a group that draws dividers, for example a single row in a dialog or a row in an expanded region.

`N8nItemGroup` shares its `as` value and whether it draws dividers with its items through `provide`/`inject`. The context key lives in `ItemGroup.context.ts`. It is not exported from the package. `N8nItem` injects it with a `null` default, so an item works without a group.

`N8nItem` binds the `N8nText` style of the title and the description from fixed props objects. A comment tells why each value stays fixed.

| Text | `N8nText` props | Result |
|---|---|---|
| Title | `bold`, `step="sm"`, `color="text-dark"` | 14px, bold, dark |
| Description | `step="sm"`, `color="text-light"` | 14px, regular, light |

Both texts use `step="sm"`, so the title and the description have the same font size. Use `step`, not the legacy `size` prop. `N8nSettingsRow` and `N8nSettingsEnableRow` use the same sizes. The content area sets `text-wrap: balance`, so wrapped lines have similar lengths. The title and the description sit directly on top of each other, with no gap. The `title` and `description` slots replace the `N8nText`, not only its text. Custom markup can then use its own type style, and block content stays valid HTML. The wrappers keep the ellipsis, the line clamp and the stretched target.

### Files

```plaintext
N8nItem/
├── component-item.md
├── index.ts               → exports N8nItem and N8nItemGroup
├── Item.types.ts          → ItemProps, ItemSlots, ItemGroupProps, ItemGroupSlots
├── ItemGroup.context.ts   → group context key (not exported from the package)
├── Item.vue
├── ItemGroup.vue
├── Item.stories.ts        → title: Core/Item
└── Item.test.ts
```

## Behaviour

- It should render the media, the content and the actions in one row when `orientation` is `horizontal`.
- It should render the `title` prop as 14px (`step="sm"`), bold, dark text.
- It should render the `description` prop as 14px (`step="sm"`), regular, light text.
- It shouldn't apply the default text style to content in the `title` or `description` slot.
- When `orientation` is `vertical`, it should render the actions below the content at full width.
- When `orientation` is `auto` and the item is 34.5rem or wider, it should render the horizontal layout.
- When `orientation` is `auto` and the item is narrower than 34.5rem, it should keep the media beside the content and render the actions below them at full width, with the controls at the start.
- It shouldn't render the media, title, description or actions wrapper when that slot or prop is empty.
- When the `title` slot is filled, it should render the slot and ignore the `title` prop.
- When the `description` slot is filled, it should render the slot and ignore the `description` prop.
- When the `content` slot is filled, it should render it in place of the title and the description, and keep the media and the actions.
- It shouldn't treat a link or a button in the `content` slot as the item target.
- When the `default` slot is filled, it should render only that slot inside the item.
- When an `N8nItem` is inside an `N8nItemGroup` with `as="ul"`, it should render as `li`.
- When `divider` is `between`, it should draw a full-width divider between adjacent items and none after the last item. The divider is not inset, unlike the current `N8nSettingsRowGroup`.
- It shouldn't use `data-test-id` attributes as styling hooks for dividers.
- When an item is hovered or contains focus, it should hide the dividers on both edges of that item.
- When the `title` slot holds a link or a button, a click anywhere on the item should activate that control.
- When the user clicks a control in the `actions` slot of an interactive item, it shouldn't activate the title control.
- When an item is interactive, it should show the hover and active backgrounds and a focus ring on the item.
- It shouldn't add `role="button"`, a `tabindex` or key handlers to the item element.
- When the description is longer than `descriptionLines`, it should clamp it with an ellipsis and show the full text in a tooltip.
- It shouldn't show the description tooltip when the text fits.
- When `actionsVisibility` is `hover`, it should hide the actions until the item is hovered or contains keyboard focus.
- It should size the actions to their content when the caller does not set `--n8n-item--actions-width`.
- When the caller sets `--n8n-item--actions-width`, it should give the actions that width, up to `--n8n-item--actions-max-width`.
- When `orientation` is `vertical`, it should ignore `--n8n-item--actions-width` and `--n8n-item--actions-max-width`.
- `N8nSettingsRow` should keep its current props, slots, events and test ids.

### Usage

#### Settings row (internal to N8nSettingsRow)

Settings pages keep using `N8nSettingsRow`. They do not use `N8nItem` directly.

```vue
<N8nSettingsRowGroup>
  <N8nSettingsRow :title="title" :description="description">
    <template #action><N8nSwitch v-model="enabled" :aria-label="title" /></template>
  </N8nSettingsRow>
</N8nSettingsRowGroup>
```

#### List of records in a modal

Use a list group for a list of records, for example the unpublished workflows reminder.

```vue
<N8nItemGroup as="ul">
  <N8nItem
    v-for="workflow in workflows"
    :key="workflow.id"
    :title="workflow.name"
    :description="workflow.statusLabel"
  >
    <template #media><N8nIcon :icon="statusIcon[workflow.status]" size="large" /></template>
    <template #actions>
      <N8nButton variant="outline" :label="openLabel" @click="open(workflow)" />
    </template>
  </N8nItem>
</N8nItemGroup>
```

#### Navigable item

The title is a real link. A click anywhere on the item follows it. Middle-click and the context menu work.

```vue
<N8nItem :description="description">
  <template #title>
    <N8nRoute :to="workflowsRoute">
      <N8nText bold step="sm" color="text-dark">{{ title }}</N8nText>
    </N8nRoute>
  </template>
  <template #actions><N8nSettingsRowConfigure :value="count" /></template>
</N8nItem>
```

#### Wide control beside the text

Set the width of the actions with a CSS variable, for example for a select.

```vue
<N8nItem :title="title" :description="description" :class="$style.item">
  <template #actions><N8nSelect2 v-model="value" :items="items" /></template>
</N8nItem>
```

```scss
.item {
  --n8n-item--actions-width: 50%;
}
```

#### Vertical step with a wide control

Use the vertical orientation for a labelled step that holds a code block or a copy field.

```vue
<N8nItem
  orientation="vertical"
  :title="installTitle"
  :description="installDescription"
  :description-lines="3"
>
  <template #actions><N8nCodeBlock :code="snippet" /></template>
</N8nItem>
```

## Notes

- **Name:** `N8nItem` follows shadcn `Item`. `N8nListItem` is more explicit, but a group is not always a list. Decide before implementation.
- **Interactive items:** the item uses the stretched-target pattern. CSS stretches the first link or button in the `title` slot over the item. This replaces the current `div role="button"` and `isFromNestedInteractive()` in `N8nSettingsRow`. It removes nested interactive elements and custom key handling. `N8nSettingsRow clickable` can keep its current behaviour until its consumers move. Decide whether to move them in this ticket or later.
- **Labelling controls:** the current row does not connect the title or description to the control (`for`, `aria-labelledby`, `aria-describedby`). Consider an optional `controlId` on `N8nItem`, or use v2 `N8nFormField orientation="horizontal"` for rows that hold a single form control.
- **Media frame:** `N8nItem` draws no frame around the media. `N8nSettingsRow` keeps the bordered tile for its `#visual` slot. Add a frame option only when a second caller needs one.
- **Disclosure:** keep it in `N8nSettingsRow`. Use Reka `Collapsible` and `N8nAnimatedCollapsibleContent` in place of the custom grid animation and the local `expanded` toggle.
- **Ellipsis:** use the `utils.utils-ellipsis` mixin for the title. Do not write `text-overflow` by hand.
- **i18n:** `N8nItem` has no text of its own. The defaults `View more`, `Show less` and `Toggle ${title}` in `N8nSettingsRow` are hard-coded English. Move them to `src/locale/lang/en.ts`.
- **N8nSettingsEnableRow:** rebuild it on `N8nSettingsRow` and remove its copied CSS.
- **DescriptionList:** not the base. It can be a later sibling component for read-only name/value facts (for example the n8n version in the About modal).
- **Consumers to move to N8nItem:** `AboutModal.vue`, `UnpublishedWorkflowsReminderModal.vue`, `InstanceAiOnboardingIntro.vue`, `McpConnectClientDialog.vue`, `McpServerClientSetup.vue`, `PromotionEnvironmentCard.vue`, `AgentHitlConfigurationModal.vue`, `AgentToolConfigForm.vue`, `AgentApprovalRouteSelect.vue`, `AgentFormSettingRow.vue`.
- **N8nSettingsRowButton:** `PermissionDropdown.vue` uses it as a generic dropdown trigger. Consider a generic name.
- **References:** Reka UI `Primitive`, Reka `Collapsible`, [W3C APG Disclosure pattern](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/), shadcn `Item`.
