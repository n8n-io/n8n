import type { ModelUsageUnits } from './units';

/** What made a model call. */
export type ModelCallerType = 'node' | 'agent' | 'instance-ai' | 'unknown';

/** Who pays for a model call: an n8n credential, or n8n when it manages the key. */
export type ModelUsageCredential = { id: string } | { managedBy: 'aiGateway' | 'assistant' };

/** Who made a model call. */
export interface ModelCallContext {
	callerType: ModelCallerType;
	workflowId?: string;
	executionId?: string;
	/** Mode of the run that started the work: manual, trigger, webhook, evaluation, ... */
	executionMode?: string;
	nodeName?: string;
	nodeType?: string;
	agentId?: string;
	threadId?: string;
	projectId?: string;
	userId?: string;
	/** The credential of every call in the scope, when they all share one. A call's own wins. */
	credential?: ModelUsageCredential;
}

/** One model call as a capture point reports it. */
export interface ModelUsage {
	provider: string;
	/** The model that answered, as the response reports it. */
	model: string;
	/** The provider's own response ID, for example `chatcmpl-...` or `msg_...`. */
	providerResponseId?: string;
	/** All input tokens, cached ones included. */
	inputTokens: number;
	/** All output tokens, reasoning included. */
	outputTokens: number;
	/** Reasoning tokens. Part of `outputTokens`. */
	reasoningTokens?: number;
	cacheReadTokens?: number;
	cacheWriteTokens?: number;
	/** Cache writes with the long (1 hour) lifetime, which cost more. Part of `cacheWriteTokens`. */
	cacheWriteLongTtlTokens?: number;
	/** The counts are estimated, because the response reported no usage. */
	usageEstimated?: boolean;
	units?: ModelUsageUnits;
	startedAt?: Date;
	finishedAt: Date;
	/** The capture point that saw the call. For diagnostics only, not shown to users. */
	capturedBy?: 'langchain' | 'ai-sdk' | 'http';
	/** The credential of this call. It wins over the credential of the scope. */
	credential?: ModelUsageCredential;
}

/**
 * One model call, ready to store. Plain data, so a record can travel as JSON, for example from a
 * remote data plane to the control plane. JSON turns the `Date` fields into ISO strings, so the
 * receiver turns them back into dates.
 */
export interface ModelUsageRecord extends ModelUsage {
	/** Call identity: the same provider call always gets the same ID. */
	id: string;
	context: ModelCallContext;
}

/** Receives every reported call. The host sets it at startup. */
export interface ModelUsageSink {
	/** Must not block and must not throw. */
	write(record: ModelUsageRecord): void;
}
