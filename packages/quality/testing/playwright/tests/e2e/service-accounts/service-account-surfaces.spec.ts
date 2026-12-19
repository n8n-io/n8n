import { nanoid } from 'nanoid';

import { expect, expectAudienceMismatch, expectProjectRoleGate, test } from './fixtures';
import type { ApiHelpers } from '../../../services/api-helper';
import type { McpSession } from '../../../services/mcp-api-helper';
import {
	INTERNAL_SOURCE_ID,
	publishMcpTrigger,
	publishWebhookTrigger,
	waitForResourceMetadata,
	withTrigger,
	type PublishedTrigger,
} from '../inbound-auth/fixtures';

test.use({ capability: 'service-accounts' });

type AuthHeaders = Record<string, string>;

/** The calls of a Webhook trigger, as `expectProjectRoleGate` takes them. */
function webhookCalls(caller: ApiHelpers, trigger: PublishedTrigger) {
	const send = async (headers: AuthHeaders) =>
		await caller.webhooks.trigger(trigger.path, { method: 'POST', headers, data: {} });
	return {
		send,
		run: async (headers: AuthHeaders) => expect((await send(headers)).status()).toBe(200),
	};
}

/**
 * The calls of an MCP Server Trigger, as `expectProjectRoleGate` takes them.
 * Before `run`, `send` opens a session. After `run`, `send` calls the tool again
 * in the session that `run` opened.
 */
function mcpCalls(caller: ApiHelpers, trigger: PublishedTrigger) {
	let session: McpSession | undefined;
	const echo = caller.mcp.createMessage('tools/call', {
		name: 'echo',
		arguments: { message: 'hi' },
	});
	return {
		send: async (headers: AuthHeaders) =>
			session
				? await caller.mcp.streamableHttpSendMessage(session, trigger.path, echo, { headers })
				: await caller.mcp.streamableHttpInitializeRaw(trigger.path, { headers }),
		run: async (headers: AuthHeaders) => {
			session = await caller.mcp.streamableHttpInitialize(trigger.path, { headers });
			const result = await caller.mcp.callTool(
				session,
				trigger.path,
				'echo',
				{ message: 'hi' },
				{ headers },
			);
			expect(result.isError).toBeFalsy();
			expect(result.content.map(({ text }) => text).join('\n')).toContain('Echo: hi');
		},
	};
}

test.describe(
	'Service account at the public surfaces',
	{
		annotation: [{ type: 'owner', description: 'Identity & Access' }],
	},
	() => {
		// One worker and one stack for the file: the setup waits for the built-in source.
		test.describe.configure({ mode: 'default' });

		test('should list only the workflows of its projects on the Public API', async ({
			api,
			caller,
			serviceAccount,
			teamProject,
		}) => {
			const runId = nanoid();
			const empty = { nodes: [], connections: {} };
			// A workflow in the personal project of the owner. The account must not see it.
			await api.workflows.createWorkflow({ name: `Private ${runId}`, ...empty });
			const projectWorkflow = await api.workflows.createWorkflow(
				{ name: `Project ${runId}`, ...empty },
				teamProject.id,
			);
			await api.projects.addUserToProject(teamProject.id, serviceAccount.id, 'project:viewer');

			const { resource } = await waitForResourceMetadata(caller, 'api/v1');
			const response = await caller.publicApi.listWorkflowsWithBearerRaw(
				await serviceAccount.tokenFor(resource),
			);

			expect(response.status()).toBe(200);
			const { data } = (await response.json()) as { data: Array<{ id: string }> };
			const ids = data.map(({ id }) => id);
			// The account has no other project, so the list holds this workflow and no other.
			expect(ids).toEqual([projectWorkflow.id]);
		});

		test('should update a workflow on the Public API only as a project editor', async ({
			api,
			caller,
			serviceAccount,
			teamProject,
		}) => {
			const runId = nanoid();
			// The workflow is not published. An update of a published workflow also publishes
			// it, and that needs more permissions.
			const workflow = await api.workflows.createWorkflow(
				{ name: `Project ${runId}`, nodes: [], connections: {} },
				teamProject.id,
			);
			await api.projects.addUserToProject(teamProject.id, serviceAccount.id, 'project:viewer');
			const { resource } = await waitForResourceMetadata(caller, 'api/v1');
			const token = await serviceAccount.tokenFor(resource);
			const rename = async () =>
				await caller.publicApi.sendWithBearerRaw(token, 'PUT', `/api/v1/workflows/${workflow.id}`, {
					name: `Renamed ${runId}`,
					nodes: [],
					connections: {},
					settings: {},
				});

			expect((await rename()).status()).toBe(403);

			await api.projects.changeUserRoleInProject(
				teamProject.id,
				serviceAccount.id,
				'project:editor',
			);
			const renamed = await rename();

			expect(renamed.status()).toBe(200);
			expect(await renamed.json()).toMatchObject({ id: workflow.id, name: `Renamed ${runId}` });
		});

		test('should use the instance MCP server with the tools of its token scopes', async ({
			api,
			caller,
			serviceAccount,
			teamProject,
		}) => {
			const runId = nanoid();
			const empty = { nodes: [], connections: {} };
			const privateWorkflow = await api.workflows.createWorkflow({
				name: `Private ${runId}`,
				...empty,
			});
			const projectWorkflow = await api.workflows.createWorkflow(
				{ name: `Project ${runId}`, ...empty },
				teamProject.id,
			);
			await api.projects.addUserToProject(teamProject.id, serviceAccount.id, 'project:viewer');
			const toolNames = async (token: string) =>
				(await caller.mcp.internalMcpListTools(token)).map(({ name }) => name);

			const { resource } = await waitForResourceMetadata(caller, 'mcp-server/http');
			const token = await serviceAccount.tokenFor(resource);

			const discovery = await caller.mcp.internalMcpDiscover(token);
			expect(discovery.status()).toBe(200);
			expect(await caller.mcp.parseResponse(discovery)).toMatchObject({
				_meta: { 'io.modelcontextprotocol/serverInfo': { name: 'n8n' } },
			});
			// With no `scope` in the request, the token holds every scope of the resource.
			expect(await toolNames(token)).toEqual(
				expect.arrayContaining(['get_workflows', 'execute_workflow']),
			);

			const found = await caller.mcp.internalMcpGetWorkflows(token, { name: runId });
			const ids = found.data.map(({ id }) => id);
			expect(ids).toContain(projectWorkflow.id);
			expect(ids).not.toContain(privateWorkflow.id);

			const readTools = await toolNames(
				await serviceAccount.tokenFor(resource, 'instance:workflow:list'),
			);
			expect(readTools).toContain('get_workflows');
			expect(readTools).not.toContain('get_workflow');
			expect(readTools).not.toContain('execute_workflow');
		});

		test('should run a Webhook trigger only as a project editor', async ({
			api,
			caller,
			serviceAccount,
			teamProject,
		}) => {
			await withTrigger(
				api,
				publishWebhookTrigger(api, INTERNAL_SOURCE_ID, teamProject.id),
				async (trigger) => {
					await expectProjectRoleGate(
						api,
						serviceAccount,
						teamProject.id,
						trigger,
						webhookCalls(caller, trigger),
					);
				},
			);
		});

		test('should call a tool of an MCP Server Trigger only as a project editor', async ({
			api,
			caller,
			serviceAccount,
			teamProject,
		}) => {
			await withTrigger(
				api,
				publishMcpTrigger(api, INTERNAL_SOURCE_ID, teamProject.id),
				async (trigger) => {
					await expectProjectRoleGate(
						api,
						serviceAccount,
						teamProject.id,
						trigger,
						mcpCalls(caller, trigger),
					);
				},
			);
		});

		test('should accept a token only at the resource it names', async ({
			api,
			caller,
			serviceAccount,
			teamProject,
		}) => {
			// The account can execute every workflow here, so only the resource differs.
			await api.projects.addUserToProject(teamProject.id, serviceAccount.id, 'project:editor');
			const publishWebhook = async () =>
				await publishWebhookTrigger(api, INTERNAL_SOURCE_ID, teamProject.id);

			await withTrigger(api, publishWebhook(), async (named) => {
				await withTrigger(api, publishWebhook(), async (otherWebhook) => {
					await withTrigger(
						api,
						publishMcpTrigger(api, INTERNAL_SOURCE_ID, teamProject.id),
						async (mcpTrigger) => {
							const token = await serviceAccount.tokenFor(named.resource);
							const headers = { Authorization: `Bearer ${token}` };

							await webhookCalls(caller, named).run(headers);

							expectAudienceMismatch(await webhookCalls(caller, otherWebhook).send(headers));
							expectAudienceMismatch(await mcpCalls(caller, mcpTrigger).send(headers));
							expectAudienceMismatch(await caller.publicApi.listWorkflowsWithBearerRaw(token));
							expect(await api.workflows.getExecutions(otherWebhook.workflowId)).toHaveLength(0);
						},
					);
				});
			});
		});

		test('@mode:multi-main should apply a project role change on a main that did not receive it', async ({
			api,
			callerForMain,
			mainUrls,
			serviceAccount,
			teamProject,
		}) => {
			test.skip(mainUrls.length < 2, 'Requires at least 2 mains');
			// The role changes go through the load balancer. The trigger calls go to the second main.
			const secondMain = await callerForMain(1);

			await withTrigger(
				api,
				publishWebhookTrigger(api, INTERNAL_SOURCE_ID, teamProject.id),
				async (trigger) => {
					await expectProjectRoleGate(
						api,
						serviceAccount,
						teamProject.id,
						trigger,
						webhookCalls(secondMain, trigger),
					);
				},
			);
		});
	},
);
