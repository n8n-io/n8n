import type { StoryFn } from '@storybook/vue3-vite';

import N8nUserInfo from './UserInfo.vue';

export default {
	title: 'Core/UserInfo',
	component: N8nUserInfo,
	tags: ['visual'],
	parameters: {
		docs: {
			description: {
				component: 'A user identity display combining avatar, name, and supporting details.',
			},
		},
		backgrounds: { default: '--color--background--light-2' },
	},
};

const Template: StoryFn = (args, { argTypes }) => ({
	setup: () => ({ args }),
	props: Object.keys(argTypes),
	components: {
		N8nUserInfo,
	},
	template: '<n8n-user-info v-bind="args" />',
});

export const Default = Template.bind({});
Default.args = {
	firstName: 'Oscar',
	lastName: 'Wilde',
	email: 'test@n8n.io',
};

export const Current = Template.bind({});
Current.args = {
	firstName: 'Ham',
	lastName: 'Sam',
	email: 'test@n8n.io',
	isCurrentUser: true,
};

export const Invited = Template.bind({});
Invited.args = {
	email: 'test@n8n.io',
	isPendingUser: true,
};

export const WithoutAvatar = Template.bind({});
WithoutAvatar.args = {
	firstName: 'Oscar',
	lastName: 'Wilde',
	email: 'test@n8n.io',
	hideAvatar: true,
};
