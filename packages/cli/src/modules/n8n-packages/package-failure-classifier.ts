import {
	BadRequestError,
	ConflictError,
	ForbiddenError,
	NotFoundError,
	UnprocessableRequestError,
	UserError,
} from '@n8n/errors';

import { SkillImportFailedError } from './engine/import-blocked.error';
import {
	PackageEntityAccessDeniedError,
	PackageEntityNotFoundError,
	PackageExportBlockedError,
	PackageWorkflowInvalidError,
} from './entities/package-export.errors';
import type { PackageFailureReason } from './n8n-packages.types';
import { PreferenceImportError } from './engine/preference-import.error';

/**
 * Classifies a thrown error into the `reason` reported on the
 * `n8n.audit.n8n-package.<op>.failed` audit event.
 */
export function classifyPackageFailure(error: unknown): PackageFailureReason {
	if (error instanceof PreferenceImportError) return classifyPackageFailure(error.cause);
	if (error instanceof SkillImportFailedError) return classifyPackageFailure(error.cause);
	if (error instanceof PackageEntityAccessDeniedError) return 'access-denied';
	if (error instanceof PackageEntityNotFoundError) return 'entity-not-found';
	if (error instanceof PackageExportBlockedError) return 'blocked';
	if (error instanceof PackageWorkflowInvalidError) return 'validation';
	if (error instanceof ForbiddenError) return 'access-denied';
	if (error instanceof NotFoundError) return 'entity-not-found';
	if (error instanceof ConflictError || error instanceof UnprocessableRequestError) {
		return 'blocked';
	}
	if (error instanceof BadRequestError) return 'validation';
	if (error instanceof UserError) return 'entity-not-found'; // e.g. folder not found in target project
	return 'validation';
}
