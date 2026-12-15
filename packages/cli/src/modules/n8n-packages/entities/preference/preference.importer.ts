import { aiPreferenceScopeOf, serializedPreferenceSchema } from '@n8n/api-types';
import {
	AiPreferenceService,
	SharedPreferenceApplyError,
	toSharedPreferenceIssue,
	type SharedPreferenceChange,
	type SharedPreferencePlan,
} from '@n8n/backend-services';
import type { AiPreference, OperationContext, User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, ConflictError, NotFoundError } from '@n8n/errors';

import { AiPreferenceSettingsService } from '@/services/ai-preference-settings.service';

import { assertPackageImportApiKeyScopes } from '../../engine/import-gates';
import { toImportBlockedError } from '../../engine/import-blocked.error';
import { PreferenceImportError } from '../../engine/preference-import.error';
import { N8nPackageParser } from '../../engine/n8n-package-parser';
import type { PackageReader } from '../../io/package-reader';
import type {
	BlockingIssue,
	ImportedPreferenceSummary,
	PackageImportSource,
	ResolvedImportRequest,
} from '../../n8n-packages.types';
import type { PackageManifest } from '../../spec/manifest.schema';

export interface PreferenceImportPlan {
	changes: SharedPreferencePlan;
	issues: BlockingIssue[];
}

@Service()
export class PreferenceImporter {
	constructor(
		private readonly preferences: AiPreferenceService,
		private readonly settings: AiPreferenceSettingsService,
		private readonly parser: N8nPackageParser,
	) {}

	async plan(
		request: ResolvedImportRequest,
		reader: PackageReader,
		manifest: PackageManifest,
		newProjectIds: string[] = [],
		importSource: PackageImportSource = 'package-import',
	): Promise<PreferenceImportPlan> {
		const deletedIds =
			request.selection?.deletedPreferenceIds ?? request.deletedPreferenceIds ?? [];
		const selectedIds = request.selection?.selectedPreferenceIds;
		if (manifest.preferences === undefined && (deletedIds.length || selectedIds?.length)) {
			throw new BadRequestError('Preference selection requires a Preferences collection.');
		}
		if (
			deletedIds.length ||
			(request.selection ? selectedIds?.length : manifest.preferences?.length)
		) {
			assertPackageImportApiKeyScopes(request.apiKeyScopes, ['aiPreference:import']);
		}
		const all = await this.parser.getPreferences(reader);
		const selected = request.selection ? all.filter((item) => selectedIds?.includes(item.id)) : all;
		for (const id of selectedIds ?? []) {
			if (!selected.some((item) => item.id === id))
				throw new BadRequestError('The selected Preference is absent from the package.');
		}
		const changes: SharedPreferenceChange[] = [];
		for (const item of selected) {
			if (item.scope === 'user' && importSource === 'git-pull')
				throw new BadRequestError('Personal Preferences cannot be promoted.');
			if (
				request.selection &&
				item.sourceProjectId &&
				item.sourceProjectId !== request.selection.selectedProjectId
			) {
				throw new BadRequestError('The selected Preference belongs to another project.');
			}
			changes.push({
				id: item.id,
				scope: item.scope,
				content: item.content,
				...(item.scope === 'project'
					? { projectId: item.sourceProjectId ?? request.projectId }
					: {}),
			});
		}
		for (const id of deletedIds) {
			if (changes.some((change) => change.id === id))
				throw new BadRequestError('A Preference cannot be imported and removed together.');
			let row;
			try {
				row = await this.preferences.getById(request.user, id);
			} catch (error) {
				if (!(error instanceof NotFoundError)) throw error;
				const projectId = request.selection?.selectedProjectId ?? request.projectId;
				changes.push({
					id,
					scope: projectId ? 'project' : 'instance',
					...(projectId ? { projectId } : {}),
				});
				continue;
			}
			if (
				(row.userId && (row.userId !== request.user.id || importSource === 'git-pull')) ||
				(importSource === 'git-pull' && row.project?.type === 'personal')
			)
				throw new BadRequestError('Personal Preferences cannot be removed by a package.');
			const allowedProjects = request.selection
				? [request.selection.selectedProjectId]
				: manifest.projects?.length
					? manifest.projects.map(({ id }) => id)
					: [request.projectId];
			if (row.projectId && !allowedProjects.includes(row.projectId))
				throw new BadRequestError('The removed Preference belongs to another project.');
			changes.push({
				id,
				scope: aiPreferenceScopeOf(row),
				...(row.projectId ? { projectId: row.projectId } : {}),
			});
		}
		if (changes.length && !this.settings.isEnabled) {
			return {
				changes: { items: [], issues: [], newProjectIds },
				issues: [
					{
						type: 'preference-conflict',
						kind: 'unavailable',
						message: 'Preferences are unavailable on this instance.',
					},
				],
			};
		}
		const plan = await this.planChanges(
			request.user,
			changes,
			request.preferenceConflictPolicy,
			newProjectIds,
			request.ctx,
		);
		this.assertApiKeyScopes(request, plan);
		return {
			changes: plan,
			issues: plan.issues.map((issue) => ({ type: 'preference-conflict', ...issue })),
		};
	}

	private async planChanges(
		user: User,
		changes: SharedPreferenceChange[],
		policy: 'fail' | 'skip' | 'replace' = 'fail',
		newProjectIds: string[],
		ctx: OperationContext = {},
	): Promise<SharedPreferencePlan> {
		const plan: SharedPreferencePlan = { items: [], issues: [], newProjectIds };
		let existing: AiPreference[];
		try {
			existing = await this.preferences.findByIds(
				user,
				changes.map(({ id }) => id),
				ctx,
			);
		} catch (error) {
			plan.issues.push(toSharedPreferenceIssue(error));
			return plan;
		}
		const byId = new Map(existing.map((row) => [row.id, row]));
		const seen = new Set<string>();
		for (let change of changes) {
			try {
				if (seen.has(change.id))
					throw new BadRequestError('A Preference can be selected only once.');
				seen.add(change.id);
				const parsed = serializedPreferenceSchema.partial({ content: true }).safeParse({
					id: change.id,
					scope: change.scope,
					content: change.content,
				});
				if (!parsed.success) throw new BadRequestError('Invalid Preference ID, scope, or content.');
				change = { ...change, content: parsed.data.content };
				const previous = byId.get(change.id) ?? null;
				const projectId = change.scope === 'project' ? change.projectId : null;
				const userId = change.scope === 'user' ? user.id : null;
				if (change.scope === 'project' && !projectId)
					throw new BadRequestError('A project Preference needs a destination project.');
				if (previous && (previous.userId !== userId || previous.projectId !== projectId)) {
					throw new ConflictError('The Preference ID belongs to another scope.');
				}
				let action: SharedPreferencePlan['items'][number]['action'] = 'skip';
				if (change.content === undefined) {
					if (previous) action = 'delete';
				} else if (!previous) {
					action = 'create';
				} else if (previous.content !== change.content && policy !== 'skip') {
					if (policy !== 'replace')
						throw new ConflictError('Select replacement to change an existing Preference.');
					action = 'update';
				}
				const item: SharedPreferencePlan['items'][number] = {
					...change,
					...(userId ? { userId } : {}),
					action,
					previous,
				};
				plan.items.push(item);
			} catch (error) {
				plan.issues.push({ ...toSharedPreferenceIssue(error), preferenceId: change.id });
			}
		}
		if (plan.issues.length === 0) {
			try {
				await this.preferences.checkSharedChanges(user, plan, ctx);
			} catch (error) {
				plan.issues.push(toSharedPreferenceIssue(error));
			}
		}
		return plan;
	}

	async check(request: ResolvedImportRequest, plan: PreferenceImportPlan) {
		if (plan.issues.length) throw toImportBlockedError(plan.issues);
		this.assertAvailable(plan);
		this.assertApiKeyScopes(request, plan.changes);
		try {
			await this.preferences.checkSharedChanges(request.user, plan.changes, request.ctx);
		} catch (error) {
			throw this.blocked(error);
		}
	}

	async apply(
		request: ResolvedImportRequest,
		plan: PreferenceImportPlan,
	): Promise<ImportedPreferenceSummary[]> {
		if (plan.issues.length) throw toImportBlockedError(plan.issues);
		this.assertAvailable(plan);
		this.assertApiKeyScopes(request, plan.changes);
		try {
			return await this.preferences.applySharedChanges(request.user, plan.changes, request.ctx);
		} catch (error) {
			throw this.blocked(error);
		}
	}

	private assertAvailable(plan: PreferenceImportPlan) {
		if (plan.changes.items.length && !this.settings.isEnabled)
			throw toImportBlockedError([
				{
					type: 'preference-conflict',
					kind: 'unavailable',
					message: 'Preferences are unavailable on this instance.',
				},
			]);
	}

	private assertApiKeyScopes(request: ResolvedImportRequest, plan: SharedPreferencePlan) {
		if (plan.items.length === 0) return;
		assertPackageImportApiKeyScopes(request.apiKeyScopes, ['aiPreference:import']);
		for (const item of plan.items) {
			if (item.action !== 'skip')
				assertPackageImportApiKeyScopes(request.apiKeyScopes, [`aiPreference:${item.action}`]);
		}
	}

	private blocked(error: unknown) {
		const partial = error instanceof SharedPreferenceApplyError ? error : undefined;
		let failure: unknown = partial ? partial.cause : error;
		try {
			failure = toImportBlockedError([
				{
					type: 'preference-conflict',
					...toSharedPreferenceIssue(failure),
					...(partial ? { preferenceId: partial.preferenceId } : {}),
				},
			]);
		} catch (cause) {
			failure = cause;
		}
		return partial ? new PreferenceImportError(failure, partial.completed) : failure;
	}
}
