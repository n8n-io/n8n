import { declareCapability } from '../declareCapability';
import type { CreateSampleSubworkflow } from '../types/capability';

/**
 * Creates a new unpublished workflow from the sample sub-workflow template in a project.
 * The template and workflows store live in the shell, which a module cannot import.
 *
 * Provided by the shell in `capabilities.manifest.ts`.
 */
export const createSampleSubworkflow = declareCapability<CreateSampleSubworkflow>(
	'create-sample-subworkflow',
);
