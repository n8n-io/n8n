import {
	createFilesystem,
	createSandbox,
	getPromptWorkspaceRoot,
	type CommandResult,
	type DaytonaSandboxConfig,
	type FilesystemLifecycleHook,
	type N8nSandboxConfig,
	type SandboxProvider,
	type WorkspaceFilesystem,
	type WorkspaceSandbox,
} from '@n8n/agents/sandbox';
import { resolveAgentSandboxEgressEnabled } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { AgentsConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import { OperationalError } from '@n8n/errors';
import { sanitizeSandboxErrorDetail } from '@n8n/utils/redaction/sanitize-sandbox-error-detail';
import { v5 as uuidv5 } from 'uuid';

import { assertKnowledgePathSegment } from '@/modules/knowledge/files/storage-naming';
import { SandboxSettingsService } from '@/services/sandbox-settings.service';

import type { AgentSandboxPrincipalHash } from './agent-sandbox-principal';
import { AgentRepository } from './repositories/agent.repository';
import { getAgentOrThrow } from './utils/get-agent-or-throw';

const WORKSPACE_SANDBOX_NAMESPACE = '38348f53-e947-42c7-8c04-83aa154be385';
const KNOWLEDGE_SANDBOX_NAMESPACE = '51989c13-3ae7-4167-8e64-d874dd068795';
const WORKSPACE_SANDBOX_NAME_PREFIX = 'agent-ws-';
const KNOWLEDGE_SANDBOX_NAME_PREFIX = 'agent-kb-';

const LABEL_KNOWLEDGE_BASE = 'n8n-agents-knowledgebase';
const LABEL_PROJECT_ID = 'n8n-project-id';
const LABEL_AGENT_ID = 'n8n-agent-id';
const LABEL_SANDBOX_KIND = 'n8n-agent-sandbox-kind';
const LABEL_PRINCIPAL_HASH = 'n8n-agent-principal-hash';

const DEFAULT_SANDBOX_IMAGE = 'daytonaio/sandbox:0.11.0';
const WORKSPACE_AUTO_STOP_INTERVAL_MINUTES = 5;
const WORKSPACE_AUTO_ARCHIVE_INTERVAL_MINUTES = 60;
const WORKSPACE_AUTO_DELETE_INTERVAL_MINUTES = 24 * 60;
const KNOWLEDGE_AUTO_STOP_INTERVAL_MINUTES = 15;
const KNOWLEDGE_AUTO_ARCHIVE_INTERVAL_MINUTES = 60;
const KNOWLEDGE_AUTO_DELETE_INTERVAL_MINUTES = 7 * 24 * 60;

/** `ephemeral` applies to every provider; the intervals are Daytona-only. */
type SandboxLifecycle = Pick<
	DaytonaSandboxConfig,
	'ephemeral' | 'autoStopInterval' | 'autoArchiveInterval' | 'autoDeleteInterval'
>;

interface SandboxStartOptions {
	/** When false, skip the eager network boot — the sandbox self-starts on first I/O. */
	eagerStart: boolean;
	onFilesystemInit?: FilesystemLifecycleHook;
}

export interface AgentSandboxRuntime {
	provider: SandboxProvider;
	sandbox: WorkspaceSandbox;
	filesystem: WorkspaceFilesystem;
	workspaceRoot: string;
	cacheKey: string;
	egressEnabled: boolean;
}

function buildWorkspaceSandboxId(scope: {
	instanceId: string;
	projectId: string;
	agentId: string;
	principalHash: AgentSandboxPrincipalHash;
}): string {
	return uuidv5(
		JSON.stringify([scope.instanceId, scope.projectId, scope.agentId, scope.principalHash]),
		WORKSPACE_SANDBOX_NAMESPACE,
	);
}

function buildKnowledgeSandboxId(scope: {
	instanceId: string;
	projectId: string;
	agentId: string;
}): string {
	return uuidv5(
		JSON.stringify([scope.instanceId, scope.projectId, scope.agentId]),
		KNOWLEDGE_SANDBOX_NAMESPACE,
	);
}

function sandboxIdForEgress(sandboxId: string, egressEnabled: boolean): string {
	// Keep existing public workspaces. Restricted workspaces need a new creation policy.
	return egressEnabled ? sandboxId : uuidv5('egress:none', sandboxId);
}

function buildWorkspaceLabels(
	projectId: string,
	agentId: string,
	principalHash: AgentSandboxPrincipalHash,
): Record<string, string> {
	return {
		[LABEL_PROJECT_ID]: projectId,
		[LABEL_AGENT_ID]: agentId,
		[LABEL_SANDBOX_KIND]: 'workspace',
		[LABEL_PRINCIPAL_HASH]: principalHash,
	};
}

function buildKnowledgeLabels(projectId: string, agentId: string): Record<string, string> {
	return {
		[LABEL_KNOWLEDGE_BASE]: 'true',
		[LABEL_PROJECT_ID]: projectId,
		[LABEL_AGENT_ID]: agentId,
		[LABEL_SANDBOX_KIND]: 'knowledge',
	};
}

@Service()
export class AgentSandboxRuntimeService {
	private readonly pendingSandboxAcquisitions = new Map<string, Promise<AgentSandboxRuntime>>();

	constructor(
		private readonly agentsConfig: AgentsConfig,
		private readonly logger: Logger,
		private readonly instanceSettings: InstanceSettings,
		private readonly agentRepository: AgentRepository,
		private readonly sandboxSettingsService: SandboxSettingsService,
	) {}

	async warmKnowledgeSandbox(projectId: string, agentId: string): Promise<void> {
		this.assertSandboxConfiguration(projectId, agentId);
		await this.acquireKnowledgeSandbox(projectId, agentId);
	}

	async destroyWorkspaceSandbox(
		projectId: string,
		agentId: string,
		principalHash: AgentSandboxPrincipalHash,
	): Promise<void> {
		const sandboxId = buildWorkspaceSandboxId({
			instanceId: this.instanceSettings.instanceId,
			projectId,
			agentId,
			principalHash,
		});
		await this.destroySandboxByIdentity(
			projectId,
			agentId,
			WORKSPACE_SANDBOX_NAME_PREFIX,
			sandboxId,
			buildWorkspaceLabels(projectId, agentId, principalHash),
		);
	}

	async destroyKnowledgeSandbox(projectId: string, agentId: string): Promise<void> {
		const sandboxId = buildKnowledgeSandboxId({
			instanceId: this.instanceSettings.instanceId,
			projectId,
			agentId,
		});
		await this.destroySandboxByIdentity(
			projectId,
			agentId,
			KNOWLEDGE_SANDBOX_NAME_PREFIX,
			sandboxId,
			buildKnowledgeLabels(projectId, agentId),
		);
	}

	async acquireWorkspaceSandbox(
		projectId: string,
		agentId: string,
		principalHash: AgentSandboxPrincipalHash,
		options?: { onFilesystemInit?: FilesystemLifecycleHook; sandboxEgress?: boolean },
	): Promise<AgentSandboxRuntime> {
		const provider = this.sandboxSettingsService.getProvider();
		const egressEnabled = resolveAgentSandboxEgressEnabled(
			this.agentsConfig.sandboxEgressPolicy,
			options?.sandboxEgress,
		);
		const sandboxId = sandboxIdForEgress(
			buildWorkspaceSandboxId({
				instanceId: this.instanceSettings.instanceId,
				projectId,
				agentId,
				principalHash,
			}),
			egressEnabled,
		);

		return await this.acquireSandboxByIdentity(
			projectId,
			agentId,
			provider,
			`${WORKSPACE_SANDBOX_NAME_PREFIX}${sandboxId}`,
			sandboxId,
			egressEnabled,
			buildWorkspaceLabels(projectId, agentId, principalHash),
			`${provider}:workspace:${sandboxId}`,
			{
				// Persistent scratch space: archived after 1h idle, deleted after 24h.
				ephemeral: false,
				autoStopInterval: WORKSPACE_AUTO_STOP_INTERVAL_MINUTES,
				autoArchiveInterval: WORKSPACE_AUTO_ARCHIVE_INTERVAL_MINUTES,
				autoDeleteInterval: WORKSPACE_AUTO_DELETE_INTERVAL_MINUTES,
			},
			// Workspace sandboxes boot lazily on first filesystem/command use.
			{
				eagerStart: false,
				...(options?.onFilesystemInit ? { onFilesystemInit: options.onFilesystemInit } : {}),
			},
		);
	}

	async acquireKnowledgeSandbox(projectId: string, agentId: string): Promise<AgentSandboxRuntime> {
		const provider = this.sandboxSettingsService.getProvider();
		// Knowledge sandboxes only mirror and search files, so outbound network access is always disabled.
		const egressEnabled = false;
		const sandboxId = sandboxIdForEgress(
			buildKnowledgeSandboxId({
				instanceId: this.instanceSettings.instanceId,
				projectId,
				agentId,
			}),
			egressEnabled,
		);

		return await this.acquireSandboxByIdentity(
			projectId,
			agentId,
			provider,
			`${KNOWLEDGE_SANDBOX_NAME_PREFIX}${sandboxId}`,
			sandboxId,
			egressEnabled,
			buildKnowledgeLabels(projectId, agentId),
			`${provider}:knowledge:${sandboxId}`,
			{
				ephemeral: this.agentsConfig.sandboxEphemeral,
				autoStopInterval: KNOWLEDGE_AUTO_STOP_INTERVAL_MINUTES,
				autoArchiveInterval: KNOWLEDGE_AUTO_ARCHIVE_INTERVAL_MINUTES,
				...(this.agentsConfig.sandboxEphemeral
					? {}
					: { autoDeleteInterval: KNOWLEDGE_AUTO_DELETE_INTERVAL_MINUTES }),
			},
			// Knowledge sandboxes keep booting eagerly: warmup and mirror sync need a live sandbox.
			{ eagerStart: true },
		);
	}

	private async acquireSandboxByIdentity(
		projectId: string,
		agentId: string,
		provider: SandboxProvider,
		daytonaName: string,
		n8nSandboxId: string,
		egressEnabled: boolean,
		labels: Record<string, string>,
		cacheKey: string,
		lifecycle: SandboxLifecycle,
		startOptions: SandboxStartOptions,
	): Promise<AgentSandboxRuntime> {
		let pending = this.pendingSandboxAcquisitions.get(cacheKey);

		if (!pending) {
			pending = this.acquireSandboxFresh(
				projectId,
				agentId,
				provider,
				daytonaName,
				n8nSandboxId,
				egressEnabled,
				labels,
				cacheKey,
				lifecycle,
				startOptions,
			).finally(() => {
				this.pendingSandboxAcquisitions.delete(cacheKey);
			});
			this.pendingSandboxAcquisitions.set(cacheKey, pending);
		}

		return await pending;
	}

	async executeSandboxCommand(
		sandbox: WorkspaceSandbox,
		command: string,
		timeout: number,
	): Promise<CommandResult> {
		if (!sandbox.executeCommand) {
			throw new OperationalError('Agent knowledge sandbox does not support command execution');
		}
		return await sandbox.executeCommand(command, [], { timeout });
	}

	isEnabled(): boolean {
		return this.sandboxSettingsService.isAgentSandboxEnabled();
	}

	assertSandboxConfiguration(projectId: string, agentId: string): void {
		if (!this.isEnabled()) {
			throw new OperationalError('Agent knowledge sandbox is not enabled');
		}
		this.assertValidPathSegments(projectId, agentId);
	}

	private async destroySandboxByIdentity(
		projectId: string,
		agentId: string,
		daytonaNamePrefix: string,
		n8nSandboxId: string,
		labels: Record<string, string>,
	): Promise<void> {
		for (const egressEnabled of [true, false]) {
			const id = sandboxIdForEgress(n8nSandboxId, egressEnabled);
			const sandboxes = [
				['daytona', `${daytonaNamePrefix}${id}`],
				['n8n-sandbox', id],
			] as const;

			for (const [provider, sandboxId] of sandboxes) {
				await this.tryDestroySandbox(
					projectId,
					agentId,
					provider,
					sandboxId,
					egressEnabled,
					labels,
				);
			}
		}
	}

	private async tryDestroySandbox(
		projectId: string,
		agentId: string,
		provider: SandboxProvider,
		sandboxId: string,
		egressEnabled: boolean,
		labels: Record<string, string>,
	): Promise<void> {
		try {
			const config =
				provider === 'daytona'
					? await this.resolveDaytonaSandboxConfig(projectId, sandboxId, egressEnabled, labels)
					: await this.resolveN8nSandboxConfig(sandboxId, egressEnabled);
			const sandbox = await createSandbox(config, { logger: this.logger });
			// deleteRemote deletes by sandbox identity even though this instance never
			// started it; destroy() is scoped to remotes the instance acquired.
			if (!sandbox?.deleteRemote) {
				throw new OperationalError('Agent knowledge sandbox does not support provider destroy');
			}
			await sandbox.deleteRemote();
		} catch (error) {
			this.logger.warn('Failed to destroy agent knowledge sandbox', {
				projectId,
				agentId,
				provider,
				sandboxId,
				error: sanitizeSandboxErrorDetail(error instanceof Error ? error.message : String(error)),
			});
		}
	}

	private async acquireSandboxFresh(
		projectId: string,
		agentId: string,
		provider: SandboxProvider,
		daytonaName: string,
		n8nSandboxId: string,
		egressEnabled: boolean,
		labels: Record<string, string>,
		cacheKey: string,
		lifecycle: SandboxLifecycle,
		startOptions: SandboxStartOptions,
	): Promise<AgentSandboxRuntime> {
		await getAgentOrThrow(this.agentRepository, agentId, projectId);

		const config =
			provider === 'daytona'
				? await this.resolveDaytonaSandboxConfig(
						projectId,
						daytonaName,
						egressEnabled,
						labels,
						lifecycle,
					)
				: await this.resolveN8nSandboxConfig(n8nSandboxId, egressEnabled, lifecycle);
		return await this.startSandbox(config, projectId, agentId, cacheKey, startOptions);
	}

	private async startSandbox(
		config: DaytonaSandboxConfig | N8nSandboxConfig,
		projectId: string,
		agentId: string,
		cacheKey: string,
		startOptions: SandboxStartOptions,
	): Promise<AgentSandboxRuntime> {
		const { provider } = config;
		const sandbox = await createSandbox(config, { logger: this.logger });
		if (!sandbox?._start) {
			throw new OperationalError('Agent knowledge sandbox does not support lifecycle start');
		}
		if (startOptions.eagerStart) {
			await sandbox._start();
		}
		const filesystem = createFilesystem(
			sandbox,
			startOptions.onFilesystemInit ? { onInit: startOptions.onFilesystemInit } : undefined,
		);
		const workspaceRoot = getPromptWorkspaceRoot(provider);
		this.logger.debug('Acquired agent sandbox', {
			projectId,
			agentId,
			provider,
			sandboxId: sandbox.id,
			started: startOptions.eagerStart,
		});
		return {
			provider,
			sandbox,
			filesystem,
			workspaceRoot,
			cacheKey: `${cacheKey}:${sandbox.id}`,
			egressEnabled: config.egress === 'public',
		};
	}

	private async resolveDaytonaSandboxConfig(
		projectId: string,
		sandboxId: string,
		egressEnabled: boolean,
		labels: Record<string, string>,
		lifecycle: SandboxLifecycle = {},
	): Promise<DaytonaSandboxConfig> {
		const connection = await this.sandboxSettingsService.resolveDaytonaSandboxConfig(projectId, {
			image: this.agentsConfig.sandboxImage || DEFAULT_SANDBOX_IMAGE,
			snapshot: this.agentsConfig.sandboxSnapshot,
		});
		return {
			...connection,
			enabled: true,
			provider: 'daytona',
			egress: egressEnabled ? 'public' : 'none',
			id: sandboxId,
			name: sandboxId,
			labels,
			timeout: this.agentsConfig.sandboxTimeout,
			createTimeoutSeconds: Math.ceil(this.agentsConfig.sandboxTimeout / 1000),
			...lifecycle,
		};
	}

	private async resolveN8nSandboxConfig(
		sandboxId: string,
		egressEnabled: boolean,
		lifecycle: Pick<SandboxLifecycle, 'ephemeral'> = {},
	): Promise<N8nSandboxConfig> {
		const { serviceUrl, apiKey } = await this.sandboxSettingsService.resolveN8nSandboxConfig();
		const normalizedServiceUrl = serviceUrl?.trim();
		if (!normalizedServiceUrl) {
			throw new OperationalError(
				'Agent knowledge sandbox requires the n8n sandbox service URL. Set N8N_SANDBOX_SERVICE_URL.',
			);
		}

		return {
			enabled: true,
			provider: 'n8n-sandbox',
			egress: egressEnabled ? 'public' : 'none',
			id: sandboxId,
			serviceUrl: normalizedServiceUrl,
			apiKey,
			timeout: this.agentsConfig.sandboxTimeout,
			ephemeral: lifecycle.ephemeral,
		};
	}

	private assertValidPathSegments(projectId: string, agentId: string): void {
		try {
			assertKnowledgePathSegment(this.instanceSettings.instanceId, 'instance id');
			assertKnowledgePathSegment(projectId, 'project id');
			assertKnowledgePathSegment(agentId, 'agent id');
		} catch (error) {
			throw new OperationalError(
				error instanceof Error ? error.message : 'Invalid agent knowledge storage scope',
			);
		}
	}
}
