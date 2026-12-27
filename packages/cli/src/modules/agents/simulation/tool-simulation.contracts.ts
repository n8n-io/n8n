import type { FetchFn, ModelConfig } from '@n8n/agents';
import type {
	ToolCallEvidence,
	ToolCallFallbackReason,
	ToolTestCapability,
	ToolTestKind,
} from '@n8n/api-types';
import { OperationalError } from '@n8n/errors';

import type { ToolActionMode } from './tool-action-classifier';

/**
 * Contract between n8n and a simulation backend. Each test chat gets one world; every request a
 * tool would send goes to it instead. A backend never sends anything real.
 *
 * A backend that cannot answer from its own state can answer with a `made_up` reply that carries
 * a `fallbackReason`, for example the AI Gym when the LLM mock answers in its place. n8n blocks the
 * call only when the reply is `unsupported` or `unavailable`. It never falls back to the real
 * service.
 */
export interface SimulationBackend {
	readonly id: SimulationBackendId;

	/** Which of the agent's tools this backend can serve. Called before a run. */
	describeTools(agent: SimulatedAgent, scope?: SimulatorScope): Promise<ToolTestCapability[]>;

	/**
	 * A test chat gets a new world after a restart or an expired cache. Throw
	 * `SimulatorUnavailableError` to tell the user why no world can open.
	 */
	openWorld(input: OpenWorldInput): Promise<SimulationWorld>;

	/**
	 * Set to `true` when a world depends on the MCP server connections of the draft. Then a test
	 * chat gets a new world when the saved connections change or its thread is removed. The
	 * backend never receives the connections. Default: off.
	 */
	readonly worldDependsOnDraftConnections?: boolean;

	/**
	 * Deletes what a world holds, for example data it copied from a real service. n8n calls it
	 * when the cached world expires (about 30 minutes after its last turn). When
	 * `worldDependsOnDraftConnections` is set, n8n also calls it when it replaces the world and
	 * when it finds on the chat's next turn that the thread was removed. It is not called at the
	 * moment a thread is removed. Best effort: n8n logs a failure and does not retry. Optional.
	 */
	closeWorld?(worldId: string): Promise<void>;

	/**
	 * The state of an open world as JSON text, so that another main can restore it. `undefined`
	 * when this backend cannot save the world. Optional.
	 */
	saveWorld?(worldId: string): Promise<string | undefined>;

	/**
	 * Whether a world that this backend opens now keeps state, so that a chat can lose it.
	 * Optional: a backend with `saveWorld` and without this method always keeps state.
	 */
	worldsKeepState?(): Promise<boolean>;

	/**
	 * Opens a world from the parsed value of `saveWorld`, under the same world ID. The world then answers
	 * as the saved world did. An older copy of the world that this main still holds closes first.
	 * `input` is the chat input that `openWorld` gets, so a restored world knows the agent and the
	 * chat as the opened world did. `firstMessage` is the message that opened the world. A world
	 * saved without it gets the message of the turn that restores it, or an empty message outside
	 * a turn. Optional, and only useful together with `saveWorld`.
	 */
	restoreWorld?(worldId: string, saved: unknown, input: OpenWorldInput): Promise<SimulationWorld>;
}

export type SimulationBackendId = 'llm-mock' | 'shared-simulation-layer';

/** What the simulator of a test chat may serve. */
export interface SimulatorScope {
	/** The AI Gym providers of the chat, for example `['slack']`. Absent: all of them. */
	providers?: string[];
	/** Absent: no model can make up a reply. */
	model?: SimulatorModel;
}

/**
 * The model that makes up replies: the model and the credential of the agent under test. A backend
 * asks for it at each use. It must not store or log the resolved model, because it holds a key.
 */
export interface SimulatorModel {
	/** Whether the user can use the model and its credential now. Calls no model. */
	isUsable(): Promise<boolean>;
	/** Checks the access of the user again. Throws when the user cannot use the model. */
	resolve(): Promise<ModelConfig>;
	fetch: FetchFn;
	/** The model gets no reasoning setting that the agent does not send. */
	plain: true;
	/** Runs model calls so that their usage counts for the agent, apart from its own runs. */
	run<T>(call: () => Promise<T>): Promise<T>;
}

export interface OpenWorldInput extends SimulatorScope {
	/** ID of the user who runs the test chat. */
	ownerId: string;
	testChatId: string;
	agent: SimulatedAgent;
	model: SimulatorModel;
	/**
	 * Aborts when the turn that opens the world stops. Then `openWorld` rejects and spends no more
	 * model tokens. The signal is for the open only: a world lives longer than the turn.
	 */
	signal?: AbortSignal;
	/** Can seed the world. */
	firstMessage: string;
	/** Set when this world replaces a world of earlier turns that the chat lost. */
	lostWorld?: WorldLostReason;
}

/**
 * Why a test chat lost the world of its earlier turns, so that it runs on a new, empty world.
 * - `world_store_unavailable`: the store of saved worlds did not answer, for example Redis is down.
 * - `world_missing`: the world expired, the store evicted it, or the instance restarted.
 * - `world_restore_failed`: the saved world was found, but this main could not open it again.
 */
export type WorldLostReason = 'world_store_unavailable' | 'world_missing' | 'world_restore_failed';

export interface SimulationWorld {
	readonly worldId: string;
	readonly backend: SimulationBackendId;

	handleRequest(request: OutboundRequest, call: ToolCallContext): Promise<SimulatedReply>;

	/**
	 * Values the world sets in the credential that n8n builds for a credential type, for example
	 * the secret the world signs its Slack events with. The values are never stored secrets.
	 * `signal` aborts when the test run stops, so the world stops the lookup.
	 */
	credentialValues?(
		credentialType: string,
		call?: { signal?: AbortSignal },
	): Promise<Record<string, string> | undefined>;
}

/**
 * The backend cannot open a world on this instance. The test chat shows the message to the user
 * as the detail of each blocked call.
 */
export class SimulatorUnavailableError extends OperationalError {}

/** Shown on a call that the model of the agent could not simulate. */
export const AGENT_MODEL_FAILED_DETAIL =
	"Couldn't simulate this tool because the agent's model didn't respond. Nothing was sent. Check the agent's model and credential, then send your message again.";

/** Shown before the run on a tool that needs the model of the agent, when the user cannot use it. */
export const AGENT_MODEL_UNUSABLE_DETAIL =
	"Simulating this tool needs the agent's model. Check the agent's model and credential.";

/**
 * A served reply must be one a real service could send. Anything else is a broken backend, so the
 * call is blocked as unavailable, not recorded as served.
 */
export function validReply(reply: SimulatedReply): SimulatedReply {
	if (reply.outcome !== 'served') return reply;
	if (!Number.isInteger(reply.status) || reply.status < 200 || reply.status > 599) {
		return {
			outcome: 'unavailable',
			detail: `The simulator sent an invalid status (${String(reply.status)}).`,
		};
	}
	if (reply.source !== 'world_state' && reply.source !== 'made_up') {
		return { outcome: 'unavailable', detail: 'The simulator sent a reply with no source.' };
	}
	return reply;
}

/** What a tool would have sent. Auth headers and secret-like values are removed. */
export type OutboundRequest =
	| {
			protocol: 'http';
			method: string;
			url: string;
			headers?: Record<string, string>;
			body?: unknown;
	  }
	| {
			/** JSON-RPC to an MCP server. Its URL can hold a key, so only its name is sent. */
			protocol: 'mcp';
			server: string;
			method: string;
			headers?: Record<string, string>;
			body?: unknown;
	  }
	| { protocol: 'web_search'; args: WebSearchArgs };

export interface WebSearchArgs {
	query: string;
	maxResults?: number;
	includeDomains?: string[];
	excludeDomains?: string[];
}

export interface ToolCallContext {
	toolCallId?: string;
	toolName: string;
	/** For example `n8n-nodes-base.slack`. */
	nodeType?: string;
	/**
	 * `write_hold` when n8n holds the call as a send or change that the user can run later.
	 * A backend that cannot tell a write from a read can use it to report `world_write`.
	 */
	actionMode?: ToolActionMode;
	/** Aborts when the run stops, so a backend can stop waiting on (and paying for) a reply. */
	signal?: AbortSignal;
	/**
	 * Set for a lookup of node settings, for example the items of a dropdown in the editor. Answer
	 * it from the state of the world only. Do not make up a reply, and do not count it as a call.
	 */
	lookup?: boolean;
}

export type SimulatedReply =
	| (ServedReply &
			(
				| { /** From seeded or earlier state. */ source: 'world_state'; fallbackReason?: never }
				| {
						/** Invented by an LLM. */
						source: 'made_up';
						/** Set when the LLM mock answered in place of the AI Gym. */
						fallbackReason?: ToolCallFallbackReason;
				  }
			))
	/** For example a 501. Shown as a simulator gap, not an agent failure. */
	| { outcome: 'unsupported'; detail?: string }
	/** Down, timed out or failed. */
	| { outcome: 'unavailable'; detail?: string };

interface ServedReply {
	outcome: 'served';
	/** What this request did. Optional: a backend that cannot tell leaves it out. */
	evidence?: ToolCallEvidence[];
	status: number;
	/** A list keeps each value apart, for example one `set-cookie` value for each cookie. */
	headers?: Record<string, string | string[]>;
	body: unknown;
}

/** No credentials. */
export interface SimulatedAgent {
	agentId: string;
	projectId: string;
	name: string;
	instructions: string;
	tools: SimulatedTool[];
}

export interface SimulatedTool {
	/** For an MCP server, the server name. */
	toolName: string;
	kind: ToolTestKind;
	description?: string;
	nodeType?: string;
	/** For an MCP server: the scheme and host of its URL. The path and query can hold a key. */
	origin?: string;
}
