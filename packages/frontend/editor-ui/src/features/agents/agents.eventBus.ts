import { createEventBus } from '@n8n/utils/event-bus';
import type { InstanceAiCredentialContext } from '@/app/composables/useInstanceAiEditorCapability';
import type { InjectionKey } from 'vue';

export const WORKFLOW_PUBLISH_HELP_ACCEPTED_KEY: InjectionKey<() => void> = Symbol();

export interface AgentCredentialHelpRequest {
	projectId: string;
	agentId: string;
	credential: InstanceAiCredentialContext;
	handle?: () => Promise<boolean>;
}

export interface AgentWorkflowPublishHelpRequest {
	projectId: string;
	agentId: string;
	workflow: {
		id: string;
		name: string;
	};
	onAccepted?: () => void;
	handle?: () => Promise<boolean>;
}

export interface AgentUpdatedEvent {
	/** The written agent, when known — lets caches invalidate narrowly. */
	agentId?: string;
	/** Identifies the emitting surface, so a surface can ignore its own writes. */
	source?: string;
}

export interface AgentOpenVersionHistoryRequest {
	projectId: string;
	agentId: string;
}

export interface AgentsEventBusEvents {
	/** Fired when an agent's config, skills, name or metadata are written */
	agentUpdated: AgentUpdatedEvent | undefined;
	/** The global credential modal cannot inject the mounted Agent builder. */
	credentialHelpRequested: AgentCredentialHelpRequest;
	/** The workflow tool modal cannot inject the mounted Agent builder. */
	workflowPublishHelpRequested: AgentWorkflowPublishHelpRequest;
	/** Requests the mounted Agent builder to open its version history drawer. */
	openVersionHistory: AgentOpenVersionHistoryRequest;
}

export const agentsEventBus = createEventBus<AgentsEventBusEvents>();
