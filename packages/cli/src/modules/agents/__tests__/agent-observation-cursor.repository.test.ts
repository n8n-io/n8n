import type { OperationContext, TransactionRunner } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { mockEntityManager } from '@test/mocking';

import { AgentObservationCursorEntity } from '../entities/agent-observation-cursor.entity';
import { AgentObservationCursorRepository } from '../repositories/agent-observation-cursor.repository';

describe('AgentObservationCursorRepository', () => {
	const ROOT: OperationContext = {};
	const entityManager = mockEntityManager(AgentObservationCursorEntity);
	let repository: AgentObservationCursorRepository;

	beforeEach(() => {
		vi.clearAllMocks();
		repository = new AgentObservationCursorRepository(
			entityManager.connection,
			mock<TransactionRunner>(),
		);
	});

	describe('upsertForScope', () => {
		it('upserts the cursor by agentId and observationScopeId without skipping unchanged updates', async () => {
			const cursor = {
				agentId: 'agent-1',
				observationScopeId: 'scope-1',
				lastObservedMessageId: 'message-2',
				lastObservedAt: new Date('2026-01-01T00:00:00.000Z'),
				updatedAt: new Date('2026-01-01T00:01:00.000Z'),
			};
			entityManager.upsert.mockResolvedValueOnce({
				identifiers: [],
				generatedMaps: [],
				raw: [],
			});

			await expect(repository.upsertForScope(cursor, ROOT)).resolves.toBeUndefined();
			expect(entityManager.upsert).toHaveBeenCalledWith(AgentObservationCursorEntity, cursor, {
				conflictPaths: ['agentId', 'observationScopeId'],
				skipUpdateIfNoValuesChanged: false,
			});
		});

		it('passes workingSet through when provided', async () => {
			const cursor = {
				agentId: 'agent-1',
				observationScopeId: 'scope-1',
				lastObservedMessageId: 'message-2',
				lastObservedAt: new Date('2026-01-01T00:00:00.000Z'),
				updatedAt: new Date('2026-01-01T00:01:00.000Z'),
				workingSet: 'Plan\n- [ ] Ship it',
			};
			entityManager.upsert.mockResolvedValueOnce({
				identifiers: [],
				generatedMaps: [],
				raw: [],
			});

			await expect(repository.upsertForScope(cursor, ROOT)).resolves.toBeUndefined();
			expect(entityManager.upsert).toHaveBeenCalledWith(AgentObservationCursorEntity, cursor, {
				conflictPaths: ['agentId', 'observationScopeId'],
				skipUpdateIfNoValuesChanged: false,
			});
		});
	});

	describe('updateResumeStateForScope', () => {
		it('updates resume columns matched by agentId, observationScopeId, and updatedAt while preserving updatedAt', async () => {
			const updatedAt = new Date('2026-01-01T00:01:00.000Z');
			const resumeColumns = {
				resumeFromMessageId: 'message-1',
				resumeFromAt: new Date('2026-01-01T00:00:00.000Z'),
				resumeNotes: '* IMPORTANT Keep the prior decision.',
				lastRequestTokens: 1234,
				lastModelId: 'anthropic/claude-sonnet-4-5',
			};
			entityManager.update.mockResolvedValueOnce({
				generatedMaps: [],
				raw: [],
				affected: 1,
			});

			await expect(
				repository.updateResumeStateForScope('agent-1', 'scope-1', updatedAt, resumeColumns, ROOT),
			).resolves.toBeUndefined();
			expect(entityManager.update).toHaveBeenCalledWith(
				AgentObservationCursorEntity,
				{ agentId: 'agent-1', observationScopeId: 'scope-1', updatedAt },
				{ ...resumeColumns, updatedAt },
			);
		});
	});
});
