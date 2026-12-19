import { Container } from '@n8n/di';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';
import { z } from 'zod';

import { enabled, requireAgent } from './access';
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
async function sessionMode(call: Call, { agent, services }: Target, sessionId: string) {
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
	const sources = await Container.get(services.AgentExecutionRepository).findFirstSourceByThreadIds(
		[sessionId],
	);
	const source = sources.get(sessionId);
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
