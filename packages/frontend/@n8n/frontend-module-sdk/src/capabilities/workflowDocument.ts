import { declareCapability } from '../declareCapability';
import type { UseWorkflowDocument } from '../types/capability';

/**
 * Gives a module a narrow view of the workflow document of the shell, which a module cannot
 * reach. The `parameter-input-list` slot edits the active node of that document. Add a method
 * to `WorkflowDocument` only when a module needs it.
 *
 * Call during component setup. Provided by the shell in `capabilities.manifest.ts`.
 */
export const workflowDocument = declareCapability<UseWorkflowDocument>('workflow-document');
