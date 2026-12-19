import {
	AGENT_MODEL_PROVIDER_CREDENTIAL_TYPES,
	AGENT_MODEL_PROVIDERS,
	agentSkillSchema,
	agentTaskSchema,
} from '@n8n/api-types';
import { Container } from '@n8n/di';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';
import { z } from 'zod';

import { agentsModule, enabled, requireAgent } from './access';
import { operation, OperationError, type Operation } from '../../operation';

import { userHasScopes } from '@/permissions.ee/check-access';

const id = z.string().trim().min(1).max(128);
const read = { enabled, scope: 'agent:read', risk: 'read' } as const;
const write = { enabled, scope: 'agent:update', risk: 'write' } as const;

export function assetActions(): Operation[] {
	return [
		operation({
			...read,
			name: 'get_agent_builder_reference',
			description:
				'Get build steps, config examples, credential types and test options for agents.',
			input: z.strictObject({}),
			run: async (call) => {
				const services = await agentsModule(call);
				return {
					safeTesting: await Container.get(services.SafeTestingFlagGate).isEnabled(call.user),
					steps: [
						'Use discover_agent_assets with projectId. Use a model that supports tool calls. Use only credential IDs, never keys.',
						'Use create_agent with body.projectId for a team project. Omit projectId to use your personal project.',
						'Use get_agent with params.agentId. Send the complete edited config and its configHash in update_agent.body. Keep params.agentId.',
						'Use list_agent_assets for task and skill IDs. Refresh get_agent after each change. Enable a schedule with config.tasks[].enabled.',
						'Run validate_agent. Fix each issue at its path. To test, use call_agent with mode draft. Use draft_live only with permission to run real tools.',
						'Publish the workflows your agent calls first. Use publish_agent only after review. Then call_agent runs the published version by default.',
					],
					createExample: {
						body: {
							name: 'Reporter',
							projectId: '<projectId>',
							config: {
								name: 'Reporter',
								model: '<provider>/<modelId>',
								credential: '<credentialId>',
								instructions: 'Read the weekly report. Summarize its three main findings.',
								tools: [
									{ type: 'workflow', workflowId: '<workflowId>', workflow: '<workflowName>' },
								],
							},
						},
					},
					credentialTypes: AGENT_MODEL_PROVIDER_CREDENTIAL_TYPES,
				};
			},
		}),
		operation({
			...read,
			name: 'discover_agent_assets',
			description:
				'Find attachable workflows by name (up to 10, requires workflow:read) and model IDs by provider. The catalog does not verify credentials.',
			input: z.strictObject({
				projectId: id,
				query: z.string().trim().optional(),
				provider: z.enum(AGENT_MODEL_PROVIDERS).optional(),
			}),
			run: async (call, { projectId, query, provider }) => {
				const services = await agentsModule(call);
				if (!(await userHasScopes(call.user, ['agent:read'], false, { projectId }))) {
					throw new OperationError('Project not available.');
				}
				const workflows = call.scopes.includes('workflow:read')
					? await Container.get(services.AttachableWorkflowsService).list(
							call.user,
							projectId,
							query,
						)
					: [];
				const catalog =
					provider &&
					(await Container.get(services.AgentModelCatalogService).getProviderModels(
						call.user,
						projectId,
						provider,
					));
				return {
					workflows: workflows.map(({ id, name, published }) => ({
						id,
						name: scrubSecretsInText(name),
						published,
					})),
					providers: AGENT_MODEL_PROVIDERS,
					models: catalog?.models.map(({ id, toolCall }) => ({ id, toolCall })),
				};
			},
		}),
		operation({
			...read,
			name: 'list_agent_assets',
			description:
				'List skills and scheduled tasks attached to the draft. Does not return instructions or task objectives.',
			input: z.strictObject({ agentId: id }),
			run: async (call, { agentId }) => {
				const { agent, services } = await requireAgent(call, agentId, 'agent:read');
				const tasks = await Container.get(services.AgentTaskService).list(agentId);
				const skills = await Container.get(services.AgentSkillsService).listSkills(
					agentId,
					agent.projectId,
				);
				return {
					tasks: tasks.map(({ id, name, cronExpression, timezone }) => ({
						id,
						name: scrubSecretsInText(name),
						cronExpression,
						timezone,
					})),
					skills: Object.entries(skills).map(([id, { name }]) => ({
						id,
						name: scrubSecretsInText(name),
					})),
				};
			},
		}),
		operation({
			...write,
			name: 'create_agent_task',
			description:
				'Create and attach a scheduled task to the draft. Disabled by default. Scheduling follows the published config.',
			input: z.strictObject({
				agentId: id,
				task: z.strictObject({ ...agentTaskSchema.shape, enabled: z.boolean().default(false) }),
			}),
			run: async (call, { agentId, task }) => {
				const { services, agent } = await requireAgent(call, agentId, 'agent:update');
				const { id } = await Container.get(services.AgentTaskService).create(
					agentId,
					agent.projectId,
					task,
					{ user: call.user, modifiedBy: 'user' },
				);
				return { taskId: id };
			},
		}),
		operation({
			...write,
			name: 'update_agent_task',
			description:
				'Change a draft task name, objective, cron expression or timezone. Use null to reset the timezone.',
			input: z.strictObject({
				agentId: id,
				taskId: id,
				task: agentTaskSchema
					.partial()
					.strict()
					.refine((task) => Object.keys(task).length > 0),
			}),
			run: async (call, { agentId, taskId, task }) => {
				const { services, agent } = await requireAgent(call, agentId, 'agent:update');
				await Container.get(services.AgentTaskService).update(
					agentId,
					agent.projectId,
					taskId,
					task,
					{ user: call.user, modifiedBy: 'user' },
				);
				return { taskId };
			},
		}),
		operation({
			...write,
			name: 'delete_agent_task',
			description: 'Delete a task and remove its reference from the draft.',
			risk: 'destructive',
			input: z.strictObject({ agentId: id, taskId: id }),
			run: async (call, { agentId, taskId }) => {
				const { services, agent } = await requireAgent(call, agentId, 'agent:update');
				await Container.get(services.AgentTaskService).delete(agentId, agent.projectId, taskId, {
					user: call.user,
					modifiedBy: 'user',
				});
				return { deleted: true, taskId };
			},
		}),
		operation({
			...write,
			name: 'create_agent_skill',
			description: 'Create a project skill and attach it to this draft.',
			scope: { allOf: ['agent:update', 'skill:create'] },
			input: z.strictObject({
				agentId: id,
				skill: agentSkillSchema.pick({ name: true, description: true, instructions: true }),
			}),
			run: async (call, { agentId, skill }) => {
				const { services, agent } = await requireAgent(call, agentId, 'agent:update');
				const { id } = await Container.get(services.AgentSkillsService).createAndAttachSkill(
					agentId,
					agent.projectId,
					skill,
					{ user: call.user, modifiedBy: 'user' },
					'project',
				);
				return { skillId: id };
			},
		}),
		operation({
			...write,
			name: 'detach_agent_skill',
			description: 'Remove a draft skill reference. Keep the shared skill.',
			risk: 'destructive',
			input: z.strictObject({ agentId: id, skillId: id }),
			run: async (call, { agentId, skillId }) => {
				const { services, agent } = await requireAgent(call, agentId, 'agent:update');
				await Container.get(services.AgentSkillsService).deleteSkill(
					agentId,
					agent.projectId,
					skillId,
					{ user: call.user, modifiedBy: 'user' },
				);
				return { detached: true, skillId };
			},
		}),
	];
}
