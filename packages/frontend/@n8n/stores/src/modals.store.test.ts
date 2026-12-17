import { createPinia, setActivePinia } from 'pinia';
import { shallowReactive } from 'vue';

import { useModalsStore } from './modals.store';
import {
	clearModalDefinitions,
	setModalDefinitionRegistry,
	setShellModalCatalogue,
	type ModalDefinitionRegistry,
} from './registries/modalDefinitions';
import type { ModalState } from './types/modal';

const SHELL_KEY = 'shellModal';
const DATA_KEY = 'shellModalWithData';
const MODULE_KEY = 'moduleModal';
const AD_HOC_PREFIX = 'adHoc';

const catalogue: Readonly<Record<string, ModalState>> = Object.freeze({
	[SHELL_KEY]: { open: false },
	[DATA_KEY]: { open: false, data: { rows: {} } },
});

// Shallow-reactive, as the SDK's `modalRegistry` is.
const registered = shallowReactive(new Map<string, { initialState?: ModalState }>());
const registry: ModalDefinitionRegistry = {
	getAll: () => new Map(registered),
	has: (key) => registered.has(key),
	isAdHocKey: (key) => key.startsWith(`${AD_HOC_PREFIX}-`),
};

describe('modals.store', () => {
	beforeEach(() => {
		registered.clear();
		setShellModalCatalogue(catalogue);
		setModalDefinitionRegistry(registry);
		setActivePinia(createPinia());
	});

	afterEach(() => {
		clearModalDefinitions();
		vi.restoreAllMocks();
	});

	describe('modalsById', () => {
		it('resolves a catalogue key to its catalogue state', () => {
			expect(useModalsStore().modalsById[DATA_KEY]).toEqual({ open: false, data: { rows: {} } });
		});

		it('resolves a registered key to its initial state', () => {
			registered.set(MODULE_KEY, { initialState: { open: false, mode: 'edit' } });

			expect(useModalsStore().modalsById[MODULE_KEY]).toEqual({ open: false, mode: 'edit' });
		});

		it('resolves a registered key without an initial state as closed', () => {
			registered.set(MODULE_KEY, {});

			expect(useModalsStore().modalsById[MODULE_KEY]).toEqual({ open: false });
		});

		it('reads an unknown key as closed', () => {
			expect(useModalsStore().modalsById.nothing).toEqual({ open: false });
		});

		it('puts runtime state on top of the definition', () => {
			const store = useModalsStore();
			store.patchModalState(DATA_KEY, { activeId: 'id-1' });

			expect(store.modalsById[DATA_KEY]).toEqual({
				open: false,
				data: { rows: {} },
				activeId: 'id-1',
			});
		});

		it('sees a modal that registers after the store exists', () => {
			const store = useModalsStore();
			expect(store.modalsById[MODULE_KEY]).toEqual({ open: false });

			registered.set(MODULE_KEY, { initialState: { open: false, mode: 'late' } });

			expect(store.modalsById[MODULE_KEY].mode).toBe('late');
		});
	});

	describe('openModal', () => {
		it('opens the modal and puts it on top of the stack', () => {
			const store = useModalsStore();
			store.openModal(SHELL_KEY);
			store.openModal(DATA_KEY);

			expect(store.modalsById[SHELL_KEY].open).toBe(true);
			expect(store.modalsById[DATA_KEY].open).toBe(true);
			expect(store.modalStack).toEqual([DATA_KEY, SHELL_KEY]);
		});

		it('records state for a key that nothing defines', () => {
			vi.spyOn(console, 'warn').mockImplementation(() => {});
			const store = useModalsStore();
			store.openModal('nothing');

			expect(store.modalsById.nothing.open).toBe(true);
		});
	});

	describe('openModalWithData', () => {
		it('sets the data, then opens the modal', () => {
			const store = useModalsStore();
			store.openModalWithData({ name: DATA_KEY, data: { rows: { a: 1 } } });

			expect(store.modalsById[DATA_KEY]).toEqual({ open: true, data: { rows: { a: 1 } } });
			expect(store.activeModals).toEqual([DATA_KEY]);
		});
	});

	describe('setModalData', () => {
		it('sets the data without opening the modal', () => {
			const store = useModalsStore();
			store.setModalData({ name: DATA_KEY, data: { rows: { b: 2 } } });

			expect(store.modalsById[DATA_KEY]).toEqual({ open: false, data: { rows: { b: 2 } } });
			expect(store.isAnyModalOpen).toBe(false);
		});
	});

	describe('closeModal', () => {
		it('closes the modal and takes it off the stack', () => {
			const store = useModalsStore();
			store.openModal(SHELL_KEY);
			store.openModal(DATA_KEY);

			store.closeModal(DATA_KEY);

			expect(store.modalsById[DATA_KEY].open).toBe(false);
			expect(store.modalStack).toEqual([SHELL_KEY]);
		});
	});

	describe('closeAllModals', () => {
		it('empties the stack', () => {
			const store = useModalsStore();
			store.openModal(SHELL_KEY);
			store.openModal(DATA_KEY);

			store.closeAllModals();

			expect(store.modalStack).toEqual([]);
			expect(store.isAnyModalOpen).toBe(false);
		});

		it('keeps the closed modals closed when the state changes again', () => {
			const store = useModalsStore();
			store.openModal(SHELL_KEY);
			store.openModal(DATA_KEY);

			store.closeAllModals();
			store.setModalData({ name: DATA_KEY, data: { rows: { c: 3 } } });

			expect(store.modalsById[SHELL_KEY].open).toBe(false);
			expect(store.modalsById[DATA_KEY].open).toBe(false);
			expect(store.modalStateById[SHELL_KEY].open).toBe(false);
		});
	});

	describe('isModalActiveById', () => {
		it('is true only for the modal on top of the stack', () => {
			const store = useModalsStore();
			store.openModal(SHELL_KEY);
			store.openModal(DATA_KEY);

			expect(store.isModalActiveById[DATA_KEY]).toBe(true);
			expect(store.isModalActiveById[SHELL_KEY]).toBe(false);
			expect(store.isModalActiveById.nothing).toBe(false);
		});
	});

	describe('activeModals and isAnyModalOpen', () => {
		it('follow the stack', () => {
			const store = useModalsStore();
			expect(store.activeModals).toEqual([]);
			expect(store.isAnyModalOpen).toBe(false);

			store.openModal(SHELL_KEY);

			expect(store.activeModals).toEqual([SHELL_KEY]);
			expect(store.isAnyModalOpen).toBe(true);
		});
	});

	describe('when a definition is unregistered', () => {
		it('closes the modal and forgets its runtime state', () => {
			registered.set(MODULE_KEY, { initialState: { open: false, data: { step: 1 } } });
			const store = useModalsStore();
			store.openModalWithData({ name: MODULE_KEY, data: { step: 2 } });

			registered.delete(MODULE_KEY);

			expect(store.modalStack).toEqual([]);
			expect(store.modalStateById[MODULE_KEY]).toBeUndefined();

			registered.set(MODULE_KEY, { initialState: { open: false, data: { step: 1 } } });
			expect(store.modalsById[MODULE_KEY]).toEqual({ open: false, data: { step: 1 } });
		});

		it('keeps the state of keys that were never registered', () => {
			const store = useModalsStore();
			store.openModal(`${AD_HOC_PREFIX}-row-1`);
			registered.set(MODULE_KEY, {});

			registered.delete(MODULE_KEY);

			expect(store.modalsById[`${AD_HOC_PREFIX}-row-1`].open).toBe(true);
		});
	});

	describe('isolation from the shell catalogue', () => {
		it('does not hand out state that writes through to the next store instance', () => {
			const handedOut = useModalsStore().modalsById[DATA_KEY].data as {
				rows: Record<string, number>;
			};
			handedOut.rows.leaked = 1;

			setActivePinia(createPinia());

			expect(useModalsStore().modalsById[DATA_KEY].data).toEqual({ rows: {} });
			expect(catalogue[DATA_KEY].data).toEqual({ rows: {} });
		});

		it('gives two instances independent state for the same key', () => {
			useModalsStore().openModal(SHELL_KEY);

			setActivePinia(createPinia());

			expect(useModalsStore().modalsById[SHELL_KEY].open).toBe(false);
		});
	});

	describe('with nothing bound', () => {
		beforeEach(() => {
			clearModalDefinitions();
		});

		it('reads every key as closed', () => {
			const store = useModalsStore();

			expect(store.modalsById[SHELL_KEY]).toEqual({ open: false });
			expect(store.isAnyModalOpen).toBe(false);
		});

		it('still records state and warns when a modal opens', () => {
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
			const store = useModalsStore();

			store.openModal(SHELL_KEY);

			expect(store.modalsById[SHELL_KEY].open).toBe(true);
			expect(warn).toHaveBeenCalledTimes(1);
		});

		it('sees definitions bound after the store exists', () => {
			const store = useModalsStore();
			expect(store.modalsById[DATA_KEY]).toEqual({ open: false });
			expect(store.modalsById[MODULE_KEY]).toEqual({ open: false });

			setShellModalCatalogue(catalogue);
			setModalDefinitionRegistry(registry);
			registered.set(MODULE_KEY, { initialState: { open: false, mode: 'late' } });

			expect(store.modalsById[DATA_KEY].data).toEqual({ rows: {} });
			expect(store.modalsById[MODULE_KEY].mode).toBe('late');
		});
	});

	describe('unknown-key warning', () => {
		it.each([
			['a catalogue key', SHELL_KEY],
			['a registered key', MODULE_KEY],
			['an ad-hoc key', `${AD_HOC_PREFIX}-row-1`],
		])('stays silent for %s', (_, key) => {
			registered.set(MODULE_KEY, {});
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

			useModalsStore().openModal(key);

			expect(warn).not.toHaveBeenCalled();
		});

		it('names a key that nothing defines', () => {
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

			useModalsStore().openModal('nothing');

			expect(warn).toHaveBeenCalledWith(expect.stringContaining('Opening "nothing"'));
		});

		it('stays silent outside dev', () => {
			vi.stubEnv('DEV', false);
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

			useModalsStore().openModal('nothing');

			expect(warn).not.toHaveBeenCalled();
			vi.unstubAllEnvs();
		});
	});
});
