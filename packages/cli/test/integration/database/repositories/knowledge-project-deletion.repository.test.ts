import { createRequire } from 'node:module';
import { createTeamProject, getPersonalProject, mockLogger, testDb } from '@n8n/backend-test-utils';
import { ProjectRepository, SettingsRepository, TransactionRunner, UserRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';

import { AgentProjectDeletionRepository } from '@/modules/agents/repositories/agent-project-deletion.repository';
import { KnowledgeProjectDeletionRepository } from '@/modules/knowledge/repositories/knowledge-project-deletion.repository';

import { createMember } from '../../shared/db/users';

const { TypeOrmTransactionRunner } = createRequire(__filename)(
	'@n8n/db/dist/services/typeorm-transaction',
) as typeof import('@n8n/db/dist/services/typeorm-transaction');

describe('KnowledgeProjectDeletionRepository', () => {
	let repository: KnowledgeProjectDeletionRepository;
	let projectId: string;
	let peer: DataSource;
	let otherMain: KnowledgeProjectDeletionRepository;

	beforeAll(async () => {
		await testDb.init();
		const dataSource = Container.get(DataSource);
		repository = new KnowledgeProjectDeletionRepository(
			dataSource,
			Container.get(TransactionRunner),
		);
		peer = await new DataSource({
			...dataSource.options,
			synchronize: false,
			migrationsRun: false,
			dropSchema: false,
		}).initialize();
		otherMain = new KnowledgeProjectDeletionRepository(
			peer,
			new TypeOrmTransactionRunner(peer, mockLogger()),
		);
	});

	beforeEach(async () => {
		projectId = (await createTeamProject()).id;
	});

	afterEach(async () => {
		await Container.get(SettingsRepository).delete({
			key: `knowledge.projectDeletion.${projectId}`,
		});
		await Container.get(SettingsRepository).delete({ key: `agents.projectDeletion.${projectId}` });
		await Container.get(ProjectRepository).delete(projectId);
	});

	afterAll(async () => {
		if (peer?.isInitialized) {
			await peer.destroy();
		}

		await testDb.terminate();
	});

	it('refuses later writes on another main and lets the delete run again', async () => {
		await repository.beginDeletion(projectId);
		const write = vi.fn(async () => 'saved');

		await expect(otherMain.withWritableProject(projectId, write, {})).rejects.toThrow(
			'This project is being deleted',
		);
		expect(write).not.toHaveBeenCalled();
		await expect(otherMain.beginDeletion(projectId)).resolves.toBeUndefined();
	});

	it('waits for a write that already started before it sets the marker', async () => {
		const entered = createDeferredPromise<undefined>();
		const release = createDeferredPromise<undefined>();
		const events: string[] = [];
		const write = repository.withWritableProject(
			projectId,
			async () => {
				entered.resolve(undefined);
				await release.promise;
				events.push('write finished');
			},
			{},
		);
		await entered.promise;
		const deletion = otherMain.beginDeletion(projectId).then(() => {
			events.push('deletion marked');
		});

		try {
			await new Promise((resolve) => setTimeout(resolve, 25));
			expect(events).toEqual([]);
		} finally {
			release.resolve(undefined);
		}

		await Promise.all([write, deletion]);
		expect(events).toEqual(['write finished', 'deletion marked']);
	});

	it('makes a write wait for the account transaction of a user delete, then refuses it', async () => {
		const member = await createMember();
		const personalProjectId = (await getPersonalProject(member)).id;
		const locked = createDeferredPromise<undefined>();
		const release = createDeferredPromise<undefined>();
		const write = vi.fn(async () => 'saved');
		const accountDeletion = Container.get(TransactionRunner).run({}, async (ctx) => {
			await repository.lockProject(personalProjectId, ctx);
			locked.resolve(undefined);
			await release.promise;
			await Container.get(UserRepository).deleteAccount(member.id, personalProjectId, ctx);
		});
		await locked.promise;
		const uploadRefused = expect(
			otherMain.withWritableProject(personalProjectId, write, {}),
		).rejects.toThrow('This project is being deleted');

		try {
			await new Promise((resolve) => setTimeout(resolve, 25));
			expect(write).not.toHaveBeenCalled();
		} finally {
			release.resolve(undefined);
		}

		await Promise.all([accountDeletion, uploadRefused]);
		expect(write).not.toHaveBeenCalled();
	});

	it('does not block on the marker of the agents module, nor the other way round', async () => {
		const agentDeletion = new AgentProjectDeletionRepository(
			Container.get(DataSource),
			Container.get(TransactionRunner),
		);

		await agentDeletion.beginDeletion(projectId);
		await expect(repository.withWritableProject(projectId, async () => 'saved', {})).resolves.toBe(
			'saved',
		);

		await agentDeletion.completeDeletion(projectId);
		await repository.beginDeletion(projectId);
		await expect(agentDeletion.withWritableProject(projectId, async () => 'saved')).resolves.toBe(
			'saved',
		);
	});
});
