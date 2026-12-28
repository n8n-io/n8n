import { declareCapability } from '../declareCapability';
import type { KnowledgeFileViewer } from '../types/capability';

/**
 * The knowledge file viewer of the agent builder, for a file that a module owns. Agent files and
 * collection files open in the same viewer.
 *
 * Provided by the shell in `capabilities.manifest.ts`.
 */
export const knowledgeFileViewer = declareCapability<KnowledgeFileViewer>('knowledge-file-viewer');
