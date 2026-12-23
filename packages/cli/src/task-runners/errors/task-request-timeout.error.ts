import { OperationalError } from '@n8n/errors';
import type { RequestExpiredReason } from '@n8n/task-runner';

type TaskRequestTimeoutDetails = {
	reason: RequestExpiredReason;
	taskType: string;
	elapsedSeconds: number;
	isSelfHosted: boolean;
};

const LANGUAGE_NAMES = new Map([
	['javascript', 'JavaScript'],
	['python', 'Python'],
]);

const CONTACT_SUPPORT = 'Retry the execution. If the problem continues, contact support.';

const TIMEOUT_HINT =
	'If tasks need to wait longer, increase the timeout using the N8N_RUNNERS_TASK_REQUEST_TIMEOUT environment variable.';

export class TaskRequestTimeoutError extends OperationalError {
	description: string;

	constructor(details: TaskRequestTimeoutDetails) {
		// Keep the message static so Sentry groups all occurrences as one issue.
		super('Task request timed out', { extra: { elapsedSeconds: details.elapsedSeconds } });

		this.description = toParagraphs(details).join('<br/><br/>');
	}
}

function toParagraphs({
	reason,
	taskType,
	elapsedSeconds,
	isSelfHosted,
}: TaskRequestTimeoutDetails): string[] {
	const language = LANGUAGE_NAMES.get(taskType) ?? taskType;
	const wait = `${elapsedSeconds} ${elapsedSeconds === 1 ? 'second' : 'seconds'}`;
	const opener = `No task runner took your Code node task within ${wait}.`;
	const timeoutHint = isSelfHosted ? [TIMEOUT_HINT] : [];

	switch (reason) {
		case 'draining':
			return [
				"n8n is shutting down, so it didn't assign your Code node task to a task runner. Retry the execution when n8n is running again.",
			];
		case 'no-runner':
			return [
				`${opener} No ${language} task runner is connected to this n8n instance. It may be starting or restarting, or it may not be set up.`,
				isSelfHosted
					? `Check that the ${language} task runner is running and can connect to n8n, then retry the execution.`
					: CONTACT_SUPPORT,
			];
		case 'runner-not-started':
			return [
				`${opener} A ${language} task runner was starting for this task, but it wasn't ready in time.`,
				isSelfHosted
					? 'Check the task runner logs for startup errors, then retry the execution.'
					: CONTACT_SUPPORT,
				...timeoutHint,
			];
		case 'at-capacity':
			return [
				`${opener} All connected ${language} task runners were running other tasks.`,
				'If you run many long Code node tasks at the same time, space them out to give the task runners time to catch up.',
				...timeoutHint,
			];
		case 'not-picked-up':
			return [
				`${opener} A ${language} task runner was connected, but it didn't take the task.`,
				isSelfHosted
					? 'This is often temporary, so retry the execution. If the problem continues, check the task runner logs.'
					: CONTACT_SUPPORT,
				...timeoutHint,
			];
	}
}
