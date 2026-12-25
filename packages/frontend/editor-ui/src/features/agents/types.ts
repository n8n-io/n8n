import type { BaseResource } from '@/Interface';
import type { IconName } from '@n8n/design-system';
import type {
	AgentJsonToolConfig,
	AgentCreationState,
	AgentReasoningLevel,
	AgentSkill,
	AgentSkillReference,
	AgentTokenUsage,
} from '@n8n/api-types';
import type { Agent, ToolDescriptor, CustomToolEntry, AgentListItem } from './agent.types';
import type { TimelineTokenBreakdown } from './session-timeline.types';

export type { ToolDescriptor, CustomToolEntry, AgentSkill, AgentSkillReference };

export interface SessionTimelineMetadata {
	trigger: {
		source: string | null;
		icon: IconName;
		label: string;
	};
	totalTokens: number;
	/** Where the tokens of the saved turns went. Hovering the token total shows it. */
	usage?: TimelineTokenBreakdown & { turns: number };
	totalCost: number | null;
	/** Assistant credits that the session used. When set, the header shows it instead of the cost. */
	totalCredits?: number;
	durationLabel: string;
}

/** A send started by the panel, from the composer or a queued handoff. */
export interface AgentChatSend {
	text: string;
	isFirstMessage: boolean;
	fromQueuedMessage?: true;
	/** Register a callback for the first server acknowledgement of this request. */
	onAccepted: (callback: () => void) => void;
}

export interface AgentContinueLoadedEvent {
	sessionId: string;
	count: number;
}

export interface AgentUsageUpdate {
	sessionId: string;
	executionId: string;
	usage?: AgentTokenUsage;
	duration?: number;
	complete: boolean;
}

export interface AgentFixWithAssistantFailure {
	toolCallId: string;
	toolName: string;
	toolDisplayName: string;
	error: string;
	startedAt?: number;
	endedAt?: number;
}

export interface AgentFixWithAssistantEvent {
	executionId: string;
	failures: AgentFixWithAssistantFailure[];
}

/** A preview-chat message that asks the agent to change its own setup. */
export interface AgentEditRequestEvent {
	changeRequest: string;
}

export type AgentSendToAssistantEvent = AgentFixWithAssistantEvent | AgentEditRequestEvent;

/** The saved schedule that the first message of a Preview session tests. */
export interface AgentScheduleTest {
	taskId: string;
}

/** A message that opens a new Preview session. `scheduleTest` makes it a test of that schedule. */
export interface AgentPreviewPrompt {
	text: string;
	scheduleTest?: AgentScheduleTest;
}

/** A saved schedule to test in Preview. */
export interface AgentTaskTestRequest {
	objective: string;
	taskId: string;
	source: 'schedule' | 'schedule_modal' | 'schedule_rerun';
}

/** A saved schedule that the Test agent button offers in its menu. */
export interface AgentScheduleTestItem {
	id: string;
	name: string;
	objective: string;
}

/** The schedules the Test agent button can test, and whether one is being removed. */
export interface AgentScheduleTestTargets {
	schedules: AgentScheduleTestItem[];
	removing: boolean;
}

/**
 * Agent resource type definition.
 * This extends the ModuleResources interface to add Agent as a resource type.
 */
export type AgentResource = BaseResource &
	Agent & {
		resourceType: 'agent';
	};

/**
 * The list endpoints' projection, wrapped as a resource so the shared list
 * layout accepts it. The wrapper exists only at render time; the list cache
 * stores plain `AgentListItem` values.
 */
export type AgentListRowResource = BaseResource &
	AgentListItem & {
		resourceType: 'agent';
	};

export type AgentCreationResource = AgentResource & AgentCreationState;

// Extend the ModuleResources interface to include Agent
declare module '@/Interface' {
	interface ModuleResources {
		agent: AgentResource | AgentListRowResource;
	}
}

// Frontend-local copies of AgentSchema types from @n8n/agents

export interface AgentSchema {
	model: { provider: string | null; name: string | null; raw?: string };
	credential: string | null;
	instructions: string | null;
	tools: ToolSchema[];
	providerTools: ProviderToolSchema[];
	memory: MemorySchema | null;
	evaluations: EvalSchema[];
	guardrails: GuardrailSchema[];
	mcp: McpServerSchema[] | null;
	telemetry: TelemetrySchema | null;
	checkpoint: 'memory' | null;
	config: {
		structuredOutput: { enabled: boolean; schemaSource: string | null };
		reasoning: AgentReasoningLevel | null;
		toolCallConcurrency: number | null;
	};
}

export interface ToolSchema {
	name: string;
	description: string;
	editable: boolean;
	metadata: Record<string, unknown> | null;
	inputSchemaSource: string | null;
	outputSchemaSource: string | null;
	handlerSource: string | null;
	suspendSchemaSource: string | null;
	resumeSchemaSource: string | null;
	toMessageSource: string | null;
	requireApproval: boolean;
	needsApprovalFnSource: string | null;
	providerOptions: Record<string, unknown> | null;
	inputSchema: Record<string, unknown> | null;
	outputSchema: Record<string, unknown> | null;
	hasSuspend: boolean;
	hasResume: boolean;
	hasToMessage: boolean;
}

export interface ProviderToolSchema {
	name: string;
	source: string;
}

export interface MemorySchema {
	source: string | null;
	storage: 'memory' | 'custom';
	workingMemory: {
		type: 'structured' | 'freeform';
		schema?: Record<string, unknown>;
		template?: string;
	} | null;
}

export interface EvalSchema {
	name: string;
	description: string | null;
	type: 'check' | 'judge';
	modelId: string | null;
	credentialName: string | null;
	hasCredential: boolean;
	handlerSource: string | null;
}

export interface GuardrailSchema {
	name: string;
	guardType: string;
	strategy: string;
	position: 'input' | 'output';
	config: Record<string, unknown>;
	source: string;
}

export interface McpServerSchema {
	name: string;
	configSource: string;
}

export interface TelemetrySchema {
	source: string;
}

export type WorkflowToolRef = Extract<AgentJsonToolConfig, { type: 'workflow' }>;

export type {
	NodeToolConfig,
	AgentJsonToolConfig,
	AgentJsonToolConfig as AgentJsonToolRef,
	AgentJsonSkillConfig as AgentJsonSkillRef,
	AgentJsonConfig as AgentJsonConfigRef,
	AgentJsonMcpServerConfig,
	AgentJsonConfig,
	AgentJsonVectorStoreConfig,
	AgentVectorStoreProvider,
} from '@n8n/api-types';
