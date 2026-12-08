import {
	AgentTestRunCommitRequestDto,
	AgentTestRunResetDto,
	type AgentTestRunCommitResponse,
	type AgentTestRunResetResponse,
	type AgentTestRunToolsResponse,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { Publisher } from '@n8n/backend-services';
import type { AuthenticatedRequest } from '@n8n/db';
import { Body, Get, Param, Post, ProjectScope, RestController } from '@n8n/decorators';
import type { Response } from 'express';

import { HeldActionCommitService } from './simulation/held-action-commit.service';
import { SafeTestingFlagGate } from './simulation/safe-testing-flag-gate';
import { SimulationSessionService } from './simulation/simulation-session.service';

/** Safe testing routes. Each route returns 404 while the safe testing flag is off. */
@RestController('/projects/:projectId/agents/v2')
export class AgentTestRunController {
	constructor(
		private readonly flagGate: SafeTestingFlagGate,
		private readonly simulationSessions: SimulationSessionService,
		private readonly heldActionCommit: HeldActionCommitService,
		private readonly publisher: Publisher,
		private readonly logger: Logger,
	) {}

	/** Which of the agent's tools can run in a test run, before the run starts. */
	@Get('/:agentId/test-run/tools')
	@ProjectScope('agent:read')
	async listTestRunTools(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Param('projectId') projectId: string,
		@Param('agentId') agentId: string,
	): Promise<AgentTestRunToolsResponse> {
		await this.flagGate.assertEnabled(req.user);
		const [tools, backend] = await Promise.all([
			this.simulationSessions.describeTools(agentId, projectId),
			this.simulationSessions.activeBackend(),
		]);
		return { tools, backend };
	}

	/**
	 * Replays held write actions from a test run once against the agent's real tools.
	 * The controller registry validates the body against the DTO and answers 400 when it is invalid.
	 */
	@Post('/:agentId/test-run/commit')
	@ProjectScope('agent:execute')
	async commitHeldActions(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Param('projectId') projectId: string,
		@Param('agentId') agentId: string,
		@Body payload: AgentTestRunCommitRequestDto,
	): Promise<AgentTestRunCommitResponse> {
		await this.flagGate.assertEnabled(req.user);
		return await this.heldActionCommit.commitHeldActions({
			agentId,
			projectId,
			user: req.user,
			testChatId: payload.testChatId,
			executionId: payload.executionId,
			actionIds: payload.actionIds,
		});
	}

	/** Closes the current test chat's simulated world so the next run starts fresh. */
	@Post('/:agentId/test-run/reset')
	@ProjectScope('agent:execute')
	async resetTestRun(
		req: AuthenticatedRequest<{ projectId: string }>,
		_res: Response,
		@Param('projectId') projectId: string,
		@Param('agentId') agentId: string,
		@Body payload: AgentTestRunResetDto,
	): Promise<AgentTestRunResetResponse> {
		await this.flagGate.assertEnabled(req.user);
		// A world belongs to the chat of the run. No run uses a thread that the server could guess.
		const chat = { userId: req.user.id, projectId, agentId, testChatId: payload.sessionId };
		this.simulationSessions.resetForTestChat(chat);
		// Any main can run the chat's next turn, so each one drops its world. A no-op outside queue mode.
		try {
			await this.publisher.publishCommand({ command: 'reset-agent-test-run', payload: chat });
		} catch (error) {
			this.logger.warn('[SafeTesting] Failed to relay a test run reset', {
				agentId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
		return { reset: true };
	}
}
