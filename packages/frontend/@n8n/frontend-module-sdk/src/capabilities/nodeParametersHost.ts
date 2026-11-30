import { declareCapability } from '../declareCapability';
import type { UseNodeParametersHost } from '../types/capability';

/**
 * Gives a module the node that the `parameter-input-list` slot edits. The node lives in the
 * workflow document and the NDV store of the shell, which a module cannot reach.
 *
 * Call during component setup. Provided by the shell in `capabilities.manifest.ts`.
 */
export const nodeParametersHost = declareCapability<UseNodeParametersHost>('node-parameters-host');
