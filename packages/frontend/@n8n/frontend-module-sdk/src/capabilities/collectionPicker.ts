import { declareCapability } from '../declareCapability';
import type { CollectionPicker } from '../types/capability';

/**
 * The collection picker of the agent builder, for a target that is not an agent. The picker
 * creates collections and links to the collection settings, and these live in the shell.
 *
 * Provided by the shell in `capabilities.manifest.ts`.
 */
export const collectionPicker = declareCapability<CollectionPicker>('collection-picker');
