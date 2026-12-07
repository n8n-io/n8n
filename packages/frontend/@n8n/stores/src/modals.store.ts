import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';

import { STORES } from './constants';
import { getModalDefinitionRegistry, getShellModalCatalogue } from './registries/modalDefinitions';
import type { ModalState } from './types/modal';

/** State a modal key resolves to while it is not registered. */
const CLOSED_MODAL_STATE: ModalState = Object.freeze({ open: false });

/**
 * Read-only view of `source` in which an unknown key reads as `fallback` instead
 * of `undefined`. Modals register at different points in the boot sequence (shell
 * keys eagerly, module keys post-login), so a reader can legitimately run before
 * its key exists — it should see a closed modal, not throw.
 */
function withFallback<T>(source: Record<string, T>, fallback: T): Record<string, T> {
	return new Proxy(source, {
		get: (target, key) =>
			typeof key === 'string' ? (target[key] ?? fallback) : Reflect.get(target, key),
	});
}

/**
 * Definitions (the key and the state it starts in) for every modal the app knows
 * about: the shell's own catalogue plus whatever modules have registered.
 *
 * The registry is shallow-reactive, so reading it here is enough to make callers
 * re-derive when a module registers or unregisters a modal — the store keeps no
 * mirror of it.
 *
 * `shellDefaults` is the caller's own copy of the catalogue (see `ownedCopyOf`) —
 * a definition resolved from here is handed straight to components, and several
 * of them still write to modal state in place.
 */
function modalDefinitionsById(shellDefaults: Record<string, ModalState>) {
	const definitions: Record<string, ModalState> = { ...shellDefaults };

	for (const [key, definition] of getModalDefinitionRegistry().getAll()) {
		definitions[key] = definition.initialState ?? CLOSED_MODAL_STATE;
	}

	return definitions;
}

/**
 * Deep copy of the initial-state catalogue, so nothing the store resolves is a
 * reference into a module-level constant that outlives every store instance.
 * `structuredClone` preserves shared references within the input, so the entries
 * that share a closed-state object still share one copy.
 */
function ownedCopyOf(catalogue: Readonly<Record<string, ModalState>>): Record<string, ModalState> {
	return structuredClone(catalogue) as Record<string, ModalState>;
}

/**
 * Which modals are open, and the runtime state of each one.
 *
 * Definitions come from `registries/modalDefinitions`, which the shell binds at
 * boot. Keys are plain strings: the shell keeps its typed helpers and writes
 * through `patchModalState`.
 */
export const useModalsStore = defineStore(STORES.MODALS, () => {
	/**
	 * This store instance's copy of the shell catalogue (`ownedCopyOf`). It is made
	 * again only when the shell binds another catalogue.
	 */
	const shellModalDefaults = computed(() => ownedCopyOf(getShellModalCatalogue()));

	/**
	 * Runtime modal state, keyed by modal key — only the keys actually touched at
	 * runtime (opened, closed, given data) are present. It is deliberately NOT a
	 * mirror of the definitions: `modalsById` below resolves the two together.
	 */
	const modalStateById = ref<Record<string, ModalState>>({});

	const modalStack = ref<string[]>([]);

	/**
	 * The public read surface: every known modal key resolved to its current state
	 * — its definition's initial state with whatever runtime state has accumulated
	 * on top. An unknown key reads as closed rather than `undefined`, so a reader
	 * that runs before its modal registers renders nothing instead of throwing.
	 */
	const modalsById = computed<Record<string, ModalState>>(() => {
		const resolved = modalDefinitionsById(shellModalDefaults.value);

		for (const [key, runtimeState] of Object.entries(modalStateById.value)) {
			resolved[key] = key in resolved ? { ...resolved[key], ...runtimeState } : runtimeState;
		}

		return withFallback(resolved, CLOSED_MODAL_STATE);
	});

	const isModalActiveById = computed(() =>
		withFallback(
			Object.keys(modalsById.value).reduce((acc: { [key: string]: boolean }, name) => {
				acc[name] = name === modalStack.value[0];
				return acc;
			}, {}),
			false,
		),
	);

	const activeModals = computed(() => modalStack.value.map((modalName) => modalName));

	const isAnyModalOpen = computed(() => modalStack.value.length > 0);

	/**
	 * Materialize a modal's runtime state on first touch. Only the fields written
	 * at runtime are stored; the rest is resolved from the definition on read, so
	 * a key that was never registered still works (dataTable builds per-row keys).
	 */
	const patchModalState = (name: string, patch: Partial<ModalState>): void => {
		modalStateById.value[name] = {
			...modalStateById.value[name],
			...patch,
		} as ModalState;
	};

	/** Discard everything runtime has accumulated for a key, open or not. */
	const forgetModalState = (name: string): void => {
		// eslint-disable-next-line @typescript-eslint/no-dynamic-delete
		delete modalStateById.value[name];
		modalStack.value = modalStack.value.filter((openModalName) => name !== openModalName);
	};

	/**
	 * Runtime state lives exactly as long as the definition it accumulated under:
	 * a modal unregistered while open must not stay open, and must come back in its
	 * declared initial state if it registers again.
	 *
	 * Ad-hoc keys are told apart from unregistered ones by the registry itself —
	 * only a key that was in it can be taken out of it. dataTable's per-row keys are
	 * never registered, so they never appear in `previouslyRegistered` and are never
	 * swept. Same for the shell catalogue, whose definitions are static.
	 */
	watch(
		() => new Set(getModalDefinitionRegistry().getAll().keys()),
		(registered, previouslyRegistered) => {
			for (const key of previouslyRegistered) {
				if (!registered.has(key)) forgetModalState(key);
			}
		},
		{ flush: 'sync' },
	);

	/**
	 * An unknown key resolves to a closed state instead of throwing, so a forgotten
	 * registration reads as "it just doesn't open". This makes that visible, and it
	 * belongs on the open path: by then the key has no `<ModalRoot>` and
	 * `DynamicModalLoader` only walks registered keys, so nothing reads it. Needs
	 * the click, so a modal nobody opens in dev stays silent.
	 */
	const warnIfUnknownModalKey = (key: string): void => {
		if (!import.meta.env.DEV) return;

		const registry = getModalDefinitionRegistry();
		if (key in shellModalDefaults.value || registry.has(key) || registry.isAdHocKey(key)) {
			return;
		}

		console.warn(
			`[modals] Opening "${key}", which nothing defines — no shell catalogue entry and no registry entry, so it will not render.\n` +
				"Register it from the owning feature's `modals.ts`, or declare its prefix with `modalRegistry.declareAdHocKeyPrefix()` if the key is minted at runtime.",
		);
	};

	const setModalData = (payload: { name: string; data: Record<string, unknown> }) => {
		patchModalState(payload.name, { data: payload.data });
	};

	const openModal = (name: string) => {
		warnIfUnknownModalKey(name);
		patchModalState(name, { open: true });
		modalStack.value = [name].concat(modalStack.value);
	};

	const openModalWithData = (payload: { name: string; data: Record<string, unknown> }) => {
		setModalData(payload);
		openModal(payload.name);
	};

	const closeModal = (name: string) => {
		patchModalState(name, { open: false });
		modalStack.value = modalStack.value.filter((openModalName) => name !== openModalName);
	};

	const closeAllModals = () => {
		for (const name of modalStack.value) {
			modalsById.value[name] = {
				...modalsById.value[name],
				open: false,
			};
		}
		modalStack.value = [];
	};

	return {
		modalStateById,
		modalStack,
		modalsById,
		isModalActiveById,
		activeModals,
		isAnyModalOpen,
		patchModalState,
		setModalData,
		openModal,
		openModalWithData,
		closeModal,
		closeAllModals,
	};
});
