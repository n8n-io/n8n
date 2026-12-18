import type { StoryFn } from '@storybook/vue3-vite';
import { action } from 'storybook/actions';

import N8nFormInputs from './FormInputs.vue';

export default {
	title: 'Core/FormInputs',
	tags: ['visual'],
	component: N8nFormInputs,
	argTypes: {},
	parameters: {
		backgrounds: { default: '--color--background--light-2' },
		docs: {
			description: {
				component: 'A form that renders its fields from a schema.',
			},
		},
	},
};

const methods = {
	onSubmit: action('submit'),
	onFormChange: action('form-change'),
};

const Template: StoryFn = (args) => ({
	setup: () => ({ args }),
	components: {
		N8nFormInputs,
	},
	template:
		'<div style="max-width: 420px;"><n8n-form-inputs v-bind="args" @submit="onSubmit" @change="onFormChange" /></div>',
	methods,
});

export const SchemaDriven = Template.bind({});
SchemaDriven.args = {
	columnView: true,
	inputs: [
		{
			name: 'email',
			properties: {
				label: 'Your Email',
				type: 'email',
				required: true,
				initialValue: 'test@test.com',
			},
		},
		{
			name: 'password',
			properties: {
				label: 'Your Password',
				type: 'password',
				required: true,
			},
		},
		{
			name: 'nickname',
			properties: {
				label: 'Your Nickname',
				placeholder: 'Monty',
			},
		},
		{
			name: 'opts',
			properties: {
				type: 'select',
				label: 'Opts',
				options: [
					{
						label: 'Opt1',
						value: 'opt1',
					},
					{
						label: 'Opt2',
						value: 'opt2',
					},
				],
			},
		},
	],
};

export const SchemaDrivenSmallTags = Template.bind({});
SchemaDrivenSmallTags.args = {
	columnView: true,
	tagSize: 'small',
	inputs: [
		{
			name: 'automationGoal',
			properties: {
				type: 'multi-select',
				label: 'What are you looking to automate?',
				options: [
					{
						label: 'Marketing',
						value: 'marketing',
					},
					{
						label: 'Sales',
						value: 'sales',
					},
					{
						label: 'Other',
						value: 'other',
					},
				],
			},
			initialValue: ['marketing', 'other'],
		},
	],
};
