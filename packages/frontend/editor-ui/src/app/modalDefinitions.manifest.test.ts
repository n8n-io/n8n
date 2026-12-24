import { modalRegistry } from '@n8n/frontend-module-sdk';
import { useModalsStore } from '@n8n/stores/modals.store';
import { clearModalDefinitions } from '@n8n/stores/registries/modalDefinitions';
import { createPinia, setActivePinia } from 'pinia';
import { defineComponent } from 'vue';

import { IMPORT_CURL_MODAL_KEY } from '@/app/constants';
import { registerShellModalDefinitions } from '@/app/modalDefinitions.manifest';
import { SHELL_MODAL_INITIAL_STATE } from '@/app/stores/defaults/modals';

const MODULE_KEY = 'manifestTestModal';

describe('registerShellModalDefinitions', () => {
	beforeEach(() => {
		clearModalDefinitions();
		setActivePinia(createPinia());
	});

	afterEach(() => {
		modalRegistry.unregister(MODULE_KEY);
	});

	it('gives the modal store nothing before it runs', () => {
		expect(useModalsStore().modalsById[IMPORT_CURL_MODAL_KEY]).toEqual({ open: false });
	});

	it('binds the shell catalogue', () => {
		registerShellModalDefinitions();

		expect(useModalsStore().modalsById[IMPORT_CURL_MODAL_KEY]).toEqual(
			SHELL_MODAL_INITIAL_STATE[IMPORT_CURL_MODAL_KEY],
		);
	});

	it('binds the module modal registry', () => {
		registerShellModalDefinitions();
		modalRegistry.register({
			key: MODULE_KEY,
			component: defineComponent({}),
			initialState: { open: false, mode: 'from-module' },
		});

		expect(useModalsStore().modalsById[MODULE_KEY]).toEqual({ open: false, mode: 'from-module' });
	});

	it('is safe to call more than once', () => {
		registerShellModalDefinitions();
		const store = useModalsStore();
		store.openModal(IMPORT_CURL_MODAL_KEY);

		registerShellModalDefinitions();

		expect(store.modalsById[IMPORT_CURL_MODAL_KEY].open).toBe(true);
	});
});
