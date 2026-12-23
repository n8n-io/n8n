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

/** Shows the component at more than one font size. Preview and edit mode must keep the same baseline. */
export const FontSizes: StoryFn = () => ({
	components: { InlineTextEdit },
	setup: () => ({
		sizes: ['--font-size--2xs', '--font-size--sm', '--font-size--md', '--font-size--xl'],
	}),
	template: `
		<div style="display: flex; flex-direction: column; gap: var(--spacing--md);">
			<div
				v-for="size in sizes"
				:key="size"
				:style="{ fontSize: 'var(' + size + ')', display: 'flex', alignItems: 'baseline', gap: 'var(--spacing--xs)' }"
			>
				<span>{{ size }}</span>
				<InlineTextEdit model-value="Workflow name" />
			</div>
		</div>
	`,
});
