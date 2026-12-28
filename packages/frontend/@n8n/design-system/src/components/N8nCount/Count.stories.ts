import type { Meta, StoryObj } from '@storybook/vue3-vite';

import N8nCount from './Count.vue';

const meta = {
	title: 'Core/Count',
	tags: ['visual'],
	component: N8nCount,
	args: { count: 3 },
	argTypes: {
		count: { control: 'number' },
	},
	parameters: {
		docs: {
			description: {
				component: 'A compact, non-interactive indicator for a numeric count.',
			},
		},
	},
} satisfies Meta<typeof N8nCount>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Values: Story = {
	render: () => ({
		components: { N8nCount },
		template: `
			<div style="display: flex; gap: var(--spacing--xs); align-items: center">
				<N8nCount :count="0" />
				<N8nCount :count="7" />
				<N8nCount :count="42" />
				<N8nCount :count="1280" />
			</div>
		`,
	}),
};
