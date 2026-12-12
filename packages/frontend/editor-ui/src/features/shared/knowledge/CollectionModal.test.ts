import { createComponentRenderer } from '@/__tests__/render';
import { type MockedStore, mockedStore } from '@/__tests__/utils';
import { createTestingPinia } from '@pinia/testing';
import { STORES } from '@n8n/stores';
import userEvent from '@testing-library/user-event';
import { screen, waitFor, within } from '@testing-library/vue';
import {
	KNOWLEDGE_COLLECTION_DESCRIPTION_MAX_LENGTH,
	KNOWLEDGE_COLLECTION_NAME_MAX_LENGTH,
	type KnowledgeCollectionDto,
	type ProjectIcon,
} from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { ResponseError } from '@n8n/rest-api-client';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';

import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useCollectionsStore } from '@/features/shared/knowledge/collections.store';

import CollectionModal from './CollectionModal.vue';

const track = vi.fn();
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

const showError = vi.fn();
const showMessage = vi.fn();

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError, showMessage }),
}));

// N8nDialog teleports out of the tree (Reka UI's DialogPortal), so replace it
// with a render-inline pass-through that keeps the open state and the header.
vi.mock('@n8n/design-system', async () => {
	const actual = await vi.importActual<typeof import('@n8n/design-system')>('@n8n/design-system');
	const N8nDialog = {
		name: 'N8nDialog',
		props: ['open', 'size', 'header'],
		emits: ['update:open'],
		template: `
			<div v-if="open" role="dialog" data-test-id="collection-modal">
				<h2>{{ header }}</h2>
				<slot />
			</div>
		`,
	};
	return { ...actual, N8nDialog };
});

vi.mock('vue-router', () => ({
	useRouter: () => ({ push: vi.fn() }),
	useRoute: () => ({ params: {}, query: {} }),
	RouterLink: vi.fn(),
}));

type ProjectFixture = {
	id: string;
	name: string;
	type: string;
	scopes: string[];
	icon: ProjectIcon | null;
};

const myProjects: ProjectFixture[] = [
	{
		id: 'personal-1',
		name: 'Me <me@n8n.io>',
		type: 'personal',
		scopes: ['agent:update'],
		icon: null,
	},
	// Project admins and editors both hold `agent:update`.
	{
		id: 'p-write',
		name: 'Support team',
		type: 'team',
		scopes: ['agent:update'],
		icon: null,
	},
	{
		id: 'p-read',
		name: 'Viewers only',
		type: 'team',
		scopes: ['agent:read'],
		icon: null,
	},
];

const initialState = {
	[STORES.PROJECTS]: {
		personalProject: {
			id: 'personal-1',
			name: 'Me <me@n8n.io>',
			type: 'personal',
			icon: null,
			scopes: ['agent:update'],
		},
		myProjects,
	},
};

const created: KnowledgeCollectionDto = {
	id: 'c1',
	name: 'Customer support',
	description: 'Refunds and pricing',
	slug: 'customer-support-abc',
	homeProject: { id: 'personal-1', name: 'Me <me@n8n.io>', type: 'personal' },
	fileCount: 0,
	totalFileSizeBytes: 0,
	agentCount: 0,
	createdAt: '2026-11-20T00:00:00.000Z',
	updatedAt: '2026-11-20T00:00:00.000Z',
};

const renderModal = createComponentRenderer(CollectionModal);

let pinia: ReturnType<typeof createTestingPinia>;
let collectionsStore: MockedStore<typeof useCollectionsStore>;

function nameInput(getByTestId: (id: string) => HTMLElement) {
	return getByTestId('collection-name-input').querySelector('input')!;
}

function descriptionInput(getByTestId: (id: string) => HTMLElement) {
	return getByTestId('collection-description-input').querySelector('textarea')!;
}

/** The chevron opens the menu. A click on the search field selects the first project. */
async function openProjectMenu(select: HTMLElement) {
	await userEvent.click(within(select).getByRole('button', { name: 'Show popup' }));
}

async function fillForm(
	getByTestId: (id: string) => HTMLElement,
	name: string,
	description: string,
) {
	await userEvent.type(nameInput(getByTestId), name);
	await userEvent.type(descriptionInput(getByTestId), description);
}

describe('CollectionModal', () => {
	beforeEach(() => {
		pinia = createTestingPinia({ initialState });
		collectionsStore = mockedStore(useCollectionsStore);
		collectionsStore.createCollection.mockResolvedValue(created);
		mockedStore(useRootStore).pushRef = 'push-ref-1';
		showError.mockReset();
		showMessage.mockReset();
		track.mockReset();
	});

	describe('telemetry', () => {
		it('sends no event when the dialog opens', () => {
			renderModal({ props: { open: true, telemetrySource: { source: 'settings' } }, pinia });

			expect(track).not.toHaveBeenCalled();
		});

		it('tracks the created collection after the server saved it', async () => {
			const { getByTestId } = renderModal({
				props: { open: true, telemetrySource: { source: 'agent', agentId: 'agent-1' } },
				pinia,
			});
			track.mockClear();

			await fillForm(getByTestId, 'Customer support', 'Refunds and pricing');
			await userEvent.click(getByTestId('collection-modal-submit'));

			await waitFor(() =>
				expect(track).toHaveBeenCalledExactlyOnceWith(
					TELEMETRY_EVENT.AGENTS.USER_CREATED_KNOWLEDGE_COLLECTION,
					{
						collection_id: 'c1',
						project_id: 'personal-1',
						source: 'agent',
						agent_id: 'agent-1',
						push_ref: 'push-ref-1',
					},
				),
			);
		});

		it('tracks the created collection when the dialog opened again during the save', async () => {
			const pending = createDeferredPromise<KnowledgeCollectionDto>();
			collectionsStore.createCollection.mockReturnValue(pending.promise);
			const { getByTestId, rerender, emitted } = renderModal({
				props: { open: true, telemetrySource: { source: 'settings' } },
				pinia,
			});
			track.mockClear();

			await fillForm(getByTestId, 'Customer support', 'Refunds and pricing');
			await userEvent.click(getByTestId('collection-modal-submit'));
			await rerender({ open: false });
			await rerender({ open: true });
			track.mockClear();
			pending.resolve(created);

			await waitFor(() =>
				expect(track).toHaveBeenCalledExactlyOnceWith(
					TELEMETRY_EVENT.AGENTS.USER_CREATED_KNOWLEDGE_COLLECTION,
					{
						collection_id: 'c1',
						project_id: 'personal-1',
						source: 'settings',
						push_ref: 'push-ref-1',
					},
				),
			);
			expect(emitted('created')).toBeUndefined();
		});

		it('tracks the source from when the save started when the source changed during the save', async () => {
			const pending = createDeferredPromise<KnowledgeCollectionDto>();
			collectionsStore.createCollection.mockReturnValue(pending.promise);
			const { getByTestId, rerender } = renderModal({
				props: { open: true, telemetrySource: { source: 'agent', agentId: 'agent-1' } },
				pinia,
			});
			track.mockClear();

			await fillForm(getByTestId, 'Customer support', 'Refunds and pricing');
			await userEvent.click(getByTestId('collection-modal-submit'));
			await rerender({ telemetrySource: { source: 'agent', agentId: 'agent-2' } });
			pending.resolve(created);

			await waitFor(() =>
				expect(track).toHaveBeenCalledExactlyOnceWith(
					TELEMETRY_EVENT.AGENTS.USER_CREATED_KNOWLEDGE_COLLECTION,
					{
						collection_id: 'c1',
						project_id: 'personal-1',
						source: 'agent',
						agent_id: 'agent-1',
						push_ref: 'push-ref-1',
					},
				),
			);
		});

		it('tracks no created collection when the create fails', async () => {
			collectionsStore.createCollection.mockRejectedValue(new Error('offline'));
			const { getByTestId } = renderModal({
				props: { open: true, telemetrySource: { source: 'settings' } },
				pinia,
			});
			track.mockClear();

			await fillForm(getByTestId, 'Customer support', 'Refunds and pricing');
			await userEvent.click(getByTestId('collection-modal-submit'));

			await waitFor(() => expect(showError).toHaveBeenCalled());
			expect(track).not.toHaveBeenCalled();
		});

		it('tracks no created collection for an edit', async () => {
			collectionsStore.updateCollection.mockResolvedValue({ ...created, name: 'Renamed' });
			const { getByTestId } = renderModal({
				props: { open: true, collection: created, telemetrySource: { source: 'settings' } },
				pinia,
			});

			await userEvent.type(nameInput(getByTestId), ' 2');
			await userEvent.click(getByTestId('collection-modal-submit'));

			await waitFor(() => expect(collectionsStore.updateCollection).toHaveBeenCalled());
			expect(track).not.toHaveBeenCalled();
		});
	});

	it('shows the form with its labels and help texts', () => {
		const { getByTestId } = renderModal({ props: { open: true }, pinia });
		const modal = getByTestId('collection-modal');

		expect(modal).toHaveTextContent('New collection');
		expect(nameInput(getByTestId)).toHaveAttribute('placeholder', 'Customer support');
		expect(nameInput(getByTestId)).toHaveAttribute(
			'maxlength',
			String(KNOWLEDGE_COLLECTION_NAME_MAX_LENGTH),
		);
		expect(descriptionInput(getByTestId)).toHaveAttribute(
			'placeholder',
			'Customer support: refunds and pricing',
		);
		expect(descriptionInput(getByTestId)).toHaveAttribute(
			'maxlength',
			String(KNOWLEDGE_COLLECTION_DESCRIPTION_MAX_LENGTH),
		);
		expect(modal).toHaveTextContent('Agents read this to decide when to search the collection.');
		expect(modal).toHaveTextContent('Every agent in this project can use the collection.');
		expect(modal).not.toHaveTextContent('You can share it with other projects later.');
		expect(getByTestId('collection-modal-submit')).toHaveTextContent('Create collection');
		expect(getByTestId('collection-modal-cancel')).toHaveTextContent('Cancel');
	});

	it('loads the projects of the user when it opens', () => {
		renderModal({ props: { open: true }, pinia });

		expect(mockedStore(useProjectsStore).getMyProjects).toHaveBeenCalled();
	});

	it('offers the personal project first, then the team projects where the user can edit agents', async () => {
		const { getByTestId } = renderModal({ props: { open: true }, pinia });

		const select = getByTestId('collection-project-select');
		await openProjectMenu(select);

		expect(screen.getAllByRole('option').map((item) => item.textContent?.trim())).toEqual([
			'Personal project',
			'Support team',
		]);
	});

	it('filters the projects by the name that the user types', async () => {
		const { getByTestId } = renderModal({ props: { open: true }, pinia });

		const select = getByTestId('collection-project-select');
		await openProjectMenu(select);
		const input = within(select).getByRole('combobox');
		await userEvent.clear(input);
		await userEvent.type(input, 'supp');

		await waitFor(() =>
			expect(screen.getAllByRole('option').map((item) => item.textContent?.trim())).toEqual([
				'Support team',
			]),
		);
	});

	it('says so when no project matches the search', async () => {
		const { getByTestId } = renderModal({ props: { open: true }, pinia });

		const select = getByTestId('collection-project-select');
		await openProjectMenu(select);
		const input = within(select).getByRole('combobox');
		await userEvent.clear(input);
		await userEvent.type(input, 'zzz');

		await waitFor(() =>
			expect(screen.getByRole('status')).toHaveTextContent('No projects match your search'),
		);
	});

	it('shows the required errors when the user submits an empty form', async () => {
		const { getByTestId, getAllByText, queryByText } = renderModal({
			props: { open: true },
			pinia,
		});

		expect(queryByText('This field is required')).toBeNull();

		await userEvent.click(getByTestId('collection-modal-submit'));

		expect(getAllByText('This field is required')).toHaveLength(2);
		expect(collectionsStore.createCollection).not.toHaveBeenCalled();
	});

	it('creates the collection in the personal project by default, with trimmed text', async () => {
		const { getByTestId, emitted } = renderModal({ props: { open: true }, pinia });

		await fillForm(getByTestId, '  Customer support ', ' Refunds and pricing  ');
		await userEvent.click(getByTestId('collection-modal-submit'));

		expect(collectionsStore.createCollection).toHaveBeenCalledWith('personal-1', {
			name: 'Customer support',
			description: 'Refunds and pricing',
		});
		await waitFor(() => expect(emitted('created')).toEqual([[created]]));
		expect(emitted('saved')).toEqual([[created]]);
		expect(showMessage).toHaveBeenCalledWith({
			title: 'Collection “Customer support” created.',
			type: 'success',
		});
	});

	it('shows a project emoji in the menu and in the closed field', async () => {
		const state = structuredClone(initialState);
		const team = state[STORES.PROJECTS].myProjects.find((project) => project.id === 'p-write');
		if (team) team.icon = { type: 'emoji', value: '🚀' };
		const emojiPinia = createTestingPinia({ initialState: state });

		const { getByTestId } = renderModal({ props: { open: true }, pinia: emojiPinia });
		const select = getByTestId('collection-project-select');
		await openProjectMenu(select);
		const teamOption = screen
			.getAllByRole('option')
			.find((item) => item.textContent?.includes('Support team'));

		expect(teamOption).toHaveTextContent('🚀');
		await userEvent.click(teamOption!);

		expect(select).toHaveTextContent('🚀');
		expect(within(select).getByRole('combobox')).toHaveValue('Support team');
	});

	it('creates the collection in the team project that the user picks', async () => {
		const { getByTestId } = renderModal({ props: { open: true }, pinia });
		await fillForm(getByTestId, 'Customer support', 'Refunds and pricing');

		const select = getByTestId('collection-project-select');
		await openProjectMenu(select);
		const team = screen
			.getAllByRole('option')
			.find((item) => item.textContent?.includes('Support team'));
		await userEvent.click(team!);
		await userEvent.click(getByTestId('collection-modal-submit'));

		expect(collectionsStore.createCollection).toHaveBeenCalledWith('p-write', {
			name: 'Customer support',
			description: 'Refunds and pricing',
		});
	});

	it('shows the given hint under the project select', () => {
		const { getByText, queryByText } = renderModal({
			props: { open: true, projectId: 'p-write', projectHint: 'The same project as Support bot.' },
			pinia,
		});

		expect(getByText('The same project as Support bot.')).toBeInTheDocument();
		expect(queryByText(/You can share it with other projects later/)).not.toBeInTheDocument();
	});

	it('shows the fixed project in a locked select and creates the collection there', async () => {
		const { getByTestId } = renderModal({
			props: { open: true, projectId: 'p-write' },
			pinia,
		});
		const select = within(getByTestId('collection-project-select'));
		expect(select.getByRole('combobox')).toBeDisabled();
		expect(select.getByRole('combobox')).toHaveValue('Support team');

		await fillForm(getByTestId, 'Customer support', 'Refunds and pricing');
		await userEvent.click(getByTestId('collection-modal-submit'));

		expect(collectionsStore.createCollection).toHaveBeenCalledWith('p-write', {
			name: 'Customer support',
			description: 'Refunds and pricing',
		});
	});

	it('shows a taken name under the name field and keeps the dialog open', async () => {
		collectionsStore.createCollection.mockRejectedValue(
			new ResponseError('A collection with this name already exists in this project.', {
				httpStatusCode: 409,
			}),
		);
		const { getByTestId, queryByTestId, emitted } = renderModal({ props: { open: true }, pinia });

		await fillForm(getByTestId, 'Customer support', 'Refunds and pricing');
		await userEvent.click(getByTestId('collection-modal-submit'));

		await waitFor(() =>
			expect(getByTestId('collection-name-error')).toHaveTextContent(
				'A collection with this name already exists.',
			),
		);
		expect(emitted('created')).toBeUndefined();
		expect(showError).not.toHaveBeenCalled();

		await userEvent.type(nameInput(getByTestId), ' 2');

		expect(queryByTestId('collection-name-error')).toBeNull();
	});

	it('clears a taken name error when the user picks another project', async () => {
		collectionsStore.createCollection.mockRejectedValue(
			new ResponseError('A collection with this name already exists in this project.', {
				httpStatusCode: 409,
			}),
		);
		const { getByTestId, queryByTestId } = renderModal({ props: { open: true }, pinia });

		await fillForm(getByTestId, 'Customer support', 'Refunds and pricing');
		await userEvent.click(getByTestId('collection-modal-submit'));
		await waitFor(() => expect(getByTestId('collection-name-error')).toBeInTheDocument());

		await openProjectMenu(getByTestId('collection-project-select'));
		const team = screen
			.getAllByRole('option')
			.find((item) => item.textContent?.includes('Support team'));
		await userEvent.click(team!);

		expect(queryByTestId('collection-name-error')).toBeNull();
	});

	it('reports any other failure in a toast', async () => {
		const failure = new Error('offline');
		collectionsStore.createCollection.mockRejectedValue(failure);
		const { getByTestId, queryByTestId, emitted } = renderModal({ props: { open: true }, pinia });

		await fillForm(getByTestId, 'Customer support', 'Refunds and pricing');
		await userEvent.click(getByTestId('collection-modal-submit'));

		await waitFor(() =>
			expect(showError).toHaveBeenCalledWith(failure, 'Could not create collection'),
		);
		expect(queryByTestId('collection-name-error')).toBeNull();
		expect(emitted('created')).toBeUndefined();
	});

	it('confirms a create that ends after the dialog opens again, without closing the new dialog', async () => {
		const pending = createDeferredPromise<KnowledgeCollectionDto>();
		collectionsStore.createCollection.mockReturnValue(pending.promise);
		const { getByTestId, rerender, emitted } = renderModal({ props: { open: true }, pinia });

		await fillForm(getByTestId, 'Customer support', 'Refunds and pricing');
		await userEvent.click(getByTestId('collection-modal-submit'));
		await rerender({ open: false });
		await rerender({ open: true });
		pending.resolve(created);

		await waitFor(() =>
			expect(showMessage).toHaveBeenCalledWith({
				title: 'Collection “Customer support” created.',
				type: 'success',
			}),
		);
		expect(emitted('saved')).toEqual([[created]]);
		expect(emitted('created')).toBeUndefined();
	});

	it('reports a taken name in a toast when the create ends after the dialog opens again', async () => {
		const pending = createDeferredPromise<KnowledgeCollectionDto>();
		collectionsStore.createCollection.mockReturnValue(pending.promise);
		const failure = new ResponseError(
			'A collection with this name already exists in this project.',
			{ httpStatusCode: 409 },
		);
		const { getByTestId, queryByTestId, rerender, emitted } = renderModal({
			props: { open: true },
			pinia,
		});

		await fillForm(getByTestId, 'Customer support', 'Refunds and pricing');
		await userEvent.click(getByTestId('collection-modal-submit'));
		await rerender({ open: false });
		await rerender({ open: true });
		pending.reject(failure);

		await waitFor(() =>
			expect(showError).toHaveBeenCalledWith(failure, 'Could not create collection'),
		);
		expect(queryByTestId('collection-name-error')).toBeNull();
		expect(emitted('created')).toBeUndefined();
	});

	it('counts the description characters against the limit', async () => {
		const { getByTestId } = renderModal({ props: { open: true }, pinia });

		await userEvent.type(descriptionInput(getByTestId), 'Refunds');

		expect(getByTestId('collection-description-counter')).toHaveTextContent(
			`7 / ${KNOWLEDGE_COLLECTION_DESCRIPTION_MAX_LENGTH}`,
		);
	});

	it('asks the page to close on cancel', async () => {
		const { getByTestId, emitted } = renderModal({ props: { open: true }, pinia });

		await userEvent.click(getByTestId('collection-modal-cancel'));

		expect(emitted('update:open')).toEqual([[false]]);
	});

	it('starts empty again when it opens a second time', async () => {
		const { getByTestId, rerender } = renderModal({ props: { open: true }, pinia });
		await fillForm(getByTestId, 'Customer support', 'Refunds and pricing');

		await rerender({ open: false });
		await rerender({ open: true });

		expect(nameInput(getByTestId)).toHaveValue('');
		expect(descriptionInput(getByTestId)).toHaveValue('');
	});

	describe('in edit mode', () => {
		const existing: KnowledgeCollectionDto = {
			...created,
			id: 'c7',
			name: 'Support knowledge base',
			description: 'Every help-centre article',
			homeProject: { id: 'p-write', name: 'Support team', type: 'team' },
		};
		const renamed: KnowledgeCollectionDto = { ...existing, name: 'Support handbook' };

		function renderEdit() {
			return renderModal({ props: { open: true, collection: existing }, pinia });
		}

		beforeEach(() => {
			collectionsStore.updateCollection.mockResolvedValue(renamed);
		});

		it('starts with the name and the description of the collection', () => {
			const { getByTestId } = renderEdit();
			const modal = getByTestId('collection-modal');

			expect(modal).toHaveTextContent('Edit collection');
			expect(modal).not.toHaveTextContent('New collection');
			expect(nameInput(getByTestId)).toHaveValue('Support knowledge base');
			expect(descriptionInput(getByTestId)).toHaveValue('Every help-centre article');
			expect(modal).toHaveTextContent('Agents read this to decide when to search the collection.');
			expect(getByTestId('collection-description-counter')).toHaveTextContent(
				`25 / ${KNOWLEDGE_COLLECTION_DESCRIPTION_MAX_LENGTH}`,
			);
			expect(getByTestId('collection-modal-submit')).toHaveTextContent('Save');
			expect(getByTestId('collection-modal-cancel')).toHaveTextContent('Cancel');
		});

		it('hides the project select, because a change cannot move a collection', () => {
			const { getByTestId, queryByTestId } = renderEdit();

			expect(queryByTestId('collection-project-select')).toBeNull();
			expect(getByTestId('collection-modal')).not.toHaveTextContent(
				'Every agent in this project can use the collection.',
			);
			expect(mockedStore(useProjectsStore).getMyProjects).not.toHaveBeenCalled();
		});

		it('keeps Save disabled until the name or the description changes', async () => {
			const { getByTestId } = renderEdit();
			const submit = getByTestId('collection-modal-submit');

			expect(submit).toBeDisabled();

			// Spaces around the text are not saved, so they are no change.
			await userEvent.type(descriptionInput(getByTestId), '  ');
			expect(submit).toBeDisabled();

			await userEvent.type(nameInput(getByTestId), '{Enter}');
			expect(collectionsStore.updateCollection).not.toHaveBeenCalled();

			await userEvent.type(descriptionInput(getByTestId), 'and macros');
			expect(submit).toBeEnabled();
		});

		it('sends only the name when only the name changes, then closes and reports the save', async () => {
			const { getByTestId, emitted } = renderEdit();

			await userEvent.clear(nameInput(getByTestId));
			await userEvent.type(nameInput(getByTestId), ' Support handbook ');
			await userEvent.click(getByTestId('collection-modal-submit'));

			expect(collectionsStore.updateCollection).toHaveBeenCalledWith('p-write', 'c7', {
				name: 'Support handbook',
			});
			await waitFor(() => expect(emitted('saved')).toEqual([[renamed]]));
			expect(emitted('update:open')).toEqual([[false]]);
			expect(emitted('created')).toBeUndefined();
			expect(collectionsStore.createCollection).not.toHaveBeenCalled();
			expect(showMessage).toHaveBeenCalledWith({
				title: 'Collection “Support handbook” saved.',
				type: 'success',
			});
		});

		it('sends only the description when only the description changes', async () => {
			const { getByTestId } = renderEdit();

			await userEvent.clear(descriptionInput(getByTestId));
			await userEvent.type(descriptionInput(getByTestId), 'Help-centre articles and macros ');
			await userEvent.click(getByTestId('collection-modal-submit'));

			expect(collectionsStore.updateCollection).toHaveBeenCalledWith('p-write', 'c7', {
				description: 'Help-centre articles and macros',
			});
		});

		it('shows the required error when the user clears the name', async () => {
			const { getByTestId, getAllByText } = renderEdit();

			await userEvent.clear(nameInput(getByTestId));
			await userEvent.click(getByTestId('collection-modal-submit'));

			expect(getAllByText('This field is required')).toHaveLength(1);
			expect(collectionsStore.updateCollection).not.toHaveBeenCalled();
		});

		it('shows a taken name under the name field and keeps the dialog open', async () => {
			collectionsStore.updateCollection.mockRejectedValue(
				new ResponseError('A collection with this name already exists in this project.', {
					httpStatusCode: 409,
				}),
			);
			const { getByTestId, emitted } = renderEdit();

			await userEvent.clear(nameInput(getByTestId));
			await userEvent.type(nameInput(getByTestId), 'Product docs');
			await userEvent.click(getByTestId('collection-modal-submit'));

			await waitFor(() =>
				expect(getByTestId('collection-name-error')).toHaveTextContent(
					'A collection with this name already exists.',
				),
			);
			expect(emitted('update:open')).toBeUndefined();
			expect(emitted('saved')).toBeUndefined();
			expect(showError).not.toHaveBeenCalled();
		});

		it('reports any other failure in a toast and keeps the dialog open', async () => {
			const failure = new Error('offline');
			collectionsStore.updateCollection.mockRejectedValue(failure);
			const { getByTestId, emitted } = renderEdit();

			await userEvent.type(descriptionInput(getByTestId), ' and macros');
			await userEvent.click(getByTestId('collection-modal-submit'));

			await waitFor(() =>
				expect(showError).toHaveBeenCalledWith(failure, 'Could not save collection'),
			);
			expect(emitted('update:open')).toBeUndefined();
		});

		it('confirms an edit that ends after the dialog opens again, without closing the new dialog', async () => {
			const pending = createDeferredPromise<KnowledgeCollectionDto>();
			collectionsStore.updateCollection.mockReturnValue(pending.promise);
			const { getByTestId, rerender, emitted } = renderEdit();

			await userEvent.clear(nameInput(getByTestId));
			await userEvent.type(nameInput(getByTestId), 'Support handbook');
			await userEvent.click(getByTestId('collection-modal-submit'));
			await rerender({ open: false });
			await rerender({ open: true });
			pending.resolve(renamed);

			await waitFor(() =>
				expect(showMessage).toHaveBeenCalledWith({
					title: 'Collection “Support handbook” saved.',
					type: 'success',
				}),
			);
			expect(emitted('saved')).toEqual([[renamed]]);
			expect(emitted('update:open')).toBeUndefined();
		});

		it('starts as a create dialog again when it opens without a collection', async () => {
			const { getByTestId, rerender } = renderEdit();

			await rerender({ open: false });
			await rerender({ open: true, collection: null });

			expect(getByTestId('collection-modal')).toHaveTextContent('New collection');
			expect(nameInput(getByTestId)).toHaveValue('');
			expect(getByTestId('collection-project-select')).toBeInTheDocument();
			expect(getByTestId('collection-modal-submit')).toHaveTextContent('Create collection');
		});
	});

	describe('in description-only mode', () => {
		const existing: KnowledgeCollectionDto = {
			...created,
			id: 'c7',
			name: 'Support knowledge base',
			description: 'Every help-centre article',
			homeProject: { id: 'p-write', name: 'Support team', type: 'team' },
		};
		const described: KnowledgeCollectionDto = {
			...existing,
			description: 'Help-centre articles and macros',
		};

		function renderDescriptionOnly() {
			return renderModal({
				props: { open: true, collection: existing, descriptionOnly: true },
				pinia,
			});
		}

		beforeEach(() => {
			collectionsStore.updateCollection.mockResolvedValue(described);
		});

		it('shows the name of the collection as the header and no name field', () => {
			const { getByTestId, getByRole, queryByTestId } = renderDescriptionOnly();

			expect(getByRole('heading', { name: 'Support knowledge base' })).toBeInTheDocument();
			expect(getByTestId('collection-modal')).not.toHaveTextContent('Edit collection');
			expect(queryByTestId('collection-name-input')).toBeNull();
			expect(descriptionInput(getByTestId)).toHaveValue('Every help-centre article');
		});

		it('saves a description change without the name field', async () => {
			const { getByTestId, emitted } = renderDescriptionOnly();

			await userEvent.clear(descriptionInput(getByTestId));
			await userEvent.type(descriptionInput(getByTestId), 'Help-centre articles and macros');
			await userEvent.click(getByTestId('collection-modal-submit'));

			expect(collectionsStore.updateCollection).toHaveBeenCalledWith('p-write', 'c7', {
				description: 'Help-centre articles and macros',
			});
			await waitFor(() => expect(emitted('saved')).toEqual([[described]]));
			expect(emitted('update:open')).toEqual([[false]]);
		});

		it('shows the required error and saves nothing when the user clears the description', async () => {
			const { getByTestId, getAllByText } = renderDescriptionOnly();

			await userEvent.clear(descriptionInput(getByTestId));
			await userEvent.click(getByTestId('collection-modal-submit'));

			expect(getAllByText('This field is required')).toHaveLength(1);
			expect(collectionsStore.updateCollection).not.toHaveBeenCalled();
		});
	});
});
