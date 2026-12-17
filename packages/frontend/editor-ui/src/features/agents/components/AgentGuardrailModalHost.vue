<script setup lang="ts">
import type {
	AgentHitlConfiguration,
	AgentModelGuardrailConfig,
	AgentToolGuardrailConfig,
	AgentToolGuardrailKind,
} from '@n8n/api-types';
import { computed, toValue, type MaybeRefOrGetter } from 'vue';
import { useUIStore } from '@/app/stores/ui.store';
import type { AgentJsonToolRef } from '../types';
import {
	applyGuardrailToLists,
	removeGuardrailFromLists,
	unifyGuardrailPair,
	type UnifiedGuardrail,
} from '../utils/guardrails';
import type { AgentHitlContext } from './agent-hitl.types';
import AgentGuardrailModal from './AgentGuardrailModal.vue';

defineOptions({ inheritAttrs: false });

/**
 * Guardrail edits that replace a tool modal: the tool modal closes around the
 * `open-guardrail` event and this modal takes over, so the guardrail form never
 * stacks on top of a modal. `onExit` reopens the tool modal it replaced.
 */
export interface AgentGuardrailModalData {
	/** The tool entry to edit. Null opens the create flow with `kind` preselected. */
	guardrail: AgentToolGuardrailConfig | null;
	kind?: AgentToolGuardrailKind;
	getGuardrails: () => AgentToolGuardrailConfig[];
	/** The agent's model-call guardrails, so a paired edit reaches both sides. */
	getModelGuardrails?: () => AgentModelGuardrailConfig[];
	getTools: () => AgentJsonToolRef[];
	/** The agent's human-review configurations, for the `approval` response target. */
	getApprovalConfigurations?: () => AgentHitlConfiguration[];
	/** Write access to the agent's configurations, for the modal's add-reviewer flow. */
	getApprovalContext?: () => AgentHitlContext | undefined;
	/** The agent's project: the check workflow picker lists its workflows. */
	getProjectId?: () => string | undefined;
	/** The agent that owns the guardrail, for telemetry. */
	getAgentId?: () => string | undefined;
	/** Write the tool list only (caller that does not own the model list). */
	onUpdateGuardrails: (tools: AgentToolGuardrailConfig[]) => void;
	/** Write both lists in one update; preferred when the caller owns both. */
	onUpdateAllGuardrails?: (guardrails: {
		tools: AgentToolGuardrailConfig[];
		main: AgentModelGuardrailConfig[];
	}) => void;
	disabled?: MaybeRefOrGetter<boolean>;
	/** Reopens the tool modal this one replaced. Runs on every close path. */
	onExit: () => void;
}

const props = defineProps<{
	modalName: string;
	data: AgentGuardrailModalData;
}>();

const uiStore = useUIStore();
const isOpen = computed(() => uiStore.modalsById[props.modalName]?.open === true);

/** The matching model entry (same id + kind), if the caller owns the model list. */
function matchingModel(): AgentModelGuardrailConfig | undefined {
	const id = props.data.guardrail?.id;
	if (!id || !props.data.getModelGuardrails) return undefined;
	return props.data
		.getModelGuardrails()
		.find((entry) => entry.id === id && entry.kind === props.data.guardrail?.kind);
}

/** The `UnifiedGuardrail` for the modal: the tool entry paired with its model entry. */
const unifiedGuardrail = computed<UnifiedGuardrail | null>(() =>
	unifyGuardrailPair(props.data.guardrail ?? undefined, matchingModel()),
);

/** Ids already used, so a create cannot duplicate one. Tool ids come first. */
const existingIds = computed(() => {
	const tools = props.data.getGuardrails();
	const main = props.data.getModelGuardrails?.() ?? [];
	const ids = new Set<string>();
	for (const entry of tools) ids.add(entry.id);
	for (const entry of main) ids.add(entry.id);
	return [...ids];
});

function close() {
	uiStore.closeModal(props.modalName);
	props.data.onExit();
}

/** Commit both lists when the caller can; otherwise fall back to the tool list. */
function commit(result: { tools: AgentToolGuardrailConfig[]; main: AgentModelGuardrailConfig[] }) {
	if (props.data.onUpdateAllGuardrails) {
		props.data.onUpdateAllGuardrails(result);
	} else {
		props.data.onUpdateGuardrails(result.tools);
	}
}

function onSave(guardrail: UnifiedGuardrail) {
	if (toValue(props.data.disabled)) return;
	const original = props.data.guardrail;
	commit(
		applyGuardrailToLists(
			props.data.getGuardrails(),
			props.data.getModelGuardrails?.() ?? [],
			guardrail,
			original ? { id: original.id, kind: original.kind } : undefined,
		),
	);
}

// The modal closes itself through its update:open path; this only commits the config.
function onRemove() {
	if (toValue(props.data.disabled)) return;
	const target = unifiedGuardrail.value;
	if (!target) return;
	commit(
		removeGuardrailFromLists(
			props.data.getGuardrails(),
			props.data.getModelGuardrails?.() ?? [],
			target,
		),
	);
}
</script>

<template>
	<AgentGuardrailModal
		:open="isOpen"
		:disabled="toValue(data.disabled)"
		:guardrail="unifiedGuardrail"
		:kind="data.kind ?? 'keywords'"
		:tools="data.getTools()"
		:approval-configurations="data.getApprovalConfigurations?.() ?? []"
		:approval-context="data.getApprovalContext?.()"
		:project-id="data.getProjectId?.()"
		:agent-id="data.getAgentId?.()"
		:existing-ids="existingIds"
		data-testid="agent-guardrail-modal-host"
		@update:open="!$event && close()"
		@save="onSave"
		@remove="onRemove"
	/>
</template>
