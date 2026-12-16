import type { FinishReason } from '@n8n/agents';
import type { SelfHealingResultUsage, WorkflowSuggestionBaseline } from '@n8n/api-types';
import type { User } from '@n8n/db';
import type { BuilderUsageItem, SelfHealingOutput, TraceStatus } from '@n8n/instance-ai';

import type { CandidateWorkflowResult } from './candidate-workflow';

export const SELF_HEALING_AGENT_ID = 'self-healing';

export type SelfHealingRunInput = {
	user: User;
	baseline: WorkflowSuggestionBaseline;
	configurationId: number;
	includeSubWorkflows: boolean;
	executionId: string;
};

export type SelfHealingRunResult = {
	threadId: string;
	runId: string;
	status: TraceStatus;
	finishReason?: FinishReason;
	reason?: string;
	output?: SelfHealingOutput;
	validationError?: string;
	error?: unknown;
	usage: SelfHealingResultUsage;
	/** A telemetry fact. It is not saved with the result. */
	tokenUsage?: BuilderUsageItem[];
	candidates?: {
		baseline: WorkflowSuggestionBaseline;
		compile: () => Promise<CandidateWorkflowResult>;
	}[];
};

export type SelfHealingRunLifecycle = {
	threadId: string;
	runId: string;
	/** Compile and save candidates before the runner releases the workspace. */
	onComplete: (result: SelfHealingRunResult, signal: AbortSignal) => Promise<void>;
};
