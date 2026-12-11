import { computed } from 'vue';
import { configure, waitFor, within } from '@testing-library/vue';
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

const listAgentKnowledgeCollections = vi.fn();
const addAgentKnowledgeCollection = vi.fn();
const removeAgentKnowledgeCollection = vi.fn();
const sandbox = vi.hoisted(() => ({ configured: true }));
vi.mock('@/features/shared/knowledge/useIsKnowledgeSandboxConfigured', async () => {
	const { computed } = await import('vue');
	return { useIsKnowledgeSandboxConfigured: () => computed(() => sandbox.configured) };
});
vi.mock('@/features/agents/composables/useAgentApi', () => ({
	listAgentKnowledgeCollections: async (...args: unknown[]) =>
		await listAgentKnowledgeCollections(...args),
	addAgentKnowledgeCollection: async (...args: unknown[]) =>
		await addAgentKnowledgeCollection(...args),
	removeAgentKnowledgeCollection: async (...args: unknown[]) =>
		await removeAgentKnowledgeCollection(...args),
}));
const fetchProjectCollections = vi.fn();
vi.mock('@/features/shared/knowledge/collections.api', () => ({
	fetchProjectCollections: async (...args: unknown[]) => await fetchProjectCollections(...args),
}));
vi.mock('@/features/agents/composables/useAgentProjectBreadcrumb', () => ({
	useAgentProjectBreadcrumb: () => ({ projectName: computed(() => 'Darwin') }),
}));

const showError = vi.fn();
const showMessage = vi.fn();
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError, showMessage }) }));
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
vi.mock('@/features/agents/components/AgentItemContextMenu.vue', () => ({
	default: {
		props: ['disabled', 'removeLabel'],
		emits: ['remove'],
		template: `<div><slot /><button data-testid="chip-menu-remove" :disabled="disabled" @click="$emit('remove')">{{ removeLabel }}</button></div>`,
	},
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
	props: { projectId: 'project-1', agentId: 'agent-1' },
});

function collection(id: string, usedByAgent = false): AgentKnowledgeCollectionDto {
	return {
		id,
		name: `Collection ${id}`,
		description: `About ${id}`,
		fileCount: 3,
		usedByAgent,
	};
}

/** A request that stays open until the test settles it. */
function deferred() {
	let resolve!: (value: unknown) => void;
	let reject!: (error: Error) => void;
	const promise = new Promise((done, fail) => {
		resolve = done;
		reject = fail;
	});
	return { promise, resolve, reject };
}

/** The user's projects, with the scopes that decide whether the user can create a collection. */
function projectsState(scopes: string[]) {
	return {
		[STORES.PROJECTS]: {
			personalProject: { id: 'personal-1', type: 'personal', scopes: [] },
			myProjects: [{ id: 'project-1', name: 'Darwin', type: 'team', scopes }],
		},
	};
}

async function render(
	props: { disabled?: boolean; agentName?: string } = {},
	projectScopes: string[] = [],
) {
	const result = renderPanel({
		props,
		pinia: createTestingPinia({ initialState: projectsState(projectScopes) }),
	});
	await waitFor(() => expect(listAgentKnowledgeCollections).toHaveBeenCalled());
	await waitFor(() => expect(result.queryByTestId('agent-collections-add')).not.toBeNull());
	return result;
}

function chipNames(result: Awaited<ReturnType<typeof render>>) {
	return result.queryAllByTestId('agent-collections-chip').map((chip) => chip.textContent?.trim());
}

describe('AgentKnowledgeCollectionsPanel', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		sandbox.configured = true;
		// The panel reads the list again after a change, so the mocks keep the server state.
		let server = [collection('a', true), collection('b')];
		const setOnServer = (id: string, usedByAgent: boolean) => {
			server = server.map((item) => (item.id === id ? { ...item, usedByAgent } : item));
			return { success: true };
		};
		listAgentKnowledgeCollections.mockImplementation(async () => server);
		addAgentKnowledgeCollection.mockImplementation(
			async (_context, _projectId, _agentId, id: string) => setOnServer(id, true),
		);
		removeAgentKnowledgeCollection.mockImplementation(
			async (_context, _projectId, _agentId, id: string) => setOnServer(id, false),
		);
	});

	it('shows only the added collections as pills', async () => {
		const result = await render();

		expect(listAgentKnowledgeCollections).toHaveBeenCalledWith({}, 'project-1', 'agent-1');
		await waitFor(() => expect(chipNames(result)).toEqual(['Collection a']));
	});

	it('offers Add collection when the agent has no collections', async () => {
		listAgentKnowledgeCollections.mockResolvedValue([collection('b')]);
		const result = await render();

		expect(chipNames(result)).toEqual([]);
		expect(result.getByTestId('agent-collections-add')).toHaveTextContent(
			'agents.builder.collections.add',
		);
	});

	it('lists every collection with its description in the picker, and adds one', async () => {
		const result = await render();
		await userEvent.click(result.getByTestId('agent-collections-add'));

		await waitFor(() =>
			expect(result.getAllByTestId('picker-row').map((row) => row.textContent?.trim())).toEqual([
				'Collection aAbout asettings.context.collections.fileCount 3',
				'Collection bAbout bsettings.context.collections.fileCount 3',
			]),
		);

		await userEvent.click(result.getByTestId('picker-add-b'));

		expect(addAgentKnowledgeCollection).toHaveBeenCalledWith({}, 'project-1', 'agent-1', 'b');
		expect(chipNames(result)).toEqual(['Collection a', 'Collection b']);
	});

	it('gives every picker row the sandbox reason while no sandbox is configured, and keeps remove working', async () => {
		sandbox.configured = false;
		const result = await render();
		await userEvent.click(result.getByTestId('agent-collections-add'));

		await waitFor(() => expect(result.getAllByTestId('picker-row')).toHaveLength(2));
		for (const row of result.getAllByTestId('picker-row')) {
			expect(row).toHaveAttribute(
				'data-add-disabled-reason',
				'settings.context.collections.needsSandbox',
			);
		}

		await userEvent.click(result.getByTestId('picker-remove-a'));

		expect(removeAgentKnowledgeCollection).toHaveBeenCalledWith({}, 'project-1', 'agent-1', 'a');
	});

	it('shows the sandbox callout at the top of the picker while no sandbox is configured', async () => {
		sandbox.configured = false;
		const result = await render();
		await userEvent.click(result.getByTestId('agent-collections-add'));

		const notice = await result.findByTestId('agent-modal-header-notice');
		expect(within(notice).getByTestId('collections-sandbox-callout')).toBeInTheDocument();
	});

	it('gives the picker rows no reason and no sandbox callout while a sandbox is configured', async () => {
		const result = await render();
		await userEvent.click(result.getByTestId('agent-collections-add'));

		await waitFor(() => expect(result.getAllByTestId('picker-row')).toHaveLength(2));
		for (const row of result.getAllByTestId('picker-row')) {
			expect(row).not.toHaveAttribute('data-add-disabled-reason');
		}
		expect(result.queryByTestId('collections-sandbox-callout')).not.toBeInTheDocument();
	});

	it('opens a new collection without adding it, and says why, while no sandbox is configured', async () => {
		sandbox.configured = false;
		let server = [collection('a', true), collection('b')];
		listAgentKnowledgeCollections.mockImplementation(async () => server);
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		const result = await render({}, ['agent:update']);
		await userEvent.click(result.getByTestId('agent-collections-add'));
		await userEvent.click(await result.findByTestId('agent-collections-picker-create'));

		server = [...server, collection('new')];
		await userEvent.click(result.getByTestId('collection-modal-emit-created'));

		await waitFor(() =>
			expect(open).toHaveBeenCalledWith(
				'/settings/context/collections/project-1/new',
				'_blank',
				'noopener',
			),
		);
		expect(addAgentKnowledgeCollection).not.toHaveBeenCalled();
		await waitFor(() =>
			expect(result.getAllByTestId('picker-row').map((row) => row.textContent)).toContain(
				'Collection newAbout newsettings.context.collections.fileCount 3',
			),
		);
		expect(showMessage).toHaveBeenCalledWith({
			type: 'info',
			title: 'agents.builder.collections.createdNotAdded.title',
			message: 'agents.builder.collections.createdNotAdded.message',
		});
		open.mockRestore();
	});

	it('removes a collection from the picker', async () => {
		const result = await render();
		await userEvent.click(result.getByTestId('agent-collections-add'));

		await userEvent.click(await result.findByTestId('picker-remove-a'));

		expect(removeAgentKnowledgeCollection).toHaveBeenCalledWith({}, 'project-1', 'agent-1', 'a');
		expect(chipNames(result)).toEqual([]);
	});

	it('removes a collection from the pill menu', async () => {
		const result = await render();

		const remove = await result.findByTestId('chip-menu-remove');
		expect(remove).toHaveTextContent('agents.builder.collections.remove');
		await userEvent.click(remove);

		expect(removeAgentKnowledgeCollection).toHaveBeenCalledWith({}, 'project-1', 'agent-1', 'a');
		expect(chipNames(result)).toEqual([]);
	});

	it('puts the pill back and reports the error when a remove fails', async () => {
		removeAgentKnowledgeCollection.mockRejectedValue(new Error('nope'));
		const result = await render();

		await userEvent.click(await result.findByTestId('chip-menu-remove'));

		await waitFor(() => expect(chipNames(result)).toEqual(['Collection a']));
		expect(showError).toHaveBeenCalledWith(
			expect.any(Error),
			'agents.builder.collections.removeError',
		);
	});

	it('ignores a second click on a collection while its first request runs', async () => {
		const add = deferred();
		addAgentKnowledgeCollection.mockReturnValue(add.promise);
		const result = await render();
		await userEvent.click(result.getByTestId('agent-collections-add'));

		await userEvent.click(await result.findByTestId('picker-add-b'));
		await userEvent.click(await result.findByTestId('picker-remove-b'));
		listAgentKnowledgeCollections.mockResolvedValue([collection('a', true), collection('b', true)]);
		add.resolve({ success: true });

		await waitFor(() => expect(chipNames(result)).toEqual(['Collection a', 'Collection b']));
		expect(removeAgentKnowledgeCollection).not.toHaveBeenCalled();
	});

	it('drops a list read that overlaps a request, and reads the list again after it', async () => {
		const remove = deferred();
		removeAgentKnowledgeCollection.mockReturnValue(remove.promise);
		const result = await render();

		await userEvent.click(await result.findByTestId('chip-menu-remove'));
		// The picker reads the list while the remove still runs, and the server still has it.
		await userEvent.click(result.getByTestId('agent-collections-add'));
		await waitFor(() => expect(listAgentKnowledgeCollections).toHaveBeenCalledTimes(2));
		expect(chipNames(result)).toEqual([]);

		listAgentKnowledgeCollections.mockResolvedValue([collection('a'), collection('b')]);
		remove.resolve({ success: true });

		await waitFor(() => expect(listAgentKnowledgeCollections).toHaveBeenCalledTimes(3));
		expect(await result.findByTestId('picker-add-a')).toBeInTheDocument();
		expect(chipNames(result)).toEqual([]);
	});

	it('ignores a request from an earlier visit after a switch away and back to the agent', async () => {
		const oldRemove = deferred();
		removeAgentKnowledgeCollection.mockReturnValueOnce(oldRemove.promise);
		const result = await render();

		await userEvent.click(await result.findByTestId('chip-menu-remove'));
		await result.rerender({ agentId: 'agent-2' });
		await result.rerender({ agentId: 'agent-1' });
		await waitFor(() => expect(chipNames(result)).toEqual(['Collection a']));

		// The earlier request still runs, but the new visit can remove the collection.
		const newRemove = deferred();
		removeAgentKnowledgeCollection.mockReturnValueOnce(newRemove.promise);
		await userEvent.click(await result.findByTestId('chip-menu-remove'));
		expect(removeAgentKnowledgeCollection).toHaveBeenCalledTimes(2);

		oldRemove.reject(new Error('nope'));
		await userEvent.click(await result.findByTestId('agent-collections-add'));
		await userEvent.click(await result.findByTestId('picker-add-a'));

		// The new remove still runs, so the second click on the same collection waits for it.
		expect(addAgentKnowledgeCollection).not.toHaveBeenCalled();
		expect(showError).not.toHaveBeenCalled();
		expect(chipNames(result)).toEqual([]);
	});

	describe('agent that is not saved yet', () => {
		async function renderUnsaved(ensureAgentPersisted: () => Promise<void> = async () => {}) {
			const result = renderPanel({
				props: { agentUnsaved: true, ensureAgentPersisted },
				pinia: createTestingPinia({ initialState: projectsState(['agent:update']) }),
			});
			await waitFor(() => expect(fetchProjectCollections).toHaveBeenCalledWith({}, 'project-1'));
			await userEvent.click(result.getByTestId('agent-collections-add'));
			await waitFor(() => expect(result.getAllByTestId('picker-row')).toHaveLength(2));
			return result;
		}

		beforeEach(() => {
			fetchProjectCollections.mockResolvedValue([
				{ ...collection('b'), name: 'Billing' },
				{ ...collection('z'), name: 'Zebra' },
			]);
		});

		it('lists the collections of the agent project, none of them added, without the agent route', async () => {
			const result = await renderUnsaved();

			expect(result.getAllByTestId('picker-row').map((row) => row.textContent?.trim())).toEqual([
				'BillingAbout bsettings.context.collections.fileCount 3',
				'ZebraAbout zsettings.context.collections.fileCount 3',
			]);
			expect(chipNames(result)).toEqual([]);
			expect(listAgentKnowledgeCollections).not.toHaveBeenCalled();
		});

		it('saves the agent before it adds the first collection, then reads the agent list', async () => {
			const save = deferred();
			const result = await renderUnsaved(async () => {
				await save.promise;
			});
			// The saved agent uses no collection until the add reaches the server.
			let addedOnServer = false;
			listAgentKnowledgeCollections.mockImplementation(async () => [
				collection('b', addedOnServer),
			]);
			addAgentKnowledgeCollection.mockImplementation(async () => {
				addedOnServer = true;
				return { success: true };
			});

			await userEvent.click(result.getByTestId('picker-add-b'));

			expect(chipNames(result)).toEqual(['Billing']);
			expect(addAgentKnowledgeCollection).not.toHaveBeenCalled();

			// The builder marks the agent saved before the save promise settles.
			await result.rerender({ agentUnsaved: false });
			save.resolve(undefined);

			await waitFor(() =>
				expect(addAgentKnowledgeCollection).toHaveBeenCalledWith({}, 'project-1', 'agent-1', 'b'),
			);
			await waitFor(() => expect(chipNames(result)).toEqual(['Collection b']));
			expect(listAgentKnowledgeCollections).toHaveBeenCalledWith({}, 'project-1', 'agent-1');
			expect(showError).not.toHaveBeenCalled();
		});

		it('removes the pill and reports the error when the agent cannot be saved', async () => {
			const result = await renderUnsaved(async () => {
				throw new Error('nope');
			});

			await userEvent.click(result.getByTestId('picker-add-b'));

			await waitFor(() =>
				expect(showError).toHaveBeenCalledWith(
					expect.any(Error),
					'agents.builder.collections.addError',
				),
			);
			expect(chipNames(result)).toEqual([]);
			expect(addAgentKnowledgeCollection).not.toHaveBeenCalled();
		});
	});

	it('opens a pill in a new tab', async () => {
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		const result = await render();

		await userEvent.click(await result.findByTestId('agent-collections-chip'));

		expect(open).toHaveBeenCalledWith(
			'/settings/context/collections/project-1/a',
			'_blank',
			'noopener',
		);
		open.mockRestore();
	});

	it('does not let a user who cannot edit the agent remove a pill', async () => {
		const result = await render({ disabled: true });

		expect(await result.findByTestId('chip-menu-remove')).toBeDisabled();
	});

	it('gives the picker only the All category, and explains collections when the project has none', async () => {
		listAgentKnowledgeCollections.mockResolvedValue([]);
		const result = await render();
		await userEvent.click(result.getByTestId('agent-collections-add'));

		expect(await result.findByTestId('picker-categories')).toHaveTextContent(/^all$/);
		const empty = await result.findByTestId('agent-collections-picker-empty');
		expect(empty).toHaveTextContent('agents.builder.collections.picker.empty.heading');
		expect(empty).toHaveTextContent('agents.builder.collections.picker.empty.description');
	});

	it('names the search text in the no-match message', async () => {
		const result = await render();
		await userEvent.click(result.getByTestId('agent-collections-add'));

		await userEvent.type(await result.findByTestId('picker-search'), ' invoices ');

		expect(result.getByTestId('picker-no-results')).toHaveTextContent(
			'agents.builder.collections.picker.noResults invoices',
		);
	});

	it('opens Settings > Context > Collections in a new tab from Manage collections', async () => {
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		const result = await render();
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
		const result = await render({}, ['agent:update']);
		await userEvent.click(result.getByTestId('agent-collections-add'));

		expect(await result.findByTestId('agent-collections-picker-create')).toHaveTextContent(
			'agents.builder.collections.picker.create|agents.builder.collections.picker.create.description Darwin',
		);
	});

	it('offers to create from the empty state instead of the create row when the project has no collections', async () => {
		listAgentKnowledgeCollections.mockResolvedValue([]);
		const result = await render({}, ['agent:update']);
		await userEvent.click(result.getByTestId('agent-collections-add'));

		const empty = await result.findByTestId('agent-collections-picker-empty');
		expect(result.queryByTestId('agent-collections-picker-create')).not.toBeInTheDocument();

		await userEvent.click(
			within(empty).getByRole('button', { name: 'agents.builder.collections.picker.create' }),
		);

		expect(result.getByTestId('collection-modal')).toHaveAttribute('data-project-id', 'project-1');
	});

	it('hides the create row above existing collections when the user cannot edit agents in the agent project', async () => {
		const result = await render({}, ['agent:read']);
		await userEvent.click(result.getByTestId('agent-collections-add'));

		expect(await result.findAllByTestId('picker-row')).not.toHaveLength(0);
		expect(result.queryByTestId('agent-collections-picker-create')).not.toBeInTheDocument();
	});

	it('offers no create action when the user cannot edit agents in the agent project', async () => {
		listAgentKnowledgeCollections.mockResolvedValue([]);
		const result = await render({}, ['agent:read']);
		await userEvent.click(result.getByTestId('agent-collections-add'));

		const empty = await result.findByTestId('agent-collections-picker-empty');
		expect(within(empty).queryByRole('button')).not.toBeInTheDocument();
		expect(result.queryByTestId('agent-collections-picker-create')).not.toBeInTheDocument();
	});

	it('creates over the open picker in the agent project, then adds the collection and opens it in a new tab', async () => {
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		const result = await render({ agentName: 'Support bot' }, ['agent:update']);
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

		await waitFor(() =>
			expect(addAgentKnowledgeCollection).toHaveBeenCalledWith({}, 'project-1', 'agent-1', 'new'),
		);
		await waitFor(() =>
			expect(open).toHaveBeenCalledWith(
				'/settings/context/collections/project-1/new',
				'_blank',
				'noopener',
			),
		);
		expect(result.queryByTestId('collection-modal')).not.toBeInTheDocument();
		expect(result.getByTestId('agent-collections-picker')).toBeInTheDocument();
		expect(showError).not.toHaveBeenCalled();
		expect(showMessage).not.toHaveBeenCalled();
		open.mockRestore();
	});

	it('tracks the start of a create when the user picks create', async () => {
		const result = await render({}, ['agent:update']);
		await userEvent.click(result.getByTestId('agent-collections-add'));
		track.mockClear();

		await userEvent.click(await result.findByTestId('agent-collections-picker-create'));

		expect(track).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.AGENTS.USER_STARTED_CREATING_KNOWLEDGE_COLLECTION,
			{ source: 'agent', agent_id: 'agent-1', push_ref: undefined },
		);
	});

	it('returns to the open picker when the user cancels the create dialog', async () => {
		const result = await render({}, ['agent:update']);
		await userEvent.click(result.getByTestId('agent-collections-add'));
		await userEvent.click(await result.findByTestId('agent-collections-picker-create'));

		await userEvent.click(result.getByTestId('collection-modal-cancel'));

		expect(result.queryByTestId('collection-modal')).not.toBeInTheDocument();
		expect(result.getByTestId('agent-collections-picker')).toBeInTheDocument();
		expect(addAgentKnowledgeCollection).not.toHaveBeenCalled();
	});

	it('reports the error and still opens the new collection when the add fails', async () => {
		addAgentKnowledgeCollection.mockRejectedValue(new Error('nope'));
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		const result = await render({}, ['agent:update']);
		await userEvent.click(result.getByTestId('agent-collections-add'));
		await userEvent.click(await result.findByTestId('agent-collections-picker-create'));

		await userEvent.click(result.getByTestId('collection-modal-emit-created'));

		await waitFor(() =>
			expect(showError).toHaveBeenCalledWith(
				expect.any(Error),
				'agents.builder.collections.addError',
			),
		);
		expect(open).toHaveBeenCalledWith(
			'/settings/context/collections/project-1/new',
			'_blank',
			'noopener',
		);
		expect(result.queryByTestId('collection-modal')).not.toBeInTheDocument();
		open.mockRestore();
	});
});
