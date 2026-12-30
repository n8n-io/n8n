import { computed } from 'vue';
import { configure, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createTestingPinia } from '@pinia/testing';
import { STORES } from '@n8n/stores';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentKnowledgeCollectionDto } from '@n8n/api-types';

import { createComponentRenderer } from '@/__tests__/render';
import { VIEWS } from '@n8n/frontend-constants/views';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import AgentKnowledgeCollectionsPanel from '@/features/agents/components/AgentKnowledgeCollectionsPanel.vue';

configure({ testIdAttribute: 'data-testid' });

const sandbox = vi.hoisted(() => ({ configured: true }));
vi.mock('@/features/shared/knowledge/useIsKnowledgeSandboxConfigured', async () => {
	const { computed } = await import('vue');
	return { useIsKnowledgeSandboxConfigured: () => computed(() => sandbox.configured) };
});
vi.mock('@/features/agents/composables/useAgentProjectBreadcrumb', () => ({
	useAgentProjectBreadcrumb: () => ({ projectName: computed(() => 'Darwin') }),
}));

const showMessage = vi.fn();
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showMessage }) }));
const track = vi.fn();
vi.mock('@n8n/composables/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));
vi.mock('@n8n/stores/useRootStore', () => ({ useRootStore: () => ({ restApiContext: {} }) }));
vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({
		resolve: ({ name, params }: { name: string; params?: Record<string, string> }) => ({
			href: params?.collectionId
				? `/settings/context/collections/${params.collectionProjectId}/${params.collectionId}`
				: `/${name}`,
		}),
	}),
}));
vi.mock('@n8n/i18n', () => {
	const i18n = {
		baseText: (key: string, options?: { interpolate?: Record<string, string> }) =>
			options?.interpolate ? `${key} ${Object.values(options.interpolate).join(',')}` : key,
	};
	return { useI18n: () => i18n, i18n, i18nInstance: { install: vi.fn() } };
});

vi.mock('@/features/agents/components/modals/AgentModal.vue', async () => ({
	default: (await import('./utils/AgentModalTestStub')).AgentModalTestStub,
}));
vi.mock('@/features/shared/toolsConnection/ToolsConnectionModal.vue', () => ({
	default: {
		props: ['items', 'categories', 'noResultsMessage', 'createAction'],
		emits: ['connect', 'disconnect', 'update:searchQuery', 'create'],
		template: `
			<div>
				<button
					v-if="createAction"
					:data-testid="createAction.testId"
					@click="$emit('create')"
				>{{ createAction.label }}|{{ createAction.description }}</button>
				<input data-testid="picker-search" @input="$emit('update:searchQuery', $event.target.value)" />
				<span data-testid="picker-categories">{{ categories.join(',') }}</span>
				<slot v-if="items.length === 0" name="empty" />
				<p data-testid="picker-no-results">{{ noResultsMessage }}</p>
				<div
					v-for="item in items"
					:key="item.id"
					data-testid="picker-row"
					:data-add-disabled-reason="item.addDisabledReason"
				>
					<span>{{ item.title }}</span>
					<span>{{ item.description }}</span>
					<span>{{ item.summary }}</span>
					<button v-if="item.attached" :data-testid="'picker-remove-' + item.collectionId" @click="$emit('disconnect', item)" />
					<button v-else :data-testid="'picker-add-' + item.collectionId" @click="$emit('connect', item)" />
				</div>
			</div>
		`,
	},
}));

vi.mock('@/features/shared/knowledge/CollectionsSandboxCallout.vue', () => ({
	default: { template: '<div data-testid="collections-sandbox-callout" />' },
}));

vi.mock('@/features/shared/knowledge/CollectionModal.vue', () => ({
	default: {
		props: ['open', 'projectId', 'projectHint', 'telemetrySource'],
		emits: ['update:open', 'created'],
		template: `
			<div
				v-if="open"
				data-testid="collection-modal"
				:data-project-id="projectId"
				:data-project-hint="projectHint"
				:data-telemetry-source="JSON.stringify(telemetrySource)"
			>
				<button
					data-testid="collection-modal-emit-created"
					@click="$emit('created', { id: 'new', name: 'New' })"
				/>
				<button data-testid="collection-modal-cancel" @click="$emit('update:open', false)" />
			</div>
		`,
	},
}));

const renderPanel = createComponentRenderer(AgentKnowledgeCollectionsPanel, {
	props: { projectId: 'project-1', agentId: 'agent-1', collections: [] },
});

function collection(id: string, usedByAgent = false): AgentKnowledgeCollectionDto {
	return {
		id,
		name: `Collection ${id}`,
		description: `About ${id}`,
		fileCount: 3,
		totalSizeBytes: 600 * 1024 * 1024,
		usedByAgent,
	};
}

const defaultCollections = () => [collection('a', true), collection('b')];

/** The user's projects, with the scopes that decide whether the user can create a collection. */
function projectsState(scopes: string[]) {
	return {
		[STORES.PROJECTS]: {
			personalProject: { id: 'personal-1', type: 'personal', scopes: [] },
			myProjects: [{ id: 'project-1', name: 'Darwin', type: 'team', scopes }],
		},
	};
}

function render(
	props: {
		disabled?: boolean;
		agentName?: string;
		collections?: AgentKnowledgeCollectionDto[];
		addDisabledReason?: string;
		availableBytes?: number;
		limitBytes?: number;
		usedBytes?: number;
	} = {},
	projectScopes: string[] = [],
) {
	return renderPanel({
		props: { collections: defaultCollections(), ...props },
		pinia: createTestingPinia({ initialState: projectsState(projectScopes) }),
	});
}

function chipNames(result: ReturnType<typeof render>) {
	return result.queryAllByTestId('agent-collections-chip').map((chip) => chip.textContent?.trim());
}

function emitted(result: ReturnType<typeof render>, event: string) {
	return result.emitted<unknown[]>()[event] ?? [];
}

describe('AgentKnowledgeCollectionsPanel', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		sandbox.configured = true;
	});

	it('shows only the added collections as pills, with their size', () => {
		const result = render();

		expect(chipNames(result)).toEqual(['Collection a 600 MB']);
	});

	it('shows the storage that the collections use in the header', () => {
		const { getByTestId } = render({ usedBytes: 8 * 1024 * 1024 });

		expect(getByTestId('agent-collections-used')).toHaveTextContent('8 MB');
	});

	it('disables the add button with the reason that the host gives', () => {
		const result = render({ addDisabledReason: 'No storage left.' });

		expect(result.getByTestId('agent-collections-add')).toHaveAttribute('aria-disabled', 'true');
	});

	it('offers Add collection when the agent has no collections', () => {
		const result = render({ collections: [collection('b')] });

		expect(chipNames(result)).toEqual([]);
		expect(result.getByTestId('agent-collections-add')).toHaveTextContent(
			'agents.builder.collections.add',
		);
	});

	it('disables the empty-state add button with the reason that the host gives', () => {
		const result = render({ collections: [], addDisabledReason: 'No storage left.' });

		expect(result.getByTestId('agent-collections-add')).toHaveAttribute('aria-disabled', 'true');
	});

	it('asks the host to read the list again when the picker opens', async () => {
		const result = render();

		await userEvent.click(result.getByTestId('agent-collections-add'));

		expect(emitted(result, 'reload')).toHaveLength(1);
	});

	it('lists every collection with its description in the picker, and asks to add one', async () => {
		const result = render();
		await userEvent.click(result.getByTestId('agent-collections-add'));

		expect(result.getAllByTestId('picker-row').map((row) => row.textContent?.trim())).toEqual([
			'Collection aAbout asettings.context.collections.fileCount 3 · 600 MB',
			'Collection bAbout bsettings.context.collections.fileCount 3 · 600 MB',
		]);

		await userEvent.click(result.getByTestId('picker-add-b'));

		expect(emitted(result, 'set-membership')).toEqual([['b', true]]);
	});

	it('gives every picker row the sandbox reason while no sandbox is configured, and keeps remove working', async () => {
		sandbox.configured = false;
		const result = render();
		await userEvent.click(result.getByTestId('agent-collections-add'));

		expect(result.getAllByTestId('picker-row')).toHaveLength(2);
		for (const row of result.getAllByTestId('picker-row')) {
			expect(row).toHaveAttribute(
				'data-add-disabled-reason',
				'settings.context.collections.needsSandbox',
			);
		}

		await userEvent.click(result.getByTestId('picker-remove-a'));

		expect(emitted(result, 'set-membership')).toEqual([['a', false]]);
	});

	it('disables a collection that does not fit, with the space left, and keeps the ones that fit', async () => {
		const MB = 1024 * 1024;
		const result = render({
			collections: [
				collection('a', true),
				collection('b'),
				{ ...collection('c'), totalSizeBytes: 100 * MB },
			],
			availableBytes: 100 * MB,
			limitBytes: 1536 * MB,
		});
		await userEvent.click(result.getByTestId('agent-collections-add'));

		const reasons = Object.fromEntries(
			result
				.getAllByTestId('picker-row')
				.map((row) => [
					row.textContent?.slice(0, 12),
					row.getAttribute('data-add-disabled-reason'),
				]),
		);
		expect(reasons).toEqual({
			'Collection a': null,
			'Collection b': 'agents.builder.storage.collectionDoesNotFit 600 MB,100 MB,1.5 GB',
			'Collection c': null,
		});
	});

	it('shows the sandbox callout at the top of the picker while no sandbox is configured', async () => {
		sandbox.configured = false;
		const result = render();
		await userEvent.click(result.getByTestId('agent-collections-add'));

		const notice = await result.findByTestId('agent-modal-header-notice');
		expect(within(notice).getByTestId('collections-sandbox-callout')).toBeInTheDocument();
	});

	it('gives the picker rows no reason and no sandbox callout while a sandbox is configured', async () => {
		const result = render();
		await userEvent.click(result.getByTestId('agent-collections-add'));

		expect(result.getAllByTestId('picker-row')).toHaveLength(2);
		for (const row of result.getAllByTestId('picker-row')) {
			expect(row).not.toHaveAttribute('data-add-disabled-reason');
		}
		expect(result.queryByTestId('collections-sandbox-callout')).not.toBeInTheDocument();
	});

	it('opens a new collection without adding it, and says why, while no sandbox is configured', async () => {
		sandbox.configured = false;
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		const result = render({}, ['agent:update']);
		await userEvent.click(result.getByTestId('agent-collections-add'));
		await userEvent.click(await result.findByTestId('agent-collections-picker-create'));

		await userEvent.click(result.getByTestId('collection-modal-emit-created'));

		expect(open).toHaveBeenCalledWith(
			'/settings/context/collections/project-1/new',
			'_blank',
			'noopener',
		);
		expect(emitted(result, 'set-membership')).toEqual([]);
		// The picker read the list on open, and reads it again to show the new collection.
		expect(emitted(result, 'reload')).toHaveLength(2);
		expect(showMessage).toHaveBeenCalledWith({
			type: 'info',
			title: 'agents.builder.collections.createdNotAdded.title',
			message: 'agents.builder.collections.createdNotAdded.message',
		});
		open.mockRestore();
	});

	it('asks to remove a collection from the picker', async () => {
		const result = render();
		await userEvent.click(result.getByTestId('agent-collections-add'));

		await userEvent.click(await result.findByTestId('picker-remove-a'));

		expect(emitted(result, 'set-membership')).toEqual([['a', false]]);
	});

	it('asks to remove a collection from the x on its pill', async () => {
		const result = render();

		const remove = await result.findByTestId('agent-collections-chip-remove');
		expect(remove).toHaveAccessibleName('agents.pillField.remove Collection a');
		await userEvent.click(remove);

		expect(emitted(result, 'set-membership')).toEqual([['a', false]]);
	});

	it('opens a pill in a new tab', async () => {
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		const result = render();

		await userEvent.click(await result.findByTestId('agent-collections-chip'));

		expect(open).toHaveBeenCalledWith(
			'/settings/context/collections/project-1/a',
			'_blank',
			'noopener',
		);
		open.mockRestore();
	});

	it('does not let a user who cannot edit the agent remove a pill', async () => {
		const result = render({ disabled: true });

		expect(chipNames(result)).toEqual(['Collection a 600 MB']);
		expect(result.queryByTestId('agent-collections-chip-remove')).not.toBeInTheDocument();
	});

	it('gives the picker only the All category, and explains collections when the project has none', async () => {
		const result = render({ collections: [] });
		await userEvent.click(result.getByTestId('agent-collections-add'));

		expect(await result.findByTestId('picker-categories')).toHaveTextContent(/^all$/);
		const empty = await result.findByTestId('agent-collections-picker-empty');
		expect(empty).toHaveTextContent('agents.builder.collections.picker.empty.heading');
		expect(empty).toHaveTextContent('agents.builder.collections.picker.empty.description');
	});

	it('names the search text in the no-match message', async () => {
		const result = render();
		await userEvent.click(result.getByTestId('agent-collections-add'));

		await userEvent.type(await result.findByTestId('picker-search'), ' invoices ');

		expect(result.getByTestId('picker-no-results')).toHaveTextContent(
			'agents.builder.collections.picker.noResults invoices',
		);
	});

	it('opens Settings > Context > Collections in a new tab from Manage collections', async () => {
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		const result = render();
		await userEvent.click(result.getByTestId('agent-collections-add'));

		await userEvent.click(await result.findByTestId('agent-collections-picker-manage'));

		expect(open).toHaveBeenCalledWith(
			`/${VIEWS.SETTINGS_CONTEXT_COLLECTIONS}`,
			'_blank',
			'noopener',
		);
		open.mockRestore();
	});

	it('offers the create row above existing collections when the user can edit agents in the agent project', async () => {
		const result = render({}, ['agent:update']);
		await userEvent.click(result.getByTestId('agent-collections-add'));

		expect(await result.findByTestId('agent-collections-picker-create')).toHaveTextContent(
			'agents.builder.collections.picker.create|agents.builder.collections.picker.create.description Darwin',
		);
	});

	it('offers to create from the empty state instead of the create row when the project has no collections', async () => {
		const result = render({ collections: [] }, ['agent:update']);
		await userEvent.click(result.getByTestId('agent-collections-add'));

		const empty = await result.findByTestId('agent-collections-picker-empty');
		expect(result.queryByTestId('agent-collections-picker-create')).not.toBeInTheDocument();

		await userEvent.click(
			within(empty).getByRole('button', { name: 'agents.builder.collections.picker.create' }),
		);

		expect(result.getByTestId('collection-modal')).toHaveAttribute('data-project-id', 'project-1');
	});

	it('hides the create row above existing collections when the user cannot edit agents in the agent project', async () => {
		const result = render({}, ['agent:read']);
		await userEvent.click(result.getByTestId('agent-collections-add'));

		expect(await result.findAllByTestId('picker-row')).not.toHaveLength(0);
		expect(result.queryByTestId('agent-collections-picker-create')).not.toBeInTheDocument();
	});

	it('offers no create action when the user cannot edit agents in the agent project', async () => {
		const result = render({ collections: [] }, ['agent:read']);
		await userEvent.click(result.getByTestId('agent-collections-add'));

		const empty = await result.findByTestId('agent-collections-picker-empty');
		expect(within(empty).queryByRole('button')).not.toBeInTheDocument();
		expect(result.queryByTestId('agent-collections-picker-create')).not.toBeInTheDocument();
	});

	it('creates over the open picker in the agent project, then adds the collection and opens it in a new tab', async () => {
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		const result = render({ agentName: 'Support bot' }, ['agent:update']);
		await userEvent.click(result.getByTestId('agent-collections-add'));

		await userEvent.click(await result.findByTestId('agent-collections-picker-create'));

		expect(result.getByTestId('agent-collections-picker')).toBeInTheDocument();
		expect(result.getByTestId('collection-modal')).toHaveAttribute('data-project-id', 'project-1');
		expect(result.getByTestId('collection-modal')).toHaveAttribute(
			'data-project-hint',
			'agents.builder.collections.create.projectHint Support bot',
		);
		expect(result.getByTestId('collection-modal')).toHaveAttribute(
			'data-telemetry-source',
			JSON.stringify({ source: 'agent', agentId: 'agent-1' }),
		);

		await userEvent.click(result.getByTestId('collection-modal-emit-created'));

		expect(emitted(result, 'set-membership')).toEqual([['new', true]]);
		expect(open).toHaveBeenCalledWith(
			'/settings/context/collections/project-1/new',
			'_blank',
			'noopener',
		);
		expect(result.queryByTestId('collection-modal')).not.toBeInTheDocument();
		expect(result.getByTestId('agent-collections-picker')).toBeInTheDocument();
		expect(showMessage).not.toHaveBeenCalled();
		open.mockRestore();
	});

	it('tracks the start of a create when the user picks create', async () => {
		const result = render({}, ['agent:update']);
		await userEvent.click(result.getByTestId('agent-collections-add'));
		track.mockClear();

		await userEvent.click(await result.findByTestId('agent-collections-picker-create'));

		expect(track).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.AGENTS.USER_STARTED_CREATING_KNOWLEDGE_COLLECTION,
			{ source: 'agent', agent_id: 'agent-1', push_ref: undefined },
		);
	});

	it('returns to the open picker when the user cancels the create dialog', async () => {
		const result = render({}, ['agent:update']);
		await userEvent.click(result.getByTestId('agent-collections-add'));
		await userEvent.click(await result.findByTestId('agent-collections-picker-create'));

		await userEvent.click(result.getByTestId('collection-modal-cancel'));

		expect(result.queryByTestId('collection-modal')).not.toBeInTheDocument();
		expect(result.getByTestId('agent-collections-picker')).toBeInTheDocument();
		expect(emitted(result, 'set-membership')).toEqual([]);
	});
});
