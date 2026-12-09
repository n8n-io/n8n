import type { AiPreferenceScope, AiPreferenceSortOption, AiPreferenceTarget } from '@n8n/api-types';
import { Service } from '@n8n/di';
import { ConflictError } from '@n8n/errors';
import { DataSource, In, IsNull, Not, Raw } from '@n8n/typeorm';
import type { FindOptionsOrder, FindOptionsWhere } from '@n8n/typeorm';

import { AiPreference } from '../entities';
import { BaseRepository } from './base-repository';
import type { OperationContext } from '../services/transaction';
import { TransactionRunner } from '../services/transaction';
import { chunkIds } from '../utils/chunk-ids';
import { escapeLike, LIKE_ESCAPE_CLAUSE } from '../utils/escape-like';
import { isUniqueConstraintError } from '../utils/is-unique-constraint-error';

/** `'all'` skips the filter. A full id list could exceed SQLite's bound-parameter limit. */
export type ReadableProjects = string[] | 'all';

export type ApplicableAiPreferencesQuery = {
	userId: string;
	projectIds: ReadableProjects;
};

export type VisibleAiPreferencesQuery = ApplicableAiPreferencesQuery & {
	/** For admins in settings. A prompt never sets it. */
	allUsers: boolean;
};

export type AiPreferencePageQuery = VisibleAiPreferencesQuery & {
	skip: number;
	take: number;
	/** Only these rows. Never widens what the caller may see. */
	ids?: string[];
	/** Case-insensitive substring of the content. Never widens what the caller may see. */
	search?: string;
	sortBy?: AiPreferenceSortOption;
	scope?: AiPreferenceScope;
};

@Service()
export class AiPreferenceRepository extends BaseRepository<AiPreference> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AiPreference, dataSource.manager, transactionRunner);
	}

	/** Oldest first, so the prompt text is stable across reads. */
	async findApplicable(query: ApplicableAiPreferencesQuery): Promise<AiPreference[]> {
		return await this.find({ where: visibleTo(query, false), order: ORDER });
	}

	/** The condition is checked by the write, so a changed row cannot be overwritten. */
	async updateIfUnchanged(
		previous: AiPreference,
		changes: Pick<AiPreference, 'content' | 'userId' | 'projectId'>,
		ctx: OperationContext = {},
	): Promise<AiPreference> {
		// Advance the timestamp even when two saves occur in the same millisecond.
		const updatedAt = new Date(Math.max(Date.now(), previous.updatedAt.getTime() + 1));
		const result = await this.managerFor(ctx).update(AiPreference, unchangedRow(previous), {
			...changes,
			updatedAt,
		});
		if (result.affected !== 1) throw preferenceChanged();
		return Object.assign(new AiPreference(), previous, changes, { updatedAt });
	}

	async deleteIfUnchanged(previous: AiPreference, ctx: OperationContext = {}): Promise<void> {
		const result = await this.managerFor(ctx).delete(AiPreference, unchangedRow(previous));
		if (result.affected !== 1) throw preferenceChanged();
	}

	/** Check a preview. Updates and deletes repeat this condition in the write itself. */
	async checkUnchanged(previous: AiPreference, ctx: OperationContext): Promise<void> {
		if (!(await this.managerFor(ctx).exists(AiPreference, { where: unchangedRow(previous) }))) {
			throw preferenceChanged();
		}
	}

	async createPreference(row: AiPreference, ctx: OperationContext = {}): Promise<AiPreference> {
		const now = new Date();
		const created = this.create({ ...row, createdAt: now, updatedAt: now });
		try {
			// A create must never replace an existing row.
			await this.managerFor(ctx).insert(AiPreference, created);
		} catch (error) {
			if (isUniqueConstraintError(error)) throw preferenceChanged();
			throw error;
		}
		return created;
	}

	async findForTarget(
		target: AiPreferenceTarget,
		ctx: OperationContext = {},
	): Promise<AiPreference[]> {
		return await this.managerFor(ctx).find(AiPreference, { where: whereTarget(target) });
	}

	async findForChange(id: string, ctx: OperationContext = {}): Promise<AiPreference | null> {
		return await this.managerFor(ctx).findOne(AiPreference, { where: { id } });
	}

	/** Wider than `findApplicable`: an admin sees rows that never reach their own prompts. */
	async findPageVisible(query: AiPreferencePageQuery): Promise<[AiPreference[], number]> {
		const visible = visibleTo(query, query.allUsers, query.scope);
		if (visible.length === 0) return [[], 0];
		const { ids, search } = query;
		// Each filter narrows every visibility branch, so it cannot reach past them.
		const narrowing: FindOptionsWhere<AiPreference> = {
			...(ids ? { id: In(ids) } : {}),
			...(search ? { content: containsIgnoringCase(search) } : {}),
		};
		return await this.findAndCount({
			where: visible.map((where) => ({ ...where, ...narrowing })),
			relations: RELATIONS,
			order: query.sortBy ? SORT_ORDERS[query.sortBy] : ORDER,
			skip: query.skip,
			take: query.take,
		});
	}

	async hasAny(): Promise<boolean> {
		return await this.exists();
	}

	async countVisible(query: VisibleAiPreferencesQuery): Promise<number> {
		return await this.count({ where: visibleTo(query, query.allUsers) });
	}

	/**
	 * Rows already saved for one target, so a write can be refused before it lands.
	 * Counts the target itself, not what a caller may see: a cap is a property of the
	 * scope, and an admin writing into another user's scope fills the same bucket.
	 */
	async countForTarget(target: AiPreferenceTarget): Promise<number> {
		return await this.count({ where: whereTarget(target) });
	}

	/** Exact-match duplicate probe for a write. Content is stored trimmed by the
	 *  request schema, so equality is the right comparison. `excludeId` lets an
	 *  edit ignore its own row. */
	async existsForTargetWithContent(
		target: AiPreferenceTarget,
		content: string,
		excludeId?: string,
	): Promise<boolean> {
		const count = await this.count({
			where: {
				...whereTarget(target),
				content,
				...(excludeId ? { id: Not(excludeId) } : {}),
			},
		});
		return count > 0;
	}

	async findByIdsWithRelations(ids: string[], ctx: OperationContext = {}): Promise<AiPreference[]> {
		const rows: AiPreference[] = [];
		for (const chunk of chunkIds(ids)) {
			rows.push(
				...(await this.managerFor(ctx).find(AiPreference, {
					where: { id: In(chunk) },
					relations: RELATIONS,
				})),
			);
		}
		return rows;
	}

	/** No visibility filter. The service authorizes the row before it returns or acts on it. */
	async findByIdWithRelations(
		id: string,
		ctx: OperationContext = {},
	): Promise<AiPreference | null> {
		return await this.managerFor(ctx).findOne(AiPreference, {
			where: { id },
			relations: RELATIONS,
		});
	}
}

function whereTarget(target: AiPreferenceTarget): FindOptionsWhere<AiPreference> {
	switch (target.scope) {
		case 'project':
			return { projectId: target.projectId };
		case 'user':
			return { userId: target.userId };
		case 'instance':
			return { userId: IsNull(), projectId: IsNull() };
	}
}

const ORDER = { createdAt: 'ASC', id: 'ASC' } as const;

const SORT_ORDERS = {
	'updatedAt:asc': { updatedAt: 'ASC', id: 'ASC' },
	'updatedAt:desc': { updatedAt: 'DESC', id: 'DESC' },
} satisfies Record<AiPreferenceSortOption, FindOptionsOrder<AiPreference>>;

const RELATIONS = { project: true, user: true, createdBy: true } as const;

/**
 * The database applies `LOWER` to both sides, so the column and the term fold the same
 * way. Folding the term in JS would break exact-case matches of non-ASCII text on SQLite,
 * whose `LOWER` folds only ASCII.
 */
function containsIgnoringCase(term: string) {
	return Raw((column) => `LOWER(${column}) LIKE LOWER(:contentSearch) ${LIKE_ESCAPE_CLAUSE}`, {
		contentSearch: `%${escapeLike(term)}%`,
	});
}

function visibleTo(
	query: ApplicableAiPreferencesQuery,
	allUsers: boolean,
	scope?: AiPreferenceScope,
): Array<FindOptionsWhere<AiPreference>> {
	const where: Array<FindOptionsWhere<AiPreference>> = [];

	if (!scope || scope === 'instance') where.push({ userId: IsNull(), projectId: IsNull() });
	if (!scope || scope === 'user') {
		where.push(allUsers ? { userId: Not(IsNull()) } : { userId: query.userId });
	}
	if (!scope || scope === 'project') {
		if (query.projectIds === 'all') where.push({ projectId: Not(IsNull()) });
		// `In([])` is not valid SQL on every driver.
		else if (query.projectIds.length > 0) where.push({ projectId: In(query.projectIds) });
	}

	return where;
}

function unchangedRow(previous: AiPreference): FindOptionsWhere<AiPreference> {
	return {
		id: previous.id,
		content: previous.content,
		userId: previous.userId ?? IsNull(),
		projectId: previous.projectId ?? IsNull(),
		updatedAt: previous.updatedAt,
	};
}

function preferenceChanged(): ConflictError {
	return new ConflictError('The Preference changed. Reload it and try again.', undefined, {
		reason: 'stale',
	});
}
