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

export interface AgentsEventBusEvents {
	/** Fired when an agent's config, skills, name or metadata are written */
	agentUpdated: AgentUpdatedEvent | undefined;
	/** Opens the version history panel for a mounted agent builder */
	openVersionHistory: { agentId: string };
	/** The global credential modal cannot inject the mounted Agent builder. */
	credentialHelpRequested: AgentCredentialHelpRequest;
	/** The workflow tool modal cannot inject the mounted Agent builder. */
	workflowPublishHelpRequested: AgentWorkflowPublishHelpRequest;
	/**
	 * A budget notice's Guardrails link clicked while the builder for this agent
	 * is already open — a same-URL navigation would be dropped as redundant.
	 */
	budgetFocusRequested: { agentId: string };
}

export const agentsEventBus = createEventBus<AgentsEventBusEvents>();
