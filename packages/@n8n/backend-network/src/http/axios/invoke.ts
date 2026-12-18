import type { AxiosRequestConfig } from 'axios';
import axios from 'axios';
import type { Readable } from 'node:stream';

import { destroyRequestBody, digestAuthAxiosConfig, getRequestBodyStreams } from './utils';
import { HttpResponseSizeLimitError } from '../response-size-limit.error';

export async function invokeAxios(axiosConfig: AxiosRequestConfig, authSendImmediately?: boolean) {
	const body: unknown = axiosConfig.data;
	const bodyStreams = getRequestBodyStreams(body);
	try {
		const response = await invokeWithChallengeAuth(axiosConfig, authSendImmediately);
		destroyRequestBodyOnClose(body, bodyStreams, response.request);
		return response;
	} catch (error) {
		// Axios does not destroy a stream body when the request fails.
		destroyRequestBody(body, bodyStreams);
		throw error;
	}
}

/**
 * A server can answer before it reads the whole body, then close the connection. Axios does not
 * destroy a stream body when the request closes before the body ends, so the stream stays open.
 * A request that closed cannot read the body any more, so it is safe to destroy the body then.
 * A stream that has ended is already closed, so this does nothing for a body that was sent.
 */
function destroyRequestBodyOnClose(body: unknown, bodyStreams: Readable[], request: unknown) {
	if (!isClosableRequest(request)) return;
	if (request.destroyed || request.closed) {
		destroyRequestBody(body, bodyStreams);
	} else {
		request.once('close', () => destroyRequestBody(body, bodyStreams));
	}
}

function isClosableRequest(request: unknown): request is ClosableRequest {
	return (
		typeof request === 'object' &&
		request !== null &&
		'once' in request &&
		typeof request.once === 'function'
	);
}

type ClosableRequest = {
	destroyed?: boolean;
	closed?: boolean;
	once: (event: 'close', listener: () => void) => unknown;
};

async function invokeWithChallengeAuth(
	axiosConfig: AxiosRequestConfig,
	authSendImmediately?: boolean,
) {
	// For challenge-response schemes (sendImmediately === false, e.g. Digest), the first
	// request must go out unauthenticated so the server issues its challenge. Withhold the
	// credentials here and keep a copy to answer the challenge with.
	const challengeAuth = authSendImmediately === false ? axiosConfig.auth : undefined;
	if (challengeAuth) {
		delete axiosConfig.auth;
	}
	try {
		return await requestWithResponseLimit(axiosConfig);
	} catch (error) {
		if (authSendImmediately !== false || !(error instanceof axios.AxiosError)) {
			throw error;
		}
		// for digest-auth
		const { response } = error;
		const wwwAuthenticate: unknown = response?.headers['www-authenticate'];
		if (
			response?.status !== 401 ||
			typeof wwwAuthenticate !== 'string' ||
			!wwwAuthenticate.includes('nonce')
		) {
			throw error;
		}
		axiosConfig = digestAuthAxiosConfig(axiosConfig, response, challengeAuth);
		return await requestWithResponseLimit(axiosConfig);
	}
}

async function requestWithResponseLimit(config: AxiosRequestConfig) {
	try {
		return await axios(config);
	} catch (error) {
		const limit = config.maxContentLength;
		// Axios uses the same code for size limits and other response errors.
		if (
			error instanceof axios.AxiosError &&
			typeof limit === 'number' &&
			Number.isFinite(limit) &&
			error.code === axios.AxiosError.ERR_BAD_RESPONSE &&
			error.message === `maxContentLength size of ${limit} exceeded`
		) {
			throw new HttpResponseSizeLimitError(limit);
		}
		throw error;
	}
}
