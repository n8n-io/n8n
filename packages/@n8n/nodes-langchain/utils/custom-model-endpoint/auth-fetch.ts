import { createRefreshingAuthFetch, proxyFetch } from '@n8n/ai-utilities';
import { UnexpectedError } from '@n8n/errors';
import {
	assertUrlAllowed,
	getCredentialAllowedDomains,
	type ICredentialDataDecryptedObject,
	type IExecuteFunctions,
	type ILoadOptionsFunctions,
	type ISupplyDataFunctions,
	type NodeEgressFilter,
} from 'n8n-workflow';

import { withoutHostEnvHeaders } from '../host-env-guard';
import { wrapCustomModelEndpointErrorFetch } from './error-handling';
import { asSent, buildRequestHeaders, credentialSecrets } from './headers';
import type { AccessTokenSource } from './oauth2';
import { createClientCredentialsTokenSource } from './oauth2';
import type { EndpointCredential } from './types';

/**
 * Every hop has to go out through this, the token request included. `validateUrl`
 * only resolves the name; the dispatcher is what pins that answer for the
 * connection that follows, so a name that answers twice cannot land elsewhere.
 */
export function createEndpointBaseFetch(
	egressFilter: NodeEgressFilter,
	timeout?: number,
): typeof fetch {
	return async (input, init) =>
		await proxyFetch({
			input,
			init,
			egressFilter,
			...(timeout !== undefined && {
				timeoutOptions: { headersTimeout: timeout, bodyTimeout: timeout },
			}),
		});
}

export type CustomModelEndpointFetchContext =
	| IExecuteFunctions
	| ISupplyDataFunctions
	| ILoadOptionsFunctions;

// The AI library signs every request `Authorization: Bearer <key>` before the transport sees it
function withoutInheritedAuthorization(
	input: RequestInfo | URL,
	init: RequestInit | undefined,
): { input: RequestInfo | URL; init: RequestInit | undefined } {
	const source = init?.headers ?? (input instanceof Request ? input.headers : undefined);
	if (source === undefined) return { input, init };

	const headers = new Headers(source);
	if (!headers.has('authorization')) return { input, init };

	headers.delete('authorization');
	return { input, init: { ...init, headers } };
}

function allowedUrlAssertion(
	ctx: CustomModelEndpointFetchContext,
	credential: ICredentialDataDecryptedObject,
	endpoint: EndpointCredential,
	egressFilter: NodeEgressFilter,
) {
	const node = ctx.getNode();
	const allowedDomains = getCredentialAllowedDomains({
		node,
		credentialData: credential,
		credentialOwnedSurface: true,
		nodeEndpointUrl: endpoint.baseUrl,
	});

	return async (hopUrl: string) => {
		assertUrlAllowed({ url: hopUrl, allowedDomains, node });
		const result = await egressFilter.validateUrl(hopUrl);
		if (!result.ok) throw result.error;
	};
}

/**
 * The token lives in the source, so a caller that builds a transport for each item has to
 * hold one of these across them or it signs in again for every item. The login server is a
 * host of its own, so the user has to allow it too.
 */
export function createCustomModelEndpointTokenSource(
	ctx: CustomModelEndpointFetchContext,
	credential: ICredentialDataDecryptedObject,
	options: {
		endpoint: EndpointCredential;
		egressFilter: NodeEgressFilter;
		/**
		 * Defaults to a transport of its own, for a source shared by several of them. The
		 * token request carries its own deadline, so that one takes no timeout.
		 */
		baseFetch?: typeof fetch;
	},
): AccessTokenSource | undefined {
	const { endpoint, egressFilter } = options;
	if (endpoint.login.type !== 'oauth2') return undefined;

	return createClientCredentialsTokenSource(
		endpoint.login,
		createRefreshingAuthFetch({
			// The login request carries no host header either
			baseFetch: withoutHostEnvHeaders(options.baseFetch ?? createEndpointBaseFetch(egressFilter)),
			assertAllowedUrl: allowedUrlAssertion(ctx, credential, endpoint, egressFilter),
		}),
	);
}

/**
 * The half that needs no node: it signs each request from the credential, and filters the
 * credential out of what the gateway answers. A host other than a node calls it directly.
 */
export function createEndpointAuthFetch(options: {
	endpoint: EndpointCredential;
	baseFetch: typeof fetch;
	/** Sent on every request, under the credential's own headers. */
	requestHeaders?: Record<string, string>;
	/** Values to filter out of the answer, besides those of the credential. */
	secrets?: string[];
	/** Required for an OAuth2 login. The caller owns the token and the checks of the token request. */
	tokenSource?: AccessTokenSource;
	assertAllowedUrl?: (url: string) => void | Promise<void>;
}): typeof fetch {
	const {
		endpoint,
		baseFetch,
		requestHeaders = {},
		secrets = [],
		tokenSource,
		assertAllowedUrl,
	} = options;
	if (endpoint.login.type === 'oauth2' && !tokenSource) {
		throw new UnexpectedError('An OAuth2 login needs a token source');
	}

	const resolveHeaders = async () =>
		buildRequestHeaders({
			endpoint,
			requestHeaders,
			bearerToken: await tokenSource?.getToken(),
		});

	const authFetch = createRefreshingAuthFetch({
		baseFetch: wrapCustomModelEndpointErrorFetch(baseFetch, [
			...credentialSecrets(endpoint),
			...secrets,
		]),
		resolveHeaders,
		...(tokenSource && {
			// The retry is a whole request again, so it needs the gateway headers too
			refreshHeaders: async () => {
				tokenSource.forgetToken();
				return await resolveHeaders();
			},
		}),
		assertAllowedUrl,
	});

	// Outside the refreshing fetch, so the host's headers are dropped from the request before
	// the credential's own are merged in, and a redirect hop that leaves the origin (which
	// merges none) is never handed a credential header.
	return withoutHostEnvHeaders(async (input, init) => {
		const stripped = withoutInheritedAuthorization(input, init);
		return await authFetch(stripped.input, stripped.init);
	});
}

export function createCustomModelEndpointAuthFetch(
	ctx: CustomModelEndpointFetchContext,
	credential: ICredentialDataDecryptedObject,
	options: {
		endpoint: EndpointCredential;
		egressFilter: NodeEgressFilter;
		baseFetch: typeof fetch;
		/**
		 * n8n's own context headers carry the workflow name and the execution id. They are
		 * not secrets, and filtering them would cut the names out of any error that uses them.
		 */
		contextHeaders?: Record<string, string>;
		/** The headers the user typed on the node, any of which can hold a key. */
		userHeaders?: Record<string, string>;
		/** Pass one in to sign in once across transports. See the factory above. */
		tokenSource?: AccessTokenSource;
	},
): typeof fetch {
	const { endpoint, egressFilter, baseFetch, contextHeaders = {}, userHeaders = {} } = options;

	return createEndpointAuthFetch({
		endpoint,
		baseFetch,
		// Built here from the one list, so a header cannot be sent without also being filtered
		requestHeaders: { ...contextHeaders, ...userHeaders },
		secrets: Object.values(userHeaders)
			.map(asSent)
			.filter((value) => value.length > 0),
		tokenSource:
			options.tokenSource ?? createCustomModelEndpointTokenSource(ctx, credential, options),
		assertAllowedUrl: allowedUrlAssertion(ctx, credential, endpoint, egressFilter),
	});
}
