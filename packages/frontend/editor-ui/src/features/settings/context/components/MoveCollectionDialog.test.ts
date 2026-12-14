import type { KnowledgeCollectionDto, KnowledgeCollectionTransferPreviewDto } from '@n8n/api-types';
import { createTestingPinia } from '@pinia/testing';
import { STORES } from '@n8n/stores';
import userEvent from '@testing-library/user-event';
import { screen, waitFor, within } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';
import { ResponseError } from '@n8n/rest-api-client';

import { createComponentRenderer } from '@/__tests__/render';
import { getDropdownItems, type MockedStore, mockedStore } from '@/__tests__/utils';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { ProjectListItem } from '@/features/collaboration/projects/projects.types';
import { useCollectionsStore } from '@/features/shared/knowledge/collections.store';
import { useRBACStore } from '@n8n/stores/rbac.store';

import MoveCollectionDialog from './MoveCollectionDialog.vue';

const showError = vi.fn();
const showMessage = vi.fn();

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError, showMessage }),
}));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({
		resolve: ({ params }: { params: { projectId: string; agentId: string } }) => ({
			href: `/projects/${params.projectId}/agents/${params.agentId}`,
		}),
	}),
}));

// N8nDialog teleports out of the tree (Reka UI's DialogPortal), so replace it with a
// render-inline pass-through that keeps the header and the close button of the title row.
vi.mock('@n8n/design-system', async () => {
	const actual = await vi.importActual<typeof import('@n8n/design-system')>('@n8n/design-system');
	const N8nDialog = {
		name: 'N8nDialog',
		props: { open: Boolean, header: String },
		emits: ['update:open'],
		template: `
			<div v-if="open" role="dialog">
				<button data-test-id="dialog-close" @click="$emit('update:open', false)" />
				<slot />
			</div>
		`,
	};
	// The real parts need the dialog context of Reka UI.
	const passThrough = (tag: string) => ({ template: `<${tag}><slot /></${tag}>` });
	return {
		...actual,
		N8nDialog,
		N8nDialogHeader: passThrough('header'),
		N8nDialogTitle: passThrough('h2'),
		N8nDialogDescription: passThrough('p'),
	};
});

const initialState = {
	[STORES.PROJECTS]: {
		personalProject: {
			id: 'personal-1',
			name: 'Me <me@n8n.io>',
			type: 'personal',
			icon: null,
			scopes: ['agent:update'],
		},
		myProjects: [
			{
				id: 'personal-1',
				name: 'Me <me@n8n.io>',
				type: 'personal',
				icon: null,
				scopes: ['agent:update'],
			},
			{ id: 'darwin', name: 'Darwin', type: 'team', icon: null, scopes: ['agent:update'] },
			{ id: 'ops', name: 'Ops', type: 'team', icon: null, scopes: ['agent:update'] },
			{ id: 'finance', name: 'Finance', type: 'team', icon: null, scopes: ['agent:read'] },
		],
	},
};

const collection: KnowledgeCollectionDto = {
	id: 'c1',
	name: 'Product docs',
	description: 'Docs',
	slug: 'product_docs',
	homeProject: { id: 'darwin', name: 'Darwin', type: 'team' },
	fileCount: 2,
	totalFileSizeBytes: 100,
	agentCount: 1,
	createdAt: '2026-11-01T00:00:00.000Z',
	updatedAt: '2026-11-01T00:00:00.000Z',
};

function preview(
	overrides: Partial<KnowledgeCollectionTransferPreviewDto> = {},
): KnowledgeCollectionTransferPreviewDto {
	return { agents: [], nameInUse: false, ...overrides };
}

function agentsNamed(names: string[]) {
	return names.map((name, index) => ({ id: `agent-${index + 1}`, name, projectId: 'darwin' }));
}

const renderDialog = createComponentRenderer(MoveCollectionDialog);

let collectionsStore: MockedStore<typeof useCollectionsStore>;

function setup() {
	const pinia = createTestingPinia({ initialState });
	collectionsStore = mockedStore(useCollectionsStore);
	collectionsStore.getMovePreview.mockResolvedValue(preview());
	collectionsStore.moveCollection.mockResolvedValue({
		...collection,
		homeProject: { id: 'ops', name: 'Ops', type: 'team' },
	});
	return renderDialog({ pinia, props: { collection } });
}

async function destinationOptions(view: ReturnType<typeof setup>) {
	return await waitFor(async () => {
		const items = await getDropdownItems(view.getByTestId('project-sharing-select'));
		expect(items.length).toBeGreaterThan(0);
		return Array.from(items);
	});
}

async function selectDestination(view: ReturnType<typeof setup>, label: string) {
	const options = await destinationOptions(view);
	await userEvent.click(options.find((option) => option.textContent?.includes(label))!);
}

describe('MoveCollectionDialog', () => {
	beforeEach(() => {
		showError.mockReset();
		showMessage.mockReset();
	});

	it('says where the collection is, and offers only the other projects where the user can change agents', async () => {
		const view = setup();

		expect(view.getByRole('heading')).toHaveTextContent(
			'Choose a project or user to move this collection to',
		);
		expect(view.getByTestId('collection-move-current')).toHaveTextContent(
			'"Product docs" is currently in the "Darwin" project.',
		);
		expect(view.getByTestId('collection-move-confirm')).toBeDisabled();

		const options = (await destinationOptions(view)).map((option) => option.textContent);
		expect(options).toHaveLength(2);
		expect(options[0]).toContain('Me');
		expect(options[1]).toContain('Ops');
	});

	it('offers the personal projects of other users to a user who can list projects and update agents everywhere', async () => {
		const pinia = createTestingPinia({ initialState });
		collectionsStore = mockedStore(useCollectionsStore);
		collectionsStore.getMovePreview.mockResolvedValue(preview());
		const projectsStore = mockedStore(useProjectsStore);
		projectsStore.globalProjectPermissions = { list: true };
		// The search of all projects returns no scopes.
		const project = (id: string, name: string, type: 'team' | 'personal') =>
			({ id, name, type, icon: null, role: 'project:viewer' }) as ProjectListItem;
		projectsStore.searchProjects.mockResolvedValue({
			count: 3,
			data: [
				project('darwin', 'Darwin', 'team'),
				project('ops', 'Ops', 'team'),
				project('personal-2', 'Ada Lovelace <ada@n8n.io>', 'personal'),
			],
		});
		mockedStore(useRBACStore).hasScope.mockImplementation((scope) => scope === 'agent:update');
		// The reload of the project list never ends, so a search that waits for it lists nothing.
		projectsStore.getMyProjects.mockReturnValue(new Promise(() => {}));
		const view = renderDialog({ pinia, props: { collection } });

		const options = (await destinationOptions(view)).map((option) => option.textContent);

		expect(options).toHaveLength(2);
		expect(options.some((text) => text?.includes('Ada Lovelace'))).toBe(true);
		expect(options.some((text) => text?.includes('Darwin'))).toBe(false);
		expect(projectsStore.searchProjects).toHaveBeenCalledWith({ search: '', take: 50 });
		// The table and the page read the project list, so the dialog reloads it for an admin too.
		expect(projectsStore.getMyProjects).toHaveBeenCalledOnce();
	});

	it('lists the cached projects of a member when the reload of the project list fails', async () => {
		const pinia = createTestingPinia({ initialState });
		collectionsStore = mockedStore(useCollectionsStore);
		mockedStore(useProjectsStore).getMyProjects.mockRejectedValue(new Error('offline'));
		const view = renderDialog({ pinia, props: { collection } });

		const options = (await destinationOptions(view)).map((option) => option.textContent);

		expect(options).toHaveLength(2);
		expect(options[1]).toContain('Ops');
	});

	it('names the agents that stop using the collection, then moves it and reports the move', async () => {
		const view = setup();
		collectionsStore.getMovePreview.mockResolvedValue(
			preview({ agents: agentsNamed(['Support bot']) }),
		);

		await selectDestination(view, 'Ops');

		expect(collectionsStore.getMovePreview).toHaveBeenCalledWith('darwin', 'c1', 'ops');
		expect(await view.findByTestId('collection-move-agents-warning')).toHaveTextContent(
			'1 agent outside Ops uses this collection and will stop using it: Support bot.',
		);
		const link = view.getByRole('link', { name: 'Support bot' });
		expect(link).toHaveAttribute('href', '/projects/darwin/agents/agent-1');
		expect(link).toHaveAttribute('target', '_blank');

		await waitFor(() => expect(view.getByTestId('collection-move-confirm')).toBeEnabled());
		await userEvent.click(view.getByTestId('collection-move-confirm'));

		expect(collectionsStore.moveCollection).toHaveBeenCalledWith('darwin', 'c1', 'ops');
		await waitFor(() =>
			expect(view.emitted('moved')).toEqual([
				[expect.objectContaining({ homeProject: { id: 'ops', name: 'Ops', type: 'team' } })],
			]),
		);
		expect(showMessage).toHaveBeenCalledWith({
			title: 'Moved “Product docs” to Ops.',
			type: 'success',
		});
	});

	it('moves more than five names into a tooltip on the count', async () => {
		const view = setup();
		collectionsStore.getMovePreview.mockResolvedValue(
			preview({ agents: agentsNamed(['A', 'B', 'C', 'D', 'E', 'F']) }),
		);

		await selectDestination(view, 'Ops');

		expect(await view.findByTestId('collection-move-agents-warning')).toHaveTextContent(
			'6 agents outside Ops use this collection and will stop using it.',
		);
		const trigger = view.getByTestId('collection-move-agents-trigger');
		expect(trigger).toHaveTextContent('6 agents');

		trigger.focus();

		const tooltip = await screen.findByTestId('tooltip-content');
		const list = within(tooltip).getByTestId('collection-move-agents-list');
		expect(
			within(list)
				.getAllByRole('listitem')
				.map((item) => item.textContent?.trim()),
		).toEqual(['A,', 'B,', 'C,', 'D,', 'E,', 'F']);
		expect(
			within(list)
				.getAllByRole('link')
				.map((link) => link.getAttribute('href')),
		).toEqual([
			'/projects/darwin/agents/agent-1',
			'/projects/darwin/agents/agent-2',
			'/projects/darwin/agents/agent-3',
			'/projects/darwin/agents/agent-4',
			'/projects/darwin/agents/agent-5',
			'/projects/darwin/agents/agent-6',
		]);
	});

	it('links each inline name to its agent, also when two agents have the same name', async () => {
		const view = setup();
		collectionsStore.getMovePreview.mockResolvedValue(
			preview({ agents: agentsNamed(['Support bot', 'Support bot', 'Billing']) }),
		);

		await selectDestination(view, 'Ops');

		expect(await view.findByTestId('collection-move-agents-warning')).toHaveTextContent(
			'3 agents outside Ops use this collection and will stop using it: Support bot, Support bot, Billing.',
		);
		expect(
			view
				.getAllByTestId('collection-move-agents-link')
				.map((link) => [link.textContent?.trim(), link.getAttribute('href')]),
		).toEqual([
			['Support bot', '/projects/darwin/agents/agent-1'],
			['Support bot', '/projects/darwin/agents/agent-2'],
			['Billing', '/projects/darwin/agents/agent-3'],
		]);
	});

	it('refuses a destination that has a collection with the same name', async () => {
		const view = setup();
		collectionsStore.getMovePreview.mockResolvedValue(preview({ nameInUse: true }));

		await selectDestination(view, 'Ops');

		expect(await view.findByTestId('collection-move-name-in-use')).toHaveTextContent(
			'Ops already has a collection named “Product docs”. Rename this collection first.',
		);
		expect(view.getByTestId('collection-move-confirm')).toBeDisabled();
	});

	it('shows the name error when another collection takes the name before the move', async () => {
		const view = setup();
		collectionsStore.moveCollection.mockRejectedValue(
			new ResponseError('Conflict', { httpStatusCode: 409 }),
		);

		await selectDestination(view, 'Ops');
		await waitFor(() => expect(view.getByTestId('collection-move-confirm')).toBeEnabled());
		await userEvent.click(view.getByTestId('collection-move-confirm'));

		expect(await view.findByTestId('collection-move-name-in-use')).toBeVisible();
		expect(view.getByTestId('collection-move-confirm')).toBeDisabled();
		expect(showError).not.toHaveBeenCalled();
		expect(view.emitted('moved')).toBeUndefined();
	});

	it('keeps the dialog open and reports another failed move', async () => {
		const view = setup();
		const error = new Error('offline');
		collectionsStore.moveCollection.mockRejectedValue(error);

		await selectDestination(view, 'Ops');
		await waitFor(() => expect(view.getByTestId('collection-move-confirm')).toBeEnabled());
		await userEvent.click(view.getByTestId('collection-move-confirm'));

		await waitFor(() => expect(showError).toHaveBeenCalledWith(error, 'Could not move collection'));
		expect(view.emitted('moved')).toBeUndefined();
	});

	it('reports no failure of a preview that ends after the dialog closed', async () => {
		const view = setup();
		const pending = Promise.withResolvers<KnowledgeCollectionTransferPreviewDto>();
		collectionsStore.getMovePreview.mockReturnValue(pending.promise);
		await selectDestination(view, 'Ops');

		view.unmount();
		pending.reject(new Error('offline'));
		await flushPromises();

		expect(showError).not.toHaveBeenCalled();
	});

	it('drops the preview of an earlier destination', async () => {
		const view = setup();
		const earlier = Promise.withResolvers<KnowledgeCollectionTransferPreviewDto>();
		collectionsStore.getMovePreview
			.mockReturnValueOnce(earlier.promise)
			.mockResolvedValue(preview());

		await selectDestination(view, 'Ops');
		await selectDestination(view, 'Me');
		await waitFor(() => expect(view.getByTestId('collection-move-confirm')).toBeEnabled());

		earlier.resolve(preview({ nameInUse: true }));
		await flushPromises();

		expect(view.queryByTestId('collection-move-name-in-use')).not.toBeInTheDocument();
		expect(view.getByTestId('collection-move-confirm')).toBeEnabled();
	});
});
