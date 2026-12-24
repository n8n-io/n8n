import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { computed, onUnmounted, reactive, ref } from 'vue';

import N8nButton from '@n8n/design-system/components/N8nButton/Button.vue';
import N8nDialog from '@n8n/design-system/components/N8nDialog/Dialog.vue';
import N8nDialogBody from '@n8n/design-system/components/N8nDialog/DialogBody.vue';
import N8nDialogClose from '@n8n/design-system/components/N8nDialog/DialogClose.vue';
import N8nDialogDescription from '@n8n/design-system/components/N8nDialog/DialogDescription.vue';
import N8nDialogFooter from '@n8n/design-system/components/N8nDialog/DialogFooter.vue';
import N8nIcon from '@n8n/design-system/components/N8nIcon/Icon.vue';
import N8nInput from '@n8n/design-system/components/N8nInput';
import N8nInputLabel from '@n8n/design-system/components/N8nInputLabel';

import type { ComboboxItem as ComboboxItemType, ComboboxSizes } from './Combobox.types';
import Combobox from './Combobox.vue';

type GenericMeta<C> = Omit<Meta<C>, 'component'> & {
	component: Record<keyof C, unknown>;
};

const statusItems = [
	{ label: 'Backlog', value: 'Backlog' },
	{ label: 'Todo', value: 'Todo' },
	{ label: 'In Progress', value: 'In Progress' },
	{ label: 'Done', value: 'Done' },
];

const objectItems: ComboboxItemType[] = [
	{ label: 'Option 1', value: 'option1' },
	{ label: 'Option 2', value: 'option2' },
	{ label: 'Option 3', value: 'option3' },
];

const controlledDemoItems: ComboboxItemType[] = [
	{ label: 'Workflows', value: 'workflows', icon: { type: 'icon', value: 'bolt-filled' } },
	{ label: 'Credentials', value: 'credentials', icon: { type: 'icon', value: 'lock' } },
	{ label: 'Executions', value: 'executions', icon: { type: 'icon', value: 'list' } },
	{ label: 'Variables', value: 'variables', icon: { type: 'icon', value: 'variable' } },
];

const fruitItems: ComboboxItemType[] = [
	{
		type: 'group',
		label: 'Fruits',
		items: [
			{ label: 'Apple', value: 'apple' },
			{ label: 'Banana', value: 'banana' },
			{ label: 'Orange', value: 'orange' },
			{ label: 'Grapes', value: 'grapes' },
			{ label: 'Mango', value: 'mango' },
			{ label: 'Pineapple', value: 'pineapple' },
			{ label: 'Strawberry', value: 'strawberry' },
			{ label: 'Blueberry', value: 'blueberry' },
			{ label: 'Watermelon', value: 'watermelon' },
			{ label: 'Papaya', value: 'papaya' },
			{ label: 'Cherry', value: 'cherry' },
			{ label: 'Peach', value: 'peach' },
			{ label: 'Pear', value: 'pear' },
			{ label: 'Plum', value: 'plum' },
			{ label: 'Kiwi', value: 'kiwi' },
			{ label: 'Lemon', value: 'lemon' },
			{ label: 'Lime', value: 'lime' },
			{ label: 'Coconut', value: 'coconut' },
		],
	},
	{ type: 'separator' },
	{
		type: 'group',
		label: 'More Fruits',
		items: [
			{ label: 'Pomegranate', value: 'pomegranate' },
			{ label: 'Guava', value: 'guava' },
			{ label: 'Dragon Fruit', value: 'dragon_fruit' },
			{ label: 'Lychee', value: 'lychee' },
			{ label: 'Fig', value: 'fig' },
			{ label: 'Apricot', value: 'apricot' },
			{ label: 'Raspberry', value: 'raspberry' },
			{ label: 'Blackberry', value: 'blackberry' },
			{ label: 'Cantaloupe', value: 'cantaloupe' },
			{ label: 'Passion Fruit', value: 'passion_fruit' },
			{ label: 'Cranberry', value: 'cranberry' },
			{ label: 'Tangerine', value: 'tangerine' },
		],
	},
];

const iconItems: ComboboxItemType[] = [
	{
		value: 'system',
		label: 'System Default',
		icon: { type: 'icon', value: 'settings' },
		disabled: true,
	},
	{
		value: 'light',
		label: 'Light',
		icon: { type: 'icon', value: 'wrench' },
	},
	{
		value: 'dark',
		label: 'Dark',
		icon: { type: 'icon', value: 'filled-square' },
	},
];

const emojiItems: ComboboxItemType[] = [
	{
		value: 'team',
		label: 'Team',
		icon: { type: 'emoji', value: '🚀' },
	},
	{
		value: 'design',
		label: 'Design',
		icon: { type: 'emoji', value: '🎨' },
	},
	{
		value: 'support',
		label: 'Support',
		icon: { type: 'emoji', value: '💬' },
	},
];

const slotItems: ComboboxItemType[] = [
	{
		value: 'system',
		label: 'System Default',
		icon: { type: 'icon', value: 'settings' },
		disabled: true,
	},
	{
		value: 'light',
		label: 'Light',
		icon: { type: 'icon', value: 'wrench' },
	},
	{
		value: 'dark',
		label: 'Dark',
		icon: { type: 'icon', value: 'filled-square' },
	},
	{
		value: 'dark2',
		label: 'Dark2',
		icon: { type: 'icon', value: 'filled-square' },
	},
];

const itemsWithDisabledOption: ComboboxItemType[] = [
	{ label: 'Backlog', value: 'backlog' },
	{ label: 'Todo', value: 'todo' },
	{ label: 'In Progress', value: 'in_progress' },
	{ label: 'Done', value: 'done', disabled: true },
];

const itemsWithKeywords: ComboboxItemType[] = [
	{ label: 'Germany', value: 'de', keywords: ['Deutschland', 'DE'] },
	{ label: 'Japan', value: 'jp', keywords: ['Nippon', 'JP'] },
	{ label: 'United Kingdom', value: 'uk', keywords: ['Britain', 'England', 'UK', 'GB'] },
	{ label: 'United States', value: 'us', keywords: ['USA', 'America', 'US'] },
];

type RemoteWorkflow = {
	id: string;
	name: string;
};

const workflowCatalog: RemoteWorkflow[] = [
	{ id: 'sync-contacts', name: 'Sync contacts' },
	{ id: 'sync-invoices', name: 'Sync invoices' },
	{ id: 'send-welcome-email', name: 'Send welcome email' },
	{ id: 'send-digest', name: 'Send weekly digest' },
	{ id: 'enrich-leads', name: 'Enrich leads' },
	{ id: 'score-leads', name: 'Score leads' },
	{ id: 'notify-slack', name: 'Notify Slack' },
	{ id: 'notify-on-call', name: 'Notify on-call' },
	{ id: 'backup-database', name: 'Backup database' },
	{ id: 'archive-logs', name: 'Archive logs' },
	{ id: 'resize-images', name: 'Resize images' },
	{ id: 'transcribe-calls', name: 'Transcribe calls' },
	{ id: 'classify-tickets', name: 'Classify tickets' },
	{ id: 'route-tickets', name: 'Route tickets' },
	{ id: 'publish-report', name: 'Publish report' },
	{ id: 'refresh-cache', name: 'Refresh cache' },
];

const REMOTE_SEARCH_LIMIT = 8;
const REMOTE_SEARCH_DELAY_MS = 1200;
const REMOTE_SEARCH_DEBOUNCE_MS = 250;

function searchWorkflows(query: string): RemoteWorkflow[] {
	const normalized = query.trim().toLowerCase();
	return workflowCatalog
		.filter((workflow) => !normalized || workflow.name.toLowerCase().includes(normalized))
		.slice(0, REMOTE_SEARCH_LIMIT);
}

function useRemoteWorkflowSearch(getSelectedIds: () => string[]) {
	const results = ref<RemoteWorkflow[]>([]);
	const known = ref<RemoteWorkflow[]>([]);
	const idleResults = ref<RemoteWorkflow[]>([]);
	const loading = ref(false);
	const query = ref('');
	let requestId = 0;
	let disposed = false;
	let debounceTimer: ReturnType<typeof setTimeout> | undefined;

	function remember(workflows: RemoteWorkflow[]) {
		const byId = new Map(known.value.map((workflow) => [workflow.id, workflow]));
		for (const workflow of workflows) {
			byId.set(workflow.id, workflow);
		}
		known.value = [...byId.values()];
	}

	function showIdleResults() {
		clearTimeout(debounceTimer);
		requestId += 1;
		results.value = idleResults.value;
		loading.value = false;
	}

	async function fetchWorkflows(nextQuery: string) {
		const id = ++requestId;
		loading.value = true;

		if (nextQuery !== '') {
			results.value = [];
		}

		await new Promise((resolve) => setTimeout(resolve, REMOTE_SEARCH_DELAY_MS));
		if (disposed || id !== requestId) {
			return;
		}

		results.value = searchWorkflows(nextQuery);
		if (nextQuery === '') {
			idleResults.value = results.value;
		}
		remember(results.value);
		loading.value = false;
	}

	function onSearchTerm(value: string) {
		if (value === query.value) {
			return;
		}

		query.value = value;
		requestId += 1;
		if (value === '' && idleResults.value.length > 0) {
			showIdleResults();
			return;
		}

		loading.value = true;
		clearTimeout(debounceTimer);
		debounceTimer = setTimeout(() => {
			void fetchWorkflows(value);
		}, REMOTE_SEARCH_DEBOUNCE_MS);
	}

	const items = computed<ComboboxItemType[]>(() => {
		const resultIds = new Set(results.value.map((workflow) => workflow.id));
		const retained = getSelectedIds().flatMap((id) => {
			if (resultIds.has(id)) {
				return [];
			}

			const workflow = known.value.find((entry) => entry.id === id);
			return workflow ? [workflow] : [];
		});

		return [...retained, ...results.value].map((workflow) => ({
			value: workflow.id,
			label: workflow.name,
		}));
	});

	const emptyText = computed(() => (loading.value ? 'Searching…' : 'No results found.'));

	const status = computed(() => {
		if (loading.value) {
			return 'Searching…';
		}

		const count = results.value.length;
		return count === 1 ? '1 result' : `${count} results`;
	});

	onUnmounted(() => {
		disposed = true;
		clearTimeout(debounceTimer);
	});

	void fetchWorkflows('');

	return { items, emptyText, query, status, loading, onSearchTerm };
}

const storyContainerStyle = 'max-width: 400px';

const meta = {
	title: 'Experimental/Combobox',
	component: Combobox,
	tags: ['autodocs', 'visual'],
	parameters: {
		docs: {
			source: { type: 'dynamic' },
		},
	},
	argTypes: {
		menuWidth: {
			control: 'select',
			options: ['trigger', 'content'],
			description:
				'How the menu width is chosen. Default is trigger, which matches the input. Content width tokens override this.',
		},
		maxlength: {
			control: 'number',
			description: 'Maximum number of characters allowed in the search input.',
		},
	},
} satisfies GenericMeta<typeof Combobox>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Items = {
	name: 'Items',
	render: (args) => ({
		components: { Combobox },
		setup() {
			const value = ref(args.modelValue);
			return { args, value };
		},
		template: `
		<div style="${storyContainerStyle}">
			<Combobox v-bind="args" v-model="value" placeholder="Search status..." />
		</div>
		`,
	}),
	args: {
		items: statusItems,
		modelValue: undefined,
	},
	parameters: {
		visual: { states: [{ name: 'focus', action: 'focus', selector: 'input' }] },
		docs: {
			description: {
				story:
					'Items as `{ label, value }` objects. The selected model value is the item `value`, while `label` is shown in the list and trigger.',
			},
		},
	},
} satisfies Story;

/** The open list, for the visual tests. The list teleports to `body`, so the screenshot is of the viewport. */
export const ItemsOpen = {
	...Items,
	name: 'Items open',
	parameters: { visual: { target: 'viewport' } },
	play: async ({ canvasElement }) => {
		await userEvent.click(within(canvasElement).getByRole('button'));
		await waitFor(
			async () =>
				await expect(within(document.body).getByRole('option', { name: 'Backlog' })).toBeVisible(),
		);
	},
} satisfies Story;

export const LongList = {
	name: 'Long List',
	render: () => ({
		components: { Combobox },
		setup() {
			const items = Array.from({ length: 40 }, (_, index) => ({
				label: `Option ${index + 1}`,
				value: `option-${index + 1}`,
			}));
			const value = ref<string>();
			return { items, value };
		},
		template: `
		<div style="${storyContainerStyle}">
			<Combobox :items="items" v-model="value" placeholder="Search options..." />
		</div>
		`,
	}),
} satisfies Story;

export const ItemsTypes = {
	render: (args) => ({
		components: { Combobox },
		setup() {
			const value = ref(args.modelValue);
			return { args, value };
		},
		template: `
		<div style="${storyContainerStyle}">
			<Combobox
				v-bind="args"
				v-model="value"
				placeholder="Select a fruit..."
			/>
		</div>
		`,
	}),
	args: {
		items: fruitItems,
		modelValue: undefined,
	},
} satisfies Story;

export const Sizes = {
	render: (args) => ({
		components: { Combobox },
		setup() {
			const xlargeValue = ref(args.modelValue);
			const largeValue = ref(args.modelValue);
			const mediumValue = ref(args.modelValue);
			const smallValue = ref(args.modelValue);
			const miniValue = ref(args.modelValue);
			const xlargeMultiple = ref(['apple', 'banana', 'orange']);
			const largeMultiple = ref(['apple', 'banana', 'orange']);
			const mediumMultiple = ref(['apple', 'banana', 'orange']);
			const smallMultiple = ref(['apple', 'banana', 'orange']);
			const miniMultiple = ref(['apple', 'banana', 'orange']);
			return {
				args,
				xlargeValue,
				largeValue,
				mediumValue,
				smallValue,
				miniValue,
				xlargeMultiple,
				largeMultiple,
				mediumMultiple,
				smallMultiple,
				miniMultiple,
				fruitItems,
			};
		},
		template: `
		<div style="${storyContainerStyle}; display: flex; flex-direction: column; gap: var(--spacing--xl);">
			<section style="display: flex; flex-direction: column; gap: var(--spacing--md);">
				<h3 style="margin: 0; font-size: var(--font-size--sm); font-weight: var(--font-weight--bold);">
					Single
				</h3>
				<Combobox v-bind="args" v-model="xlargeValue" size="xlarge" placeholder="xlarge (40px)" />
				<Combobox v-bind="args" v-model="largeValue" size="large" placeholder="large (36px, default)" />
				<Combobox v-bind="args" v-model="mediumValue" size="medium" placeholder="medium (32px)" />
				<Combobox v-bind="args" v-model="smallValue" size="small" placeholder="small (28px)" />
				<Combobox v-bind="args" v-model="miniValue" size="mini" placeholder="mini (24px)" />
			</section>
			<section style="display: flex; flex-direction: column; gap: var(--spacing--md);">
				<h3 style="margin: 0; font-size: var(--font-size--sm); font-weight: var(--font-weight--bold);">
					Multiple
				</h3>
				<Combobox :items="fruitItems" v-model="xlargeMultiple" size="xlarge" multiple clearable placeholder="xlarge (40px)" />
				<Combobox :items="fruitItems" v-model="largeMultiple" size="large" multiple clearable placeholder="large (36px, default)" />
				<Combobox :items="fruitItems" v-model="mediumMultiple" size="medium" multiple clearable placeholder="medium (32px)" />
				<Combobox :items="fruitItems" v-model="smallMultiple" size="small" multiple clearable placeholder="small (28px)" />
				<Combobox :items="fruitItems" v-model="miniMultiple" size="mini" multiple clearable placeholder="mini (24px)" />
			</section>
		</div>
		`,
	}),
	args: {
		items: statusItems,
		modelValue: undefined,
	},
} satisfies Story;

export const Disabled = {
	render: (args) => ({
		components: { Combobox },
		setup() {
			const value = ref(args.modelValue);
			return { args, value };
		},
		template: `
		<div style="${storyContainerStyle}; display: flex; flex-direction: column; gap: var(--spacing--md);">
			<Combobox v-bind="args" v-model="value" disabled placeholder="Search options..." />
		</div>
		`,
	}),
	args: {
		items: objectItems,
		modelValue: undefined,
	},
} satisfies Story;

export const Clearable = {
	render: (args) => ({
		components: { Combobox },
		setup() {
			const value = ref(args.modelValue);
			return { args, value };
		},
		template: `
		<div style="${storyContainerStyle}">
			<Combobox
				v-bind="args"
				v-model="value"
				clearable
				placeholder="Search status..."
			/>
		</div>
		`,
	}),
	args: {
		items: statusItems,
		modelValue: 'In Progress',
	},
} satisfies Story;

export const InsideDialog = {
	name: 'Inside Dialog',
	render: () => ({
		components: { Combobox, N8nButton, N8nDialog, N8nDialogBody, N8nDialogDescription },
		setup() {
			const open = ref(false);
			const value = ref<string | undefined>('In Progress');
			return { open, value, statusItems };
		},
		template: `
		<div style="${storyContainerStyle}">
			<N8nButton label="Open dialog" variant="outline" @click="open = true" />
			<N8nDialog v-model:open="open" header="Edit status" size="small">
				<N8nDialogBody>
					<N8nDialogDescription>
						Clear the selection. This dialog stays open.
					</N8nDialogDescription>
					<Combobox
						v-model="value"
						:items="statusItems"
						clearable
						placeholder="Search status..."
					/>
				</N8nDialogBody>
			</N8nDialog>
		</div>
		`,
	}),
	parameters: {
		docs: {
			description: {
				story:
					'A clearable combobox inside a dialog. Click the clear button. The selection clears and the dialog stays open.',
			},
		},
	},
} satisfies Story;

export const Empty = {
	name: 'Empty',
	render: (args) => ({
		components: { Combobox },
		setup() {
			const value = ref(args.modelValue);
			return { args, value };
		},
		template: `
		<div style="${storyContainerStyle}">
			<Combobox
				v-bind="args"
				v-model="value"
				placeholder="Search options..."
			/>
		</div>
		`,
	}),
	args: {
		items: [],
		emptyText: 'No results found.',
		modelValue: undefined,
	},
	parameters: {
		docs: {
			description: {
				story:
					'Empty list state (`role="status"`) when there are no matching options. Focus or open the combobox to see it.',
			},
		},
	},
} satisfies Story;

/** Longer than the timers of the async stories, so their `play` sees the loaded state. */
const ASYNC_LOAD_TIMEOUT_MS = 5000;

export const AsyncItems = {
	name: 'Async Items',
	// The items load after a timer. Wait for them, so the screenshot shows the loaded state.
	play: async ({ canvasElement }) => {
		await waitFor(
			async () =>
				await expect(
					within(canvasElement).getByRole('button', { name: 'Reload items' }),
				).toBeVisible(),
			{ timeout: ASYNC_LOAD_TIMEOUT_MS },
		);
	},
	render: () => ({
		components: { Combobox, N8nButton },
		setup() {
			const value = ref('in_progress');
			const items = ref<ComboboxItemType[]>([]);
			const loading = ref(false);
			const loadCount = ref(0);

			async function loadItems(remount = false) {
				loading.value = true;
				items.value = [];
				if (remount) {
					loadCount.value += 1;
				}

				await new Promise((resolve) => setTimeout(resolve, 1500));
				items.value = itemsWithDisabledOption;
				loading.value = false;
			}

			void loadItems();

			return { value, items, loading, loadCount, loadItems };
		},
		template: `
		<div style="${storyContainerStyle}; display: flex; flex-direction: column; gap: var(--spacing--md);">
			<p style="margin: 0; font-size: var(--font-size--sm); color: var(--text-color--subtle);">
				<code>v-model</code> is already <code>in_progress</code> while <code>items</code> is empty.
				After 1.5s the options arrive and the input should update from the raw id to
				<strong>In Progress</strong>.
			</p>
			<Combobox
				:key="loadCount"
				v-model="value"
				:items="items"
				placeholder="Search status..."
			/>
			<N8nButton
				:label="loading ? 'Loading items…' : 'Reload items'"
				:disabled="loading"
				variant="outline"
				@click="loadItems(true)"
			/>
			<p style="margin: 0; font-size: var(--font-size--sm);">
				Selected: <strong>{{ value }}</strong>
				· Items: <strong>{{ items.length }}</strong>
			</p>
		</div>
		`,
	}),
	parameters: {
		docs: {
			description: {
				story:
					'Simulates a selected value arriving before async options. The input falls back to the raw value until items resolve, then updates to the matching label. Reload remounts the field so you can watch the handoff again.',
			},
		},
	},
} satisfies Story;

export const RemoteSearch = {
	name: 'Remote Search',
	// The first search runs after a timer. Wait for its results, so the screenshot shows them.
	play: async ({ canvasElement }) => {
		await waitFor(
			async () =>
				await expect(within(canvasElement).queryByText('Searching…')).not.toBeInTheDocument(),
			{ timeout: ASYNC_LOAD_TIMEOUT_MS },
		);
	},
	render: () => ({
		components: { Combobox },
		setup() {
			const singleValue = ref<string | undefined>('sync-contacts');
			const multipleValue = ref<string[]>(['sync-contacts']);
			const singleSearch = reactive(
				useRemoteWorkflowSearch(() => (singleValue.value ? [singleValue.value] : [])),
			);
			const multipleSearch = reactive(useRemoteWorkflowSearch(() => multipleValue.value));

			return { singleValue, multipleValue, singleSearch, multipleSearch };
		},
		template: `
		<div style="${storyContainerStyle}; display: flex; flex-direction: column; gap: var(--spacing--xl);">
			<section style="display: flex; flex-direction: column; gap: var(--spacing--sm);">
				<h3 style="margin: 0; font-size: var(--font-size--sm); font-weight: var(--font-weight--bold);">
					Single
				</h3>
				<p style="margin: 0; font-size: var(--font-size--sm); color: var(--text-color--subtle);">
					<strong>Sync contacts</strong> is selected.
					Type <strong>ticket</strong>.
					The spinner replaces the clear button and the arrow while the API runs.
				</p>
				<Combobox
					v-model="singleValue"
					:items="singleSearch.items"
					:empty-text="singleSearch.emptyText"
					:loading="singleSearch.loading"
					clearable
					placeholder="Search workflows..."
					@update:search-term="singleSearch.onSearchTerm"
				/>
				<p style="margin: 0; font-size: var(--font-size--sm);">
					Query: <strong>{{ singleSearch.query || '(empty)' }}</strong>
					· API: <strong>{{ singleSearch.status }}</strong>
				</p>
			</section>
			<section style="display: flex; flex-direction: column; gap: var(--spacing--sm);">
				<h3 style="margin: 0; font-size: var(--font-size--sm); font-weight: var(--font-weight--bold);">
					Multiple
				</h3>
				<p style="margin: 0; font-size: var(--font-size--sm); color: var(--text-color--subtle);">
					The same search. The spinner shows in the tags field, in place of the clear button and the arrow.
					<strong>Sync contacts</strong> leaves the list. The tag keeps its name.
				</p>
				<Combobox
					v-model="multipleValue"
					:items="multipleSearch.items"
					:empty-text="multipleSearch.emptyText"
					:loading="multipleSearch.loading"
					multiple
					clearable
					placeholder="Search workflows..."
					@update:search-term="multipleSearch.onSearchTerm"
				/>
				<p style="margin: 0; font-size: var(--font-size--sm);">
					Query: <strong>{{ multipleSearch.query || '(empty)' }}</strong>
					· API: <strong>{{ multipleSearch.status }}</strong>
				</p>
			</section>
		</div>
		`,
	}),
	parameters: {
		docs: {
			description: {
				story:
					'Replace `items` when `update:searchTerm` fires. Keep selected options in `items` so tags keep their labels. Set `loading` while the request runs.',
			},
		},
	},
} satisfies Story;

export const ProgrammaticFocus = {
	name: 'Programmatic Focus',
	render: () => ({
		components: { Combobox, N8nButton },
		setup() {
			const singleRef = ref<{ focusOnInput: () => void } | null>(null);
			const multipleRef = ref<{ focusOnInput: () => void } | null>(null);
			const singleValue = ref<string | undefined>();
			const multipleValue = ref<string[]>([]);

			function focusSingle() {
				singleRef.value?.focusOnInput();
			}

			function focusMultiple() {
				multipleRef.value?.focusOnInput();
			}

			return {
				statusItems,
				singleRef,
				multipleRef,
				singleValue,
				multipleValue,
				focusSingle,
				focusMultiple,
			};
		},
		template: `
		<div style="${storyContainerStyle}; display: flex; flex-direction: column; gap: var(--spacing--xl);">
			<p style="margin: 0; font-size: var(--font-size--sm); color: var(--text-color--subtle);">
				Click <strong>Focus input</strong>. Focus moves into the field.
			</p>
			<section style="display: flex; flex-direction: column; gap: var(--spacing--sm);">
				<h3 style="margin: 0; font-size: var(--font-size--sm); font-weight: var(--font-weight--bold);">
					Single
				</h3>
				<Combobox
					ref="singleRef"
					v-model="singleValue"
					:items="statusItems"
					placeholder="Select a status..."
				/>
				<N8nButton label="Focus input" variant="outline" @click="focusSingle" />
			</section>
			<section style="display: flex; flex-direction: column; gap: var(--spacing--sm);">
				<h3 style="margin: 0; font-size: var(--font-size--sm); font-weight: var(--font-weight--bold);">
					Multiple
				</h3>
				<Combobox
					ref="multipleRef"
					v-model="multipleValue"
					:items="statusItems"
					multiple
					placeholder="Select statuses..."
				/>
				<N8nButton label="Focus input" variant="outline" @click="focusMultiple" />
			</section>
		</div>
		`,
	}),
	parameters: {
		docs: {
			description: {
				story:
					'Call `focusOnInput()` on the component ref to move focus into the input. This works for single and multiple selection. It does not depend on search.',
			},
		},
	},
} satisfies Story;

export const Multiple = {
	render: (args) => ({
		components: { Combobox },
		setup() {
			const value = ref(args.modelValue);
			return { args, value };
		},
		template: `
		<div style="${storyContainerStyle}">
			<Combobox
				v-bind="args"
				v-model="value"
				multiple
				clearable
				placeholder="Select fruits..."
			/>
		</div>
		`,
	}),
	args: {
		items: fruitItems,
		modelValue: ['apple', 'banana'],
	},
	parameters: {
		docs: {
			description: {
				story:
					'Multiple selection adds values from the list only. Typed text filters the list. A comma, paste, blur, or tab does not create a tag.',
			},
		},
	},
} satisfies Story;

export const MaxLength = {
	name: 'Max Length',
	render: () => ({
		components: { Combobox, N8nInputLabel },
		setup() {
			const singleValue = ref<string>();
			const multipleValue = ref<string[]>([]);
			return { singleValue, multipleValue, fruitItems };
		},
		template: `
		<div style="${storyContainerStyle}; display: flex; flex-direction: column; gap: var(--spacing--lg);">
			<N8nInputLabel label="Single (8 characters)">
				<Combobox
					:items="fruitItems"
					v-model="singleValue"
					:maxlength="8"
					placeholder="Type up to 8 characters"
				/>
			</N8nInputLabel>
			<N8nInputLabel label="Multiple (8 characters)">
				<Combobox
					:items="fruitItems"
					v-model="multipleValue"
					:maxlength="8"
					multiple
					clearable
					placeholder="Type up to 8 characters"
				/>
			</N8nInputLabel>
		</div>
		`,
	}),
	parameters: {
		docs: {
			description: {
				story:
					'`maxlength` limits the search input in single and multiple mode. Extra characters are not entered.',
			},
		},
	},
} satisfies Story;

export const ControlledUncontrolled = {
	name: 'Controlled/Uncontrolled',
	render: () => ({
		components: { Combobox },
		setup() {
			const controlledValue = ref<string | undefined>('workflows');
			const controlledOpen = ref(false);
			const presets = [
				{ label: 'Workflows', value: 'workflows' as string | undefined },
				{ label: 'Credentials', value: 'credentials' as string | undefined },
				{ label: 'Clear', value: undefined },
			];

			return {
				controlledDemoItems,
				controlledValue,
				controlledOpen,
				presets,
			};
		},
		template: `
		<div style="${storyContainerStyle}; display: flex; flex-direction: column; gap: var(--spacing--xl);">
			<section>
				<h3 style="margin: 0 0 var(--spacing--sm); font-size: var(--font-size--sm); font-weight: var(--font-weight--bold);">
					Controlled
				</h3>
				<Combobox
					key="controlled"
					:items="controlledDemoItems"
					v-model="controlledValue"
					v-model:open="controlledOpen"
					placeholder="Search..."
				/>
				<div style="display: flex; gap: var(--spacing--2xs); margin-top: var(--spacing--sm); flex-wrap: wrap;">
					<button
						v-for="preset in presets"
						:key="preset.label"
						type="button"
						style="
							padding: var(--spacing--3xs) var(--spacing--xs);
							border: var(--border);
							border-radius: var(--radius--2xs);
							background: var(--background--surface);
							color: var(--text-color);
							cursor: pointer;
							font: inherit;
							font-size: var(--font-size--xs);
						"
						@click="controlledValue = preset.value"
					>
						{{ preset.label }}
					</button>
					<button
						type="button"
						style="
							padding: var(--spacing--3xs) var(--spacing--xs);
							border: var(--border);
							border-radius: var(--radius--2xs);
							background: var(--background--surface);
							color: var(--text-color);
							cursor: pointer;
							font: inherit;
							font-size: var(--font-size--xs);
						"
						@click="controlledOpen = !controlledOpen"
					>
						{{ controlledOpen ? 'Close' : 'Open' }}
					</button>
				</div>
				<p style="margin-top: var(--spacing--sm); font-size: var(--font-size--sm);">
					Selected: <strong>{{ controlledValue ?? '(empty)' }}</strong>
					· Open: <strong>{{ controlledOpen }}</strong>
				</p>
			</section>
			<section>
				<h3 style="margin: 0 0 var(--spacing--sm); font-size: var(--font-size--sm); font-weight: var(--font-weight--bold);">
					Uncontrolled
				</h3>
				<Combobox
					key="uncontrolled"
					:items="controlledDemoItems"
					default-value="workflows"
					:default-open="false"
					placeholder="Search..."
				/>
			</section>
		</div>
		`,
	}),
} satisfies Story;

export const WithDisabledItem = {
	render: (args) => ({
		components: { Combobox },
		setup() {
			const value = ref(args.modelValue);
			return { args, value };
		},
		template: `
		<div style="${storyContainerStyle}">
			<Combobox
				v-bind="args"
				v-model="value"
				placeholder="Select status..."
			/>
		</div>
		`,
	}),
	args: {
		items: itemsWithDisabledOption,
		modelValue: undefined,
	},
} satisfies Story;

export const WithKeywords = {
	name: 'With Keywords',
	render: (args) => ({
		components: { Combobox },
		setup() {
			const value = ref(args.modelValue);
			return { args, value };
		},
		template: `
		<div style="${storyContainerStyle}">
			<Combobox
				v-bind="args"
				v-model="value"
				placeholder="Try 'America', 'Britain', or 'Deutschland'..."
			/>
		</div>
		`,
	}),
	args: {
		items: itemsWithKeywords,
		modelValue: undefined,
	},
	parameters: {
		docs: {
			description: {
				story:
					'Items can include `keywords` — extra strings matched during filtering (e.g. synonyms) without changing the displayed label. Try searching for "America", "Britain", or "Deutschland".',
			},
		},
	},
} satisfies Story;

export const WithIconsAndEmojis = {
	name: 'With Icons And Emojis',
	render: (args) => ({
		components: { Combobox, N8nInputLabel },
		setup() {
			const sizes: ComboboxSizes[] = ['mini', 'small', 'medium', 'large', 'xlarge'];
			const iconValues = Object.fromEntries(sizes.map((size) => [size, ref('light')]));
			const emojiValues = Object.fromEntries(sizes.map((size) => [size, ref('team')]));
			return { args, sizes, iconValues, emojiValues, iconItems, emojiItems };
		},
		template: `
		<div style="${storyContainerStyle}; display: flex; flex-direction: column; gap: var(--spacing--xl);">
			<section style="display: flex; flex-direction: column; gap: var(--spacing--md);">
				<h3 style="margin: 0; font-size: var(--font-size--sm); font-weight: var(--font-weight--bold);">
					Icon
				</h3>
				<N8nInputLabel v-for="size in sizes" :key="size" :label="size">
					<Combobox v-bind="args" v-model="iconValues[size].value" :items="iconItems" :size="size" />
				</N8nInputLabel>
			</section>
			<section style="display: flex; flex-direction: column; gap: var(--spacing--md);">
				<h3 style="margin: 0; font-size: var(--font-size--sm); font-weight: var(--font-weight--bold);">
					Emoji
				</h3>
				<N8nInputLabel v-for="size in sizes" :key="size" :label="size">
					<Combobox v-bind="args" v-model="emojiValues[size].value" :items="emojiItems" :size="size" />
				</N8nInputLabel>
			</section>
		</div>
		`,
	}),
	args: {},
} satisfies Story;

export const WithSlots = {
	render: (args) => ({
		components: { Combobox, N8nIcon },
		setup() {
			const value = ref(args.modelValue);
			return { args, value };
		},
		template: `
		<div style="${storyContainerStyle}">
			<Combobox v-bind="args" v-model="value">
				<template #item-leading="{ item, ui }">
					<N8nIcon v-if="item.icon?.type === 'icon'" :icon="item.icon.value" color="primary" v-bind="ui" />
				</template>

				<template #item-label="{ item }">
					Custom label: {{ item.label }}
				</template>

				<template #item-trailing="{ item, ui }">
					<N8nIcon v-if="item.icon?.type === 'icon'" :icon="item.icon.value" color="secondary" v-bind="ui" />
				</template>
			</Combobox>
		</div>
		`,
	}),
	args: {
		items: slotItems,
		modelValue: undefined,
	},
} satisfies Story;

const CREATE_FRUIT_VALUE = '__create_fruit__';

export const WithHeaderAndFooterActions = {
	name: 'With Header And Footer Actions',
	render: () => ({
		components: {
			Combobox,
			N8nDialog,
			N8nDialogBody,
			N8nDialogDescription,
			N8nDialogFooter,
			N8nDialogClose,
			N8nButton,
		},
		setup() {
			const value = ref<string | undefined>();
			const open = ref(false);
			const createOpen = ref(false);

			const options = [
				{ label: 'Apple', value: 'apple' },
				{ label: 'Banana', value: 'banana' },
				{ label: 'Orange', value: 'orange' },
			];

			const items = computed(() => [
				{
					type: 'group' as const,
					label: 'Suggested',
					items: options,
				},
				{ type: 'separator' as const },
				{
					label: 'Create new fruit',
					value: CREATE_FRUIT_VALUE,
					alwaysVisible: true,
					icon: { type: 'icon' as const, value: 'plus' },
					onSelect: (event: Event) => {
						event.preventDefault();
						open.value = false;
						createOpen.value = true;
					},
				},
			]);

			return { value, open, createOpen, items };
		},
		template: `
		<div style="${storyContainerStyle}">
			<Combobox
				v-model="value"
				v-model:open="open"
				:items="items"
				placeholder="Select a fruit..."
			/>
			<N8nDialog
				v-model:open="createOpen"
				header="Create new fruit"
				size="small"
			>
				<N8nDialogBody>
					<N8nDialogDescription>
						This action item uses onSelect with preventDefault so it never becomes the Combobox value.
					</N8nDialogDescription>
				</N8nDialogBody>
				<N8nDialogFooter>
					<N8nDialogClose as-child>
						<N8nButton label="Cancel" variant="outline" />
					</N8nDialogClose>
					<N8nDialogClose as-child>
						<N8nButton label="Create" variant="solid" />
					</N8nDialogClose>
				</N8nDialogFooter>
			</N8nDialog>
		</div>
		`,
	}),
	parameters: {
		docs: {
			description: {
				story:
					'Footer actions stay inside `role="listbox"` as options. Use `onSelect` with `event.preventDefault()` so choosing the action closes/opens a modal without updating `modelValue`.',
			},
		},
	},
} satisfies Story;

export const WithForm = {
	name: 'With Form',
	render: () => ({
		components: { Combobox, N8nButton, N8nInput },
		setup() {
			const name = ref('');
			const status = ref<string | undefined>();
			const fruits = ref<string[]>(['apple', 'banana']);
			const notes = ref('');

			return { name, status, fruits, notes, statusItems, fruitItems };
		},
		template: `
		<form
			style="${storyContainerStyle}; display: flex; flex-direction: column; gap: var(--spacing--md);"
			@submit.prevent
		>
			<label style="display: flex; flex-direction: column; gap: var(--spacing--2xs); font-size: var(--font-size--sm);">
				Name
				<N8nInput v-model="name" placeholder="Enter name..." />
			</label>
			<label style="display: flex; flex-direction: column; gap: var(--spacing--2xs); font-size: var(--font-size--sm);">
				Status
				<Combobox
					:items="statusItems"
					v-model="status"
					placeholder="Search status..."
				/>
			</label>
			<label style="display: flex; flex-direction: column; gap: var(--spacing--2xs); font-size: var(--font-size--sm);">
				Fruits
				<Combobox
					:items="fruitItems"
					v-model="fruits"
					multiple
					clearable
					placeholder="Select fruits..."
				/>
			</label>
			<label style="display: flex; flex-direction: column; gap: var(--spacing--2xs); font-size: var(--font-size--sm);">
				Notes
				<N8nInput v-model="notes" placeholder="Enter notes..." />
			</label>
			<N8nButton type="submit" variant="solid" label="Submit" style="width: 100%;" />
		</form>
		`,
	}),
	parameters: {
		docs: {
			description: {
				story:
					'Single and multiple Comboboxes between N8nInput fields. Use Tab / Shift+Tab to verify focus moves correctly into and out of each combobox.',
			},
		},
	},
} satisfies Story;

const overflowItems: ComboboxItemType[] = [
	{ label: 'OK', value: 'ok' },
	{
		label: 'Quarterly automation rollout for customer onboarding',
		value: 'long-1',
	},
	{
		label: 'Failed to refresh OAuth token for the connected CRM workspace',
		value: 'long-2',
	},
];

export const ItemOverflow = {
	name: 'Item Overflow',
	render: () => ({
		components: { Combobox, N8nInputLabel },
		setup() {
			const truncateValue = ref<string>();
			const wrapValue = ref<string>();
			return { overflowItems, truncateValue, wrapValue };
		},
		template: `
		<div style="display: flex; flex-direction: column; gap: var(--spacing--lg);">
			<N8nInputLabel label="Truncate">
				<div style="width: 160px;">
					<Combobox
						:items="overflowItems"
						v-model="truncateValue"
						placeholder="Truncate"
					/>
				</div>
			</N8nInputLabel>
			<N8nInputLabel label="Wrap">
				<div style="width: 160px;">
					<Combobox
						:items="overflowItems"
						v-model="wrapValue"
						item-overflow="wrap"
						placeholder="Wrap"
					/>
				</div>
			</N8nInputLabel>
		</div>
		`,
	}),
} satisfies Story;

const shortMenuItems: ComboboxItemType[] = [
	{ label: 'OK', value: 'ok' },
	{ label: 'Done', value: 'done' },
	{ label: 'Sync', value: 'sync' },
];

export const MenuWidth = {
	name: 'Menu Width',
	render: () => ({
		components: { Combobox, N8nInputLabel },
		setup() {
			const triggerNarrow = ref<string>();
			const triggerWide = ref<string>();
			const contentNarrow = ref<string>();
			const shortTrigger = ref<string>();
			const shortContent = ref<string>();
			const customWidth = ref<string>();
			const narrowerWidth = ref<string>();
			const maxWidthOnly = ref<string>();
			return {
				overflowItems,
				shortMenuItems,
				triggerNarrow,
				triggerWide,
				contentNarrow,
				shortTrigger,
				shortContent,
				customWidth,
				narrowerWidth,
				maxWidthOnly,
			};
		},
		template: `
		<div style="display: flex; flex-direction: column; gap: var(--spacing--lg);">
			<N8nInputLabel label="Matches the Input (160px)">
				<div style="width: 160px;">
					<Combobox
						:items="overflowItems"
						v-model="triggerNarrow"
						placeholder="Search"
					/>
				</div>
			</N8nInputLabel>
			<N8nInputLabel label="Matches the Input (320px)">
				<div style="width: 320px;">
					<Combobox
						:items="overflowItems"
						v-model="triggerWide"
						placeholder="Search"
					/>
				</div>
			</N8nInputLabel>
			<N8nInputLabel label="Sizes to the Item Labels (160px Input)">
				<div style="width: 160px;">
					<Combobox
						:items="overflowItems"
						v-model="contentNarrow"
						menu-width="content"
						placeholder="Search"
					/>
				</div>
			</N8nInputLabel>
			<N8nInputLabel label="Short Labels Still Match the Input (320px)">
				<div style="width: 320px;">
					<Combobox
						:items="shortMenuItems"
						v-model="shortTrigger"
						placeholder="Search"
					/>
				</div>
			</N8nInputLabel>
			<N8nInputLabel label="Short Labels, Sizes to the Items (320px Input)">
				<div style="width: 320px;">
					<Combobox
						:items="shortMenuItems"
						v-model="shortContent"
						menu-width="content"
						placeholder="Search"
					/>
				</div>
			</N8nInputLabel>
			<N8nInputLabel label="Custom Width (280px Menu, 160px Input)">
				<div style="width: 160px;">
					<Combobox
						:items="overflowItems"
						v-model="customWidth"
						content-class="combobox-menu-custom"
						placeholder="Search"
					/>
				</div>
			</N8nInputLabel>
			<N8nInputLabel label="Custom Width Narrower Than the Input (300px Menu, 400px Input)">
				<div style="width: 400px;">
					<Combobox
						:items="overflowItems"
						v-model="narrowerWidth"
						content-class="combobox-menu-narrow"
						placeholder="Search"
					/>
				</div>
			</N8nInputLabel>
			<N8nInputLabel label="Custom Max Width (240px Menu, 400px Input)">
				<div style="width: 400px;">
					<Combobox
						:items="overflowItems"
						v-model="maxWidthOnly"
						content-class="combobox-menu-max"
						placeholder="Search"
					/>
				</div>
			</N8nInputLabel>
			<component is="style">
				.combobox-menu-custom { --n8n-combobox--content-width: 280px; }
				.combobox-menu-narrow { --n8n-combobox--content-width: 300px; }
				.combobox-menu-max { --n8n-combobox--content-max-width: 240px; }
			</component>
		</div>
		`,
	}),
} satisfies Story;
