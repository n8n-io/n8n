import type { StoryFn } from '@storybook/vue3-vite';
import { action } from 'storybook/actions';
import { computed, markRaw, ref, type Component } from 'vue';

import N8nEmptyState from './EmptyState.vue';
import N8nDataTableServer, { type TableHeader } from '../N8nDataTableServer';
import N8nInput from '../N8nInput';
import N8nLink from '../N8nLink';
import N8nText from '../N8nText';

export default {
	title: 'Core/EmptyState',
	tags: ['visual'],
	component: N8nEmptyState,
	argTypes: {
		calloutTheme: {
			control: {
				type: 'select',
			},
			options: ['info', 'success', 'warning', 'danger', 'custom'],
		},
	},
	parameters: {
		docs: {
			description: {
				component: 'A card-like empty-state container with title, description, and action areas.',
			},
		},
		backgrounds: { default: '--color--background--light-2' },
	},
};

const methods = {
	onClick: action('click'),
};

const DefaultTemplate: StoryFn = (args, { argTypes }) => ({
	setup: () => ({ args }),
	props: Object.keys(argTypes),
	components: {
		N8nEmptyState,
	},
	template: '<n8n-empty-state v-bind="args" @click="onClick" />',
	methods,
});

export const EmptyState = DefaultTemplate.bind({});
EmptyState.args = {
	icon: { type: 'emoji', value: '😿' },
	heading: 'Headline you need to know',
	description:
		'Long description that you should know something is the way it is because of how it is. ',
	buttonText: 'Do something',
};

export const EmptyStateWithIcon = DefaultTemplate.bind({});
EmptyStateWithIcon.args = {
	icon: { type: 'icon', value: 'tree-pine' },
	heading: 'Create your first workflow',
	description: 'Get started by creating a new workflow to automate your tasks.',
	buttonText: 'Create Workflow',
};

// Demonstrates that the side cards accept custom Vue components alongside icon names.
const DemoBrandMark: Component = markRaw({
	name: 'DemoBrandMark',
	template: `
		<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" style="width: 1em; height: 1em; flex: 0 0 auto;">
			<circle cx="12" cy="12" r="10" fill="#D97757" />
			<path d="M8 12h8M12 8v8" stroke="#fff" stroke-width="2" stroke-linecap="round" />
		</svg>
	`,
});

export const EmptyStateWithIconCards = DefaultTemplate.bind({});
// Out of the visual tests: the side cards swap their icons on a real timer after mount, so the
// screenshot depends on the render speed. `EmptyStateWithStaticIconCards` shows the same cards.
EmptyStateWithIconCards.tags = ['!visual'];
EmptyStateWithIconCards.args = {
	icon: {
		type: 'cards',
		center: 'mcp',
		sides: [DemoBrandMark, 'code', 'terminal', 'bot', 'sparkles', 'globe'],
	},
	heading: 'Connect AI assistants to build and run workflows',
	description:
		'Let MCP clients like Claude Code and Cursor build, run, and iterate on workflows in your instance.',
	buttonText: 'Enable MCP access',
};
EmptyStateWithIconCards.parameters = {
	docs: {
		description: {
			story:
				'The `cards` icon variant renders a fanned trio of bordered cards above the heading: the raised centre card carries the static icon of the feature or settings page the empty state belongs to (`center`), while the two tilted side cards cycle through `sides` with a fade+blur swap. The first swap lands shortly after mount and the two sides then alternate every 1.5s, so each card holds its icon for 3s. Side icons accept registered icon names, any Lucide icon name, or custom Vue components (e.g. inlined brand marks) — this story mixes a custom SVG mark with built-in icons. Cycling is skipped when fewer than three side icons are provided or when the user prefers reduced motion. The tiles follow the theme; when the side icons are fixed-colour brand marks, set `--empty-state-icon-cards--tile-background` and `--empty-state-icon-cards--tile-color` on an ancestor to pin them to a light surface for the dark theme. The trio is also exported on its own as `N8nEmptyStateIconCards` for compact empty states that do not need the dashed container.',
		},
	},
};

export const EmptyStateWithStaticIconCards = DefaultTemplate.bind({});
EmptyStateWithStaticIconCards.args = {
	icon: {
		type: 'cards',
		center: 'mcp',
		sides: ['code', 'terminal'],
		animated: false,
	},
	heading: 'Connect AI assistants to build and run workflows',
	description:
		'Let MCP clients like Claude Code and Cursor build, run, and iterate on workflows in your instance.',
	buttonText: 'Enable MCP access',
};
EmptyStateWithStaticIconCards.parameters = {
	docs: {
		description: {
			story:
				'`animated: false` renders the same card trio statically: the centre icon flanked by the first two side icons, with no cycling. Use this when the surrounding page already carries enough motion, or when the side icons are fixed rather than an open-ended set.',
		},
	},
};

const WithAdditionalContentTemplate: StoryFn = (args, { argTypes }) => ({
	setup: () => ({ args }),
	props: Object.keys(argTypes),
	components: {
		N8nEmptyState,
		N8nText,
		N8nLink,
	},
	template: `
		<n8n-empty-state v-bind="args" @click="onClick">
			<template #additionalContent>
					<N8nText color="text-base">
						Read more on
					</N8nText>
					<N8nLink class="ml-4xs" href="https://n8n.io" target="_blank">our docs</N8nLink>
			</template>
		</n8n-empty-state>
	`,
	methods,
});

export const EmptyStateWithAdditionalContent = WithAdditionalContentTemplate.bind({});
EmptyStateWithAdditionalContent.args = {
	icon: { type: 'emoji', value: '🚀' },
	heading: 'Launch your project',
	description:
		'Get started with your project by clicking the button below. Additional content is included.',
	buttonText: 'Get Started',
};

export const SmallEmptyState = DefaultTemplate.bind({});
SmallEmptyState.args = {
	size: 'small',
	description: 'No items match the search and filter.',
	buttonText: 'Clear search and filter',
};
SmallEmptyState.parameters = {
	docs: {
		description: {
			story:
				'`size: small` fits inside a table or a list. It has no border, medium body text and a small outline button. Put the message in `description`.',
		},
	},
};

type Member = { id: string; name: string; role: string };

const members: Member[] = [
	{ id: '1', name: 'Ada Lovelace', role: 'Admin' },
	{ id: '2', name: 'Alan Turing', role: 'Member' },
	{ id: '3', name: 'Grace Hopper', role: 'Viewer' },
];

const memberHeaders: Array<TableHeader<Member>> = [
	{ title: 'Name', key: 'name' },
	{ title: 'Role', key: 'role' },
];

export const SmallInDataTable: StoryFn = () => ({
	// The generic table is not assignable to Storybook's component type.
	components: {
		N8nDataTableServer: N8nDataTableServer as unknown as Component,
		N8nEmptyState,
		N8nInput,
	},
	setup() {
		const search = ref('zzz');
		const rows = computed(() =>
			members.filter((member) =>
				member.name.toLowerCase().includes(search.value.trim().toLowerCase()),
			),
		);
		return { search, rows, headers: memberHeaders };
	},
	template: `
		<div style="display: flex; flex-direction: column; gap: var(--spacing--sm); max-width: 640px;">
			<N8nInput v-model="search" placeholder="Search by name" clearable />
			<N8nDataTableServer
				:headers="headers"
				:items="rows"
				:items-length="rows.length"
				:pagination="false"
			>
				<template v-if="rows.length === 0" #cover>
					<N8nEmptyState
						size="small"
						description="No members match the search and filter."
						button-text="Clear search and filter"
						@click:button="search = ''"
					/>
				</template>
			</N8nDataTableServer>
		</div>
	`,
});
SmallInDataTable.parameters = {
	docs: {
		description: {
			story:
				'The small size in the `#cover` slot of `N8nDataTableServer`, when the search or the filter removes all rows. The button clears the search.',
		},
	},
};
