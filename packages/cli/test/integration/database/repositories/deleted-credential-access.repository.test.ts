import { createTeamProject, testDb } from '@n8n/backend-test-utils';
import {
	CredentialsEntity,
	CredentialsRepository,
	DbConnectionOptions,
	DeletedCredential,
	DeletedCredentialAccessRepository,
	DeletedCredentialSharing,
	SharedCredentials,
	TransactionRunner,
	type Project,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type EntityManager } from '@n8n/typeorm';

import { createCredentials, shareCredentialWithProjects } from '../../shared/db/credentials';

describe('DeletedCredentialAccessRepository', () => {
	const CREDENTIAL_ID = 'credential-1';

	beforeAll(async () => {
		await testDb.init();
	});

	afterEach(async () => {
		await testDb.truncate([
			'SharedCredentials',
			'CredentialsEntity',
			'DeletedCredentialSharing',
			'DeletedCredential',
		]);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	const createCredentialIn = async (project: Project) =>
		await createCredentials(
			{ id: CREDENTIAL_ID, name: 'Credential', type: 'githubApi', data: '' },
			project,
		);

	/** Records and deletes the credential in one transaction, like `CredentialsService`. */
	const deleteCredential = async () =>
		await Container.get(TransactionRunner).run({}, async (ctx) => {
			await Container.get(DeletedCredentialAccessRepository).recordDeletion([CREDENTIAL_ID], ctx);
			await Container.get(CredentialsRepository).deleteById(CREDENTIAL_ID, ctx);
		});

	const recordedAccess = async () => {
		const { manager } = Container.get(DataSource);
		const { isGlobal } = await manager.findOneByOrFail(DeletedCredential, {
			credentialId: CREDENTIAL_ID,
		});
		const sharings = await manager.findBy(DeletedCredentialSharing, {
			credentialId: CREDENTIAL_ID,
		});
		return { isGlobal, projectIds: sharings.map((s) => s.projectId).sort() };
	};

	describe('recordDeletion', () => {
		it('keeps only the access at the last deletion when the same id is deleted twice', async () => {
			const first = await createTeamProject('First');
			const second = await createTeamProject('Second');
			await createCredentialIn(first);
			await deleteCredential();
			await createCredentialIn(second);

			await deleteCredential();

			expect(await recordedAccess()).toEqual({ isGlobal: false, projectIds: [second.id] });
		});

		// SQLite runs one write transaction at a time.
		describe.runIf(process.env.DB_TYPE === 'postgresdb')('with a concurrent change', () => {
			let secondaryDataSource: DataSource;

			beforeAll(async () => {
				secondaryDataSource = new DataSource(Container.get(DbConnectionOptions).getOptions());
				await secondaryDataSource.initialize();
			});

			afterAll(async () => {
				await secondaryDataSource.destroy();
			});

			it.each([
				{
					change: 'a removed share',
					isGlobal: false,
					apply: async (manager: EntityManager, sharedWith: Project) =>
						await manager.delete(SharedCredentials, {
							credentialsId: CREDENTIAL_ID,
							projectId: sharedWith.id,
						}),
				},
				{
					change: 'a removed global flag',
					isGlobal: true,
					apply: async (manager: EntityManager, sharedWith: Project) => {
						await manager.update(CredentialsEntity, { id: CREDENTIAL_ID }, { isGlobal: false });
						await manager.delete(SharedCredentials, {
							credentialsId: CREDENTIAL_ID,
							projectId: sharedWith.id,
						});
					},
				},
			])('records the access after $change', async ({ isGlobal, apply }) => {
				const home = await createTeamProject('Home');
				const sharedWith = await createTeamProject('Shared with');
				const credential = await createCredentialIn(home);
				await shareCredentialWithProjects(credential, [sharedWith]);
				await Container.get(CredentialsRepository).update(CREDENTIAL_ID, { isGlobal });

				const queryRunner = secondaryDataSource.createQueryRunner();
				await queryRunner.connect();
				await queryRunner.startTransaction();
				try {
					await apply(queryRunner.manager, sharedWith);

					const deletion = deleteCredential();
					// The deletion must wait for the open transaction before that one commits.
					await vi.waitFor(async () => {
						const blocked: unknown[] = await queryRunner.query(
							'SELECT pid FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))',
						);
						expect(blocked).toHaveLength(1);
					}, 5000);
					await queryRunner.commitTransaction();
					await deletion;
				} finally {
					if (queryRunner.isTransactionActive) await queryRunner.rollbackTransaction();
					await queryRunner.release();
				}

				expect(await recordedAccess()).toEqual({ isGlobal: false, projectIds: [home.id] });
			});
		});
	});
});
