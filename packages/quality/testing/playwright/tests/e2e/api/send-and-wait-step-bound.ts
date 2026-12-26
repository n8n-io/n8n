import flatted from 'flatted';
import type { SlackBlock } from 'n8n-containers/services/gym';
import type { IWorkflowBase } from 'n8n-workflow';

import { expect } from '../../../fixtures/base';
import type { setupSlack } from '../../../helpers/slack';
import type { ApiHelpers } from '../../../services/api-helper';

export const stepBoundCapability = { services: ['gym', 'mockServer'] } as const;

// Manual -> Capture Resume URL -> Slack (send and wait for approval) -> After
export const WORKFLOW_FILE = 'send-and-wait-step-bound.json';

// An approval link answers a bot with an empty 200 and does not resume.
export const BROWSER = {
	'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/120.0.0.0 Safari/537.36',
};

export function buttonPaths(blocks: SlackBlock[]) {
	const urls = blocks.flatMap((b) => b.elements ?? []).flatMap((e) => e.url ?? []);
	const pathOf = (approved: boolean) => {
		const url = new URL(urls.find((u) => u.includes(`approved=${approved}`))!);
		return `${url.pathname}${url.search}`;
	};
	return { approvePath: pathOf(true), rejectPath: urls.length > 1 ? pathOf(false) : undefined };
}

export async function startAndReadButtons(
	api: ApiHelpers,
	slack: Awaited<ReturnType<typeof setupSlack>>,
	{
		workflowFile = WORKFLOW_FILE,
		transform = (workflow) => workflow,
	}: {
		workflowFile?: string;
		transform?: (workflow: Partial<IWorkflowBase>) => Partial<IWorkflowBase>;
	} = {},
) {
	const { workflowId } = await api.workflows.importWorkflowFromFile(workflowFile, {
		transform: (workflow) => transform(slack.withCredential(workflow)),
	});
	const { executionId } = await api.workflows.runManually(workflowId, 'Manual');
	await api.workflows.waitForWorkflowStatus(workflowId, 'waiting');
	return { workflowId, executionId, ...buttonPaths(await slack.deliveredBlocks()) };
}

export async function request(api: ApiHelpers, path: string) {
	const response = await api.webhooks.trigger(path, { headers: BROWSER, maxNotFoundRetries: 0 });
	return response.status();
}

export async function expectNoActionPage(api: ApiHelpers, path: string, answer?: string) {
	const response = await api.webhooks.trigger(path, {
		headers: BROWSER,
		maxNotFoundRetries: 0,
		...(answer !== undefined && { method: 'POST', multipart: { 'field-0': answer } }),
	});
	expect(response.status()).toBe(200);
	expect(await response.text()).toContain('No action required');
}

export async function responseAfterResume(api: ApiHelpers, executionId: string) {
	const execution = await api.workflows.waitForExecutionById(executionId);
	expect(execution.status).toBe('success');
	const { runData } = flatted.parse(execution.data).resultData;
	expect(runData.After).toHaveLength(1);
	return runData.Slack[0].data.main[0][0].json.data;
}

export async function approvedAfterResume(api: ApiHelpers, executionId: string) {
	return (await responseAfterResume(api, executionId)).approved;
}
