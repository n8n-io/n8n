import { z } from 'zod';

import type { AgentPlanTaskRef } from './task-cancellation';
import { isoDateTime } from '../schemas/iso-date-time.schema';

import type { AgentBuilderOpenSuspension, AgentToolOutputFile, AgentWakeupTimerDto } from './types';

export interface AgentBackgroundJobDto {
	planTask?: AgentPlanTaskRef;
	id: string;
	title: string;
	/** Source of the background job. */
	kind: 'subagent' | 'workflow' | 'approval';
	/** The sub-agent that runs the job. Only a `subagent` job has one. */
	subAgentId?: string;
	/** The thread that the job's run uses. Only a `subagent` job has one. */
	childThreadId?: string;
	status: 'running' | 'suspended' | 'paused' | 'completed' | 'failed' | 'cancelled';
	/** The task belongs to a user stop request. */
	pauseRequested?: boolean;
	/** The next approval for this child. The parent conversation remains available. */
	approval?: AgentBuilderOpenSuspension;
	/** The action that the job waits for the user to do, for example a sign-in. Resumed like an approval. */
	userAction?: AgentBuilderOpenSuspension;
	/** ISO timestamp when the background job started. */
	startedAt: string;
	/** ISO timestamp when the background job reached a terminal status. */
	settledAt?: string;
	/** Files that the job returned. The session log shows them as thumbnails. */
	files?: AgentToolOutputFile[];
}

export interface AgentBackgroundJobSignal {
	/** No background results or unfinished plan tasks remain when this turn starts. */
	isFinal?: boolean;
	tasks: Array<
		Pick<AgentBackgroundJobDto, 'id' | 'title' | 'kind'> & {
			status: Exclude<AgentBackgroundJobDto['status'], 'running' | 'suspended' | 'paused'>;
			/** Files that the job returned. The chat shows them as thumbnails. */
			files?: AgentToolOutputFile[];
		}
	>;
}

export interface AgentBackgroundJobsResponse {
	/** Jobs in the current group while jobs run or results await delivery. */
	tasks: AgentBackgroundJobDto[];
	/** Terminal jobs whose results the parent has not consumed. */
	pendingTaskIds?: string[];
	/** Pending runtime wakeup timers scheduled for this thread. */
	pendingWakeups?: AgentWakeupTimerDto[];
}

/**
 * The payload of a background job that waits for the user to do something that only they
 * can do, for example sign in or solve a CAPTCHA. It is not a question: the job continues
 * when the user is done.
 */
export const agentUserActionSuspendSchema = z.object({
	type: z.literal('userAction'),
	/** One sentence that tells the user what to do. */
	reason: z.string(),
	/**
	 * When the job stops waiting for the user. Without it, the job waits until its checkpoint
	 * expires. It is a fixed time, so that a stop and resume does not extend it.
	 */
	expiresAt: isoDateTime().optional(),
	/**
	 * Who made the job wait. `user`: the user took control of the browser without a request, and
	 * the job waits until they give it back. Without it, the agent asked.
	 */
	requestedBy: z.enum(['agent', 'user']).optional(),
	/** The agent asked the user to sign in. The user can then save the login. */
	isLoginRequest: z.boolean().optional(),
});

export type AgentUserActionSuspendPayload = z.infer<typeof agentUserActionSuspendSchema>;

/** What the client sends when the user is done. The note goes to the agent. */
export const agentUserActionResumeSchema = z.object({
	returned: z.literal(true),
	note: z.string().max(2000).optional(),
});

export type AgentUserActionResumePayload = z.infer<typeof agentUserActionResumeSchema>;
