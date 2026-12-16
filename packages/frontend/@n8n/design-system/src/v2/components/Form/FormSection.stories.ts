/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import type { StoryObj } from '@storybook/vue3-vite';
import { ref } from 'vue';

import FormField from './FormField.vue';
import FormSection from './FormSection.vue';
import N8nInput from '../../../components/N8nInput';

const meta = {
	title: 'Core/Form/FormSection',
	tags: ['visual'],
	component: FormSection,
	decorators: [() => ({ template: '<div style="width: 100%;"><story /></div>' })],
	parameters: {
		docs: {
			source: { type: 'dynamic' },
		},
	},
	argTypes: {
		title: { control: 'text' },
		description: { control: 'text' },
		layout: { control: 'select', options: ['stacked', 'column'] },
		headerVisibility: { control: 'select', options: ['visible', 'visually-hidden'] },
	},
};
export default meta;

type Story = StoryObj<typeof meta>;

export const Default = {
	render: (args) => ({
		components: { FormSection, FormField, N8nInput },
		setup() {
			const firstName = ref('');
			const lastName = ref('');
			const email = ref('');
			return { args, firstName, lastName, email };
		},
		template: `
			<FormSection v-bind="args">
				<FormField label="First name" required v-slot="{ controlProps }">
					<N8nInput v-model="firstName" v-bind="controlProps" />
				</FormField>
				<FormField label="Last name" required v-slot="{ controlProps }">
					<N8nInput v-model="lastName" v-bind="controlProps" />
				</FormField>
				<FormField label="Email" hint="We send invites to this address" v-slot="{ controlProps }">
					<N8nInput v-model="email" type="email" v-bind="controlProps" />
				</FormField>
			</FormSection>
		`,
	}),
	args: {
		title: 'General',
		description: 'Basic details',
		layout: 'stacked',
		headerVisibility: 'visible',
	},
} satisfies Story;

export const Column = {
	render: Default.render,
	args: {
		...Default.args,
		layout: 'column',
	},
} satisfies Story;

export const HiddenHeader = {
	render: Default.render,
	args: {
		...Default.args,
		headerVisibility: 'visually-hidden',
	},
} satisfies Story;
