import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { ref } from 'vue';

import N8nItem from './Item.vue';
import N8nItemGroup from './ItemGroup.vue';
import N8nButton from '../N8nButton';
import N8nCodeBlock from '../N8nCodeBlock';
import N8nIcon from '../N8nIcon';
import N8nIconButton from '../N8nIconButton';
import N8nInput from '../N8nInput';
import N8nSettingsRowConfigure from '../N8nSettingsRowConfigure';
import N8nSwitch from '../N8nSwitch';
import N8nText from '../N8nText';

const meta = {
	title: 'Core/Item',
	tags: ['visual'],
	component: N8nItem,
	argTypes: {
		orientation: { control: 'select', options: ['horizontal', 'vertical', 'auto'] },
		size: { control: 'select', options: ['small', 'medium'] },
		actionsVisibility: { control: 'select', options: ['always', 'hover'] },
		descriptionLines: { control: 'select', options: [1, 2, 3] },
		title: { control: 'text' },
		description: { control: 'text' },
	},
	args: {
		title: 'Instance ID',
		description: 'Share this ID with support when you report a problem.',
		orientation: 'horizontal',
		size: 'medium',
		actionsVisibility: 'always',
		descriptionLines: 2,
	},
	parameters: {
		docs: {
			description: {
				component:
					'A row with an optional leading visual, a title and description, and optional trailing actions. `N8nItemGroup` stacks items in a bordered surface and draws the dividers. Settings pages use `N8nSettingsRow`, which builds on this component. Set the width of the actions with the `--n8n-item--actions-width` and `--n8n-item--actions-max-width` CSS variables.',
			},
		},
	},
} satisfies Meta<typeof N8nItem>;

export default meta;
type Story = StoryObj<typeof meta>;

const frame = (inner: string) => `<div style="width: 100%; max-width: 45rem;">${inner}</div>`;

export const Default: Story = {
	render: (args) => ({
		components: { N8nItem, N8nItemGroup, N8nButton },
		setup: () => ({ args }),
		template: frame(`
			<N8nItemGroup>
				<N8nItem v-bind="args">
					<template #actions>
						<N8nButton variant="outline" size="medium" icon="copy" label="Copy" />
					</template>
				</N8nItem>
			</N8nItemGroup>
		`),
	}),
};

export const ListOfRecords: Story = {
	name: 'List of records',
	render: () => ({
		components: { N8nItem, N8nItemGroup, N8nButton, N8nIcon },
		setup: () => ({
			workflows: [
				{ id: '1', name: 'Sync CRM contacts', status: 'Changes not published', icon: 'clock' },
				{ id: '2', name: 'Daily Slack digest', status: 'Publish failed', icon: 'triangle-alert' },
				{ id: '3', name: 'Invoice reminders', status: 'Changes not published', icon: 'clock' },
			],
		}),
		template: frame(`
			<N8nItemGroup as="ul">
				<N8nItem
					v-for="workflow in workflows"
					:key="workflow.id"
					:title="workflow.name"
					:description="workflow.status"
				>
					<template #media><N8nIcon :icon="workflow.icon" size="large" /></template>
					<template #actions>
						<N8nButton variant="outline" size="medium" label="Open" />
					</template>
				</N8nItem>
			</N8nItemGroup>
		`),
	}),
};

export const WithControls: Story = {
	name: 'With controls',
	render: () => ({
		components: { N8nItem, N8nItemGroup, N8nSwitch, N8nInput },
		setup: () => ({ enabled: ref(true), name: ref('Production') }),
		template: frame(`
			<N8nItemGroup>
				<N8nItem title="Typing indicator" description="Show that the agent is typing while it works.">
					<template #actions><N8nSwitch v-model="enabled" aria-label="Typing indicator" /></template>
				</N8nItem>
				<N8nItem
					title="Environment name"
					description="Shown in the header of every workflow."
					style="--n8n-item--actions-width: 50%"
				>
					<template #actions>
						<N8nInput v-model="name" size="medium" aria-label="Environment name" />
					</template>
				</N8nItem>
			</N8nItemGroup>
		`),
	}),
};

export const Interactive: Story = {
	parameters: {
		visual: {
			states: [
				{ name: 'hover', action: 'hover', selector: '[data-item-title]' },
				{ name: 'focus', action: 'focus', selector: '[data-item-title] button' },
			],
		},
		docs: {
			description: {
				story:
					'Put a link or a button in the `title` slot. It covers the whole item, so a click anywhere on the item activates it. Controls in the `actions` slot stay separate.',
			},
		},
	},
	render: () => ({
		components: { N8nItem, N8nItemGroup, N8nSettingsRowConfigure, N8nIconButton, N8nText },
		setup: () => ({ clicks: ref(0) }),
		template: frame(`
			<N8nItemGroup>
				<N8nItem description="Workflows that MCP clients can run.">
					<template #title>
						<button type="button" @click="clicks++">
							<N8nText bold step="sm" color="text-dark">Workflows exposed</N8nText>
						</button>
					</template>
					<template #actions><N8nSettingsRowConfigure :value="\`\${clicks} clicks\`" /></template>
				</N8nItem>
				<N8nItem description="Opens in a new tab.">
					<template #title>
						<a href="https://docs.n8n.io" target="_blank" rel="noopener">
							<N8nText bold step="sm" color="text-dark">n8n documentation</N8nText>
						</a>
					</template>
					<template #actions>
						<N8nIconButton variant="ghost" icon="ellipsis" aria-label="More actions" />
					</template>
				</N8nItem>
				<N8nItem title="Not interactive" description="No link or button in the title." />
			</N8nItemGroup>
		`),
	}),
};

export const ActionsOnHover: Story = {
	name: 'Actions on hover',
	parameters: {
		visual: { states: [{ name: 'hover', action: 'hover', selector: '[data-item-title]' }] },
	},
	render: () => ({
		components: { N8nItem, N8nItemGroup, N8nButton },
		template: frame(`
			<N8nItemGroup>
				<N8nItem title="Claude Desktop" description="Connected 2 days ago" actions-visibility="hover">
					<template #actions><N8nButton variant="ghost" size="medium" label="Revoke" /></template>
				</N8nItem>
				<N8nItem title="Cursor" description="Connected 5 days ago" actions-visibility="hover">
					<template #actions><N8nButton variant="ghost" size="medium" label="Revoke" /></template>
				</N8nItem>
			</N8nItemGroup>
		`),
	}),
};

export const ActionsWidth: Story = {
	name: 'Actions width',
	parameters: {
		docs: {
			description: {
				story:
					'By default the actions size to their content, up to 50%. Set `--n8n-item--actions-width` to make them fill a width. Set `--n8n-item--actions-max-width` to change the cap. The vertical orientation ignores both.',
			},
		},
	},
	render: () => ({
		components: { N8nItem, N8nItemGroup, N8nInput },
		template: frame(`
			<N8nItemGroup>
				<N8nItem title="Auto (default)" description="The actions size to their content.">
					<template #actions><N8nInput size="medium" placeholder="Value" aria-label="Auto" /></template>
				</N8nItem>
				<N8nItem title="50%" description="--n8n-item--actions-width: 50%" style="--n8n-item--actions-width: 50%">
					<template #actions><N8nInput size="medium" placeholder="Value" aria-label="50%" /></template>
				</N8nItem>
				<N8nItem
					title="12rem"
					description="--n8n-item--actions-width: 12rem"
					style="--n8n-item--actions-width: 12rem"
				>
					<template #actions><N8nInput size="medium" placeholder="Value" aria-label="12rem" /></template>
				</N8nItem>
			</N8nItemGroup>
		`),
	}),
};

/** `auto` stacks the actions below the content when the item is narrower than 34.5rem. */
export const AutoOrientation: Story = {
	render: () => ({
		components: { N8nItem, N8nItemGroup, N8nInput, N8nSwitch },
		template: `
			<div style="display: flex; flex-direction: column; gap: var(--spacing--lg);">
				<div v-for="width in ['45rem', '28rem']" :key="width" :style="{ width }">
					<N8nItemGroup>
						<N8nItem
							orientation="auto"
							title="Model"
							description="The model that answers in this conversation."
							style="--n8n-item--actions-width: 17.5rem"
						>
							<template #actions>
								<N8nInput model-value="gpt-5" style="width: 100%" />
							</template>
						</N8nItem>
						<N8nItem
							orientation="auto"
							title="Prompt caching"
							description="Reuse the system prompt between turns."
						>
							<template #actions>
								<N8nSwitch :model-value="true" />
							</template>
						</N8nItem>
					</N8nItemGroup>
				</div>
			</div>
		`,
	}),
};

export const Vertical: Story = {
	render: () => ({
		components: { N8nItem, N8nItemGroup, N8nCodeBlock },
		template: frame(`
			<N8nItemGroup divider="none">
				<N8nItem
					orientation="vertical"
					title="Install the server"
					description="Run this command in your terminal."
				>
					<template #actions><N8nCodeBlock code="npx -y supergateway --sse https://example.n8n.cloud/mcp" /></template>
				</N8nItem>
			</N8nItemGroup>
		`),
	}),
};

export const PlainGroup: Story = {
	render: () => ({
		components: { N8nItem, N8nItemGroup, N8nSwitch },
		template: frame(`
			<N8nItemGroup variant="plain">
				<N8nItem title="Monthly limit" description="The group has no border or background.">
					<template #actions><N8nSwitch aria-label="Monthly limit" /></template>
				</N8nItem>
				<N8nItem title="Session limit" description="The group still draws the dividers.">
					<template #actions><N8nSwitch aria-label="Session limit" /></template>
				</N8nItem>
			</N8nItemGroup>
		`),
	}),
};

export const Sizes: Story = {
	render: () => ({
		components: { N8nItem, N8nItemGroup, N8nSwitch },
		template: frame(`
			<div style="display: flex; flex-direction: column; gap: var(--spacing--sm);">
				<N8nItemGroup>
					<N8nItem size="medium" title="Medium" description="Matches the settings row.">
						<template #actions><N8nSwitch aria-label="Medium" /></template>
					</N8nItem>
				</N8nItemGroup>
				<N8nItemGroup>
					<N8nItem size="small" title="Small" description="For dense lists.">
						<template #actions><N8nSwitch aria-label="Small" /></template>
					</N8nItem>
				</N8nItemGroup>
			</div>
		`),
	}),
};

export const DescriptionTruncation: Story = {
	name: 'Description truncation',
	render: () => ({
		components: { N8nItem, N8nItemGroup },
		template: frame(`
			<N8nItemGroup>
				<N8nItem
					v-for="lines in [1, 2, 3]"
					:key="lines"
					:title="\`\${lines} line(s)\`"
					:description-lines="lines"
					description="This description is long on purpose. It wraps onto more lines than the clamp allows, so the item cuts it with an ellipsis. Hover the text to read all of it in a tooltip. Keep real descriptions short and link to the docs for more detail."
				/>
			</N8nItemGroup>
		`),
	}),
};

export const CustomSlots: Story = {
	name: 'Custom slots',
	render: () => ({
		components: { N8nItem, N8nItemGroup, N8nText, N8nIcon },
		template: frame(`
			<N8nItemGroup>
				<N8nItem description="The title slot replaces the title prop and its text style.">
					<template #title>
						<N8nText bold step="sm" color="text-dark">Engine type</N8nText>
						<N8nIcon icon="info" size="small" />
					</template>
				</N8nItem>
				<N8nItem>
					<template #content>
						<N8nText bold step="sm" color="text-dark">Content slot</N8nText>
						<N8nText step="sm" color="text-light">
							Replaces the title and the description. Text wraps, and a
							<a href="https://docs.n8n.io" target="_blank" rel="noopener">link</a>
							stays an ordinary link.
						</N8nText>
					</template>
				</N8nItem>
				<N8nItem title="Custom description">
					<template #description>
						<N8nText step="sm" color="warning">Changes apply after you publish.</N8nText>
					</template>
				</N8nItem>
				<N8nItem>
					<N8nText step="sm" color="text-light">
						The default slot replaces the media, the content and the actions.
					</N8nText>
				</N8nItem>
			</N8nItemGroup>
		`),
	}),
};
