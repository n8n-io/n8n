import { sleep } from '@n8n/utils/sleep';
import {
	NodeApiError,
	NodeOperationError,
	decodePathValue,
	requestPath,
	type IDataObject,
	type IExecuteFunctions,
	type IHttpRequestOptions,
	type JsonObject,
	type RequestPath,
	type WithRequestTarget,
} from 'n8n-workflow';

import { API_CLIENT_CREDENTIAL, BASIC_AUTH_CREDENTIAL } from './authentication';
import { redactSecrets } from './errors';
import { resolvePlatform, type PlatformFields } from './hosts';
import { extractXmlErrorMessage, parseQualysXml, pluck } from './xml';

export { findNextBatchUrl, pluck } from './xml';

/** The node fails instead of waiting longer than this for the rate limit. */
const MAX_RATE_LIMIT_WAIT_MS = 90_000;

export type QualysApiResponse = {
	statusCode: number;
	headers: IDataObject;
	body: IDataObject;
};

/** The username and password credential has no host field, so its platform comes from the node. */
async function getPlatformFields(
	this: IExecuteFunctions,
	credentialType: string,
	itemIndex: number,
): Promise<PlatformFields> {
	if (credentialType === API_CLIENT_CREDENTIAL) {
		return await this.getCredentials<PlatformFields>(credentialType);
	}

	return {
		pod: this.getNodeParameter('pod', itemIndex, 'us1') as string,
		platformUrl: this.getNodeParameter('platformUrl', itemIndex, '') as string,
	};
}

/** Decode each segment first, so that an encoded segment is not encoded twice. */
function toRequestPath(path: string): RequestPath {
	return path
		.split('/')
		.slice(1)
		.reduce(
			(result, segment) =>
				segment ? requestPath`${result}/${decodePathValue(segment)}` : requestPath`${result}/`,
			requestPath``,
		);
}

type RequestTarget = { baseURL: string; url: RequestPath; qs: IDataObject };

/**
 * An absolute endpoint is a paging link from the response body. Follow it only
 * to the configured host, because each request carries the credential.
 */
function resolveTarget(endpoint: string, platform: string): RequestTarget {
	const target = new URL(endpoint, platform);
	const { origin } = new URL(platform);

	if (target.origin !== origin) {
		throw new Error(
			`Refusing to follow a paging link to ${target.origin}: it does not match the configured Qualys host ${origin}.`,
		);
	}

	return {
		baseURL: origin,
		url: toRequestPath(target.pathname),
		qs: Object.fromEntries(target.searchParams),
	};
}

/** `httpRequestWithAuthentication` keeps the HTTP response on the cause of its error. */
function getFailedResponse(error: unknown) {
	const response =
		error instanceof Error ? pluck({ cause: error.cause }, 'cause.response') : undefined;
	const status = pluck(response, 'status');

	return typeof status === 'number'
		? {
				status,
				body: String(pluck(response, 'data') ?? ''),
				waitMs: Number(pluck(response, 'headers.x-ratelimit-towait-sec') ?? 0) * 1000,
			}
		: undefined;
}

const HINTS: Record<number, string> = {
	401: 'Authentication was rejected; check the credential and that SSO is disabled for the account.',
	403: 'Check that the module is enabled for the subscription and that "App API Enabled" is set on the role of the user.',
	409: 'The API rate limit for this subscription is exhausted.',
	429: 'The API rate limit for this subscription is exhausted.',
};

function toNodeApiError(this: IExecuteFunctions, error: unknown, itemIndex: number): NodeApiError {
	const response = getFailedResponse(error);

	if (!response) {
		// No response from the API: a network failure or a rejected token request.
		const apiError = new NodeApiError(this.getNode(), error as JsonObject);
		apiError.context.itemIndex = itemIndex;
		return apiError;
	}

	const { status, body } = response;
	const reason = redactSecrets(
		extractXmlErrorMessage(body) ??
			(body.trim() || `Qualys API request failed with HTTP ${status}`),
	);
	const hint = HINTS[status];

	return new NodeApiError(
		this.getNode(),
		{ message: reason, body: redactSecrets(body) },
		{
			httpCode: String(status),
			message: hint ? `${reason.replace(/\.$/, '')}. ${hint}` : reason,
			itemIndex,
		},
	);
}

export async function qualysApiRequest(
	this: IExecuteFunctions,
	endpoint: string,
	qs: IDataObject | undefined,
	itemIndex: number,
): Promise<QualysApiResponse> {
	const credentialType =
		this.getNodeParameter('authentication', itemIndex, 'apiClient') === 'basicAuth'
			? BASIC_AUTH_CREDENTIAL
			: API_CLIENT_CREDENTIAL;
	const platformFields = await getPlatformFields.call(this, credentialType, itemIndex);

	let target: RequestTarget;
	try {
		target = resolveTarget(endpoint, resolvePlatform(platformFields));
	} catch (error) {
		throw new NodeOperationError(this.getNode(), error as Error, {
			itemIndex,
			description: 'Check the platform and base URLs on the Qualys credential or node.',
		});
	}

	const send = async (url: RequestPath): Promise<QualysApiResponse> => {
		const options: WithRequestTarget<IHttpRequestOptions> = {
			method: 'GET',
			baseURL: target.baseURL,
			url,
			qs: { ...target.qs, ...qs },
			headers: { Accept: 'application/xml' },
			json: false,
			returnFullResponse: true,
		};
		// On a 401, n8n gets a new token and sends the request again.
		const response = await this.helpers.httpRequestWithAuthentication.call(
			this,
			credentialType,
			options,
		);

		return { ...response, body: await parseQualysXml(String(response.body ?? '')) };
	};

	try {
		return await send(target.url);
	} catch (error) {
		const failed = getFailedResponse(error);
		const isRateLimited = failed?.status === 409 || failed?.status === 429;

		if (!isRateLimited || !(failed.waitMs > 0 && failed.waitMs <= MAX_RATE_LIMIT_WAIT_MS)) {
			throw toNodeApiError.call(this, error, itemIndex);
		}

		await sleep(failed.waitMs);
	}

	try {
		return await send(target.url);
	} catch (error) {
		throw toNodeApiError.call(this, error, itemIndex);
	}
}
