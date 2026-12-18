import type { StoryFn } from '@storybook/vue3-vite';
import { action } from 'storybook/actions';

import AskAssistantButton from './AskAssistantButton.vue';

export default {
	title: 'Areas/Assistant/AskAssistantButton',
	tags: ['visual'],
	component: AskAssistantButton,
	argTypes: {},
};

const methods = {
	onClick: action('click'),
};

const Template: StoryFn = (args, { argTypes }) => ({
	setup: () => ({ args }),
	props: Object.keys(argTypes),
	components: {
		AskAssistantButton,
	},
	template: '<AskAssistantButton v-bind="args" @click="onClick" />',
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

export const Notifications = Template.bind({});
Notifications.args = {
	unreadCount: 1,
};
