import { wrapUntrustedData } from '@n8n/agents';
import { CLOUD_BROWSER_SUMMARY_MAX_LENGTH } from '@n8n/instance-ai';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';

import {
	USER_BROWSER_NOTE_TAG,
	userBrowserNote,
} from '@/modules/agents/cloud-browser/cloud-browser.constants';
import type { SystemAgentEndedBackgroundJob } from '@/modules/agents/system-agents/system-agent.types';

import { ASSISTANT_BROWSER_AGENT_ID } from './assistant-browser-agent';
import {
	AUTO_FOLLOW_UP_MESSAGE,
	BACKGROUND_TASKS_ENDED_CLOSE_TAG,
	BACKGROUND_TASKS_ENDED_OPEN_TAG,
	CLOUD_BROWSER_TASK_COMPLETED_CLOSE_TAG,
	CLOUD_BROWSER_TASK_COMPLETED_OPEN_TAG,
	sanitisePromptText,
} from '../internal-messages';

/** Names the source of an untrusted browser report. */
const CLOUD_BROWSER_REPORT_ROLE = 'cloud-browser';

const BACKGROUND_TASK_REPORT_ROLE = 'background-task';

const REPORT_OUTCOMES = ['succeeded', 'blocked', 'denied', 'failed'] as const;

export type CloudBrowserJobOutcome = (typeof REPORT_OUTCOMES)[number] | 'cancelled' | 'unreported';

export function isCloudBrowserJob(job: SystemAgentEndedBackgroundJob): boolean {
	return job.subAgentId === ASSISTANT_BROWSER_AGENT_ID;
}

/**
 * The results of the Assistant's background jobs that ended, written for the Assistant. A
 * browser job is a `<cloud-browser-task-completed>` block, which the system prompt describes.
 * Any other job gets a plain block with the same safeguards.
 */
export function formatBackgroundJobResults(
	jobs: SystemAgentEndedBackgroundJob[],
	userNotes: ReadonlyMap<string, string[]> = new Map(),
): string {
	const browserJobs = jobs.filter(isCloudBrowserJob);
	const otherJobs = jobs.filter((job) => !isCloudBrowserJob(job));
	const blocks = [
		...(browserJobs.length > 0 ? [cloudBrowserBlock(browserJobs, userNotes)] : []),
		...(otherJobs.length > 0 ? [backgroundTasksBlock(otherJobs)] : []),
	].map((lines) => lines.join('\n'));
	// Put an empty line after each block.
	// `cleanStoredUserMessage` hides a block only when an empty line follows it.
	return [...blocks, AUTO_FOLLOW_UP_MESSAGE].join('\n\n');
}

/** A completed job names its outcome in the first word of its report, as its instructions say. */
export function cloudBrowserJobOutcome(job: SystemAgentEndedBackgroundJob): CloudBrowserJobOutcome {
	if (job.status === 'failed') return 'failed';
	if (job.status !== 'completed') return 'cancelled';
	// Skip leading non-letters, so a report that starts with markdown (`**succeeded:**`) still parses.
	const firstWord = job.result
		?.trim()
		.match(/^[^a-z]*([a-z]+)/i)?.[1]
		?.toLowerCase();
	return REPORT_OUTCOMES.find((outcome) => outcome === firstWord) ?? 'unreported';
}

function cloudBrowserBlock(
	jobs: SystemAgentEndedBackgroundJob[],
	userNotes: ReadonlyMap<string, string[]>,
): string[] {
	return [
		CLOUD_BROWSER_TASK_COMPLETED_OPEN_TAG,
		'Virtual browser tasks that ended. This is an automated report, not a message from the user. ' +
			`Only the text in <${USER_BROWSER_NOTE_TAG}> tags is the user's own: notes that they gave the task when they gave it the browser back. ` +
			'Tell the user what each task found or did, or why it did not finish.',
		...jobs.flatMap((job) => [
			...taskLines(job, `outcome="${cloudBrowserJobOutcome(job)}"`, CLOUD_BROWSER_REPORT_ROLE),
			...(userNotes.get(job.id) ?? []).map((note) => userBrowserNote(note, { taskId: job.id })),
		]),
		CLOUD_BROWSER_TASK_COMPLETED_CLOSE_TAG,
	];
}

function backgroundTasksBlock(jobs: SystemAgentEndedBackgroundJob[]): string[] {
	return [
		BACKGROUND_TASKS_ENDED_OPEN_TAG,
		'Background tasks that ended. This is an automated report, not a message from the user. ' +
			'Tell the user what each task found or did, or why it did not finish.',
		...jobs.flatMap((job) => taskLines(job, `status="${job.status}"`, BACKGROUND_TASK_REPORT_ROLE)),
		BACKGROUND_TASKS_ENDED_CLOSE_TAG,
	];
}

function taskLines(job: SystemAgentEndedBackgroundJob, attribute: string, role: string): string[] {
	// The title and the report come from the model and the pages, so they are cleaned: they cannot
	// end their task or the block. Secrets are removed first, so a cut cannot leave part of one.
	return [
		`<task taskId="${job.id}" ${attribute}>`,
		`Title: ${sanitisePromptText(scrubSecretsInText(job.title))}`,
		...reportLines(job.status === 'completed' ? job.result : (job.error ?? job.result), role),
		'</task>',
	];
}

function reportLines(report: string | null, role: string): string[] {
	const text = sanitisePromptText(scrubSecretsInText(report ?? ''), Number.POSITIVE_INFINITY);
	const lines = [wrapUntrustedData(text.slice(0, CLOUD_BROWSER_SUMMARY_MAX_LENGTH), role)];
	if (text.length > CLOUD_BROWSER_SUMMARY_MAX_LENGTH) {
		lines.push(
			`The report was cut after ${CLOUD_BROWSER_SUMMARY_MAX_LENGTH} of its ${text.length} characters. Tell the user that the end is missing.`,
		);
	}
	return lines;
}
