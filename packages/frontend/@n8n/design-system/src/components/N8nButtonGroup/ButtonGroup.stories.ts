import type { Meta, StoryObj } from '@storybook/vue3-vite';

import N8nButtonGroup from './ButtonGroup.vue';
import N8nButton from '../N8nButton/Button.vue';
import type { DropdownMenuItemProps } from '../N8nDropdownMenu/DropdownMenu.types';
import DropdownMenu from '../N8nDropdownMenu/DropdownMenu.vue';
import N8nIcon from '../N8nIcon/Icon.vue';

const meta = {
	title: 'Core/ButtonGroup',
	component: N8nButtonGroup,
	parameters: {
		docs: {
			description: {
				component:
					'Layout wrapper that joins related buttons into one control, for example a split button. Children keep their own variant and size.',
			},
			source: { type: 'dynamic' },
		},
	},
} satisfies Meta<typeof N8nButtonGroup>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
	render: () => ({
		components: { N8nButtonGroup, N8nButton },
		template: `
			<N8nButtonGroup aria-label="Text alignment">
				<N8nButton variant="outline">Left</N8nButton>
				<N8nButton variant="outline">Center</N8nButton>
				<N8nButton variant="outline">Right</N8nButton>
			</N8nButtonGroup>
		`,
	}),
};

export const SplitButton: Story = {
	render: () => ({
		components: { N8nButtonGroup, N8nButton, N8nIcon, DropdownMenu },
		setup() {
			const items: Array<DropdownMenuItemProps<string>> = [
				{ id: 'staging', label: 'Publish to staging' },
				{ id: 'schedule', label: 'Schedule publish' },
			];
			return { items, variants: ['solid', 'brand', 'outline'] };
		},
		template: `
			<div style="display: flex; flex-direction: column; gap: 12px;">
				<N8nButtonGroup v-for="variant in variants" :key="variant" aria-label="Publish">
					<N8nButton :variant="variant">Publish</N8nButton>
					<DropdownMenu :items="items">
						<template #trigger>
							<N8nButton :variant="variant" aria-label="More publish options">
								<N8nIcon icon="chevron-down" size="small" />
							</N8nButton>
						</template>
					</DropdownMenu>
				</N8nButtonGroup>
			</div>
		`,
	}),
};

export const Sizes: Story = {
	render: () => ({
		components: { N8nButtonGroup, N8nButton },
		setup() {
			return { sizes: ['xsmall', 'small', 'medium', 'large', 'xlarge'] };
		},
		template: `
			<div style="display: flex; flex-direction: column; gap: 12px;">
				<N8nButtonGroup v-for="size in sizes" :key="size" :aria-label="size">
					<N8nButton variant="outline" :size="size">One</N8nButton>
					<N8nButton variant="outline" :size="size">Two</N8nButton>
					<N8nButton variant="outline" :size="size">Three</N8nButton>
				</N8nButtonGroup>
			</div>
		`,
	}),
};

export const WithDisabled: Story = {
	render: () => ({
		components: { N8nButtonGroup, N8nButton },
		template: `
			<N8nButtonGroup aria-label="Pages">
				<N8nButton variant="outline">Previous</N8nButton>
				<N8nButton variant="outline" disabled>Current</N8nButton>
				<N8nButton variant="outline">Next</N8nButton>
			</N8nButtonGroup>
		`,
	}),
};
