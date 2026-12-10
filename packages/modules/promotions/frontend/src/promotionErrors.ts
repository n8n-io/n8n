import { PROMOTIONS_OPEN_REVIEWS_HOLD_PROJECT_CODE } from '@n8n/api-types';
import { ResponseError } from '@n8n/rest-api-client';

/**
 * Another operation held the environment's lock, so the server ran nothing. The same request
 * can succeed when that operation finishes.
 */
export const isLockedError = (error: unknown): error is ResponseError =>
	error instanceof ResponseError && error.httpStatusCode === 423;

/** The change preview answers 404 when the project has no environment for the direction. */
export const isPreviewNotConfigured = (error: unknown): boolean =>
	error instanceof ResponseError && error.httpStatusCode === 404;

/** Open reviews in n8n hold the project of a link, an unlink, or an environment removal. */
export const isOpenReviewsError = (error: unknown): error is ResponseError =>
	error instanceof ResponseError && error.meta?.code === PROMOTIONS_OPEN_REVIEWS_HOLD_PROJECT_CODE;
