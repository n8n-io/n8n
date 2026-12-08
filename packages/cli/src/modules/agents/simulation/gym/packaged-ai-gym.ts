import { createHash } from 'node:crypto';

import type { CredentialResult, Gym, GymManifest, GymOptions, Tenant } from '@n8n/ai-gym';
import { Logger } from '@n8n/backend-common';
import { LOWEST_SHUTDOWN_PRIORITY, OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { OperationalError } from '@n8n/errors';

import type {
	AgentSimulationGym,
	AgentSimulationGymTenant,
	GymRequest,
	GymResponse,
} from './agent-simulation-gym';

/** Nodes whose name does not match the name of the Gym vendor that serves them. */
const VENDOR_ALIASES: Record<string, string> = {
	awslambda: 'aws-lambda-sns',
	awss3: 's3',
	awssns: 'aws-lambda-sns',
	facebookgraphapi: 'facebook',
	googledocs: 'google-drive',
	microsoftdynamicscrm: 'microsoft_dynamics',
	microsoftoutlook: 'outlook',
	sendinblue: 'brevo',
	zohocrm: 'zoho',
};

/**
 * Some hosts belong to more than one Gym vendor, for example `www.googleapis.com`. The token of
 * these vendors is valid for each API on such a host. The token of a narrower vendor is not.
 */
const SHARED_HOST_VENDORS = ['google'];

const HEADER_NAME = /^[a-z0-9-]+$/i;

/**
 * The first path segment of the routes that the Gym serves for its own management on each vendor
 * host. These routes are not a part of a vendor API, so a test chat tool gets no reply from them.
 *
 * `mcp` is a temporary entry. Some vendors have an MCP server of their own on `/mcp`, and this
 * entry stops a request to that server too. Test chats do not serve vendor MCP servers yet: the
 * backend answers an MCP call before the call gets to the Gym, and no node calls `/mcp` on a
 * vendor host. Remove the entry when the pinned Gym no longer needs it.
 */
const SERVICE_ROUTES = new Set(['_sim', '_gym', 'mcp', 'readyz']);

/** A path that still changes after this number of decode passes is not a path of a vendor API. */
const MAX_DECODE_PASSES = 4;

/** A percent sign that does not start an encoded byte. No decoder agrees on what it means. */
const MALFORMED_ESCAPE = /%(?![0-9a-f]{2})/i;

/**
 * A test chat sends nothing out of n8n, and the Gym is a part of the n8n process. Without these
 * options the Gym sends requests on its own: the events of a webhook that a tool registered in a
 * tenant go to the URL of that webhook, and a call to an LLM vendor can go to an LLM service.
 *
 * The types of the package do not declare `autoDeliverWebhooks`.
 */
const GYM_OPTIONS: GymOptions & { autoDeliverWebhooks: boolean } = {
	// Nodes filter by the real time, for example the messages of the last day.
	clock: 'wall',
	autoDeliverWebhooks: false,
	outboundFetch: async () => {
		throw new OperationalError('The AI Gym does not send requests out of n8n.');
	},
};

interface VendorIndex {
	bySlug: Map<string, string>;
	byHost: Map<string, string[]>;
	byHostSuffix: Array<{ suffix: string; vendor: string }>;
}

interface LoadedGym {
	gym: Gym;
	vendors: VendorIndex;
}

/**
 * The published AI Gym package (`@n8n/ai-gym`), in this process. The package and its native addon
 * load on the first use, so an instance that serves no test chat from the Gym never loads them.
 */
@Service()
export class PackagedAiGym implements AgentSimulationGym {
	private loading: Promise<LoadedGym> | undefined;

	constructor(private readonly logger: Logger) {
		this.logger = this.logger.scoped('agents');
	}

	async ready(): Promise<void> {
		await this.load();
	}

	async vendorForNodeType(nodeType: string): Promise<string | undefined> {
		const { vendors } = await this.load();
		// `n8n-nodes-base.slackTool` is the Slack node as an agent tool.
		const name = normalize(nodeType.slice(nodeType.lastIndexOf('.') + 1).replace(/Tool$/, ''));
		const alias = VENDOR_ALIASES[name];
		return vendors.bySlug.get(alias ? normalize(alias) : name);
	}

	async vendorForHost(host: string, nodeType?: string): Promise<string | undefined> {
		const { vendors } = await this.load();
		const name = host.toLowerCase().replace(/:\d+$/, '');
		const wildcard = vendors.byHostSuffix.find(
			({ suffix }) => name.length > suffix.length && name.endsWith(suffix),
		);
		const candidates =
			vendors.byHost.get(name) ??
			vendors.byHostSuffix
				.filter(({ suffix }) => suffix === wildcard?.suffix)
				.map(({ vendor }) => vendor);
		if (candidates.length < 2) return candidates[0];
		const shared = SHARED_HOST_VENDORS.find((vendor) => candidates.includes(vendor));
		if (shared) return shared;
		// Each vendor has its own world, for example Jira and Confluence on `api.atlassian.com`.
		// The world of a different vendor must not answer for the node.
		const own = nodeType ? await this.vendorForNodeType(nodeType) : undefined;
		return own && candidates.includes(own) ? own : undefined;
	}

	async openTenant(id: string): Promise<AgentSimulationGymTenant> {
		const { gym } = await this.load();
		return new PackagedAiGymTenant(await gym.createTenant({ id: tenantLabel(id) }));
	}

	/** Runs after the test chats closed their tenants. The Gym then frees its native memory. */
	@OnShutdown(LOWEST_SHUTDOWN_PRIORITY)
	async shutdown(): Promise<void> {
		if (!this.loading) return;
		try {
			(await this.loading).gym.close();
		} catch {
			// A Gym that did not load has nothing to close.
		}
	}

	/** A failed load is final: the package and the addon do not change while the process runs. */
	private async load(): Promise<LoadedGym> {
		this.loading ??= this.start();
		return await this.loading;
	}

	private async start(): Promise<LoadedGym> {
		try {
			const { Gym } = await import('@n8n/ai-gym');
			const gym = await Gym.create(GYM_OPTIONS);
			try {
				return { gym, vendors: indexVendors(await gym.manifest()) };
			} catch (error) {
				// Nothing can use this Gym, so it must not keep its native memory.
				try {
					gym.close();
				} catch {}
				throw error;
			}
		} catch (error) {
			this.logger.error('The AI Gym did not load. Agent test chats cannot simulate tools.', {
				error: error instanceof Error ? error.message : String(error),
			});
			throw new OperationalError('The AI Gym did not load on this instance.', { cause: error });
		}
	}
}

class PackagedAiGymTenant implements AgentSimulationGymTenant {
	private closed = false;

	private readonly credentials = new Map<string, Promise<CredentialResult>>();

	private readonly handlers = new Map<string, ReturnType<Tenant['requestHandler']>>();

	constructor(private readonly tenant: Tenant) {}

	get id(): string {
		return this.tenant.id;
	}

	async handle(
		vendor: string,
		request: GymRequest,
		options?: { signal?: AbortSignal },
	): Promise<GymResponse | undefined> {
		if (isServiceRequest(request.url)) return undefined;
		const credential = await this.credential(vendor);
		const signed = signedRequest(vendor, request, credential);
		// The token goes into the URL for some vendors. The URL that the Gym gets is checked again.
		if (signed.url !== request.url && isServiceRequest(signed.url)) return undefined;
		// The Gym applies a request in one step that cannot stop. So a request that was stopped, or
		// that timed out, must not start that step: it could change the tenant after n8n gave up.
		if (options?.signal?.aborted) {
			throw new OperationalError('The request to the AI Gym was stopped.');
		}
		let handler = this.handlers.get(vendor);
		if (!handler) {
			handler = this.tenant.requestHandler({ services: [vendor] });
			this.handlers.set(vendor, handler);
		}
		let response: GymResponse | undefined;
		try {
			response = await handler({
				method: request.method,
				url: signed.url,
				headers: signed.headers,
				body: request.body,
			});
		} catch (error) {
			throw withoutSecrets(error, signed.secrets);
		}
		return response && redirectsToServiceRoute(response, signed.url) ? undefined : response;
	}

	async mintedValues(vendor: string, names: readonly string[]): Promise<Record<string, string>> {
		const credential = await this.credential(vendor);
		const values: Record<string, string> = {};
		for (const name of names) {
			const value = credential[name];
			if (typeof value === 'string' && value !== '') values[name] = value;
		}
		return values;
	}

	async close(): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		await this.tenant.destroy();
	}

	/** One credential for each vendor. The tenant accepts only a credential that it minted. */
	private async credential(vendor: string): Promise<CredentialResult> {
		let credential = this.credentials.get(vendor);
		if (!credential) {
			credential = this.tenant.mintCredential(vendor).catch((error: unknown) => {
				// A later request can try again.
				this.credentials.delete(vendor);
				throw error;
			});
			this.credentials.set(vendor, credential);
		}
		return await credential;
	}
}

/**
 * Looks at the path as written and as a URL parser reads it. The Gym can use each of the two.
 * A URL that does not parse, or a path that does not decode, gets no reply.
 */
function isServiceRequest(url: string): boolean {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return true;
	}
	const written = url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/\\?#]*/i, '').replace(/[?#].*$/s, '');
	if (MALFORMED_ESCAPE.test(written)) return true;
	return isServicePath(written) || isServicePath(parsed.pathname);
}

/**
 * Reads the path in the most lenient way, so each way to write a route gives the same answer:
 * percent-encoding, the case of the letters, back slashes, repeated slashes, dot segments, white
 * space and a trailing slash, `;`, `?` or `#`.
 *
 * The Gym is stricter: it reads the letters of a route as written. The check does not rely on that.
 */
function isServicePath(path: string): boolean {
	let decoded = path;
	for (let pass = 0; ; pass++) {
		const next = decoded.replace(/%([0-9a-f]{2})/gi, (_match, hex: string) =>
			String.fromCharCode(parseInt(hex, 16)),
		);
		if (next === decoded) break;
		if (pass === MAX_DECODE_PASSES) return true;
		decoded = next;
	}
	// A URL parser removes control characters and white space.
	const visible = [...decoded].filter((char) => char > ' ' && char !== '\u007f').join('');
	const segments: string[] = [];
	for (const segment of visible.split(/[/\\]+/)) {
		if (segment === '' || segment === '.') continue;
		if (segment === '..') segments.pop();
		else segments.push(segment);
	}
	const first = segments[0]?.split(/[;?#]/)[0].toLowerCase();
	return first !== undefined && SERVICE_ROUTES.has(first);
}

/** A reply of the Gym must not send the tool to a route that the tool cannot ask for. */
function redirectsToServiceRoute(response: GymResponse, requestUrl: string): boolean {
	if (response.statusCode < 300 || response.statusCode >= 400) return false;
	const location = Object.entries(response.headers).find(
		([name]) => name.toLowerCase() === 'location',
	)?.[1];
	if (typeof location !== 'string' || location === '') return false;
	try {
		return isServiceRequest(new URL(location, requestUrl).href);
	} catch {
		return true;
	}
}

/** A host name label (RFC 1123), in lower case. */
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const LABEL_HASH_LENGTH = 16;

/**
 * The Gym puts the tenant ID in the site of some vendors, for example `<tenant>.atlassian.net`
 * for Jira. So the ID must be a host name label. An ID that is not one becomes its valid
 * characters and a hash of the full ID, so two IDs never share a tenant.
 */
export function tenantLabel(id: string): string {
	if (HOST_LABEL.test(id)) return id;
	const hash = createHash('sha256').update(id).digest('hex').slice(0, LABEL_HASH_LENGTH);
	const readable = id
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.slice(0, 63 - LABEL_HASH_LENGTH - 1)
		.replace(/^-+|-+$/g, '');
	return readable ? `${readable}-${hash}` : hash;
}

function normalize(name: string): string {
	return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function indexVendors(manifest: GymManifest): VendorIndex {
	const index: VendorIndex = { bySlug: new Map(), byHost: new Map(), byHostSuffix: [] };
	for (const { slug, hosts } of manifest.vendors) {
		index.bySlug.set(normalize(slug), slug);
		for (const pattern of hosts) {
			const host = pattern.toLowerCase();
			if (host.startsWith('*')) {
				index.byHostSuffix.push({ suffix: host.slice(1), vendor: slug });
			} else {
				index.byHost.set(host, [...(index.byHost.get(host) ?? []), slug]);
			}
		}
	}
	return index;
}

/**
 * The request arrives without auth: a test run gives the node no credential, and n8n removes
 * auth before the world sees the request. The token that the tenant minted goes where the n8n
 * node of the vendor sends its credential.
 */
function signedRequest(
	vendor: string,
	request: GymRequest,
	credential: CredentialResult,
): SignedRequest {
	const scheme = AUTH_SCHEMES[vendor] ?? defaultScheme(credential);
	const headers = { ...request.headers };
	const unsigned: SignedRequest = { url: request.url, headers, secrets: [] };
	if (!scheme) return unsigned;
	switch (scheme.in) {
		case 'headers': {
			let signed = headers;
			const secrets: string[] = [];
			for (const [name, { prefix = '', field }] of Object.entries(scheme.headers)) {
				const value = mintedString(credential, field);
				if (!value) return unsigned;
				signed = withHeader(signed, name, prefix + value);
				secrets.push(value);
			}
			return { url: request.url, headers: signed, secrets };
		}
		case 'basic': {
			const username = mintedString(credential, scheme.username);
			const password = mintedString(credential, scheme.password);
			// RFC 7617: a user ID with a colon cannot be told apart from the password.
			if (!username || !password || username.includes(':')) return unsigned;
			const encoded = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
			return {
				url: request.url,
				headers: withHeader(headers, 'authorization', `Basic ${encoded}`),
				secrets: [password, encoded],
			};
		}
		case 'query': {
			const params: Record<string, string> = {};
			for (const [param, field] of Object.entries(scheme.params)) {
				const value = mintedString(credential, field);
				if (!value) return unsigned;
				params[param] = value;
			}
			const secrets = Object.values(params).flatMap((value) => [value, encodeURIComponent(value)]);
			return { url: withQueryParams(request.url, params), headers, secrets };
		}
		case 'botPath': {
			const token = mintedString(credential, scheme.field);
			if (!token || !BOT_TOKEN.test(token)) return unsigned;
			const url = withBotToken(request.url, token);
			return { url, headers, secrets: url === request.url ? [] : [token] };
		}
	}
}

interface SignedRequest {
	url: string;
	headers: Record<string, string>;
	/** The minted values in the request, as written there. A message must not show them. */
	secrets: string[];
}

/**
 * The backend logs the message of a failed request. The Gym can put the request URL in that
 * message, and the URL can hold a token.
 */
function withoutSecrets(error: unknown, secrets: readonly string[]): unknown {
	const message = error instanceof Error ? error.message : String(error);
	// The longest first, so a secret that holds another one goes as a whole.
	const shown = secrets
		.filter((secret) => secret !== '' && message.includes(secret))
		.sort((a, b) => b.length - a.length);
	if (shown.length === 0) return error;
	const redacted = shown.reduce((text, secret) => text.split(secret).join('[REDACTED]'), message);
	return new OperationalError(redacted);
}

type AuthScheme =
	/** Header names in lower case. Each value is the prefix and a field of the minted credential. */
	| { in: 'headers'; headers: Record<string, { prefix?: string; field: string }> }
	| { in: 'basic'; username: string; password: string }
	| { in: 'query'; params: Record<string, string> }
	| { in: 'botPath'; field: string };

const bearer = (field: string): AuthScheme => ({
	in: 'headers',
	headers: { authorization: { prefix: 'Bearer ', field } },
});

const header = (name: string, field: string, prefix = ''): AuthScheme => ({
	in: 'headers',
	headers: { [name]: { prefix, field } },
});

/**
 * Vendors whose n8n credential does not send the token of the minted credential in the header
 * that the minted credential names. Each scheme is the one that the default n8n credential of the
 * vendor applies. The names on the right are fields of the minted credential.
 */
const AUTH_SCHEMES: Record<string, AuthScheme> = {
	// Query parameters.
	trello: { in: 'query', params: { key: 'apiKey', token: 'apiToken' } },
	// Basic auth. A Jira Cloud API token goes with the email of its account.
	jira: { in: 'basic', username: 'email', password: 'apiToken' },
	// The Telegram node puts the bot token in the path: `/bot<token>/<method>`.
	telegram: { in: 'botPath', field: 'token' },
	// Headers without `Bearer`.
	actionnetwork: header('osdi-api-token', 'apiKey'),
	activecampaign: header('api-token', 'api_key'),
	autopilot: header('autopilotapikey', 'apiKey'),
	clickup: header('authorization', 'accessToken'),
	clockify: header('x-api-key', 'apiKey'),
	deepl: header('authorization', 'apiKey', 'DeepL-Auth-Key '),
	dhl: header('dhl-api-key', 'apiKey'),
	discord: header('authorization', 'botToken', 'Bot '),
	dropcontact: header('x-access-token', 'apiKey'),
	freshworks_crm: header('authorization', 'apiKey', 'Token token='),
	getresponse: header('x-auth-token', 'apiKey', 'api-key '),
	github: header('authorization', 'accessToken', 'token '),
	gitlab: header('private-token', 'accessToken'),
	invoiceninja: header('x-ninja-token', 'api_token'),
	iterable: header('api_key', 'apiKey'),
	linear: header('authorization', 'apiKey'),
	mailchimp: header('authorization', 'api_key', 'apikey '),
	metabase: header('x-metabase-session', 'session_token'),
	okta: header('authorization', 'accessToken', 'SSWS '),
	phantombuster: header('x-phantombuster-key', 'api_key'),
	rocketchat: {
		in: 'headers',
		headers: { 'x-auth-token': { field: 'authKey' }, 'x-user-id': { field: 'userId' } },
	},
	sms77: header('x-api-key', 'apiKey'),
	supabase: {
		in: 'headers',
		headers: {
			apikey: { field: 'serviceRole' },
			authorization: { prefix: 'Bearer ', field: 'serviceRole' },
		},
	},
	// `Bearer`, with a token that the minted credential does not call `token`.
	cloudflare: bearer('api_token'),
	grafana: bearer('api_key'),
	mailerlite: bearer('api_key'),
	stripe: bearer('secretKey'),
};

/** The header that the minted credential names, `Authorization: Bearer` when it names none. */
function defaultScheme(credential: CredentialResult): AuthScheme | undefined {
	const field = ['token', 'access_token', 'accessToken'].find((name) =>
		mintedString(credential, name),
	);
	if (!field) return undefined;
	const name =
		typeof credential.header === 'string' && HEADER_NAME.test(credential.header)
			? credential.header.toLowerCase()
			: 'authorization';
	const defaultPrefix = name === 'authorization' ? 'Bearer ' : '';
	const prefix = typeof credential.prefix === 'string' ? credential.prefix : defaultPrefix;
	return header(name, field, prefix);
}

function mintedString(credential: CredentialResult, name: string): string | undefined {
	const value = credential[name];
	return typeof value === 'string' && value !== '' ? value : undefined;
}

function withHeader(
	headers: Record<string, string>,
	name: string,
	value: string,
): Record<string, string> {
	const signed: Record<string, string> = {};
	for (const [key, existing] of Object.entries(headers)) {
		if (key.toLowerCase() !== name) signed[key] = existing;
	}
	signed[name] = value;
	return signed;
}

/**
 * Sets the parameters in the query. The other parameters, and the rest of the URL, stay as
 * written: a parser would encode them again in its own way.
 */
function withQueryParams(url: string, params: Record<string, string>): string {
	// A fragment never reaches a server.
	const [base, search = ''] = url.replace(/#.*$/s, '').split(/\?(.*)/s);
	const names = new Set(Object.keys(params));
	const kept = search.split('&').filter((pair) => pair !== '' && !names.has(queryName(pair)));
	const added = Object.entries(params).map(
		([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`,
	);
	return `${base}?${[...kept, ...added].join('&')}`;
}

/** The name of a query parameter as a server reads it. */
function queryName(pair: string): string {
	const name = pair.split('=', 1)[0].replace(/\+/g, ' ');
	try {
		return decodeURIComponent(name);
	} catch {
		return name;
	}
}

/** A Telegram bot token: the bot ID, a colon, and the secret. Nothing in it changes the path. */
const BOT_TOKEN = /^[0-9]+:[A-Za-z0-9_-]+$/;

/**
 * The bot segment of a Telegram path, for a method (`/bot<token>/`) or for a file
 * (`/file/bot<token>/`).
 */
const BOT_SEGMENT = /^(\/(?:file\/)?bot)[^/?#]*/;

/**
 * Puts the token in the bot segment of the path, as written. The Gym reads the token as written,
 * so the colon in it stays as it is. A path without a bot segment does not change.
 */
function withBotToken(url: string, token: string): string {
	const origin = /^[a-z][a-z0-9+.-]*:\/\/[^/\\?#]*/i.exec(url)?.[0];
	if (origin === undefined) return url;
	const rest = url.slice(origin.length);
	if (!BOT_SEGMENT.test(rest)) return url;
	return origin + rest.replace(BOT_SEGMENT, (_segment, prefix: string) => prefix + token);
}
