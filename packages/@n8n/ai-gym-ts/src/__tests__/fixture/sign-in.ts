import type { ProviderAuth, ProviderDefinition } from '../../core/provider';
import type { ServiceDefinition } from '../../core/service';

/**
 * A provider with one service for each sign-in type. Each service answers 200 when the request
 * carries a token of the tenant where its sign-in type puts it, and 401 when it does not.
 */
export const SIGN_IN_TYPES: Record<string, ProviderAuth> = {
	bearer: { header: 'authorization', prefix: 'Bearer ' },
	'header-key': { header: 'x-api-key', prefix: '' },
	basic: { type: 'basic', username: 'gym@example.com' },
	query: { type: 'query', param: 'api_key' },
};

export const hostOf = (slug: string) => `${slug}.sign-in.test`;

function signInService(slug: string): ServiceDefinition {
	const reply = (statusCode: number) => ({
		statusCode,
		headers: { 'content-type': 'application/json' },
		body: { ok: statusCode === 200 },
	});
	return {
		slug,
		hosts: [hostOf(slug)],
		tokenPrefix: 'si-',
		mintCredential: (_context, token) => ({ service: slug, token }),
		handle: (context, request) => {
			const ok = context.ownsRequest(slug, request);
			return { response: reply(ok ? 200 : 401), eventType: 'sign_in.checked', ok };
		},
		replyWithoutTenant: () => reply(401),
		stateView: () => ({}),
	};
}

export const signInProvider: ProviderDefinition = {
	id: 'sign-in',
	title: 'Sign-in types',
	version: 1,
	services: Object.entries(SIGN_IN_TYPES).map(([slug, auth]) => ({
		slug,
		hosts: [hostOf(slug)],
		auth,
	})),
	storeNamespaces: ['sign-in'],
	n8n: {
		nodeTypes: {},
		credentialTypes: {
			signInSiteApi: { service: 'basic', urlFields: { domain: `https://${hostOf('basic')}` } },
		},
	},
	load: async () =>
		Object.fromEntries(Object.keys(SIGN_IN_TYPES).map((slug) => [slug, signInService(slug)])),
};
