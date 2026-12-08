# Component specification

Presentational components that lay out form fields with the same spacing and structure. They do not hold state and do not validate. Schema-driven forms (`N8nFormBox`) and hand-written forms both use them, so all forms look the same.

- **Component Names:** N8nForm, N8nFormSection, N8nFormField, N8nFormFieldGroup

```
N8nForm                                  <div>
└─ N8nFormSection                        <section role="group">
   ├─ title                              <N8nText tag="h3" bold step="md">
   ├─ description                        <N8nText step="sm" color="text-light"> (only when set)
   └─ content                            <div class="stacked | column">
      ├─ N8nFormField                    <div class="vertical | horizontal">
      │  ├─ label row                    #label-leading · <label for><N8nText /></label> · #label-trailing
      │  ├─ #default { controlProps }
      │  │  └─ control                   N8nInput, N8nSelect, N8nSwitch, …
      │  └─ hint | error                 #hint | #error - Sits under label in horizontal
      └─ N8nFormFieldGroup                 <div role="group" aria-labelledby="{labelId}">
         ├─ label row                    #label-leading · <span id="{labelId}"><N8nText bold step="sm" /></span> · #label-trailing
         ├─ #default { controlProps }
         │  └─ group control             N8nRadioGroup, checkbox group
         └─ hint | error                 #hint | #error
```

### Responsibilities

- **N8nForm** controls the vertical rhythm between sections, and the dividers between sections.
- **N8nFormSection** groups related fields under a title and description. It sets the field layout (stacked or two columns).
- **N8nFormField** controls the space and layout around one control: label row, gap, and hint.
- **N8nFormFieldGroup** controls the space around a group of controls, for example a radio group or a checkbox group. It looks the same as `N8nFormField`.
- **The control** controls the space inside its own box. For example, the Slider value readout, the Select chevron, and the Color picker swatch are part of the control.

Rule: the field owns the space around the control. The control owns the space inside its box. Slots change content only. They cannot change spacing.

### Which field to use

| Control                                                                                     | Component           | Label                                                                                     |
| ------------------------------------------------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------- |
| Input, Select, Combobox, TagsInput, Color picker with a text input, single Checkbox, Switch | `N8nFormField`      | `<label for>`. A click on the label focuses the control.                                  |
| Slider, Color picker without a text input                                                   | `N8nFormField`      | `aria-labelledby` names the control. A click on the label does not focus it.              |
| Radio group, checkbox group                                                                 | `N8nFormFieldGroup` | Text that `aria-labelledby` points to. It names the group. Each option has its own label. |

`N8nFormField` and `N8nFormFieldGroup` share one internal part for the label row, hint, error, and spacing. Do not copy this markup into each component.

## N8nForm

A single wrapper that sets the vertical rhythm and spacing.

**Props**

None.

**Slots**

- `default` — `N8nFormSection` items, or `N8nFormField` and `N8nFormFieldGroup` items for simple forms that do not need sections.

**Behavior**

- When `N8nForm` contains more than one `N8nFormSection`, it adds a divider between the sections.
- Dividers come from CSS (`.section + .section`), not from markup. Consumers do not add dividers by hand. There is never a divider above the first section or below the last section.
- The gap between sections is larger than the gap between fields in a section. This makes groups easy to see.

## N8nFormSection

Groups related fields.

**Props**

```ts
interface FormSectionProps {
	/** Names the section. Always required, because it is the accessible name of the group. */
	title: string;
	/** Text below the title. Optional. When not set, the section does not render it. */
	description?: string;
	/** Sets if the title and description are visible. `visually-hidden` keeps the text in the DOM for screen readers. Optional. @default 'visible'. */
	headerVisibility?: 'visible' | 'visually-hidden';
	/** Field layout. `stacked` puts one field on each row. `column` puts fields in two columns. Optional. @default 'stacked'. */
	layout?: 'stacked' | 'column';
}
```

**Slots**

- `default` — `N8nFormField` and `N8nFormFieldGroup` items.

**Layout**

- `stacked` (default): one field on each row.
- `column`: two equal columns with no gap when the section is at least 480px wide. On narrower containers, the fields go back to one column and use `--n8n-form-section--field-gap`.

**Column CSS variables**

Set these variables on `N8nFormSection` to adjust the column layout. They apply when the section is at least 480px wide.

| Variable                           | Default                     | Purpose                                                                                   |
| ---------------------------------- | --------------------------- | ----------------------------------------------------------------------------------------- |
| `--n8n-form-section--column-split` | `repeat(2, minmax(0, 1fr))` | Sets the column widths. Use `minmax(0, 1fr) minmax(0, 2fr)` for a 1:2 split.              |
| `--n8n-form-section--column-gap`   | `0`                         | Sets the gaps between rows and columns. Use spacing tokens, such as `var(--spacing--md)`. |

```vue
<N8nFormSection
	title="General"
	layout="column"
	style="
		--n8n-form-section--column-split: minmax(0, 1fr) minmax(0, 2fr);
		--n8n-form-section--column-gap: var(--spacing--md);
	"
>
	<!-- Fields -->
</N8nFormSection>
```

**Accessibility**

- Render as `<section role="group">`, with `aria-labelledby` set to the title. When `description` is set, set `aria-describedby` to the description.
- When `headerVisibility` is `visually-hidden`, hide the title and description visually but keep them in the DOM (use `N8nVisuallyHidden`). The section keeps its accessible name and description.

## N8nFormField

A presentational component that lays out one label, one control, and one hint.

**Props**

```ts
interface FormFieldProps {
	/** Show required mark next to label. Optional. @default false. */
	required?: boolean;
	/** Show label above input. */
	label: string;
	/** Show hint below input in subtle text. The `hint` slot wins over this prop. */
	hint?: string;
	/** Defines layout. Optional. @default 'vertical'. */
	orientation?: 'vertical' | 'horizontal';
	/** Sets if the label is visible. `visually-hidden` keeps the label in the DOM for screen readers. Optional. @default 'visible'. */
	labelVisibility?: 'visible' | 'visually-hidden';
	/** Replaces hint with error text, sets error styles and aria-invalid. The `error` slot wins over the prop text. Optional. */
	error?: string;
}
```

**Slots**

- `label-leading` — before the label, on the left (for example, an icon).
- `label-trailing` — on the right side of the label row, with space between it and the label (for example, a slider value, a character count, or a "Reset" link).
- `hint` — replaces the `hint` prop content (for example, hint text with a link). The slot wins over the prop. Shows only when `error` is not set.
- `error` — replaces the `error` prop content (for example, an error with a documentation link). The slot wins over the prop text. Shows only when the `error` prop is set, because the prop sets the invalid state.
- `default` — the control. Slot props: `{ controlProps }`.

**Errors**

- When `error` is set, the error text replaces the hint in the same position. The layout does not move.
- `N8nFormField` only displays the error. It does not validate and does not decide when to show the error. The consumer (`N8nFormInputs`, or a screen with its own validation) passes the string.
- The control uses `aria-describedby` to announce the field error. Do not add a live region for the same error. On submit, the consumer focuses the first invalid control.

**Control props (scoped slot)**

`N8nFormField` gives the control its id and aria attributes through the default slot. These components do not use provide / inject. The data flow is visible in the template.

```vue
<N8nFormField label="Name" :error="err" v-slot="{ controlProps }">
	<N8nInput v-model="name" v-bind="controlProps" />
</N8nFormField>
```

```ts
interface FormFieldSlotProps {
	controlProps: {
		/** Id for the control. The label `for` attribute points to it. */
		id: string;
		/** Id of the label. It names the control, including controls with a default aria-label. */
		'aria-labelledby': string;
		/** `true` when `error` is set, otherwise not set. */
		'aria-invalid'?: true;
		/** Id of the error text when invalid, otherwise id of the hint. Not set when there is no hint and no error. */
		'aria-describedby'?: string;
		/** `true` when `required` is set, otherwise not set. */
		'aria-required'?: true;
	};
}
```

- The caller must write `v-bind="controlProps"`. `N8nFormInputs` does this automatically for schema forms.
- Most controls already accept `id` and `aria-*` attributes. Controls without them get an `id` prop (see [Controls to update](#controls-to-update)).
- Each control owns its error style. The style keys on `[aria-invalid="true"]` on the focusable element. Do not style errors from the field with a CSS variable. Some controls do not read `--input--border-color`.
- The same attributes work outside a field, for example in table cells or the NDV. Set `aria-invalid="true"` on the control. No `invalid` prop is necessary.

**Orientation**

- `vertical` (default): label row above the control, hint below the control.
- `horizontal`: label and hint on the left, control on the right. Use for controls whose label describes what they do, such as Switch.

**Accessibility**

- The label is a real `<label>` connected to the control, so a click on the label focuses the control.
- When `labelVisibility` is `visually-hidden`, hide the label visually but keep it in the DOM (use `N8nVisuallyHidden`). The control keeps its accessible name.
- Connect the hint to the control with `aria-describedby`.
- The required mark is decorative. `aria-required` in `controlProps` gives the state to the control.

## N8nFormFieldGroup

A presentational component that lays out one label, a group of controls, and one hint. Use it for radio groups and checkbox groups. Each option in the group has its own label.

**Props**

```ts
interface FormFieldGroupProps {
	/** Show required mark next to label. Optional. @default false. */
	required?: boolean;
	/** Names the group through `aria-labelledby`. */
	label: string;
	/** Show hint below the group in subtle text. The `hint` slot wins over this prop. */
	hint?: string;
	/** Sets if the label is visible. `visually-hidden` keeps the label in the DOM for screen readers. Optional. @default 'visible'. */
	labelVisibility?: 'visible' | 'visually-hidden';
	/** Replaces hint with error text, sets error styles and aria-invalid. The `error` slot wins over the prop text. Optional. */
	error?: string;
}
```

**Slots**

- `label-leading`, `label-trailing`, `hint`, `error` — the same as `N8nFormField`.
- `default` — the group control. Slot props: `{ controlProps }`.

**Errors**

- The same as `N8nFormField`.

**Control props (scoped slot)**

```vue
<N8nFormFieldGroup label="Frequency" hint="How often we send updates" v-slot="{ controlProps }">
	<N8nRadioGroup v-model="frequency" v-bind="controlProps">
		<N8nRadioGroupItem value="daily" label="Daily" />
		<N8nRadioGroupItem value="weekly" label="Weekly" />
	</N8nRadioGroup>
</N8nFormFieldGroup>
```

```ts
interface FormFieldGroupSlotProps {
	controlProps: {
		/** `true` when `error` is set, otherwise not set. */
		'aria-invalid'?: true;
		/** `true` when `required` is set, otherwise not set. */
		'aria-required'?: true;
	};
}
```

- `controlProps` has no `id`. A group has no single element to focus.
- The group control binds `controlProps` to its root, for example the `role="radiogroup"` element.

**Accessibility**

- Render as `<div role="group">`. Do not use `<fieldset>` and `<legend>`: a `<legend>` must be the first child of the `<fieldset>`, so it cannot sit in the label row next to the slots.
- Set `aria-labelledby` to the id of the label text only. Content in `label-leading` and `label-trailing` is not part of the group name.
- A click on the label does nothing. Each option has its own label.
- Set `aria-describedby` on the group element to the error text when invalid, otherwise to the hint.
- When `labelVisibility` is `visually-hidden`, hide the label visually but keep it in the DOM (use `N8nVisuallyHidden`).
- The label row uses the same internal part as `N8nFormField`, so both components look the same.
- The required mark is decorative. `aria-required` in `controlProps` gives the state to the group control.

## Control rules

There is no shared composable. Each control connects `controlProps` in the way that suits it. The rules below and one shared test helper make sure that all controls do it correctly.

**Rules**

- **Focusable element:** a control used in `N8nFormField` puts `id`, `aria-labelledby`, `aria-invalid`, `aria-describedby`, and `aria-required` on its focusable element. When the root is the focusable element, Vue attribute fallthrough does this with no code. When the focusable element is an inner element (for example the inner input of `N8nSelect`), the control moves the attributes to that element.
- **Id precedence:** the `id` prop (from `controlProps` or from the caller), then the control's current id logic (for example `useId()`). The current id logic is the fallback when no id comes from `N8nFormField`.
- **Group root:** a group control used in `N8nFormFieldGroup` puts `aria-invalid` and `aria-required` on its root, for example the `role="radiogroup"` element.
- **Error style:** each control styles `[aria-invalid="true"]` on its focusable element or group root.

**Shared test helper**

Put one helper in `src/__tests__/`, next to `render.ts`. Each control test calls it.

```ts
/** Renders a control inside `N8nFormField` and checks that the label, id, and aria attributes reach the focusable element. */
function expectFormFieldControl(control: Component, props?: Record<string, unknown>): Promise<void>;

/** Renders a group control inside `N8nFormFieldGroup` and checks the group name and the aria attributes on the group root. */
function expectFormFieldGroupControl(
	control: Component,
	props?: Record<string, unknown>,
): Promise<void>;
```

- `expectFormFieldControl` renders the control with a `label`, `hint`, `error`, and `required`. It checks that `getByLabelText(label)` returns the focusable element, and that this element has `aria-invalid`, `aria-describedby` (pointing to the error text), and `aria-required`. It also checks that a click on the label focuses the element.
- `expectFormFieldGroupControl` checks that `getByRole('group', { name: label })` returns the field wrapper. The wrapper name excludes slot content. Its `aria-describedby` points to the error or hint text. The helper also checks that the inner control root (for example, `role="radiogroup"`) has `aria-invalid` and `aria-required`.

## Controls to update

Each control must follow the [Control rules](#control-rules), add an error style for `[aria-invalid="true"]`, and call the shared test helper in its tests. Controls used in `N8nFormField` must accept an `id` prop.

| Control          | Used in             | Current id                                                                                            | Change                                                                                                                                                                                                    |
| ---------------- | ------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `N8nInput`       | `N8nFormField`      | `id` from `$attrs`, moved to the inner input                                                          | Add `id` prop. Keep the `$attrs` id as fallback.                                                                                                                                                          |
| `N8nSelect`      | `N8nFormField`      | No id. Copies `aria-invalid` and `aria-describedby` from `$attrs` to the inner `input[role=combobox]` | Add `id` prop. Put `id` and `aria-required` on the inner input, the same as `aria-invalid` and `aria-describedby` today.                                                                                  |
| `N8nInputNumber` | `N8nFormField`      | No id                                                                                                 | Add `id` prop.                                                                                                                                                                                            |
| v2 `Checkbox`    | `N8nFormField`      | `props.id ?? useId()`                                                                                 | Check that the aria attributes reach the focusable element. `useId()` stays as fallback.                                                                                                                  |
| v2 `Select`      | `N8nFormField`      | `id` prop on the trigger                                                                              | Put the aria attributes on the trigger.                                                                                                                                                                   |
| v2 `Combobox`    | `N8nFormField`      | `props.id ?? useId()` on the input                                                                    | Put the aria attributes on the input. `useId()` stays as fallback.                                                                                                                                        |
| v2 `TagsInput`   | `N8nFormField`      | `id` prop on the input                                                                                | Put the aria attributes on the input. It already emits an `invalid` event for rejected tags. Rename the event to `reject`, so that it is not confused with the field invalid state. Update its consumers. |
| `N8nSwitch`      | `N8nFormField`      | `props.id ?? useId()`                                                                                 | Check that the aria attributes reach the focusable element. `useId()` stays as fallback.                                                                                                                  |
| `N8nSlider`      | `N8nFormField`      | No id                                                                                                 | Add `id` prop.                                                                                                                                                                                            |
| `N8nColorPicker` | `N8nFormField`      | No id                                                                                                 | Add `id` prop.                                                                                                                                                                                            |
| `N8nRadioGroup`  | `N8nFormFieldGroup` | Not needed                                                                                            | Already passes `$attrs` to the `RadioGroupRoot`. Add the error style.                                                                                                                                     |

Error styles for Slider, Color picker, Radio, Checkbox, and Switch are an open question. Bind the aria attributes to these controls now, and add the error style when design defines it.

## Examples

```vue
<N8nFormField label="Name" required hint="Shown to your team" v-slot="{ controlProps }">
	<N8nInput v-model="name" v-bind="controlProps" />
</N8nFormField>

<N8nFormField label="Temperature">
	<template #label-trailing>{{ temperature }}</template>
	<template #default="{ controlProps }">
		<N8nSlider v-model="temperature" v-bind="controlProps" />
	</template>
</N8nFormField>

<N8nFormField
	label="Block execution"
	hint="Stop the workflow when a guardrail fails"
	orientation="horizontal"
	v-slot="{ controlProps }"
>
	<N8nSwitch v-model="blockExecution" v-bind="controlProps" />
</N8nFormField>

<N8nFormField
	label="Name"
	required
	:error="validationErrors.name || serverNameError"
	v-slot="{ controlProps }"
>
	<N8nInput v-model="name" v-bind="controlProps" />
</N8nFormField>

<N8nFormField label="API key" required :error="apiKeyError">
	<template #error>
		{{ apiKeyError }}
		<N8nLink :to="docsUrl" new-window theme="danger">{{ docsText }}</N8nLink>
	</template>
	<template #default="{ controlProps }">
		<N8nInput v-model="apiKey" type="password" v-bind="controlProps" />
	</template>
</N8nFormField>

<N8nFormFieldGroup label="Frequency" required :error="frequencyError" v-slot="{ controlProps }">
	<N8nRadioGroup v-model="frequency" v-bind="controlProps">
		<N8nRadioGroupItem value="daily" label="Daily" />
		<N8nRadioGroupItem value="weekly" label="Weekly" />
	</N8nRadioGroup>
</N8nFormFieldGroup>
```

```vue
<N8nForm>
	<N8nFormSection
		title="General"
		description="Basic details"
		layout="column"
		header-visibility="visually-hidden"
	>
		<N8nFormField label="First name" required>…</N8nFormField>
		<N8nFormField label="Last name" required>…</N8nFormField>
	</N8nFormSection>

	<N8nFormSection title="Advanced" description="Change these only if needed">
		<N8nFormField label="Timeout">…</N8nFormField>
		<N8nFormFieldGroup label="Retry on">…</N8nFormFieldGroup>
	</N8nFormSection>
</N8nForm>
```

## Changes to existing components

This change applies the new layout components to `N8nFormBox` only. Other consumers move later (see Migration).

### New

- `N8nForm`
- `N8nFormSection`
- `N8nFormField`
- `N8nFormFieldGroup`
- Shared test helpers `expectFormFieldControl` and `expectFormFieldGroupControl`

### Changed

- **N8nFormBox** — its `N8nFormInputs` renders the fields inside `N8nForm` → `N8nFormSection layout="stacked"` → `N8nFormField`. `N8nFormInputs` binds `controlProps` to each control. `N8nFormBox` passes `column-view` today, which maps to `stacked`. The `N8nFormBox` API does not change.
- **Controls** — see [Controls to update](#controls-to-update).

### Deprecated

- `N8nFormInput` — `N8nFormField` and `N8nFormFieldGroup` replace its label, hint, and error markup. Mark it `@deprecated`. Do not remove it yet.
- `N8nInputLabel` — `N8nFormField` and `N8nFormFieldGroup` replace it. Mark it `@deprecated`. Do not remove it yet.

### Unchanged

- `N8nFormInputs` props, including `columnView` and `verticalSpacing`, for consumers outside `N8nFormBox`.
- Schema consumers in editor-ui. The schema API does not change.

## Migration

Migration of other consumers happens later, in separate changes.

### Layout

`N8nFormInputs` uses two columns above the `md` breakpoint by default. `columnView` makes it one column. When a consumer moves to `N8nFormSection`, map the props like this:

| `N8nFormInputs` today             | `N8nFormSection`                                        |
| --------------------------------- | ------------------------------------------------------- |
| `columnView` is `true`            | `layout="stacked"`                                      |
| `columnView` is `false` (default) | `layout="column"`                                       |
| `verticalSpacing`                 | Remove. `N8nForm` and `N8nFormSection` own the spacing. |

Check each consumer that sets `columnView` or `verticalSpacing` (for example `SettingsLdapView.vue`, `InviteUsersModal.vue`, `PersonalizationModal.vue`, `SsoSigninCard.vue`, `FromAiParametersModal.vue`), and each consumer that uses the default two-column layout.

### Deprecated components

1. Move `N8nFormInputs` to `N8nFormField` and `N8nFormFieldGroup` for all consumers. Then remove `N8nFormInput`.
2. Move screens that use `N8nInputLabel` to `N8nFormField` or `N8nFormFieldGroup`. Then remove `N8nInputLabel`.
3. Map the `N8nFormInput` props that `N8nFormField` does not have (`labelSize`, `tooltipText`, `infoText`, `showRequiredAsterisk`, `labelAlignment`, `tagSize`, and the `info` type) before you remove it.

### Error handling

Screens in editor-ui that use `N8nInput` directly handle errors in their own way: custom error classes with `!important` borders, `N8nText color="danger"` under the input, or one error message for the whole form. None set `aria-invalid`.

1. Start with screens that show one custom error message under an input. They map directly to the `error` prop.
2. Then move screens that use `N8nInputLabel` with custom hint or error markup.
3. Remove the custom error classes and `!important` overrides when you move each screen.
4. Leave NDV parameter inputs until later. They have their own layout and use `--input--border-color`.

## Deliverables

Follow `packages/frontend/@n8n/design-system/AGENTS.md`:

- Put stories and tests in each component folder, next to the component (for example `Form/FormField.stories.ts` and `Form/FormField.test.ts`). Use the `Core` story category.
- Add a JSDoc comment to each public interface: props, emits, slot props, and the shared test helpers.
- Type slots with `defineSlots` and add a JSDoc comment to each slot.
- Export each part from the component `index.ts`: `N8nForm`, `N8nFormSection`, `N8nFormField`, and `N8nFormFieldGroup`. Do not export the test helpers or the shared internal label row part.
- Add i18n translations for all user-facing strings that the components render, including visually hidden text. Callers pass translated `title`, `description`, `label`, `hint`, and `error`.
- Name public CSS variables `--n8n-form-<component>--<property>`. Internal variables do not need the prefix.
- Load the `content-design` skill when you write copy for stories and docs.

## Open questions

- **Error styles for each control:** define what an error looks like on Slider, Color picker, Radio, Checkbox, and Switch.
- **Validation for hand-written forms:** screens keep their own validation for now. Consider a shared composable for rules and timing later.
- **Sections without a visible title:** `title` is required, because it is the accessible name of the group. A section that only groups fields and adds a divider must pass a `title` and set `headerVisibility="visually-hidden"`. This includes the single section in `N8nFormBox`.
- **Collapsible sections:** not in scope for now. Add them later as a separate component on Reka `Collapsible`, not as a prop on `N8nFormSection`.
- **New `IFormInput` types and sections:** `textarea`, `radio`, `color`, `slider`, `tags`, and a `section` key move to the later `N8nFormInputs` migration.
