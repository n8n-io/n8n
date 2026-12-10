import { defineRegistry } from '@json-render/vue';
import { N8nBadge, N8nButton, N8nCodeBlock } from '@n8n/design-system';
import { h } from 'vue';

import { toneToBadgeVariant } from './badgeVariant';
import GenUiCallout from './components/GenUiCallout.vue';
import GenUiCard from './components/GenUiCard.vue';
import GenUiCollapsible from './components/GenUiCollapsible.vue';
import GenUiGrid from './components/GenUiGrid.vue';
import GenUiKeyValueList from './components/GenUiKeyValueList.vue';
import GenUiMetric from './components/GenUiMetric.vue';
import GenUiRadioGroup from './components/GenUiRadioGroup.vue';
import GenUiSelect from './components/GenUiSelect.vue';
import GenUiStack from './components/GenUiStack.vue';
import GenUiTable from './components/GenUiTable.vue';
import GenUiTabs from './components/GenUiTabs.vue';
import GenUiText from './components/GenUiText.vue';
import { genUiCatalog, type GenUiButtonVariant } from './genUiCatalog';

function mapButtonVariant(variant?: GenUiButtonVariant): 'solid' | 'outline' | 'destructive' {
	if (variant === 'primary') return 'solid';
	if (variant === 'danger') return 'destructive';
	return 'outline';
}

export const { registry: genUiRegistry } = defineRegistry(genUiCatalog, {
	components: {
		Card: ({ props, children }) =>
			h(GenUiCard, { title: props.title, subtitle: props.subtitle }, () => children),

		Stack: ({ props, children }) =>
			h(
				GenUiStack,
				{
					direction: props.direction,
					gap: props.gap,
					align: props.align,
					justify: props.justify,
					wrap: props.wrap,
				},
				() => children,
			),

		Grid: ({ props, children }) =>
			h(GenUiGrid, { columns: props.columns, gap: props.gap }, () => children),

		Text: ({ props }) =>
			h(GenUiText, {
				text: props.text,
				variant: props.variant,
				bold: props.bold,
				markdown: props.markdown,
			}),

		Badge: ({ props }) =>
			h(
				N8nBadge,
				{
					variant: toneToBadgeVariant(props.tone),
					size: 'xsmall',
				},
				() => props.label,
			),

		Metric: ({ props }) =>
			h(GenUiMetric, {
				label: props.label,
				value: props.value,
				detail: props.detail,
				tone: props.tone,
			}),

		Callout: ({ props }) =>
			h(GenUiCallout, {
				theme: props.theme,
				title: props.title,
				text: props.text,
			}),

		Table: ({ props }) =>
			h(GenUiTable, {
				columns: props.columns,
				rows: props.rows,
			}),

		KeyValueList: ({ props }) => h(GenUiKeyValueList, { items: props.items }),

		Tabs: ({ props, children, bindings, emit }) =>
			h(
				GenUiTabs,
				{
					tabs: props.tabs,
					value: props.value,
					bindingPath: bindings?.value,
					onChange: () => emit('change'),
				},
				() => children,
			),

		Collapsible: ({ props, children }) =>
			h(
				GenUiCollapsible,
				{
					title: props.title,
					defaultOpen: props.defaultOpen,
				},
				() => children,
			),

		CodeBlock: ({ props }) =>
			h(N8nCodeBlock, {
				code: props.code,
				language: props.language ?? 'auto',
			}),

		Divider: () =>
			h('hr', {
				style: {
					border: 'none',
					borderTop:
						'var(--border-width, 1px) var(--border-style, solid) var(--border-color--subtle)',
					margin: '0',
				},
			}),

		Button: ({ props, emit, loading }) =>
			h(
				N8nButton,
				{
					variant: mapButtonVariant(props.variant),
					size: props.size ?? 'small',
					disabled: props.disabled || loading,
					'data-test-id': 'gen-ui-button',
					onClick: () => emit('press'),
				},
				() => props.label,
			),

		Select: ({ props, bindings, emit, loading }) =>
			h(GenUiSelect, {
				label: props.label,
				placeholder: props.placeholder,
				value: props.value,
				options: props.options,
				bindingPath: bindings?.value,
				disabled: loading,
				onChange: () => emit('change'),
			}),

		RadioGroup: ({ props, bindings, emit, loading }) =>
			h(GenUiRadioGroup, {
				label: props.label,
				value: props.value,
				options: props.options,
				bindingPath: bindings?.value,
				disabled: loading,
				onChange: () => emit('change'),
			}),
	},
	actions: {
		sendMessage: async () => {},
		openResource: async () => {},
		copyText: async () => {},
	},
});
