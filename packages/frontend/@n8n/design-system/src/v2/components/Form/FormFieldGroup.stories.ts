/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import type { StoryObj } from '@storybook/vue3-vite';
import { ref } from 'vue';

import FormFieldGroup from './FormFieldGroup.vue';
import { N8nRadioGroup, N8nRadioGroupItem } from '../../../components/N8nRadioGroup';

const meta = {
	title: 'Core/Form/FormFieldGroup',
	tags: ['visual'],
	component: FormFieldGroup,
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
		labelVisibility: { control: 'select', options: ['visible', 'visually-hidden'] },
	},
};
export default meta;

type Story = StoryObj<typeof meta>;

export const Default = {
	render: (args) => ({
		components: { FormFieldGroup, N8nRadioGroup, N8nRadioGroupItem },
		setup() {
			const frequency = ref('daily');
			return { args, frequency };
		},
		template: `
			<FormFieldGroup v-bind="args" v-slot="{ controlProps }">
				<N8nRadioGroup v-model="frequency" v-bind="controlProps">
					<N8nRadioGroupItem value="daily" label="Daily" />
					<N8nRadioGroupItem value="weekly" label="Weekly" />
				</N8nRadioGroup>
			</FormFieldGroup>
		`,
	}),
	args: {
		label: 'Frequency',
		hint: 'How often we send updates',
		required: false,
		labelVisibility: 'visible',
	},
} satisfies Story;

export const WithError = {
	render: Default.render,
	args: {
		...Default.args,
		required: true,
		error: 'Select a frequency',
	},
} satisfies Story;
