import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { expect, within } from 'storybook/test';

import N8nCallout from './Callout.vue';
import N8nLink from '../N8nLink';
import N8nMarkdown from '../N8nMarkdown';

const meta = {
	title: 'Core/Callout',
	tags: ['visual'],
	component: N8nCallout,
	argTypes: {
		theme: {
			control: 'select',
			options: ['info', 'secondary', 'success', 'warning', 'danger', 'custom'],
		},
		icon: { control: 'text' },
		default: { control: 'text' },
	},
	parameters: {
		docs: {
			description: {
				component: 'A highlighted information panel for announcements, tips, or warnings.',
			},
		},
		design: {
			type: 'figma',
			url: 'https://www.figma.com/file/tPpJvbrnHbP8C496cYuwyW/Node-pinning?node-id=15%3A5777',
		},
	},
} satisfies Meta<typeof N8nCallout>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
	render: (args) => ({
		components: { N8nCallout },
		setup() {
			return { args };
		},
		template: `
			<N8nCallout v-bind="args">
				{{ args.default }}
			</N8nCallout>
		`,
	}),
	args: {
		theme: 'success',
		default: 'This is a default callout.',
	},
};

export const Variants: Story = {
	render: () => ({
		components: { N8nCallout },
		template: `
			<div style="display: flex; flex-direction: column; gap: var(--spacing--xs);">
				<N8nCallout theme="info">This is an info callout.</N8nCallout>
				<N8nCallout theme="secondary">This is a secondary callout.</N8nCallout>
				<N8nCallout theme="success">This is a success callout.</N8nCallout>
				<N8nCallout theme="warning">This is a warning callout.</N8nCallout>
				<N8nCallout theme="danger">This is a danger callout.</N8nCallout>
				<N8nCallout theme="custom" icon="git-branch">This is a custom callout.</N8nCallout>
			</div>
		`,
	}),
	args: {
		theme: 'info',
	},
};

export const MarkdownContent: Story = {
	render: (args) => ({
		components: { N8nCallout, N8nMarkdown },
		setup() {
			return { args };
		},
		template: `
			<N8nCallout v-bind="args">
				<N8nMarkdown content="This is a **Markdown** callout. [Learn more](https://n8n.io)." />
			</N8nCallout>
		`,
	}),
	args: {
		theme: 'info',
	},
	async play({ canvasElement }) {
		const canvas = within(canvasElement);
		const text = canvas.getByRole('alert').querySelector('.n8n-text');
		await expect(text).not.toBeNull();
		if (!text) return;
		const fontSize = getComputedStyle(text).fontSize;
		await expect(getComputedStyle(canvas.getByRole('paragraph')).fontSize).toBe(fontSize);
		await expect(getComputedStyle(canvas.getByRole('link')).fontSize).toBe(fontSize);
	},
};

export const Custom: Story = {
	render: (args) => ({
		components: { N8nCallout, N8nLink },
		setup() {
			return { args };
		},
		template: `
			<N8nCallout v-bind="args">
				{{ args.default }}
				<template #actions>
					<N8nLink size="small">Do something!</N8nLink>
				</template>
			</N8nCallout>
		`,
	}),
	args: {
		theme: 'custom',
		icon: 'git-branch',
		default: 'This is a custom callout.',
	},
};

export const StretchedMessage: Story = {
	render: (args) => ({
		components: { N8nCallout, N8nLink },
		setup() {
			return { args };
		},
		template: `
			<div style="width: 560px">
				<N8nCallout v-bind="args">
					<div style="display: flex; justify-content: space-between; gap: var(--spacing--xs)">
						<span>{{ args.default }}</span>
						<N8nLink size="small">Undo</N8nLink>
					</div>
				</N8nCallout>
			</div>
		`,
	}),
	args: {
		theme: 'success',
		iconless: true,
		stretchMessage: true,
		default: 'Node updated to version 4.2',
	},
};
