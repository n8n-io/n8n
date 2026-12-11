import type { StoryFn } from '@storybook/vue3-vite';

import InlineTextEdit from './InlineTextEdit.vue';

export default {
	title: 'Core/InlineTextEdit',
	tags: ['visual'],
	component: InlineTextEdit,

	parameters: {
		docs: {
			description: {
				component: 'An in-place text editor that toggles between read and edit modes.',
			},
		},
	},
};

const Template: StoryFn = (args, { argTypes }) => ({
	setup: () => ({ args }),
	props: Object.keys(argTypes),
	components: {
		InlineTextEdit,
	},
	template: '<InlineTextEdit v-bind="args" />',
});

export const Default = Template.bind({});
Default.args = {
	modelValue: 'Test',
};
Default.parameters = {
	visual: {
		states: [
			{ name: 'hover', action: 'hover', selector: '[class*="inlineRenameArea"]' },
			{ name: 'focus', action: 'focus', selector: '[class*="inlineRenameArea"]' },
		],
	},
};

export const placeholder = Template.bind({});
placeholder.args = {
	modelValue: '',
	placeholder: 'Enter workflow name',
};
