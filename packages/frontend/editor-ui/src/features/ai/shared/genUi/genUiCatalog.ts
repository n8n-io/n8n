import { defineCatalog } from '@json-render/core';
import { schema } from '@json-render/vue/schema';
import type { InjectionKey } from 'vue';
import { z } from 'zod/v4';

export const GEN_UI_TONES = ['neutral', 'primary', 'info', 'success', 'warning', 'danger'] as const;
export type GenUiTone = (typeof GEN_UI_TONES)[number];

export const GEN_UI_CALLOUT_THEMES = ['info', 'warning', 'danger', 'success'] as const;
export type GenUiCalloutTheme = (typeof GEN_UI_CALLOUT_THEMES)[number];

export const GEN_UI_BUTTON_VARIANTS = ['primary', 'default', 'danger'] as const;
export type GenUiButtonVariant = (typeof GEN_UI_BUTTON_VARIANTS)[number];

export const GEN_UI_RESOURCE_TYPES = ['workflow', 'agent', 'data-table', 'execution'] as const;
export type GenUiResourceType = (typeof GEN_UI_RESOURCE_TYPES)[number];

export interface GenUiOpenResourceParams {
	resourceType: GenUiResourceType;
	resourceId: string;
	projectId?: string;
}

/** Optional host callback injected by chat views so GenUI buttons can send follow-up prompts. */
export const GEN_UI_SEND_MESSAGE_KEY: InjectionKey<(text: string) => void> =
	Symbol('genUiSendMessage');

const toneSchema = z.enum(GEN_UI_TONES);
const spacingSchema = z.enum(['xs', 'sm', 'md']);

const badgeCellSchema = z.object({
	badge: z.string(),
	tone: toneSchema.optional(),
});

const tableCellSchema = z.union([z.string(), badgeCellSchema]);
export type GenUiTableCell = z.infer<typeof tableCellSchema>;

const optionSchema = z.object({
	label: z.string(),
	value: z.string(),
	description: z.string().optional(),
});

export const genUiCatalog = defineCatalog(schema, {
	components: {
		Card: {
			props: z.object({
				title: z.string().optional(),
				subtitle: z.string().optional(),
			}),
			slots: ['default'],
			description: 'Elevated n8n surface container with an optional title and subtitle.',
		},
		Stack: {
			props: z.object({
				direction: z.enum(['vertical', 'horizontal']).optional(),
				gap: spacingSchema.optional(),
				align: z.enum(['start', 'center', 'end', 'stretch']).optional(),
				justify: z.enum(['start', 'center', 'end', 'between']).optional(),
				wrap: z.boolean().optional(),
			}),
			slots: ['default'],
			description: 'Flex container for arranging child elements vertically or horizontally.',
		},
		Grid: {
			props: z.object({
				columns: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
				gap: spacingSchema.optional(),
			}),
			slots: ['default'],
			description: 'Responsive multi-column grid for metrics or compact cards.',
		},
		Text: {
			props: z.object({
				text: z.string(),
				variant: z.enum(['body', 'muted', 'caption', 'heading', 'subheading']).optional(),
				bold: z.boolean().optional(),
				markdown: z.boolean().optional(),
			}),
			description: 'Text block or inline markdown rendered with n8n typography tokens.',
		},
		Badge: {
			props: z.object({
				label: z.string(),
				tone: toneSchema.optional(),
			}),
			description: 'Compact status pill.',
		},
		Metric: {
			props: z.object({
				label: z.string(),
				value: z.string(),
				detail: z.string().optional(),
				tone: toneSchema.optional(),
			}),
			description: 'KPI stat tile with label, value, and optional status detail.',
		},
		Callout: {
			props: z.object({
				theme: z.enum(GEN_UI_CALLOUT_THEMES).optional(),
				title: z.string().optional(),
				text: z.string(),
			}),
			description: 'Highlighted info, warning, success, or error callout box.',
		},
		Table: {
			props: z.object({
				columns: z.array(z.string().min(1)).min(1),
				rows: z.array(z.array(tableCellSchema).min(1)).min(1),
			}),
			description:
				'Compact scrollable table. Cells accept markdown strings or `{ badge, tone }` objects.',
		},
		KeyValueList: {
			props: z.object({
				items: z.array(z.object({ label: z.string(), value: z.string() })).min(1),
			}),
			description: 'Two-column key/value summary list.',
		},
		Tabs: {
			props: z.object({
				tabs: z.array(z.object({ value: z.string(), label: z.string() })).min(1),
				value: z.string().optional(),
			}),
			slots: ['default'],
			events: ['change'],
			description:
				'Tabbed header bar. Bind `value` with `{ "$bindState": "/activeTab" }` and gate child panels with `visible`.',
		},
		Collapsible: {
			props: z.object({
				title: z.string(),
				defaultOpen: z.boolean().optional(),
			}),
			slots: ['default'],
			description: 'Expandable disclosure panel for secondary details, diffs, or logs.',
		},
		CodeBlock: {
			props: z.object({
				code: z.string(),
				language: z.string().optional(),
			}),
			description: 'Syntax-highlighted code or JSON block with copy button.',
		},
		Divider: {
			props: z.object({}),
			description: 'Subtle horizontal separator line.',
		},
		Button: {
			props: z.object({
				label: z.string(),
				variant: z.enum(GEN_UI_BUTTON_VARIANTS).optional(),
				size: z.enum(['xsmall', 'small', 'medium']).optional(),
				disabled: z.boolean().optional(),
			}),
			events: ['press'],
			description:
				'Action button. Bind `on.press` to `setState`, `sendMessage`, `openResource`, or `copyText`.',
		},
		Select: {
			props: z.object({
				label: z.string().optional(),
				placeholder: z.string().optional(),
				value: z.string().optional(),
				options: z.array(optionSchema).min(1),
			}),
			events: ['change'],
			description: 'Dropdown selector. Bind `value` with `{ "$bindState": "/path" }`.',
		},
		RadioGroup: {
			props: z.object({
				label: z.string().optional(),
				value: z.string().optional(),
				options: z.array(optionSchema).min(1),
			}),
			events: ['change'],
			description: 'Vertical radio choices. Bind `value` with `{ "$bindState": "/path" }`.',
		},
	},
	actions: {
		sendMessage: {
			params: z.object({
				text: z.string().min(1),
			}),
			description: 'Send a follow-up message in the chat thread.',
		},
		openResource: {
			params: z.object({
				resourceType: z.enum(GEN_UI_RESOURCE_TYPES),
				resourceId: z.string().min(1),
				projectId: z.string().optional(),
			}),
			description: 'Open a workflow, agent, data table, or execution in n8n.',
		},
		copyText: {
			params: z.object({
				text: z.string(),
			}),
			description: 'Copy text to the user clipboard.',
		},
	},
});

export type GenUiCatalog = typeof genUiCatalog;
