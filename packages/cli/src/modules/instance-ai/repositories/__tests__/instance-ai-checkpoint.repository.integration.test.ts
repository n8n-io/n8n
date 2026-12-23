import { randomUUID } from 'node:crypto';

import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import type { Project } from '@n8n/db';
import { Container } from '@n8n/di';
import type { SerializableAgentState } from '@n8n/agents';
import { UserError } from '@n8n/errors';
import { DataSource, type Repository } from '@n8n/typeorm';

import { InstanceAiCheckpoint } from '../../entities/instance-ai-checkpoint.entity';
import { TypeORMAgentCheckpointStore } from '../../storage/typeorm-agent-checkpoint-store';
import { InstanceAiCheckpointRepository } from '../instance-ai-checkpoint.repository';
import { InstanceAiThreadRepository } from '../instance-ai-thread.repository';

function makeState(toolCallId: string): SerializableAgentState {
	return {
		status: 'suspended',
		messageList: {
			messages: [],
			historyIds: [],
			inputIds: [],
			responseIds: [],
		},
		pendingToolCalls: {
			[toolCallId]: {
				toolCallId,
				toolName: 'ask-user',
				input: {},
				suspended: true,
				suspendPayload: {},
				resumeSchema: {},
				runId: 'run-1',
			},
		},
		persistence: {
			threadId: 'thread-placeholder',
			resourceId: 'user-1',
		},
	};
}

function forThread(state: SerializableAgentState, threadId: string): SerializableAgentState {
	return {
		...state,
		persistence: {
			...state.persistence,
			threadId,
			resourceId: state.persistence?.resourceId ?? 'user-1',
		},
	};
}

describe('InstanceAiCheckpointRepository.claimSuspendedForResume', () => {
	let checkpointRepository: InstanceAiCheckpointRepository;
	let rows: Repository<InstanceAiCheckpoint>;
	let store: TypeORMAgentCheckpointStore;
	let threadRepository: InstanceAiThreadRepository;
	let project: Project;
	let threadId: string;

	beforeAll(async () => {
		await testModules.loadModules(['instance-ai']);
		await testDb.init();
		checkpointRepository = Container.get(InstanceAiCheckpointRepository);
		rows = Container.get(DataSource).getRepository(InstanceAiCheckpoint);
		store = Container.get(TypeORMAgentCheckpointStore);
		threadRepository = Container.get(InstanceAiThreadRepository);
		project = await createTeamProject();
	});

	beforeEach(async () => {
		await rows.delete({});
		await threadRepository.delete({});
		threadId = randomUUID();
		await threadRepository.save(
			threadRepository.create({
				id: threadId,
				resourceId: 'user-1',
				projectId: project.id,
				title: '',
				metadata: null,
			}),
		);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	async function saveCheckpoint(state: SerializableAgentState) {
		await rows.save(
			rows.create({
				key: 'checkpoint:run-1',
				runId: 'run-1',
				hostRunId: 'host-run-1',
				threadId,
				resourceId: 'user-1',
				state: forThread(state, threadId),
				expiredAt: null,
			}),
		);
	}

	it('allows only one caller to claim the same suspended snapshot', async () => {
		const state = makeState('tool-call-a');
		await saveCheckpoint(state);
		const expectedState = forThread(state, threadId);

		const outcomes = await Promise.all([
			checkpointRepository.claimSuspendedForResume('checkpoint:run-1', expectedState, {}),
			checkpointRepository.claimSuspendedForResume('checkpoint:run-1', expectedState, {}),
		]);

		expect(outcomes.sort()).toEqual([false, true]);
		await expect(rows.findOneByOrFail({ key: 'checkpoint:run-1' })).resolves.toEqual(
			expect.objectContaining({ state: expect.objectContaining({ status: 'running' }) }),
		);
	});

	it('does not let a delayed claim for snapshot A consume a newer suspension B', async () => {
		const key = 'checkpoint:run-1';
		const stateA = forThread(makeState('tool-call-a'), threadId);
		await store.save(key, stateA);
		await expect(store.claimForResume(key, stateA)).resolves.toBe(true);

		await store.delete(key);
		await expect(rows.findOneByOrFail({ key })).resolves.toMatchObject({
			expiredAt: expect.any(Date),
			state: null,
		});
		await expect(store.load(key)).rejects.toBeInstanceOf(UserError);

		const stateB = forThread(makeState('tool-call-b'), threadId);
		await store.save(key, stateB);
		await expect(rows.findOneByOrFail({ key })).resolves.toEqual(
			expect.objectContaining({ expiredAt: null, state: stateB }),
		);

		await expect(store.claimForResume(key, stateA)).resolves.toBe(false);
		await expect(rows.findOneByOrFail({ key })).resolves.toEqual(
			expect.objectContaining({ state: stateB }),
		);
	});
});
