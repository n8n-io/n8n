import type {
	PromotionDirection,
	PromotionInstanceApplyPreview,
	PromotionPreview,
	PromotionResourceDetail,
	PromotionResourceDetails,
	PromotionResourceDetailsRequestDto,
	PromotionResourceType,
	SerializedCredential,
} from '@n8n/api-types';
import {
	serializedCredentialSchema,
	serializedDataTableSchema,
	serializedFolderSchema,
	serializedProjectSchema,
	serializedTagSchema,
	serializedVariableSchema,
	serializedWorkflowSchema,
} from '@n8n/api-types';
import { ProjectRepository, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { hasGlobalScope, type Scope } from '@n8n/permissions';
import type { z } from 'zod';

import { BadRequestError, ForbiddenError, NotFoundError } from '@n8n/errors';
import { diffDataTableSchema } from '@/modules/n8n-packages/entities/data-table/data-table-compat';
import { gitBlobSha } from '@/modules/n8n-packages/io/hashing-package-writer';
import { PACKAGE_ENTITY_LAYOUT, entityIdOfSegment } from '@/modules/n8n-packages/io/manifest-entry';
import { N8nPackagesService } from '@/modules/n8n-packages/n8n-packages.service';
import type { PackageManifest } from '@/modules/n8n-packages/spec/manifest.schema';
import { userHasScopes } from '@/permissions.ee/check-access';

import { NO_APPLY_PACKAGE_MESSAGE } from './constants';
import type { DerivedPackage } from './derived-package';
import {
	blobsByPath,
	indexSide,
	indexProjects,
	resourceKey,
	type SideIndex,
	parseBranchJson,
	previewEnvironment,
	previewSource,
	scopeManifestToProject,
} from './promotion-preview';
import { PromotionEnvironmentResolver } from './promotion-environment.resolver';
import { branchOwnedCredentialIds } from './apply-preview';
import { ApplyPreviewService } from './apply-preview.service';
import { PromotePreviewService } from './promote-preview.service';
import { exportInstancePackage, type InstancePackage } from './instance-package';
import { PromotionCredentialSelectionService } from './promotion-credential-selection.service';
import {
	LocalPackageEntities,
	type LocalDataTable,
	type LocalTag,
} from './local-package-entities.service';
import { PromotionsService } from './promotions.service';

const PROMOTION_SCOPES = {
	promote: 'promotions:promote',
	apply: 'promotions:apply',
} as const satisfies Record<PromotionDirection, Scope>;

export type DetailSide = { content: string | null; blobSha: string | null };

@Service()
export class PromotionChangeService {
	constructor(
		private readonly promotionsService: PromotionsService,
		private readonly packagesService: N8nPackagesService,
		private readonly applyPreviewService: ApplyPreviewService,
		private readonly promotePreviewService: PromotePreviewService,
		private readonly localEntities: LocalPackageEntities,
		private readonly environmentResolver: PromotionEnvironmentResolver,
		private readonly projectRepository: ProjectRepository,
		private readonly credentialSelection: PromotionCredentialSelectionService,
	) {}

	/**
	 * Every resource that the operation changes. Each resource has its place in the project and
	 * folder tree, and the workflows that use it.
	 */
	async getPreview(
		user: User,
		projectId: string,
		direction: PromotionDirection,
	): Promise<PromotionPreview> {
		await this.assertCanPreview(user, projectId, direction);
		if (direction === 'apply') return await this.getApplyPreview(user, projectId);
		const input = await this.environmentResolver.resolveForProject(projectId, direction);
		return await this.promotePreviewService.build({
			user,
			projectId,
			input,
			readBranch: async () => await this.promotionsService.readBranchPackage(projectId, 'promote'),
		});
	}

	/** The Apply preview, built from the import plan at the branch tip. */
	private async getApplyPreview(user: User, projectId: string): Promise<PromotionPreview> {
		const branch = await this.promotionsService.readBranchPackage(projectId, 'apply');
		if (branch.commitSha === null) {
			throw new BadRequestError(NO_APPLY_PACKAGE_MESSAGE);
		}
		const [files, instance] = await Promise.all([
			this.promotionsService.readApplyPackageAtCommit(projectId, branch.commitSha),
			exportInstancePackage(this.packagesService, user, [projectId]),
		]);
		const preview = await this.applyPreviewService.build({ user, projectId, files, instance });
		return {
			commitSha: branch.commitSha,
			source: previewSource(branch.input),
			environment: previewEnvironment(branch.input),
			...preview,
		};
	}

	/**
	 * The preview of a whole-instance Apply: every change, what stops it and what it deletes,
	 * built from the import plan at the branch tip.
	 */
	async getInstanceApplyPreview(
		user: User,
		environmentId: string,
	): Promise<PromotionInstanceApplyPreview> {
		const { commitSha, source, environment, files } =
			await this.promotionsService.readInstanceApplyPackage(environmentId);
		const projectIdsWithOwnEnvironment =
			await this.environmentResolver.findProjectIdsWithOwnEnvironment('apply');
		const preview = await this.applyPreviewService.buildInstance({
			user,
			files,
			projectIdsWithOwnEnvironment,
		});
		return { commitSha, source, environment, ...preview };
	}

	/**
	 * The file content of each requested resource on both sides, for the change cards.
	 * The branch side is read at the commit of the summary. The instance side is read now,
	 * so its blob SHA tells the caller whether the resource changed after the summary.
	 * Promote leaves out variable values unless the user's role can list variables. Apply shows
	 * them: the branch holds them as plain text, and the instance side holds only the variables
	 * that the user can list. The scopes of an API key do not matter, as for every promotion read.
	 */
	async getDetails(
		user: User,
		projectId: string,
		direction: PromotionDirection,
		{ commitSha, keys }: PromotionResourceDetailsRequestDto,
	): Promise<PromotionResourceDetails> {
		await this.assertCanPreview(user, projectId, direction);
		const canSeeVariableValues = direction === 'apply' || hasGlobalScope(user, 'variable:list');
		const requestedIds = new Set(keys.map((key) => key.slice(key.indexOf(':') + 1)));
		const readBranch = async (paths: readonly string[]) =>
			commitSha === null
				? new Map<string, string>()
				: await this.promotionsService.readBranchFilesAtCommit(
						projectId,
						direction,
						commitSha,
						paths,
					);
		// Promote lists the project's own credentials that the user can select. Details show no other.
		const selectableCredentialIds =
			direction === 'promote'
				? await this.credentialSelection.findSelectableIds(user, projectId)
				: [];
		const [branchPackage, instance] = await Promise.all([
			commitSha === null
				? null
				: this.promotionsService.readBranchPackageAtCommit(projectId, direction, commitSha),
			exportInstancePackage(this.packagesService, user, [projectId], {
				// Keep the content of the requested resources only. Variables match by name, not by ID.
				keepContent: (path) =>
					requestedIds.has(entityIdOfPath(path)) ||
					path.includes(`/${PACKAGE_ENTITY_LAYOUT.variables.directory}/`),
				// Promote lists the project's own credentials, so their details need them in the export.
				// Only the requested credentials need an export, because the content of the others is dropped.
				credentialIds: selectableCredentialIds.filter((id) => requestedIds.has(id)),
			}),
		]);
		const branchManifest =
			branchPackage && scopeManifestToProject(branchPackage.manifest, projectId);
		// Apply lists the credentials that the branch holds in the project's folder, as its summary does.
		const visibleCredentialIds = new Set(
			direction === 'promote' || !branchPackage
				? selectableCredentialIds
				: branchOwnedCredentialIds(
						branchPackage.inventory,
						projectId,
						await this.credentialSelection.findUnreadableOwnedIds(user, projectId),
					),
		);
		const branchIndex = indexSide(
			{
				manifest: branchManifest,
				blobByPath: new Map(),
				ownedCredentials: true,
				visibleCredentialIds,
			},
			projectId,
		);
		const instanceIndex = indexSide(
			{
				manifest: instance.manifest,
				blobByPath: blobsByPath(instance.files),
				ownedCredentials: direction === 'promote',
				visibleCredentialIds,
			},
			projectId,
		);
		// The summary lists the visible credentials, so their details need no other check. On Apply,
		// such a credential can be one that this instance lacks, and that the scope check rejects.
		const visibleKeys = new Set(
			[...visibleCredentialIds].map((id) => resourceKey('credential', id)),
		);
		const hiddenKeys = await unreadableCredentialKeys(
			user,
			keys.filter((key) => !visibleKeys.has(key)),
			{
				primaryIndex: branchIndex,
				branchCredentialIds: namedCredentialIds(branchPackage?.manifest),
				projectCredentialIds: new Set(
					branchPackage
						? branchOwnedCredentialIds(branchPackage.inventory, projectId, new Set())
						: [],
				),
			},
		);
		// A resource can disappear after the summary, for example when a local workflow is deleted.
		const missingKeys = keys.filter(
			(key) => !hiddenKeys.has(key) && !branchIndex.has(key) && !instanceIndex.has(key),
		);

		const details = await this.assembleDetails({
			keys: keys.filter((key) => !hiddenKeys.has(key)),
			direction,
			branchIndex,
			instanceIndex,
			instance,
			readBranch,
			branchCredentials: derivedCredentials(branchPackage),
			canSeeVariableValues,
			tableProjectId: projectId,
		});
		return { details, missingKeys, hiddenKeys: keys.filter((key) => hiddenKeys.has(key)) };
	}

	/**
	 * The file content of resources of the whole-instance Apply preview, like {@link getDetails}.
	 * A deleted project also deletes what it owns that no workflow uses. That is not in the
	 * export. Such a data table has its current content as the before side. Such a credential or
	 * variable has nothing to show, so it counts as missing. A credential that the user cannot read
	 * is hidden, as in {@link getDetails}.
	 */
	async getInstanceApplyDetails(
		user: User,
		environmentId: string,
		{ commitSha, keys }: PromotionResourceDetailsRequestDto,
	): Promise<PromotionResourceDetails> {
		const canSeeVariableValues = hasGlobalScope(user, 'variable:list');
		// The whole-instance preview always has a commit.
		if (commitSha === null) {
			throw new BadRequestError('Send the commitSha of the whole-instance Apply preview.');
		}
		const requestedIds = new Set(keys.map((key) => key.slice(key.indexOf(':') + 1)));
		const readBranch = async (paths: readonly string[]) =>
			await this.promotionsService.readInstanceApplyFilesAtCommit(environmentId, commitSha, paths);
		const teamProjectIds = await this.projectRepository.findTeamProjectIds();
		const [branchPackage, instance] = await Promise.all([
			this.promotionsService.readInstanceApplyPackageAtCommit(environmentId, commitSha),
			exportInstancePackage(this.packagesService, user, teamProjectIds, {
				// Keep the content of the requested resources only. Variables match by name, not by ID.
				keepContent: (path) =>
					requestedIds.has(entityIdOfPath(path)) ||
					path.includes(`/${PACKAGE_ENTITY_LAYOUT.variables.directory}/`),
			}),
		]);
		const branchManifest = branchPackage?.manifest ?? null;
		const branchProjectIds = new Set(branchManifest?.projects?.map(({ id }) => id));
		const projectIds = [...new Set([...teamProjectIds, ...branchProjectIds])];
		const branchIndex = indexProjects(
			{ manifest: branchManifest, blobByPath: new Map() },
			projectIds,
		);
		const instanceIndex = indexProjects(
			{ manifest: instance.manifest, blobByPath: blobsByPath(instance.files) },
			projectIds,
		);
		const hiddenKeys = await unreadableCredentialKeys(user, keys, {
			primaryIndex: branchIndex,
			fallbackIndex: instanceIndex,
			branchCredentialIds: namedCredentialIds(branchManifest),
		});
		const unindexed = keys.filter((key) => !branchIndex.has(key) && !instanceIndex.has(key));
		// A deleted project also deletes its data tables that no workflow uses. The preview shows
		// their schema, so the detail holds their current content.
		const tablePrefix = resourceKey('dataTable', '');
		const [details, localTables] = await Promise.all([
			this.assembleDetails({
				keys: keys.filter((key) => !hiddenKeys.has(key)),
				direction: 'apply',
				branchIndex,
				instanceIndex,
				instance,
				readBranch,
				branchCredentials: derivedCredentials(branchPackage),
				canSeeVariableValues,
				tableProjectId: null,
			}),
			this.localEntities.dataTables(
				unindexed.flatMap((key) =>
					key.startsWith(tablePrefix) ? [key.slice(tablePrefix.length)] : [],
				),
				null,
			),
		]);
		const found = new Set<string>();
		for (const [id, table] of localTables) {
			const key = resourceKey('dataTable', id);
			found.add(key);
			details.push(
				toDetail({
					key,
					type: 'dataTable',
					before: table,
					after: { content: null, blobSha: null },
					hideVariableValues: false,
				}),
			);
		}
		const missingKeys = keys.filter(
			(key) => !hiddenKeys.has(key) && unindexed.includes(key) && !found.has(key),
		);
		return { details, missingKeys, hiddenKeys: keys.filter((key) => hiddenKeys.has(key)) };
	}

	/** Reads both sides of each requested resource that an index holds. */
	private async assembleDetails({
		keys,
		direction,
		branchIndex,
		instanceIndex,
		instance,
		readBranch,
		branchCredentials,
		canSeeVariableValues,
		tableProjectId,
	}: {
		keys: readonly string[];
		direction: PromotionDirection;
		branchIndex: SideIndex;
		instanceIndex: SideIndex;
		instance: InstancePackage;
		readBranch: (paths: readonly string[]) => Promise<Map<string, string>>;
		branchCredentials: ReadonlyMap<string, SerializedCredential>;
		canSeeVariableValues: boolean;
		/** The project whose local data tables a project Apply reuses. `null` for the whole instance. */
		tableProjectId: string | null;
	}): Promise<PromotionResourceDetail[]> {
		const branchContents = await readBranch(
			keys.flatMap((key) => branchIndex.get(key)?.path ?? []),
		);
		// Apply reuses a data table that exists on this instance, even when no local workflow uses it.
		const localTables =
			direction === 'apply'
				? await this.localEntities.dataTables(
						keys.flatMap((key) => {
							const resource = branchIndex.get(key);
							return resource?.type === 'dataTable' && !instanceIndex.has(key) ? [resource.id] : [];
						}),
						tableProjectId,
					)
				: new Map<string, LocalDataTable>();
		// Apply also reuses a tag that exists on this instance, by ID or by name.
		const localTags =
			direction === 'apply'
				? await this.localEntities.tags(
						keys.flatMap((key) => {
							const resource = branchIndex.get(key);
							return resource?.type === 'tag' && !instanceIndex.has(key) ? [resource] : [];
						}),
					)
				: new Map<string, LocalTag>();

		return keys.flatMap((key): PromotionResourceDetail[] => {
			const fromBranch = branchIndex.get(key);
			const fromInstance = instanceIndex.get(key);
			const resource = fromInstance ?? fromBranch;
			if (!resource) return [];
			const branchContent = fromBranch && branchContents.get(fromBranch.path);
			const localCopy =
				fromBranch && (fromBranch.type === 'tag' ? localTags : localTables).get(fromBranch.id);
			const branchSide = branchDetailSide(
				branchContent,
				fromBranch?.type === 'credential' ? branchCredentials.get(fromBranch.id) : undefined,
			);
			const instanceSide: DetailSide = fromInstance
				? {
						content: instance.contents.get(fromInstance.path) ?? null,
						blobSha: fromInstance.blobSha,
					}
				: localCopy
					? { content: localCopy.content, blobSha: localCopy.blobSha }
					: { content: null, blobSha: null };
			const [before, after] =
				direction === 'promote' ? [branchSide, instanceSide] : [instanceSide, branchSide];
			return [
				toDetail({
					key,
					type: resource.type,
					before,
					after,
					hideVariableValues: resource.type === 'variable' && !canSeeVariableValues,
				}),
			];
		});
	}

	/** One route serves both directions, so the per-direction scope is checked here, not on the decorator. */
	private async assertCanPreview(user: User, projectId: string, direction: PromotionDirection) {
		const scope = PROMOTION_SCOPES[direction];
		if (!(await userHasScopes(user, [scope], false, { projectId }))) {
			throw new ForbiddenError(
				`Change preview requires the ${scope} scope. Ask an administrator for access.`,
			);
		}
	}
}

/**
 * The branch can hold a credential that the user cannot read on this instance, for example
 * after its owner stopped sharing it with the project. Its content stays hidden, as in the export.
 */
export async function unreadableCredentialKeys(
	user: User,
	keys: readonly string[],
	{
		primaryIndex,
		fallbackIndex,
		branchCredentialIds,
		projectCredentialIds = new Set(),
	}: {
		primaryIndex: SideIndex;
		fallbackIndex?: SideIndex;
		/** The credentials that the branch names. A key that names another credential is missing. */
		branchCredentialIds: ReadonlySet<string>;
		/**
		 * The credentials that the branch holds in the folder of the project. The user can read
		 * them, so one that is gone from this instance changed after the preview and is missing.
		 */
		projectCredentialIds?: ReadonlySet<string>;
	},
): Promise<Set<string>> {
	const hidden = new Set<string>();
	const credentialPrefix = resourceKey('credential', '');
	for (const key of keys) {
		const resource = primaryIndex.get(key) ?? fallbackIndex?.get(key);
		// A side can leave out a credential of another project that the branch holds. Its key
		// still names it. A key that the branch does not hold is missing, not hidden.
		const keyId = key.startsWith(credentialPrefix) ? key.slice(credentialPrefix.length) : '';
		const credentialId =
			resource?.type === 'credential'
				? resource.id
				: !resource && branchCredentialIds.has(keyId)
					? keyId
					: undefined;
		if (credentialId === undefined) continue;
		const canRead = await userHasScopes(user, ['credential:read'], false, {
			credentialId,
		}).catch((error: unknown) => {
			if (!(error instanceof NotFoundError)) throw error;
			// Nobody can read a credential that is gone from this instance, unless it is the
			// project's own credential that only its key names.
			return !resource && projectCredentialIds.has(credentialId);
		});
		if (!canRead) hidden.add(key);
	}
	return hidden;
}

/** The credentials that a branch manifest names: its own files and the ones its workflows require. */
export function namedCredentialIds(manifest: PackageManifest | null | undefined): Set<string> {
	return new Set([
		...(manifest?.credentials ?? []).map(({ id }) => id),
		...(manifest?.requirements?.credentials ?? []).map(({ id }) => id),
	]);
}

/** The credentials of a derived package by id. Its reader drops the values that do not travel. */
export function derivedCredentials(
	branchPackage: DerivedPackage | null,
): Map<string, SerializedCredential> {
	return new Map(
		(branchPackage?.inventory.credentials ?? []).map(({ credential }) => [
			credential.id,
			credential,
		]),
	);
}

/**
 * One side of a resource on the branch. A credential shows its copy in the derived package,
 * without the values that Apply does not write. The revision stays the blob SHA of the file.
 */
export function branchDetailSide(
	content: string | undefined,
	derivedCredential: SerializedCredential | undefined,
): DetailSide {
	if (content === undefined) return { content: null, blobSha: null };
	return {
		content: derivedCredential ? JSON.stringify(derivedCredential) : content,
		blobSha: gitBlobSha(content),
	};
}

/** Entity directories end with `-<id>`, and the entity file sits inside that directory. */
function entityIdOfPath(path: string): string {
	const segments = path.split('/');
	return entityIdOfSegment(segments[segments.length - 2] ?? '');
}

/**
 * Reads one side of a resource. `null` when the side has no file, or when its file does not
 * match the package format.
 */
function parseContent<Schema extends z.ZodType>(
	schema: Schema,
	content: string | null,
): z.output<Schema> | null {
	if (content === null) return null;
	const parsed = schema.safeParse(parseBranchJson(content));
	return parsed.success ? parsed.data : null;
}

export function toDetail({
	key,
	type,
	before,
	after,
	hideVariableValues,
}: {
	key: string;
	type: PromotionResourceType;
	before: DetailSide;
	after: DetailSide;
	hideVariableValues: boolean;
}): PromotionResourceDetail {
	const parseSides = <Schema extends z.ZodType>(schema: Schema) => ({
		key,
		before: parseContent(schema, before.content),
		after: parseContent(schema, after.content),
		revision: { before: before.blobSha, after: after.blobSha },
	});
	switch (type) {
		case 'project':
			return { type, ...parseSides(serializedProjectSchema) };
		case 'folder':
			return { type, ...parseSides(serializedFolderSchema) };
		case 'workflow':
			return { type, ...parseSides(serializedWorkflowSchema) };
		case 'credential':
			return { type, ...parseSides(serializedCredentialSchema) };
		case 'tag':
			return { type, ...parseSides(serializedTagSchema) };
		case 'variable': {
			const detail = { type, ...parseSides(serializedVariableSchema) };
			if (!hideVariableValues) return detail;
			for (const content of [detail.before, detail.after]) {
				if (content) delete content.value;
			}
			return { ...detail, valueHidden: true };
		}
		case 'dataTable': {
			const detail = { type, ...parseSides(serializedDataTableSchema) };
			const { before: current, after: incoming } = detail;
			if (!current || !incoming) return detail;
			return { ...detail, dataTableChanges: diffDataTableSchema(incoming, current) };
		}
	}
}
