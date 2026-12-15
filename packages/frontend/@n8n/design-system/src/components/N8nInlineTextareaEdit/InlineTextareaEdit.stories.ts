import type { StoryFn } from '@storybook/vue3-vite';

import InlineTextareaEdit from './InlineTextareaEdit.vue';

export default {
	title: 'Core/InlineTextareaEdit',
	component: InlineTextareaEdit,

	parameters: {
		docs: {
			description: {
				component:
					'An in-place editor for a text of several lines. It toggles between read and edit modes.',
			},
		},
	},
};

const Template: StoryFn = (args, { argTypes }) => ({
	setup: () => ({ args }),
	props: Object.keys(argTypes),
	components: {
		InlineTextareaEdit,
	},
	template: '<InlineTextareaEdit v-bind="args" />',
});

export const Default = Template.bind({});
Default.args = {
	modelValue: 'Customer support: refunds and pricing.\nAgents search it for refund questions.',
	placeholder: 'Add a description',
	ariaLabel: 'Description',
	hint: 'Agents read this to decide when to search the collection.',
};

export const Placeholder = Template.bind({});
Placeholder.args = {
	modelValue: '',
	placeholder: 'Add a description',
	ariaLabel: 'Description',
};
