import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { computed, ref, watch } from 'vue';

import { items } from './AiModelSelectorDropdown.stories.utils';
import type {
	AiModelSelectorMenuItem,
	AiModelSelectorMenuItemData,
} from './AiModelSelectorDropdown.types';
import N8nAiModelSelectorDropdown from './AiModelSelectorDropdown.vue';
import { useDropdownSearch } from '../N8nDropdownMenu/composables/useDropdownSearch';

type GenericMeta<C> = Omit<Meta<C>, 'component'> & {
	component: Partial<Record<keyof C, unknown>>;
};

function findItemById(
	itemsToSearch: AiModelSelectorMenuItem[],
	id: string,
): AiModelSelectorMenuItem | undefined {
	for (const item of itemsToSearch) {
		if (item.id === id) return item;
		const child = item.children ? findItemById(item.children, id) : undefined;
		if (child) return child;
	}

	return undefined;
}

function findItemByLabel(
	itemsToSearch: AiModelSelectorMenuItem[],
	label: string,
): AiModelSelectorMenuItem | undefined {
	for (const item of itemsToSearch) {
		if (item.label === label) return item;
		const child = item.children ? findItemByLabel(item.children, label) : undefined;
		if (child) return child;
	}

	return undefined;
}

/**
 * One local logo for every provider, used as a mask. A remote logo depends on
 * the network, so the visual tests could not compare it.
 */
const providerLogo = `data:image/svg+xml,${encodeURIComponent(
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 0 L15 9 L24 12 L15 15 L12 24 L9 15 L0 12 L9 9 Z"/></svg>',
)}`;

function getProviderLogoStyle(logoUrl: string) {
	return {
		width: '20px',
		height: '20px',
		borderRadius: '999px',
		backgroundColor: 'var(--icon-color)',
		maskImage: `url(${logoUrl})`,
		WebkitMaskImage: `url(${logoUrl})`,
		maskSize: 'contain',
		WebkitMaskSize: 'contain',
		maskRepeat: 'no-repeat',
		WebkitMaskRepeat: 'no-repeat',
		maskPosition: 'center',
		WebkitMaskPosition: 'center',
	};
}

const meta = {
	title: 'Areas/Assistant/AiModelSelectorDropdown',
	tags: ['visual'],
	component: N8nAiModelSelectorDropdown,
	parameters: {
		docs: {
			description: {
				component:
					'A reusable dropdown shell for AI model selectors. Product features provide model data, leading icons, search behavior, and selection handling.',
			},
		},
	},
	render: (args) => ({
		components: { N8nAiModelSelectorDropdown },
		setup: () => {
			const selectedItem = ref(findItemByLabel(args.items ?? [], args.selectedLabel));
			const selectedLabel = ref(args.selectedLabel);
			const selectedProviderLogo = computed(() => (selectedItem.value ? providerLogo : undefined));
			const { search, filteredItems, handleSearch } = useDropdownSearch(() => args.items ?? [], {
				flatList: true,
				searchFields: (item) => [item.label, item.data?.fullName],
				mapResult: (item, path) => ({
					...item,
					divided: false,
					data: item.data
						? { ...item.data, parts: path.map((pathItem) => pathItem.label) }
						: undefined,
				}),
			});

			const storyArgs = computed(() => ({
				...args,
				items: search.value.trim() ? filteredItems.value : args.items,
				selectedLabel: selectedLabel.value,
			}));

			function handleSelect(id: string) {
				const item = findItemById(args.items ?? [], id);
				if (!item) return;

				selectedItem.value = item;
				selectedLabel.value = item.label;
			}

			watch(
				() => [args.items, args.selectedLabel] as const,
				([nextItems, nextSelectedLabel]) => {
					selectedItem.value = findItemByLabel(nextItems ?? [], nextSelectedLabel);
					selectedLabel.value = nextSelectedLabel;
				},
			);

			return {
				storyArgs,
				selectedProviderLogo,
				providerLogo,
				getProviderLogoStyle,
				handleSearch,
				handleSelect,
			};
		},
		template: `
			<N8nAiModelSelectorDropdown v-bind="storyArgs" @search="handleSearch" @select="handleSelect">
				<template #trigger-leading="{ ui }">
					<span
						v-if="selectedProviderLogo"
						:class="ui.class"
						role="img"
						aria-label="Selected provider"
						:style="getProviderLogoStyle(selectedProviderLogo)"
					/>
				</template>
				<template #item-leading="{ item, ui }">
					<span
						:class="ui.class"
						role="img"
						aria-hidden="true"
						:style="getProviderLogoStyle(providerLogo)"
					/>
				</template>
			</N8nAiModelSelectorDropdown>
		`,
	}),
} satisfies GenericMeta<typeof N8nAiModelSelectorDropdown<AiModelSelectorMenuItemData>>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
	args: {
		items,
		selectedLabel: 'GPT-5.2',
		selectedCredentialName: 'Production OpenAI credential',
		noMatchLabel: 'No models found',
		dataTestId: 'ai-model-selector',
		credentialDataTestId: 'ai-model-selector-credential',
	},
};

export const MissingCredentials: Story = {
	args: {
		...Default.args,
		selectedLabel: 'Claude Sonnet 4.6',
		selectedCredentialName: undefined,
		credentialsMissing: true,
	},
};

/** The open menu, for the visual tests. The menu teleports to `body`, so the screenshot is of the viewport. */
export const DefaultOpen: Story = {
	...Default,
	parameters: { visual: { target: 'viewport' } },
	play: async ({ canvasElement }) => {
		await userEvent.click(within(canvasElement).getByRole('button'));
		await waitFor(async () => await expect(within(document.body).getByRole('menu')).toBeVisible());
	},
};
