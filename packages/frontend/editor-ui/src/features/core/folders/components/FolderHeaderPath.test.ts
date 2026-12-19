import { createTestingPinia } from '@pinia/testing';
import { fireEvent, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createRouter, createMemoryHistory } from 'vue-router';
import { defineComponent } from 'vue';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { useFoldersStore } from '@/features/core/folders/folders.store';
import FolderHeaderPath from './FolderHeaderPath.vue';

const Empty = defineComponent({ template: '<div />' });

const renderComponent = createComponentRenderer(FolderHeaderPath, {
	props: {
		pageLabel: 'Workflows',
		pageTo: '/projects/p1/workflows',
		project: { id: 'p1', name: 'Personal' },
		currentFolder: { id: 'c', name: 'catdog', parentFolder: 'b' },
		folderTo: (folderId: string) => `/projects/p1/folders/${folderId}/workflows`,
	},
});

function setup(props: Record<string, unknown> = {}) {
	createTestingPinia();
	const foldersStore = mockedStore(useFoldersStore);
	foldersStore.breadcrumbsCache = {
		a: { id: 'a', name: 'animals' },
		b: { id: 'b', name: 'pets', parentFolder: 'a' },
		c: { id: 'c', name: 'catdog', parentFolder: 'b' },
	};
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/projects/:projectId/workflows', component: Empty },
			{ path: '/projects/:projectId/folders/:folderId/workflows', component: Empty },
		],
	});
	return { ...renderComponent({ props, global: { plugins: [router] } }), foldersStore, router };
}

describe('FolderHeaderPath', () => {
	// The test setup renders a link as an anchor with its `to` value.
	it('shows the page and the parent as links, and the open folder as the last item', () => {
		const { getByTestId } = setup();

		expect(getByTestId('folder-header-path-page')).toHaveTextContent('Workflows');
		expect(getByTestId('folder-header-path-page')).toHaveAttribute('to', '/projects/p1/workflows');
		expect(getByTestId('folder-header-path-parent')).toHaveAttribute(
			'to',
			'/projects/p1/folders/b/workflows',
		);
		expect(getByTestId('breadcrumbs-item-current')).toHaveAttribute('aria-current', 'page');
	});

	it('folds the folders above the parent into a menu', async () => {
		const { getByTestId, findByTestId, router } = setup();

		await userEvent.click(getByTestId('folder-header-path-more'));
		const items = await findByTestId('folder-header-path-hidden-items');
		expect(items).toHaveTextContent('animals');
		expect(items).not.toHaveTextContent('pets');

		await userEvent.click(getByTestId('folder-header-path-hidden-item'));
		await vi.waitFor(() =>
			expect(router.currentRoute.value.path).toBe('/projects/p1/folders/a/workflows'),
		);
	});

	it('loads the path once when a folder above is not known yet', async () => {
		const { getByTestId, findByTestId, foldersStore } = setup();
		foldersStore.getFolderPath.mockClear();
		foldersStore.getFolderPath.mockImplementation(async () => {
			foldersStore.breadcrumbsCache.a = { id: 'a', name: 'animals' };
			return [];
		});

		delete foldersStore.breadcrumbsCache.a;

		await vi.waitFor(() => expect(foldersStore.getFolderPath).toHaveBeenCalledWith('p1', 'a'));
		await userEvent.click(getByTestId('folder-header-path-more'));
		expect(await findByTestId('folder-header-path-hidden-items')).toHaveTextContent('animals');
		expect(foldersStore.getFolderPath).toHaveBeenCalledTimes(1);
	});

	it('shows no menu and no parent for a folder at the project root', () => {
		const { queryByTestId } = setup({ currentFolder: { id: 'a', name: 'animals' } });

		expect(queryByTestId('folder-header-path-more')).not.toBeInTheDocument();
		expect(queryByTestId('folder-header-path-parent')).not.toBeInTheDocument();
	});

	it('takes a dragged item on the page and on the parent', async () => {
		const { getByTestId, emitted, foldersStore } = setup();
		foldersStore.draggedElement = { type: 'workflow', id: 'w1', name: 'Workflow' };
		// Only droppable elements take pointer events while the user drags.
		expect(getByTestId('folder-header-path-page')).toHaveAttribute('data-droppable');
		expect(getByTestId('folder-header-path-parent')).toHaveAttribute('data-droppable');

		await fireEvent.mouseEnter(getByTestId('folder-header-path-parent'));
		expect(foldersStore.activeDropTarget).toEqual({ type: 'folder', id: 'b', name: 'pets' });
		await fireEvent.mouseUp(getByTestId('folder-header-path-parent'));
		expect(emitted('folderDrop')).toEqual([[{ id: 'b', name: 'pets' }]]);

		await fireEvent.mouseUp(getByTestId('folder-header-path-page'));
		expect(emitted('projectDrop')).toEqual([[{ id: 'p1', name: 'Personal' }]]);
	});

	it('takes a dragged item on a folder in the menu', async () => {
		const { getByTestId, findByTestId, emitted, foldersStore } = setup();
		foldersStore.draggedElement = { type: 'workflow', id: 'w1', name: 'Workflow' };

		await userEvent.hover(getByTestId('folder-header-path-more'));
		await findByTestId('folder-header-path-hidden-items');
		await fireEvent.mouseUp(
			within(getByTestId('folder-header-path-hidden-item')).getByText('animals'),
		);

		expect(emitted('folderDrop')).toEqual([[{ id: 'a', name: 'animals' }]]);
	});

	it('ignores a mouse up without a dragged item', async () => {
		const { getByTestId, emitted } = setup();

		await fireEvent.mouseUp(getByTestId('folder-header-path-page'));

		expect(emitted('projectDrop')).toBeUndefined();
	});
});
