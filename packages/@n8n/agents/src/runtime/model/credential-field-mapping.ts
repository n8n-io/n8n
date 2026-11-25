import { isAzureEntraCredential, hasAzureApiKey } from './provider-credentials';
import type { ResolvedCredential } from '../../types/sdk/credential-provider';

type CredMapper = (raw: ResolvedCredential) => Record<string, unknown>;

/**
 * The optional custom header on a credential (`header`, `headerName`,
 * `headerValue`), applied with the same rule as the credential types'
 * `authenticate` and `getCustomCredentialHeader` in `@n8n/n8n-nodes-langchain`.
 */
function customCredentialHeaders(c: ResolvedCredential): Record<string, string> | undefined {
	if (
		c.header === true &&
		typeof c.headerName === 'string' &&
		c.headerName &&
		typeof c.headerValue === 'string'
	) {
		return { [c.headerName]: c.headerValue };
	}
	return undefined;
}

/**
 * Maps a raw n8n credential record onto the shape expected by the AI SDK
 * for the given provider prefix (e.g. 'aws-bedrock', 'azure-openai').
 *
 * n8n credential field names come from the credential type definitions
 * (e.g. Aws.credentials.ts, AzureOpenAiApi.credentials.ts) and differ
 * from what the AI SDK expects. Each mapper normalises the names.
 *
 * Providers not listed here pass through unchanged — they only need `apiKey`
 * and optionally `baseURL`, which are already present in most credential types.
 */
const PROVIDER_CREDENTIAL_MAPPERS: Record<string, CredMapper> = {
	// OpenAiApi.credentials.ts        → apiKey, url (base URL), header/headerName/headerValue
	openai: (c) => ({ apiKey: c.apiKey, baseURL: c.url, headers: customCredentialHeaders(c) }),
	// aiGatewayRouterApi (minted by Gateway credits) → apiKey (JWT), url (gateway base).
	// The router serves the OpenAI Responses API, so shape it like the OpenAI provider.
	gateway: (c) => ({ apiKey: c.apiKey, baseURL: c.url }),
	// AnthropicApi.credentials.ts     → apiKey, url (base URL), header/headerName/headerValue
	anthropic: (c) => ({ apiKey: c.apiKey, baseURL: c.url, headers: customCredentialHeaders(c) }),
	// GooglePalmApi.credentials.ts    → apiKey, host (base URL)
	google: (c) => ({ apiKey: c.apiKey, baseURL: c.host }),
	'google-vertex': (c) => ({
		project: (c.project ?? '__custom__') === '__custom__' ? c.projectId : c.project,
		clientEmail: c.email,
		privateKey: c.privateKey,
		location: c.region,
	}),
	// XAiApi.credentials.ts           → apiKey, url (hidden, base URL)
	xai: (c) => ({ apiKey: c.apiKey, baseURL: c.url }),
	// GroqApi.credentials.ts          → apiKey only
	groq: (c) => ({ apiKey: c.apiKey }),
	// DeepSeekApi.credentials.ts      → apiKey, url (hidden, base URL)
	deepseek: (c) => ({ apiKey: c.apiKey, baseURL: c.url }),
	// CohereApi.credentials.ts        → apiKey, url (hidden, base URL)
	cohere: (c) => ({ apiKey: c.apiKey, baseURL: c.url }),
	// MistralCloudApi.credentials.ts  → apiKey only
	mistral: (c) => ({ apiKey: c.apiKey }),
	// VercelAiGatewayApi.credentials.ts → apiKey, url (base URL)
	vercel: (c) => ({
		apiKey: c.apiKey,
		// The credential URL serves the OpenAI-compatible API. Let the SDK select its native URL.
		baseURL:
			typeof c.url === 'string' && /^https:\/\/ai-gateway\.vercel\.sh\/v1\/?$/i.test(c.url)
				? undefined
				: c.url,
	}),
	// OpenRouterApi.credentials.ts → apiKey, url (hidden, base URL)
	openrouter: (c) => ({ apiKey: c.apiKey, baseURL: c.url }),
	// NvidiaApi.credentials.ts → apiKey, url (base URL)
	nvidia: (c) => ({ apiKey: c.apiKey, baseURL: c.url }),
	// MoonshotApi.credentials.ts → apiKey, url (hidden, derived from the region choice)
	moonshotai: (c) => ({ apiKey: c.apiKey, baseURL: c.url }),
	// MinimaxApi.credentials.ts → apiKey, url (hidden, region-derived, already ends in /v1)
	minimax: (c) => ({ apiKey: c.apiKey, baseURL: c.url }),
	// AlibabaCloudApi.credentials.ts → apiKey, url (hidden, region-derived bare host)
	alibaba: (c) => ({ apiKey: c.apiKey, baseURL: c.url }),

	// AzureOpenAiApi.credentials.ts            → apiKey, resourceName, apiVersion, endpoint, foundryEndpoint, endpointType
	// AzureEntraCognitiveServicesOAuth2Api.credentials.ts → resourceName, apiVersion, endpoint, foundryEndpoint, endpointType
	// Entra credentials carry no `apiKey`; the model factory mints a Bearer token
	// from the OAuth2 fields below. Omit `apiKey` when empty so it does not shadow
	// the Entra path or trip `@ai-sdk/azure`'s apiKey+tokenProvider rejection.
	// eslint-disable-next-line @typescript-eslint/naming-convention
	'azure-openai': (c) => {
		const isEntra = isAzureEntraCredential(c);
		return {
			...(hasAzureApiKey(c) ? { apiKey: c.apiKey } : {}),
			resourceName: c.resourceName,
			apiVersion: c.apiVersion,
			// Foundry stores its full base URL in `foundryEndpoint`; classic uses the
			// optional `endpoint` (or derives from `resourceName`). Distinct field names
			// avoid duplicate-key render glitches in the credential modal.
			baseURL: c.endpointType === 'foundry' ? c.foundryEndpoint : c.endpoint,
			endpointType: c.endpointType,
			...(isEntra
				? {
						oauthClientId: c.clientId,
						oauthClientSecret: c.clientSecret,
						oauthAccessTokenUrl: c.accessTokenUrl,
						oauthScope: c.scope,
						oauthAuthentication: c.authentication,
						oauthTokenData: c.oauthTokenData,
					}
				: {}),
		};
	},

	// Aws.credentials.ts → region, accessKeyId, secretAccessKey, sessionToken
	// eslint-disable-next-line @typescript-eslint/naming-convention
	'aws-bedrock': (c) => ({
		region: c.region,
		accessKeyId: c.accessKeyId,
		secretAccessKey: c.secretAccessKey,
		sessionToken: c.sessionToken,
	}),
};

/**
 * Given a provider prefix (derived from the `model` string before the first `/`)
 * and a resolved credential record, return a new record with field names remapped
 * to what the AI SDK provider expects.
 *
 * Falls back to the raw record when no mapper is registered for that provider.
 */
export function mapCredentialForProvider(
	provider: string,
	raw: ResolvedCredential,
): Record<string, unknown> {
	const mapper = PROVIDER_CREDENTIAL_MAPPERS[provider];
	if (!mapper) return raw;
	// Strip undefined values so they don't shadow existing keys in the Zod parse.
	const mapped = mapper(raw);
	return Object.fromEntries(Object.entries(mapped).filter(([, v]) => v !== undefined));
}

/** Provider IDs the agents runtime knows how to map a credential for. */
export const SUPPORTED_AGENT_PROVIDERS = Object.keys(
	PROVIDER_CREDENTIAL_MAPPERS,
) as readonly string[];

/** Whether a given provider id has a registered credential mapper. */
export function isSupportedAgentProvider(provider: string): boolean {
	return provider in PROVIDER_CREDENTIAL_MAPPERS;
}
