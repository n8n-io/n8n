import { retryabilityFromError } from '@n8n/backend-network';
import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	ILoadOptionsFunctions,
	IPollFunctions,
	JsonObject,
	RequestPath,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError, requestUrl } from 'n8n-workflow';

import { capitalize } from '@utils/utilities';

import { getCurrentItemIndex, isAppOnlyCredential } from '../../GenericFunctions';

/**
 * Every context these helpers run in. One alias, so a new context is admitted
 * everywhere at once rather than drifting per export.
 */
export type SharePointContext = IExecuteFunctions | ILoadOptionsFunctions | IPollFunctions;

export const SERVICE_PRINCIPAL_AUTH = 'microsoftEntraServicePrincipalApi';

export const AGENT_ID_AUTH = 'microsoftEntraAgentIdApi';

export type SharePointCredentialType =
	| 'microsoftOAuth2Api'
	| typeof SERVICE_PRINCIPAL_AUTH
	| typeof AGENT_ID_AUTH;

export const DEFAULT_GRAPH_BASE_URL = 'https://graph.microsoft.com';

// Consulted on 403s so the error names the missing permission; each action adds
// its row. Invariant: every operation's permission is a superset of what its
// pickers need, so a picker 403 naming the selected operation's permission stays
// truthful; a picker wanting different copy catches httpCode '403' and rethrows
// (see getSites). Frozen so no import can mutate the contract.
export const REQUIRED_PERMISSIONS: Readonly<
	Record<string, { delegated: string; application: string }>
> = Object.freeze({
	'file:download': {
		delegated: 'Sites.Read.All',
		application: 'Sites.Read.All (or Sites.Selected granted for this site)',
	},
	'file:update': {
		delegated: 'Sites.ReadWrite.All',
		application: 'Sites.ReadWrite.All (or Sites.Selected granted with write access for this site)',
	},
	'file:upload': {
		delegated: 'Sites.ReadWrite.All',
		application: 'Sites.ReadWrite.All (or Sites.Selected granted with write access for this site)',
	},
	'item:update': {
		delegated: 'Sites.ReadWrite.All',
		application: 'Sites.ReadWrite.All (or Sites.Selected granted with write access for this site)',
	},
	'item:upsert': {
		delegated: 'Sites.ReadWrite.All',
		application: 'Sites.ReadWrite.All (or Sites.Selected granted with write access for this site)',
	},
	'list:get': {
		delegated: 'Sites.Read.All',
		application: 'Sites.Read.All (or Sites.Selected granted for this site)',
	},
	'list:getAll': {
		delegated: 'Sites.Read.All',
		application: 'Sites.Read.All (or Sites.Selected granted for this site)',
	},
	'item:create': {
		delegated: 'Sites.ReadWrite.All',
		application: 'Sites.ReadWrite.All (or Sites.Selected granted with write access for this site)',
	},
	'item:getAll': {
		delegated: 'Sites.Read.All',
		application: 'Sites.Read.All (or Sites.Selected granted for this site)',
	},
	'item:get': {
		delegated: 'Sites.Read.All (or Files.Read.All for document-library items)',
		application:
			'Sites.Read.All (or Sites.Selected granted for this site, or Files.Read.All for document-library items)',
	},
	'item:delete': {
		delegated: 'Sites.ReadWrite.All (or Files.ReadWrite.All for document-library items)',
		application:
			'Sites.ReadWrite.All (or Sites.Selected granted for this site, or Files.ReadWrite.All for document-library items)',
	},
});

export function getSharePointCredentialType(this: SharePointContext): SharePointCredentialType {
	try {
		// In load-options contexts the 2nd arg is the fallback, not an item index — keep the 2-arg form
		const selected = this.getNodeParameter('authentication', 0);
		if (selected === SERVICE_PRINCIPAL_AUTH || selected === AGENT_ID_AUTH) return selected;
		return 'microsoftOAuth2Api';
	} catch {
		return 'microsoftOAuth2Api';
	}
}

/** Best-effort lookup; load-options contexts may not expose resource/operation. */
function lookupRequiredPermissions(
	this: SharePointContext,
): { delegated: string; application: string } | undefined {
	try {
		const resource = this.getNodeParameter('resource', 0);
		const operation = this.getNodeParameter('operation', 0);
		if (typeof resource === 'string' && typeof operation === 'string') {
			return REQUIRED_PERMISSIONS[`${resource}:${operation}`];
		}
	} catch {
		// Load-options contexts may not expose this parameter
	}
	return undefined;
}

type GraphRequestError = {
	httpCode?: string | number | null;
	statusCode?: string | number | null;
	message?: string;
	code?: string;
	headers?: IDataObject;
	error?: { error?: GraphRequestError };
};

// Graph's not-found code varies by surface: SharePoint sends 'itemNotFound'
// (v1 keys off it), the sibling Excel-on-SharePoint node verified 'ItemNotFound'
// live, and 'NotFound' is the generic OData code. Match on code alone — the
// message text is not a stable contract.
const NOT_FOUND_CODES = ['NotFound', 'ItemNotFound', 'itemNotFound'];

// Fixed Microsoft wording with no tenant identifiers — safe to let through the
// app-only sanitizer, and operation catches key off it under both auth modes.
const SAFE_GRAPH_MESSAGES = [/list view threshold/i, /unique constraints/i];

/** Best-effort; load-options contexts may not expose the resource parameter. */
function nodeResourceName(this: SharePointContext): string | undefined {
	try {
		const resource = this.getNodeParameter('resource', 0);
		if (typeof resource === 'string' && resource !== '') {
			return capitalize(resource);
		}
	} catch {
		// Load-options contexts may not expose this parameter
	}
	return undefined;
}

// App-only error bodies can include internal identifiers — surface only a
// fixed message + status (which lives on `httpCode` as a string when wrapped)
function servicePrincipalApiError(
	this: SharePointContext,
	error: GraphRequestError,
	credentialType: string,
): NodeApiError {
	// The Agent ID credential that acts as the agent identity is app-only too.
	const isAgentId = credentialType === AGENT_ID_AUTH;
	const principal = isAgentId ? 'agent identity' : 'app registration';
	const rawCode = error.httpCode ?? error.statusCode;
	const httpCode: number | undefined =
		rawCode === undefined || rawCode === null ? undefined : Number(rawCode);
	const nodeResource = httpCode === 404 ? nodeResourceName.call(this) : undefined;

	let message: string;
	if (httpCode === 404 && nodeResource) {
		message = `${nodeResource} not found`;
	} else if (httpCode === 401) {
		message = isAgentId
			? 'The token of the agent identity was rejected. Check the application permissions of the agent identity.'
			: "The Service Principal token was rejected. Check the app registration's client secret and that admin consent is granted.";
	} else if (httpCode === 403) {
		const permissions = lookupRequiredPermissions.call(this);
		message = permissions
			? `The ${principal} is missing a consented application permission for this operation: ${permissions.application}. Grant it and admin consent, then retry.`
			: `The ${principal} is missing a consented application permission for this operation. Grant the required Microsoft Graph application permission and admin consent, then retry.`;
	} else {
		const graphMessage = error.error?.error?.message;
		message =
			typeof graphMessage === 'string' &&
			SAFE_GRAPH_MESSAGES.some((pattern) => pattern.test(graphMessage))
				? `Microsoft Graph rejected the request (HTTP ${httpCode ?? 'unknown'}): ${graphMessage}`
				: `Microsoft Graph rejected the request (HTTP ${httpCode ?? 'unknown'}). Check the operation's inputs and the ${principal}'s permissions.`;
	}

	const sanitizedError: JsonObject = { message };
	const errorOptions: IDataObject = { message };
	if (httpCode !== undefined && !Number.isNaN(httpCode)) {
		sanitizedError.httpStatusCode = httpCode;
		errorOptions.httpCode = `${httpCode}`;
	}
	// The original error is dropped above because app-only bodies can carry
	// internal identifiers. A retry delay is a number, so it is safe to keep,
	// and without it a caller can detect a 429 but not honour the wait.
	const { retryAfterMs } = retryabilityFromError(error);
	if (retryAfterMs !== undefined) {
		sanitizedError.headers = { 'retry-after': String(Math.ceil(retryAfterMs / 1000)) };
	}
	return new NodeApiError(this.getNode(), sanitizedError, errorOptions);
}

function delegatedApiError(this: SharePointContext, error: GraphRequestError): NodeApiError {
	// `requestWithAuthentication` (Agent ID) throws a NodeApiError. A second NodeApiError around
	// it gives back the first one, without the messages from below, so read its cause.
	if (error instanceof NodeApiError && error.cause) error = error.cause as GraphRequestError;
	const errorOptions: IDataObject = {};
	const statusCode = Number(error.statusCode ?? error.httpCode);
	if (statusCode === 403) {
		// Missing scope OR no access to the site; callers key off httpCode '403'
		const permissions = lookupRequiredPermissions.call(this);
		errorOptions.message = permissions
			? `Microsoft Graph refused this request. The credential may be missing the ${permissions.delegated} permission, or the signed-in account may not have access to this resource`
			: 'Microsoft Graph refused this request. The credential may be missing a required permission, or the signed-in account may not have access to this resource';
		errorOptions.description =
			"Check the credential's scopes (with admin consent if your tenant requires it) and that the signed-in account can access the site, then try again.";
		errorOptions.httpCode = '403';
	} else if (error.error?.error) {
		const httpCode = error.statusCode;
		// The Graph body that replaces the error has no headers. Keep the wait of a 429.
		const { retryAfterMs: ms } = retryabilityFromError(error);
		error = error.error.error;
		error.statusCode = httpCode;
		if (ms !== undefined) error.headers = { 'retry-after': `${Math.ceil(ms / 1000)}` };
		errorOptions.message = error.message;

		if (error.code && NOT_FOUND_CODES.includes(error.code)) {
			const nodeResource = nodeResourceName.call(this);
			if (nodeResource) {
				errorOptions.message = `${nodeResource} not found`;
			}
		}
	}
	return new NodeApiError(this.getNode(), error as JsonObject, errorOptions);
}

export async function microsoftApiRequest(
	this: SharePointContext,
	method: IHttpRequestMethods,
	resource: RequestPath,
	body: IDataObject | Buffer = {},
	qs: IDataObject = {},
	uri?: string,
	headers: IDataObject = {},
): Promise<IDataObject> {
	const credentialType = getSharePointCredentialType.call(this);
	const isServicePrincipal = credentialType === SERVICE_PRINCIPAL_AUTH;
	const credentials = await this.getCredentials(credentialType);
	const baseUrl = (
		typeof credentials.graphApiBaseUrl === 'string' && credentials.graphApiBaseUrl !== ''
			? credentials.graphApiBaseUrl
			: DEFAULT_GRAPH_BASE_URL
	).replace(/\/+$/, '');
	// An explicit `uri` (e.g. a next-page link from Graph) is used verbatim —
	// but it must stay on the credential's Graph host: the bearer token must
	// never travel to an unexpected origin. Graph's own @odata.nextLink is
	// always same-origin, so nothing legitimate is refused.
	if (uri && new URL(uri).origin !== new URL(baseUrl).origin) {
		throw new NodeOperationError(
			this.getNode(),
			'Refusing to send credentials to an unexpected host',
		);
	}
	// Deliberately the family's request stack (Teams/Excel/OneDrive use the
	// same deprecated helpers): the error mapping above is shape-coupled to
	// its wrapped errors — migrate together with the family, not solo.
	const options = {
		headers: {
			'Content-Type': 'application/json',
		},
		method,
		body,
		qs,
		json: true,
		...(uri ? { uri } : { uri: requestUrl`${baseUrl}${resource}` }),
	};
	try {
		if (Object.keys(headers).length !== 0) {
			options.headers = Object.assign({}, options.headers, headers);
		}
		// These credentials are not an oAuth2Api type, so they can't go through requestOAuth2
		if (isServicePrincipal || credentialType === AGENT_ID_AUTH) {
			// The item index lets core resolve a credential expression (the user token of
			// the Agent ID credential) for the item that the node works on.
			return await this.helpers.requestWithAuthentication.call(
				this,
				credentialType,
				options,
				undefined,
				getCurrentItemIndex(this),
			);
		}
		return await this.helpers.requestOAuth2.call(this, credentialType, options);
	} catch (error) {
		throw isAppOnlyCredential(credentialType, credentials)
			? servicePrincipalApiError.call(this, error, credentialType)
			: delegatedApiError.call(this, error);
	}
}

export async function microsoftApiRequestAllItems(
	this: SharePointContext,
	propertyName: string,
	method: IHttpRequestMethods,
	endpoint: RequestPath,
	body: IDataObject = {},
	qs: IDataObject = {},
	limit?: number,
	headers: IDataObject = {},
): Promise<IDataObject[]> {
	const returnData: IDataObject[] = [];
	let uri: string | undefined;

	do {
		// A next-page link is a complete address (already carries $select/$top/
		// $skiptoken) — qs only applies to the first, endpoint-built request.
		// Headers don't ride the link, so they are re-sent on every page.
		const responseData = await microsoftApiRequest.call(
			this,
			method,
			endpoint,
			body,
			uri ? {} : qs,
			uri,
			headers,
		);
		returnData.push.apply(
			returnData,
			(responseData[propertyName] as IDataObject[] | undefined) ?? [],
		);
		uri = responseData['@odata.nextLink'] as string | undefined;
	} while (uri !== undefined && (limit === undefined || returnData.length < limit));

	// Math.max guards a negative limit (only reachable via an expression — the
	// UI's minValue:1 blocks it): slice(0, -5) means "drop the last 5", not
	// "return none", which would otherwise silently hand back the wrong window.
	return limit === undefined ? returnData : returnData.slice(0, Math.max(0, limit));
}
