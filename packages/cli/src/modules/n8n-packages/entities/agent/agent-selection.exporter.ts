import { ModuleRegistry } from '@n8n/backend-common';
import { FolderFinderService, ProjectScopeService } from '@n8n/backend-services';
import type { Project } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';

import type { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { ProjectService } from '@/services/project.service.ee';

import type {
	AgentExportRequirements,
	AgentSelectionExportRequest,
	AgentSelectionExportResult,
	PreparedAgentExport,
} from './agent-export.types';
import { AgentRequirementsExtractor } from './agent-requirements.extractor';
import type { AgentExporter } from './agent.exporter';
import { ExportDependencyPolicy, ExportVersionPolicy } from '../../n8n-packages.types';
import type { PackageWriter } from '../../io/package-writer';
import type { ManifestEntry } from '../../spec/manifest.schema';
import type { PackageAgentRequirement } from '../../spec/requirements.schema';
import {
	assertEveryRequestedEntityAccessible,
	PackageExportBlockedError,
} from '../package-export.errors';
import { findExportableProjects } from '../project/project-export-access';
import { ProjectShellExporter } from '../project/project-shell.exporter';
import { addRequirementUsage } from '../requirement-source';
import { mergeRequirements } from '../requirements.types';
import { needsActiveVersion } from '../workflow/workflow-version-policy';
import { FolderSerializer } from '../folder/folder.serializer';
import { packageDirectory, writeManifestEntry } from '../../io/manifest-entry';

interface PreparedSelection {
	snapshot: PreparedAgentExport;
	requirements: AgentExportRequirements;
}

/**
 * A copy of the Agent whose Skill pins name the exported snapshot IDs. The prepared Agent stays
 * unchanged. `SkillExporter` maps every pin or blocks the export, so a pin without a snapshot ID
 * is a bug: exporting it as a follower would change which Skill content the Agent runs.
 */
function withSnapshotPins<T extends PreparedAgentExport>(
	snapshot: T,
	snapshotIds: ReadonlyMap<string, string>,
): T {
	const config = snapshot.content.config;
	if (!config?.skills?.some((ref) => ref.versionId)) return snapshot;
	const skills = config.skills.map((ref) => {
		if (!ref.versionId) return ref;
		const versionId = snapshotIds.get(ref.versionId);
		if (!versionId) {
			throw new UnexpectedError('An Agent Skill pin has no exported Skill snapshot', {
				extra: { skillId: ref.id, versionId: ref.versionId },
			});
		}
		return { ...ref, versionId };
	});
	return { ...snapshot, content: { ...snapshot.content, config: { ...config, skills } } };
}

/** Drops every Skill pin, so each exported Agent follows the latest Skill version. */
export function withoutSkillPins(
	selection: AgentSelectionExportResult,
): AgentSelectionExportResult {
	return {
		...selection,
		agents: selection.agents.map((snapshot) => {
			const config = snapshot.content.config;
			if (!config?.skills?.some((ref) => ref.versionId)) return snapshot;
			const skills = config.skills.map(({ type, id }) => ({ type, id }));
			return { ...snapshot, content: { ...snapshot.content, config: { ...config, skills } } };
		}),
	};
}

@Service()
export class AgentSelectionExporter {
	constructor(
		private readonly moduleRegistry: ModuleRegistry,
		private readonly projectScopeService: ProjectScopeService,
		private readonly projectService: ProjectService,
		private readonly projectShellExporter: ProjectShellExporter,
		private readonly requirementsExtractor: AgentRequirementsExtractor,
		private readonly folderFinder: FolderFinderService,
		private readonly folderSerializer: FolderSerializer,
	) {}

	async prepare(request: AgentSelectionExportRequest): Promise<AgentSelectionExportResult> {
		const result: AgentSelectionExportResult = {
			agents: [],
			projectEntries: [],
			projectTargetsById: new Map(request.projectTargetsById),
			requirements: mergeRequirements(),
			workflowRequirements: [],
			agentRequirements: [],
			agentIds: [],
			counts: { agents: 0 },
		};
		const projectIds = request.projectIds ?? [];
		const agentIds = request.agentIds ?? [];
		if (
			agentIds.length === 0 &&
			!request.folderIds?.length &&
			(projectIds.length === 0 || request.projectWorkflowIds !== undefined)
		) {
			return result;
		}
		if (!this.moduleRegistry.isActive('agents')) {
			if (agentIds.length > 0) {
				throw new PackageExportBlockedError(
					'Agents cannot be exported because the agents module is disabled.',
				);
			}
			return result;
		}

		// Existing project targets have already passed project export authorization.
		const selectedProjects = await findExportableProjects(
			this.projectService,
			request.user,
			projectIds.filter((id) => !result.projectTargetsById.has(id)),
		);
		// Resolve Agent services only after the module check.
		const { AgentRepository } = await import('@/modules/agents/repositories/agent.repository.js');
		const { AgentExporter } = await import('./agent.exporter.js');
		const exporter = Container.get(AgentExporter);
		const prepared = await this.prepareSelection(request, Container.get(AgentRepository), exporter);
		this.assertAgentDependenciesIncluded(request, prepared);

		if (projectIds.length > 0) {
			await this.addProjectShells(request, prepared, result, selectedProjects);
		}

		const folderTargets = new Map(
			(request.existingFolderEntries ?? []).map((entry) => [entry.id, entry.target]),
		);
		result.folderEntries = [];
		const folderIds = [
			...new Set(
				prepared.flatMap(({ snapshot }) =>
					snapshot.parentFolderId ? [snapshot.parentFolderId] : [],
				),
			),
		];
		const chains = await this.folderFinder.findFolderAncestorChainsForUser(
			folderIds,
			request.user,
			['folder:read'],
		);
		for (const { snapshot } of prepared) {
			let prefix = projectIds.length > 0 ? result.projectTargetsById.get(snapshot.projectId) : '';

			if (snapshot.parentFolderId) {
				const chain = chains.get(snapshot.parentFolderId);

				if (!chain?.length || chain[0].parentFolderId !== null) {
					throw new PackageExportBlockedError('The Agent folder is not accessible');
				}

				if (
					chain.some(
						(folder) =>
							folder.resourceType !== 'agent' || folder.homeProject.id !== snapshot.projectId,
					)
				) {
					throw new PackageExportBlockedError(
						'The Agent folder has an invalid resource type or project',
					);
				}

				// Reuse the selected subtree's location without adding its excluded ancestors.
				const existingAncestorIndex = chain.findLastIndex((folder) => folderTargets.has(folder.id));

				for (const folder of chain.slice(Math.max(0, existingAncestorIndex))) {
					let target = folderTargets.get(folder.id);

					if (!target) {
						const entry = await writeManifestEntry(
							request.writer,
							'folders',
							folder.parentFolderId ? (prefix ?? '') : packageDirectory('folders', prefix),
							folder,
							this.folderSerializer.serialize(folder, folder.parentFolderId),
						);
						result.folderEntries.push(entry);
						target = entry.target;
						folderTargets.set(folder.id, target);
					}

					prefix = target;
				}
			}

			result.agents.push({ ...snapshot, basePrefix: prefix });
		}
		result.requirements = mergeRequirements(...prepared.map(({ requirements }) => requirements));
		result.workflowRequirements = prepared.flatMap(({ requirements }) => requirements.workflows);
		result.agentRequirements = this.collectAgentRequirements(prepared);
		result.agentIds = result.agents.map(({ content }) => content.id);
		result.counts.agents = result.agents.length;
		return result;
	}

	async write(
		selection: AgentSelectionExportResult,
		writer: PackageWriter,
		snapshotIds: ReadonlyMap<string, string>,
	): Promise<ManifestEntry[]> {
		if (selection.agents.length === 0) return [];
		const { AgentExporter } = await import('./agent.exporter.js');
		const exporter = Container.get(AgentExporter);
		const entries: ManifestEntry[] = [];
		for (const snapshot of selection.agents) {
			entries.push(
				await exporter.write(withSnapshotPins(snapshot, snapshotIds), writer, snapshot.basePrefix),
			);
		}
		return entries;
	}

	private async prepareSelection(
		request: AgentSelectionExportRequest,
		repository: AgentRepository,
		exporter: AgentExporter,
	): Promise<PreparedSelection[]> {
		const exportableProjects = await this.projectScopeService.getProjectIds(request.user, [
			'agent:export',
		]);
		const projectIds = request.projectIds ?? [];
		const projectAgentIds =
			request.projectWorkflowIds === undefined
				? await repository.findIdsInProjectsForExport(projectIds, {
						includeArchived: request.includeArchived,
					})
				: [];
		const folderAgentIds = request.folderIds?.length
			? await repository.findIdsInFoldersForExport(request.folderIds, exportableProjects, {
					includeArchived: request.includeArchived,
				})
			: [];
		const pending = [
			...new Set([...(request.agentIds ?? []), ...projectAgentIds, ...folderAgentIds]),
		];
		const seen = new Set(pending);
		const prepared: PreparedSelection[] = [];
		const policy = request.versionPolicy ?? ExportVersionPolicy.Latest;
		while (pending.length > 0) {
			const ids = pending.splice(0);
			const agents = await repository.findForExport(ids, exportableProjects, {
				includeActiveVersion: needsActiveVersion(policy),
			});
			await assertEveryRequestedEntityAccessible(
				'Agent',
				ids,
				agents,
				async (missingIds) => await repository.findExistingIds(missingIds),
			);
			const agentsById = new Map(agents.map((agent) => [agent.id, agent]));
			for (const id of ids) {
				const agent = agentsById.get(id);
				if (!agent) continue;
				const snapshot = await exporter.prepare(agent, policy);
				if (!snapshot) continue;
				const requirements = this.requirementsExtractor.extract(
					snapshot,
					projectIds.length > 0 ? 'project' : 'top-level',
				);
				prepared.push({ snapshot, requirements });
				if (request.dependencyPolicy !== ExportDependencyPolicy.IncludeInPackage) continue;
				this.enqueueDependencies(requirements.agentIds, seen, pending);
			}
		}
		return prepared;
	}

	private enqueueDependencies(ids: string[], seen: Set<string>, pending: string[]): void {
		for (const id of ids) {
			if (seen.has(id)) continue;
			seen.add(id);
			pending.push(id);
		}
	}

	private assertAgentDependenciesIncluded(
		request: AgentSelectionExportRequest,
		prepared: PreparedSelection[],
	): void {
		if (request.dependencyPolicy === ExportDependencyPolicy.ReferenceOnly) return;
		const included = new Set(prepared.map(({ snapshot }) => snapshot.content.id));
		for (const { snapshot, requirements } of prepared) {
			const missing = requirements.agentIds.filter((id) => !included.has(id));
			if (missing.length === 0) continue;
			throw new PackageExportBlockedError(
				`Agent "${snapshot.content.id}" has Agent dependencies not included in the package. Export aborted.`,
				{
					description: `Agent IDs not included in the package: ${missing.slice(0, 20).join(', ')}`,
				},
			);
		}
	}

	private async addProjectShells(
		request: AgentSelectionExportRequest,
		prepared: PreparedSelection[],
		result: AgentSelectionExportResult,
		selectedProjects: Project[],
	): Promise<void> {
		const projectIds = new Set(
			prepared
				.map(({ snapshot }) => snapshot.projectId)
				.filter((id) => !result.projectTargetsById.has(id)),
		);
		if (projectIds.size === 0) return;
		const selectedProjectIds = new Set(selectedProjects.map(({ id }) => id));
		const dependencyProjects = await findExportableProjects(
			this.projectService,
			request.user,
			[...projectIds].filter((id) => !selectedProjectIds.has(id)),
		);
		const context = {
			writer: request.writer,
			projectEntries: result.projectEntries,
			projectTargetsById: result.projectTargetsById,
		};
		for (const project of [...selectedProjects, ...dependencyProjects]) {
			if (projectIds.has(project.id)) await this.projectShellExporter.export(project, context);
		}
	}

	private collectAgentRequirements(prepared: PreparedSelection[]): PackageAgentRequirement[] {
		const names = new Map(
			prepared.map(({ snapshot }) => [snapshot.content.id, snapshot.content.name]),
		);
		const byId = new Map<string, PackageAgentRequirement>();
		for (const { snapshot, requirements } of prepared) {
			for (const id of requirements.agentIds) {
				const requirement = byId.get(id) ?? {
					id,
					...(names.has(id) ? { name: names.get(id) } : {}),
					usedBy: [],
				};
				addRequirementUsage(requirement, {
					agentId: snapshot.content.id,
					projectId: snapshot.projectId,
				});
				byId.set(id, requirement);
			}
		}
		return [...byId.values()];
	}
}
