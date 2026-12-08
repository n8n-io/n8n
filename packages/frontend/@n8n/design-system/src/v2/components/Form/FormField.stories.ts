/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import type { StoryObj } from '@storybook/vue3-vite';
import { ref } from 'vue';

import FormField from './FormField.vue';
import FormFieldGroup from './FormFieldGroup.vue';
import Checkbox from '../Checkbox/Checkbox.vue';
import Select from '../Select/Select.vue';
import N8nInput from '../../../components/N8nInput';
import N8nLink from '../../../components/N8nLink';
import { N8nRadioGroup, N8nRadioGroupItem } from '../../../components/N8nRadioGroup';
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
		components: { FormField, N8nInput, N8nLink, N8nText },
		setup() {
			const apiKey = ref('');
			return { apiKey };
		},
		template: `
			<FormField label="API key" required error="API key is not valid.">
				<template #error>
					API key is not valid.
					<N8nLink href="https://docs.n8n.io" new-window theme="danger"><N8nText step="xs">Find your API key</N8nText></N8nLink>
				</template>
				<template #default="{ controlProps }">
					<N8nInput v-model="apiKey" type="password" v-bind="controlProps" />
				</template>
			</FormField>
		`,
	}),
} satisfies StoryObj;

export const OtherControlsWithError = {
	render: () => ({
		components: {
			FormField,
			FormFieldGroup,
			Select,
			Checkbox,
			N8nSwitch,
			N8nRadioGroup,
			N8nRadioGroupItem,
		},
		setup() {
			const project = ref<string>();
			const confirmed = ref(false);
			const notifications = ref(false);
			const frequency = ref('');
			const projects = [
				{ label: 'Personal', value: 'personal' },
				{ label: 'Team', value: 'team' },
			];
			return { project, confirmed, notifications, frequency, projects };
		},
		template: `
			<div style="display: grid; gap: var(--spacing--lg); width: 100%;">
				<FormField label="Project" required error="Select a project" v-slot="{ controlProps }">
					<Select v-model="project" :items="projects" v-bind="controlProps" />
				</FormField>
				<FormField label="Confirm settings" required error="Confirm the settings to continue" v-slot="{ controlProps }">
					<Checkbox v-model="confirmed" v-bind="controlProps" />
				</FormField>
				<FormField label="Notifications" required error="Turn on notifications to continue" v-slot="{ controlProps }">
					<N8nSwitch v-model="notifications" v-bind="controlProps" />
				</FormField>
				<FormFieldGroup label="Frequency" required error="Select a frequency" v-slot="{ controlProps }">
					<N8nRadioGroup v-model="frequency" v-bind="controlProps">
						<N8nRadioGroupItem value="daily" label="Daily" />
						<N8nRadioGroupItem value="weekly" label="Weekly" />
					</N8nRadioGroup>
				</FormFieldGroup>
			</div>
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
