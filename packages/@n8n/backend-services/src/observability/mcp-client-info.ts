import { isRecord } from '@n8n/utils/is-record';

/**
 * What a client declares about itself is free text. These functions keep only known values, so that
 * a client cannot put its own text into a metric or add a new series with each request.
 */

const KNOWN_PROTOCOL_VERSIONS: ReadonlySet<string> = new Set([
	'2024-11-05',
	'2025-03-26',
	'2025-06-18',
	'2025-11-25',
	'2026-07-28',
]);

const KNOWN_CAPABILITIES: ReadonlySet<string> = new Set([
	'elicitation',
	'experimental',
	'extensions',
	'roots',
	'sampling',
	'tasks',
]);

const KNOWN_EXTENSIONS: ReadonlySet<string> = new Set([
	'io.modelcontextprotocol/enterprise-managed-authorization',
	'io.modelcontextprotocol/oauth-client-credentials',
	'io.modelcontextprotocol/skills',
	'io.modelcontextprotocol/tasks',
	'io.modelcontextprotocol/ui',
]);

const PROTOCOL_VERSION_META_KEY = 'io.modelcontextprotocol/protocolVersion';
const CLIENT_INFO_META_KEY = 'io.modelcontextprotocol/clientInfo';
const CLIENT_CAPABILITIES_META_KEY = 'io.modelcontextprotocol/clientCapabilities';

export function isKnownMcpProtocolVersion(version: string): boolean {
	return KNOWN_PROTOCOL_VERSIONS.has(version);
}

/** A known version, `other`, or undefined when the client sent none. */
export function toMcpProtocolVersion(version: string | undefined): string | undefined {
	if (!version || version === 'unknown') return undefined;
	return isKnownMcpProtocolVersion(version) ? version : 'other';
}

/** Major and minor only, because each patch release of a client would add a series. */
export function toMcpClientVersion(version: unknown): string | undefined {
	if (typeof version !== 'string') return undefined;
	return /^v?(\d{1,3}\.\d{1,3})(?:\.\d{1,6})?$/.exec(version)?.[1];
}

/** A metric attribute holds no list, so the sorted names become one text. */
function toNameList(names: string[], isKnown: (name: string) => boolean): string {
	const known = new Set(names.map((name) => (isKnown(name) ? name : 'other')));
	return known.size === 0 ? 'none' : [...known].sort().join(',');
}

export const toMcpCapabilityList = (names: string[]) =>
	toNameList(names, (name) => KNOWN_CAPABILITIES.has(name));

export const toMcpExtensionList = (names: string[]) =>
	toNameList(names, (name) => KNOWN_EXTENSIONS.has(name));

function paramsOf(body: unknown) {
	const item: unknown = Array.isArray(body) ? body[0] : body;
	const params = isRecord(item) && isRecord(item.params) ? item.params : {};
	return { params, meta: isRecord(params._meta) ? params._meta : {} };
}

/** What a client declares in its handshake: in `_meta` since 2026, and in the params before. */
export function clientDeclarationOf(body: unknown) {
	const { params, meta } = paramsOf(body);
	const info = meta[CLIENT_INFO_META_KEY] ?? params.clientInfo;
	const declared = meta[CLIENT_CAPABILITIES_META_KEY] ?? params.capabilities;
	const capabilities = isRecord(declared) ? declared : {};
	return {
		clientVersion: isRecord(info) && typeof info.version === 'string' ? info.version : undefined,
		protocolVersion: protocolVersionOf(body),
		capabilities: Object.keys(capabilities),
		extensions: isRecord(capabilities.extensions) ? Object.keys(capabilities.extensions) : [],
	};
}

/**
 * The protocol version of a request. A 2026 client sends it in `_meta`, `initialize` has it in its
 * params, and every later request of a 2025 client has it in the header.
 */
export function protocolVersionOf(body: unknown, header?: unknown): string | undefined {
	const { params, meta } = paramsOf(body);
	const candidates = [meta[PROTOCOL_VERSION_META_KEY], params.protocolVersion, header];
	return candidates.find((value): value is string => typeof value === 'string' && value !== '');
}
