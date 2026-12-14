import {
	RunnableAgentJsonConfigSchema,
	type AgentJsonConfig,
	type ResolvedSubAgentSource,
	type SubAgentSource,
} from '@n8n/api-types';
import { Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import { jsonParse } from 'n8n-workflow';

import { NotFoundError, UnexpectedError, UserError } from '@n8n/errors';

import { AgentSkillRefsService } from '../agent-skill-refs.service';
import { toAgentDocument } from '../json-config/agent-document';
import { getAgentOrThrow } from '../utils/get-agent-or-throw';
import { AgentHistoryRepository } from '../repositories/agent-history.repository';
import { AgentRepository } from '../repositories/agent.repository';
import { getAgentRuntimeAssets, type AgentRuntimeAssets } from '../utils/agent-runtime-assets';

export interface ResolveSubAgentSourceContext {
	projectId: string;
	/**
	 * Resolve the published version instead of the current draft. Set for
	 * production runs, mirroring how sub-workflows and "Message an Agent"
	 * resolve referenced entities.
	 */
	usePublishedVersion?: boolean;
	/** Saved background configuration, including draft tool and skill bodies. */
	runtimeSnapshot?: string;
}

export interface ResolvedSubAgentRuntimeSource extends AgentRuntimeAssets {
	source: ResolvedSubAgentSource;
	/**
	 * The sub-agent's service account, from the live agent row, for attribution in
	 * workflow log events. Callers must not save it into a background snapshot.
	 */
	agentServiceAccountId?: string;
}

@Service()
export class SubAgentSourceResolver {
	constructor(
		private readonly agentRepository: AgentRepository,
		private readonly agentHistoryRepository: AgentHistoryRepository,
		private readonly agentSkillRefs: AgentSkillRefsService,
	) {}

	/**
	 * Resolve a saved n8n agent into a runnable config plus its tool/skill
	 * assets: a pinned historical version (resumes), the published version
	 * (production runs), or the current draft (test runs).
	 */
	async resolveForRuntime(
		source: SubAgentSource,
		context: ResolveSubAgentSourceContext,
	): Promise<ResolvedSubAgentRuntimeSource> {
		const agent = await getAgentOrThrow(this.agentRepository, source.agentId, context.projectId);
		if (agent.isArchived) {
			throw new UserError(
				`Sub-agent "${agent.name}" is archived. Restore it before delegating to it.`,
			);
		}
		// Read from the live row on every branch, also for a saved background snapshot.
		const attribution = agent.identityId ? { agentServiceAccountId: agent.identityId } : {};

		if (context.runtimeSnapshot !== undefined) {
			const saved = jsonParse<ResolvedSubAgentRuntimeSource | null>(context.runtimeSnapshot, {
				fallbackValue: null,
			});
			if (
				!isRecord(saved) ||
				!isRecord(saved.source) ||
				typeof saved.source.sourceId !== 'string'
			) {
				throw new UnexpectedError('Invalid saved background task configuration');
			}
			if (saved.source.sourceId !== source.agentId) {
				throw new UserError('Saved background task configuration does not match this agent');
			}
			const result = RunnableAgentJsonConfigSchema.safeParse(saved.source.config);
			if (!result.success) {
				throw new UnexpectedError('Invalid saved background task configuration', {
					cause: result.error,
				});
			}
			return {
				...saved,
				source: { ...saved.source, config: result.data },
				...attribution,
			};
		}

		if (source.versionId) {
			const version = await this.agentHistoryRepository.findByVersionAndAgentId(
				source.versionId,
				source.agentId,
				{},
			);
			if (!version) {
				throw new NotFoundError(
					`Version "${source.versionId}" not found for agent "${source.agentId}"`,
				);
			}
			if (!version.schema) {
				throw new UserError(
					`Agent "${source.agentId}" version "${source.versionId}" has no config`,
				);
			}

			const { skillRefs, skills } = await this.agentSkillRefs.readVersion(version, {});
			return {
				source: {
					sourceId: source.agentId,
					versionId: source.versionId,
					config: this.toRunnableConfig(toAgentDocument(version.schema, skillRefs)),
				},
				...getAgentRuntimeAssets(version, skills),
				...attribution,
			};
		}

		if (context.usePublishedVersion) {
			const activeVersion = agent.activeVersion;
			if (!activeVersion?.schema) {
				throw new UserError(
					`Sub-agent "${agent.name}" is not published. Publish it before delegating to it in a production run.`,
				);
			}

			const { skillRefs, skills } = await this.agentSkillRefs.readVersion(activeVersion, {});
			return {
				source: {
					sourceId: source.agentId,
					versionId: activeVersion.versionId,
					config: this.toRunnableConfig(toAgentDocument(activeVersion.schema, skillRefs)),
				},
				...getAgentRuntimeAssets(activeVersion, skills),
				...attribution,
			};
		}

		if (!agent.schema) {
			throw new UserError(`Sub-agent "${source.agentId}" has no config`);
		}

		const { skillRefs, skills } = await this.agentSkillRefs.readDraft(agent, {});
		return {
			source: {
				sourceId: source.agentId,
				config: this.toRunnableConfig(toAgentDocument(agent.schema, skillRefs)),
			},
			...getAgentRuntimeAssets(agent, skills),
			...attribution,
		};
	}

<<<<<<< HEAD
=======
	/**
	 * Resolve an instance agent from the config in its row. The config can have
	 * no model and no credential: the system agent that delegates to it gives
	 * the model.
	 */
	async resolveInstanceAgentForRuntime(
		agentId: string,
		runtimeSnapshot?: string,
	): Promise<ResolvedSubAgentRuntimeSource<AgentJsonConfig>> {
		const agent = await this.agentRepository.findInstanceAgentById(agentId);
		if (!agent) throw new NotFoundError(`Agent "${agentId}" not found`);

		const attribution = agent.identityId ? { agentServiceAccountId: agent.identityId } : {};

		if (runtimeSnapshot !== undefined) {
			return {
				...this.readSnapshot(runtimeSnapshot, agentId, AgentJsonConfigSchema),
				...attribution,
			};
		}

		if (!agent.schema) throw new UserError(`Sub-agent "${agentId}" has no config`);
		const { skillRefs, skills } = await this.agentSkillRefs.readDraft(
			agent,
			{},
			{ textOnly: true },
		);
		const result = AgentJsonConfigSchema.safeParse(toAgentDocument(agent.schema, skillRefs));
		if (!result.success) {
			throw new UserError(
				`Invalid sub-agent config: ${result.error.issues[0]?.message ?? 'Invalid config'}`,
			);
		}
		return {
			source: { sourceId: agentId, config: result.data },
			...getAgentRuntimeAssets(agent, skills),
			...attribution,
		};
	}

	/** Reads the configuration that a background run saved when it started. */
	private readSnapshot<TConfig extends AgentJsonConfig>(
		runtimeSnapshot: string,
		agentId: string,
		schema: { safeParse(config: unknown): z.ZodSafeParseResult<TConfig> },
	): ResolvedSubAgentRuntimeSource<TConfig> {
		const saved = jsonParse<ResolvedSubAgentRuntimeSource | null>(runtimeSnapshot, {
			fallbackValue: null,
		});
		if (!isRecord(saved) || !isRecord(saved.source) || typeof saved.source.sourceId !== 'string') {
			throw new UnexpectedError('Invalid saved background task configuration');
		}
		if (saved.source.sourceId !== agentId) {
			throw new UserError('Saved background task configuration does not match this agent');
		}
		const result = schema.safeParse(saved.source.config);
		if (!result.success) {
			throw new UnexpectedError('Invalid saved background task configuration', {
				cause: result.error,
			});
		}
		return { ...saved, source: { ...saved.source, config: result.data } };
	}

>>>>>>> 35507cd6b (build: Upgrade zod to 4.6.7 and keep zod 3 code on zod/v3 (no-changelog) (#47479))
	private toRunnableConfig(config: AgentJsonConfig): ResolvedSubAgentSource['config'] {
		const result = RunnableAgentJsonConfigSchema.safeParse(config);
		if (!result.success) {
			throw new UserError(
				`Invalid sub-agent config: ${result.error.issues[0]?.message ?? 'Invalid config'}`,
			);
		}

		return result.data;
	}
}
