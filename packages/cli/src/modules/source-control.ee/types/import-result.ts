import type { ContentImportPolicyResult, WorkflowPublishBlockedDetails } from '@n8n/api-types';
import type { TagEntity, WorkflowTagMapping } from '@n8n/db';

import type { TimeSavedSummary } from '@/workflows/time-saved-summary';

export interface WorkflowImportResult {
	id: string;
	name: string;
	publishingError?: string;
	publishingErrorDetails?: WorkflowPublishBlockedDetails;
	/**
	 * Present when the content-import policy blocked this workflow, which means it was not
	 * imported. `checkErrors` stays empty: a check that cannot answer fails the whole pull, so
	 * it never lands on a single workflow's report.
	 */
	contentImportPolicy?: ContentImportPolicyResult;
	/** Present when the workflow was imported. */
	timeSaved?: TimeSavedSummary;
}

export interface CredentialImportResult {
	id: string;
	name: string;
	type: string;
	/**
	 * Present when the content-import policy blocked this credential, which means it was not
	 * imported. `checkErrors` stays empty: a check that cannot answer fails the whole pull, so
	 * it never lands on a single credential's report.
	 */
	contentImportPolicy?: ContentImportPolicyResult;
}

export interface ImportResult {
	workflows: WorkflowImportResult[];
	credentials: CredentialImportResult[];
	variables: { imported: string[] };
	tags: { tags: TagEntity[]; mappings: WorkflowTagMapping[] };
	removedFiles?: string[];
}
