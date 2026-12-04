import type { Logger } from '@n8n/backend-common';
import type {
	CredentialsRepository,
	OperationContext,
	ProjectRelationRepository,
	RoleRepository,
	SharedCredentialsRepository,
	Transaction,
	TransactionRunner,
	User,
	UserRepository,
} from '@n8n/db';
import type { EntityManager } from '@n8n/typeorm';
import type { Cipher } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import type { RoleService } from '@n8n/backend-services';

import { SYSTEM_RESOLVER_ID } from '../../constants';
import { DynamicCredentialUserEntry } from '../../database/entities/dynamic-credential-user-entry';
import type { DynamicCredentialUserEntryRepository } from '../../database/repositories/dynamic-credential-user-entry.repository';
import { CredentialConnectionStatusService } from '../credential-connection-status.service';

/** Build a minimal User-shaped object that satisfies `hasGlobalScope`. */
const makeUser = (id: string, globalScopes: string[] = []): User =>
	({ id, role: { scopes: globalScopes.map((slug) => ({ slug })) } }) as unknown as User;

const makeEntry = (credentialId: string, userId: string, data = ''): DynamicCredentialUserEntry => {
	const e = new DynamicCredentialUserEntry();
	e.credentialId = credentialId;
	e.userId = userId;
	e.data = data;
	return e;
};

describe('CredentialConnectionStatusService', () => {
	const repository = mock<DynamicCredentialUserEntryRepository>();
	const userRepository = mock<UserRepository>();
	const credentialsRepository = mock<CredentialsRepository>();
	const sharedCredentialsRepository = mock<SharedCredentialsRepository>();
	const roleService = mock<RoleService>();
	const projectRelationRepository = mock<ProjectRelationRepository>();
	const cipher = mock<Cipher>();
	const logger = mock<Logger>();
	const em = mock<EntityManager>();
	const roleRepository = mock<RoleRepository>();
	const transactionRunner = mock<TransactionRunner>();

	const service = new CredentialConnectionStatusService(
		repository,
		userRepository,
		credentialsRepository,
		sharedCredentialsRepository,
		roleService,
		projectRelationRepository,
		cipher,
		logger,
		roleRepository,
		transactionRunner,
	);

	const CRED_ID = 'cred-1';
	const VALID_CRED_ROLES = ['credential:owner', 'credential:user'];

	beforeEach(() => {
		vi.clearAllMocks();
		roleService.rolesWithScope.mockResolvedValue(VALID_CRED_ROLES);
	});

	// ──────────────────────────── findMyConnections ───────────────────────────

	describe('findMyConnections', () => {
		const storedToken = (tokenData: Record<string, unknown>) =>
			JSON.stringify({ oauthTokenData: tokenData });

		it('returns an empty map without querying when no credential ids are given', async () => {
			const result = await service.findMyConnections('user-1', []);

			expect(result.size).toBe(0);
			expect(repository.findUserConnections).not.toHaveBeenCalled();
		});

		it('reports the provider account the stored token belongs to', async () => {
			repository.findUserConnections.mockResolvedValueOnce([
				makeEntry(CRED_ID, 'user-1', 'encrypted'),
			]);
			cipher.decryptV2.mockResolvedValueOnce(storedToken({ email: 'me@gmail.com' }));

			const result = await service.findMyConnections('user-1', [CRED_ID]);

			expect(result.get(CRED_ID)).toEqual({ accountIdentifier: 'me@gmail.com' });
		});

		it('scopes the lookup to the caller and the system resolver', async () => {
			repository.findUserConnections.mockResolvedValueOnce([]);

			await service.findMyConnections('user-1', [CRED_ID]);

			expect(repository.findUserConnections).toHaveBeenCalledWith('user-1', SYSTEM_RESOLVER_ID, [
				CRED_ID,
			]);
		});

		it('reports a connection with no account when the token carries no identity', async () => {
			// Gmail asks for no identity scope, so Google returns no id_token. Routine,
			// so it must stay silent rather than look like a failure.
			repository.findUserConnections.mockResolvedValueOnce([
				makeEntry(CRED_ID, 'user-1', 'encrypted'),
			]);
			cipher.decryptV2.mockResolvedValueOnce(storedToken({ access_token: 'tok' }));

			const result = await service.findMyConnections('user-1', [CRED_ID]);

			expect(result.has(CRED_ID)).toBe(true);
			expect(result.get(CRED_ID)?.accountIdentifier).toBeUndefined();
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('warns but still reports a connection when its entry cannot be decrypted', async () => {
			// Unreadable stored data breaks the credential at execution too, so it is
			// not the same class of event as a token without an identity claim.
			repository.findUserConnections.mockResolvedValueOnce([
				makeEntry(CRED_ID, 'user-1', 'unreadable'),
			]);
			cipher.decryptV2.mockRejectedValueOnce(new Error('bad decrypt'));

			const result = await service.findMyConnections('user-1', [CRED_ID]);

			expect(result.has(CRED_ID)).toBe(true);
			expect(result.get(CRED_ID)?.accountIdentifier).toBeUndefined();
			expect(logger.warn).toHaveBeenCalledWith(
				expect.stringContaining('Could not read the stored data'),
				expect.objectContaining({ credentialId: CRED_ID }),
			);
		});

		it('still reports a connection when its entry holds no token', async () => {
			repository.findUserConnections.mockResolvedValueOnce([
				makeEntry(CRED_ID, 'user-1', 'encrypted'),
			]);
			cipher.decryptV2.mockResolvedValueOnce(JSON.stringify({ apiKey: 'k' }));

			const result = await service.findMyConnections('user-1', [CRED_ID]);

			expect(result.has(CRED_ID)).toBe(true);
			expect(result.get(CRED_ID)?.accountIdentifier).toBeUndefined();
		});
	});

	// ─────────────────────────── early-exit guards ────────────────────────────

	describe('cleanupOrphanedEntriesForUsers', () => {
		it('is a no-op when userIds is empty', async () => {
			await service.cleanupOrphanedEntriesForUsers([], em);

			expect(repository.findPairsByUserIds).not.toHaveBeenCalled();
			expect(repository.deleteByPairs).not.toHaveBeenCalled();
		});

		it('is a no-op when no entries exist for the given users', async () => {
			repository.findPairsByUserIds.mockResolvedValueOnce([]);

			await service.cleanupOrphanedEntriesForUsers(['user-1'], em);

			expect(repository.deleteByPairs).not.toHaveBeenCalled();
		});
	});

	describe('cleanupOrphanedEntriesForUsersInContext', () => {
		it('is a no-op when userIds is empty', async () => {
			await service.cleanupOrphanedEntriesForUsersInContext([], {});

			expect(transactionRunner.run).not.toHaveBeenCalled();
			expect(roleRepository.runInTransaction).not.toHaveBeenCalled();
		});

		it('runs cleanup inside TransactionRunner and threads OperationContext to repositories', async () => {
			const ctx: OperationContext = { trx: mock<Transaction>() };
			const member = makeUser('user-1');
			transactionRunner.run.mockImplementationOnce(async (passedCtx, fn) => await fn(passedCtx));
			repository.findPairsByUserIds.mockResolvedValueOnce([
				{ credentialId: CRED_ID, userId: 'user-1' },
			]);
			userRepository.findByIdsWithRoleScopes.mockResolvedValueOnce([member]);
			sharedCredentialsRepository.findPairsWithCredentialAccess.mockResolvedValueOnce([]);
			credentialsRepository.findGloballyConnectableIds.mockResolvedValueOnce([]);

			await service.cleanupOrphanedEntriesForUsersInContext(['user-1'], ctx);

			expect(transactionRunner.run).toHaveBeenCalledWith(ctx, expect.any(Function));
			expect(roleRepository.runInTransaction).not.toHaveBeenCalled();
			expect(repository.findPairsByUserIds).toHaveBeenCalledWith(['user-1'], undefined, ctx);
			expect(userRepository.findByIdsWithRoleScopes).toHaveBeenCalledWith(['user-1'], ctx);
			expect(sharedCredentialsRepository.findPairsWithCredentialAccess).toHaveBeenCalledWith(
				[{ credentialId: CRED_ID, userId: 'user-1' }],
				'credential:connect',
				VALID_CRED_ROLES,
				ctx,
			);
			expect(credentialsRepository.findGloballyConnectableIds).toHaveBeenCalledWith([CRED_ID], ctx);
			expect(repository.deleteByPairs).toHaveBeenCalledWith(
				[{ credentialId: CRED_ID, userId: 'user-1' }],
				ctx,
			);
		});
	});

	// ───────────── selectOrphanedPairs — decision matrix ─────────────────────

	describe('selectOrphanedPairs (via cleanupOrphanedEntriesForUsers)', () => {
		it('marks pair as orphaned when the user has been deleted from the DB', async () => {
			// ARRANGE
			repository.findPairsByUserIds.mockResolvedValueOnce([
				{ credentialId: CRED_ID, userId: 'deleted-user' },
			]);
			userRepository.findByIdsWithRoleScopes.mockResolvedValueOnce([]); // user no longer exists

			// ACT
			await service.cleanupOrphanedEntriesForUsers(['deleted-user'], em);

			// ASSERT — deleted user → always orphaned
			expect(repository.deleteByPairs).toHaveBeenCalledWith(
				[{ credentialId: CRED_ID, userId: 'deleted-user' }],
				em,
			);
		});

		it('retains pair for a global admin (has credential:connect in global role scopes)', async () => {
			// ARRANGE
			const admin = makeUser('admin-1', ['credential:connect']);
			repository.findPairsByUserIds.mockResolvedValueOnce([
				{ credentialId: CRED_ID, userId: 'admin-1' },
			]);
			userRepository.findByIdsWithRoleScopes.mockResolvedValueOnce([admin]);
			// Even if the project check returned nothing, admin is retained in-memory
			sharedCredentialsRepository.findPairsWithCredentialAccess.mockResolvedValueOnce([]);
			credentialsRepository.findGloballyConnectableIds.mockResolvedValueOnce([]);

			// ACT
			await service.cleanupOrphanedEntriesForUsers(['admin-1'], em);

			// ASSERT — hasGlobalScope is true → pair retained → nothing deleted
			expect(repository.deleteByPairs).not.toHaveBeenCalled();
		});

		it('retains pair for a connect-only sharee (has credential:connect but not credential:update)', async () => {
			// ARRANGE — a `credential:user` sharee can still connect their own account,
			// so their per-user entry must survive even without edit rights.
			const sharee = makeUser('sharee-1'); // no global scope
			repository.findPairsByUserIds.mockResolvedValueOnce([
				{ credentialId: CRED_ID, userId: 'sharee-1' },
			]);
			userRepository.findByIdsWithRoleScopes.mockResolvedValueOnce([sharee]);
			// Project path retained via credential:connect
			sharedCredentialsRepository.findPairsWithCredentialAccess.mockResolvedValueOnce([
				{ credentialId: CRED_ID, userId: 'sharee-1' },
			]);
			credentialsRepository.findGloballyConnectableIds.mockResolvedValueOnce([]);

			// ACT
			await service.cleanupOrphanedEntriesForUsers(['sharee-1'], em);

			// ASSERT — retention is evaluated against credential:connect, not credential:update
			expect(roleService.rolesWithScope).toHaveBeenCalledWith(
				'credential',
				'credential:connect',
				expect.any(Function),
			);
			expect(sharedCredentialsRepository.findPairsWithCredentialAccess).toHaveBeenCalledWith(
				[{ credentialId: CRED_ID, userId: 'sharee-1' }],
				'credential:connect',
				VALID_CRED_ROLES,
				em,
			);
			expect(repository.deleteByPairs).not.toHaveBeenCalled();
		});

		it('retains pair for a member who still has project-level credential:update', async () => {
			// ARRANGE
			const member = makeUser('member-1'); // no global scope
			repository.findPairsByUserIds.mockResolvedValueOnce([
				{ credentialId: CRED_ID, userId: 'member-1' },
			]);
			userRepository.findByIdsWithRoleScopes.mockResolvedValueOnce([member]);
			// DB check confirms the project path is still alive
			sharedCredentialsRepository.findPairsWithCredentialAccess.mockResolvedValueOnce([
				{ credentialId: CRED_ID, userId: 'member-1' },
			]);
			credentialsRepository.findGloballyConnectableIds.mockResolvedValueOnce([]);

			// ACT
			await service.cleanupOrphanedEntriesForUsers(['member-1'], em);

			// ASSERT — project path still valid → pair retained
			expect(repository.deleteByPairs).not.toHaveBeenCalled();
		});

		it('deletes pair for a member who lost all credential:update access paths', async () => {
			// ARRANGE
			const member = makeUser('member-1'); // no global scope
			repository.findPairsByUserIds.mockResolvedValueOnce([
				{ credentialId: CRED_ID, userId: 'member-1' },
			]);
			userRepository.findByIdsWithRoleScopes.mockResolvedValueOnce([member]);
			// No retained pairs — member was unshared / removed / role downgraded
			sharedCredentialsRepository.findPairsWithCredentialAccess.mockResolvedValueOnce([]);
			credentialsRepository.findGloballyConnectableIds.mockResolvedValueOnce([]);

			// ACT
			await service.cleanupOrphanedEntriesForUsers(['member-1'], em);

			// ASSERT — no access path survives → pair is orphaned
			expect(repository.deleteByPairs).toHaveBeenCalledWith(
				[{ credentialId: CRED_ID, userId: 'member-1' }],
				em,
			);
		});

		it('retains pair for a multi-path consumer when at least one project path survives', async () => {
			// ARRANGE — user has entries for the same credential under two resolvers;
			// deduplication in deleteOrphanedPairs collapses them to one logical pair.
			const member = makeUser('member-1');
			repository.findPairsByUserIds.mockResolvedValueOnce([
				{ credentialId: CRED_ID, userId: 'member-1' }, // resolver A
				{ credentialId: CRED_ID, userId: 'member-1' }, // resolver B (duplicate pair)
			]);
			userRepository.findByIdsWithRoleScopes.mockResolvedValueOnce([member]);
			// One project path was removed, but the second survives
			sharedCredentialsRepository.findPairsWithCredentialAccess.mockResolvedValueOnce([
				{ credentialId: CRED_ID, userId: 'member-1' },
			]);
			credentialsRepository.findGloballyConnectableIds.mockResolvedValueOnce([]);

			// ACT
			await service.cleanupOrphanedEntriesForUsers(['member-1'], em);

			// ASSERT — surviving path keeps the entry
			expect(repository.deleteByPairs).not.toHaveBeenCalled();
		});

		it('retains pair for a recipient of a global end-user credential share', async () => {
			// ARRANGE — no project share at all, only a global (isGlobal + isResolvable) share
			const recipient = makeUser('recipient-1'); // no global scope
			repository.findPairsByUserIds.mockResolvedValueOnce([
				{ credentialId: CRED_ID, userId: 'recipient-1' },
			]);
			userRepository.findByIdsWithRoleScopes.mockResolvedValueOnce([recipient]);
			sharedCredentialsRepository.findPairsWithCredentialAccess.mockResolvedValueOnce([]);
			credentialsRepository.findGloballyConnectableIds.mockResolvedValueOnce([CRED_ID]);

			// ACT
			await service.cleanupOrphanedEntriesForUsers(['recipient-1'], em);

			// ASSERT — global end-user share retains the connection
			expect(repository.deleteByPairs).not.toHaveBeenCalled();
		});

		it('deletes pair when the credential is globally shared but not an end-user credential', async () => {
			// ARRANGE — a static global credential grants no connect access
			const recipient = makeUser('recipient-1'); // no global scope
			repository.findPairsByUserIds.mockResolvedValueOnce([
				{ credentialId: CRED_ID, userId: 'recipient-1' },
			]);
			userRepository.findByIdsWithRoleScopes.mockResolvedValueOnce([recipient]);
			sharedCredentialsRepository.findPairsWithCredentialAccess.mockResolvedValueOnce([]);
			credentialsRepository.findGloballyConnectableIds.mockResolvedValueOnce([]);

			// ACT
			await service.cleanupOrphanedEntriesForUsers(['recipient-1'], em);

			// ASSERT
			expect(repository.deleteByPairs).toHaveBeenCalledWith(
				[{ credentialId: CRED_ID, userId: 'recipient-1' }],
				em,
			);
		});

		it('handles mixed batch: deletes orphaned pair and retains the one with access', async () => {
			// ARRANGE
			const lostMember = makeUser('user-lost');
			const activeMember = makeUser('user-active');
			const CRED_A = 'cred-a';
			const CRED_B = 'cred-b';

			repository.findPairsByUserIds.mockResolvedValueOnce([
				{ credentialId: CRED_A, userId: 'user-lost' },
				{ credentialId: CRED_B, userId: 'user-active' },
			]);
			userRepository.findByIdsWithRoleScopes.mockResolvedValueOnce([lostMember, activeMember]);
			// Only user-active retains access
			sharedCredentialsRepository.findPairsWithCredentialAccess.mockResolvedValueOnce([
				{ credentialId: CRED_B, userId: 'user-active' },
			]);
			credentialsRepository.findGloballyConnectableIds.mockResolvedValueOnce([]);

			// ACT
			await service.cleanupOrphanedEntriesForUsers(['user-lost', 'user-active'], em);

			// ASSERT — only the orphaned pair is deleted
			expect(repository.deleteByPairs).toHaveBeenCalledWith(
				[{ credentialId: CRED_A, userId: 'user-lost' }],
				em,
			);
		});
	});

	describe('credentialId scoping', () => {
		it('scopes the entry scan to the given credential when credentialId is provided', async () => {
			repository.findPairsByUserIds.mockResolvedValueOnce([]);

			await service.cleanupOrphanedEntriesForUsers(['user-1'], em, 'cred-9');

			expect(repository.findPairsByUserIds).toHaveBeenCalledWith(['user-1'], 'cred-9', em);
		});

		it('does not filter by credential when credentialId is omitted', async () => {
			repository.findPairsByUserIds.mockResolvedValueOnce([]);

			await service.cleanupOrphanedEntriesForUsers(['user-1'], em);

			expect(repository.findPairsByUserIds).toHaveBeenCalledWith(['user-1'], undefined, em);
		});
	});

	describe('cleanupOrphanedEntriesForProjects', () => {
		it('is a no-op when projectIds is empty', async () => {
			await service.cleanupOrphanedEntriesForProjects('cred-1', [], em);

			expect(em.findBy).not.toHaveBeenCalled();
			expect(repository.findPairsByUserIds).not.toHaveBeenCalled();
		});

		it('resolves distinct project members and prunes the credential scoped to them', async () => {
			em.findBy.mockResolvedValueOnce([
				{ userId: 'user-a' },
				{ userId: 'user-b' },
				{ userId: 'user-a' }, // duplicate across projects
			] as never);
			repository.findPairsByUserIds.mockResolvedValueOnce([]); // no entries → early return

			await service.cleanupOrphanedEntriesForProjects('cred-1', ['proj-1', 'proj-2'], em);

			expect(em.findBy).toHaveBeenCalledWith(
				projectRelationRepository.target,
				expect.objectContaining({ projectId: expect.anything() }),
			);
			expect(repository.findPairsByUserIds).toHaveBeenCalledWith(
				['user-a', 'user-b'],
				'cred-1',
				em,
			);
		});
	});

	describe('deleteOrphanedPairs — DB check scope', () => {
		it('skips the project DB check when every user has been deleted', async () => {
			// ARRANGE — no user record in DB → pairsToCheck is empty → DB query skipped
			repository.findPairsByUserIds.mockResolvedValueOnce([
				{ credentialId: CRED_ID, userId: 'ghost-user' },
			]);
			userRepository.findByIdsWithRoleScopes.mockResolvedValueOnce([]);

			// ACT
			await service.cleanupOrphanedEntriesForUsers(['ghost-user'], em);

			// ASSERT
			expect(sharedCredentialsRepository.findPairsWithCredentialAccess).not.toHaveBeenCalled();
			expect(repository.deleteByPairs).toHaveBeenCalledWith(
				[{ credentialId: CRED_ID, userId: 'ghost-user' }],
				em,
			);
		});
	});
});
