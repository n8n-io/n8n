import { computed, watch, type ComputedRef, type Ref } from 'vue';
import isEqual from 'lodash/isEqual';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useToast } from '@n8n/composables/useToast';
import { useRBACStore } from '@n8n/stores/rbac.store';
import {
	skillNameKey,
	type AgentHitlConfiguration,
	type AgentConfigValidationIssue,
	type AgentSkillAvailability,
	type AgentSkillVersionInfo,
	type AgentModelGuardrailConfig,
	type AgentToolGuardrailConfig,
	type SkillCreateMethod,
	type SkillTelemetryContext,
	type SkillDetail,
	type SkillSaveResponse,
	type SkillVersionDetail,
	type SkillNewNameQueryDto,
} from '@n8n/api-types';
import { useUIStore } from '@/app/stores/ui.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { AI_MCP_TOOL_NODE_TYPE } from '@/app/constants/nodeTypes';
import { createAgentSkill, getSkillDetail, getNewSkillName, updateAgentSkill } from './useAgentApi';
import { isPersistedSave, type AutosaveResult } from './useAgentConfigAutosave';
import { useAgentProjectBreadcrumb } from './useAgentProjectBreadcrumb';
import { saveSkill } from '@/features/settings/context/skills.api';
import { mcpServerToNode } from './useMcpServerAdapter';
import {
	AGENT_TOOLS_MODAL_KEY,
	AGENT_TOOL_CONFIG_MODAL_KEY,
	AGENT_SKILL_MODAL_KEY,
} from '../constants';
import { isSkillNameTakenError, normalizeAgentSkillForSave } from '../utils/agentSkill';
import { hitlConfigurationUpdates, hitlToolKey } from '../utils/hitlConfiguration';
import { withGuardrails, withToolGuardrails } from '../utils/guardrails';
import { useAgentApprovalDestinationsEnabled } from './useAgentApprovalDestinationsEnabled';
import type { ToolOpenTarget, ToolPickerMode } from '../components/AgentCapabilitiesSection.types';
import type {
	AgentSkillConfirmResult,
	AgentSkillMoveResult,
	AttachableSkill,
} from '../components/AgentSkillModal.vue';
import type { ToolGuardrailsWiring } from '../components/AgentToolGuardrailsSection.vue';
import type {
	AgentResource,
	AgentJsonConfig,
	AgentJsonMcpServerConfig,
	AgentJsonToolConfig,
	AgentSkill,
	WorkflowToolRef,
} from '../types';

/**
 * Telemetry seam for the capability actions.
 */
export interface AgentCapabilitiesTelemetry {
	trackOpenedToolFromList?: (toolType: string) => void;
	trackOpenedSkillFromList?: (skillId: string) => void;
	trackOpenedAddSkillModal?: () => void;
	trackTriggerAdded?: (payload: { triggerType: string; triggers: string[] }) => void;
	trackTriggerRemoved?: (payload: { triggerType: string; triggers: string[] }) => void;
}

export interface UseAgentCapabilitiesActionsDeps {
	/** Local (unsaved) agent config the handlers read + mutate via `scheduleConfigUpdate`. */
	localConfig: Ref<AgentJsonConfig | null>;
	/** The agent resource — provides custom-tool bodies + the skills map. */
	agent: Ref<AgentResource | null>;
	projectId: Ref<string> | ComputedRef<string>;
	agentId: Ref<string> | ComputedRef<string>;
	/** Connected-trigger chip list, owned by the host and mutated by the trigger handlers. */
	connectedTriggers: Ref<string[]>;
	/**
	 * The host's config-update funnel. Owns autosave scheduling, identity
	 * sync, and `recordConfigEdit` telemetry — the handlers just call it with
	 * the partial update they computed.
	 */
	scheduleConfigUpdate: (updates: Partial<AgentJsonConfig>) => void;
	/**
	 * Persists an edit to an *existing* skill's body (name/description/
	 * instructions/references). Each host owns its own skill
	 * autosave lifecycle (the builder + NDV each run a dedicated
	 * `useAgentConfigAutosave`), so the seam is injected rather than the
	 * builder's autosave being hard-wired here. Creating a *new* skill stays in
	 * `onOpenAddSkillModal` via the shared `createAgentSkill` API call.
	 * Unused when `localSkills` is provided.
	 */
	scheduleSkillSave: (payload: {
		skillId: string;
		skill: AgentSkill;
		availableTo?: AgentSkillAvailability;
	}) => void;
	/**
	 * Skill store for hosts whose bodies live outside an agent entity — inline
	 * agents keep them in the node parameter. `bodies` is where the handlers
	 * look up a ref's body, and create/update persist through these callbacks,
	 * each covering body + ref in a single host-owned write. Removal stays on
	 * `scheduleConfigUpdate`: it only drops the ref, and the host's write
	 * funnel prunes the orphaned body.
	 */
	localSkills?: {
		bodies: ComputedRef<Record<string, AgentSkill>>;
		createSkill: (skill: AgentSkill) => void;
		updateSkill: (skillId: string, skill: AgentSkill) => void;
	};
	/**
	 * Whether the host's agent can honor tool approvals. Inline agents pass
	 * false: approval suspends the run for a human, and workflow executions
	 * don't support suspend/resume — the config modals hide the toggle.
	 */
	supportsToolApproval?: boolean;
	/**
	 * Creates the agent row if the host is still showing an unsaved agent, so a
	 * handler that calls an agent-scoped API has something to call it against.
	 * Hosts whose agent always exists omit it.
	 */
	ensureAgentPersisted?: () => Promise<void>;
	flushConfigSave?: () => Promise<AutosaveResult>;
	/** Saves a scheduled skill edit now. A restore waits for it so the editor can list the new version. */
	flushSkillSave?: () => Promise<AutosaveResult>;
	/**
	 * Flushes pending agent edits before an API mutation that also writes the
	 * agent config. This prevents the mutation from advancing the config hash
	 * ahead of a queued config save.
	 */
	beforeAgentMutation?: () => Promise<void>;
	/**
	 * Reloads agent-owned state after an API mutation that writes both a sidecar
	 * resource and the agent config. The reload updates the config hash without
	 * scheduling a duplicate config write.
	 */
	refreshAgentAfterMutation?: (projectId: string, agentId: string) => Promise<boolean>;
	validationIssues?: Ref<AgentConfigValidationIssue[]> | ComputedRef<AgentConfigValidationIssue[]>;
	/**
	 * Whether the user may edit this agent. Tool modals lock their guardrails
	 * section without it: creating, changing, or deleting a guardrail is a
	 * config write. Hosts without guardrails wiring omit it.
	 */
	canEditAgent?: Ref<boolean> | ComputedRef<boolean>;
	telemetry?: AgentCapabilitiesTelemetry;
}

interface DetachedSkillSnapshot {
	ref: NonNullable<AgentJsonConfig['skills']>[number];
	position: number;
	body: AgentSkill | undefined;
	hash: string | undefined;
	outdated: boolean;
	versions: AgentSkillVersionInfo | undefined;
}

/**
 * The set of capability-action handlers wired to `AgentCapabilitiesSection`
 * (tools, skills, tasks, triggers). Extracted from `AgentBuilderView` so a
 * second surface (the agent node's NDV) can reuse them with its own
 * config-update funnel + telemetry adapter.
 */
export function useAgentCapabilitiesActions(deps: UseAgentCapabilitiesActionsDeps) {
	const {
		localConfig,
		agent,
		projectId,
		agentId,
		connectedTriggers,
		scheduleConfigUpdate,
		scheduleSkillSave,
		localSkills,
		supportsToolApproval,
		ensureAgentPersisted,
		flushConfigSave,
		flushSkillSave,
		beforeAgentMutation,
		refreshAgentAfterMutation,
		validationIssues,
		canEditAgent,
		telemetry,
	} = deps;

	const locale = useI18n();
	const rootStore = useRootStore();
	const uiStore = useUIStore();
	const nodeTypesStore = useNodeTypesStore();
	const rbacStore = useRBACStore();
	const approvalDestinationsEnabled = useAgentApprovalDestinationsEnabled();
	const { showError, showMessage } = useToast();
	const { projectName } = useAgentProjectBreadcrumb(computed(() => projectId.value));

	let pickerWorkflowDraft: { original?: WorkflowToolRef; draft: WorkflowToolRef } | undefined;
	const workflowEditDrafts = new Map<
		string,
		{ original: WorkflowToolRef; draft: WorkflowToolRef }
	>();
	const detachedSkillSnapshots = new Map<string, DetachedSkillSnapshot>();
	watch(
		[projectId, agentId],
		() => {
			pickerWorkflowDraft = undefined;
			workflowEditDrafts.clear();
			detachedSkillSnapshots.clear();
		},
		{ flush: 'sync' },
	);

	// Agents keep their skills in the skills module. Inline agents keep them in the node.
	const skillRefsEnabled = computed(() => !localSkills);
	// Tool guardrails ride the approvals module, and live on the agent's
	// `config` sub-object, which inline agents do not carry, so their tool
	// modals get no guardrails wiring.
	const toolGuardrailsEnabled = computed(() => !localSkills && approvalDestinationsEnabled.value);

	/**
	 * Guardrails wiring for the tool modals: reads stay live through getters,
	 * commits write the whole `config` sub-object because the config funnel
	 * shallow-assigns top-level keys. Writes land on the agent that was open
	 * when the modal opened, like the tools confirm.
	 */
	function toolGuardrailsWiring(targetAgentId: string): ToolGuardrailsWiring {
		const targetProjectId = projectId.value;
		const isCurrent = () => agentId.value === targetAgentId && projectId.value === targetProjectId;
		return {
			getGuardrails: () =>
				isCurrent() ? (localConfig.value?.config?.guardrails?.tools ?? []) : [],
			getModelGuardrails: () =>
				isCurrent() ? (localConfig.value?.config?.guardrails?.main ?? []) : [],
			getTools: () => (isCurrent() ? (localConfig.value?.tools ?? []) : []),
			// The `approval` response routes through one of these configurations.
			getApprovalConfigurations: () =>
				isCurrent() ? (localConfig.value?.hitlConfigurations ?? []) : [],
			getApprovalContext: () =>
				isCurrent() && approvalDestinationsEnabled.value ? hitlContext() : undefined,
			getProjectId: () => (isCurrent() ? projectId.value : undefined),
			getAgentId: () => (isCurrent() ? agentId.value : undefined),
			onUpdateGuardrails: (tools: AgentToolGuardrailConfig[]) => {
				if (!isCurrent()) return;
				if (canEditAgent && !canEditAgent.value) return;
				scheduleConfigUpdate(withToolGuardrails(localConfig.value, tools));
			},
			onUpdateAllGuardrails: (guardrails: {
				tools: AgentToolGuardrailConfig[];
				main: AgentModelGuardrailConfig[];
			}) => {
				if (!isCurrent()) return;
				if (canEditAgent && !canEditAgent.value) return;
				scheduleConfigUpdate(withGuardrails(localConfig.value, guardrails));
			},
			validationIssues: () =>
				validationIssues?.value.filter((issue) => issue.capability.kind === 'guardrail') ?? [],
			// Live check
			disabled: () => !isCurrent() || canEditAgent?.value === false,
		};
	}

	/**
	 * Renaming a node tool must not orphan guardrail refs that name it: the
	 * publish gate refuses a config whose refs point at no configured tool.
	 * Follows each rename with a config write, so both surfaces (the edit-tool
	 * modal and the tools picker) keep the refs attached.
	 */
	function migrateGuardrailsForToolRenames(renames: Array<{ from: string; to: string }>): void {
		const byFrom = new Map(
			renames
				.filter(({ from, to }) => from !== '' && to !== '' && from !== to)
				.map(({ from, to }) => [from, to]),
		);
		if (byFrom.size === 0) return;
		const guardrails = localConfig.value?.config?.guardrails?.tools;
		if (!guardrails?.length) return;
		const touched = guardrails.some((guardrail) =>
			(guardrail.tools ?? []).some((ref) => ref.type === 'node' && byFrom.has(ref.name)),
		);
		if (!touched) return;
		const next = guardrails.map((guardrail) => {
			if (!guardrail.tools) return guardrail;
			return {
				...guardrail,
				tools: guardrail.tools.map((ref) =>
					ref.type === 'node' && byFrom.has(ref.name)
						? { ...ref, name: byFrom.get(ref.name) as string }
						: ref,
				),
			};
		});
		scheduleConfigUpdate(withToolGuardrails(localConfig.value, next));
	}

	function getCustomTool(id: string) {
		const tools = agent.value?.tools;
		return tools && Object.hasOwn(tools, id) ? tools[id] : undefined;
	}

	function hitlContext() {
		if (supportsToolApproval === false) return undefined;
		const targetAgentId = agentId.value;
		const targetProjectId = projectId.value;
		const isCurrentTarget = () =>
			agentId.value === targetAgentId && projectId.value === targetProjectId;
		return {
			agentId: targetAgentId,
			get isPublished() {
				return !!agent.value?.activeVersionId;
			},
			ensureAgentPersisted: async () => {
				if (!isCurrentTarget()) return;
				await beforeAgentMutation?.();
				if (isCurrentTarget()) await ensureAgentPersisted?.();
			},
			onChannelsChanged: async () => {
				if (isCurrentTarget()) {
					await refreshAgentAfterMutation?.(targetProjectId, targetAgentId);
				}
			},
			getConfig: () => (isCurrentTarget() ? localConfig.value : null),
			getCustomToolName: (id: string) =>
				isCurrentTarget() ? getCustomTool(id)?.descriptor.name : undefined,
			saveConfiguration: (configuration: AgentHitlConfiguration, toolKeys?: string[]) => {
				if (!isCurrentTarget()) return;
				scheduleConfigUpdate(hitlConfigurationUpdates(localConfig.value, configuration, toolKeys));
			},
		};
	}

	function onOpenAddToolModal(mode: ToolPickerMode = 'tools') {
		// Capture the target at open time: a confirm landing after an agent/node
		// switch must not write the old agent's tool list into the new one.
		const targetAgentId = agentId.value;
		const targetProjectId = projectId.value;
		const isCurrent = () => agentId.value === targetAgentId && projectId.value === targetProjectId;

		uiStore.openModalWithData({
			name: AGENT_TOOLS_MODAL_KEY,
			data: {
				mode,
				get tools() {
					return isCurrent() ? (localConfig.value?.tools ?? []) : [];
				},
				get mcpServers() {
					return isCurrent() ? (localConfig.value?.mcpServers ?? []) : [];
				},
				projectId: projectId.value,
				agentId: targetAgentId,
				supportsToolApproval,
				approvalContext: hitlContext(),
				takeWorkflowToolDraft: () => {
					if (mode !== 'workflows' || !isCurrent()) return;
					const draft = pickerWorkflowDraft;
					pickerWorkflowDraft = undefined;
					return draft;
				},
				onWorkflowPublishHelpAccepted: (draft: WorkflowToolRef, original?: WorkflowToolRef) => {
					if (isCurrent()) pickerWorkflowDraft = { original, draft };
				},
				...(toolGuardrailsEnabled.value && { guardrails: toolGuardrailsWiring(targetAgentId) }),
				onConfirm: (payload: {
					tools?: AgentJsonToolConfig[];
					mcpServers?: AgentJsonMcpServerConfig[];
					renamedTool?: { from: string; to: string };
				}) => {
					if (!isCurrent()) return;
					scheduleConfigUpdate({
						...(payload.tools && { tools: payload.tools }),
						...(payload.mcpServers && { mcpServers: payload.mcpServers }),
					});
					if (toolGuardrailsEnabled.value && payload.renamedTool) {
						migrateGuardrailsForToolRenames([payload.renamedTool]);
					}
				},
			},
		});
	}

	function onOpenToolFromList(target: ToolOpenTarget | number) {
		const targetAgentId = agentId.value;
		const targetProjectId = projectId.value;
		const isCurrent = () => agentId.value === targetAgentId && projectId.value === targetProjectId;
		const tools = localConfig.value?.tools ?? [];

		const toolIndex =
			typeof target === 'number'
				? target
				: tools.findIndex((tool) => {
						if (target.kind !== 'tool') return false;
						if (tool.type !== target.toolType) return false;
						if (tool.type === 'node') return tool.name === target.id;
						if (tool.type === 'workflow') return tool.workflow === target.id;
						return tool.id === target.id;
					});

		// A numeric target past the tools array addresses an MCP server (hosts
		// emit offset indices for the combined list) — fall through to the MCP
		// section below instead of treating it as a missing tool.
		const tool = toolIndex >= 0 ? tools[toolIndex] : undefined;
		if (tool) {
			const customTool = tool.type === 'custom' ? getCustomTool(tool.id) : undefined;
			const workflowDraftKey = tool.type === 'workflow' ? hitlToolKey(tool) : undefined;
			const workflowDraft = workflowDraftKey ? workflowEditDrafts.get(workflowDraftKey) : undefined;
			if (workflowDraftKey) workflowEditDrafts.delete(workflowDraftKey);

			telemetry?.trackOpenedToolFromList?.(tool.type);

			uiStore.openModalWithData({
				name: AGENT_TOOL_CONFIG_MODAL_KEY,
				data: {
					toolRef: tool,
					...(workflowDraft && isEqual(workflowDraft.original, tool)
						? { draftToolRef: workflowDraft.draft }
						: {}),
					...(tool.type === 'workflow' && {
						onWorkflowPublishHelpAccepted: (draft: WorkflowToolRef) => {
							if (isCurrent()) workflowEditDrafts.set(hitlToolKey(tool), { original: tool, draft });
						},
					}),
					customTool,
					projectId: projectId.value,
					agentId: agentId.value,
					supportsToolApproval,
					approvalContext: hitlContext(),
					validationIssues: () =>
						validationIssues?.value.filter(
							(issue) => issue.capability.kind === 'tool' && issue.capability.index === toolIndex,
						) ?? [],
					...(toolGuardrailsEnabled.value &&
						tool.type !== 'custom' && { guardrails: toolGuardrailsWiring(agentId.value) }),
					existingToolNames: tools
						.map((toolRef, i) =>
							i === toolIndex || toolRef.type === 'custom' ? null : toolRef.name,
						)
						.filter((name): name is string => !!name),
					onConfirm: (updatedTool: AgentJsonToolConfig) => {
						if (!isCurrent()) return;
						const nextTools = [...(localConfig.value?.tools ?? [])];
						nextTools[toolIndex] = updatedTool;
						scheduleConfigUpdate({ tools: nextTools });
						// Follow a node-tool rename so guardrail refs stay attached.
						if (
							toolGuardrailsEnabled.value &&
							tool.type === 'node' &&
							updatedTool.type === 'node'
						) {
							migrateGuardrailsForToolRenames([{ from: tool.name, to: updatedTool.name }]);
						}
					},
					onRemove: () => {
						if (!isCurrent() || !localConfig.value?.tools?.[toolIndex]) return;
						onRemoveTool(toolIndex);
					},
				},
			});
			return;
		}

		const mcpServers = localConfig.value?.mcpServers ?? [];
		const mcpServerIndex =
			typeof target === 'number'
				? target - tools.length
				: target.kind === 'mcpServer'
					? mcpServers.findIndex((server) => server.name === target.serverName)
					: -1;
		const mcpServer = mcpServers[mcpServerIndex];
		if (!mcpServer) return;

		if (mcpServer.metadata?.nodeTypeName) {
			const targetAgentId = agentId.value;
			telemetry?.trackOpenedToolFromList?.('mcpServer');
			uiStore.openModalWithData({
				name: AGENT_TOOL_CONFIG_MODAL_KEY,
				data: {
					kind: 'registryMcpServer',
					mcpServer,
					projectId: projectId.value,
					supportsToolApproval,
					approvalContext: hitlContext(),
					existingToolNames: mcpServers
						.filter((_, index) => index !== mcpServerIndex)
						.map((server) => server.name),
					onConfirm: (updatedServer: AgentJsonMcpServerConfig) => {
						if (agentId.value !== targetAgentId) return;
						const nextMcpServers = [...(localConfig.value?.mcpServers ?? [])];
						nextMcpServers[mcpServerIndex] = updatedServer;
						scheduleConfigUpdate({ mcpServers: nextMcpServers });
					},
					onRemove: () => {
						if (agentId.value !== targetAgentId) return;
						const nextMcpServers = (localConfig.value?.mcpServers ?? []).filter(
							(_, index) => index !== mcpServerIndex,
						);
						scheduleConfigUpdate({ mcpServers: nextMcpServers });
					},
				},
			});
			return;
		}

		const preferredNodeTypeName = mcpServer.metadata?.nodeTypeName ?? AI_MCP_TOOL_NODE_TYPE;
		const nodeType =
			nodeTypesStore.getNodeType(preferredNodeTypeName) ??
			nodeTypesStore.getNodeType(AI_MCP_TOOL_NODE_TYPE);
		if (!nodeType) return;

		telemetry?.trackOpenedToolFromList?.('mcpServer');

		uiStore.openModalWithData({
			name: AGENT_TOOL_CONFIG_MODAL_KEY,
			data: {
				kind: 'mcpServer',
				mcpServer,
				initialNode: mcpServerToNode(mcpServer, nodeType),
				projectId: projectId.value,
				agentId: agentId.value,
				supportsToolApproval,
				approvalContext: hitlContext(),
				existingToolNames: mcpServers
					.filter((_, i) => i !== mcpServerIndex)
					.map((server) => server.name),
				onConfirm: (updatedServer: AgentJsonMcpServerConfig) => {
					const nextMcpServers = [...(localConfig.value?.mcpServers ?? [])];
					nextMcpServers[mcpServerIndex] = updatedServer;
					scheduleConfigUpdate({ mcpServers: nextMcpServers });
				},
				onRemove: () => onRemoveTool((localConfig.value?.tools ?? []).length + mcpServerIndex),
			},
		});
	}

	const appliedSkills = computed<Array<{ id: string; skill: AgentSkill }>>(() => {
		// Inline hosts read refs from unvalidated node-parameter JSON: tolerate a
		// non-array `skills`, skip malformed refs, and resolve bodies by own key
		// only so ids like "constructor" can't surface prototype members.
		const rawRefs = localConfig.value?.skills;
		const refs = Array.isArray(rawRefs) ? rawRefs : [];
		const bodies = localSkills?.bodies.value ?? agent.value?.skills ?? {};
		const seen = new Set<string>();
		const out: Array<{ id: string; skill: AgentSkill }> = [];

		for (const skillRef of refs) {
			if (typeof skillRef?.id !== 'string' || !skillRef.id || seen.has(skillRef.id)) continue;
			seen.add(skillRef.id);
			out.push({
				id: skillRef.id,
				skill: (Object.hasOwn(bodies, skillRef.id) ? bodies[skillRef.id] : undefined) ?? {
					name: skillRef.id,
					description: '',
					instructions: '',
				},
			});
		}

		return out;
	});

	/** Both skill editors can stay open after the user switches agents. */
	function skillModalTarget() {
		const targetProjectId = projectId.value;
		const targetAgentId = agentId.value;
		const isCurrentTarget = () =>
			projectId.value === targetProjectId && agentId.value === targetAgentId;

		async function saveSharedSkill(
			skillId: string,
			skill: AgentSkill,
			baseSkillHash: string | undefined,
		): Promise<AgentSkillConfirmResult> {
			if (!baseSkillHash || !isCurrentTarget()) return { saved: false };
			try {
				await beforeAgentMutation?.();
			} catch {
				// The host owns the autosave error message.
				return { saved: false };
			}
			if (!isCurrentTarget()) return undefined;
			try {
				const saved = await saveSkill(rootStore.restApiContext, skillId, {
					...skill,
					references: skill.references ?? [],
					baseSkillHash,
				});
				if (!isCurrentTarget()) return undefined;
				updateDetachedSkill(saved);
				const followsLatest = localConfig.value?.skills?.some(
					(ref) => ref.id === skillId && !ref.versionId,
				);
				if (followsLatest && agent.value?.id === targetAgentId) {
					agent.value = {
						...agent.value,
						skillHashes: {
							...(agent.value.skillHashes ?? {}),
							[skillId]: saved.skillHash,
						},
						skills: { ...(agent.value.skills ?? {}), [skillId]: saved.skill },
					};
				}
				void refreshAgentAfterMutation?.(targetProjectId, targetAgentId).catch((error) => {
					showError(error, locale.baseText('agents.builder.loadError'));
				});
				return { saved: true, skillId, skillHash: saved.skillHash };
			} catch (error) {
				if (isSkillNameTakenError(error)) {
					return {
						saved: false,
						nameError: locale.baseText('settings.context.skills.error.nameTaken'),
					};
				}
				showError(error, locale.baseText('settings.context.skills.error.save'));
				return { saved: false };
			}
		}

		return { targetProjectId, targetAgentId, isCurrentTarget, saveSharedSkill };
	}

	function onOpenSkillFromList(id: string, options: { showVersions?: boolean } = {}) {
		const skill = appliedSkills.value.find((s) => s.id === id)?.skill;
		if (!skill) return;

		telemetry?.trackOpenedSkillFromList?.(id);

		const { targetProjectId, targetAgentId, isCurrentTarget, saveSharedSkill } = skillModalTarget();

		uiStore.openModalWithData({
			name: AGENT_SKILL_MODAL_KEY,
			data: {
				projectId: targetProjectId,
				agentId: targetAgentId,
				skill,
				skillId: id,
				existingSkillNames: appliedSkillNames(id),
				skillRefsEnabled: skillRefsEnabled.value,
				outdated: skillRefsEnabled.value && (agent.value?.outdatedSkillIds ?? []).includes(id),
				latestVersion: skillRefsEnabled.value
					? agent.value?.skillVersions?.[id]?.latest
					: undefined,
				agentVersions: skillRefsEnabled.value ? agent.value?.skillVersions?.[id] : undefined,
				initialVersionsOpen: options.showVersions,
				onUseVersion: (skillId: string, version: SkillVersionDetail) => {
					if (!isCurrentTarget()) return;
					void pinSkillVersion(skillId, version);
				},
				projectLabel: projectName.value ?? undefined,
				agentName: agent.value?.name,
				canCreateInstanceSkills: rbacStore.hasScope('skill:create'),
				getAttachedSkills: () =>
					appliedSkills.value.map(({ id, skill }) => ({ id, name: skill.name })),
				onAttach: async (librarySkill: AttachableSkill) =>
					await attachSkillRef(
						librarySkill.id,
						isCurrentTarget,
						async () => await getSkillDetail(rootStore.restApiContext, librarySkill.id),
					),
				onUseLatestVersion: (skillId: string) => {
					if (!isCurrentTarget()) return;
					void useLatestSkillVersion(skillId);
				},
				onRemove: (skillId: string) => {
					if (!isCurrentTarget()) return;
					onRemoveSkill(skillId);
				},
				onMove: async (destination: string) => await moveSkill(id, destination, targetAgentId),
				onConfirm: async ({
					id: skillId,
					skill: updatedSkill,
					availableTo,
					restoredFrom,
					baseSkillHash,
				}: {
					id?: string;
					skill: AgentSkill;
					availableTo?: AgentSkillAvailability;
					restoredFrom?: number;
					baseSkillHash?: string;
				}): Promise<AgentSkillConfirmResult> => {
					if (!skillId) return;
					if (!isCurrentTarget()) return;
					const sanitizedSkill = normalizeAgentSkillForSave(updatedSkill);

					if (localSkills) {
						if (hasDuplicateSkillName(sanitizedSkill.name, skillId)) {
							showDuplicateSkillNameError(sanitizedSkill.name);
							return;
						}
						localSkills.updateSkill(skillId, sanitizedSkill);
						return;
					}

					if (agent.value?.id !== targetAgentId) return;
					// The agent can save only skills that its draft still references.
					if (!localConfig.value?.skills?.some((ref) => ref.id === skillId)) {
						return await saveSharedSkill(skillId, sanitizedSkill, baseSkillHash);
					}
					agent.value = {
						...agent.value,
						skills: {
							...(agent.value.skills ?? {}),
							[skillId]: sanitizedSkill,
						},
					};
					scheduleSkillSave({
						skillId,
						skill: sanitizedSkill,
						...(availableTo ? { availableTo } : {}),
					});
					if (restoredFrom === undefined || !flushSkillSave) return;
					// A restore the server did not save keeps the editor on the older version.
					return isPersistedSave(await flushSkillSave()) ? undefined : { saved: false };
				},
			},
		});
	}

	/**
	 * Moves a skill to another "available to" target without a save of its content, so the
	 * editor keeps its unsaved edits. The skills module checks the move rules.
	 */
	async function moveSkill(
		skillId: string,
		destination: string,
		targetAgentId: string | undefined,
	): Promise<AgentSkillMoveResult> {
		if (localSkills || !targetAgentId || agentId.value !== targetAgentId) return { moved: false };
		if (destination !== 'project' && destination !== 'instance') return { moved: false };
		try {
			await updateAgentSkill(
				rootStore.restApiContext,
				projectId.value,
				targetAgentId,
				skillId,
				{},
				undefined,
				destination,
			);
		} catch (error) {
			if (isSkillNameTakenError(error)) {
				const label =
					destination === 'instance'
						? locale.baseText('agents.builder.skills.availableTo.instance')
						: (projectName.value ?? locale.baseText('agents.builder.skills.availableTo.project'));
				return {
					moved: false,
					reason: locale.baseText('settings.context.skills.moveSkill.nameTaken', {
						interpolate: { destination: label },
					}),
				};
			}
			showError(error, locale.baseText('agents.builder.skills.move.error'));
			return { moved: false };
		}
		return { moved: true };
	}

	/** Names the skill modal validates against: every applied skill except the one being edited. */
	function appliedSkillNames(excludeId?: string): string[] {
		return appliedSkills.value.filter(({ id }) => id !== excludeId).map(({ skill }) => skill.name);
	}

	/**
	 * Authoring-time mirror of the backend's `assertSkillNameIsUnique` for
	 * local-skill hosts. The modal validates against `existingSkillNames` before closing
	 */
	/** The scope of the new-name lookup for an "available to" choice. */
	function newNameTarget(
		availableTo: string,
		targetProjectId: string,
	): Pick<SkillNewNameQueryDto, 'scope' | 'projectId'> {
		if (availableTo === 'instance') return { scope: 'instance' };
		return { scope: 'project', projectId: targetProjectId };
	}

	function hasDuplicateSkillName(name: string, excludeId?: string): boolean {
		const key = skillNameKey(name);
		return appliedSkillNames(excludeId).some((existing) => skillNameKey(existing) === key);
	}

	function showDuplicateSkillNameError(name: string) {
		showMessage({
			title: locale.baseText('agents.builder.skills.duplicateName.error', {
				interpolate: { name: name.trim() },
			}),
			type: 'error',
		});
	}

	function onRemoveTool(index: number) {
		const currentTools = localConfig.value?.tools ?? [];
		if (index < 0) return;
		if (index < currentTools.length) {
			scheduleConfigUpdate({ tools: currentTools.filter((_, i) => i !== index) });
			return;
		}

		const mcpServers = localConfig.value?.mcpServers ?? [];
		const mcpServerIndex = index - currentTools.length;
		if (mcpServerIndex >= mcpServers.length) return;
		scheduleConfigUpdate({ mcpServers: mcpServers.filter((_, i) => i !== mcpServerIndex) });
	}

	function onRemoveSkill(id: string) {
		const currentSkills = localConfig.value?.skills ?? [];
		const position = currentSkills.findIndex((skillRef) => skillRef.id === id);
		const ref = currentSkills[position];
		if (ref && agent.value && skillRefsEnabled.value) {
			detachedSkillSnapshots.set(id, {
				ref: { ...ref },
				position,
				body: agent.value.skills?.[id],
				hash: agent.value.skillHashes?.[id],
				outdated: (agent.value.outdatedSkillIds ?? []).includes(id),
				versions: agent.value.skillVersions?.[id],
			});
		}
		const nextSkills = currentSkills.filter((skillRef) => skillRef.id !== id);
		scheduleConfigUpdate({ skills: nextSkills });
	}

	function onToggleTask(payload: { id: string; enabled: boolean }) {
		const nextTasks = (localConfig.value?.tasks ?? []).map((taskRef) =>
			taskRef.id === payload.id ? { ...taskRef, enabled: payload.enabled } : taskRef,
		);
		scheduleConfigUpdate({ tasks: nextTasks });
	}

	async function onOpenAddSkillModal() {
		telemetry?.trackOpenedAddSkillModal?.();

		const { targetProjectId, targetAgentId, isCurrentTarget, saveSharedSkill } = skillModalTarget();

		if (skillRefsEnabled.value && ensureAgentPersisted) {
			try {
				await ensureAgentPersisted();
			} catch (error) {
				showError(error, locale.baseText('agents.builder.skills.picker.loadError'));
				return;
			}
			if (!isCurrentTarget()) return;
		}

		uiStore.openModalWithData({
			name: AGENT_SKILL_MODAL_KEY,
			data: {
				projectId: targetProjectId,
				agentId: targetAgentId,
				existingSkillNames: appliedSkillNames(),
				skillRefsEnabled: skillRefsEnabled.value,
				getAttachedSkills: () =>
					appliedSkills.value.map(({ id, skill }) => ({ id, name: skill.name })),
				projectLabel: projectName.value ?? undefined,
				agentName: agent.value?.name,
				canCreateInstanceSkills: rbacStore.hasScope('skill:create'),
				// The skills module refuses a name that the skill's scope already has, so the default
				// name comes from the server, for the "available to" choice.
				...(skillRefsEnabled.value
					? {
							getDefaultName: async (availableTo: string) =>
								await getNewSkillName(rootStore.restApiContext, {
									...newNameTarget(availableTo, targetProjectId),
									name: locale.baseText('agents.builder.skills.defaultName'),
								}),
						}
					: {}),
				onRemove: (skillId: string) => {
					if (!isCurrentTarget()) return;
					onRemoveSkill(skillId);
				},
				onAttach: async (librarySkill: AttachableSkill) =>
					await attachSkillRef(
						librarySkill.id,
						isCurrentTarget,
						async () => await getSkillDetail(rootStore.restApiContext, librarySkill.id),
					),
				// The modal stays open until the skill is created, and stays open when the create
				// fails, so the user keeps what they typed. A taken name shows on the name field.
				onConfirm: async ({
					skill,
					availableTo,
					method,
					telemetry,
					id: skillId,
					baseSkillHash,
				}: {
					id?: string;
					skill: AgentSkill;
					availableTo?: AgentSkillAvailability;
					method?: SkillCreateMethod;
					telemetry?: SkillTelemetryContext;
					baseSkillHash?: string;
				}): Promise<AgentSkillConfirmResult> => {
					if (localSkills) {
						if (!isCurrentTarget()) return undefined;
						const sanitizedSkill = normalizeAgentSkillForSave(skill);
						if (hasDuplicateSkillName(sanitizedSkill.name)) {
							showDuplicateSkillNameError(sanitizedSkill.name);
							return undefined;
						}

						// The host mints the skill id and writes body + ref together.
						localSkills.createSkill(sanitizedSkill);
						return undefined;
					}

					const sanitizedSkill = normalizeAgentSkillForSave(skill);
					if (skillId) {
						return await saveSharedSkill(skillId, sanitizedSkill, baseSkillHash);
					}
					try {
						await beforeAgentMutation?.();
					} catch {
						// The host owns the autosave error message. Do not also report
						// this as a skill-creation failure.
						return { saved: false };
					}
					if (!isCurrentTarget()) return undefined;
					let result: Awaited<ReturnType<typeof createAgentSkill>>;
					try {
						await ensureAgentPersisted?.();
						if (!isCurrentTarget()) return undefined;
						result = await createAgentSkill(
							rootStore.restApiContext,
							targetProjectId,
							targetAgentId,
							sanitizedSkill,
							availableTo,
							method,
							telemetry,
						);
					} catch (error) {
						if (isSkillNameTakenError(error)) {
							return {
								saved: false,
								nameError: locale.baseText('settings.context.skills.error.nameTaken'),
							};
						}
						showError(error, locale.baseText('agents.builder.skills.create.error'));
						return { saved: false };
					}

					// The skill exists now, so the modal can close while the agent catches up.
					void (async () => {
						const { id: skillId, skill: created, skillHash, versionId } = result;
						if (!isCurrentTarget() || agent.value?.id !== targetAgentId) return;
						agent.value = {
							...agent.value,
							versionId,
							skillHashes: {
								...(agent.value.skillHashes ?? {}),
								[skillId]: skillHash,
							},
							skills: {
								...(agent.value.skills ?? {}),
								[skillId]: created,
							},
						};
						let refreshed = true;
						try {
							refreshed =
								(await refreshAgentAfterMutation?.(targetProjectId, targetAgentId)) ?? true;
						} catch (error) {
							showError(error, locale.baseText('agents.builder.loadError'));
							return;
						}
						if (refreshed && isCurrentTarget() && localConfig.value) {
							localConfig.value = {
								...localConfig.value,
								skills: [
									...(localConfig.value.skills ?? []).filter((ref) => ref.id !== skillId),
									{ type: 'skill', id: skillId },
								],
							};
						}
					})();
					return { saved: true, skillId: result.id };
				},
			},
		});
	}

	async function attachSkillRef(
		skillId: string,
		isCurrentTarget: () => boolean,
		loadSkill: () => Promise<SkillDetail>,
	) {
		const detached = detachedSkillSnapshots.get(skillId);
		let attachedId = skillId;
		if (detached) {
			if (!isCurrentTarget() || !agent.value || !localConfig.value) return;
			const name = detached.body?.name ?? skillId;
			if (hasDuplicateSkillName(name, skillId)) {
				showDuplicateSkillNameError(name);
				return;
			}
			restoreDetachedSkill(detached);
		} else {
			let detail: SkillDetail;
			try {
				detail = await loadSkill();
			} catch (error) {
				showError(error, locale.baseText('agents.builder.skills.attach.error'));
				return;
			}
			if (!isCurrentTarget() || !agent.value || !localConfig.value) return;
			if (hasDuplicateSkillName(detail.skill.name)) {
				showDuplicateSkillNameError(detail.skill.name);
				return;
			}
			attachedId = detail.id;
			agent.value = {
				...agent.value,
				skillHashes: { ...(agent.value.skillHashes ?? {}), [detail.id]: detail.skillHash },
				skills: { ...(agent.value.skills ?? {}), [detail.id]: detail.skill },
			};
			scheduleConfigUpdate({
				skills: [
					...(localConfig.value.skills ?? []).filter((ref) => ref.id !== detail.id),
					{ type: 'skill', id: detail.id },
				],
			});
		}
		if (!flushConfigSave) {
			if (detached) detachedSkillSnapshots.delete(skillId);
			return;
		}
		let persisted: boolean;
		try {
			persisted = isPersistedSave(await flushConfigSave());
		} catch {
			persisted = false;
		}
		if (!isCurrentTarget()) return;
		if (!persisted) {
			undoRefusedAttach(attachedId);
			return;
		}
		if (detached && detachedSkillSnapshots.get(skillId) === detached) {
			detachedSkillSnapshots.delete(skillId);
		}
	}

	/** Keep the original position and any version pin when the user adds the skill again. */
	function updateDetachedSkill(saved: SkillSaveResponse) {
		const snapshot = detachedSkillSnapshots.get(saved.id);
		if (!snapshot) return;
		if (snapshot.ref.versionId) {
			snapshot.outdated = snapshot.hash !== undefined && snapshot.hash !== saved.skillHash;
		} else {
			snapshot.body = saved.skill;
			snapshot.hash = saved.skillHash;
		}
		if (snapshot.versions) {
			snapshot.versions = {
				...snapshot.versions,
				latest: saved.version,
				draft: snapshot.ref.versionId ? snapshot.versions.draft : saved.version,
			};
		}
	}

	function restoreDetachedSkill(snapshot: DetachedSkillSnapshot) {
		if (!agent.value || !localConfig.value) return;
		const id = snapshot.ref.id;
		const { [id]: _body, ...bodies } = agent.value.skills ?? {};
		const { [id]: _hash, ...hashes } = agent.value.skillHashes ?? {};
		const { [id]: _versions, ...versionInfo } = agent.value.skillVersions ?? {};
		const outdatedSkillIds = (agent.value.outdatedSkillIds ?? []).filter(
			(skillId) => skillId !== id,
		);
		if (snapshot.outdated) outdatedSkillIds.push(id);
		agent.value = {
			...agent.value,
			skills: snapshot.body !== undefined ? { ...bodies, [id]: snapshot.body } : bodies,
			skillHashes: snapshot.hash !== undefined ? { ...hashes, [id]: snapshot.hash } : hashes,
			skillVersions:
				snapshot.versions !== undefined ? { ...versionInfo, [id]: snapshot.versions } : versionInfo,
			outdatedSkillIds,
		};
		const skills = (localConfig.value.skills ?? []).filter((ref) => ref.id !== id);
		skills.splice(Math.min(snapshot.position, skills.length), 0, snapshot.ref);
		scheduleConfigUpdate({ skills });
	}

	function undoRefusedAttach(skillId: string) {
		if (!agent.value || !localConfig.value) return;
		const withoutSkill = <T>(byId: Record<string, T> | undefined) =>
			Object.fromEntries(Object.entries(byId ?? {}).filter(([id]) => id !== skillId));
		agent.value = {
			...agent.value,
			skills: withoutSkill(agent.value.skills),
			skillHashes: withoutSkill(agent.value.skillHashes),
		};
		scheduleConfigUpdate({
			skills: (localConfig.value.skills ?? []).filter((ref) => ref.id !== skillId),
		});
	}

	async function useLatestSkillVersion(skillId: string) {
		const targetAgentId = agentId.value;
		let detail: SkillDetail;
		try {
			detail = await getSkillDetail(rootStore.restApiContext, skillId);
		} catch (error) {
			showError(error, locale.baseText('agents.builder.skills.useLatest.error'));
			return;
		}
		if (agentId.value !== targetAgentId) return;
		await applySkillVersion(skillId, {
			skill: detail.skill,
			skillHash: detail.skillHash,
			version: detail.latestVersion,
		});
	}

	/**
	 * Pins the agent draft to one saved version of a skill. The draft runs that version and the
	 * published agent keeps its own until the next publish.
	 */
	async function pinSkillVersion(skillId: string, version: SkillVersionDetail) {
		await applySkillVersion(skillId, {
			skill: version.skill,
			version: version.version,
			versionId: version.id,
		});
	}

	/**
	 * Puts one skill back as it was before a version change. Only this skill's entry and ref
	 * change, so edits made to the agent while the save ran stay.
	 */
	function restoreSkillVersion(
		skillId: string,
		previous: {
			skill?: AgentSkill;
			skillHash?: string;
			outdated: boolean;
			versions?: AgentSkillVersionInfo;
			ref?: NonNullable<AgentJsonConfig['skills']>[number];
		},
	) {
		if (!agent.value || !localConfig.value) return;
		const outdatedSkillIds = (agent.value.outdatedSkillIds ?? []).filter((id) => id !== skillId);
		const { [skillId]: _hash, ...otherHashes } = agent.value.skillHashes ?? {};
		agent.value = {
			...agent.value,
			...(previous.skill ? { skills: { ...agent.value.skills, [skillId]: previous.skill } } : {}),
			skillHashes:
				previous.skillHash !== undefined
					? { ...otherHashes, [skillId]: previous.skillHash }
					: otherHashes,
			outdatedSkillIds: previous.outdated ? [...outdatedSkillIds, skillId] : outdatedSkillIds,
			...(previous.versions
				? { skillVersions: { ...agent.value.skillVersions, [skillId]: previous.versions } }
				: {}),
		};
		const previousRef = previous.ref;
		if (!previousRef) return;
		scheduleConfigUpdate({
			skills: (localConfig.value.skills ?? []).map((ref) =>
				ref.id === skillId ? previousRef : ref,
			),
		});
	}

	/**
	 * Points the draft ref at a version of the skill: pinned with `versionId`, else following
	 * the latest. Saves, then shows it in the open editor with the Versions panel shown.
	 */
	async function applySkillVersion(
		skillId: string,
		target: { skill: AgentSkill; version: number; versionId?: string; skillHash?: string },
	) {
		const targetAgentId = agentId.value;
		if (agent.value?.id !== targetAgentId || !localConfig.value) return;
		const pinned = target.versionId !== undefined;
		const versions = agent.value.skillVersions?.[skillId];
		// Kept, so a save that does not persist can put this skill back as the server still has it.
		const previous = {
			skill: agent.value.skills?.[skillId],
			skillHash: agent.value.skillHashes?.[skillId],
			outdated: (agent.value.outdatedSkillIds ?? []).includes(skillId),
			versions,
			ref: localConfig.value.skills?.find((ref) => ref.id === skillId),
		};
		agent.value = {
			...agent.value,
			skills: { ...(agent.value.skills ?? {}), [skillId]: target.skill },
			...(target.skillHash
				? { skillHashes: { ...(agent.value.skillHashes ?? {}), [skillId]: target.skillHash } }
				: {}),
			...(pinned
				? {}
				: {
						outdatedSkillIds: (agent.value.outdatedSkillIds ?? []).filter((id) => id !== skillId),
					}),
			...(versions
				? {
						skillVersions: {
							...agent.value.skillVersions,
							[skillId]: { ...versions, draft: target.version, pinned },
						},
					}
				: {}),
		};
		scheduleConfigUpdate({
			skills: (localConfig.value.skills ?? []).map((ref) =>
				ref.id !== skillId
					? ref
					: pinned
						? { type: 'skill', id: skillId, versionId: target.versionId }
						: { type: 'skill', id: skillId },
			),
		});
		if (flushConfigSave) {
			let persisted: boolean;
			try {
				// A skipped, stale or outdated save resolves, but the server still has the old ref.
				persisted = (await flushConfigSave()) === undefined;
			} catch {
				persisted = false;
			}
			if (!persisted) {
				// Without the undo, every later save sends the refused ref again.
				if (agentId.value === targetAgentId) restoreSkillVersion(skillId, previous);
				return;
			}
		}
		try {
			await beforeAgentMutation?.();
		} catch {
			return;
		}
		// The editor stays open and shows the saved version. A closed editor stays closed.
		if (agentId.value !== targetAgentId || !uiStore.modalsById[AGENT_SKILL_MODAL_KEY]?.open) return;
		onOpenSkillFromList(skillId, { showVersions: true });
	}

	function onConnectedTriggersUpdate(triggers: string[]) {
		connectedTriggers.value = triggers;
	}

	function onTriggerAdded(payload: { triggerType: string; triggers: string[] }) {
		connectedTriggers.value = payload.triggers;
		telemetry?.trackTriggerAdded?.(payload);
	}

	function onTriggerRemoved(payload: { triggerType: string; triggers: string[] }) {
		connectedTriggers.value = payload.triggers;
		telemetry?.trackTriggerRemoved?.(payload);
	}

	return {
		appliedSkills,
		onOpenAddToolModal,
		onOpenToolFromList,
		onRemoveTool,
		onOpenAddSkillModal,
		onOpenSkillFromList,
		onRemoveSkill,
		onToggleTask,
		onConnectedTriggersUpdate,
		onTriggerAdded,
		onTriggerRemoved,
	};
}
