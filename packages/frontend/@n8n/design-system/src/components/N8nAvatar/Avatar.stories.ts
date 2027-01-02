import type { Meta, StoryObj } from '@storybook/vue3-vite';

import N8nAvatar from './Avatar.vue';
import { AVATAR_SIZES } from './avatarSizes';
import { AVATAR_BACKGROUND_COLORS, AVATAR_VARIANTS } from '../../utils/avatar';

const sizes = Object.keys(AVATAR_SIZES);

const meta = {
	title: 'Core/Avatar',
	tags: ['visual'],
	component: N8nAvatar,
	argTypes: {
		size: {
			control: 'select',
			options: sizes,
		},
		variant: { control: 'select', options: AVATAR_VARIANTS },
		firstName: { control: 'text' },
		lastName: { control: 'text' },
	},
	parameters: {
		docs: {
			description: {
				component:
					'A user avatar component that renders profile images or initials in fixed sizes.',
			},
		},
	},
} satisfies Meta<typeof N8nAvatar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
	render: (args) => ({
		components: { N8nAvatar },
		setup() {
			return { args };
		},
		template: '<N8nAvatar v-bind="args" />',
	}),
	args: {
		firstName: 'Sunny',
		lastName: 'Side',
		size: 'medium',
	},
};

export const Sizes: Story = {
	render: () => ({
		components: { N8nAvatar },
		setup: () => ({ sizes }),
		template: `
			<div style="display: flex; gap: var(--spacing--xs); align-items: center; flex-wrap: wrap;">
				<N8nAvatar v-for="size in sizes" :key="size" first-name="Sunny" last-name="Side" :size="size" />
			</div>
		`,
	}),
};

export const GeneratedVariants: Story = {
	args: {
		firstName: 'Sunny',
		lastName: 'Side',
		seed: 'sunrise',
		size: 'xlarge',
	},
	render: (args) => ({
		components: { N8nAvatar },
		setup: () => ({ args, variants: AVATAR_VARIANTS }),
		template: `
			<div style="display: flex; gap: var(--spacing--xs); flex-wrap: wrap;">
				<N8nAvatar v-for="variant in variants" :key="variant" v-bind="args" :variant="variant" />
			</div>
		`,
	}),
};

export const TransparentPicture: Story = {
	args: {
		firstName: 'Sunny',
		lastName: 'Side',
		size: 'xlarge',
		backgroundColor: AVATAR_BACKGROUND_COLORS['pink-light'],
		src: `data:image/svg+xml,${encodeURIComponent(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><circle cx="48" cy="36" r="18"/><circle cx="48" cy="96" r="36"/></svg>',
		)}`,
	},
};
