import { Logger } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import type { HttpIdMap, HttpVendorProfile } from './http-profiles';
import {
	decodeSegment,
	looksLikeId,
	NO_BODY_STATUS,
	toToolCall,
	type HttpToolArgs,
} from './http-tool-caller';
import type { McpCaller } from './mcp-upstream';
import type { CapturedRequest } from './network';
import {
	currentRequestContext,
	runWithRequestContext,
	type RequestContext,
} from './request-context';
import { holdsPathSecret, redactPathSecret, redactQuerySecrets } from './path-secret';
import { isReadShaped } from './request-classifier';
import { readKey, type ReplaySession } from './replay-store';
import type { Hydrator } from './router';
import { canonicalHost, vendorForRequest } from './vendor-knowledge';

export interface HttpGuardRouterDeps {
	// The real service. Only a read-shaped request reaches it.
	upstream: McpCaller;
	gym: McpCaller;
	hydrator: Hydrator;
	profile: HttpVendorProfile;
	// The ids that the gym made. Vendors of one tenant share them. Without this, the router keeps its own.
	gymIds?: Set<string>;
	// The refs of the seed with the ids that the gym made. Needed for a profile with `idMap`.
	refs?: () => Promise<Record<string, string>>;
	// Facts about the gym tenant for `profile.toGym` (the ids that the gym made).
	gymFacts?: () => Promise<Record<string, string>>;
	// A comparison run. A read of the baseline run is answered from the gym, see ReplaySession.
	replay?: ReplaySession;
}

const refusal = (status: number, text: string): Response => new Response(text, { status });

// A 401, 403 or 5xx of a real read goes back to the node. A 404 stays with the gym: the id can be its own.
const isPassedBack = (status: unknown): boolean =>
	typeof status === 'number' && (status === 401 || status === 403 || status >= 500);

const textOf = (res: CallToolResult): string =>
	res.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');

function toResponse(res: CallToolResult): Response {
	const status = typeof res._meta?.status === 'number' ? res._meta.status : res.isError ? 500 : 200;
	const type =
		typeof res._meta?.contentType === 'string' ? res._meta.contentType : 'application/json';
	const body = NO_BODY_STATUS.has(status) ? null : textOf(res);
	return new Response(body, { status, headers: { 'content-type': type } });
}

// `parentFolderId` names a folder that the gym made, when a message of the gym is read.
const ID_FIELD = /"(?:id|threadId|spreadsheetId|documentId|parentFolderId)"\s*:\s*"([^"]+)"/g;

// The ids that a request names in its path, query and body. An answer that only echoes them holds no id of the gym.
function namedIds(args: HttpToolArgs): Set<string> {
	const segments = args.path.split('/').map(decodeSegment);
	// A custom method follows the id: `<id>:batchUpdate`. The id alone is what the answer echoes.
	const named = new Set([...segments, ...segments.map((segment) => segment.split(':')[0])]);
	const visit = (value: unknown): void => {
		if (typeof value === 'string') named.add(value);
		else if (Array.isArray(value)) value.forEach(visit);
		else if (value !== null && typeof value === 'object') Object.values(value).forEach(visit);
	};
	visit(args.query);
	visit(args.body);
	return named;
}

/**
 * Routes the HTTP requests of one chat. A read-shaped request reads the real service, then the gym
 * gets a copy of the answer and answers. Every other request goes only to the gym. The model never
 * decides which requests may reach the real service: `isReadShaped` does.
 */
export class HttpGuardRouter {
	// Ids that the gym made. The real service does not know them.
	private readonly gymIds: Set<string>;

	constructor(private readonly deps: HttpGuardRouterDeps) {
		this.gymIds = deps.gymIds ?? new Set<string>();
	}

	async handle(incoming: CapturedRequest, signal?: AbortSignal): Promise<Response> {
		// Take a secret out of the path first. Nothing below, not a log, an error or the gym, sees it.
		const { pathSecret } = this.deps.profile;
		// The pattern and the path prefix of a vendor are two definitions. A path that the pattern misses has a secret in it.
		if (pathSecret && !holdsPathSecret(incoming.url, pathSecret)) {
			return refusal(403, 'mcp-guard: this path is not available in a preview chat');
		}
		const { url, secret } = redactPathSecret(incoming.url, pathSecret);
		const afterPath = secret === undefined ? incoming : { ...incoming, url };
		// A secret in the query goes the same way: nothing below sees it.
		const query = redactQuerySecrets(afterPath.url, this.deps.profile.querySecrets);
		const req = query.url === afterPath.url ? afterPath : { ...afterPath, url: query.url };
		const host = canonicalHost(req.url.hostname);
		const vendor = vendorForRequest(host, req.url.pathname);
		if (!vendor) return refusal(403, 'mcp-guard: this host is not available in a preview chat');

		// The real reads of the hydration use the credential and the host of this request.
		const context: RequestContext = { origin: `${req.url.protocol}//${req.url.host}`, signal };
		if (req.headers.authorization) context.authorization = req.headers.authorization;
		if (secret !== undefined) context.pathSecret = secret;
		if (Object.keys(query.secrets).length > 0) context.querySecrets = query.secrets;
		return await runWithRequestContext(context, async () => {
			const readShaped =
				!this.deps.profile.gymOnly &&
				isReadShaped(req, vendor.readPaths, vendor.graphqlPaths, vendor.strictReads);
			const { name, args } = toToolCall(req, readShaped);
			return readShaped ? await this.read(name, args) : await this.write(name, args);
		});
	}

	private async write(name: string, args: HttpToolArgs): Promise<Response> {
		const { hydrator, profile } = this.deps;
		this.log(args, 'gym');
		if (profile.hydrateWrite?.(args, this.gymIds)) {
			// A failed parent read must not block the write. The gym then answers with its own error.
			// The body of an upload holds bytes. They go to the gym only, never to the model.
			const forModel = args.path.startsWith('/upload/')
				? { ...args, body: profile.uploadBodyForModel?.(args) }
				: args;
			await hydrator.hydrateWrite?.(name, forModel).catch(() => undefined);
		}
		// An id in the answer of a write names an object that the gym made, also for a vendor with real ids.
		// An id that the request names is no such id: the answer only echoes it.
		const res = await this.callGym(name, args, true, namedIds(args));
		if (res instanceof Response) return res;
		if (!res.isError) hydrator.noteWrite?.(name, res);
		return toResponse(res);
	}

	private async read(name: string, args: HttpToolArgs): Promise<Response> {
		const { upstream, hydrator, profile, replay } = this.deps;
		const key = replay && readKey(name, args);
		if (replay && key !== undefined && replay.recording.has(key)) {
			// The tenant holds what the baseline run read, so the gym answers without a real call.
			const recorded = await this.callGym(name, args, !profile.opaqueIds);
			if (!(recorded instanceof Response) && !recorded.isError) {
				this.log(args, 'recording');
				replay.noteServed(key);
				return toResponse(recorded);
			}
		}
		// An id that the gym made names nothing in the real service. The ids of a vendor with real ids are
		// real, so every id of the path must be an id of the gym. A vendor with opaque ids can have a path
		// with other ids too, such as a range ("Sheet1!A1:C10"), so one id of the gym is enough.
		const ids = args.path.split('/').map(decodeSegment).filter(looksLikeId);
		const isGym = (id: string) => this.gymIds.has(id);
		const gymOnly = profile.opaqueIds ? ids.some(isGym) : ids.length > 0 && ids.every(isGym);
		this.log(args, gymOnly ? 'gym (an id of the gym)' : 'real read, then gym');
		// A read under an id of the gym can have a real twin without that id. Copy the real data first.
		const mirror = gymOnly ? await this.mirror(args) : undefined;
		if (!gymOnly || mirror) {
			const real = mirror ?? { name, args: profile.realRead?.(args) ?? args };
			// This read goes to the real service as in a preview chat. The report shows how far the run left the baseline.
			if (replay && key !== undefined) replay.noteDeviation(key);
			try {
				const answer = await upstream.callTool(real.name, real.args);
				if (answer.isError)
					this.warn(real.args, `real read failed with status ${String(answer._meta?.status)}`);
				// The node must see these failures. An expired token (401) makes the node refresh its credential.
				// The others (a closed API, a denied scope, a service error) are no empty result.
				if (isPassedBack(answer._meta?.status)) return toResponse(answer);
				// Any other failed real read (a 404 for an id that only the gym knows) leaves the gym to answer.
				if (
					!answer.isError &&
					profile.hydrateRead?.(real.args, safeJson(textOf(answer))) !== false
				) {
					await hydrator.hydrate(real.name, real.args, answer).catch(() => {
						Container.get(Logger).warn(`mcp-guard http hydration failed for ${real.name}`);
					});
				}
			} catch {
				Container.get(Logger).warn(`mcp-guard http real read failed for ${real.name}`);
			}
		}
		// A read of a vendor with real ids shows real ids. Only a write makes an id that the gym alone knows.
		const res = await this.callGym(name, args, !profile.opaqueIds);
		return res instanceof Response ? res : toResponse(res);
	}

	private async mirror(
		args: HttpToolArgs,
	): Promise<{ name: string; args: HttpToolArgs } | undefined> {
		const { profile, gym } = this.deps;
		if (!profile.mirrorRead) return undefined;
		const ask = async (path: string): Promise<unknown> =>
			safeJson(textOf(await gym.callTool('read_get_object', { method: 'GET', path })));
		const twin = await profile.mirrorRead(args, ask).catch(() => undefined);
		if (!twin) return undefined;
		this.log(twin, 'real read, then gym (the real twin of an id of the gym)');
		return {
			name: toToolCall(
				{ method: 'GET', url: new URL(twin.path, 'https://x'), body: undefined },
				true,
			).name,
			args: profile.realRead?.(twin) ?? twin,
		};
	}

	// Method, host and path only. Never the query, the headers or the body.
	private warn(args: HttpToolArgs, text: string): void {
		const host = new URL(currentRequestContext().origin).host;
		Container.get(Logger).warn(`mcp-guard http ${args.method} ${host}${args.path}: ${text}`);
	}

	// Method, host and path only. Never the query, the headers or the body.
	private log(args: HttpToolArgs, route: string): void {
		const host = new URL(currentRequestContext().origin).host;
		Container.get(Logger).info(`mcp-guard http ${args.method} ${host}${args.path} -> ${route}`);
	}

	private async callGym(
		name: string,
		args: HttpToolArgs,
		remember: boolean,
		skip: ReadonlySet<string> = new Set(),
	): Promise<CallToolResult | Response> {
		const { profile, gymFacts } = this.deps;
		let sent = args;
		// Ask for the facts only for a call that needs them, and report a failed ask as that.
		if (profile.toGym && gymFacts && (profile.needsGymFacts?.(args) ?? true)) {
			try {
				sent = profile.toGym(args, await gymFacts());
			} catch {
				return refusal(502, 'mcp-guard: the ids of the gym could not be read');
			}
		}
		try {
			const { refs } = this.deps;
			const idMap = refs ? profile.idMap : undefined;
			// The refs come after the hydration, so the objects of this call have their gym ids.
			const known = idMap && refs ? await refs().catch(() => ({})) : {};
			let res = await this.deps.gym.callTool(name, idMap ? idMap.toGym(sent, known) : sent);
			if (idMap) res = withRealIds(res, (json) => idMap.fromGym(json, known));
			if (remember && !res.isError) {
				for (const match of textOf(res).matchAll(ID_FIELD)) {
					if (!skip.has(match[1])) this.gymIds.add(match[1]);
				}
			}
			return res;
		} catch {
			return refusal(502, 'mcp-guard: the gym could not be reached');
		}
	}
}

/**
 * A gym caller that maps ids both ways, like `callGym` does. The hydrator replays a real call on the
 * gym to check the plan. Without the map, a real chat id is unknown to the gym and the check fails.
 */
export function withIdMap(
	gym: McpCaller,
	idMap: HttpIdMap,
	refs: () => Promise<Record<string, string>>,
): McpCaller {
	return {
		listTools: async () => await gym.listTools(),
		callTool: async (name, args) => {
			const known = await refs().catch(() => ({}));
			const sent = idMap.toGym(
				{ ...args, method: String(args.method ?? 'GET'), path: String(args.path ?? '') },
				known,
			);
			return withRealIds(await gym.callTool(name, sent), (json) => idMap.fromGym(json, known));
		},
	};
}

// The text of the result, with its JSON changed by `change`. A text that is no JSON stays as it is.
function withRealIds(res: CallToolResult, change: (json: unknown) => unknown): CallToolResult {
	return {
		...res,
		content: res.content.map((part) => {
			if (part.type !== 'text') return part;
			const json = safeJson(part.text);
			return json === undefined ? part : { ...part, text: JSON.stringify(change(json)) };
		}),
	};
}

function safeJson(text: string): unknown {
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return undefined;
	}
}
