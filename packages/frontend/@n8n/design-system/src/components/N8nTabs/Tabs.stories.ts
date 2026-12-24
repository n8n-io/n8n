import type { StoryFn } from '@storybook/vue3-vite';
import { action } from 'storybook/actions';
import { ref, watch } from 'vue';

import type { TabOptions } from '../../types/tabs';
import N8nButton from '../N8nButton';
import N8nCount from '../N8nCount';
import N8nTabs from './Tabs.vue';

export default {
	title: 'Core/Tabs',
	component: N8nTabs,
	tags: ['visual'],
	argTypes: {
		variant: {
			control: 'select',
			options: ['underline', 'filled'],
		},
		size: {
			control: 'select',
			options: ['small', 'medium', 'large'],
		},
		orientation: {
			control: 'select',
			options: ['horizontal', 'vertical'],
		},
		justified: {
			control: 'boolean',
		},
		showBorder: {
			control: 'boolean',
		},
	},
	parameters: {
		docs: {
			description: {
				component: 'A tab navigation component for switching between content panels.',
			},
		},
		backgrounds: { default: '--color--background--light-3' },
	},
};

type DefaultTab = 'overview' | 'usage' | 'accessibility';

const defaultTabs: Array<TabOptions<DefaultTab>> = [
	{ label: 'Overview', value: 'overview' },
	{ label: 'Usage', value: 'usage' },
	{ label: 'Accessibility', value: 'accessibility' },
];

export const Default: StoryFn = (args) => ({
	components: { N8nTabs },
	setup() {
		const val = ref<DefaultTab>('overview');
		return { args, val, options: defaultTabs };
	},
	methods: {
		onUpdateModelValue: action('update:modelValue'),
	},
	template: `
		<n8n-tabs
			v-model="val"
			:options="options"
			:variant="args.variant"
			:size="args.size"
			:orientation="args.orientation"
			:justified="args.justified"
			:show-border="args.showBorder"
			@update:model-value="onUpdateModelValue"
		>
			<template #content="{ value }">
				<p v-if="value === 'overview'" style="padding: var(--spacing--sm);">
					Tabs let users switch between related views without leaving the page.
					Each tab shows one view at a time.
				</p>
				<p v-else-if="value === 'usage'" style="padding: var(--spacing--sm);">
					Use tabs for content at the same level of hierarchy.
					Keep labels short, and do not use more tabs than fit in one row.
				</p>
				<p v-else style="padding: var(--spacing--sm);">
					Use the arrow keys to move between tabs.
					Press Enter or Space to select the focused tab.
				</p>
			</template>
		</n8n-tabs>
	`,
});
Default.args = {
	variant: 'underline',
	size: 'medium',
	orientation: 'horizontal',
	justified: false,
	showBorder: false,
};
Default.parameters = {
	visual: {
		states: [{ name: 'hover', action: 'hover', selector: '[role="tab"][data-state="inactive"]' }],
	},
};

export const WithTrailingCounters: StoryFn = () => ({
	components: { N8nCount, N8nTabs },
	setup() {
		const val = ref<'open' | 'closed'>('open');
		const options: Array<TabOptions<'open' | 'closed'>> = [
			{ label: 'Open', value: 'open' },
			{ label: 'Closed', value: 'closed' },
		];
		const counts = { open: 3, closed: 1 };
		return { val, options, counts };
	},
	template: `
		<n8n-tabs
			v-model="val"
			:options="options"
			style="--n8n-tabs--height: var(--height--lg); --n8n-tabs--tab--gap: var(--spacing--3xs);"
		>
			<template #trailing="{ option }">
				<N8nCount :count="counts[option.value]" />
			</template>
		</n8n-tabs>
	`,
});

export const WithCustomProperties: StoryFn = () => ({
	components: { N8nTabs },
	setup() {
		const val = ref<DefaultTab>('overview');
		return { val, options: defaultTabs };
	},
	template: `
		<n8n-tabs
			v-model="val"
			:options="options"
			style="
				--n8n-tabs--height: var(--height--xl);
				--n8n-tabs--tab--padding: 0 var(--spacing--md);
				--n8n-tabs--tab--gap: var(--spacing--xs);
				--n8n-tabs--font-size: var(--font-size--md);
				--n8n-tabs--tab--color--active: var(--color--secondary);
				--n8n-tabs--indicator--width: var(--focus--border-width);
			"
		/>
	`,
});

const playgroundItemCounts = [2, 3, 4, 5] as const;
type PlaygroundItemCount = (typeof playgroundItemCounts)[number];

type PlaygroundArgs = {
	itemCount: PlaygroundItemCount;
	size: 'small' | 'medium' | 'large';
	variant: 'underline' | 'filled';
	orientation: 'horizontal' | 'vertical';
	justified: boolean;
	showBorder: boolean;
	options?: Array<TabOptions<string>>;
	modelValue?: string;
	defaultValue?: string;
};

const playgroundOptionsByCount: Record<PlaygroundItemCount, Array<TabOptions<string>>> = {
	2: [
		{ label: 'Item 1', value: '1' },
		{ label: 'Item 2', value: '2' },
	],
	3: [
		{ label: 'Item 1', value: '1' },
		{ label: 'Item 2', value: '2' },
		{ label: 'Item 3', value: '3' },
	],
	4: [
		{ label: 'Item 1', value: '1' },
		{ label: 'Item 2', value: '2' },
		{ label: 'Item 3', value: '3' },
		{ label: 'Item 4', value: '4' },
	],
	5: [
		{ label: 'Item 1', value: '1' },
		{ label: 'Item 2', value: '2' },
		{ label: 'Item 3', value: '3' },
		{ label: 'Item 4', value: '4' },
		{ label: 'Item 5', value: '5' },
	],
};

/** itemCount is a Figma-style variant: each value swaps in a hard-coded options list. */
export const Playground: StoryFn<PlaygroundArgs> = (args) => ({
	components: { N8nTabs },
	setup() {
		const value = ref('1');

		watch(
			() => args.itemCount,
			(itemCount) => {
				const next = playgroundOptionsByCount[itemCount];
				if (!next.some((option) => option.value === value.value)) {
					value.value = next[0]?.value ?? '1';
				}
			},
		);

		return {
			args,
			value,
			playgroundOptionsByCount,
			onUpdateModelValue: action('update:modelValue'),
		};
	},
	template: `
		<N8nTabs
			v-model="value"
			:options="playgroundOptionsByCount[args.itemCount]"
			:size="args.size"
			:variant="args.variant"
			:orientation="args.orientation"
			:justified="args.justified"
			:show-border="args.showBorder"
			@update:model-value="onUpdateModelValue"
		/>
	`,
});
Playground.args = {
	itemCount: 3,
	size: 'medium',
	variant: 'underline',
	orientation: 'horizontal',
	justified: false,
	showBorder: false,
};
Playground.argTypes = {
	itemCount: {
		control: 'radio',
		options: [...playgroundItemCounts],
		description: 'Number of tabs. Map to the Figma "number of items" property.',
	},
	options: { table: { disable: true } },
	modelValue: { table: { disable: true } },
	defaultValue: { table: { disable: true } },
};

const sharedArgs = {
	variant: 'underline',
	size: 'medium',
	orientation: 'horizontal',
	justified: false,
	showBorder: false,
};

const overflowTabs: Array<TabOptions<string>> = [
	'Overview',
	'Executions',
	'Settings',
	'Credentials',
	'Variables',
	'Templates',
	'Members',
	'Billing',
	'Usage',
	'Security',
	'Logs',
	'Integrations',
	'Notifications',
	'Advanced',
].map((label) => ({ label, value: label.toLowerCase() }));

export const Overflow: StoryFn = (args) => ({
	components: { N8nTabs },
	setup() {
		const val = ref('overview');
		return { args, val, options: overflowTabs };
	},
	methods: {
		onUpdateModelValue: action('update:modelValue'),
	},
	template: `
		<div style="max-width: 480px;">
			<n8n-tabs
				v-model="val"
				:options="options"
				:variant="args.variant"
				:size="args.size"
				:orientation="args.orientation"
				:justified="args.justified"
				:show-border="args.showBorder"
				@update:model-value="onUpdateModelValue"
			>
				<template #content="{ value }">
					<p style="padding: var(--spacing--sm);">
						This is the {{ options.find((option) => option.value === value)?.label }} tab.
						The tab row is wider than its container, so use the arrow buttons to scroll.
					</p>
				</template>
			</n8n-tabs>
		</div>
	`,
});
Overflow.args = { ...sharedArgs };

type IconTab = 'home' | 'members' | 'settings';

const iconTabs: Array<TabOptions<IconTab>> = [
	{ label: 'Home', value: 'home', icon: 'house' },
	{ label: 'Members', value: 'members', icon: 'users', notification: true },
	{ label: 'Settings', value: 'settings', icon: 'settings' },
];

export const Icons: StoryFn = (args) => ({
	components: { N8nTabs },
	setup() {
		const val = ref<IconTab>('home');
		return { args, val, options: iconTabs };
	},
	methods: {
		onUpdateModelValue: action('update:modelValue'),
	},
	template: `
		<n8n-tabs
			v-model="val"
			:options="options"
			:variant="args.variant"
			:size="args.size"
			:orientation="args.orientation"
			:justified="args.justified"
			:show-border="args.showBorder"
			@update:model-value="onUpdateModelValue"
		>
			<template #content="{ value }">
				<p v-if="value === 'home'" style="padding: var(--spacing--sm);">
					See a summary of recent activity in the project.
				</p>
				<p v-else-if="value === 'members'" style="padding: var(--spacing--sm);">
					Add or remove the users who have access to the project.
				</p>
				<p v-else style="padding: var(--spacing--sm);">
					Change the settings of the project.
				</p>
			</template>
		</n8n-tabs>
	`,
});
Icons.args = { ...sharedArgs };

export const Justified: StoryFn = (args) => ({
	components: { N8nTabs },
	setup() {
		const val = ref<DefaultTab>('overview');
		return { args, val, options: defaultTabs };
	},
	methods: {
		onUpdateModelValue: action('update:modelValue'),
	},
	template: `
		<n8n-tabs
			v-model="val"
			:options="options"
			:variant="args.variant"
			:size="args.size"
			:orientation="args.orientation"
			:justified="args.justified"
			:show-border="args.showBorder"
			@update:model-value="onUpdateModelValue"
		>
			<template #content="{ value }">
				<p v-if="value === 'overview'" style="padding: var(--spacing--sm);">
					Justified tabs fill the full width of the container.
					Each tab gets the same width.
				</p>
				<p v-else-if="value === 'usage'" style="padding: var(--spacing--sm);">
					Use justified tabs when there are few tabs and the container is narrow.
				</p>
				<p v-else style="padding: var(--spacing--sm);">
					Use the arrow keys to move between tabs.
					Press Enter or Space to select the focused tab.
				</p>
			</template>
		</n8n-tabs>
	`,
});
Justified.args = { ...sharedArgs, justified: true };

export const Vertical: StoryFn = (args) => ({
	components: { N8nTabs },
	setup() {
		const val = ref<DefaultTab>('overview');
		return { args, val, options: defaultTabs };
	},
	methods: {
		onUpdateModelValue: action('update:modelValue'),
	},
	template: `
		<n8n-tabs
			v-model="val"
			:options="options"
			:variant="args.variant"
			:size="args.size"
			:orientation="args.orientation"
			:justified="args.justified"
			:show-border="args.showBorder"
			@update:model-value="onUpdateModelValue"
		>
			<template #content="{ value }">
				<p v-if="value === 'overview'" style="padding: var(--spacing--sm);">
					Vertical tabs show the tab list in a column next to the content.
				</p>
				<p v-else-if="value === 'usage'" style="padding: var(--spacing--sm);">
					Use vertical tabs for settings pages or when there are many tabs.
				</p>
				<p v-else style="padding: var(--spacing--sm);">
					Use the Up and Down arrow keys to move between tabs.
					Press Enter or Space to select the focused tab.
				</p>
			</template>
		</n8n-tabs>
	`,
});
Vertical.args = { ...sharedArgs, orientation: 'vertical' };

export const ControlledUncontrolled: StoryFn = () => ({
	components: { N8nButton, N8nTabs },
	setup() {
		const value = ref<DefaultTab>('overview');
		return { value, options: defaultTabs };
	},
	template: `
		<div style="display: flex; flex-direction: column; gap: var(--spacing--xl);">
			<section style="display: flex; flex-direction: column; gap: var(--spacing--sm);">
				<h3 style="margin: 0; font-size: var(--font-size--sm); font-weight: var(--font-weight--bold);">
					Controlled
				</h3>
				<n8n-tabs v-model="value" :options="options" />
				<div style="display: flex; gap: var(--spacing--2xs); flex-wrap: wrap;">
					<n8n-button
						v-for="option in options"
						:key="option.value"
						size="small"
						variant="outline"
						@click="value = option.value"
					>
						{{ option.label }}
					</n8n-button>
				</div>
			</section>
			<section style="display: flex; flex-direction: column; gap: var(--spacing--sm);">
				<h3 style="margin: 0; font-size: var(--font-size--sm); font-weight: var(--font-weight--bold);">
					Uncontrolled
				</h3>
				<n8n-tabs default-value="overview" :options="options" />
			</section>
		</div>
	`,
});
ControlledUncontrolled.storyName = 'Controlled/Uncontrolled';

const variants = ['underline', 'filled'] as const;
const sizes = ['small', 'medium', 'large'] as const;
const orientations = ['horizontal', 'vertical'] as const;

/** Shows each variant and size together, with and without the container border. */
export const VariantsAndSizes: StoryFn = () => ({
	components: { N8nTabs },
	setup() {
		const value = ref<DefaultTab>('overview');
		return { value, options: defaultTabs, variants, sizes };
	},
	template: `
		<div style="display: grid; grid-template-columns: repeat(2, max-content); gap: var(--spacing--lg) var(--spacing--2xl);">
			<template v-for="variant in variants" :key="variant">
				<template v-for="size in sizes" :key="variant + size">
					<section v-for="showBorder in [false, true]" :key="variant + size + showBorder">
						<p style="margin: 0 0 var(--spacing--2xs); font-size: var(--font-size--2xs); color: var(--text-color--subtle);">
							{{ variant }} / {{ size }} / show-border: {{ showBorder }}
						</p>
						<n8n-tabs v-model="value" :options="options" :variant="variant" :size="size" :show-border="showBorder" />
					</section>
				</template>
			</template>
		</div>
	`,
});
VariantsAndSizes.storyName = 'Variants and sizes';

/** Shows each orientation with each variant, with and without the container border. */
export const OrientationAndBorder: StoryFn = () => ({
	components: { N8nTabs },
	setup() {
		const value = ref<DefaultTab>('overview');
		return { value, options: defaultTabs, variants, orientations };
	},
	template: `
		<div style="display: grid; grid-template-columns: repeat(4, max-content); gap: var(--spacing--lg) var(--spacing--2xl); align-items: start;">
			<template v-for="orientation in orientations" :key="orientation">
				<template v-for="variant in variants" :key="orientation + variant">
					<section v-for="showBorder in [false, true]" :key="orientation + variant + showBorder">
						<p style="margin: 0 0 var(--spacing--2xs); font-size: var(--font-size--2xs); color: var(--text-color--subtle);">
							{{ orientation }} / {{ variant }} / show-border: {{ showBorder }}
						</p>
						<n8n-tabs v-model="value" :options="options" :variant="variant" :orientation="orientation" :show-border="showBorder" />
					</section>
				</template>
			</template>
		</div>
	`,
});
OrientationAndBorder.storyName = 'Orientation and border';

/**
 * The parent rejects every change, so focus can move to an inactive tab.
 * Use the arrow keys to see the focus border on the inactive tab.
 */
export const FocusOnInactiveTab: StoryFn = () => ({
	components: { N8nTabs },
	setup() {
		return { options: defaultTabs, orientations };
	},
	template: `
		<div style="display: flex; gap: var(--spacing--2xl); align-items: start;">
			<n8n-tabs
				v-for="orientation in orientations"
				:key="orientation"
				model-value="overview"
				:options="options"
				:orientation="orientation"
				show-border
			/>
		</div>
	`,
});
FocusOnInactiveTab.storyName = 'Focus on inactive tab';
