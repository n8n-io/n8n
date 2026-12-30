import {
	ImportBlockedErrorDto,
	isWorkflowPublishBlockedDetails,
	PROMOTIONS_PROJECT_HAS_OPEN_REVIEWS_CODE,
	PROMOTIONS_WORKFLOWS_MOVED_CROSS_PROJECT_CODE,
	promotionNotCompletedMetaSchema,
} from '@n8n/api-types';

import { RestErrorKind, type RestErrorDescriptor } from './rest-error-classifier';

const GENERIC_PUBLIC_MESSAGE = 'Internal server error';
const packageImportFailureSchema = ImportBlockedErrorDto.schema.pick({
	preferences: true,
	skills: true,
	counts: true,
});

export type InternalRestErrorBody = {
	code: number;
	message: string;
	hint?: string;
	stacktrace?: string;
	meta?: Record<string, unknown>;
};

export function serializePublicApiError(descriptor: RestErrorDescriptor): {
	status: number;
	body: { message: string };
} {
	switch (descriptor.kind) {
		case RestErrorKind.responseError: {
			const body: { message: string } & Record<string, unknown> = {
				message: descriptor.message,
			};
			// Blocking-issue errors (package import) expose the structured list so
			// clients can see every blocker; the rest of `meta` stays internal.
			if (descriptor.meta?.issues !== undefined) {
				body.issues = descriptor.meta.issues;
			}
			const partial = packageImportFailureSchema.safeParse(descriptor.meta);
			if (partial.success) Object.assign(body, partial.data);
			// Same reasoning for policy violations: the caller is the one who has to fix
			// them, so the whole list travels with the response rather than the message alone.
			if (descriptor.meta?.violations !== undefined) {
				body.violations = descriptor.meta.violations;
			}
			// Same reasoning for a blocked push: the caller needs to see every conflicting
			// file to decide whether to force the push, not just the message.
			if (descriptor.meta?.conflicts !== undefined) {
				body.conflicts = descriptor.meta.conflicts;
			}
			const workflowPublishBlockedDetails = {
				reason: descriptor.meta?.reason,
				workflowReviewRequestId: descriptor.meta?.workflowReviewRequestId,
				versionId: descriptor.meta?.versionId,
			};
			if (
				descriptor.meta &&
				descriptor.meta.code === PROMOTIONS_WORKFLOWS_MOVED_CROSS_PROJECT_CODE &&
				Array.isArray(descriptor.meta.workflowIds)
			) {
				body.meta = {
					code: PROMOTIONS_WORKFLOWS_MOVED_CROSS_PROJECT_CODE,
					workflowIds: descriptor.meta.workflowIds,
				};
			}
			if (descriptor.meta?.code === PROMOTIONS_PROJECT_HAS_OPEN_REVIEWS_CODE) {
				body.meta = { code: PROMOTIONS_PROJECT_HAS_OPEN_REVIEWS_CODE };
			}
			// A Promote or an Apply that stopped tells the caller why, and what to send to continue.
			const notCompleted = promotionNotCompletedMetaSchema.safeParse(descriptor.meta);
			if (notCompleted.success) body.meta = notCompleted.data;
			return {
				status: descriptor.status,
				body: {
					...body,
					...(isWorkflowPublishBlockedDetails(workflowPublishBlockedDetails) &&
						workflowPublishBlockedDetails),
				},
			};
		}
		case RestErrorKind.userError:
			return {
				status: 400,
				body: { message: descriptor.message },
			};
		case RestErrorKind.unexpectedError:
		case RestErrorKind.serverError:
			return {
				status: 500,
				body: { message: GENERIC_PUBLIC_MESSAGE },
			};
	}
}

export function serializeInternalRestError(descriptor: RestErrorDescriptor): {
	status: number;
	body: InternalRestErrorBody;
} {
	switch (descriptor.kind) {
		case RestErrorKind.responseError: {
			const body: InternalRestErrorBody = {
				code: descriptor.code,
				message: descriptor.message,
			};
			if (descriptor.hint) {
				body.hint = descriptor.hint;
			}
			if (descriptor.meta) {
				body.meta = descriptor.meta;
			}
			return { status: descriptor.status, body };
		}
		case RestErrorKind.userError:
			return {
				status: 400,
				body: { code: 0, message: descriptor.message },
			};
		case RestErrorKind.unexpectedError:
		case RestErrorKind.serverError:
			return {
				status: 500,
				body: { code: 0, message: descriptor.message },
			};
	}
}
