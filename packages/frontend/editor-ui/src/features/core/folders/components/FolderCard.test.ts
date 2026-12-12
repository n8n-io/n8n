import { createComponentRenderer } from '@/__tests__/render';
import { formatResourceListDate } from '@/app/components/layouts/resourceListColumns';
import userEvent from '@testing-library/user-event';
import type { Mock } from 'vitest';
import { useRoute, useRouter } from 'vue-router';
import FolderCard from './FolderCard.vue';
import { createPinia, setActivePinia } from 'pinia';
import type { FolderResource, UserAction } from '@/Interface';
import type { IUser } from 'n8n-workflow';
import { useFavoritesStore } from '@/app/stores/favorites.store';

vi.mock('vue-router', () => {
	const push = vi.fn();
	const resolve = vi.fn().mockReturnValue({ href: '/projects/1/folders/1' });
	return {
		useRouter: vi.fn().mockReturnValue({
			push,
			resolve,
		}),
		useRoute: vi.fn().mockReturnValue({
			params: {
				projectId: '1',

				folderId: '1',
			},
			query: {},
		}),
		RouterLink: vi.fn(),
	};
});

const DEFAULT_FOLDER: FolderResource = {
	id: '1',
	name: 'Folder 1',
	createdAt: new Date().toISOString(),
	updatedAt: new Date().toISOString(),
	resourceType: 'folder',
	workflowCount: 2,
	subFolderCount: 2,
	homeProject: {
		id: '1',
		name: 'Project 1',
		icon: null,
		type: 'personal',
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
	},
} as const satisfies FolderResource;

const renderComponent = createComponentRenderer(FolderCard, {
	props: {
		data: DEFAULT_FOLDER,
		actions: [
			{ label: 'Open', value: 'open', disabled: false },
			{ label: 'Delete', value: 'delete', disabled: false },
		] as const satisfies Array<UserAction<IUser>>,
	},
	global: {
		stubs: {
			RouterLink: {
				template: '<div data-test-id="folder-card-link"><slot /></div>',
			},
		},
	},
});

describe('FolderCard', () => {
	let pinia: ReturnType<typeof createPinia>;

	beforeEach(async () => {
		pinia = createPinia();
		setActivePinia(pinia);
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it('should render folder info correctly', () => {
		const { getByTestId } = renderComponent();
		expect(getByTestId('folder-card-icon')).toBeInTheDocument();
		expect(getByTestId('folder-card-name')).toHaveTextContent(DEFAULT_FOLDER.name);
		expect(getByTestId('folder-card-resource-count')).toHaveTextContent('2');
		expect(getByTestId('folder-card-folder-count')).toHaveTextContent('2');
		expect(getByTestId('folder-card-last-updated')).toHaveTextContent('just now');
		expect(getByTestId('folder-card-created')).toHaveTextContent(
			formatResourceListDate(DEFAULT_FOLDER.createdAt),
		);
	});

	it('should not render workflow & folder count if they are 0', () => {
		const { queryByTestId } = renderComponent({
			props: {
				data: {
					...DEFAULT_FOLDER,
					workflowCount: 0,
					subFolderCount: 0,
				},
			},
		});
		expect(queryByTestId('folder-card-resource-count')).not.toBeInTheDocument();
		expect(queryByTestId('folder-card-folder-count')).not.toBeInTheDocument();
	});

	it('should still render action dropdown with favorites toggle when no extra actions are provided', () => {
		const { getByTestId } = renderComponent({
			props: {
				actions: [],
			},
		});
		expect(getByTestId('folder-card-actions')).toBeInTheDocument();
	});

	it('should render action dropdown if actions are provided', () => {
		const { getByTestId } = renderComponent();
		expect(getByTestId('folder-card-actions')).toBeInTheDocument();
	});

	it('should emit action event when action is clicked', async () => {
		const { getByTestId, emitted } = renderComponent();
		const actionButton = getByTestId('folder-card-actions').querySelector('[role=button]');
		if (!actionButton) {
			throw new Error('Action button not found');
		}
		await userEvent.click(actionButton);
		const actionToggleId = actionButton.getAttribute('aria-controls');
		const actionDropdown = document.getElementById(actionToggleId as string) as HTMLElement;
		expect(actionDropdown).toBeInTheDocument();
		const deleteAction = getByTestId('action-delete');
		expect(deleteAction).toBeInTheDocument();
		await userEvent.click(deleteAction);
		expect(emitted('action')).toEqual([[{ action: 'delete', folderId: '1' }]]);
	});

	it('should emit folder-open action', async () => {
		const { getByTestId, emitted } = renderComponent();
		const actionButton = getByTestId('folder-card-actions').querySelector('[role=button]');
		if (!actionButton) {
			throw new Error('Action button not found');
		}
		await userEvent.click(actionButton);
		const actionToggleId = actionButton.getAttribute('aria-controls');
		const actionDropdown = document.getElementById(actionToggleId as string) as HTMLElement;
		expect(actionDropdown).toBeInTheDocument();
		const deleteAction = getByTestId('action-open');
		expect(deleteAction).toBeInTheDocument();
		await userEvent.click(deleteAction);
		expect(emitted('folderOpened')).toEqual([[{ folder: DEFAULT_FOLDER }]]);
	});

	it('keeps Favorite before Rename in the shared folder menu', async () => {
		const { getByRole, getAllByRole } = renderComponent({
			props: {
				actions: [
					{ value: 'open', label: 'Open' },
					{ value: 'create', label: 'Create folder inside' },
					{ value: 'create_workflow', label: 'Create workflow inside' },
					{ value: 'rename', label: 'Rename' },
					{ value: 'move', label: 'Move' },
					{ value: 'delete', label: 'Delete' },
				],
			},
		});
		await userEvent.click(getByRole('button', { name: 'More' }));

		expect(getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
			'Open',
			'Create folder inside',
			'Create workflow inside',
			'Favorite',
			'Rename',
			'Move',
			'Delete',
		]);
	});

	it('uses shared favorites without navigating or forwarding a folder action', async () => {
		const favoritesStore = useFavoritesStore();
		vi.spyOn(favoritesStore, 'isFavorite').mockReturnValue(true);
		const toggleFavorite = vi.spyOn(favoritesStore, 'toggleFavorite').mockResolvedValue();
		const { getByRole, emitted } = renderComponent();
		await userEvent.click(getByRole('button', { name: 'More' }));
		await userEvent.click(getByRole('menuitem', { name: 'Unfavorite' }));

		expect(toggleFavorite).toHaveBeenCalledExactlyOnceWith('1', 'folder');
		expect(emitted('action')).toBeUndefined();
		expect(emitted('folderOpened')).toBeUndefined();
		expect(useRouter().push).not.toHaveBeenCalled();
	});

	it('keeps the workflow MCP submenu and forwards its actions', async () => {
		const { getByRole, findByTestId, emitted } = renderComponent({
			props: { showMcpAccessActions: true },
		});
		await userEvent.click(getByRole('button', { name: 'More' }));
		await userEvent.hover(getByRole('menuitem', { name: 'Manage MCP access' }));
		await userEvent.click(await findByTestId('action-enableMcpAccess'));

		expect(emitted('action')).toEqual([[{ action: 'enableMcpAccess', folderId: '1' }]]);
	});

	describe('navigation base-path handling', () => {
		const FOLDER_PATH = '/projects/1/folders/1';

		const openFolder = async (getByTestId: (id: string) => HTMLElement) => {
			const actionButton = getByTestId('folder-card-actions').querySelector('[role=button]');
			if (!actionButton) {
				throw new Error('Action button not found');
			}
			await userEvent.click(actionButton);
			await userEvent.click(getByTestId('action-open'));
		};

		const breadcrumbRenderOptions = () => ({
			props: {
				showOwnershipBadge: true,
				readOnly: false,
				data: {
					...DEFAULT_FOLDER,
					parentFolder: { id: '2', name: 'Parent folder', parentFolderId: null },
				} as FolderResource,
			},
			global: {
				stubs: {
					ProjectCardBadge: { template: '<div><slot /></div>' },
					N8nBreadcrumbs: { props: ['items'], template: '<div>{{ items[0]?.href }}</div>' },
				},
			},
		});

		beforeEach(() => {
			(useRouter().resolve as unknown as Mock).mockReturnValue({
				href: FOLDER_PATH,
				fullPath: FOLDER_PATH,
			});
		});

		it('navigates to the folder when the open action is selected', async () => {
			const { getByTestId } = renderComponent();
			await openFolder(getByTestId);

			expect(useRouter().push).toHaveBeenCalledWith(FOLDER_PATH);
		});

		it('renders the parent-folder breadcrumb link', () => {
			const { getByTestId } = renderComponent(breadcrumbRenderOptions());

			expect(getByTestId('folder-card-breadcrumbs').textContent).toBe(FOLDER_PATH);
		});

		describe('subpath deployment (e.g. N8N_PATH=/n8n/)', () => {
			const BASE_PREFIXED = `/n8n${FOLDER_PATH}`;

			beforeEach(() => {
				(useRouter().resolve as unknown as Mock).mockReturnValue({
					href: BASE_PREFIXED,
					fullPath: FOLDER_PATH,
				});
			});

			it('opens a folder without doubling the base path', async () => {
				const { getByTestId } = renderComponent();
				await openFolder(getByTestId);

				const push = useRouter().push as unknown as Mock;
				expect(push).toHaveBeenCalledWith(FOLDER_PATH);
				expect(push).not.toHaveBeenCalledWith(BASE_PREFIXED);
			});

			it('keeps breadcrumb links base-relative', () => {
				const { getByTestId } = renderComponent(breadcrumbRenderOptions());

				expect(getByTestId('folder-card-breadcrumbs').textContent).toBe(FOLDER_PATH);
			});
		});
	});

	describe('outside a project route', () => {
		beforeEach(() => {
			(useRoute as Mock).mockReturnValue({ params: {}, query: {}, fullPath: '/home/workflows' });
		});

		it('links to the folder in its own project', () => {
			renderComponent();

			expect(useRouter().resolve).toHaveBeenCalledWith(
				expect.objectContaining({ params: { projectId: '1', folderId: '1' } }),
			);
		});

		it('renders without a project', () => {
			const { getByTestId } = renderComponent({
				props: { data: { ...DEFAULT_FOLDER, homeProject: undefined } },
			});

			expect(getByTestId('folder-card-name')).toHaveTextContent('Folder 1');
			expect(useRouter().resolve).not.toHaveBeenCalled();
		});
	});
});
