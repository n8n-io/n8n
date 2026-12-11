import { shallowRef } from 'vue';

import type { ModalState } from '../types/modal';

/**
 * The calls the modal store makes on the registry of module-owned modals.
 * `modalRegistry` from `@n8n/frontend-module-sdk` has this shape, so the shell
 * binds it as it is.
 *
 * Method syntax keeps the parameters bivariant.
 */
export interface ModalDefinitionRegistry {
	getAll(): ReadonlyMap<string, { initialState?: ModalState }>;
	has(key: string): boolean;
	isAdHocKey(key: string): boolean;
}

/**
 * Where `useModalsStore` reads modal definitions from.
 *
 * This package cannot import the shell or the module SDK, so the shell binds its
 * catalogue and the SDK's `modalRegistry` here at boot. Both slots are reactive:
 * a store created before the binding still sees it.
 *
 * With nothing bound, every key reads as closed and no key is known. A test or a
 * boot path that binds nothing still works.
 */
const EMPTY_CATALOGUE: Readonly<Record<string, ModalState>> = Object.freeze({});

const EMPTY_REGISTRY: ModalDefinitionRegistry = {
	getAll: () => new Map(),
	has: () => false,
	isAdHocKey: () => false,
};

const shellCatalogue = shallowRef(EMPTY_CATALOGUE);
const definitionRegistry = shallowRef(EMPTY_REGISTRY);

/** The shell's own modal definitions: the key and the state it starts in. */
export function setShellModalCatalogue(catalogue: Readonly<Record<string, ModalState>>): void {
	shellCatalogue.value = catalogue;
}

export function getShellModalCatalogue(): Readonly<Record<string, ModalState>> {
	return shellCatalogue.value;
}

/** The registry that module-owned modals register into. */
export function setModalDefinitionRegistry(registry: ModalDefinitionRegistry): void {
	definitionRegistry.value = registry;
}

export function getModalDefinitionRegistry(): ModalDefinitionRegistry {
	return definitionRegistry.value;
}

/** Test isolation only. */
export function clearModalDefinitions(): void {
	shellCatalogue.value = EMPTY_CATALOGUE;
	definitionRegistry.value = EMPTY_REGISTRY;
}
