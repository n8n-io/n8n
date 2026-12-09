import type {
	CredentialResult,
	Gym,
	GymManifest,
	GymOptions,
	McpServerEntry,
	Tenant,
} from '@n8n/ai-gym';
import { Logger } from '@n8n/backend-common';
import { LOWEST_SHUTDOWN_PRIORITY, OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { OperationalError } from '@n8n/errors';

import type {
	AgentSimulationGym,
	AgentSimulationGymTenant,
	GymMcpServer,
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
 */
const SERVICE_ROUTES = new Set(['_sim', '_gym', 'readyz']);

/**
 * The Gym serves its own management MCP server on `/mcp` of each vendor host, so a test chat tool
 * gets no reply from that route. The hosts of the vendor MCP servers are the exception.
 */
const MCP_ROUTE = 'mcp';

/** The Gym serves the MCP server of a vendor on this path of each of its MCP hosts. */
const MCP_SERVER_PATH = '/mcp';

/**
 * The host of each vendor MCP server, and the Gym vendor that serves it. On these hosts `/mcp` is
 * the simulated MCP server of the vendor, which uses the data of the tenant.
 */
type McpServerIndex = ReadonlyMap<string, string>;

/**
 * The Gym lists an MCP server for these vendors, but that server rejects the token that a tenant
 * mints for the vendor. A test chat would get only `401` from it, so the test chat reports the
 * server as not simulated instead. The real-Gym tests fail when the pinned Gym accepts the token.
 */
export const GYM_MCP_VENDORS_WITHOUT_MINTED_AUTH: ReadonlySet<string> = new Set([
	'baserow',
	'lemlist',
	'llm-compat',
	'supabase',
]);

/** A path that still changes after this number of decode passes is not a path of a vendor API. */
const MAX_DECODE_PASSES = 4;

/** A path that does not settle after the decode passes. */
const UNREADABLE_PATH = Symbol('unreadable path');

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
	mcpServers: McpServerIndex;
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
		const name = hostName(host);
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

	async mcpServerForHost(host: string): Promise<GymMcpServer | undefined> {
		const { mcpServers } = await this.load();
		const name = hostName(host);
		const vendor = mcpServers.get(name);
		if (!vendor) return undefined;
		return { vendor, url: `https://${name}${MCP_SERVER_PATH}` };
	}

	/** The hosts of the MCP servers that test chats can use. The real-Gym tests read it. */
	async mcpServerHosts(): Promise<string[]> {
		const { mcpServers } = await this.load();
		return [...mcpServers.keys()];
	}

	async openTenant(id: string): Promise<AgentSimulationGymTenant> {
		const { gym, mcpServers } = await this.load();
		return new PackagedAiGymTenant(await gym.createTenant({ id }), mcpServers);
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
				const vendors = indexVendors(await gym.manifest());
				const mcpServers = indexMcpServers(await gym.listMcpServers(), vendors);
				return { gym, vendors, mcpServers };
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

	constructor(
		private readonly tenant: Tenant,
		private readonly mcpServers: McpServerIndex,
	) {}

	get id(): string {
		return this.tenant.id;
	}

	async handle(
		vendor: string,
		request: GymRequest,
		options?: { signal?: AbortSignal },
	): Promise<GymResponse | undefined> {
		if (isServiceRequest(request.url, this.mcpServers)) return undefined;
		const credential = await this.credential(vendor);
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
		const response = await handler({
			method: request.method,
			url: request.url,
			headers: signedHeaders(request.headers, credential),
			body: request.body,
		});
		return response && redirectsToServiceRoute(response, request.url, this.mcpServers)
			? undefined
			: response;
	}

	async signingSecret(vendor: string): Promise<string | undefined> {
		const secret = (await this.credential(vendor)).signing_secret;
		return typeof secret === 'string' && secret ? secret : undefined;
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
function isServiceRequest(url: string, mcpServers: McpServerIndex): boolean {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return true;
	}
	const written = url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/\\?#]*/i, '').replace(/[?#].*$/s, '');
	if (MALFORMED_ESCAPE.test(written)) return true;
	const routes = [routeOf(written), routeOf(parsed.pathname)];
	const isServiceRoute = (route: (typeof routes)[number]) =>
		route === UNREADABLE_PATH || (typeof route === 'string' && SERVICE_ROUTES.has(route));
	if (routes.some(isServiceRoute)) return true;
	return routes.includes(MCP_ROUTE) && !isVendorMcpRequest(parsed, written, mcpServers);
}

/**
 * A request to the MCP server of a vendor, written in the one way that each reader of the URL
 * agrees on: no user info, and the path exactly as the Gym serves it.
 */
function isVendorMcpRequest(url: URL, writtenPath: string, mcpServers: McpServerIndex): boolean {
	if (url.username !== '' || url.password !== '' || url.port !== '') return false;
	if (writtenPath !== MCP_SERVER_PATH || url.pathname !== MCP_SERVER_PATH) return false;
	return mcpServers.has(url.hostname);
}

/**
 * The first path segment, read in the most lenient way, so each way to write a route gives the
 * same answer: percent-encoding, the case of the letters, back slashes, repeated slashes, dot
 * segments, white space and a trailing slash, `;`, `?` or `#`.
 *
 * The Gym is stricter: it reads the letters of a route as written. The check does not rely on that.
 */
function routeOf(path: string): string | typeof UNREADABLE_PATH | undefined {
	let decoded = path;
	for (let pass = 0; ; pass++) {
		const next = decoded.replace(/%([0-9a-f]{2})/gi, (_match, hex: string) =>
			String.fromCharCode(parseInt(hex, 16)),
		);
		if (next === decoded) break;
		if (pass === MAX_DECODE_PASSES) return UNREADABLE_PATH;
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
	return segments[0]?.split(/[;?#]/)[0].toLowerCase();
}

/** A reply of the Gym must not send the tool to a route that the tool cannot ask for. */
function redirectsToServiceRoute(
	response: GymResponse,
	requestUrl: string,
	mcpServers: McpServerIndex,
): boolean {
	if (response.statusCode < 300 || response.statusCode >= 400) return false;
	const location = Object.entries(response.headers).find(
		([name]) => name.toLowerCase() === 'location',
	)?.[1];
	if (typeof location !== 'string' || location === '') return false;
	try {
		return isServiceRequest(new URL(location, requestUrl).href, mcpServers);
	} catch {
		return true;
	}
}

function hostName(host: string): string {
	return host.toLowerCase().replace(/:\d+$/, '');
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
 * Only exact hosts count: a wildcard pattern, such as `*.baserow.io`, does not name one MCP server.
 * A host that two vendors claim, or a vendor that the manifest does not list, serves no MCP server.
 */
function indexMcpServers(servers: McpServerEntry[], vendors: VendorIndex): McpServerIndex {
	const index = new Map<string, string>();
	const ambiguous = new Set<string>();
	for (const { slug, hosts } of servers) {
		if (vendors.bySlug.get(normalize(slug)) !== slug) continue;
		if (GYM_MCP_VENDORS_WITHOUT_MINTED_AUTH.has(slug)) continue;
		for (const pattern of hosts) {
			const host = pattern.toLowerCase();
			if (host.includes('*')) continue;
			if (index.has(host) && index.get(host) !== slug) ambiguous.add(host);
			else index.set(host, slug);
		}
	}
	for (const host of ambiguous) index.delete(host);
	return index;
}

/**
 * The request arrives without auth: n8n removes it before the world sees the request. The header
 * that the vendor reads gets the token that the tenant minted.
 */
function signedHeaders(
	headers: Record<string, string> | undefined,
	credential: CredentialResult,
): Record<string, string> {
	const token = [credential.token, credential.access_token, credential.accessToken].find(
		(value): value is string => typeof value === 'string' && value !== '',
	);
	if (!token) return { ...headers };
	const name =
		typeof credential.header === 'string' && HEADER_NAME.test(credential.header)
			? credential.header.toLowerCase()
			: 'authorization';
	const defaultPrefix = name === 'authorization' ? 'Bearer ' : '';
	const prefix = typeof credential.prefix === 'string' ? credential.prefix : defaultPrefix;
	const signed: Record<string, string> = {};
	for (const [key, value] of Object.entries(headers ?? {})) {
		if (key.toLowerCase() !== name) signed[key] = value;
	}
	signed[name] = `${prefix}${token}`;
	return signed;
}
