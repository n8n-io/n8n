import { AGENT_SESSION_STATUSES } from '@n8n/api-types';
import { Container } from '@n8n/di';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';
import { z } from 'zod';

import { enabled, removal, requireAgent } from './access';
import { assetActions } from './assets';
import { operation, OperationError, type Call, type Operation } from '../../operation';

import type { AgentTestRunResult } from '@/modules/agents';

const id = z.string().trim().min(1).max(128);
const mode = z.enum(['published', 'draft', 'draft_live']);
const draftSource = 'mcp';

type Target = Awaited<ReturnType<typeof requireAgent>>;

async function credentials(call: Call, { agent, services }: Target) {
	const { CredentialsService } = await import('@/credentials/credentials.service.js');
	return new services.AgentsCredentialProvider(
		Container.get(CredentialsService),
		agent.projectId,
		call.user,
		agent.id,
		call.ctx,
	);
}

// The draft service also accepts private Preview and task threads. Only continue
// a session from this channel. The run service checks ownership again on admission.
async function sessionMode(
	call: Call,
	{ agent, services }: Target,
	sessionId: string,
	source?: string,
) {
	const thread = await Container.get(services.AgentExecutionService).findAccessibleThreadById(
		sessionId,
		agent.projectId,
		agent.id,
		call.user.id,
	);
	if (
		!thread ||
		thread.accessScope !== 'user' ||
		thread.ownerId !== call.user.id ||
		thread.parentThreadId !== null ||
		thread.taskId !== null
	) {
		return;
	}
	if (source === undefined) {
		const sources = await Container.get(
			services.AgentExecutionRepository,
		).findFirstSourceByThreadIds([sessionId]);
		source = sources.get(sessionId);
	}
	if (source === services.PUBLIC_API_SOURCE && !thread.testChat) return 'published';
	if (source === draftSource) return thread.testChat ? 'draft' : 'draft_live';
	return;
}

function presentRun(result: AgentTestRunResult) {
	if (result.status === 'session_not_found') throw new OperationError('Session not available.');
	if (result.status === 'agent_misconfigured') {
		return { status: result.status, missing: result.missing.map(scrubSecretsInText) };
	}
	return {
		status: result.status,
		executionId: result.executionId,
		sessionId: result.sessionId,
		response: scrubSecretsInText(result.response),
		maxIterations: result.maxIterations,
		pendingApprovals:
			result.status === 'suspended'
				? result.suspensions.map(({ toolName }) => ({ toolName: scrubSecretsInText(toolName) }))
				: undefined,
		simulatedTools: result.simulation?.toolCalls.map(({ toolName, route }) => ({
			toolName: scrubSecretsInText(toolName),
			route,
		})),
	};
}

const runInput = z.strictObject({
	agentId: id,
	message: z.string().trim().min(1),
	sessionId: id.optional().describe('Omit to start. Reuse only with the same agent and mode.'),
	mode: mode
		.default('published')
		.describe(
			'published and draft_live use real tools. draft requests a safe test and never falls back to live.',
		),
});

async function callAgent(
	call: Call,
	{ agentId, message, sessionId, mode }: z.output<typeof runInput>,
) {
	const target =
		mode === 'published'
			? await requireAgent(call, agentId, 'agent:execute')
			: await requireAgent(call, agentId, 'agent:execute', 'agent:read');
	const { agent, services } = target;
	if (sessionId && (await sessionMode(call, target, sessionId)) !== mode) {
		throw new OperationError('Session not available for this mode.');
	}
	const input = {
		agentId,
		projectId: agent.projectId,
		message,
		sessionId,
		user: call.user,
		abortSignal: call.signal,
	};
	call.signal.throwIfAborted();
	if (mode === 'published') {
		if (!agent.activeVersionId) throw new OperationError('Agent is not published.');
		const result = await Container.get(services.AgentTestRunService).executePublishedRun({
			...input,
			ctx: services.createRunOperationContext(call.user, call.ctx),
		});
		return { mode, ...presentRun(result) };
	}
	if (
		mode === 'draft' &&
		!(await Container.get(services.SafeTestingFlagGate).isEnabled(call.user))
	) {
		throw new OperationError('Safe testing is unavailable. No run started.');
	}
	const result = await Container.get(services.AgentTestRunService).executeDraftRun({
		...input,
		source: draftSource,
		chatMode: mode === 'draft' ? 'test' : 'live',
		credentialProvider: await credentials(call, target),
	});
	return { mode, ...presentRun(result) };
}

export function agentActions(): Operation[] {
	return [
		...assetActions(),
		operation({
			name: 'call_agent',
			description:
				'Run an agent in a project where you have execution permission. The default runs the published version with real tools. Use draft to test. Suspended runs need review; a message cannot approve them.',
			enabled,
			direct: true,
			scope: 'agent:execute',
			risk: 'write',
			input: runInput,
			run: callAgent,
		}),
		operation({
			name: 'list_agent_sessions',
			description:
				'List your private published sessions by default. Use version draft for both draft and draft_live. Pass nextCursor as cursor for older sessions.',
			enabled,
			scope: 'agent:read',
			risk: 'read',
			input: z.strictObject({
				agentId: id,
				version: z.enum(['published', 'draft']).default('published'),
				status: z.enum(AGENT_SESSION_STATUSES).optional(),
				limit: z.int().min(1).max(20).default(10),
				cursor: z.string().min(1).max(512).optional(),
			}),
			run: async (call, { agentId, version, status, limit, cursor }) => {
				const target = await requireAgent(call, agentId, 'agent:read');
				const { services, agent } = target;
				const origin = version === 'published' ? services.PUBLIC_API_SOURCE : draftSource;
				const { threads, nextCursor } = await Container.get(
					services.AgentExecutionService,
				).getThreads(agent.projectId, agentId, call.user.id, limit, cursor, {
					scope: 'mine',
					origin,
					status,
				});
				// The list omits accessScope. Check each session before returning its ID.
				const page = await Promise.all(
					threads.map(async ({ id: sessionId, source, status, updatedAt }) => {
						if (source !== origin) return;
						const mode = await sessionMode(call, target, sessionId, source);
						if (mode) return { sessionId, mode, status, updatedAt };
						return;
					}),
				);
				return {
					sessions: page.filter((item) => item !== undefined),
					// The cursor contains the last session ID.
					nextCursor: page.at(-1) ? nextCursor : null,
				};
			},
		}),
		operation({
			name: 'get_agent_session',
			description:
				'Read your own agent conversation and pending tool reviews. Pass nextCursor as cursor for older turns.',
			enabled,
			scope: 'agent:read',
			risk: 'read',
			input: z.strictObject({
				agentId: id,
				sessionId: id,
				limit: z.int().min(1).max(50).default(10),
				cursor: z.string().min(1).max(512).optional(),
			}),
			run: async (call, { agentId, sessionId, limit, cursor }) => {
				const target = await requireAgent(call, agentId, 'agent:read');
				const { services, agent } = target;
				const mode = await sessionMode(call, target, sessionId);
				if (!mode) throw new OperationError('Session not available.');
				const page = services.parseChatHistoryPage({ limit, cursor });
				const detail = await Container.get(services.AgentExecutionService).getThreadDetailPage(
					sessionId,
					agent.projectId,
					agentId,
					call.user.id,
					page ?? { limit },
				);
				if (!detail) throw new OperationError('Session not available.');
				const [oldest] = detail.executions;
				return {
					sessionId,
					mode,
					nextCursor:
						detail.hasOlder && oldest ? services.encodeChatHistoryCursor(oldest) : undefined,
					executions: detail.executions.map(
						({ id, status, userMessage, timeline, totalTokens, hitlStatus }) => {
							const events = timeline ?? [];
							return {
								executionId: id,
								status,
								totalTokens,
								message: userMessage && scrubSecretsInText(userMessage),
								response: scrubSecretsInText(
									events
										.filter((e) => e.type === 'text')
										.map((e) => e.content)
										.join(''),
								),
								pendingApprovals:
									hitlStatus === 'suspended'
										? events
												.filter((e) => e.type === 'suspension')
												.map(({ toolName }) => ({ toolName: scrubSecretsInText(toolName) }))
										: undefined,
							};
						},
					),
				};
			},
		}),
		operation({
			name: 'delete_agent_session',
			description:
				'Delete one of your private sessions and its run history. This cannot be undone. Stop active work first.',
			...removal,
			input: z.strictObject({ agentId: id, sessionId: id }),
			run: async (call, { agentId, sessionId }) => {
				const target = await requireAgent(call, agentId, ...removal.scope.allOf);
				const { services, agent } = target;
				if (!(await sessionMode(call, target, sessionId))) {
					throw new OperationError('Session not available.');
				}
				const deleted = await Container.get(services.AgentExecutionService).deleteThread(
					agent.projectId,
					agentId,
					sessionId,
					call.user.id,
				);
				if (!deleted) throw new OperationError('Session not available.');
				return { deleted, sessionId };
			},
		}),
		operation({
			name: 'validate_agent',
			description:
				'Check the saved draft for publish issues. Does not run the agent or test credentials.',
			enabled,
			scope: 'agent:read',
			risk: 'read',
			input: z.strictObject({ agentId: id }),
			run: async (call, { agentId }) => {
				const target = await requireAgent(call, agentId, 'agent:read');
				const { services, agent } = target;
				const result = await Container.get(
					services.AgentValidationService,
				).validateLoadedAgentConfiguration(
					agent,
					agent.projectId,
					await credentials(call, target),
					'publish',
					undefined,
					call.user,
				);
				return {
					status: result.status,
					issues: result.issues.map(({ code, path, reason, capability }) => ({
						code,
						path: scrubSecretsInText(path),
						reason: reason && scrubSecretsInText(reason),
						kind: capability.kind,
						index: capability.index,
					})),
					warnings: result.warnings?.map(({ code, capability }) => ({
						code,
						kind: capability.kind,
						index: capability.index,
					})),
				};
			},
		}),
	];
}
