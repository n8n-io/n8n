import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { TransactionRunner, type OperationContext } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { TypeAvailabilityPolicyScope } from '@/modules/type-availability-policies/database/entities/type-availability-policy-scope.entity';
import { TypeAvailabilityPolicyAttachmentRepository } from '@/modules/type-availability-policies/database/repositories/type-availability-policy-attachment.repository';
import { TypeAvailabilityPolicyScopeRepository } from '@/modules/type-availability-policies/database/repositories/type-availability-policy-scope.repository';
import { TypeAvailabilityPolicyRepository } from '@/modules/type-availability-policies/database/repositories/type-availability-policy.repository';
import type {
	PolicyAction,
	PolicyRule,
} from '@/modules/type-availability-policies/policy-rule.types';

const KIND = 'node-types';

/** A non-transactional caller passes the root context. */
const ROOT: OperationContext = {};

const DENY_SLACK: PolicyRule = {
	id: 'rule-1',
	action: 'deny',
	selector: { kind: 'name', value: 'n8n-nodes-base.slack' },
};

const ALLOW_BASE: PolicyRule = {
	id: 'rule-2',
	action: 'allow',
	selector: { kind: 'package', value: 'n8n-nodes-base' },
};

describe('type availability policy repositories', () => {
	let policyRepo: TypeAvailabilityPolicyRepository;
	let scopeRepo: TypeAvailabilityPolicyScopeRepository;
	let attachmentRepo: TypeAvailabilityPolicyAttachmentRepository;
	let transactionRunner: TransactionRunner;

	beforeAll(async () => {
		await testModules.loadModules(['type-availability-policies']);
		await testDb.init();
		policyRepo = Container.get(TypeAvailabilityPolicyRepository);
		scopeRepo = Container.get(TypeAvailabilityPolicyScopeRepository);
		attachmentRepo = Container.get(TypeAvailabilityPolicyAttachmentRepository);
		transactionRunner = Container.get(TransactionRunner);
	});

	beforeEach(async () => {
		await testDb.truncate([
			'TypeAvailabilityPolicyAttachment',
			'TypeAvailabilityPolicyScope',
			'TypeAvailabilityPolicy',
		]);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	async function createPolicy(rules: PolicyRule[] = [DENY_SLACK]) {
		return await policyRepo.createPolicy({ kind: KIND, rules, updatedBy: 'user-1' }, ROOT);
	}

	async function createInstanceScope() {
		const { scope } = await scopeRepo.createScopeIfAbsent(
			{ kind: KIND, projectId: null, defaultAction: 'allow', updatedBy: 'user-1' },
			ROOT,
		);
		return scope;
	}

	async function createProjectScope(projectId: string, defaultAction: PolicyAction = 'allow') {
		const { scope } = await scopeRepo.createScopeIfAbsent(
			{ kind: KIND, projectId, defaultAction, updatedBy: 'user-1' },
			ROOT,
		);
		return scope;
	}

	/** The instance scope plus two project scopes, all carrying the one policy. */
	async function attachToThreeScopes(policyId: string) {
		const scopes = [
			await createInstanceScope(),
			await createProjectScope((await createTeamProject()).id),
			await createProjectScope((await createTeamProject()).id),
		];

		for (const scope of scopes) {
			await attachmentRepo.replaceAttachmentsForScope(
				scope.id,
				[{ policyId, priority: 0, isFloor: false }],
				ROOT,
			);
		}

		return scopes;
	}

	async function versionsOf(scopes: Array<{ id: string }>) {
		return await Promise.all(
			scopes.map(async (scope) => (await scopeRepo.findScopeById(scope.id, ROOT))?.version),
		);
	}

	describe('TypeAvailabilityPolicyRepository', () => {
		it('creates a policy with a generated id at version 1', async () => {
			const policy = await createPolicy();

			expect(policy.id).toEqual(expect.any(String));
			expect(policy.version).toBe(1);
			expect(await policyRepo.findByIdAndKind(policy.id, KIND, ROOT)).toMatchObject({
				rules: [DENY_SLACK],
			});
		});

		it('round-trips the rules document', async () => {
			const policy = await createPolicy([DENY_SLACK, ALLOW_BASE]);

			const stored = await policyRepo.findByIdAndKind(policy.id, KIND, ROOT);

			expect(stored?.rules).toEqual([DENY_SLACK, ALLOW_BASE]);
		});

		it('does not find a document of another kind by id alone', async () => {
			const other = await policyRepo.createPolicy(
				{ kind: 'other-kind', rules: [DENY_SLACK], updatedBy: 'user-1' },
				ROOT,
			);

			expect(await policyRepo.findByIdAndKind(other.id, KIND, ROOT)).toBeNull();
			expect(await policyRepo.findByIdAndKind(other.id, 'other-kind', ROOT)).not.toBeNull();
		});

		it('bumps the version when the rules change', async () => {
			const policy = await createPolicy();

			const updated = await policyRepo.updateRules(policy.id, [ALLOW_BASE], 'user-2', ROOT);

			expect(updated?.version).toBe(2);
			expect(updated?.rules).toEqual([ALLOW_BASE]);
			expect(updated?.updatedBy).toBe('user-2');
		});

		it('leaves the version alone when the rules are unchanged', async () => {
			const policy = await createPolicy([DENY_SLACK, ALLOW_BASE]);

			const updated = await policyRepo.updateRules(
				policy.id,
				[DENY_SLACK, ALLOW_BASE],
				'user-2',
				ROOT,
			);

			expect(updated?.version).toBe(1);
			expect(updated?.updatedBy).toBe('user-1');
		});

		it('treats reordered rules as a change, since order decides first match', async () => {
			const policy = await createPolicy([DENY_SLACK, ALLOW_BASE]);

			const updated = await policyRepo.updateRules(
				policy.id,
				[ALLOW_BASE, DENY_SLACK],
				'user-2',
				ROOT,
			);

			expect(updated?.version).toBe(2);
		});

		// Sequential only — the overlapping case is covered by the unit test on the
		// repository, since neither database lets this suite interleave two writers.
		it('bumps the version once per change, and round-trips the rules each time', async () => {
			const policy = await createPolicy([DENY_SLACK]);

			await policyRepo.updateRules(policy.id, [ALLOW_BASE], 'user-2', ROOT);
			await policyRepo.updateRules(policy.id, [DENY_SLACK], 'user-3', ROOT);
			const third = await policyRepo.updateRules(policy.id, [ALLOW_BASE, DENY_SLACK], 'u', ROOT);

			expect(third?.version).toBe(4);
			expect(third?.rules).toEqual([ALLOW_BASE, DENY_SLACK]);
		});

		it('treats a differently-ordered rule object as unchanged', async () => {
			const policy = await createPolicy([DENY_SLACK]);
			// Same rule, keys serialised in another order — as a client or an env
			// config could plausibly send it.
			const reordered = {
				selector: { value: 'n8n-nodes-base.slack', kind: 'name' },
				action: 'deny',
				id: 'rule-1',
			} as unknown as PolicyRule;

			const updated = await policyRepo.updateRules(policy.id, [reordered], 'user-2', ROOT);

			expect(updated?.version).toBe(1);
			expect(updated?.updatedBy).toBe('user-1');
		});

		it('returns null when updating a policy that does not exist', async () => {
			expect(await policyRepo.updateRules('missing', [ALLOW_BASE], 'user-1', ROOT)).toBeNull();
		});

		it('finds many by id and ignores unknown ids', async () => {
			const a = await createPolicy();
			const b = await createPolicy([ALLOW_BASE]);

			const found = await policyRepo.findManyByIds([a.id, b.id, 'missing'], ROOT);

			expect(found.map((p) => p.id).sort()).toEqual([a.id, b.id].sort());
		});

		it('finds many by id under a row lock inside a transaction', async () => {
			const a = await createPolicy();
			const b = await createPolicy([ALLOW_BASE]);

			const found = await transactionRunner.run(ROOT, async (ctx) => {
				return await policyRepo.findManyByIds([b.id, a.id], ctx, true);
			});

			expect(found.map((p) => p.id)).toEqual([a.id, b.id].sort());
		});

		it('lists only policy documents of the requested kind', async () => {
			const first = await createPolicy([DENY_SLACK]);
			const second = await createPolicy([ALLOW_BASE]);
			await policyRepo.createPolicy(
				{ kind: 'other-kind', rules: [DENY_SLACK], updatedBy: 'user-1' },
				ROOT,
			);

			const found = await policyRepo.findByKind(KIND, ROOT);

			expect(found.map((p) => p.id).sort()).toEqual([first.id, second.id].sort());
		});

		it('refuses to delete a policy that is still attached', async () => {
			const policy = await createPolicy();
			const scope = await createInstanceScope();
			await attachmentRepo.replaceAttachmentsForScope(
				scope.id,
				[{ policyId: policy.id, priority: 0, isFloor: false }],
				ROOT,
			);

			await expect(policyRepo.deletePolicy(policy.id, ROOT)).rejects.toThrow();
			expect(await policyRepo.findByIdAndKind(policy.id, KIND, ROOT)).not.toBeNull();
		});

		it('deletes a policy once it is detached', async () => {
			const policy = await createPolicy();
			const other = await createPolicy([ALLOW_BASE]);
			const scope = await createInstanceScope();
			await attachmentRepo.replaceAttachmentsForScope(
				scope.id,
				[{ policyId: policy.id, priority: 0, isFloor: false }],
				ROOT,
			);

			await attachmentRepo.replaceAttachmentsForScope(scope.id, [], ROOT);
			await policyRepo.deletePolicy(policy.id, ROOT);

			expect(await policyRepo.findByIdAndKind(policy.id, KIND, ROOT)).toBeNull();
			expect(await policyRepo.findByIdAndKind(other.id, KIND, ROOT)).not.toBeNull();
		});
	});

	describe('TypeAvailabilityPolicyScopeRepository', () => {
		it('finds the instance scope by a null projectId', async () => {
			const scope = await createInstanceScope();

			const found = await scopeRepo.findScopeByKindAndProject(KIND, null, ROOT);

			expect(found?.id).toBe(scope.id);
			expect(found?.projectId).toBeNull();
		});

		it('does not confuse a project scope with the instance scope', async () => {
			const project = await createTeamProject();
			await createInstanceScope();
			const projectScope = await createProjectScope(project.id, 'deny');

			const found = await scopeRepo.findScopeByKindAndProject(KIND, project.id, ROOT);

			expect(found?.id).toBe(projectScope.id);
			expect(found?.defaultAction).toBe('deny');
		});

		it('rejects a second instance scope for the same kind at the database level', async () => {
			await createInstanceScope();

			const rawScopeRepo = Container.get(DataSource).getRepository(TypeAvailabilityPolicyScope);
			const secondRow = rawScopeRepo.create({
				kind: KIND,
				projectId: null,
				defaultAction: 'deny',
				updatedBy: 'user-2',
				version: 1,
			});

			await expect(rawScopeRepo.save(secondRow)).rejects.toThrow();
		});

		it('bumps the version when the default action changes', async () => {
			const scope = await createInstanceScope();

			const updated = await scopeRepo.updateDefaultAction(scope.id, 'deny', 'user-2', ROOT);

			expect(updated?.version).toBe(2);
			expect(updated?.defaultAction).toBe('deny');
		});

		it('leaves the version alone when the default action is unchanged', async () => {
			const scope = await createInstanceScope();

			const updated = await scopeRepo.updateDefaultAction(scope.id, 'allow', 'user-2', ROOT);

			expect(updated?.version).toBe(1);
		});

		it('bumps many versions at once', async () => {
			const project = await createTeamProject();
			const untouchedProject = await createTeamProject();
			const instanceScope = await createInstanceScope();
			const projectScope = await createProjectScope(project.id);
			const untouchedScope = await createProjectScope(untouchedProject.id);

			await scopeRepo.bumpVersions([instanceScope.id, projectScope.id], ROOT);

			expect((await scopeRepo.findScopeById(instanceScope.id, ROOT))?.version).toBe(2);
			expect((await scopeRepo.findScopeById(projectScope.id, ROOT))?.version).toBe(2);
			expect((await scopeRepo.findScopeById(untouchedScope.id, ROOT))?.version).toBe(1);
		});

		it('deletes only the named scope and cascades its attachments while keeping the policy', async () => {
			const project = await createTeamProject();
			const scope = await createProjectScope(project.id);
			const otherScope = await createInstanceScope();
			const policy = await createPolicy();
			await attachmentRepo.replaceAttachmentsForScope(
				scope.id,
				[{ policyId: policy.id, priority: 0, isFloor: false }],
				ROOT,
			);

			await scopeRepo.deleteScope(scope.id, ROOT);

			expect(await scopeRepo.findScopeById(scope.id, ROOT)).toBeNull();
			expect(await scopeRepo.findScopeById(otherScope.id, ROOT)).not.toBeNull();
			expect(await attachmentRepo.listAttachmentsForScope(scope.id, ROOT)).toEqual([]);
			expect(await policyRepo.findByIdAndKind(policy.id, KIND, ROOT)).not.toBeNull();
		});

		it('creates the scope when absent and reports it as created', async () => {
			const { scope, created } = await scopeRepo.createScopeIfAbsent(
				{ kind: KIND, projectId: null, defaultAction: 'deny', updatedBy: 'user-1' },
				ROOT,
			);

			expect(created).toBe(true);
			expect(scope.version).toBe(1);
			expect(scope.defaultAction).toBe('deny');
			expect((await scopeRepo.findScopeByKindAndProject(KIND, null, ROOT))?.id).toBe(scope.id);
		});

		it('returns the existing scope untouched, not created, when one already exists', async () => {
			const existing = await createInstanceScope();

			const { scope, created } = await scopeRepo.createScopeIfAbsent(
				{ kind: KIND, projectId: null, defaultAction: 'deny', updatedBy: 'user-2' },
				ROOT,
			);

			expect(created).toBe(false);
			expect(scope.id).toBe(existing.id);
			expect(scope.defaultAction).toBe('allow');
			expect(scope.updatedBy).toBe('user-1');
		});

		describe('containsProjectScope', () => {
			it('is false for an empty id list', async () => {
				expect(await scopeRepo.containsProjectScope([], ROOT)).toBe(false);
			});

			it('is false when every named scope is the instance scope', async () => {
				const instanceScope = await createInstanceScope();

				expect(await scopeRepo.containsProjectScope([instanceScope.id], ROOT)).toBe(false);
			});

			it('is true when one of the named scopes is a project scope', async () => {
				const project = await createTeamProject();
				const instanceScope = await createInstanceScope();
				const projectScope = await createProjectScope(project.id);

				expect(
					await scopeRepo.containsProjectScope([instanceScope.id, projectScope.id], ROOT),
				).toBe(true);
			});

			it('ignores ids that name no scope', async () => {
				await createInstanceScope();

				expect(await scopeRepo.containsProjectScope(['does-not-exist'], ROOT)).toBe(false);
			});

			it('finds a project scope that lands in a later batch', async () => {
				const project = await createTeamProject();
				const projectScope = await createProjectScope(project.id);
				// One batch per ID_QUERY_BATCH_SIZE (10,000) ids: the real id is the 10,001st, so
				// only the second batch can find it.
				const ids = [...Array.from({ length: 10_000 }, (_, i) => `missing-${i}`), projectScope.id];

				expect(await scopeRepo.containsProjectScope(ids, ROOT)).toBe(true);
			});
		});

		it('locks only the scopes that exist and returns their ids', async () => {
			const project = await createTeamProject();
			const instanceScope = await createInstanceScope();
			const projectScope = await createProjectScope(project.id);

			const locked = await transactionRunner.run(ROOT, async (ctx) => {
				return await scopeRepo.lockScopesByIds(
					[projectScope.id, 'does-not-exist', instanceScope.id],
					ctx,
				);
			});

			expect(locked).toEqual([instanceScope.id, projectScope.id].sort());
		});

		it('locks nothing and returns an empty list for an empty input', async () => {
			expect(await scopeRepo.lockScopesByIds([], ROOT)).toEqual([]);
		});

		describe('readFingerprint', () => {
			it('reads zeros from an empty table', async () => {
				expect(await scopeRepo.readFingerprint(ROOT)).toEqual({
					count: 0,
					versionSum: 0,
					newestCreatedAt: 0,
				});
			});

			it('changes when a version is bumped', async () => {
				const scope = await createInstanceScope();
				const before = await scopeRepo.readFingerprint(ROOT);

				await scopeRepo.bumpVersion(scope.id, ROOT);

				expect(await scopeRepo.readFingerprint(ROOT)).not.toEqual(before);
			});

			it('changes when a scope is replaced by another at the same version', async () => {
				const first = await createProjectScope((await createTeamProject()).id);
				const projectId = (await createTeamProject()).id;
				const before = await scopeRepo.readFingerprint(ROOT);

				await Container.get(DataSource)
					.getRepository(TypeAvailabilityPolicyScope)
					.delete({ id: first.id });
				// The timestamp has millisecond precision, so a same-millisecond insert would tie.
				await new Promise((resolve) => setTimeout(resolve, 10));
				const second = await createProjectScope(projectId, 'deny');

				const after = await scopeRepo.readFingerprint(ROOT);
				expect(second.version).toBe(first.version);
				expect({ count: after.count, versionSum: after.versionSum }).toEqual({
					count: before.count,
					versionSum: before.versionSum,
				});
				expect(after.newestCreatedAt).toBeGreaterThan(before.newestCreatedAt);
			});
		});
	});

	describe('TypeAvailabilityPolicyAttachmentRepository', () => {
		it('returns attachments with their policy rules resolved', async () => {
			const scope = await createInstanceScope();
			const floor = await createPolicy([DENY_SLACK]);
			const normal = await createPolicy([ALLOW_BASE]);
			await attachmentRepo.replaceAttachmentsForScope(
				scope.id,
				[
					{ policyId: normal.id, priority: 0, isFloor: false },
					{ policyId: floor.id, priority: 0, isFloor: true },
				],
				ROOT,
			);

			const attachments = await attachmentRepo.listAttachmentsForScope(scope.id, ROOT);

			expect(attachments).toHaveLength(2);
			expect(attachments).toContainEqual({
				policyId: floor.id,
				rules: [DENY_SLACK],
				priority: 0,
				isFloor: true,
			});
			expect(attachments).toContainEqual({
				policyId: normal.id,
				rules: [ALLOW_BASE],
				priority: 0,
				isFloor: false,
			});
		});

		it('replaces the whole list rather than appending', async () => {
			const scope = await createInstanceScope();
			const first = await createPolicy();
			const second = await createPolicy([ALLOW_BASE]);
			await attachmentRepo.replaceAttachmentsForScope(
				scope.id,
				[{ policyId: first.id, priority: 0, isFloor: false }],
				ROOT,
			);

			await attachmentRepo.replaceAttachmentsForScope(
				scope.id,
				[{ policyId: second.id, priority: 0, isFloor: false }],
				ROOT,
			);

			const attachments = await attachmentRepo.listAttachmentsForScope(scope.id, ROOT);
			expect(attachments.map((a) => a.policyId)).toEqual([second.id]);
		});

		it('reorders by replacing with new priorities, without a transient collision', async () => {
			const scope = await createInstanceScope();
			const a = await createPolicy();
			const b = await createPolicy([ALLOW_BASE]);
			await attachmentRepo.replaceAttachmentsForScope(
				scope.id,
				[
					{ policyId: a.id, priority: 0, isFloor: false },
					{ policyId: b.id, priority: 1, isFloor: false },
				],
				ROOT,
			);

			await attachmentRepo.replaceAttachmentsForScope(
				scope.id,
				[
					{ policyId: a.id, priority: 1, isFloor: false },
					{ policyId: b.id, priority: 0, isFloor: false },
				],
				ROOT,
			);

			const attachments = await attachmentRepo.listAttachmentsForScope(scope.id, ROOT);
			const byPolicy = new Map(attachments.map((at) => [at.policyId, at.priority]));
			expect(byPolicy.get(a.id)).toBe(1);
			expect(byPolicy.get(b.id)).toBe(0);
		});

		it('rejects a list that reuses a priority within one partition', async () => {
			const scope = await createInstanceScope();
			const a = await createPolicy();
			const b = await createPolicy([ALLOW_BASE]);

			await expect(
				attachmentRepo.replaceAttachmentsForScope(
					scope.id,
					[
						{ policyId: a.id, priority: 0, isFloor: false },
						{ policyId: b.id, priority: 0, isFloor: false },
					],
					ROOT,
				),
			).rejects.toThrow();
		});

		it('admits the same priority across the floor and normal partitions', async () => {
			const scope = await createInstanceScope();
			const a = await createPolicy();
			const b = await createPolicy([ALLOW_BASE]);

			await attachmentRepo.replaceAttachmentsForScope(
				scope.id,
				[
					{ policyId: a.id, priority: 0, isFloor: true },
					{ policyId: b.id, priority: 0, isFloor: false },
				],
				ROOT,
			);

			expect(await attachmentRepo.listAttachmentsForScope(scope.id, ROOT)).toHaveLength(2);
		});

		it('rejects a policy whose kind differs from the scope', async () => {
			const scope = await createInstanceScope();
			const otherKind = await policyRepo.createPolicy(
				{ kind: 'credential-types', rules: [DENY_SLACK], updatedBy: 'user-1' },
				ROOT,
			);

			await expect(
				attachmentRepo.replaceAttachmentsForScope(
					scope.id,
					[{ policyId: otherKind.id, priority: 0, isFloor: false }],
					ROOT,
				),
			).rejects.toThrow('Cannot attach a "credential-types" policy to a "node-types" scope');
		});

		it('leaves the existing attachments untouched when the new list is rejected', async () => {
			const scope = await createInstanceScope();
			const good = await createPolicy();
			const otherKind = await policyRepo.createPolicy(
				{ kind: 'credential-types', rules: [DENY_SLACK], updatedBy: 'user-1' },
				ROOT,
			);
			await attachmentRepo.replaceAttachmentsForScope(
				scope.id,
				[{ policyId: good.id, priority: 0, isFloor: false }],
				ROOT,
			);

			await expect(
				attachmentRepo.replaceAttachmentsForScope(
					scope.id,
					[{ policyId: otherKind.id, priority: 0, isFloor: false }],
					ROOT,
				),
			).rejects.toThrow();

			const attachments = await attachmentRepo.listAttachmentsForScope(scope.id, ROOT);
			expect(attachments.map((a) => a.policyId)).toEqual([good.id]);
		});

		it('reports an unknown policy rather than an opaque constraint error', async () => {
			const scope = await createInstanceScope();

			await expect(
				attachmentRepo.replaceAttachmentsForScope(
					scope.id,
					[{ policyId: 'does-not-exist', priority: 0, isFloor: false }],
					ROOT,
				),
			).rejects.toThrow('Cannot attach an unknown policy');
		});

		it('reports an unknown scope', async () => {
			const policy = await createPolicy();

			await expect(
				attachmentRepo.replaceAttachmentsForScope(
					'does-not-exist',
					[{ policyId: policy.id, priority: 0, isFloor: false }],
					ROOT,
				),
			).rejects.toThrow('Cannot attach policies to an unknown scope');
		});

		it('reports an unknown scope even when the new list is empty', async () => {
			await expect(
				attachmentRepo.replaceAttachmentsForScope('does-not-exist', [], ROOT),
			).rejects.toThrow('Cannot attach policies to an unknown scope');
		});

		it('clears the attachments of a scope that does exist', async () => {
			const scope = await createInstanceScope();
			const policy = await createPolicy();
			await attachmentRepo.replaceAttachmentsForScope(
				scope.id,
				[{ policyId: policy.id, priority: 0, isFloor: false }],
				ROOT,
			);

			await attachmentRepo.replaceAttachmentsForScope(scope.id, [], ROOT);

			expect(await attachmentRepo.listAttachmentsForScope(scope.id, ROOT)).toEqual([]);
		});

		it('lists every scope a policy is attached to', async () => {
			const project = await createTeamProject();
			const policy = await createPolicy();
			const instanceScope = await createInstanceScope();
			const projectScope = await createProjectScope(project.id);
			for (const scopeId of [instanceScope.id, projectScope.id]) {
				await attachmentRepo.replaceAttachmentsForScope(
					scopeId,
					[{ policyId: policy.id, priority: 0, isFloor: false }],
					ROOT,
				);
			}

			const scopeIds = await attachmentRepo.listScopeIdsAttachedToPolicy(policy.id, ROOT);

			expect(scopeIds.sort()).toEqual([instanceScope.id, projectScope.id].sort());
		});
	});

	describe('transactional writes', () => {
		it('commits an attachment change and its version bump together', async () => {
			const scope = await createInstanceScope();
			const otherScope = await createProjectScope((await createTeamProject()).id);
			const policy = await createPolicy();

			await transactionRunner.run({}, async (ctx) => {
				await attachmentRepo.replaceAttachmentsForScope(
					scope.id,
					[{ policyId: policy.id, priority: 0, isFloor: false }],
					ctx,
				);
				await scopeRepo.bumpVersion(scope.id, ctx);
			});

			expect(await attachmentRepo.listAttachmentsForScope(scope.id, ROOT)).toHaveLength(1);
			expect((await scopeRepo.findScopeById(scope.id, ROOT))?.version).toBe(2);
			expect((await scopeRepo.findScopeById(otherScope.id, ROOT))?.version).toBe(1);
		});

		it('rolls both back when the unit of work fails', async () => {
			const scope = await createInstanceScope();
			const policy = await createPolicy();

			await expect(
				transactionRunner.run({}, async (ctx) => {
					await attachmentRepo.replaceAttachmentsForScope(
						scope.id,
						[{ policyId: policy.id, priority: 0, isFloor: false }],
						ctx,
					);
					await scopeRepo.bumpVersion(scope.id, ctx);
					throw new Error('fan-out failed');
				}),
			).rejects.toThrow('fan-out failed');

			expect(await attachmentRepo.listAttachmentsForScope(scope.id, ROOT)).toHaveLength(0);
			expect((await scopeRepo.findScopeById(scope.id, ROOT))?.version).toBe(1);
		});

		it('commits the version bumps of every scope a policy is attached to together', async () => {
			const policy = await createPolicy();
			const scopes = await attachToThreeScopes(policy.id);

			await transactionRunner.run({}, async (ctx) => {
				await scopeRepo.bumpVersions(
					scopes.map((scope) => scope.id),
					ctx,
				);
			});

			expect(await versionsOf(scopes)).toEqual([2, 2, 2]);
		});

		it('rolls back every version bump when the fan-out fails part-way', async () => {
			const policy = await createPolicy();
			const scopes = await attachToThreeScopes(policy.id);

			await expect(
				transactionRunner.run({}, async (ctx) => {
					await scopeRepo.bumpVersions(
						scopes.map((scope) => scope.id),
						ctx,
					);
					throw new Error('fan-out failed');
				}),
			).rejects.toThrow('fan-out failed');

			expect(await versionsOf(scopes)).toEqual([1, 1, 1]);
		});
	});
});
