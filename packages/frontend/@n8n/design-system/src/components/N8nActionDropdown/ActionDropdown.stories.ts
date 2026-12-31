import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { action } from 'storybook/actions';
import { expect, userEvent, waitFor, within } from 'storybook/test';

import N8nActionDropdown from './ActionDropdown.vue';
import type { ActionDropdownItem } from '../../types';

type GenericMeta<C> = Omit<Meta<C>, 'component'> & {
	component: Partial<Record<keyof C, unknown>>;
};

const meta = {
	title: 'Core/ActionDropdown',
	tags: ['visual'],
	component: N8nActionDropdown,
	argTypes: {
		placement: {
			control: 'select',
			options: ['top', 'top-start', 'top-end', 'bottom', 'bottom-start', 'bottom-end'],
		},
		activatorIcon: {
			control: 'text',
		},
		activatorSize: {
			control: 'select',
			options: ['xsmall', 'small', 'medium', 'large', 'xlarge'],
		},
		ariaLabel: {
			control: 'text',
		},
		trigger: {
			control: 'select',
			options: ['click', 'hover'],
		},
		disabled: {
			control: 'boolean',
		},
	},
	parameters: {
		docs: {
			description: {
				component:
					'A compact action menu triggered by an icon button. Use for overflow / kebab menus on list rows and cards.',
			},
			source: { type: 'dynamic' },
		},
	},
} satisfies GenericMeta<typeof N8nActionDropdown<string>>;

export default meta;
type Story = StoryObj<typeof meta>;

const basicItems: Array<ActionDropdownItem<string>> = [
	{ id: 'duplicate', label: 'Duplicate', icon: 'copy' },
	{ id: 'rename', label: 'Rename', icon: 'pencil' },
	{ id: 'delete', label: 'Delete', icon: 'trash-2', divided: true, variant: 'destructive' },
];

export const Default: Story = {
	parameters: {
		visual: {
			states: [
				{ name: 'hover', action: 'hover', selector: 'button' },
				{ name: 'focus', action: 'focus', selector: 'button' },
			],
		},
	},
	render: (args) => ({
		components: { N8nActionDropdown },
		setup() {
			return { args, onSelect: action('select') };
		},
		template: `
			<N8nActionDropdown v-bind="args" @select="onSelect" />
		`,
	}),
	args: {
		items: basicItems,
		placement: 'bottom-end',
	},
};

export const WithIconsAndStates: Story = {
	render: (args) => ({
		components: { N8nActionDropdown },
		setup() {
			return { args, onSelect: action('select') };
		},
		template: `
			<N8nActionDropdown v-bind="args" @select="onSelect" />
		`,
	}),
	args: {
		items: [
			{ id: 'open', label: 'Open', icon: 'folder-open' },
			{ id: 'share', label: 'Share', icon: 'share', badge: 'Pro' },
			{
				id: 'archive',
				label: 'Archive',
				icon: 'archive',
				disabled: true,
			},
			{ id: 'delete', label: 'Delete', icon: 'trash-2', divided: true, variant: 'destructive' },
		] as Array<ActionDropdownItem<string>>,
		placement: 'bottom-end',
	},
};

export const WithShortcuts: Story = {
	render: (args) => ({
		components: { N8nActionDropdown },
		setup() {
			return { args, onSelect: action('select') };
		},
		template: `
			<N8nActionDropdown v-bind="args" @select="onSelect" />
		`,
	}),
	args: {
		items: [
			{ id: 'copy', label: 'Copy', icon: 'copy', shortcut: { keys: ['C'], metaKey: true } },
			{ id: 'paste', label: 'Paste', icon: 'clipboard', shortcut: { keys: ['V'], metaKey: true } },
			{
				id: 'delete',
				label: 'Delete',
				icon: 'trash-2',
				divided: true,
				variant: 'destructive',
				shortcut: { keys: ['Backspace'] },
			},
		] as Array<ActionDropdownItem<string>>,
		placement: 'bottom-end',
	},
};

export const Disabled: Story = {
	render: (args) => ({
		components: { N8nActionDropdown },
		setup() {
			return { args };
		},
		template: `
			<N8nActionDropdown v-bind="args" />
		`,
	}),
	args: {
		items: basicItems,
		disabled: true,
	},
};

export const WithTrailingIcon: Story = {
	render: (args) => ({
		components: { N8nActionDropdown },
		setup() {
			return { args, onSelect: action('select') };
		},
		template: `
			<N8nActionDropdown v-bind="args" @select="onSelect" />
		`,
	}),
	args: {
		items: [
			{ id: 'viewDocs', label: 'View docs', trailingIcon: 'external-link' },
			{ id: 'uninstall', label: 'Uninstall', variant: 'destructive' },
		] as Array<ActionDropdownItem<string>>,
		ariaLabel: 'Package actions',
		placement: 'bottom-end',
	},
};

/*
 * Open states for the visual tests. Each story clicks the trigger of an
 * existing story and waits until the menu shows. The menu teleports to
 * `body`, so the screenshot is of the full viewport.
 */
const openStory = (story: Story): Story => ({
	...story,
	parameters: { ...story.parameters, visual: { target: 'viewport' } },
	play: async ({ canvasElement }) => {
		await userEvent.click(within(canvasElement).getAllByRole('button')[0]);
		await waitFor(async () => await expect(within(document.body).getByRole('menu')).toBeVisible());
	},
});

export const DefaultOpen = openStory(Default);
export const WithIconsAndStatesOpen = openStory(WithIconsAndStates);
export const WithShortcutsOpen = openStory(WithShortcuts);
export const WithTrailingIconOpen = openStory(WithTrailingIcon);
