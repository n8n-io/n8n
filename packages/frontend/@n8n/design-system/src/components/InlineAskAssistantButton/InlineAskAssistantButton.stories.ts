import type { StoryFn } from '@storybook/vue3-vite';
import { action } from 'storybook/actions';

import InlineAskAssistantButton from './InlineAskAssistantButton.vue';

export default {
	title: 'Areas/Assistant/InlineAskAssistantButton',
	tags: ['visual'],
	component: InlineAskAssistantButton,
	argTypes: {},
};

const methods = {
	onClick: action('click'),
};

const Template: StoryFn = (args, { argTypes }) => ({
	setup: () => ({ args }),
	props: Object.keys(argTypes),
	components: {
		InlineAskAssistantButton,
	},
	template: '<InlineAskAssistantButton v-bind="args" @click="onClick" />',
	methods,
});

export const Default = Template.bind({});
Default.parameters = {
	visual: {
		states: [
			{ name: 'hover', action: 'hover', selector: 'button' },
			{ name: 'focus', action: 'focus', selector: 'button' },
		],
	},
};

export const AskedButton = Template.bind({});
AskedButton.args = {
	asked: true,
};

export const Sizes: StoryFn = () => ({
	components: { InlineAskAssistantButton },
	template: `
		<div style="display: flex; gap: 16px; align-items: center;">
			<InlineAskAssistantButton size="small" />
			<InlineAskAssistantButton size="medium" />
		</div>
	`,
});

export const Static = Template.bind({});
Static.args = { static: true };
