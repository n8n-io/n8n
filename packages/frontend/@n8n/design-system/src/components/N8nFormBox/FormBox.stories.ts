import type { StoryFn } from '@storybook/vue3-vite';
import { action } from 'storybook/actions';

import N8nFormBox from './FormBox.vue';

export default {
	title: 'Core/FormBox',
	tags: ['visual'],
	component: N8nFormBox,
	argTypes: {},
	parameters: {
		backgrounds: { default: '--color--background--light-2' },
		docs: {
			description: {
				component: 'A framed form with a title, a submit button, and an optional link.',
			},
		},
	},
};

const methods = {
	onFormBoxSubmit: action('formbox-submit'),
	onFormBoxUpdate: action('formbox-update'),
};

const Template: StoryFn = (args) => ({
	setup: () => ({ args }),
	components: {
		N8nFormBox,
	},
	template:
		'<div style="max-width: 540px;"><n8n-form-box v-bind="args" @submit="onFormBoxSubmit" @update="onFormBoxUpdate" /></div>',
	methods,
});

export const FramedForm = Template.bind({});
FramedForm.parameters = {
	visual: {
		states: [
			{ name: 'hover', action: 'hover', selector: 'button' },
			{ name: 'focus', action: 'focus', selector: 'input' },
		],
	},
};
FramedForm.args = {
	title: 'Form title',
	inputs: [
		{
			name: 'email',
			properties: {
				label: 'Your Email',
				type: 'email',
				required: true,
				validationRules: [{ name: 'VALID_EMAIL' }],
			},
		},
		{
			name: 'message',
			properties: {
				label: 'Please contact someone someday.',
				type: 'text',
			},
		},
		{
			name: 'password',
			properties: {
				label: 'Your Password',
				type: 'password',
				required: true,
				validationRules: [{ name: 'DEFAULT_PASSWORD_RULES' }],
			},
		},
	],
	buttonText: 'Action',
	redirectText: 'Go somewhere',
	redirectLink: 'https://n8n.io',
};
