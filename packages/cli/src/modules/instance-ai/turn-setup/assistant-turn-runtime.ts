import type { ObservationLogObserverMemory, Workspace } from '@n8n/agents';
import type {
	InstanceAiAutoApprovalDecider,
	InstanceAiPromptConfiguration,
	InstanceAiSetupItem,
} from '@n8n/api-types';
import type {
	BuilderUsageItem,
	CreateInstanceAgentOptions,
	DomainAccessTracker,
	InstanceAiContext,
	InstanceAiEventBus,
	RunningTaskSummary,
	OrchestrationContext,
	SandboxConfig,
} from '@n8n/instance-ai';

import type { SystemAgentCloudBrowserJobState } from '@/modules/agents/system-agents/system-agent.types';

import type { InstanceAiCloudBrowserTaskService } from '../browser/instance-ai-cloud-browser-task.service';
import type { TemporaryWorkflowMarkers } from '../temporary-workflow-markers';

/** A task that the `<running-tasks>` block shows. */
export interface AssistantRunningTask extends RunningTaskSummary {
	/** What the task does in the cloud browser now, when it uses one. */
	cloudBrowserState?: SystemAgentCloudBrowserJobState;
}

/** The thread memory that the turn setup reads and the agent writes. */
export type AssistantTurnMemory = ObservationLogObserverMemory;

/** Turn settings that the runtime keeps for one thread between turns. */
export interface AssistantTurnState {
	getPromptVersion(): string | undefined;
	setPromptConfiguration(configuration: InstanceAiPromptConfiguration): void;
	setSetupPanelEnabled(enabled: boolean): void;
	/** Whether the client renders the Browser Use entry. */
	getBrowserUseAvailable(): boolean | undefined;
	/** The observer threshold that the thread sets, if any. */
	getObserverThresholdTokens(): number | undefined;
}

/**
 * What the shared turn setup needs from the runtime that runs the turn. The
 * runtime builds one for each run, bound to its thread and run.
 *
 * Exists while the current Assistant runtime and Assistant v2 run side by
 * side. Inline it into the v2 provider when the current runtime is removed.
 */
export interface AssistantTurnRuntime
	extends Pick<
			OrchestrationContext,
			'touchRun' | 'cancelBackgroundTask' | 'sendCorrectionToTask' | 'touchBackgroundTask'
		>,
		Pick<
			InstanceAiContext,
			| 'browserCredentialSetup'
			| 'onArtifactChanged'
			| 'recordWorkflowCodeSnapshot'
			| 'markWorkflowSetupHandled'
		>,
		Pick<CreateInstanceAgentOptions, 'checkpointStore' | 'onMemoryTaskEvent'> {
	memory: AssistantTurnMemory;
	/** The memory resource that owns the thread. The setup refuses a thread of another resource. */
	resourceId: string;
	/** The working project of the thread. */
	getProjectId(): Promise<string | undefined>;
	eventBus: InstanceAiEventBus;
	turnState: AssistantTurnState;
	/** Per-user "always allow" grants on the thread. */
	sessionGrants: {
		load(): Promise<Set<string>>;
		grant(key: string): Promise<void>;
		revoke(key: string): Promise<void>;
	};
	/** Receives the domain-access tracker that the setup creates for this run. */
	onDomainAccessTracker(tracker: DomainAccessTracker): void;
	/** The thread's persisted setup-panel snapshots, oldest first. */
	readSetupItemsSnapshots(): Promise<Array<{ workflowId: string; items: InstanceAiSetupItem[] }>>;
	/**
	 * Shows the thread's workflow tasks again after the workflow loop changed.
	 * Without it, the workflow loop state is stored but the checklist is not updated.
	 */
	syncWorkflowTasks?(): Promise<void>;
	sandbox: {
		resolveConfig(): Promise<SandboxConfig>;
		getOrCreateWorkspace(context: InstanceAiContext): Promise<Workspace | undefined>;
	};
	/**
	 * Where the Assistant keeps its temporary workflows. Without it, the
	 * workflow tools use the temporary workflow table of the current runtime.
	 */
	temporaryWorkflowMarkers?: TemporaryWorkflowMarkers;
	/** Detached background tasks of the thread that still run. */
	getRunningBackgroundTasks?(): Promise<AssistantRunningTask[]>;
	/** Records the tokens of the helper and approval judge calls of the run as Assistant usage. */
	recordModelUsage?: (usage: BuilderUsageItem[]) => void;
	/** Records an action that Auto mode approved, so the user saw no card, as Assistant usage. */
	recordAutoApproval?: (approval: {
		toolName: string;
		decidedBy: InstanceAiAutoApprovalDecider;
	}) => void;
	/** Starts browser tasks on the cloud browser, when the instance has it. */
	cloudBrowser?: {
		isAvailable(): Promise<boolean>;
		startTask: InstanceAiCloudBrowserTaskService['startTask'];
	};
}
