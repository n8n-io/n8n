import type { AiPreference } from '@n8n/db';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '@n8n/errors';

export type SharedPreferenceChange = {
	id: string;
	scope: 'project' | 'instance' | 'user';
	projectId?: string;
	/** Personal imports belong to the destination caller. */
	userId?: string;
	/** Omit content only for an explicitly selected removal. */
	content?: string;
};

export type SharedPreferencePlan = {
	items: Array<
		SharedPreferenceChange & {
			action: 'create' | 'update' | 'delete' | 'skip';
			previous: AiPreference | null;
		}
	>;
	issues: SharedPreferenceIssue[];
	newProjectIds: string[];
};

export type SharedPreferenceIssue = {
	kind: 'conflict' | 'forbidden' | 'invalid';
	preferenceId?: string;
	message: string;
};

export function toSharedPreferenceIssue(error: unknown): SharedPreferenceIssue {
	if (error instanceof ConflictError) return { kind: 'conflict', message: error.message };
	if (error instanceof ForbiddenError || error instanceof NotFoundError)
		return { kind: 'forbidden', message: error.message };
	if (error instanceof BadRequestError) return { kind: 'invalid', message: error.message };
	throw error;
}

export type SharedPreferenceOutcome =
	| {
			id: string;
			scope: 'project';
			projectId: string;
			status: 'created' | 'updated' | 'deleted' | 'skipped';
	  }
	| {
			id: string;
			scope: 'instance' | 'user';
			status: 'created' | 'updated' | 'deleted' | 'skipped';
	  };

/** Earlier writes remain saved when a later item fails, as with workflow imports. */
export class SharedPreferenceApplyError extends Error {
	constructor(
		cause: unknown,
		readonly completed: SharedPreferenceOutcome[],
		readonly preferenceId: string,
	) {
		super('Preference import stopped. Earlier changes remain saved.', { cause });
	}
}
