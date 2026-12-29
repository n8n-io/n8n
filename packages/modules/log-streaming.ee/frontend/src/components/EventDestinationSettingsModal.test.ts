import { shallowMount, flushPromises } from '@vue/test-utils';
import { createTestingPinia } from '@pinia/testing';
import { defineComponent, h, ref } from 'vue';
import { N8nDialog, N8nInlineTextEdit, N8nMenuItem } from '@n8n/design-system';
import { capabilities, capabilityRegistry, componentRegistry } from '@n8n/frontend-module-sdk';
import { useRBACStore } from '@n8n/stores/rbac.store';
import type { INodeCredentials } from 'n8n-workflow';
import { defaultMessageEventBusDestinationWebhookOptions } from 'n8n-workflow';
import { createEventBus } from '@n8n/utils/event-bus';
import { useLogStreamingStore } from '../logStreaming.store';
import EventDestinationSettingsModal from './EventDestinationSettingsModal.vue';

const { showError, track } = vi.hoisted(() => ({ showError: vi.fn(), track: vi.fn() }));
vi.mock('@n8n/composables/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError }) }));

const SaveButton = defineComponent({
	name: 'SaveButtonStub',
	props: { saved: Boolean, isSaving: Boolean, disabled: Boolean, savingLabel: String },
	emits: ['click'],
	setup: () => () => h('button'),
});
const ParameterInputList = defineComponent({
	name: 'ParameterInputListStub',
	props: {
		parameters: Array,
		nodeValues: Object,
		path: String,
		hideDelete: Boolean,
		isReadOnly: Boolean,
	},
	emits: ['valueChanged'],
	setup: () => () => h('div'),
});

const nodeCredentials = ref<INodeCredentials | undefined>();
const host = {
	setActiveNode: vi.fn(),
	updateNodeParameters: vi.fn(),
	removeNode: vi.fn(),
	removeAllNodes: vi.fn(),
	nodeCredentials: vi.fn(() => nodeCredentials.value),
	clearActiveNode: vi.fn(),
	prepare: vi.fn(),
	markStateClean: vi.fn(),
};
const useWorkflowDocument = vi.fn(() => host);
const modalCloser = { closeModal: vi.fn() };

describe('EventDestinationSettingsModal save', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		nodeCredentials.value = undefined;
		capabilityRegistry.provide(capabilities.workflowDocument, useWorkflowDocument);
		capabilityRegistry.provide(capabilities.modalCloser, modalCloser);
		componentRegistry.register('save-button', SaveButton);
		componentRegistry.register('parameter-input-list', ParameterInputList);
	});

	afterEach(() => {
		capabilityRegistry.clear();
		componentRegistry.clear();
	});

	async function setup({ isNew = false, editLabel = true } = {}) {
		const pinia = createTestingPinia();
		vi.mocked(useRBACStore().hasScope).mockReturnValue(true);
		const store = useLogStreamingStore();
		vi.mocked(store.getSelectedEvents).mockReturnValue([]);
		store.items.destinationId = {
			destination: {},
			eventGroups: [],
			selectedEvents: new Set(),
			isNew: false,
		};
		const eventBus = createEventBus();
		vi.spyOn(eventBus, 'emit');
		const wrapper = shallowMount(EventDestinationSettingsModal, {
			props: {
				modalName: 'settingsLogStream',
				open: true,
				eventBus,
				isNew,
				destination: {
					...defaultMessageEventBusDestinationWebhookOptions,
					id: 'destinationId',
					url: 'https://example.com',
				},
			},
			global: {
				plugins: [pinia],
				renderStubDefaultSlot: true,
			},
		});
		await flushPromises();
		if (editLabel) {
			wrapper.findComponent(N8nInlineTextEdit).vm.$emit('update:modelValue', 'Changed label');
			await flushPromises();
		}
		return { wrapper, store, eventBus, saveButton: wrapper.findComponent(SaveButton) };
	}

	it('shows save errors and allows a retry', async () => {
		const { store, saveButton } = await setup();
		const error = new Error('Invalid URL');
		vi.mocked(store.saveDestination).mockRejectedValueOnce(error);
		saveButton.vm.$emit('click');
		await flushPromises();
		expect(showError).toHaveBeenCalledWith(error, expect.any(String));
		expect(saveButton.props('isSaving')).toBe(false);
		expect(saveButton.props('saved')).toBe(false);
		expect(saveButton.props('disabled')).toBe(false);
		vi.mocked(store.saveDestination).mockResolvedValueOnce(true);
		saveButton.vm.$emit('click');
		await flushPromises();
		expect(store.saveDestination).toHaveBeenCalledTimes(2);
		expect(saveButton.props('saved')).toBe(true);
	});

	it('shows the saving state and blocks duplicate saves', async () => {
		const { store, saveButton } = await setup();
		let finish!: (result: boolean) => void;
		vi.mocked(store.saveDestination).mockReturnValueOnce(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		saveButton.vm.$emit('click');
		await flushPromises();
		expect(saveButton.props('isSaving')).toBe(true);
		saveButton.vm.$emit('click');
		expect(store.saveDestination).toHaveBeenCalledTimes(1);
		finish(true);
		await flushPromises();
		expect(saveButton.props('isSaving')).toBe(false);
		expect(saveButton.props('saved')).toBe(true);
	});

	it('keeps edits made during a save dirty and submits them on retry', async () => {
		const { wrapper, store, saveButton } = await setup();
		let finish!: (result: boolean) => void;
		vi.mocked(store.saveDestination).mockReturnValueOnce(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		saveButton.vm.$emit('click');
		await flushPromises();
		wrapper.findComponent(N8nInlineTextEdit).vm.$emit('update:modelValue', 'Later edit');
		await flushPromises();
		expect(store.saveDestination).toHaveBeenLastCalledWith(
			expect.objectContaining({ label: 'Changed label' }),
		);
		finish(true);
		await flushPromises();
		expect(saveButton.props('saved')).toBe(false);
		expect(saveButton.props('disabled')).toBe(false);
		expect(host.markStateClean).not.toHaveBeenCalled();
		vi.mocked(store.saveDestination).mockResolvedValueOnce(true);
		saveButton.vm.$emit('click');
		await flushPromises();
		expect(store.saveDestination).toHaveBeenLastCalledWith(
			expect.objectContaining({ label: 'Later edit' }),
		);
		expect(saveButton.props('saved')).toBe(true);
	});

	it('keeps event selection changes made during a save dirty', async () => {
		const { store, saveButton } = await setup();
		let finish!: (result: boolean) => void;
		vi.mocked(store.saveDestination).mockReturnValueOnce(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		saveButton.vm.$emit('click');
		await flushPromises();
		vi.mocked(store.getSelectedEvents).mockReturnValue(['n8n.audit']);
		finish(true);
		await flushPromises();
		expect(saveButton.props('saved')).toBe(false);
		expect(host.markStateClean).not.toHaveBeenCalled();
	});

	it('records a successful save after closure without marking later UI state clean', async () => {
		const { wrapper, store, eventBus, saveButton } = await setup();
		let finish!: (result: boolean) => void;
		vi.mocked(store.saveDestination).mockReturnValueOnce(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		saveButton.vm.$emit('click');
		await flushPromises();
		wrapper.findComponent(N8nDialog).vm.$emit('update:open', false);
		host.markStateClean.mockClear();
		finish(true);
		await flushPromises();
		expect(track).toHaveBeenCalledWith(
			'User updated log streaming destination',
			expect.any(Object),
		);
		expect(host.markStateClean).not.toHaveBeenCalled();
		expect(eventBus.emit).toHaveBeenCalledWith('destinationWasSaved', 'destinationId');
	});

	it.each(['close', 'unmount'])('shows a save error after %s', async (action) => {
		const { wrapper, store, saveButton } = await setup();
		let fail!: (error: Error) => void;
		vi.mocked(store.saveDestination).mockReturnValueOnce(
			new Promise((_, reject) => {
				fail = reject;
			}),
		);
		saveButton.vm.$emit('click');
		await flushPromises();
		if (action === 'close') wrapper.findComponent(N8nDialog).vm.$emit('update:open', false);
		else wrapper.unmount();
		const error = new Error('Invalid URL');
		fail(error);
		await flushPromises();
		expect(showError).toHaveBeenCalledWith(error, expect.any(String));
	});

	it.each([
		{ outcome: 'succeeds', kept: true },
		{ outcome: 'fails', kept: false },
	])(
		'keeps a new destination closed during its first save only if the save $outcome',
		async ({ kept }) => {
			const { wrapper, store, saveButton } = await setup({ isNew: true });
			let finish!: () => void;
			vi.mocked(store.saveDestination).mockReturnValueOnce(
				new Promise((resolve, reject) => {
					finish = () => (kept ? resolve(true) : reject(new Error('Invalid URL')));
				}),
			);
			saveButton.vm.$emit('click');
			await flushPromises();
			wrapper.findComponent(N8nDialog).vm.$emit('update:open', false);
			expect(store.removeDestination).not.toHaveBeenCalled();
			finish();
			await flushPromises();
			expect(store.removeDestination).toHaveBeenCalledTimes(kept ? 0 : 1);
		},
	);

	it('keeps a new destination that was saved elsewhere while its first save was pending', async () => {
		const { wrapper, store, saveButton } = await setup({ isNew: true });
		let fail!: (error: Error) => void;
		vi.mocked(store.saveDestination).mockReturnValueOnce(
			new Promise((_, reject) => {
				fail = reject;
			}),
		);
		saveButton.vm.$emit('click');
		await flushPromises();
		wrapper.findComponent(N8nDialog).vm.$emit('update:open', false);
		store.items.destinationId.destination = { id: 'destinationId' };
		fail(new Error('Request timed out'));
		await flushPromises();
		expect(store.removeDestination).not.toHaveBeenCalled();
	});
	it('asks to provide the workflow document and sets the destination as the active node', async () => {
		await setup({ editLabel: false });

		expect(useWorkflowDocument).toHaveBeenCalledWith({ provide: true });
		expect(host.setActiveNode).toHaveBeenLastCalledWith(
			expect.objectContaining({ name: 'destinationId', id: 'destinationId' }),
		);
	});

	it('writes a parameter change to the active node', async () => {
		const { wrapper } = await setup({ editLabel: false });

		wrapper
			.findComponent(ParameterInputList)
			.vm.$emit('valueChanged', { name: 'parameters.url', value: 'https://example.org' });
		await flushPromises();

		expect(host.updateNodeParameters).toHaveBeenCalledWith(
			'destinationId',
			expect.objectContaining({ url: 'https://example.org' }),
		);
	});

	it('marks the form changed and saves the credentials that the active node gets', async () => {
		const { store, saveButton } = await setup({ editLabel: false });
		expect(saveButton.props('disabled')).toBe(true);

		nodeCredentials.value = { httpHeaderAuth: { id: 'cred-1', name: 'Header' } };
		await flushPromises();

		expect(saveButton.props('disabled')).toBe(false);
		vi.mocked(store.saveDestination).mockResolvedValueOnce(true);
		saveButton.vm.$emit('click');
		await flushPromises();
		expect(store.saveDestination).toHaveBeenCalledWith(
			expect.objectContaining({
				credentials: { httpHeaderAuth: { id: 'cred-1', name: 'Header' } },
			}),
		);
	});

	it('keeps the credentials when the user switches to the events tab and back', async () => {
		const { wrapper, store, saveButton } = await setup({ editLabel: false });
		nodeCredentials.value = { httpHeaderAuth: { id: 'cred-1', name: 'Header' } };
		await flushPromises();

		wrapper.findAllComponents(N8nMenuItem)[1].vm.$emit('click');
		await flushPromises();
		wrapper.findAllComponents(N8nMenuItem)[0].vm.$emit('click');
		await flushPromises();

		expect(host.removeNode).not.toHaveBeenCalled();
		vi.mocked(store.saveDestination).mockResolvedValueOnce(true);
		saveButton.vm.$emit('click');
		await flushPromises();
		expect(store.saveDestination).toHaveBeenCalledWith(
			expect.objectContaining({
				credentials: { httpHeaderAuth: { id: 'cred-1', name: 'Header' } },
			}),
		);
	});

	it.each([
		{ state: 'an unsaved', isNew: true, removed: true },
		{ state: 'a saved', isNew: false, removed: false },
	])(
		'cleans up the workflow document when it closes $state destination',
		async ({ isNew, removed }) => {
			const { wrapper } = await setup({ isNew });

			wrapper.findComponent(N8nDialog).vm.$emit('update:open', false);

			expect(host.clearActiveNode).toHaveBeenCalledOnce();
			expect(host.removeNode).toHaveBeenCalledTimes(removed ? 1 : 0);
			if (removed) expect(host.removeNode).toHaveBeenCalledWith('destinationId');
			expect(host.markStateClean).toHaveBeenCalled();
			expect(modalCloser.closeModal).toHaveBeenCalledWith('settingsLogStream');
		},
	);
});
