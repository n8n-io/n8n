import { sleep } from '@n8n/utils/sleep';
import {
	MAX_RETRY_ATTEMPTS,
	INITIAL_RETRY_DELAY,
	MAX_RETRY_DELAY,
	RETRY_STATUS_CODES,
} from '../constants';
import { normalizeHttpError } from './HttpStatus';
/**
 * Retry configuration options
 */
export interface IRetryOptions {
	maxAttempts?: number;
	initialDelay?: number;
	maxDelay?: number;
	backoffFactor?: number;
	retryableStatusCodes?: number[];
	retryNetworkErrors?: boolean;
}

/**
 * Calculate exponential backoff delay with jitter
 */
function calculateDelay(
	attempt: number,
	initialDelay: number,
	maxDelay: number,
	backoffFactor: number,
): number {
	// Exponential backoff: delay = initialDelay * backoffFactor^attempt
	const exponentialDelay = initialDelay * Math.pow(backoffFactor, attempt);

	// Add jitter (random 0-20% variation) to avoid thundering herd
	const jitter = exponentialDelay * 0.2 * Math.random();

	// Cap at maxDelay
	return Math.min(exponentialDelay + jitter, maxDelay);
}

/**
 * Retry handler class with configurable exponential backoff
 */
export class RetryHandler {
	private options: Required<IRetryOptions>;

	constructor(options: IRetryOptions = {}) {
		this.options = {
			maxAttempts: options.maxAttempts ?? MAX_RETRY_ATTEMPTS,
			initialDelay: options.initialDelay ?? INITIAL_RETRY_DELAY,
			maxDelay: options.maxDelay ?? MAX_RETRY_DELAY,
			backoffFactor: options.backoffFactor ?? 2,
			retryableStatusCodes: options.retryableStatusCodes ?? RETRY_STATUS_CODES,
			retryNetworkErrors: options.retryNetworkErrors ?? true,
		};
	}

	/**
	 * Execute function with retry logic
	 */
	async execute<T>(fn: () => Promise<T>): Promise<T> {
		let lastError: unknown;

		for (let attempt = 0; attempt < this.options.maxAttempts; attempt++) {
			try {
				return await fn();
			} catch (error) {
				lastError = error;

				if (!this.isRetryable(error)) {
					throw error;
				}

				if (attempt >= this.options.maxAttempts - 1) {
					throw error;
				}

				const delay = this.calculateDelay(attempt);
				await sleep(delay);
			}
		}

		throw lastError;
	}

	/**
	 * Calculate exponential backoff delay
	 */
	private calculateDelay(attempt: number): number {
		return calculateDelay(
			attempt,
			this.options.initialDelay,
			this.options.maxDelay,
			this.options.backoffFactor,
		);
	}

	/**
	 * Check if error is retryable
	 */
	private isRetryable(error: unknown): boolean {
		const failure = normalizeHttpError(error);
		if (failure.statusCode !== undefined) {
			return this.options.retryableStatusCodes.includes(failure.statusCode);
		}
		// EAI_AGAIN is a temporary DNS lookup failure, as transient as ENOTFOUND
		const networkErrors = ['ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN'];
		return (
			this.options.retryNetworkErrors &&
			failure.networkCode !== undefined &&
			networkErrors.includes(failure.networkCode)
		);
	}
}
