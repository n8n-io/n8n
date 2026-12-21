// ---------------------------------------------------------------------------
// Which simulated service each node of a built workflow talks to.
//
// Two run-time sources, no list of services: n8n's node descriptions (which
// credential types a node accepts, and the parameter values that require each
// one) and the AI Gym's manifests (which hosts it serves and which n8n
// credential types it issues).
// ---------------------------------------------------------------------------

import { isRecord } from '@n8n/utils/is-record';

import { GENERIC_HTTP, type SimService } from './sim-admin-client';
import type { WorkflowNodeResponse } from '../clients/n8n-client';

export interface NodeCredentialOption {
	type: string;
	/** The credential's `displayOptions.show`: parameter values that require it. */
	show: Record<string, unknown[]>;
}

export interface NodeVersionInfo {
	credentials: NodeCredentialOption[];
	/** Parameter defaults: a node that keeps a default does not store the value. */
	defaults: Record<string, unknown>;
}

export interface NodeTypeInfo {
	isTrigger: boolean;
	/** The trigger polls its service (Gmail Trigger, Google Sheets Trigger). */
	isPolling: boolean;
	versions: Map<number, NodeVersionInfo>;
}

export type NodeTypeIndex = Map<string, NodeTypeInfo>;

/** Indexes n8n's `/types/nodes.json` per node type and type version. */
export function indexNodeTypes(descriptions: unknown): NodeTypeIndex {
	const index: NodeTypeIndex = new Map();
	if (!Array.isArray(descriptions)) return index;
	for (const description of descriptions) {
		if (!isRecord(description) || typeof description.name !== 'string') continue;
		const info = index.get(description.name) ?? {
			isTrigger: false,
			isPolling: false,
			versions: new Map(),
		};
		const group = Array.isArray(description.group) ? description.group : [];
		info.isTrigger ||= group.includes('trigger');
		info.isPolling ||= description.polling === true;
		const credentials: NodeCredentialOption[] = [];
		for (const credential of Array.isArray(description.credentials)
			? description.credentials
			: []) {
			if (!isRecord(credential) || typeof credential.name !== 'string') continue;
			const show =
				isRecord(credential.displayOptions) && isRecord(credential.displayOptions.show)
					? credential.displayOptions.show
					: {};
			credentials.push({
				type: credential.name,
				show: Object.fromEntries(
					Object.entries(show).map(([key, values]) => [key, [values].flat()]),
				),
			});
		}
		const properties = Array.isArray(description.properties) ? description.properties : [];
		for (const version of [description.version ?? 1].flat()) {
			if (typeof version !== 'number') continue;
			// One description can hold a property once for each version, with another default.
			const defaults: Record<string, unknown> = {};
			for (const property of properties) {
				if (isRecord(property) && typeof property.name === 'string' && shownIn(property, version)) {
					defaults[property.name] ??= property.default;
				}
			}
			info.versions.set(version, { credentials, defaults });
		}
		index.set(description.name, info);
	}
	return index;
}

/** Whether one `@version` condition of a display rule holds: a number, or `{ _cnd: { gte: 2 } }`. */
function versionMatches(condition: unknown, version: number): boolean {
	if (!isRecord(condition) || !isRecord(condition._cnd)) return condition === version;
	const [[operator, target] = []] = Object.entries(condition._cnd);
	if (typeof target !== 'number') return true;
	const tests: Record<string, boolean> = {
		eq: version === target,
		not: version !== target,
		gte: version >= target,
		lte: version <= target,
		gt: version > target,
		lt: version < target,
	};
	return tests[operator ?? ''] ?? true;
}

/** Whether a property exists in a type version, by the `@version` condition of its display options. */
function shownIn(property: Record<string, unknown>, version: number): boolean {
	const options = isRecord(property.displayOptions) ? property.displayOptions : {};
	const conditions = (rule: unknown): unknown[] | undefined =>
		isRecord(rule) && rule['@version'] !== undefined ? [rule['@version']].flat() : undefined;
	const show = conditions(options.show);
	const hide = conditions(options.hide);
	if (show && !show.some((condition) => versionMatches(condition, version))) return false;
	return !hide?.some((condition) => versionMatches(condition, version));
}

/** The description of a node's type version; the newest one when n8n no longer has that version. */
export function versionInfo(
	info: NodeTypeInfo | undefined,
	typeVersion: number | undefined,
): NodeVersionInfo | undefined {
	if (!info) return undefined;
	const exact = typeVersion === undefined ? undefined : info.versions.get(typeVersion);
	return exact ?? info.versions.get(Math.max(...info.versions.keys()));
}

/** Whether the node's parameters (or their defaults) require a credential, ignoring `skip`. */
function requires(
	option: NodeCredentialOption,
	node: WorkflowNodeResponse,
	defaults: Record<string, unknown>,
	skip?: string,
): boolean {
	return Object.entries(option.show).every(([key, expected]) => {
		const name = key.replace(/^\//, '');
		if (name === skip) return true;
		// No credential of a node uses a condition object today; one counts as met.
		const actual = node.parameters?.[name] ?? defaults[name];
		return expected.some((value) => isRecord(value) || value === actual);
	});
}

/** How to get an n8n credential of one type from the AI Gym. */
export interface CredentialSource {
	service: SimService;
	request: Record<string, unknown>;
}

/** What narrows the choice when more than one service issues a credential type (`aws`, `googleApi`). */
export interface CredentialSourceHint {
	/** The node that uses the credential: a service that names the node as its own comes first. */
	nodeType?: string;
	/** Services to prefer: the ones a run has accounts on. */
	services?: string[];
}

export interface SimCatalog {
	/**
	 * The service of a host. Several services can share one (`graph.facebook.com`): one of
	 * `preferred` comes first. With `issues`, only a service that issues that credential type.
	 */
	serviceForHost(host: string, preferred?: string[], issues?: string): SimService | undefined;
	credentialSource(type: string, hint?: CredentialSourceHint): CredentialSource | undefined;
	/** The services that issue a credential type, in ranked order. */
	issuers(type: string): SimService[];
	/** The service that answers a host from seeded routes when no vendor service covers the host. */
	generic?: SimService;
}

export function hostMatches(pattern: string, host: string): boolean {
	if (pattern.startsWith('*.')) return host.endsWith(pattern.slice(1)) || host === pattern.slice(2);
	return host === pattern;
}

/** Indexes the discovered services by host and by the n8n credential types they issue. */
export function buildCatalog(services: SimService[]): SimCatalog {
	// Shared hosts and credential types (googleapis.com, googleSheetsOAuth2Api): a dedicated
	// service beats a combined one (google-sheets over google), so the one with fewer hosts wins.
	const ranked = [...services].sort((a, b) => a.hosts.length - b.hosts.length);
	// One source for each service that issues the type, in ranked order.
	const sources = new Map<string, CredentialSource[]>();
	for (const service of ranked) {
		for (const info of service.credentialInfo) {
			if (!info.n8nType) continue;
			const list = sources.get(info.n8nType) ?? [];
			// A tenant spans every service, so the request names the service.
			const source = { service, request: { service: service.slug, credential: info.id } };
			const own = list.findIndex((s) => s.service === service);
			if (own === -1) list.push(source);
			else if (info.isDefault) list[own] = source;
			sources.set(info.n8nType, list);
		}
	}
	return {
		generic: services.find((s) => s.slug === GENERIC_HTTP),
		serviceForHost: (host, preferred, issues) => {
			const h = host.toLowerCase();
			const matches = ranked.filter(
				(s) =>
					s.hosts.some((pattern) => hostMatches(pattern, h)) &&
					(issues === undefined || !!sources.get(issues)?.some((source) => source.service === s)),
			);
			return matches.find((s) => preferred?.includes(s.slug)) ?? matches[0];
		},
		issuers: (type) => (sources.get(type) ?? []).map((s) => s.service),
		// Several services can issue one type: every AWS service issues `aws`. The node says
		// which one it calls. The fewest hosts alone would give an S3 node to another service.
		credentialSource: (type, hint) => {
			const list = sources.get(type) ?? [];
			const nodeType = hint?.nodeType?.replace(/Tool$/, '');
			const preferred = (sources: CredentialSource[]) =>
				sources.find((s) => hint?.services?.includes(s.service.slug));
			const named = nodeType ? list.filter((s) => s.service.nodeTypes?.includes(nodeType)) : [];
			return preferred(named) ?? named[0] ?? preferred(list) ?? list[0];
		},
	};
}

/**
 * What answers a node's requests in a run: nothing (`internal`: the node calls no service),
 * a simulated service, or the LLM mock (`mocked`), as in mock mode. A `mocked` node that
 * calls a simulated service names it: the run then leaves that whole service to the mock.
 */
export type NodeCoverage =
	| { kind: 'internal' }
	| {
			kind: 'service';
			service: SimService;
			credentialType?: string;
			/** Parameters that make the node sign in with `credentialType`. */
			signIn?: Record<string, string>;
			/** Simulate the node only when the run has data for it: a generic credential, or a host of the generic service. */
			withDataOnly?: true;
			/** The host of a node on the generic HTTP service: the run needs a seeded route for it. */
			host?: string;
	  }
	| { kind: 'mocked'; reason: string; service?: SimService };

/** Nodes that call the URL in their parameters. On any other node, a `url` parameter is data. */
const URL_NODE = /^n8n-nodes-base\.(httpRequest|graphql)(Tool)?$/;

/**
 * The static host of the URL a node calls: `undefined` when the node calls no URL of its own,
 * `null` when the URL is computed at run time.
 */
export function staticHost(node: WorkflowNodeResponse): string | undefined | null {
	if (!URL_NODE.test(node.type)) return undefined;
	const params = node.parameters ?? {};
	const raw = typeof params.url === 'string' ? params.url : params.endpoint;
	if (typeof raw !== 'string' || raw.trim() === '') return undefined;
	const url = raw.trim().replace(/^=/, '');
	// Also one expression that starts with the URL as a text: {{ 'https://api.acme.com/v1/' + $json.id }}
	const match = /^(?:\{\{\s*['"`])?https?:\/\/([a-z0-9.-]+)(?=[:/?#]|$)/i.exec(url);
	return match ? match[1].toLowerCase() : null;
}

const GENERIC_AUTH_TYPES = new Set([
	'httpBasicAuth',
	'httpBearerAuth',
	'httpCustomAuth',
	'httpDigestAuth',
	'httpHeaderAuth',
	'httpMultipleHeadersAuth',
	'httpQueryAuth',
	'httpTemplatedCustomAuth',
]);

const credentialTypesByIndex = new WeakMap<NodeTypeIndex, Set<string>>();

/** Every credential type that some node type of the index takes. */
function knownCredentialTypes(nodeTypes: NodeTypeIndex): Set<string> {
	let known = credentialTypesByIndex.get(nodeTypes);
	if (!known) {
		known = new Set(
			[...nodeTypes.values()].flatMap((info) =>
				[...info.versions.values()].flatMap((v) => v.credentials.map((c) => c.type)),
			),
		);
		credentialTypesByIndex.set(nodeTypes, known);
	}
	return known;
}

/**
 * How an HTTP Request node with a generic credential signs in to a simulated service: with a
 * generic credential that the service issues, else with a credential type of the service that
 * n8n knows. `undefined` when the service issues neither.
 */
function httpSignIn(
	service: SimService,
	genericAuthType: unknown,
	nodeTypes: NodeTypeIndex,
): { credentialType: string; signIn: Record<string, string> } | undefined {
	const issued = service.credentialInfo.flatMap((c) =>
		c.n8nType ? [{ type: c.n8nType, isDefault: c.isDefault }] : [],
	);
	const generic =
		issued.find((c) => c.type === genericAuthType) ??
		issued.find((c) => GENERIC_AUTH_TYPES.has(c.type));
	if (generic) return { credentialType: generic.type, signIn: { genericAuthType: generic.type } };
	const known = knownCredentialTypes(nodeTypes);
	const usable = issued.filter((c) => known.has(c.type));
	const predefined = usable.find((c) => c.isDefault) ?? usable[0];
	if (!predefined) return undefined;
	return {
		credentialType: predefined.type,
		signIn: { authentication: 'predefinedCredentialType', nodeCredentialType: predefined.type },
	};
}

/** Which simulated service a node needs and the credential to give it, or why the LLM mock answers it. */
export function classifyNode(
	node: WorkflowNodeResponse,
	nodeTypes: NodeTypeIndex,
	catalog: SimCatalog,
	/** The services that the case has data for: they come first when several services fit a node. */
	withData: string[] = [],
): NodeCoverage {
	// The eval instance answers the model calls of AI chains and agents itself.
	if (/^@n8n\/n8n-nodes-langchain\.(lm|embeddings)/.test(node.type)) return { kind: 'internal' };
	const params = node.parameters ?? {};
	const info = nodeTypes.get(node.type.replace(/Tool$/, '')) ?? nodeTypes.get(node.type);
	const host = staticHost(node);

	// A computed URL: the run's request guard decides when the node sends the request. A
	// predefined credential type still names the service, so the node signs in to it.
	if (host === null) {
		const type =
			params.authentication === 'predefinedCredentialType' ? params.nodeCredentialType : undefined;
		const issuers = typeof type === 'string' ? catalog.issuers(type) : [];
		// Every AWS service issues `aws`: without data for one of them, only the URL says which.
		const service =
			issuers.find((s) => withData.includes(s.slug)) ??
			(issuers.length === 1 ? issuers[0] : undefined);
		return service && typeof type === 'string' && !service.modelProvider
			? { kind: 'service', service, credentialType: type }
			: { kind: 'internal' };
	}
	if (host !== undefined) {
		const service = catalog.serviceForHost(host, withData);
		if (!service) {
			// No vendor covers the host. The generic service answers it when the run has a route for it.
			return catalog.generic
				? { kind: 'service', service: catalog.generic, withDataOnly: true, host }
				: { kind: 'mocked', reason: `no simulated service for ${host}` };
		}
		if (service.modelProvider) return { kind: 'mocked', reason: 'the eval answers AI model calls' };
		// No data written before the build has the result fields that the workflow asks for.
		if (service.slug === 'parallel' && /\boutput_schema\W*:/.test(JSON.stringify(params))) {
			return {
				kind: 'mocked',
				reason: 'the workflow defines the result fields of the research task',
				service,
			};
		}
		if (params.authentication === 'predefinedCredentialType') {
			const type = typeof params.nodeCredentialType === 'string' ? params.nodeCredentialType : '';
			const issuer = catalog.serviceForHost(host, withData, type);
			if (!issuer) {
				return {
					kind: 'mocked',
					reason: `the simulation issues no ${type} credential for ${host}`,
					service,
				};
			}
			if (issuer.modelProvider) {
				return { kind: 'mocked', reason: 'the eval answers AI model calls', service: issuer };
			}
			return { kind: 'service', service: issuer, credentialType: type };
		}
		if (params.authentication === 'genericCredentialType') {
			// The user's own key does not open the simulated account. The node signs in with a
			// credential that the service issues: how it signs in changes, what it sends does not.
			const signIn = httpSignIn(service, params.genericAuthType, nodeTypes);
			if (!signIn) {
				return { kind: 'mocked', reason: `generic credential on a call to ${host}`, service };
			}
			return { kind: 'service', service, ...signIn, withDataOnly: true };
		}
		return { kind: 'service', service };
	}

	const entry = versionInfo(info, node.typeVersion);
	const options = entry?.credentials ?? [];
	const defaults = entry?.defaults ?? {};
	const required = options.filter((o) => requires(o, node, defaults));
	if (required.length === 0) return { kind: 'internal' };
	const chosen = Object.keys(node.credentials ?? {});
	const issuable = (list: NodeCredentialOption[]) =>
		list.filter((o) => catalog.credentialSource(o.type));
	const best = (list: NodeCredentialOption[]) =>
		issuable(list).find((o) => chosen.includes(o.type)) ?? issuable(list)[0];
	// How the user signs in does not change what the workflow does: another
	// authentication method the simulation issues is a fair substitute.
	const byAuthentication = options.filter(
		(o) => o.show.authentication && requires(o, node, defaults, 'authentication'),
	);
	const pick = best(required) ?? best(byAuthentication);
	if (!pick) {
		return {
			kind: 'mocked',
			reason: `the simulation issues none of ${required.map((o) => o.type).join(', ')} (${node.type})`,
		};
	}
	const source = catalog.credentialSource(pick.type, { nodeType: node.type, services: withData });
	if (!source) return { kind: 'mocked', reason: `no source for ${pick.type}` };
	if (source.service.modelProvider) {
		return { kind: 'mocked', reason: 'the eval answers AI model calls' };
	}
	const switched = !required.includes(pick);
	const authValue = switched ? pick.show.authentication?.[0] : undefined;
	return {
		kind: 'service',
		service: source.service,
		credentialType: pick.type,
		...(typeof authValue === 'string' ? { signIn: { authentication: authValue } } : {}),
	};
}
