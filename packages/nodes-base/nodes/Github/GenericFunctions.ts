import type {
	IExecuteFunctions,
	IHookFunctions,
	IDataObject,
	ILoadOptionsFunctions,
	JsonObject,
	IHttpRequestMethods,
	IRequestOptions,
	RequestPath,
	WithRequestTarget,
} from 'n8n-workflow';
import { deepCopy, NodeApiError, NodeOperationError, requestPath, requestUrl } from 'n8n-workflow';

import { pullRequestCache } from './pull-request-cache';

const PULL_REQUEST_ENDPOINT_REGEX = /^\/repos\/[^/]+\/[^/]+\/pulls(?:\/\d+)?$/;

async function fetchPullRequestWithCache(
	this: IHookFunctions | IExecuteFunctions | ILoadOptionsFunctions,
	credentialType: string,
	credentialId: string,
	options: WithRequestTarget<IRequestOptions, 'uri'>,
	resolveWithFullResponse: boolean,
): Promise<unknown> {
	const key = JSON.stringify([
		credentialType,
		credentialId,
		options.uri.value,
		options.qs,
		options.headers,
	]);
	const cached = pullRequestCache.get(key);
	if (cached) {
		options.headers = { ...options.headers, 'If-None-Match': cached.etag };
	}
	options.resolveWithFullResponse = true;
	options.acceptedStatusCodes = cached ? [304] : undefined;

	const response: {
		statusCode: number;
		headers: IDataObject;
		body: IDataObject | IDataObject[];
	} = await this.helpers.requestWithAuthentication.call(this, credentialType, options);

	if (response.statusCode === 304 && cached) {
		// Prefer live 304 headers (e.g. updated Link pagination headers) and fall back to cached ones.
		const liveHeaders = response.headers
			? Object.fromEntries(
					Object.entries(response.headers).filter(([, value]) => value !== undefined),
				)
			: {};
		const nextEtag =
			typeof liveHeaders.etag === 'string' && liveHeaders.etag.length > 0
				? liveHeaders.etag
				: cached.etag;
		const mergedHeaders: IDataObject = {
			...cached.headers,
			...liveHeaders,
			etag: nextEtag,
		};

		if (Object.keys(liveHeaders).length > 0) {
			pullRequestCache.updateMetadata(key, cached, nextEtag, mergedHeaders);
		}

		if (!resolveWithFullResponse) {
			return deepCopy(cached.body);
		}

		return deepCopy({
			statusCode: 200,
			headers: mergedHeaders,
			body: cached.body,
		});
	}

	if (
		response.statusCode === 200 &&
		typeof response.headers?.etag === 'string' &&
		response.headers.etag.length > 0
	) {
		pullRequestCache.set(key, {
			etag: response.headers.etag,
			headers: response.headers,
			body: response.body,
		});
	} else {
		pullRequestCache.delete(key);
	}

	return resolveWithFullResponse ? response : response.body;
}

/**
 * Make an API request to Github
 *
 */
export async function githubApiRequest(
	this: IHookFunctions | IExecuteFunctions | ILoadOptionsFunctions,
	method: IHttpRequestMethods,
	endpoint: RequestPath,
	body: object,
	query?: IDataObject,
	option: Pick<IRequestOptions, 'headers' | 'json' | 'resolveWithFullResponse'> = {},
): Promise<any> {
	try {
		const authenticationMethod = this.getNodeParameter(
			'authentication',
			0,
			'accessToken',
		) as string;
		let credentialType = '';

		if (authenticationMethod === 'accessToken') {
			credentialType = 'githubApi';
		} else if (authenticationMethod === 'githubAppApi') {
			credentialType = 'githubAppApi';
		} else {
			credentialType = 'githubOAuth2Api';
		}

		const credentials = await this.getCredentials(credentialType);
		const baseUrl = credentials.server || 'https://api.github.com';
		const options: WithRequestTarget<IRequestOptions, 'uri'> = {
			method,
			body,
			qs: query,
			uri: requestUrl`${baseUrl}${endpoint}`,
			json: true,
		};

		if (Object.keys(option).length !== 0) {
			Object.assign(options, option);
		}

		const isPrRequest =
			method === 'GET' &&
			options.json !== false &&
			PULL_REQUEST_ENDPOINT_REGEX.test(String(endpoint));
		const credentialId = isPrRequest ? this.getNode().credentials?.[credentialType]?.id : undefined;

		if (!credentialId) {
			return await this.helpers.requestWithAuthentication.call(this, credentialType, options);
		}

		return await fetchPullRequestWithCache.call(
			this,
			credentialType,
			credentialId,
			options,
			Boolean(option.resolveWithFullResponse),
		);
	} catch (error) {
		throw new NodeApiError(this.getNode(), error as JsonObject);
	}
}

/**
 * Returns the SHA of the given file
 *
 * @param {(IHookFunctions | IExecuteFunctions)} this
 */
export async function getFileSha(
	this: IHookFunctions | IExecuteFunctions,
	owner: string,
	repository: string,
	filePath: string,
	branch?: string,
): Promise<any> {
	const query: IDataObject = {};
	if (branch !== undefined) {
		query.ref = branch;
	}

	const getEndpoint = filePath
		.split('/')
		.filter(Boolean)
		.reduce(
			(path, segment) => requestPath`${path}/${segment}`,
			requestPath`/repos/${owner}/${repository}/contents`,
		);
	const responseData = await githubApiRequest.call(this, 'GET', getEndpoint, {}, query);

	if (responseData.sha === undefined) {
		throw new NodeOperationError(this.getNode(), 'Could not get the SHA of the file.');
	}
	return responseData.sha;
}

export async function githubApiRequestAllItems(
	this: IHookFunctions | IExecuteFunctions,
	method: IHttpRequestMethods,
	endpoint: RequestPath,

	body: any = {},
	query: IDataObject = {},
): Promise<any> {
	const returnData: IDataObject[] = [];

	let responseData;

	query.per_page = 100;
	query.page = 1;

	do {
		responseData = await githubApiRequest.call(this, method, endpoint, body as IDataObject, query, {
			resolveWithFullResponse: true,
		});
		query.page++;
		returnData.push.apply(returnData, responseData.body as IDataObject[]);
	} while (responseData.headers.link?.includes('next'));
	return returnData;
}

export function isBase64(content: string) {
	const base64regex = /^([0-9a-zA-Z+/]{4})*(([0-9a-zA-Z+/]{2}==)|([0-9a-zA-Z+/]{3}=))?$/;
	return base64regex.test(content);
}

export function validateJSON(json: string | undefined): any {
	let result;
	try {
		result = JSON.parse(json!);
	} catch (exception) {
		result = undefined;
	}
	return result;
}

/**
 * Validates a secret name against GitHub's naming rules, so an invalid name fails
 * before the public key lookup and encryption rather than as an opaque API error.
 * https://docs.github.com/en/actions/reference/workflows-and-actions/variables
 *
 * @param secretName - The secret name to validate
 * @returns An error message, or undefined when the name is valid
 */
export function validateSecretName(secretName: string): string | undefined {
	if (!secretName) {
		return 'Secret name is required.';
	}

	if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(secretName)) {
		return `Secret name "${secretName}" is invalid. Names may only contain alphanumeric characters and underscores, and must not start with a number.`;
	}

	if (/^GITHUB_/i.test(secretName)) {
		return `Secret name "${secretName}" is invalid. Names must not start with the "GITHUB_" prefix.`;
	}

	return undefined;
}

/**
 * Encrypts a secret value using the repository's public key
 * GitHub requires secrets to be encrypted using libsodium sealed box
 *
 * @param secretValue - The plaintext secret value to encrypt
 * @param publicKey - The base64-encoded public key from the repository
 * @returns The base64-encoded encrypted secret
 */
export async function encryptSecret(secretValue: string, publicKey: string): Promise<string> {
	// js-nacl is an Emscripten build with a large per-instance heap, so it is only
	// pulled in on this path rather than by every node that imports this module.
	const { default: nacl_factory } = await import('js-nacl');

	// `instantiate` resolves to the same instance it passes to the callback, so awaiting it
	// surfaces initialisation failures as a rejection instead of never invoking the callback.
	// The callback is still required: js-nacl throws if it is not a function.
	const nacl = await nacl_factory.instantiate(() => {});

	const secretBytes = nacl.encode_utf8(secretValue);
	const keyBytes = new Uint8Array(Buffer.from(publicKey, 'base64'));
	const encryptedBytes = nacl.crypto_box_seal(secretBytes, keyBytes);

	return Buffer.from(encryptedBytes).toString('base64');
}

/**
 * Fetches the repository's public key for encrypting secrets
 *
 * @param owner - Repository owner
 * @param repository - Repository name
 * @returns Object containing the key_id and key (public key)
 */
export async function getRepositoryPublicKey(
	this: IHookFunctions | IExecuteFunctions,
	owner: string,
	repository: string,
): Promise<{ key_id: string; key: string }> {
	const endpoint = requestPath`/repos/${owner}/${repository}/actions/secrets/public-key`;
	const responseData = await githubApiRequest.call(this, 'GET', endpoint, {});

	if (!responseData.key_id || !responseData.key) {
		throw new NodeOperationError(this.getNode(), 'Could not retrieve repository public key.');
	}

	return {
		key_id: responseData.key_id,
		key: responseData.key,
	};
}
