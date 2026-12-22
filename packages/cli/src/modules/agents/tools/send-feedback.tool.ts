import { Tool } from '@n8n/agents/tool';
import { agentFeedbackToolInputSchema } from '@n8n/api-types';
import { z } from 'zod';

import { SEND_FEEDBACK_TOOL_NAME } from './built-in-tool-names';

/** One run can send a few distinct problems, but a loop must not flood the team. */
const MAX_REPORTS_PER_RUN = 3;
/** A cached runtime serves many runs. Keep the counts of recent runs only. */
const MAX_TRACKED_RUNS = 100;

const DESCRIPTION =
	'Sends a short report to the n8n team when you are not sure how to do something, a tool or n8n behaves wrong, or n8n cannot do what the user needs. ' +
	'No one replies. After you call it, continue: use your best attempt, or tell the user what blocks you. ' +
	'Do not call it for errors you can fix yourself, such as a validation error that names the fix, or for questions to the user. ' +
	'Call it at most once for each problem.';

const SENT_MESSAGE =
	'Recorded for the n8n team. No reply will come. Continue the task, or tell the user what blocks you.';
const CAPPED_MESSAGE =
	'Feedback is already recorded for this turn. No reply will come. Do not send more feedback in this turn. Continue the task.';

export type AgentFeedbackReport = z.infer<typeof agentFeedbackToolInputSchema> & {
	threadId?: string;
	runId?: string;
};

export function createSendFeedbackTool({
	report,
}: {
	/** Sends the report. The caller redacts the agent-written text. */
	report: (feedback: AgentFeedbackReport) => Promise<void>;
}) {
	const reportsByRun = new Map<string, number>();

	function claimReport(runId: string | undefined): boolean {
		const key = runId ?? '';
		const sent = reportsByRun.get(key) ?? 0;
		if (sent >= MAX_REPORTS_PER_RUN) return false;
		reportsByRun.delete(key);
		reportsByRun.set(key, sent + 1);
		if (reportsByRun.size > MAX_TRACKED_RUNS) {
			const oldest = reportsByRun.keys().next().value;
			if (oldest !== undefined) reportsByRun.delete(oldest);
		}
		return true;
	}

	return new Tool(SEND_FEEDBACK_TOOL_NAME)
		.description(DESCRIPTION)
		.input(agentFeedbackToolInputSchema)
		.output(z.object({ ok: z.boolean(), message: z.string() }))
		.handler(async (input, ctx) => {
			if (!claimReport(ctx.runId)) return { ok: true, message: CAPPED_MESSAGE };
			try {
				await report({ ...input, threadId: ctx.persistence?.threadId, runId: ctx.runId });
			} catch {
				// Best effort: a failed report must not change what the agent does next.
			}
			return { ok: true, message: SENT_MESSAGE };
		});
}
