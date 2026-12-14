import { Logger } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';

import type { McpCaller } from './mcp-upstream';
import { readKey, type ReplaySession } from './replay-store';

export interface Hydrator {
	hydrate(toolName: string, args: Record<string, unknown>, result: CallToolResult): Promise<void>;
	// Optional. Copies the objects a write refers to (such as its parent) from the real service.
	hydrateWrite?(toolName: string, args: Record<string, unknown>): Promise<void>;
	// Optional. The gym answered a write. The objects it made have no real copy.
	noteWrite?(toolName: string, result: CallToolResult): void;
}

const toolError = (msg: string): CallToolResult => ({
	isError: true,
	content: [{ type: 'text', text: msg }],
});

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : 'unknown error');

export class GuardRouter {
	private gymToolNames?: Set<string>;

	constructor(
		private readonly deps: {
			upstream: McpCaller;
			gym: McpCaller;
			hydrator: Hydrator;
			readTools: ReadonlySet<string>;
			writeTools: ReadonlySet<string>;
			// The args of the call to the real service. The agent's args can ask for less than the
			// hydration needs (a field list without ids), so the real call may ask for more. The gym
			// still answers the agent's own args.
			upstreamArgs?: (name: string, args: Record<string, unknown>) => Record<string, unknown>;
			// A comparison run. A read of the baseline run is answered from the gym, see ReplaySession.
			replay?: ReplaySession;
		},
	) {}

	async listTools(): Promise<Tool[]> {
		const tools = await this.deps.upstream.listTools();
		const { readTools, writeTools } = this.deps;
		return tools.filter((t) => readTools.has(t.name) || writeTools.has(t.name));
	}

	async callTool(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
		// Only an exact read-list match is a read. Unknown tools are writes.
		if (!this.deps.readTools.has(name)) {
			log(name, 'gym');
			try {
				// A failed parent read must not block the write. The gym then answers with its own error.
				await this.deps.hydrator.hydrateWrite?.(name, args).catch(() => undefined);
				const res = await this.deps.gym.callTool(name, args);
				if (res.isError) logError(name, 'gym');
				else this.deps.hydrator.noteWrite?.(name, res);
				return res;
			} catch (e) {
				return toolError(`gym call failed: ${errMsg(e)}`);
			}
		}

		const { replay } = this.deps;
		if (replay) {
			const key = readKey(name, args);
			if (replay.recording.has(key)) {
				// The tenant holds what the baseline run read, so the gym answers without a real call.
				const recorded = await this.tryGym(name, args, 'recording');
				if (recorded) {
					replay.noteServed(key);
					return recorded;
				}
			}
			// This read goes to the real service as in a preview chat. The report shows how far the run left the baseline.
			replay.noteDeviation(key);
		}

		let gymNames: Set<string>;
		try {
			gymNames = await this.getGymToolNames();
		} catch (e) {
			return toolError(`gym unreachable: ${errMsg(e)}`);
		}
		// The gym says when it lacks a feature of a call (the SQL mode of a Notion query). Then the real
		// read and the hydration are useless: the gym can not answer, so tell the agent now.
		if (gymNames.has(name)) {
			const refused = await this.gymRefusal(name, args);
			if (refused) return refused;
		}
		let upstreamResult: CallToolResult;
		try {
			upstreamResult = await this.deps.upstream.callTool(
				name,
				this.deps.upstreamArgs?.(name, args) ?? args,
			);
		} catch (e) {
			return toolError(`upstream read failed: ${errMsg(e)}`);
		}
		if (upstreamResult.isError) {
			// An object that the agent made in the gym has no real copy. The gym may know it.
			const fromGym =
				failedInTool(upstreamResult) && gymNames.has(name)
					? await this.tryGym(name, args)
					: undefined;
			if (fromGym) return fromGym;
			log(name, 'upstream');
			return upstreamResult;
		}
		if (!gymNames.has(name)) {
			log(name, 'upstream (gym lacks tool)');
			return upstreamResult;
		}
		try {
			await this.deps.hydrator.hydrate(name, args, upstreamResult);
			const res = await this.deps.gym.callTool(name, args);
			if (res.isError) logError(name, 'gym');
			log(name, 'upstream+hydrate+gym');
			return res;
		} catch (e) {
			return toolError(`hydrate or gym read failed: ${errMsg(e)}`);
		}
	}

	// The gym error of a read that uses a feature that the gym lacks, or undefined. A read changes nothing,
	// so the gym may see it first. Any other gym error (such as an object not found yet) is not a refusal.
	private async gymRefusal(
		name: string,
		args: Record<string, unknown>,
	): Promise<CallToolResult | undefined> {
		try {
			const res = await this.deps.gym.callTool(name, args);
			if (!res.isError || !GYM_LACKS_FEATURE.test(textOf(res))) return undefined;
			log(name, 'rejected (the gym lacks this feature)');
			return res;
		} catch {
			return undefined;
		}
	}

	// The gym answer of a read, or undefined when the gym fails or has no such object.
	private async tryGym(
		name: string,
		args: Record<string, unknown>,
		route = 'gym (real read found nothing)',
	): Promise<CallToolResult | undefined> {
		try {
			const res = await this.deps.gym.callTool(name, args);
			if (res.isError) return undefined;
			log(name, route);
			return res;
		} catch {
			return undefined;
		}
	}

	private async getGymToolNames(): Promise<Set<string>> {
		if (!this.gymToolNames) {
			this.gymToolNames = new Set((await this.deps.gym.listTools()).map((t) => t.name));
		}
		return this.gymToolNames;
	}
}

// What the gym says when a call uses a feature that its build does not have.
export const GYM_LACKS_FEATURE = /not available in the gym/i;

const textOf = (res: CallToolResult): string =>
	res.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join(' ');

// The real service answered the call with a tool error (an object it does not know, a bad reference).
// Transport and HTTP failures (limits, auth, outages) are thrown, not returned, so they stay as they are.
const failedInTool = (res: CallToolResult): boolean => res.isError === true;

// Log that a tool call failed. The error text can hold data of the user, so it stays out of the log.
function logError(tool: string, route: string): void {
	Container.get(Logger).warn(`mcp-guard ${tool} -> ${route} failed`);
}

// Log tool name and route only. Never log args or tokens.
function log(tool: string, route: string): void {
	Container.get(Logger).info(`mcp-guard ${tool} -> ${route}`);
}
