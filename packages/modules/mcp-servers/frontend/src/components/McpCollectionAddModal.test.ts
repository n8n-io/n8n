import type { McpServerCollectionCandidate } from '@n8n/api-types';
import type { SlotToolConnectionItem } from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { defineComponent, type PropType } from 'vue';

import McpCollectionAddModal from './McpCollectionAddModal.vue';

vi.mock('../mcp-servers.api', () => ({ addCollections: vi.fn() }));
vi.mock('@n8n/stores/useRootStore', () => ({ useRootStore: () => ({ restApiContext: {} }) }));

/** Renders one Remove button per row, as the shell picker does for an added collection. */
const PickerStub = defineComponent({
	props: { items: { type: Array as PropType<SlotToolConnectionItem[]>, required: true } },
	emits: ['remove', 'select'],
	template: `<div>
		<button
			v-for="item in items"
			:key="item.id"
			:data-test-id="'remove-' + item.id"
			:data-status="item.status"
			@click="$emit('remove', item)"
		>{{ item.title }}</button>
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

describe('McpCollectionAddModal', () => {
	it('passes the Remove of an added row to the parent with the collection id', async () => {
		const { emitted } = renderComponent({
			props: {
				open: true,
				projectId: 'project-1',
				serverId: 'server-1',
				candidates: [candidate('c1', true), candidate('c2', false)],
				loading: false,
			},
		});

		expect(screen.getByTestId('remove-collection:c1')).toHaveAttribute('data-status', 'connected');
		await userEvent.click(screen.getByTestId('remove-collection:c1'));

		expect(emitted('remove')).toEqual([['c1']]);
	});
});
