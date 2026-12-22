import flatted from 'flatted';

import { test, expect } from '../../../fixtures/base';
import { setupSlack } from '../../../helpers/slack';
import type { ApiHelpers } from '../../../services/api-helper';
import {
	responseAfterResume,
	approvedAfterResume,
	BROWSER,
	request,
	expectNoActionPage,
	startAndReadButtons,
} from './send-and-wait-step-bound';

test.use({ capability: 'gym-with-mock-server' });

async function submit(api: ApiHelpers, path: string, value: string) {
	const response = await api.webhooks.trigger(path, {
		method: 'POST',
		headers: BROWSER,
		multipart: { 'field-0': value },
		maxNotFoundRetries: 0,
	});
	return response.status();
}

async function statusAndAfterRuns(api: ApiHelpers, executionId: string) {
	const { status, data } = await api.workflows.getExecution(executionId);
	return { status, afterRuns: flatted.parse(data).resultData.runData.After?.length };
}

/** Changes one character in the middle of the token. */
function forge(path: string) {
	const url = new URL(path, 'http://n8n');
	const token = url.searchParams.get('signature')!;
	const at = Math.floor(token.length / 2);
	const swapped = token[at] === 'A' ? 'B' : 'A';
	url.searchParams.set('signature', `${token.slice(0, at)}${swapped}${token.slice(at + 1)}`);
	return `${url.pathname}${url.search}`;
}

test.describe(
	'Send and wait resume links',
	{ annotation: [{ type: 'owner', description: 'Core Execution' }] },
	() => {
		test('should resume on the link of a single approve button @engine:v2', async ({
			api,
			services,
		}) => {
			await using slack = await setupSlack(api, services.gym.slack);
			const { executionId, approvePath, rejectPath } = await startAndReadButtons(api, slack, {
				transform: (workflow) => {
					const slackNode = workflow.nodes?.find((node) => node.name === 'Slack');
					slackNode!.parameters.approvalOptions = { values: { approvalType: 'single' } };
					return workflow;
				},
			});
			expect(rejectPath).toBeUndefined();

			expect(await request(api, approvePath)).toBe(200);
			expect(await approvedAfterResume(api, executionId)).toBe(true);
		});

		test('should resume on the reject link and ignore the approve link after it @engine:v2', async ({
			api,
			services,
		}) => {
			await using slack = await setupSlack(api, services.gym.slack);
			const { executionId, approvePath, rejectPath } = await startAndReadButtons(api, slack);

			expect(await request(api, rejectPath!)).toBe(200);
			expect(await approvedAfterResume(api, executionId)).toBe(false);

			await expectNoActionPage(api, approvePath);
			expect(await approvedAfterResume(api, executionId)).toBe(false);
		});

		test('should show the no-action page for a spent link while the run waits further on @engine:v2', async ({
			api,
			services,
		}) => {
			await using slack = await setupSlack(api, services.gym.slack);
			const { executionId, approvePath, rejectPath } = await startAndReadButtons(api, slack, {
				transform: (workflow) => {
					workflow.nodes!.push({
						id: 'wait',
						name: 'Wait',
						type: 'n8n-nodes-base.wait',
						typeVersion: 1.1,
						position: [800, 0],
						parameters: { resume: 'webhook', options: {} },
						webhookId: crypto.randomUUID(),
					});
					workflow.connections!.After = { main: [[{ node: 'Wait', type: 'main', index: 0 }]] };
					return workflow;
				},
			});

			expect(await request(api, rejectPath!)).toBe(200);
			await expect
				.poll(async () => await statusAndAfterRuns(api, executionId))
				.toEqual({ status: 'waiting', afterRuns: 1 });

			await expectNoActionPage(api, approvePath);
			expect(await statusAndAfterRuns(api, executionId)).toEqual({
				status: 'waiting',
				afterRuns: 1,
			});
		});

		test('should refuse a changed link, then resume once on the sent link @engine:v2', async ({
			api,
			services,
		}) => {
			await using slack = await setupSlack(api, services.gym.slack);
			const { workflowId, executionId, approvePath, rejectPath } = await startAndReadButtons(
				api,
				slack,
			);
			const rejectToken = new URL(rejectPath!, 'http://n8n').searchParams.get('signature')!;
			const [pathOnly, query] = approvePath.split('?');

			expect(await request(api, pathOnly)).toBe(401);
			expect(await request(api, approvePath.replace('approved=true', 'approved=false'))).toBe(401);
			expect(await request(api, `${pathOnly}?extra=1&${query}`)).toBe(401);
			expect(await request(api, forge(approvePath))).toBe(401);
			expect(await request(api, `${pathOnly}?approved=true&signature=${rejectToken}`)).toBe(401);
			await api.workflows.waitForWorkflowStatus(workflowId, 'waiting');

			expect(await request(api, approvePath)).toBe(200);
			expect(await approvedAfterResume(api, executionId)).toBe(true);
			await expectNoActionPage(api, approvePath);
			expect(await approvedAfterResume(api, executionId)).toBe(true);
		});

		test('should refuse the execution resume URL while a send-and-wait step waits @engine:v2-only', async ({
			api,
			services,
		}) => {
			await using slack = await setupSlack(api, services.gym.slack);
			const { executionId, approvePath } = await startAndReadButtons(api, slack);
			const { data } = await api.workflows.getExecution(executionId);
			const resumeUrl = new URL(
				flatted.parse(data).resultData.runData['Capture Resume URL'][0].data.main[0][0].json
					.resumeUrl,
			);

			const refused = await api.webhooks.trigger(`${resumeUrl.pathname}${resumeUrl.search}`, {
				headers: BROWSER,
				maxNotFoundRetries: 0,
			});
			expect(refused.status()).toBe(409);
			expect(await refused.text()).toContain('step_bound_only');

			expect(await request(api, approvePath)).toBe(200);
			expect(await approvedAfterResume(api, executionId)).toBe(true);
		});

		for (const { responseType, field, form, value, response } of [
			{
				responseType: 'freeText',
				field: '<textarea',
				form: {},
				value: 'hello world',
				response: { text: 'hello world' },
			},
			{
				responseType: 'customForm',
				field: 'Answer',
				form: { defineForm: 'fields', formFields: { values: [{ fieldLabel: 'Answer' }] } },
				value: 'forty-two',
				response: { Answer: 'forty-two' },
			},
		]) {
			test(`should show the ${responseType} form on the link and resume on its answer @engine:v2`, async ({
				api,
				services,
			}) => {
				await using slack = await setupSlack(api, services.gym.slack);
				const { executionId, approvePath } = await startAndReadButtons(api, slack, {
					transform: (workflow) => {
						const slackNode = workflow.nodes?.find((node) => node.name === 'Slack');
						Object.assign(slackNode!.parameters, { responseType, ...form });
						return workflow;
					},
				});
				const [pathOnly, query] = approvePath.split('?');

				const page = await api.webhooks.trigger(approvePath, {
					headers: BROWSER,
					maxNotFoundRetries: 0,
				});
				expect(page.status()).toBe(200);
				expect(await page.text()).toContain(field);
				expect(await request(api, approvePath.replace('approved=true', 'approved=false'))).toBe(
					401,
				);
				expect(await request(api, `${pathOnly}?extra=1&${query}`)).toBe(401);
				expect((await api.workflows.getExecution(executionId)).status).toBe('waiting');

				expect(await submit(api, approvePath, value)).toBe(200);
				expect(await responseAfterResume(api, executionId)).toMatchObject(response);

				await expectNoActionPage(api, approvePath, 'again');
				await expectNoActionPage(api, approvePath);
				expect(await responseAfterResume(api, executionId)).toMatchObject(response);
			});
		}
	},
);
