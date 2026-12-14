import { PROMOTIONS_OPEN_REVIEWS_HOLD_PROJECT_CODE } from '@n8n/api-types';

import { ConflictError } from '@n8n/errors';

export class PromotionOpenReviewsHoldProjectError extends ConflictError {
	constructor(environmentName: string, projectName: string) {
		super(
			`${projectName} has open promotion reviews in ${environmentName}. Close them, then try again.`,
			undefined,
			{ code: PROMOTIONS_OPEN_REVIEWS_HOLD_PROJECT_CODE },
		);
	}
}
