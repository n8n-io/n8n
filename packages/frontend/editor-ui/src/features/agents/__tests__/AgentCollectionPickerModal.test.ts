import { defineComponent, type PropType } from 'vue';
import { waitFor } from '@testing-library/vue';
import { createTestingPinia } from '@pinia/testing';
import type { CollectionPickerOptions } from '@n8n/frontend-module-sdk';
import { VIEWS } from '@n8n/frontend-constants/views';

import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { useUIStore } from '@/app/stores/ui.store';
import type { AgentCollectionPickerRow } from '@/features/agents/components/AgentCollectionPicker.vue';
import AgentCollectionPickerModal from '@/features/agents/components/AgentCollectionPickerModal.vue';
import { AGENT_COLLECTION_PICKER_MODAL_KEY } from '@/features/agents/constants';

const { showError, resolve } = vi.hoisted(() => ({
	showError: vi.fn(),
	resolve: vi.fn(() => ({ href: '/collection' })),
}));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError }) }));
vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({ resolve }),
}));

/** The shared picker, reduced to the rows it gets and the events it sends. */
let pickerRows: AgentCollectionPickerRow[] = [];
let emitToggle: (id: string, added: boolean) => void = () => {};
let emitCreated: (collection: { id: string }) => void = () => {};
const PickerStub = defineComponent({
	props: { collections: { type: Array as PropType<AgentCollectionPickerRow[]>, required: true } },
	emits: ['toggle', 'created', 'update:open'],
	setup(props, { emit }) {
		emitToggle = (id, added) => emit('toggle', id, added);
		emitCreated = (collection) => emit('created', collection);
		return () => {
			pickerRows = props.collections;
			return null;
		};
	},
});

const renderComponent = createComponentRenderer(AgentCollectionPickerModal, {
	global: { stubs: { AgentCollectionPicker: PickerStub } },
});

function options(overrides: Partial<CollectionPickerOptions> = {}): CollectionPickerOptions {
	return {
		target: 'mcp_server',
		projectId: 'p1',
		listCollections: vi.fn().mockResolvedValue([
			{ id: 'c1', name: 'Support handbook', description: null, fileCount: 2 },
			{ id: 'c2', name: 'Product docs', description: 'Price list', fileCount: 1 },
		]),
		getAttachedCollectionIds: () => ['c1'],
		onAttach: vi.fn().mockResolvedValue(true),
		onDetach: vi.fn().mockResolvedValue(true),
		...overrides,
	};
}

function render(data: CollectionPickerOptions) {
	const pinia = createTestingPinia();
	const uiStore = mockedStore(useUIStore);
	uiStore.modalsById = {
		[AGENT_COLLECTION_PICKER_MODAL_KEY]: { open: true },
	} as unknown as typeof uiStore.modalsById;
	return renderComponent({ pinia, props: { modalName: AGENT_COLLECTION_PICKER_MODAL_KEY, data } });
}

describe('AgentCollectionPickerModal', () => {
	beforeEach(() => {
		pickerRows = [];
		vi.spyOn(window, 'open').mockReturnValue(null);
	});

	it('lists the collections of the target and marks the attached ones', async () => {
		render(options());

		await waitFor(() =>
			expect(pickerRows.map(({ id, attached }) => [id, attached])).toEqual([
				['c1', true],
				['c2', false],
			]),
		);
		// A custom MCP server needs no sandbox, so no row is disabled for a missing one.
		expect(pickerRows.every((row) => row.busy === false)).toBe(true);
	});

	it('adds a collection through the target', async () => {
		const data = options();
		render(data);
		await waitFor(() => expect(pickerRows).toHaveLength(2));

		emitToggle('c2', true);

		expect(data.onAttach).toHaveBeenCalledWith('c2');
	});

	it('shows a running request as busy, and the old state again when the target refuses it', async () => {
		let finish: (done: boolean) => void = () => {};
		const onDetach = vi.fn(async () => await new Promise<boolean>((resolve) => (finish = resolve)));
		render(options({ onDetach }));
		await waitFor(() => expect(pickerRows).toHaveLength(2));

		emitToggle('c1', false);

		await waitFor(() =>
			expect(pickerRows.find(({ id }) => id === 'c1')).toMatchObject({
				attached: false,
				busy: true,
			}),
		);
		finish(false);
		await waitFor(() =>
			expect(pickerRows.find(({ id }) => id === 'c1')).toMatchObject({
				attached: true,
				busy: false,
			}),
		);
	});

	it('shows no load error after the picker closes', async () => {
		let fail: (error: Error) => void = () => {};
		const listCollections = vi.fn(
			async () => await new Promise<never>((_, reject) => (fail = reject)),
		);
		render(options({ listCollections }));
		await waitFor(() => expect(listCollections).toHaveBeenCalled());

		const uiStore = mockedStore(useUIStore);
		uiStore.modalsById = {
			[AGENT_COLLECTION_PICKER_MODAL_KEY]: { open: false },
		} as unknown as typeof uiStore.modalsById;
		fail(new Error('Network error'));

		await new Promise((done) => setTimeout(done, 0));
		expect(showError).not.toHaveBeenCalled();
	});

	it('adds a collection that the user creates in the picker, and opens it', async () => {
		const data = options();
		render(data);
		await waitFor(() => expect(pickerRows).toHaveLength(2));

		emitCreated({ id: 'c3' });

		await waitFor(() => expect(data.onAttach).toHaveBeenCalledWith('c3'));
		expect(resolve).toHaveBeenCalledWith({
			name: VIEWS.KNOWLEDGE_COLLECTION,
			params: { collectionProjectId: 'p1', collectionId: 'c3' },
		});
		expect(window.open).toHaveBeenCalledWith('/collection', '_blank', 'noopener');
	});
});
