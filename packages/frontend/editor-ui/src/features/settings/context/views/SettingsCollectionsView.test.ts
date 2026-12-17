import type { KnowledgeCollectionDto } from '@n8n/api-types';
import type { Scope } from '@n8n/permissions';
import type { FrontendModuleSettings } from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { useRootStore } from '@n8n/stores/useRootStore';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { waitFor } from '@testing-library/vue';

import { createTestProject } from '@/features/collaboration/projects/__tests__/utils';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { ProjectListItem } from '@/features/collaboration/projects/projects.types';

import SettingsCollectionsView from './SettingsCollectionsView.vue';
import { useCollectionsStore } from '@/features/shared/knowledge/collections.store';

const push = vi.fn();
const track = vi.fn();

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));
const showErrorMock = vi.fn();

vi.mock('@/features/ai/instanceAi/instanceAiPermissions', () => ({
	canManageInstanceAi: () => false,
}));

const availability = vi.hoisted(() => ({ canManage: false }));

// Follows the switch in the settings store, so a change on the page shows.
vi.mock('@/features/shared/knowledge/useCollectionsAvailability', async () => {
	const { computed } = await import('vue');
	const { useSettingsStore } = await import('@n8n/stores/settings.store');
	return {
		useCollectionsAvailability: () =>
			computed(() =>
				useSettingsStore().moduleSettings.knowledge?.collectionsSwitchEnabled
					? 'enabled'
					: 'switchOff',
			),
		canManageCollections: () => availability.canManage,
	};
});

vi.mock('vue-router', () => ({
	useRouter: () => ({ push }),
	useRoute: () => ({ params: {}, query: {} }),
	RouterLink: vi.fn(),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: showErrorMock, showMessage: vi.fn() }),
}));

/**
 * The dialog is a page-local child. The stub shows its open state, the collection it edits, and
 * buttons that play the dialog's `saved` and `created` events back to the page.
 */
const CollectionModalStub = {
	props: ['open', 'collection', 'telemetrySource'],
	emits: ['saved', 'created', 'update:open'],
	template: `
		<div
			data-test-id="collection-modal-stub"
			:data-telemetry-source="telemetrySource?.source"
			:data-open="String(open)"
			:data-collection="collection?.id ?? ''"
		>
			<button
				data-test-id="collection-modal-stub-saved"
				@click="$emit('saved', { id: 'c1', name: 'Customer support' })"
			/>
			<button
				data-test-id="collection-modal-stub-created"
				@click="$emit('created', { id: 'c1', name: 'Customer support', homeProject: { id: 'p1' } })"
			/>
			<button data-test-id="collection-modal-stub-close" @click="$emit('update:open', false)" />
		</div>
	`,
};

/** The stub shows the collection it deletes and plays its `deleted` and `close` events back. */
const DeleteCollectionDialogStub = {
	props: ['collection'],
	emits: ['deleted', 'close'],
	template: `
		<div data-test-id="collection-delete-dialog-stub" :data-collection="collection.id">
			<button
				data-test-id="collection-delete-dialog-stub-deleted"
				@click="$emit('deleted', collection)"
			/>
			<button data-test-id="collection-delete-dialog-stub-close" @click="$emit('close')" />
		</div>
	`,
};

/** The stub shows the collection it moves and plays its `moved` event back. */
const MoveCollectionDialogStub = {
	props: ['collection'],
	emits: ['moved', 'close'],
	template: `
		<div data-test-id="collection-move-dialog-stub" :data-collection="collection.id">
			<button
				data-test-id="collection-move-dialog-stub-moved"
				@click="$emit('moved', collection)"
			/>
		</div>
	`,
};

const renderView = createComponentRenderer(SettingsCollectionsView, {
	global: {
		stubs: {
			CollectionModal: CollectionModalStub,
			DeleteCollectionDialog: DeleteCollectionDialogStub,
			MoveCollectionDialog: MoveCollectionDialogStub,
		},
	},
});

function collection(id: string, name: string): KnowledgeCollectionDto {
	return {
		id,
		name,
		description: 'Refunds and pricing',
		slug: id,
		homeProject: { id: 'team-1', name: 'Support team', type: 'team' },
		fileCount: 2,
		totalFileSizeBytes: 100,
		agentCount: 1,
		createdAt: '2026-11-01T00:00:00.000Z',
		updatedAt: '2026-11-01T00:00:00.000Z',
	};
}

function setSandbox(
	enabled: boolean,
	{ switchOn = true, managedByEnv = false }: { switchOn?: boolean; managedByEnv?: boolean } = {},
) {
	mockedStore(useSettingsStore).moduleSettings = {
		knowledge: {
			limits: { maxFileSizeBytes: 1, maxFilesPerUpload: 1, maxTotalSizeBytes: 1 },
			sandboxConfigured: enabled,
			collectionsSwitchEnabled: switchOn,
			collectionsManagedByEnv: managedByEnv,
		},
	} satisfies FrontendModuleSettings;
}

function personalProject(scopes: Scope[]) {
	return createTestProject({ id: 'personal-1', type: 'personal', scopes });
}

function rowNames(getAllByTestId: (id: string) => HTMLElement[]) {
	return getAllByTestId('collection-name').map((cell) => cell.textContent?.trim());
}

/** One collection in a project where the user can edit agents, so its row has a menu. */
async function renderWithEditableRow() {
	mockedStore(useProjectsStore).myProjects = [
		{ id: 'team-1', name: 'Support team', type: 'team', scopes: ['agent:update'] },
	] as ProjectListItem[];
	const collectionsStore = mockedStore(useCollectionsStore);
	collectionsStore.collections = [collection('c1', 'Customer support')];
	collectionsStore.count = 1;

	const rendered = renderView();
	await new Promise(process.nextTick);
	return { ...rendered, collectionsStore };
}

async function pickRowAction(
	getByTestId: (id: string) => HTMLElement,
	action: 'edit' | 'move' | 'delete',
) {
	await userEvent.click(getByTestId('collection-row-actions').querySelector('button')!);
	await waitFor(() =>
		expect(document.querySelector(`[data-test-id="action-${action}"]`)).toBeInTheDocument(),
	);
	await userEvent.click(document.querySelector(`[data-test-id="action-${action}"]`)!);
}

describe('SettingsCollectionsView', () => {
	beforeEach(() => {
		createTestingPinia();
		mockedStore(useProjectsStore).personalProject = personalProject(['agent:read', 'agent:update']);
		setSandbox(true);
		availability.canManage = false;
		mockedStore(useRootStore).pushRef = 'push-ref-1';
		push.mockClear();
		showErrorMock.mockClear();
		track.mockClear();
	});

	describe('telemetry', () => {
		it('tracks one view with the count of the loaded list', async () => {
			const collectionsStore = mockedStore(useCollectionsStore);
			collectionsStore.fetchCollections.mockImplementation(async () => {
				collectionsStore.count = 3;
				return { count: 3, data: [] };
			});

			renderView();
			await new Promise(process.nextTick);

			expect(track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.USER_VIEWED_KNOWLEDGE_COLLECTIONS,
				{ collection_count: 3, push_ref: 'push-ref-1' },
			);
		});

		it('tracks no view for a reload after a save', async () => {
			const { getByTestId } = renderView();
			await new Promise(process.nextTick);
			track.mockClear();

			await userEvent.click(getByTestId('collection-modal-stub-saved'));
			await new Promise(process.nextTick);

			expect(track).not.toHaveBeenCalled();
		});

		it('tracks no view when the list does not load', async () => {
			mockedStore(useCollectionsStore).fetchCollections.mockRejectedValueOnce(new Error('offline'));

			renderView();
			await new Promise(process.nextTick);

			expect(track).not.toHaveBeenCalled();
		});

		it('tracks the start of a create when the user clicks the create button', async () => {
			const { getByTestId } = renderView();
			await new Promise(process.nextTick);
			track.mockClear();

			await userEvent.click(getByTestId('collections-create-button'));

			expect(track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.USER_STARTED_CREATING_KNOWLEDGE_COLLECTION,
				{ source: 'settings', push_ref: 'push-ref-1' },
			);
		});

		it('does not track the start of a create when the user edits a collection', async () => {
			const { getByTestId } = await renderWithEditableRow();
			track.mockClear();

			await pickRowAction(getByTestId, 'edit');

			const modal = getByTestId('collection-modal-stub');
			expect(modal).toHaveAttribute('data-open', 'true');
			expect(modal).toHaveAttribute('data-collection', 'c1');
			expect(track).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_STARTED_CREATING_KNOWLEDGE_COLLECTION,
				expect.anything(),
			);
		});

		it('gives the dialog the settings source for its create events', () => {
			const { getByTestId } = renderView();

			expect(getByTestId('collection-modal-stub')).toHaveAttribute(
				'data-telemetry-source',
				'settings',
			);
		});
	});

	it('shows the page header and the create button', () => {
		const { getByTestId } = renderView();
		const page = getByTestId('settings-collections');

		expect(page).toHaveTextContent('Collections');
		expect(page).toHaveTextContent(
			'Reusable sets of knowledge for the agents in a project. Set it up once, change it in one place.',
		);
		expect(getByTestId('collections-create-button')).toHaveTextContent('Create collection');
		expect(getByTestId('collection-modal-stub')).toHaveAttribute('data-open', 'false');
	});

	it.each([
		{ sandbox: 'not configured', configured: false, callout: true },
		{ sandbox: 'configured', configured: true, callout: false },
	])(
		'keeps the collections and the create action with the sandbox $sandbox, and shows the callout: $callout',
		async ({ configured, callout }) => {
			setSandbox(configured);
			const collectionsStore = mockedStore(useCollectionsStore);
			collectionsStore.collections = [collection('c1', 'Customer support')];
			collectionsStore.count = 1;

			const { getAllByTestId, getByTestId, queryByTestId } = renderView();
			await new Promise(process.nextTick);

			expect(collectionsStore.fetchCollections).toHaveBeenCalled();
			expect(rowNames(getAllByTestId)).toEqual(['Customer support']);
			expect(getByTestId('collections-create-button')).toHaveTextContent('Create collection');
			expect(queryByTestId('collections-sandbox-callout') !== null).toBe(callout);
		},
	);

	it('goes back to the Context page', async () => {
		const { getByText } = renderView();

		await userEvent.click(getByText('Back to Context'));

		expect(push).toHaveBeenCalledWith({ name: 'SettingsContext' });
	});

	it('opens the dialog from the create button', async () => {
		const { getByTestId } = renderView();

		await userEvent.click(getByTestId('collections-create-button'));

		expect(getByTestId('collection-modal-stub')).toHaveAttribute('data-open', 'true');
	});

	it('hides both create buttons from a user who cannot edit agents in any project', async () => {
		const projectsStore = mockedStore(useProjectsStore);
		// A Chat User is a viewer in their own personal project.
		projectsStore.personalProject = personalProject(['agent:read', 'agent:list']);
		projectsStore.myProjects = [
			{ id: 'team-1', name: 'Support team', type: 'team', scopes: ['agent:read'] },
		] as ProjectListItem[];

		const { getByTestId, queryByTestId } = renderView();
		await new Promise(process.nextTick);

		expect(getByTestId('collections-empty-state')).toHaveTextContent('No collections yet');
		expect(queryByTestId('collections-create-button')).toBeNull();
		expect(queryByTestId('collections-empty-create-button')).toBeNull();
	});

	it('shows the create button to a user who can edit agents only in a team project', () => {
		const projectsStore = mockedStore(useProjectsStore);
		projectsStore.personalProject = personalProject(['agent:read', 'agent:list']);
		projectsStore.myProjects = [
			{ id: 'team-1', name: 'Support team', type: 'team', scopes: ['agent:read', 'agent:update'] },
		] as ProjectListItem[];

		const { getByTestId } = renderView();

		expect(getByTestId('collections-create-button')).toHaveTextContent('Create collection');
	});

	it('closes the dialog and opens the new collection after a create', async () => {
		const { getByTestId } = renderView();
		await userEvent.click(getByTestId('collections-create-button'));

		await userEvent.click(getByTestId('collection-modal-stub-created'));

		expect(getByTestId('collection-modal-stub')).toHaveAttribute('data-open', 'false');
		expect(push).toHaveBeenCalledWith({
			name: 'KnowledgeCollection',
			params: { collectionProjectId: 'p1', collectionId: 'c1' },
		});
	});

	it('closes the dialog on cancel', async () => {
		const { getByTestId } = renderView();
		await userEvent.click(getByTestId('collections-create-button'));

		await userEvent.click(getByTestId('collection-modal-stub-close'));

		expect(getByTestId('collection-modal-stub')).toHaveAttribute('data-open', 'false');
	});

	it('loads the collections when the page opens', () => {
		const collectionsStore = mockedStore(useCollectionsStore);

		renderView();

		expect(collectionsStore.fetchCollections).toHaveBeenCalledTimes(1);
	});

	it('shows the table loading state and no empty state while the list loads', async () => {
		const collectionsStore = mockedStore(useCollectionsStore);
		collectionsStore.loading = true;

		const { getByTestId, queryByTestId } = renderView();
		await new Promise(process.nextTick);

		const table = getByTestId('collections-table');
		expect(table.querySelector('.loading-row')).not.toBeNull();
		expect(table.querySelector('.el-skeleton')).not.toBeNull();
		expect(queryByTestId('collections-empty-state')).toBeNull();
	});

	it('shows the empty state in the table when there are no collections', async () => {
		const { getByTestId } = renderView();
		await new Promise(process.nextTick);

		const emptyState = getByTestId('collections-empty-state');
		expect(getByTestId('collections-table')).toContainElement(emptyState);
		expect(emptyState).toHaveTextContent('No collections yet');
		expect(emptyState).toHaveTextContent(
			'A collection is a set of files many agents can search. Change it once and every agent gets the update.',
		);

		await userEvent.click(getByTestId('collections-empty-create-button'));

		expect(getByTestId('collection-modal-stub')).toHaveAttribute('data-open', 'true');
	});

	it('reports a failed load and does not show the empty state for it', async () => {
		const error = new Error('offline');
		mockedStore(useCollectionsStore).fetchCollections.mockRejectedValueOnce(error);

		const { queryByTestId } = renderView();
		await new Promise(process.nextTick);

		expect(showErrorMock).toHaveBeenCalledWith(error, 'Could not load collections');
		expect(queryByTestId('collections-empty-state')).toBeNull();
	});

	it('lists the collections in the order the server sends them', async () => {
		const collectionsStore = mockedStore(useCollectionsStore);
		collectionsStore.collections = [collection('c2', 'Newest'), collection('c1', 'Oldest')];
		collectionsStore.count = 2;

		const { getAllByTestId, queryByTestId } = renderView();
		await new Promise(process.nextTick);

		expect(rowNames(getAllByTestId)).toEqual(['Newest', 'Oldest']);
		expect(queryByTestId('collections-empty-state')).toBeNull();
	});

	it('loads the list again after every save, so the new collection shows first', async () => {
		const collectionsStore = mockedStore(useCollectionsStore);
		collectionsStore.collections = [collection('c1', 'Oldest')];
		collectionsStore.count = 1;

		const { getByTestId, getAllByTestId } = renderView();
		await new Promise(process.nextTick);
		expect(collectionsStore.fetchCollections).toHaveBeenCalledTimes(1);

		collectionsStore.fetchCollections.mockImplementationOnce(async () => {
			collectionsStore.collections = [
				collection('c2', 'Customer support'),
				collection('c1', 'Oldest'),
			];
			collectionsStore.count = 2;
			return { count: 2, data: collectionsStore.collections };
		});
		await userEvent.click(getByTestId('collections-create-button'));
		await userEvent.click(getByTestId('collection-modal-stub-saved'));

		expect(collectionsStore.fetchCollections).toHaveBeenCalledTimes(2);
		await waitFor(() => expect(rowNames(getAllByTestId)).toEqual(['Customer support', 'Oldest']));
	});

	it('opens the collection of a clicked row', async () => {
		const { getByTestId } = await renderWithEditableRow();

		await userEvent.click(getByTestId('collection-name'));

		expect(push).toHaveBeenCalledWith({
			name: 'KnowledgeCollection',
			params: { collectionProjectId: 'team-1', collectionId: 'c1' },
		});
	});

	it('opens the dialog in edit mode for the collection of the row', async () => {
		const { getByTestId } = await renderWithEditableRow();

		await pickRowAction(getByTestId, 'edit');

		const modal = getByTestId('collection-modal-stub');
		expect(modal).toHaveAttribute('data-open', 'true');
		expect(modal).toHaveAttribute('data-collection', 'c1');
		expect(push).not.toHaveBeenCalled();
	});

	it('reloads the list after an edit', async () => {
		const { getByTestId, collectionsStore } = await renderWithEditableRow();
		await pickRowAction(getByTestId, 'edit');

		await userEvent.click(getByTestId('collection-modal-stub-saved'));

		expect(collectionsStore.fetchCollections).toHaveBeenCalledTimes(2);
	});

	it('opens the create dialog with no collection after an edit', async () => {
		const { getByTestId } = await renderWithEditableRow();
		await pickRowAction(getByTestId, 'edit');
		await userEvent.click(getByTestId('collection-modal-stub-close'));

		await userEvent.click(getByTestId('collections-create-button'));

		const modal = getByTestId('collection-modal-stub');
		expect(modal).toHaveAttribute('data-open', 'true');
		expect(modal).toHaveAttribute('data-collection', '');
	});

	it('opens the delete dialog for the collection of the row', async () => {
		const { getByTestId, queryByTestId } = await renderWithEditableRow();
		expect(queryByTestId('collection-delete-dialog-stub')).toBeNull();

		await pickRowAction(getByTestId, 'delete');

		expect(getByTestId('collection-delete-dialog-stub')).toHaveAttribute('data-collection', 'c1');
		expect(push).not.toHaveBeenCalled();
	});

	it('opens the move dialog for the row, and closes it after the move without a reload', async () => {
		const { getByTestId, queryByTestId, collectionsStore } = await renderWithEditableRow();

		await pickRowAction(getByTestId, 'move');
		expect(getByTestId('collection-move-dialog-stub')).toHaveAttribute('data-collection', 'c1');

		await userEvent.click(getByTestId('collection-move-dialog-stub-moved'));

		expect(queryByTestId('collection-move-dialog-stub')).toBeNull();
		expect(collectionsStore.fetchCollections).toHaveBeenCalledTimes(1);
	});

	it('closes the delete dialog and reloads the list after a delete', async () => {
		const { getByTestId, queryByTestId, collectionsStore } = await renderWithEditableRow();
		await pickRowAction(getByTestId, 'delete');

		await userEvent.click(getByTestId('collection-delete-dialog-stub-deleted'));

		expect(queryByTestId('collection-delete-dialog-stub')).toBeNull();
		expect(collectionsStore.fetchCollections).toHaveBeenCalledTimes(2);
	});

	it('closes the delete dialog on cancel without loading the list again', async () => {
		const { getByTestId, queryByTestId, collectionsStore } = await renderWithEditableRow();
		await pickRowAction(getByTestId, 'delete');

		await userEvent.click(getByTestId('collection-delete-dialog-stub-close'));

		expect(queryByTestId('collection-delete-dialog-stub')).toBeNull();
		expect(collectionsStore.fetchCollections).toHaveBeenCalledTimes(1);
	});

	describe('collections switch', () => {
		it('hides the switch from a user who cannot manage collections', async () => {
			const { queryByTestId } = renderView();
			await new Promise(process.nextTick);

			expect(queryByTestId('collections-enable-toggle')).toBeNull();
		});

		it('shows an admin the switch in the header, above the list', async () => {
			availability.canManage = true;

			const { getByTestId } = renderView();
			await new Promise(process.nextTick);

			expect(getByTestId('collections-enable-toggle')).toHaveAttribute('aria-checked', 'true');
			expect(mockedStore(useCollectionsStore).fetchCollections).toHaveBeenCalled();
		});

		it('shows an admin the off state while the switch is off, and loads nothing', async () => {
			availability.canManage = true;
			setSandbox(true, { switchOn: false });

			const { getByTestId, queryByTestId } = renderView();
			await new Promise(process.nextTick);

			expect(getByTestId('collections-enable-toggle')).toHaveAttribute('aria-checked', 'false');
			expect(getByTestId('collections-off-state')).toHaveTextContent('Collections are off');
			expect(queryByTestId('collections-create-button')).toBeNull();
			expect(mockedStore(useCollectionsStore).fetchCollections).not.toHaveBeenCalled();
			expect(track).not.toHaveBeenCalled();
		});

		it('turns collections on, reports it and loads the list', async () => {
			availability.canManage = true;
			setSandbox(true, { switchOn: false });
			const collectionsStore = mockedStore(useCollectionsStore);
			collectionsStore.setCollectionsEnabled.mockImplementation(async (enabled: boolean) => {
				setSandbox(true, { switchOn: enabled });
			});

			const { getByTestId } = renderView();
			await new Promise(process.nextTick);
			await userEvent.click(getByTestId('collections-enable-toggle'));

			expect(collectionsStore.setCollectionsEnabled).toHaveBeenCalledWith(true);
			await waitFor(() => expect(collectionsStore.fetchCollections).toHaveBeenCalled());
			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_TOGGLED_KNOWLEDGE_COLLECTIONS,
				{ state: true, push_ref: 'push-ref-1' },
			);
		});

		it('reports a failed change', async () => {
			availability.canManage = true;
			const collectionsStore = mockedStore(useCollectionsStore);
			collectionsStore.setCollectionsEnabled.mockRejectedValue(new Error('boom'));

			const { getByTestId } = renderView();
			await new Promise(process.nextTick);
			await userEvent.click(getByTestId('collections-enable-toggle'));

			await waitFor(() =>
				expect(showErrorMock).toHaveBeenCalledWith(
					expect.any(Error),
					'Could not change the collections setting',
				),
			);
		});

		it('locks the switch while the env manages it', async () => {
			availability.canManage = true;
			setSandbox(true, { managedByEnv: true });

			const { getByTestId, getByText } = renderView();
			await new Promise(process.nextTick);

			expect(getByTestId('collections-enable-toggle')).toBeDisabled();
			expect(getByText('Managed via environment variables')).toBeVisible();
		});

		it.each([true, false])(
			'shows the enterprise readiness badge only on the enterprise plan: %s',
			async (isEnterprisePlan) => {
				mockedStore(useSettingsStore).isEnterprisePlan = isEnterprisePlan;

				const { queryByTestId } = renderView();
				await new Promise(process.nextTick);

				expect(queryByTestId('collections-enterprise-readiness-badge') !== null).toBe(
					isEnterprisePlan,
				);
			},
		);
	});
});
