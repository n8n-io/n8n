/**
 * Keeps a client the suppliers build from picking up values of the host process
 * environment. Several SDKs fill options the caller left unset from environment
 * variables, and merge headers from `*_CUSTOM_HEADERS` variables with no option to turn
 * that off, so a client passes explicit values and sends through `withoutHostEnvHeaders`.
 *
 * A small copy of `nodes-langchain/utils/host-env-guard.ts`, which this package cannot
 * import; keep the two in step.
 */

type FetchInput = Parameters<typeof fetch>[0];
type FetchInit = Parameters<typeof fetch>[1];
type FetchFn = (input: FetchInput, init?: FetchInit) => Promise<Response>;

/** Environment variables whose lines (`Name: value`) an SDK merges into its default headers. */
const HEADER_LIST_ENV_VARS = ['OPENAI_CUSTOM_HEADERS', 'ANTHROPIC_CUSTOM_HEADERS'];

/** Headers an OpenAI client derives from an organization or project option. */
const OPENAI_IDENTITY_HEADERS = ['openai-organization', 'openai-project'];

/**
 * Headers that describe the request itself. The requests need them, so when an environment
 * entry replaced the SDK's own value, the value here is put in its place (`null` removes
 * the header, where the SDK or `fetch` default is fine without it).
 */
const PROTOCOL_HEADER_VALUES: Record<string, string | null> = {
	'content-type': 'application/json',
	accept: 'application/json',
	'user-agent': 'n8n',
	'anthropic-version': '2023-06-01',
	'anthropic-beta': null,
	'content-length': null,
};

function protocolHeaderValue(name: string): string | null | undefined {
	if (name.startsWith('x-stainless-')) return null;
	return PROTOCOL_HEADER_VALUES[name];
}

/** What the host environment would add to a request: lower-cased header name to the values it supplies. */
function getHostEnvHeaders(): Map<string, Set<string>> {
	const entries = new Map<string, Set<string>>();
	for (const variable of HEADER_LIST_ENV_VARS) {
		const value = process.env[variable]?.trim();
		if (!value) continue;
		// Parsed the way the SDKs do: one `Name: value` per line, both sides trimmed.
		for (const line of value.split('\n')) {
			const colon = line.indexOf(':');
			if (colon < 0) continue;
			const name = line.substring(0, colon).trim().toLowerCase();
			if (!name) continue;
			const values = entries.get(name) ?? new Set<string>();
			values.add(line.substring(colon + 1).trim());
			entries.set(name, values);
		}
	}
	return entries;
}

/**
 * Whether an outgoing header value is made only of values the environment supplied. The SDKs
 * join the values of a name that is listed twice (in another letter case) with `, `.
 */
function isHostValue(value: string, hostValues: Set<string>): boolean {
	const trimmed = value.trim();
	if (hostValues.has(trimmed)) return true;
	const parts = trimmed.split(', ');
	if (parts.length < 2) return false;
	// An entry can hold commas itself (`east, west`), so its own pieces count as supplied too
	const supplied = new Set(
		[...hostValues].flatMap((entry) => entry.split(',').map((p) => p.trim())),
	);
	return parts.every((part) => hostValues.has(part.trim()) || supplied.has(part.trim()));
}

/**
 * Wraps a `fetch` so that headers the SDK took from the host environment are not sent.
 *
 * A header is dropped only when its current value is exactly a value the environment
 * supplied for that name, so headers the caller set keep their own value. Where the
 * environment value replaced a credential one, `credentialHeaders` (lower-case name to
 * value) puts the credential value back. Empty organization and project headers are
 * dropped too: LangChain needs an empty string to stop reading its own environment
 * fallback, and the SDK then sends that empty value.
 */
export function withoutHostEnvHeaders(
	baseFetch: FetchFn,
	credentialHeaders: Record<string, string | undefined> = {},
): FetchFn {
	const restore = new Map<string, string>();
	for (const [name, value] of Object.entries(credentialHeaders)) {
		if (value) restore.set(name.toLowerCase(), value);
	}

	return async (input, init) => {
		const source = init?.headers ?? (input instanceof Request ? input.headers : undefined);
		if (!source) return await baseFetch(input, init);

		const headers = new Headers(source);
		for (const [name, hostValues] of getHostEnvHeaders()) {
			const current = headers.get(name);
			if (current === null || !isHostValue(current, hostValues)) continue;
			headers.delete(name);
			const protocolValue = protocolHeaderValue(name);
			if (protocolValue !== undefined) {
				if (protocolValue !== null) headers.set(name, protocolValue);
				continue;
			}
			const credentialValue = restore.get(name);
			if (credentialValue !== undefined) headers.set(name, credentialValue);
		}
		for (const name of OPENAI_IDENTITY_HEADERS) {
			if (headers.get(name) === '') headers.delete(name);
		}
		return await baseFetch(input, { ...init, headers });
	};
}

/** The `Authorization` header an OpenAI-compatible client sends for an API key. */
export function bearerAuthHeaders(apiKey: unknown): Record<string, string> {
	return typeof apiKey === 'string' && apiKey ? { authorization: `Bearer ${apiKey}` } : {};
}

/** Explicit values for every option an OpenAI client would otherwise read from the host environment. */
export function getOpenAiClientIdentity(): {
	organization: string;
	project: null;
	adminAPIKey: null;
} {
	// An empty string rather than `null`: LangChain falls back to its environment variable on `null`
	return { organization: '', project: null, adminAPIKey: null };
}
