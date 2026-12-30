import {
	PROMOTIONS_NOT_COMPLETED_CODE,
	type AppliedResult,
	type ApplyPackageResultDto,
	type PromotedResult,
	type PromotePackageResultDto,
	type PromotionNotCompletedMeta,
} from '@n8n/api-types';
import { ConflictError, UnprocessableRequestError } from '@n8n/errors';

const notCompletedMeta = (
	result: PromotionNotCompletedMeta['result'],
): PromotionNotCompletedMeta => ({ code: PROMOTIONS_NOT_COMPLETED_CODE, result });

/** Returns the result of a completed Promote. Throws when the Promote pushed nothing. */
export function toPromotedResult(result: PromotePackageResultDto): PromotedResult {
	switch (result.status) {
		case 'promoted':
			return result;
		case 'preview-changed':
			throw new ConflictError(
				'Nothing was promoted, because the content changed after the reviewed preview. Review the changes again.',
				undefined,
				notCompletedMeta(result),
			);
		case 'missing-dependencies':
			throw new UnprocessableRequestError(
				'Nothing was promoted, because dependencies are missing. Send confirmMissingDependencies to promote without them.',
				undefined,
				notCompletedMeta(result),
			);
	}
}

/** Returns the result of a completed Apply. Throws when the Apply imported nothing. */
export function toAppliedResult(result: ApplyPackageResultDto): AppliedResult {
	switch (result.status) {
		case 'applied':
			return result;
		case 'source-changed':
			throw new ConflictError(
				'Nothing was applied, because the source branch changed after the review. Review the changes again.',
				undefined,
				notCompletedMeta(result),
			);
		case 'preview-changed':
			throw new ConflictError(
				'Nothing was applied, because this instance changed after the reviewed preview. Review the changes again.',
				undefined,
				notCompletedMeta(result),
			);
		case 'blocked':
			throw new UnprocessableRequestError(
				'Nothing was applied, because the check found blockers. Resolve or confirm them, then continue the Apply.',
				undefined,
				notCompletedMeta(result),
			);
	}
}
