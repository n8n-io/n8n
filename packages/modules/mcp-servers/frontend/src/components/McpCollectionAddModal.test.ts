import type { McpServerCollectionCandidate } from '@n8n/api-types';
import type { SlotToolConnectionItem } from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { defineComponent, type PropType } from 'vue';

import McpCollectionAddModal from './McpCollectionAddModal.vue';

vi.mock('../mcp-servers.api', () => ({ addCollections: vi.fn() }));
vi.mock('@n8n/stores/useRootStore', () => ({ useRootStore: () => ({ restApiContext: {} }) }));
vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({ resolve: () => ({ href: '/home/settings/context/collections' }) }),
}));

/** Renders an Add and a Remove button per row, as the shell picker does for collections. */
const PickerStub = defineComponent({
	props: { items: { type: Array as PropType<SlotToolConnectionItem[]>, required: true } },
	emits: ['remove', 'select'],
	template: `<div>
		<slot name="footerLeft" />
		<div v-for="item in items" :key="item.id">
			<button :data-test-id="'select-' + item.id" @click="$emit('select', item)">Add</button>
			<button
				:data-test-id="'remove-' + item.id"
				:data-status="item.status"
				@click="$emit('remove', item)"
			>{{ item.title }}</button>
		</div>
	</div>`,
});

const renderComponent = createComponentRenderer(McpCollectionAddModal, {
	global: { stubs: { McpServerAddModal: PickerStub } },
});

function candidate(collectionId: string, added: boolean): McpServerCollectionCandidate {
	return {
		collectionId,
		name: `Collection ${collectionId}`,
		description: null,
		fileCount: 1,
		reason: added ? 'already_added' : null,
	};
}

function setup(candidates: McpServerCollectionCandidate[], removeCollection = vi.fn()) {
	return renderComponent({
		props: {
			open: true,
			projectId: 'project-1',
			serverId: 'server-1',
			candidates,
			loading: false,
			removeCollection,
		},
	});
}

const status = (id: string) => screen.getByTestId(`remove-collection:${id}`).dataset.status;

describe('McpCollectionAddModal', () => {
	it('keeps the row added and busy while the remove runs, and added when it fails', async () => {
		let finish: (removed: boolean) => void = () => {};
		const removeCollection = vi.fn(
			async () => await new Promise<boolean>((resolve) => (finish = resolve)),
		);
		setup([candidate('c1', true)], removeCollection);

		await userEvent.click(screen.getByTestId('remove-collection:c1'));

		expect(removeCollection).toHaveBeenCalledWith('c1');
		expect(status('c1')).toBe('connecting');
		finish(false);
		await vi.waitFor(() => expect(status('c1')).toBe('connected'));
	});

	it('offers Add again for a collection added in this opening once the remove succeeds', async () => {
		const { addCollections } = await import('../mcp-servers.api');
		vi.mocked(addCollections).mockResolvedValue([]);
		const removeCollection = vi.fn(async () => await Promise.resolve(true));
		setup([candidate('c2', false)], removeCollection);

		await userEvent.click(screen.getByTestId('select-collection:c2'));
		await vi.waitFor(() => expect(status('c2')).toBe('connected'));
		await userEvent.click(screen.getByTestId('remove-collection:c2'));

		await vi.waitFor(() => expect(status('c2')).toBe('none'));
	});

	it('opens Manage collections in a new tab, as the agent builder does', async () => {
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		setup([candidate('c1', false)]);

		await userEvent.click(screen.getByTestId('mcp-collection-picker-manage'));

		expect(open).toHaveBeenCalledWith('/home/settings/context/collections', '_blank', 'noopener');
	});
});
