import { BaseRepository, TransactionRunner, chunkIds, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In, type EntityManager } from '@n8n/typeorm';
import { isDeepStrictEqual } from 'node:util';

import type { PolicyRule } from '../../policy-rule.types';
import { TypeAvailabilityPolicy } from '../entities/type-availability-policy.entity';

type NewPolicy = {
	kind: string;
	rules: readonly PolicyRule[];
	updatedBy: string;
};

/**
 * Structural, not serialised: rule order is part of the content, but object-key order is
 * not. Comparing JSON text would report a change when a client happens to serialise
 * `{ action, id }` instead of `{ id, action }`, bumping the version and invalidating caches
 * for a policy that behaves identically.
 */
function rulesEqual(a: readonly PolicyRule[], b: readonly PolicyRule[]): boolean {
	return isDeepStrictEqual([...a], [...b]);
}

class TypeAvailabilityPolicyTable extends BaseRepository<TypeAvailabilityPolicy> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(TypeAvailabilityPolicy, dataSource.manager, transactionRunner);
	}
}

@Service()
export class TypeAvailabilityPolicyRepository {
	private readonly table: TypeAvailabilityPolicyTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new TypeAvailabilityPolicyTable(dataSource, transactionRunner);
	}

	/** Postgres only — see `TypeAvailabilityPolicyScopeRepository.forUpdateLock`. */
	private forUpdateLock(manager: EntityManager) {
		return manager.connection.options.type === 'postgres'
			? { lock: { mode: 'pessimistic_write' as const } }
			: {};
	}

	/**
	 * Scoped by `kind` as well as `id`: a caller that manages one kind must not reach a
	 * document of another kind whose id it happens to know.
	 *
	 * Pass `forUpdate: true` inside a write transaction that checks `expectedVersion` — see
	 * `TypeAvailabilityPolicyScopeRepository.findScopeByKindAndProject` for why the lock
	 * matters: without it, two concurrent writers can both pass the version check.
	 */
	async findByIdAndKind(
		id: string,
		kind: string,
		ctx: OperationContext,
		forUpdate = false,
	): Promise<TypeAvailabilityPolicy | null> {
		const manager = this.table.managerFor(ctx);
		return await manager.findOne(TypeAvailabilityPolicy, {
			where: { id, kind },
			...(forUpdate ? this.forUpdateLock(manager) : {}),
		});
	}

	/**
	 * Unknown ids are ignored. Chunked, since a caller may name many documents at once.
	 *
	 * Pass `forUpdate: true` inside a write transaction whose decision depends on the rules as
	 * they are at commit time — `replaceAttachments` checks them before attaching to a project
	 * scope, and `updatePolicyDocument` holds the same lock while it edits them, so one waits
	 * for the other instead of deciding on rules the other is about to change. Rows are locked
	 * in id order, batch by batch, for the reason `lockScopesByIds` gives; a caller that locks
	 * scopes first and then documents keeps the scope → policy order every write path uses.
	 */
	async findManyByIds(
		ids: string[],
		ctx: OperationContext,
		forUpdate = false,
	): Promise<TypeAvailabilityPolicy[]> {
		if (ids.length === 0) return [];

		const manager = this.table.managerFor(ctx);
		const found: TypeAvailabilityPolicy[] = [];
		for (const batch of chunkIds([...ids].sort())) {
			const rows = await manager.find(TypeAvailabilityPolicy, {
				where: { id: In(batch) },
				order: { id: 'ASC' },
				...(forUpdate ? this.forUpdateLock(manager) : {}),
			});
			found.push(...rows);
		}

		return found;
	}

	/** Every policy document of one kind, for the document-library listing screen. */
	async findByKind(kind: string, ctx: OperationContext): Promise<TypeAvailabilityPolicy[]> {
		return await this.table.managerFor(ctx).findBy(TypeAvailabilityPolicy, { kind });
	}

	/**
	 * One page of policy documents of one kind, for the public API's cursor pagination. Ordered
	 * by `createdAt` then `id` so a cursor walks a stable sequence when two rows share a
	 * timestamp.
	 */
	async findPageByKind(
		kind: string,
		offset: number,
		limit: number,
		ctx: OperationContext,
	): Promise<{ items: TypeAvailabilityPolicy[]; count: number }> {
		const [items, count] = await this.table.managerFor(ctx).findAndCount(TypeAvailabilityPolicy, {
			where: { kind },
			order: { createdAt: 'ASC', id: 'ASC' },
			skip: offset,
			take: limit,
		});

		return { items, count };
	}

	async createPolicy(input: NewPolicy, ctx: OperationContext): Promise<TypeAvailabilityPolicy> {
		const policy = this.table.create({
			kind: input.kind,
			rules: [...input.rules],
			updatedBy: input.updatedBy,
			version: 1,
		});

		return await this.table.managerFor(ctx).save(TypeAvailabilityPolicy, policy);
	}

	/**
	 * Replaces the rules document and bumps `version`. Returns `null` if no such policy.
	 *
	 * Unchanged content is a no-op that leaves `version` alone, so an env-bootstrap upsert
	 * repeated on every main during a rolling restart doesn't invalidate caches.
	 *
	 * The bump is computed by the database rather than from the row read above: two
	 * overlapping edits would otherwise both write `read version + 1`, losing a bump and
	 * with it the cache invalidation that version signals. Last writer still wins on the
	 * rules themselves — rejecting a caller's stale version needs an expected version from
	 * the client, which only the API layer can supply.
	 */
	async updateRules(
		id: string,
		rules: readonly PolicyRule[],
		updatedBy: string,
		ctx: OperationContext,
	): Promise<TypeAvailabilityPolicy | null> {
		return await this.table.runInTransaction(ctx, async (tx) => {
			const policy = await tx.findOneBy(TypeAvailabilityPolicy, { id });
			if (!policy) return null;
			if (rulesEqual(policy.rules, rules)) return policy;

			await tx.update(TypeAvailabilityPolicy, { id }, { rules: [...rules], updatedBy });
			await tx.increment(TypeAvailabilityPolicy, { id }, 'version', 1);

			return await tx.findOneBy(TypeAvailabilityPolicy, { id });
		});
	}

	/**
	 * Callers must detach the policy from every scope first — the attachment FK is `RESTRICT`,
	 * so deleting one that is still attached throws rather than silently un-enforcing those
	 * scopes.
	 */
	async deletePolicy(id: string, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).delete(TypeAvailabilityPolicy, { id });
	}
}
