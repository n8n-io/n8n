/**
 * Gateway credits as a backup for the user's own credential.
 *
 * A credential slot with `__aiGatewayFallback: true` opts in. When a request with the own
 * credential fails with status 401, 402 or 403, or with an error that shows that no credits are
 * left (see `NO_CREDITS_ERRORS`), the same request goes again to the Gateway, with Gateway
 * credits. Other 429 errors are rate limits, so the retries of the node and of the SDK stay in
 * control. A 403 error for a model that the key cannot use stays too (see `isModelAccessError`).
 * Only the failed request goes again. The node does not run again, so no item runs twice.
 *
 * After one request goes to the Gateway, the next requests of the same node run go to the
 * Gateway directly. Thus a job that started on the Gateway (for example a queue job that the
 * node polls) stays on one account.
 *
 * The Gateway token goes only to a Gateway URL. A request goes again only when its URL starts
 * with a URL of the own credential, which then changes to the Gateway URL.
 *
 * Experiment cleanup (171_gateway_credits_adoption_nudges): the CLI gives Gateway credits to a
 * backup request only on instances in the variant. See `CredentialsHelper.getDecrypted`.
 */

import { UserError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import type {
	GatewayCreditsBackupFailureReason,
	ICredentialDataDecryptedObject,
	IHttpRequestOptions,
	INode,
	IRequestOptions,
	IWorkflowExecuteAdditionalData,
	Logger,
	NodeExecutionHint,
	RequestHelperFunctions,
} from 'n8n-workflow';
import { hasPolicyRefusalMarker } from 'n8n-workflow';

import { requestUrl } from './model-usage-capture';
import { hasSingleUseBody } from './oauth';
import { toHttpRequestOptions, toLegacyRequestOptions } from './request-target';

/** Status codes that show that the own credential cannot serve the request. */
const BACKUP_STATUS_CODES = new Set([401, 402, 403]);

/** Anthropic has no specific error type for no credits left, only the message. */
const isAnthropicNoCredits = (error: Record<string, unknown>) =>
	typeof error.message === 'string' && /credit balance is too low/i.test(error.message);

/** Google sends an invalid key as a bad request, with the reason in the error details. */
const isGoogleInvalidKey = (error: Record<string, unknown>) =>
	Array.isArray(error.details) &&
	error.details.some((detail) => isRecord(detail) && detail.reason === 'API_KEY_INVALID');

/**
 * Errors that show that the own credential cannot serve the request (no credits left or an
 * invalid key), by status code. Other errors with these status codes are rate limits (429) or
 * bad requests (400).
 */
const NO_CREDITS_ERRORS: ReadonlyMap<number, (error: Record<string, unknown>) => boolean> = new Map(
	[
		// OpenAI
		[429, (error) => [error.code, error.type].includes('insufficient_quota')],
		[400, (error) => isAnthropicNoCredits(error) || isGoogleInvalidKey(error)],
	],
);

/**
 * OpenAI also sends status 403 when the key works, but its project cannot use the model. This
 * can be a limit that the user's organization set, so the backup must not go around it.
 */
const isModelAccessError = (error: Record<string, unknown>) => error.code === 'model_not_found';

/** Headers that name the user's own provider account. The Gateway uses another account. */
const OWN_ACCOUNT_HEADERS = new Set(['openai-organization', 'openai-project']);

/** A shorter value is not a secret, and replacing it could change other parts of a header. */
const MIN_SECRET_LENGTH = 8;

type FetchFunction = (input: never, init?: never) => Promise<Response>;
type AnyFetch = (input: unknown, init?: RequestInit) => Promise<Response>;

/** What the backup needs from the context of the node. */
export interface GatewayCreditsBackupContext {
	node: INode;
	additionalData: IWorkflowExecuteAdditionalData;
	logger: Logger;
	/** The decrypted own credential of the slot. */
	getOwnCredentials(credentialsType: string): Promise<ICredentialDataDecryptedObject>;
	/**
	 * Gateway credits for the slot. The CLI checks the experiment variant, that the own
	 * credential uses the default URL, and that the own credential is still allowed.
	 */
	getGatewayCredentials(credentialsType: string): Promise<ICredentialDataDecryptedObject>;
	/** Tells the editor that the node used Gateway credits. */
	markUsed(): void;
	/** Tells the editor why the backup did not help, so that the user sees more than the own error. */
	markFailed(reason: GatewayCreditsBackupFailureReason): void;
}

/** The CLI refuses Gateway credits for the slot. */
export class GatewayCreditsBackupRefusedError extends UserError {
	constructor(
		message: string,
		/** Not set when the instance does not have the backup. Then the user gets no message. */
		readonly reason?: GatewayCreditsBackupFailureReason,
	) {
		super(message);
	}
}

/** How a request changes to go to the Gateway. */
export interface GatewayRoute {
	credentials: ICredentialDataDecryptedObject;
	/** Pairs of an own base URL and the Gateway URL that replaces it. */
	urls: Array<[string, string]>;
	/** Pairs of an own secret (for example the API key) and the Gateway token that replaces it. */
	secrets: Array<[string, string]>;
}

/** Whether the credential slot has the Gateway credits backup turned on. */
export function hasGatewayCreditsBackup(node: INode, credentialsType: string): boolean {
	const slot = node.credentials?.[credentialsType];
	return slot?.__aiGatewayFallback === true && !slot.__aiGatewayManaged && !!slot.id;
}

export function buildGatewayCreditsBackupHint(nodeName: string): NodeExecutionHint {
	return {
		message: `The credential of "${nodeName}" failed, so this run used Gateway credits as a backup. Check the credential to run on your own key again.`,
		type: 'warning',
		location: 'outputPane',
	};
}

const isUrl = (value: string) => /^https?:\/\//i.test(value.trim());
const trimUrl = (value: string) => value.trim().replace(/\/+$/, '');

/**
 * The Gateway credential has only the fields that the Gateway needs: its URLs and its token.
 * Each URL field replaces the same field of the own credential, and the token replaces the
 * own secret in the same field.
 */
export function buildGatewayRoute(
	own: ICredentialDataDecryptedObject,
	gateway: ICredentialDataDecryptedObject,
): GatewayRoute {
	const urls: GatewayRoute['urls'] = [];
	const secrets: GatewayRoute['secrets'] = [];
	for (const [field, value] of Object.entries(gateway)) {
		const ownValue = own[field];
		if (typeof value !== 'string' || typeof ownValue !== 'string' || ownValue === value) continue;
		if (isUrl(value)) {
			if (isUrl(ownValue)) urls.push([trimUrl(ownValue), trimUrl(value)]);
		} else if (ownValue.trim().length >= MIN_SECRET_LENGTH) {
			secrets.push([ownValue, value]);
			// Headers drop the spaces around a value, so also match the key without them.
			if (ownValue.trim() !== ownValue) secrets.push([ownValue.trim(), value]);
		}
	}
	return { credentials: gateway, urls, secrets };
}

const startsWithBase = (url: string, base: string) =>
	url === base || url.startsWith(`${base}/`) || url.startsWith(`${base}?`);

/** The URL with the own base URL replaced by the Gateway URL, or undefined if it has no own base URL. */
export function toGatewayUrl(url: string, route: GatewayRoute): string | undefined {
	for (const [own, gateway] of route.urls) {
		if (startsWithBase(url, own)) return `${gateway}${url.slice(own.length)}`;
	}
	return undefined;
}

const goesToGateway = (url: string, route: GatewayRoute) =>
	route.urls.some(([, gateway]) => startsWithBase(url, gateway));

const replaceSecrets = (value: string, route: GatewayRoute) =>
	route.secrets.reduce((result, [own, gateway]) => result.split(own).join(gateway), value);

function getStatusCode(error: unknown): number | undefined {
	let current = error;
	for (let depth = 0; depth < 3 && isRecord(current); depth++) {
		const response = isRecord(current.response) ? current.response : undefined;
		for (const value of [current.httpCode, current.statusCode, current.status, response?.status]) {
			const code = typeof value === 'string' ? Number.parseInt(value, 10) : value;
			if (typeof code === 'number' && Number.isInteger(code)) return code;
		}
		current = current.cause;
	}
	return undefined;
}

function parseJson(value: string): unknown {
	try {
		return JSON.parse(value);
	} catch {
		return undefined;
	}
}

/** Whether an error or a response body, or an error in them, matches. */
function hasMatchingError(
	value: unknown,
	matches: (error: Record<string, unknown>) => boolean,
	depth = 0,
): boolean {
	if (depth > 5) return false;
	if (typeof value === 'string') {
		return (
			value.trimStart().startsWith('{') && hasMatchingError(parseJson(value), matches, depth + 1)
		);
	}
	if (!isRecord(value)) return false;
	if (matches(value)) return true;
	return ['cause', 'error', 'response', 'data', 'body'].some((key) =>
		hasMatchingError(value[key], matches, depth + 1),
	);
}

function isBackupStatus(status: number | undefined, details: () => unknown): boolean {
	if (status === undefined) return false;
	if (status === 403 && hasMatchingError(details(), isModelAccessError)) return false;
	if (BACKUP_STATUS_CODES.has(status)) return true;
	const isNoCreditsError = NO_CREDITS_ERRORS.get(status);
	return !!isNoCreditsError && hasMatchingError(details(), isNoCreditsError);
}

/** Whether the error shows that the own credential cannot serve the request. */
export function isBackupError(error: unknown): boolean {
	if (hasPolicyRefusalMarker(error)) return false;
	return isBackupStatus(getStatusCode(error), () => error);
}

/** Whether the fetch response shows that the own credential cannot serve the request. */
async function isBackupResponse(response: Response): Promise<boolean> {
	const needsBody = response.status === 403 || NO_CREDITS_ERRORS.has(response.status);
	if (!needsBody) return BACKUP_STATUS_CODES.has(response.status);
	const body = await response
		.clone()
		.text()
		.catch(() => undefined);
	return isBackupStatus(response.status, () => body);
}

const isGatewayError = (error: Record<string, unknown>) =>
	typeof error.type === 'string' && error.type.startsWith('ai_gateway_');

/**
 * Why the Gateway did not serve the request. The Gateway also passes on errors of the provider,
 * so a status code other than 402 has a specific reason only for an error of the Gateway itself.
 */
function getGatewayFailureReason(
	status: number | undefined,
	details: unknown,
): GatewayCreditsBackupFailureReason {
	if (status === 402) return 'noCredits';
	if (hasMatchingError(details, isGatewayError)) {
		if (status === 403) return 'planLimit';
		if (status === 400) return 'unsupportedRequest';
	}
	return 'requestFailed';
}

/**
 * A copy of the request options from before the request is sent. The authentication of the own
 * request adds its headers in place, and these must not go to the Gateway.
 */
function snapshot<T extends { headers?: unknown; qs?: unknown }>(options: T): T {
	return {
		...options,
		...(isRecord(options.headers) && { headers: { ...options.headers } }),
		...(isRecord(options.qs) && { qs: { ...options.qs } }),
	};
}

/** A copy of a record of headers or query values, with the own secrets replaced by the Gateway token. */
function copyValues<T>(values: T, route: GatewayRoute): T {
	if (!isRecord(values)) return values;
	return Object.fromEntries(
		Object.entries(values).map(([key, value]) => [
			key,
			typeof value === 'string' ? replaceSecrets(value, route) : value,
		]),
	) as T;
}

/** The request options with the own base URL replaced by the Gateway URL, or undefined. */
function toGatewayHttpRequest(
	options: IHttpRequestOptions,
	route: GatewayRoute,
): IHttpRequestOptions | undefined {
	const { url, baseURL } = options;
	// Copies, because the authentication of the request changes the headers in place.
	const next = {
		...options,
		headers: copyValues(options.headers, route),
		qs: copyValues(options.qs, route),
	};
	if (baseURL) next.baseURL = toGatewayUrl(baseURL, route) ?? baseURL;
	if (url) next.url = toGatewayUrl(url, route) ?? url;
	return goesToGateway(requestUrl(next.url, next.baseURL), route) ? next : undefined;
}

// oxlint-disable-next-line typescript/no-deprecated -- The legacy helper stays for existing nodes.
function toGatewayLegacyRequest(options: IRequestOptions, route: GatewayRoute) {
	// Copies, because the authentication of the request changes the headers in place.
	const next = {
		...options,
		headers: copyValues(options.headers, route),
		qs: copyValues(options.qs, route),
	};
	for (const key of ['baseURL', 'uri', 'url'] as const) {
		const value = next[key];
		if (typeof value === 'string' && value) next[key] = toGatewayUrl(value, route) ?? value;
	}
	// The HTTP layer sends to `url` before `uri` (`resolveLegacyRequestTarget`), so check the same field.
	const target = requestUrl(next.url ?? next.uri, next.baseURL);
	return goesToGateway(target, route) ? next : undefined;
}

function hasResendableBody(body: unknown): boolean {
	return !isRecord(body) || !('getReader' in body || 'pipe' in body);
}

/** The fetch request with the Gateway URL and the Gateway token, or undefined. */
function toGatewayFetch(
	input: unknown,
	init: RequestInit | undefined,
	route: GatewayRoute,
): [string, RequestInit] | undefined {
	if (typeof input !== 'string' && !(input instanceof URL)) return undefined;
	if (!hasResendableBody(init?.body)) return undefined;
	const url = toGatewayUrl(replaceSecrets(input.toString(), route), route);
	if (!url) return undefined;

	const headers: Record<string, string> = {};
	new Headers(init?.headers).forEach((value, name) => {
		if (OWN_ACCOUNT_HEADERS.has(name)) return;
		headers[name] = replaceSecrets(value, route);
	});
	// The SDK put the own key in the request. When it was not replaced by the Gateway token,
	// the request must not go to the Gateway.
	const hasGatewayToken = route.secrets.some(
		([, token]) =>
			url.includes(token) || Object.values(headers).some((value) => value.includes(token)),
	);
	if (!hasGatewayToken) return undefined;
	return [url, { ...init, headers }];
}

/** The backup state of one node run. */
class GatewayCreditsBackup {
	/** The route to the Gateway, or why there is none, by credential type. */
	private readonly routes = new Map<
		string,
		Promise<{ route?: GatewayRoute; reason?: GatewayCreditsBackupFailureReason }>
	>();

	/** Credential types whose requests go to the Gateway directly. */
	private readonly switched = new Set<string>();

	constructor(private readonly context: GatewayCreditsBackupContext) {}

	applies(credentialsType: string): boolean {
		if (!hasGatewayCreditsBackup(this.context.node, credentialsType)) return false;
		const parentTypes =
			this.context.additionalData.credentialsHelper.getParentTypes(credentialsType);
		// OAuth requests sign with a token, so they do not use the URL and key of the credential.
		return !['oAuth1Api', 'oAuth2Api'].some(
			(type) => type === credentialsType || parentTypes.includes(type),
		);
	}

	isSwitched(credentialsType: string) {
		return this.switched.has(credentialsType);
	}

	async getRoute(credentialsType: string): Promise<GatewayRoute | undefined> {
		let resolved = this.routes.get(credentialsType);
		if (!resolved) {
			resolved = this.resolveRoute(credentialsType);
			this.routes.set(credentialsType, resolved);
		}
		const { route, reason } = await resolved;
		// For each request, because each run of a sub-node shows its own reason.
		if (reason) this.context.markFailed(reason);
		return route;
	}

	private async resolveRoute(
		credentialsType: string,
	): Promise<{ route?: GatewayRoute; reason?: GatewayCreditsBackupFailureReason }> {
		try {
			const [own, gateway] = await Promise.all([
				this.context.getOwnCredentials(credentialsType),
				this.context.getGatewayCredentials(credentialsType),
			]);
			return { route: buildGatewayRoute(own, gateway) };
		} catch (error) {
			// For example outside the experiment variant, or for a custom URL. The own error stays.
			this.log('Gateway credits are not available, so the own error stays', credentialsType, {
				reason: error instanceof Error ? error.message : String(error),
			});
			return {
				reason: error instanceof GatewayCreditsBackupRefusedError ? error.reason : 'requestFailed',
			};
		}
	}

	log(message: string, credentialsType: string, details: Record<string, unknown> = {}) {
		this.context.logger.debug(`Gateway credits backup: ${message}`, {
			node: this.context.node.name,
			credentialsType,
			...details,
		});
	}

	switchToGateway(credentialsType: string) {
		if (this.switched.has(credentialsType)) return;
		this.switched.add(credentialsType);
		this.context.markUsed();
	}

	/**
	 * After the switch the user sees the error of the Gateway. A temporary error explains itself,
	 * and a retry can still succeed, so only a reason that stays goes to the editor.
	 */
	private markFailedAfterSwitch(status: number | undefined, details: unknown) {
		const reason = getGatewayFailureReason(status, details);
		if (reason !== 'requestFailed') this.context.markFailed(reason);
	}

	/**
	 * Sends a request with the own credential. When it fails with a backup error, sends it again
	 * to the Gateway. When that fails too, throws the error of the own credential.
	 *
	 * `toGateway` returns undefined when the request cannot go to the Gateway.
	 */
	async send<T>(
		credentialsType: string,
		resendable: boolean,
		sendOwn: () => Promise<T>,
		toGateway: (route: GatewayRoute) => (() => Promise<T>) | undefined,
	): Promise<T> {
		if (this.isSwitched(credentialsType)) {
			const route = await this.getRoute(credentialsType);
			const sendToGateway = route && toGateway(route);
			if (sendToGateway) {
				try {
					return await sendToGateway();
				} catch (gatewayError) {
					this.markFailedAfterSwitch(getStatusCode(gatewayError), gatewayError);
					throw gatewayError;
				}
			}
		}

		try {
			return await sendOwn();
		} catch (error) {
			// Also after the switch: a request that started before the switch can fail after it.
			const backupError = isBackupError(error);
			this.log('the own request failed', credentialsType, {
				status: getStatusCode(error),
				backupError,
				resendable,
			});
			if (!backupError) throw error;
			// First the route, because the CLI knows if the instance and the credential have the backup.
			const route = await this.getRoute(credentialsType);
			if (!route) throw error;
			const sendToGateway = resendable ? toGateway(route) : undefined;
			if (!sendToGateway) {
				this.log('the request cannot go to the Gateway', credentialsType);
				this.context.markFailed('unsupportedRequest');
				throw error;
			}
			try {
				const result = await sendToGateway();
				this.switchToGateway(credentialsType);
				return result;
			} catch (gatewayError) {
				this.log('the Gateway request failed, so the own error stays', credentialsType, {
					status: getStatusCode(gatewayError),
				});
				this.context.markFailed(getGatewayFailureReason(getStatusCode(gatewayError), gatewayError));
				throw error;
			}
		}
	}

	wrapFetch<T extends FetchFunction>(credentialsType: string, fetchFn: T): T {
		if (!this.applies(credentialsType)) return fetchFn;

		const send = fetchFn as unknown as AnyFetch;
		const backupFetch: AnyFetch = async (input, init) => {
			if (this.isSwitched(credentialsType)) {
				const route = await this.getRoute(credentialsType);
				const request = route && toGatewayFetch(input, init, route);
				if (request) {
					const response = await send(...request);
					if (!response.ok) {
						const body = await response
							.clone()
							.text()
							.catch(() => undefined);
						this.markFailedAfterSwitch(response.status, body);
					}
					return response;
				}
			}

			const response = await send(input, init);
			if (response.ok) return response;
			const backupError = await isBackupResponse(response);
			this.log('the own request failed', credentialsType, {
				status: response.status,
				backupError,
			});
			if (!backupError) return response;
			const route = await this.getRoute(credentialsType);
			if (!route) return response;
			const request = toGatewayFetch(input, init, route);
			if (!request) {
				this.log('the request cannot go to the Gateway', credentialsType);
				this.context.markFailed('unsupportedRequest');
				return response;
			}

			try {
				const backup = await send(...request);
				if (!backup.ok) {
					this.log('the Gateway request failed, so the own error stays', credentialsType, {
						status: backup.status,
					});
					const body = await backup.text().catch(() => undefined);
					this.context.markFailed(getGatewayFailureReason(backup.status, body));
					return response;
				}
				await response.body?.cancel();
				this.switchToGateway(credentialsType);
				return backup;
			} catch (gatewayError) {
				this.log('the Gateway request failed, so the own error stays', credentialsType, {
					reason: gatewayError instanceof Error ? gatewayError.message : String(gatewayError),
				});
				this.context.markFailed('requestFailed');
				return response;
			}
		};
		return backupFetch as unknown as T;
	}
}

/**
 * Adds the Gateway credits backup to the request helpers of a node run. The factory calls it
 * only when the node has a credential slot with the backup turned on.
 */
export function addGatewayCreditsBackup(
	helpers: RequestHelperFunctions,
	context: GatewayCreditsBackupContext,
): RequestHelperFunctions {
	const backup = new GatewayCreditsBackup(context);
	const {
		httpRequestWithAuthentication,
		// oxlint-disable-next-line typescript/no-deprecated -- The legacy helper stays for existing nodes.
		requestWithAuthentication,
	} = helpers;

	const credentialsFor = (credentialsType: string, route: GatewayRoute) => {
		const slot = context.node.credentials?.[credentialsType];
		return {
			credentialsDecrypted: {
				id: slot?.id ?? '',
				name: slot?.name ?? '',
				type: credentialsType,
				data: { ...route.credentials },
			},
		};
	};

	return {
		...helpers,
		async httpRequestWithAuthentication(
			this,
			credentialsType,
			requestOptions,
			additionalCredentialOptions,
		) {
			const send = async (
				options = requestOptions,
				credentialOptions = additionalCredentialOptions,
			) =>
				await httpRequestWithAuthentication.call(this, credentialsType, options, credentialOptions);
			if (!backup.applies(credentialsType) || additionalCredentialOptions?.credentialsDecrypted) {
				return await send();
			}

			const options = snapshot(toHttpRequestOptions(requestOptions));
			return await backup.send(
				credentialsType,
				!hasSingleUseBody(options),
				async () => await send(),
				(route) => {
					const toGateway = toGatewayHttpRequest(options, route);
					if (!toGateway) return undefined;
					const credentialOptions = {
						...additionalCredentialOptions,
						...credentialsFor(credentialsType, route),
					};
					return async () => await send(toGateway, credentialOptions);
				},
			);
		},
		// oxlint-disable-next-line typescript/no-deprecated -- The legacy helper stays for existing nodes.
		async requestWithAuthentication(
			this,
			credentialsType,
			requestOptions,
			additionalCredentialOptions,
			itemIndex,
		) {
			const send = async (
				options = requestOptions,
				credentialOptions = additionalCredentialOptions,
			) =>
				// oxlint-disable-next-line typescript/no-deprecated
				await requestWithAuthentication.call(
					this,
					credentialsType,
					options,
					credentialOptions,
					itemIndex,
				);
			if (!backup.applies(credentialsType) || additionalCredentialOptions?.credentialsDecrypted) {
				return await send();
			}

			const options = snapshot(toLegacyRequestOptions(requestOptions));
			return await backup.send(
				credentialsType,
				!hasSingleUseBody(options),
				async () => await send(),
				(route) => {
					const toGateway = toGatewayLegacyRequest(options, route);
					if (!toGateway) return undefined;
					const credentialOptions = {
						...additionalCredentialOptions,
						...credentialsFor(credentialsType, route),
					};
					return async () => await send(toGateway, credentialOptions);
				},
			);
		},
		withGatewayCreditsBackup: (credentialsType, fetchFn) =>
			backup.wrapFetch(credentialsType, fetchFn),
	};
}
