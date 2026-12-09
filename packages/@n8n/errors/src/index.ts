// Keep this export for community nodes that still import ApplicationError.
export * from './application.error';
export { BaseError, type BaseErrorOptions } from './base.error';
export { IsolateError } from './isolate.error';
export { OperationalError, type OperationalErrorOptions } from './operational.error';
export { AuthError } from './response-errors/auth.error';
export { BadRequestError } from './response-errors/bad-request.error';
export { ConflictError } from './response-errors/conflict.error';
export { ContentTooLargeError } from './response-errors/content-too-large.error';
export { ForbiddenError } from './response-errors/forbidden.error';
export { InternalServerError } from './response-errors/internal-server.error';
export { LockedError } from './response-errors/locked.error';
export { NotFoundError } from './response-errors/not-found.error';
export { NotImplementedError } from './response-errors/not-implemented.error';
export { PaymentRequiredError } from './response-errors/payment-required.error';
export { ResponseError } from './response-errors/response.error';
export { ScopeForbiddenError } from './response-errors/scope-forbidden.error';
export { ServiceUnavailableError } from './response-errors/service-unavailable.error';
export { TooManyRequestsError } from './response-errors/too-many-requests.error';
export { UnauthenticatedError } from './response-errors/unauthenticated.error';
export { UnprocessableRequestError } from './response-errors/unprocessable.error';
export { UnsupportedMediaTypeError } from './response-errors/unsupported-media-type.error';
export { UnexpectedError, type UnexpectedErrorOptions } from './unexpected.error';
export { UserError, type UserErrorOptions } from './user.error';
export {
	WrappedExecutionError,
	isWrappableError,
	type WrappableError,
} from './wrapped-execution.error';
export type * from './types';
