/* eslint-disable @typescript-eslint/naming-convention */
import type { StoryContext, StoryFn } from '@storybook/vue3-vite';
import { expect, userEvent, waitFor } from 'storybook/test';

import N8nUserStack from './UserStack.vue';

export default {
	title: 'Core/UserStack',
	component: N8nUserStack,
	tags: ['visual'],

	parameters: {
		docs: {
			description: { component: 'An overlapping avatar stack for displaying multiple users.' },
		},
	},
};

const Template: StoryFn = (args) => ({
	setup: () => ({ args }),
	components: {
		N8nUserStack,
	},
	template: '<N8nUserStack v-bind="args" />',
});

export const Default = Template.bind({});
Default.args = {
	currentUserEmail: 'sunny@n8n.io',
	users: {
		Owners: [
			{
				id: '1',
				firstName: 'Sunny',
				lastName: 'Side',
				fullName: 'Sunny Side',
				email: 'sunny@n8n.io',
				isDefaultUser: false,
				isPendingUser: false,
				isOwner: true,
				signInType: 'email',
				disabled: false,
			},
			{
				id: '2',
				firstName: 'Kobi',
				lastName: 'Dog',
				fullName: 'Kobi Dog',
				email: 'kobi@n8n.io',
				isDefaultUser: false,
				isPendingUser: false,
				isOwner: false,
				signInType: 'ldap',
				disabled: true,
			},
		],
		'Other users': [
			{
				id: '3',
				firstName: 'John',
				lastName: 'Doe',
				fullName: 'John Doe',
				email: 'john@n8n.io',
				isDefaultUser: false,
				isPendingUser: false,
				isOwner: false,
				signInType: 'email',
				disabled: false,
			},
			{
				id: '4',
				firstName: 'Jane',
				lastName: 'Doe',
				fullName: 'Jane Doe',
				email: 'jane@n8n.io',
				isDefaultUser: false,
				isPendingUser: false,
				isOwner: false,
				signInType: 'ldap',
				disabled: true,
			},
			{
				id: '5',
				firstName: 'Test',
				lastName: 'User',
				fullName: 'Test User',
				email: 'test@n8n.io',
				isDefaultUser: false,
				isPendingUser: true,
				isOwner: false,
				signInType: 'email',
				disabled: false,
			},
		],
		'Empty Group': [],
	},
};

/*
 * Open state for the visual tests. The hover card opens after a delay and
 * teleports to `body`, so wait for it and take the full viewport.
 */
export const DefaultOpen = Template.bind({});
DefaultOpen.args = Default.args;
DefaultOpen.parameters = { visual: { target: 'viewport' } };
DefaultOpen.play = async ({ canvasElement }: StoryContext) => {
	const avatars = canvasElement.querySelector('[data-test-id="user-stack-avatars"]');
	if (!avatars) throw new Error('UserStack: no element with data-test-id "user-stack-avatars".');
	await userEvent.hover(avatars);
	await waitFor(
		async () =>
			await expect(document.body.querySelector('[data-test-id="user-stack-list"]')).toBeVisible(),
	);
};

export const SingleGroup = Template.bind({});
SingleGroup.args = {
	currentUserEmail: 'sunny@n8n.io',
	users: {
		Owners: [
			{
				id: '1',
				firstName: 'Sunny',
				lastName: 'Side',
				fullName: 'Sunny Side',
				email: 'sunny@n8n.io',
				isDefaultUser: false,
				isPendingUser: false,
				isOwner: true,
				signInType: 'email',
				disabled: false,
			},
			{
				id: '2',
				firstName: 'Kobi',
				lastName: 'Dog',
				fullName: 'Kobi Dog',
				email: 'kobi@n8n.io',
				isDefaultUser: false,
				isPendingUser: false,
				isOwner: false,
				signInType: 'ldap',
				disabled: true,
			},
			{
				id: '4',
				firstName: 'Jane',
				lastName: 'Doe',
				fullName: 'Jane Doe',
				email: 'jane@n8n.io',
				isDefaultUser: false,
				isPendingUser: false,
				isOwner: false,
				signInType: 'ldap',
				disabled: true,
			},
			{
				id: '5',
				firstName: 'Test',
				lastName: 'User',
				fullName: 'Test User',
				email: 'test@n8n.io',
				isDefaultUser: false,
				isPendingUser: true,
				isOwner: false,
				signInType: 'email',
				disabled: false,
			},
		],
	},
};

export const NoCutoff = Template.bind({});
NoCutoff.args = {
	currentUserEmail: 'sunny@n8n.io',
	users: {
		Owners: [
			{
				id: '1',
				firstName: 'Sunny',
				lastName: 'Side',
				fullName: 'Sunny Side',
				email: 'sunny@n8n.io',
				isDefaultUser: false,
				isPendingUser: false,
				isOwner: true,
				signInType: 'email',
				disabled: false,
			},
			{
				id: '2',
				firstName: 'Kobi',
				lastName: 'Dog',
				fullName: 'Kobi Dog',
				email: 'kobi@n8n.io',
				isDefaultUser: false,
				isPendingUser: false,
				isOwner: false,
				signInType: 'ldap',
				disabled: true,
			},
			{
				id: '3',
				firstName: 'John',
				lastName: 'Doe',
				fullName: 'John Doe',
				email: 'john@n8n.io',
				isDefaultUser: false,
				isPendingUser: false,
				isOwner: false,
				signInType: 'email',
				disabled: false,
			},
		],
	},
};

export const Sizes: StoryFn = () => ({
	components: { N8nUserStack },
	setup() {
		return {
			sizes: ['xxsmall', 'xsmall', 'small', 'medium', 'large'],
			args: Default.args,
		};
	},
	template: `
		<div style="display: flex; gap: 16px; align-items: center; flex-wrap: wrap;">
			<N8nUserStack v-for="size in sizes" :key="size" v-bind="args" :size="size" />
		</div>
	`,
});
