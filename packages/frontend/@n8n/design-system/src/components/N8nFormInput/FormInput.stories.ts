import type { StoryFn } from '@storybook/vue3-vite';
import { action } from 'storybook/actions';

import N8nFormInput from './FormInput.vue';

export default {
	title: 'Core/FormInput',
	tags: ['visual'],
	component: N8nFormInput,
	argTypes: {},
	parameters: {
		backgrounds: { default: '--color--background--light-2' },
		docs: {
			description: {
				component: 'A single form field that captures and validates user input.',
			},
		},
	},
};

const methods = {
	onUpdateModelValue: action('update:modelValue'),
	onFocus: action('focus'),
	onChange: action('change'),
};

const SingleFieldTemplate: StoryFn = (args, { argTypes }) => ({
	setup: () => ({ args }),
	props: Object.keys(argTypes),
	components: {
		N8nFormInput,
	},
	template: `
		<div style="max-width: 420px;">
			<n8n-form-input
				v-bind="args"
				v-model="val"
				@update:modelValue="onUpdateModelValue"
				@change="onChange"
				@focus="onFocus"
			/>
		</div>
	`,
	methods,
	data() {
		return {
			val: '',
		};
	},
});

export const Default = SingleFieldTemplate.bind({});
Default.args = {
	label: 'Label',
	placeholder: 'placeholder',
};
Default.parameters = {
	visual: {
		states: [
			{ name: 'hover', action: 'hover', selector: 'input' },
			{ name: 'focus', action: 'focus', selector: 'input' },
		],
	},
};

export const WithError = SingleFieldTemplate.bind({});
WithError.args = {
	...Default.args,
	required: true,
	showValidationWarnings: true,
};
