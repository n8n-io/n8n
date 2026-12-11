import { modalRegistry } from '@n8n/frontend-module-sdk';
import {
	setModalDefinitionRegistry,
	setShellModalCatalogue,
} from '@n8n/stores/registries/modalDefinitions';

import { SHELL_MODAL_INITIAL_STATE } from '@/app/stores/defaults/modals';

/**
 * Tell `useModalsStore` in `@n8n/stores` which modals exist. That package cannot
 * import the shell or the module SDK, so the shell binds its own catalogue and
 * the SDK's `modalRegistry` here. Without this binding, every modal key reads as
 * closed.
 *
 * Calling it again binds the same objects, so it is safe.
 */
export const registerShellModalDefinitions = () => {
	setShellModalCatalogue(SHELL_MODAL_INITIAL_STATE);
	setModalDefinitionRegistry(modalRegistry);
};
