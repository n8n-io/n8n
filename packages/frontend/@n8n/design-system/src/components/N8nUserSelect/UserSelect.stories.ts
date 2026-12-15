import type { StoryContext, StoryFn } from '@storybook/vue3-vite';
import { action } from 'storybook/actions';
import { expect, userEvent, waitFor, within } from 'storybook/test';

import N8nUserSelect from './UserSelect.vue';

export default {
	title: 'Core/UserSelect',
	component: N8nUserSelect,
	tags: ['visual'],
	argTypes: {},
	parameters: {
		docs: {
			description: { component: 'A user picker for selecting one or more users from a list.' },
		},
		backgrounds: { default: '--color--background--light-2' },
	},
};

const methods = {
	onChange: action('change'),
	onBlur: action('blur'),
	onFocus: action('focus'),
};

const Template: StoryFn = (args, { argTypes }) => ({
	setup: () => ({ args }),
	props: Object.keys(argTypes),
	components: {
		N8nUserSelect,
	},
	template:
		'<n8n-user-select v-bind="args" v-model="val" @change="onChange" @blur="onBlur" @focus="onFocus" />',
	methods,
	data() {
		return {
			val: '',
		};
	},
});

export const Default = Template.bind({});
Default.args = {
	users: [
		{
			id: '1',
			firstName: 'Sunny',
			lastName: 'Side',
			email: 'sunny@n8n.io',
		},
		{
			id: '2',
			firstName: 'Kobi',
			lastName: 'Dog',
			email: 'kobi@n8n.io',
		},
		{
			id: '3',
			email: 'invited@n8n.io',
		},
	],
	placeholder: 'Select user to transfer to',
	currentUserId: '1',
};
Default.parameters = {
	visual: {
		states: [{ name: 'focus', action: 'focus', selector: 'input' }],
	},
};

/*
 * Open state for the visual tests. The dropdown teleports to `body`, so the
 * screenshot is of the full viewport.
 */
export const DefaultOpen = Template.bind({});
DefaultOpen.args = Default.args;
DefaultOpen.parameters = { visual: { target: 'viewport' } };
DefaultOpen.play = async ({ canvasElement }: StoryContext) => {
	await userEvent.click(within(canvasElement).getByRole('combobox'));
	await waitFor(
		async () => await expect(within(document.body).getByText('Kobi Dog')).toBeVisible(),
	);
};

export const Sizes: StoryFn = () => ({
	components: { N8nUserSelect },
	data() {
		return {
			val: '',
			users: Default.args?.users,
		};
	},
	template: `
		<div style="display: flex; flex-direction: column; gap: 12px; max-width: 320px;">
			<n8n-user-select v-model="val" :users="users" size="mini" placeholder="Mini" />
			<n8n-user-select v-model="val" :users="users" size="small" placeholder="Small" />
			<n8n-user-select v-model="val" :users="users" size="medium" placeholder="Medium" />
			<n8n-user-select v-model="val" :users="users" size="large" placeholder="Large" />
		</div>
	`,
});
