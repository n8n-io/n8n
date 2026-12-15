import { testDb } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import {
	CredentialsRepository,
	DbConnectionOptions,
	DbLock,
	DbLockService,
	SettingsRepository,
	TransactionRunner,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { sleep } from '@n8n/utils/sleep';
import { OperationalError } from '@n8n/errors';
import { randomUUID } from 'node:crypto';

import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';

let dbLockService: DbLockService;
let isPostgres: boolean;

// Separate DataSource with its own connection for holding locks during
// contention tests. The main DataSource may have poolSize=1 in CI
// (set by setup-testcontainers.js), so we need an independent connection
// to hold a lock while the service tries to acquire it on the main pool.
let holdLockDs: DataSource;

beforeAll(async () => {
	await testDb.init();
	dbLockService = Container.get(DbLockService);
	const globalConfig = Container.get(GlobalConfig);
	isPostgres = globalConfig.database.type === 'postgresdb';

	if (isPostgres) {
		holdLockDs = new DataSource({
			type: 'postgres',
			...Container.get(DbConnectionOptions).getPostgresOverrides(),
			schema: globalConfig.database.postgresdb.schema,
		});
		await holdLockDs.initialize();
	}
});

afterAll(async () => {
	if (holdLockDs?.isInitialized) {
		await holdLockDs.destroy();
	}
	await testDb.terminate();
});

describe('DbLockService', () => {
	describe('withLock', () => {
		it('should execute the callback inside a transaction', async () => {
			const result = await dbLockService.withLock(DbLock.TEST, async (tx) => {
				expect(tx).toBeDefined();
				expect(tx.queryRunner).toBeDefined();
				return 'done';
			});

			expect(result).toBe('done');
		});

		it('should return the value from the callback', async () => {
			const result = await dbLockService.withLock(DbLock.TEST, async () => 42);
			expect(result).toBe(42);
		});

		it('should roll back the transaction when the callback throws', async () => {
			await expect(
				dbLockService.withLock(DbLock.TEST, async () => {
					throw new Error('rollback me');
				}),
			).rejects.toThrow('rollback me');
		});

		it('should roll back credential writes when the settings write fails', async () => {
			const credentialsRepository = Container.get(CredentialsRepository);
			const settingsRepository = Container.get(SettingsRepository);
			const oldCredential = await credentialsRepository.save(
				credentialsRepository.create({
					id: randomUUID(),
					name: 'Old provider connection',
					type: 'openAiApi',
					data: 'old-encrypted',
					usageScope: 'instance',
				}),
			);
			const newCredentialId = randomUUID();
			const settingsKey = `test.atomic-settings.${randomUUID()}`;

			// The credential writes are sealed; with no check registered, enforcement clears.
			const policyCleared = await Container.get(PolicyEnforcementService).enforceCredentialSave(
				{
					credential: { id: null, type: 'openAiApi' },
					storedCredential: null,
					projectId: null,
				},
				{ kind: 'system', reason: 'integration' },
			);

			await expect(
				dbLockService.withLockContext(DbLock.TEST, async (ctx) => {
					await credentialsRepository.saveInstanceCredential(
						credentialsRepository.create({
							id: newCredentialId,
							name: 'Atomic provider connection',
							type: 'openAiApi',
							data: 'encrypted',
							usageScope: 'instance',
						}),
						{ ...ctx, policyCleared },
					);
					await credentialsRepository.deleteInstanceCredentialIfUnassigned(oldCredential.id, ctx);
					await settingsRepository.upsertByKey(settingsKey, '{}', false, ctx);
					throw new Error('rollback both');
				}),
			).rejects.toThrow('rollback both');

			expect(await credentialsRepository.findOneBy({ id: oldCredential.id })).not.toBeNull();
			expect(await credentialsRepository.findOneBy({ id: newCredentialId })).toBeNull();
			expect(await settingsRepository.findByKey(settingsKey)).toBeNull();
		});

		it('should roll back an in-place credential update when the settings write fails', async () => {
			const credentialsRepository = Container.get(CredentialsRepository);
			const settingsRepository = Container.get(SettingsRepository);
			const credential = await credentialsRepository.save(
				credentialsRepository.create({
					id: randomUUID(),
					name: 'Original provider connection',
					type: 'openAiApi',
					data: 'old-encrypted',
					usageScope: 'instance',
				}),
			);
			const settingsKey = `test.atomic-settings.${randomUUID()}`;
			const policyCleared = await Container.get(PolicyEnforcementService).enforceCredentialSave(
				{
					credential: { id: credential.id, type: credential.type },
					storedCredential: { id: credential.id, type: credential.type },
					projectId: null,
				},
				{ kind: 'system', reason: 'integration' },
			);

			await expect(
				dbLockService.withLockContext(DbLock.TEST, async (ctx) => {
					await credentialsRepository.updateInstanceCredential(
						credential.id,
						{
							id: credential.id,
							name: 'Updated provider connection',
							type: credential.type,
							data: 'new-encrypted',
						},
						{ ...ctx, policyCleared },
					);
					await settingsRepository.upsertByKey(settingsKey, '{}', false, ctx);
					throw new Error('rollback both');
				}),
			).rejects.toThrow('rollback both');

			expect(await credentialsRepository.findOneByOrFail({ id: credential.id })).toMatchObject({
				name: 'Original provider connection',
				data: 'old-encrypted',
			});
			expect(await settingsRepository.findByKey(settingsKey)).toBeNull();
		});
	});

	describe('lockInTransaction (Postgres)', () => {
		// Tries the lock on the separate connection, so the answer does not wait for the lock.
		const isLockFreeElsewhere = async () =>
			await holdLockDs.manager.transaction(async (tx) => {
				const [row]: Array<{ locked: boolean }> = await tx.query(
					'SELECT pg_try_advisory_xact_lock($1) AS locked',
					[DbLock.TEST],
				);
				return row.locked;
			});

		it('holds the lock until the caller transaction commits', async () => {
			if (!isPostgres) return;

			const freeWhileHeld = await Container.get(TransactionRunner).run({}, async (ctx) => {
				await dbLockService.lockInTransaction(DbLock.TEST, ctx);
				return await isLockFreeElsewhere();
			});

			expect(freeWhileHeld).toBe(false);
			expect(await isLockFreeElsewhere()).toBe(true);
		});

		it('releases the lock when the caller transaction rolls back', async () => {
			if (!isPostgres) return;
			let freeWhileHeld: boolean | undefined;

			await expect(
				Container.get(TransactionRunner).run({}, async (ctx) => {
					await dbLockService.lockInTransaction(DbLock.TEST, ctx);
					freeWhileHeld = await isLockFreeElsewhere();
					throw new Error('Caller failed');
				}),
			).rejects.toThrow('Caller failed');

			expect(freeWhileHeld).toBe(false);
			expect(await isLockFreeElsewhere()).toBe(true);
		});
	});

	describe('tryWithLock', () => {
		it('should execute the callback when no contention', async () => {
			const result = await dbLockService.tryWithLock(DbLock.TEST, async (tx) => {
				expect(tx).toBeDefined();
				return 'acquired';
			});

			expect(result).toBe('acquired');
		});
	});

	describe('advisory lock serialization (Postgres)', () => {
		it('should serialize concurrent withLock calls', async () => {
			if (!isPostgres) return;

			const executionOrder: string[] = [];

			let lockAcquired!: () => void;
			const lockAcquiredPromise = new Promise<void>((resolve) => {
				lockAcquired = resolve;
			});

			// First call: hold lock on the separate connection
			const first = holdLockDs.manager.transaction(async (tx) => {
				await tx.query('SELECT pg_advisory_xact_lock($1)', [DbLock.TEST]);
				executionOrder.push('first:start');
				lockAcquired();
				await sleep(300);
				executionOrder.push('first:end');
				return 'first';
			});

			await lockAcquiredPromise;

			// Second call via the service: should block until first releases the lock
			const second = dbLockService.withLock(DbLock.TEST, async () => {
				executionOrder.push('second:start');
				return 'second';
			});

			const results = await Promise.all([first, second]);

			expect(results).toEqual(['first', 'second']);
			// The second call should only start after the first call ends
			expect(executionOrder).toEqual(['first:start', 'first:end', 'second:start']);
		});

		it('should throw OperationalError when withLock times out', async () => {
			if (!isPostgres) return;

			let lockAcquired!: () => void;
			const lockAcquiredPromise = new Promise<void>((resolve) => {
				lockAcquired = resolve;
			});

			// Hold the lock on the separate connection
			const holdLockPromise = holdLockDs.manager.transaction(async (tx) => {
				await tx.query('SELECT pg_advisory_xact_lock($1)', [DbLock.TEST]);
				lockAcquired();
				await sleep(2000);
			});

			await lockAcquiredPromise;

			// Try to acquire on the main connection with a short timeout — should fail
			await expect(
				dbLockService.withLock(DbLock.TEST, async () => 'should not reach', {
					timeoutMs: 200,
				}),
			).rejects.toThrow(OperationalError);

			await holdLockPromise;
		});

		it('should throw OperationalError when tryWithLock cannot acquire', async () => {
			if (!isPostgres) return;

			let lockAcquired!: () => void;
			const lockAcquiredPromise = new Promise<void>((resolve) => {
				lockAcquired = resolve;
			});

			// Hold the lock on the separate connection
			const holdLockPromise = holdLockDs.manager.transaction(async (tx) => {
				await tx.query('SELECT pg_advisory_xact_lock($1)', [DbLock.TEST]);
				lockAcquired();
				await sleep(2000);
			});

			await lockAcquiredPromise;

			// tryWithLock on the main connection should fail immediately
			const error = await dbLockService
				.tryWithLock(DbLock.TEST, async () => 'should not reach')
				.catch((e: unknown) => e);

			expect(error).toBeInstanceOf(OperationalError);
			expect((error as OperationalError).message).toMatch(/already held by another process/);

			await holdLockPromise;
		});

		it('tryWithLock should succeed when lock is not held', async () => {
			if (!isPostgres) return;

			const result = await dbLockService.tryWithLock(DbLock.TEST, async () => 'free');
			expect(result).toBe('free');
		});
	});

	describe('subKey scoping (Postgres)', () => {
		it('should not block when the same lock ID is held with a different subKey', async () => {
			if (!isPostgres) return;

			let lockAcquired!: () => void;
			const lockAcquiredPromise = new Promise<void>((resolve) => {
				lockAcquired = resolve;
			});

			// Hold (TEST, 1) on the separate connection
			const holdLockPromise = holdLockDs.manager.transaction(async (tx) => {
				await tx.query('SELECT pg_advisory_xact_lock($1, $2)', [DbLock.TEST, 1]);
				lockAcquired();
				await sleep(500);
			});

			await lockAcquiredPromise;

			// (TEST, 2) must be acquirable immediately — timeoutMs turns a wrongly
			// blocking lock into a test failure instead of a hang
			const result = await dbLockService.withLock(DbLock.TEST, async () => 'independent', {
				subKey: 2,
				timeoutMs: 200,
			});
			expect(result).toBe('independent');

			await holdLockPromise;
		});

		it('should serialize callers on the same lock ID and subKey', async () => {
			if (!isPostgres) return;

			const executionOrder: string[] = [];

			let lockAcquired!: () => void;
			const lockAcquiredPromise = new Promise<void>((resolve) => {
				lockAcquired = resolve;
			});

			const first = holdLockDs.manager.transaction(async (tx) => {
				await tx.query('SELECT pg_advisory_xact_lock($1, $2)', [DbLock.TEST, 1]);
				executionOrder.push('first:start');
				lockAcquired();
				await sleep(300);
				executionOrder.push('first:end');
				return 'first';
			});

			await lockAcquiredPromise;

			const second = dbLockService.withLock(
				DbLock.TEST,
				async () => {
					executionOrder.push('second:start');
					return 'second';
				},
				{ subKey: 1, waitIndefinitely: true },
			);

			const results = await Promise.all([first, second]);

			expect(results).toEqual(['first', 'second']);
			expect(executionOrder).toEqual(['first:start', 'first:end', 'second:start']);
		});
	});
});
