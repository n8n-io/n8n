/**
 * Conformance of a provider with its golden file. The reference Gym (`@n8n/ai-gym`) records each
 * golden file with `scripts/record-golden.mjs`; the header of the file names its package and
 * version. A provider runs its cases against this Gym, and each reply must flatten to the paths
 * of its golden reply. Each known, accepted difference is an explicit entry with a reason: the
 * matching itself stays strict.
 */

/** The part of a Gym that the conformance run uses. The reference Gym and this Gym both have it. */
export interface ConformanceGym {
	createTenant(options: { id: string }): Promise<ConformanceTenant>;
}

export interface ConformanceTenant {
	/** The reference Gym only: fills the default world of a service. */
	seed?(service: string, payload: Record<string, unknown>): Promise<unknown>;
	state?(service: string): Promise<Record<string, unknown>>;
	mintCredential(service: string): Promise<Record<string, unknown>>;
	requestHandler(options: { services: string[] }): (request: {
		method: string;
		url: string;
		headers: Record<string, string>;
		body: unknown;
	}) => Promise<ConformanceReply | undefined>;
	destroy(): Promise<unknown>;
}

export interface ConformanceReply {
	statusCode: number;
	headers?: Record<string, string | string[]>;
	body: unknown;
}

/** What a case can read: the tenant, and the values that earlier cases kept. */
export interface CaseContext {
	tenant: ConformanceTenant;
	memo: Record<string, unknown>;
}

export interface ConformanceCase {
	/** Unique in the provider. The golden file and the allow-list use it. */
	name: string;
	/** The slug of the service that the case calls. */
	service: string;
	method: string;
	url: string | ((context: CaseContext) => string | Promise<string>);
	headers?: Record<string, string>;
	/** Headers that read the memo, for example a token that an earlier case got. */
	headersOf?: (memo: Record<string, unknown>) => Record<string, string>;
	body?: unknown;
	/** A body that reads the memo. */
	bodyOf?: (memo: Record<string, unknown>) => unknown;
	/** Send no token of the tenant. */
	noAuth?: boolean;
	/** Keeps a value of the reply for a later case. */
	keep?: (body: unknown, memo: Record<string, unknown>) => void;
	/** Paths whose value each Gym derives from its own counters, for example a new channel ID. */
	mask?: RegExp[];
}

/**
 * `plain`: each tenant as n8n opens it. `seeded`: the reference tenant first got its default world
 * of each service with `tenant.seed(service, {})`. This Gym has no seed step, so it runs the
 * same way in both modes.
 */
export type ConformanceMode = 'plain' | 'seeded';

export const CONFORMANCE_MODES: readonly ConformanceMode[] = ['plain', 'seeded'];

export interface RecordedReply {
	name: string;
	/** `false` for no reply, a 501, or a call that threw: n8n reports each as a simulator gap. */
	served: boolean;
	status: number | 'none' | 'throws';
	/** The flattened reply, masked. Empty when the call is not served. */
	paths: Record<string, string>;
}

export interface GoldenFile {
	/** Which Gym produced the file, and how. */
	header: {
		producedBy: string;
		platform: string;
		node: string;
		recordedAt: string;
		masking: string;
	};
	services: string[];
	/** The modes of the provider (see `ProviderConformance.modes`). */
	modes: Partial<Record<ConformanceMode, RecordedReply[]>>;
}

/** A known difference from the golden file that is accepted, with the reason. */
export interface AllowedDifference {
	/** Omit for both modes. */
	mode?: ConformanceMode;
	/** The names of the cases. */
	calls: string[];
	/** The paths that may differ. Omit for the whole reply of the call. */
	path?: RegExp;
	reason: string;
}

export interface ProviderConformance {
	/** The services of the provider, in one tenant, in this order of credentials. */
	services: string[];
	cases: ConformanceCase[];
	allowed: AllowedDifference[];
	/**
	 * The modes to record and compare. Omit for both. Use `['seeded']` when the reference Gym
	 * mints a credential of the service only after its seed.
	 */
	modes?: readonly ConformanceMode[];
}

export function modesOf(provider: ProviderConformance): readonly ConformanceMode[] {
	return provider.modes ?? CONFORMANCE_MODES;
}

const VOLATILE = [
	/^\d{9,11}\.\d{6}$/, // Slack ts
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, // UUID
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/, // ISO time
	/^(xoxb|xoxp|lin_api|ya29\.|1\/\/0)_?-?/, // token
];

/** A spreadsheet ID of either Gym, also inside a URL: each Gym derives it from its tenant ID. */
const DOC_ID = /\b1[0-9A-Za-z]{32}\b/g;

const VOLATILE_KEYS = new Set([
	'next_cursor',
	'cursor',
	'created',
	'updated',
	// The creation time of a channel again, for its topic and purpose.
	'last_set',
	'date_create',
	'gitBranchName',
	'requestId',
]);

export const MASKING_RULES =
	'Masked as <masked>: Slack timestamps, UUIDs, ISO times, tokens, and the keys next_cursor, cursor, created, updated, last_set, date_create, gitBranchName and requestId. Spreadsheet IDs become <doc-id>. A case can mask more paths (new Slack channel IDs). MCP tool lists are keyed by tool name, and JSON in an MCP text result is compared field by field (#json).';

/** A list of MCP tools is compared tool by tool, by name, not by position. */
function normalize(body: unknown): unknown {
	if (!isRecord(body) || !isRecord(body.result)) return body;
	const tools = body.result.tools;
	if (!Array.isArray(tools)) return body;
	const keyed = Object.fromEntries(
		tools.map((tool) => [isRecord(tool) ? String(tool.name) : '', tool]),
	);
	return { ...body, result: { ...body.result, tools: keyed } };
}

function flatten(value: unknown, path: string, out: Map<string, string>): void {
	if (Array.isArray(value)) {
		if (value.length === 0) out.set(path, '[]');
		value.forEach((item, index) => flatten(item, `${path}[${index}]`, out));
		return;
	}
	if (isRecord(value)) {
		const entries = Object.entries(value);
		if (entries.length === 0) out.set(path, '{}');
		for (const [key, item] of entries) {
			const childPath = path ? `${path}.${key}` : key;
			// A tool result of an MCP server is JSON in a string: compare its fields.
			if (key === 'text' && typeof item === 'string' && /^[[{]/.test(item)) {
				try {
					flatten(JSON.parse(item) as unknown, `${childPath}#json`, out);
					continue;
				} catch {}
			}
			flatten(item, childPath, out);
		}
		return;
	}
	const key = path.slice(path.lastIndexOf('.') + 1);
	const masked =
		VOLATILE_KEYS.has(key) || (typeof value === 'string' && VOLATILE.some((re) => re.test(value)));
	const shown = typeof value === 'string' ? value.replace(DOC_ID, '<doc-id>') : value;
	out.set(path, masked ? '<masked>' : (JSON.stringify(shown) ?? 'undefined'));
}

/** Tests a pattern from its start, also when it has the `g` or `y` flag. */
function matches(pattern: RegExp, text: string): boolean {
	pattern.lastIndex = 0;
	return pattern.test(text);
}

/** The status, the content type and the body as `path -> value`, masked. */
export function flattenReply(reply: ConformanceReply, mask: RegExp[] = []): Record<string, string> {
	const out = new Map<string, string>();
	const contentType = reply.headers?.['content-type'] ?? null;
	flatten({ status: reply.statusCode, contentType, body: normalize(reply.body) }, '', out);
	const paths: Record<string, string> = {};
	for (const [path, value] of out) {
		paths[path] = mask.some((re) => matches(re, path)) ? '<masked>' : value;
	}
	return paths;
}

const served = (reply: ConformanceReply | undefined): reply is ConformanceReply =>
	reply !== undefined && reply.statusCode !== 501;

/** Runs each case in order on one new tenant, as n8n opens it: one token and handler for each service. */
export async function runConformance(
	gym: ConformanceGym,
	provider: ProviderConformance,
	mode: ConformanceMode,
	tenantId: string,
	/** Runs after the last case, before the tenant goes. */
	afterRun?: (tenant: ConformanceTenant) => Promise<void>,
): Promise<RecordedReply[]> {
	const tenant = await gym.createTenant({ id: tenantId });
	try {
		if (mode === 'seeded' && tenant.seed) {
			for (const service of provider.services) await tenant.seed(service, {});
		}
		const auth: Record<string, Record<string, string>> = {};
		const handlers: Record<string, ReturnType<ConformanceTenant['requestHandler']>> = {};
		// A case can read the credential of a service, for example to refresh its token.
		const memo: Record<string, unknown> = {};
		for (const service of provider.services) {
			const credential = await tenant.mintCredential(service);
			memo[`credential.${service}`] = credential;
			// A Google credential of the reference Gym has no `token`, only an OAuth `access_token`.
			const token = credential.token ?? credential.access_token;
			const header = typeof credential.header === 'string' ? credential.header : 'authorization';
			const prefix = typeof credential.prefix === 'string' ? credential.prefix : 'Bearer ';
			auth[service] = { [header]: `${prefix}${String(token)}` };
			handlers[service] = tenant.requestHandler({ services: [service] });
		}
		const replies: RecordedReply[] = [];
		for (const call of provider.cases) {
			const handler = handlers[call.service];
			if (!handler)
				throw new Error(
					`The case ${call.name} calls ${call.service}, not a service of the provider.`,
				);
			let reply: ConformanceReply | undefined;
			try {
				const url = typeof call.url === 'function' ? await call.url({ tenant, memo }) : call.url;
				reply = await handler({
					method: call.method,
					url,
					headers: {
						...(call.noAuth ? {} : auth[call.service]),
						...call.headersOf?.(memo),
						...call.headers,
					},
					body: call.bodyOf ? call.bodyOf(memo) : call.body,
				});
			} catch {
				replies.push({ name: call.name, served: false, status: 'throws', paths: {} });
				continue;
			}
			call.keep?.(reply?.body, memo);
			replies.push({
				name: call.name,
				served: served(reply),
				status: reply?.statusCode ?? 'none',
				paths: served(reply) ? flattenReply(reply, call.mask) : {},
			});
		}
		await afterRun?.(tenant);
		return replies;
	} finally {
		await tenant.destroy();
	}
}

export interface ConformanceDifference {
	mode: ConformanceMode;
	call: string;
	path: string;
	golden: string;
	actual: string;
}

export interface ConformanceResult {
	/** Differences that no allow-list entry accepts. Conformance needs none. */
	unexpected: ConformanceDifference[];
	/** Differences that an allow-list entry accepts. */
	accepted: ConformanceDifference[];
	/** Calls of allow-list entries that have no difference to accept. Remove them. */
	unusedAllowances: Array<{ call: string; reason: string }>;
	/** Paths compared, and of those, the ones equal to the golden file. */
	comparedPaths: number;
	matchingPaths: number;
	calls: number;
	/** Calls whose every path matches. */
	matchingCalls: number;
}

const ABSENT = '(absent)';

/** Compares the replies of this Gym with the golden replies, path by path. */
export function compareWithGolden(
	golden: GoldenFile,
	actual: Partial<Record<ConformanceMode, RecordedReply[]>>,
	allowed: AllowedDifference[],
): ConformanceResult {
	const unexplained = allowed.find((entry) => entry.reason.trim() === '');
	if (unexplained) {
		throw new Error(`The allowed difference of ${unexplained.calls.join(', ')} has no reason.`);
	}
	const result: ConformanceResult = {
		unexpected: [],
		accepted: [],
		unusedAllowances: [],
		comparedPaths: 0,
		matchingPaths: 0,
		calls: 0,
		matchingCalls: 0,
	};
	const used = new Map<AllowedDifference, Set<string>>();
	for (const mode of CONFORMANCE_MODES) {
		// A mode that neither side ran is not compared. A mode that one side lacks shows as missing calls.
		if (!golden.modes[mode] && !actual[mode]) continue;
		const goldenReplies = golden.modes[mode] ?? [];
		const mine = new Map((actual[mode] ?? []).map((reply) => [reply.name, reply]));
		const names = new Set([...goldenReplies.map((reply) => reply.name), ...mine.keys()]);
		const theirs = new Map(goldenReplies.map((reply) => [reply.name, reply]));
		for (const name of names) {
			result.calls++;
			const want = theirs.get(name);
			const got = mine.get(name);
			const wantPaths = describe(want);
			const gotPaths = describe(got);
			let callMatches = true;
			for (const path of new Set([...Object.keys(wantPaths), ...Object.keys(gotPaths)])) {
				result.comparedPaths++;
				const g = wantPaths[path] ?? ABSENT;
				const a = gotPaths[path] ?? ABSENT;
				if (g === a) {
					result.matchingPaths++;
					continue;
				}
				callMatches = false;
				const difference = { mode, call: name, path, golden: g, actual: a };
				const allowance = allowed.find(
					(entry) =>
						(entry.mode === undefined || entry.mode === mode) &&
						entry.calls.includes(name) &&
						(entry.path === undefined || matches(entry.path, path)),
				);
				if (allowance) {
					used.set(allowance, (used.get(allowance) ?? new Set()).add(name));
					result.accepted.push(difference);
				} else {
					result.unexpected.push(difference);
				}
			}
			if (callMatches) result.matchingCalls++;
		}
	}
	result.unusedAllowances = allowed.flatMap((entry) =>
		entry.calls
			.filter((call) => !used.get(entry)?.has(call))
			.map((call) => ({ call, reason: entry.reason })),
	);
	return result;
}

/** The paths of a reply, with the outcome as paths too, so a gap on one side shows. */
function describe(reply: RecordedReply | undefined): Record<string, string> {
	if (!reply) return { '(call)': 'missing' };
	return { '(served)': String(reply.served), '(status)': String(reply.status), ...reply.paths };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
