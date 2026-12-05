/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import type { StoryObj } from '@storybook/vue3-vite';
import { ref } from 'vue';

import FormField from './FormField.vue';
import N8nInput from '../../../components/N8nInput';
import N8nLink from '../../../components/N8nLink';
import N8nSwitch from '../../../components/N8nSwitch';
import N8nText from '../../../components/N8nText';

const meta = {
	title: 'Core/Form/FormField',
	component: FormField,
	parameters: {
		docs: {
			source: { type: 'dynamic' },
		},
	},
	argTypes: {
		label: { control: 'text' },
		hint: { control: 'text' },
		error: { control: 'text' },
		required: { control: 'boolean' },
		orientation: { control: 'select', options: ['vertical', 'horizontal'] },
		labelVisibility: { control: 'select', options: ['visible', 'visually-hidden'] },
	},
};
export default meta;

type Story = StoryObj<typeof meta>;

export const Default = {
	render: (args) => ({
		components: { FormField, N8nInput },
		setup() {
			const name = ref('');
			return { args, name };
		},
		template: `
			<FormField v-bind="args" v-slot="{ controlProps }">
				<N8nInput v-model="name" v-bind="controlProps" />
			</FormField>
		`,
	}),
	args: {
		label: 'Name',
		hint: 'Shown to your team',
		required: true,
		orientation: 'vertical',
		labelVisibility: 'visible',
	},
} satisfies Story;

export const WithError = {
	...Default,
	args: {
		...Default.args,
		error: 'Enter a name',
	},
} satisfies Story;

export const ErrorWithLink = {
	render: () => ({
		components: { FormField, N8nInput, N8nLink },
		setup() {
			const apiKey = ref('');
			return { apiKey };
		},
		template: `
			<FormField label="API key" required error="API key is not valid.">
				<template #error>
					API key is not valid.
					<N8nLink href="https://docs.n8n.io" new-window theme="danger" size="xsmall">Find your API key</N8nLink>
				</template>
				<template #default="{ controlProps }">
					<N8nInput v-model="apiKey" type="password" v-bind="controlProps" />
				</template>
			</FormField>
		`,
	}),
} satisfies StoryObj;

export const LabelSlots = {
	render: () => ({
		components: { FormField, N8nInput, N8nText },
		setup() {
			const description = ref('Sends a summary each morning');
			return { description };
		},
		template: `
			<FormField label="Description" hint="Shown in the workflow list">
				<template #label-trailing><N8nText step="sm" color="text-light">{{ description.length }}/100</N8nText></template>
				<template #default="{ controlProps }">
					<N8nInput v-model="description" :maxlength="100" v-bind="controlProps" />
				</template>
			</FormField>
		`,
	}),
} satisfies StoryObj;

export const Horizontal = {
	render: () => ({
		components: { FormField, N8nSwitch },
		setup() {
			const blockExecution = ref(true);
			return { blockExecution };
		},
		template: `
			<FormField
				label="Block execution"
				hint="Stop the workflow when a guardrail fails"
				orientation="horizontal"
				v-slot="{ controlProps }"
			>
				<N8nSwitch v-model="blockExecution" v-bind="controlProps" />
			</FormField>
		`,
	}),
} satisfies StoryObj;

export const HiddenLabel = {
	...Default,
	args: {
		...Default.args,
		label: 'Search',
		hint: undefined,
		required: false,
		labelVisibility: 'visually-hidden',
	},
} satisfies Story;
