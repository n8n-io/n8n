import {
	POLICY_VIOLATION_KIND,
	SHARED_BUILDER_TOOL_NAMES,
	WORKFLOW_BUILDER_TOOL_NAMES,
	resolveBuilderToolName,
	type PolicyViolation,
} from '@n8n/api-types';
import { getPolicyViolations } from '@n8n/frontend-module-type-availability-policies';
import { computed, toValue, watch, type MaybeRefOrGetter } from 'vue';

import { useToolPolicyRefusalText } from '@/features/agents/composables/useToolPolicyRefusalText';
import {
	restrictedTypeId,
	type ChatRestrictedType,
} from '@/features/ai/shared/components/ChatMarkdown/ChatMarkdown.utils';

import { artifactToolCalls, type ArtifactTurn } from './artifactTurns';

/** The tools whose results report the types that a policy blocks. Other tools cannot add a marker. */
const RESTRICTED_TYPE_TOOLS = new Set<string>([
	SHARED_BUILDER_TOOL_NAMES.SEARCH_NODES,
	SHARED_BUILDER_TOOL_NAMES.GET_NODE_TYPES,
	WORKFLOW_BUILDER_TOOL_NAMES.BUILD_WORKFLOW,
]);

const RESTRICTED_TYPE_KINDS = new Set<string>([
	POLICY_VIOLATION_KIND.nodeTypeUnavailable,
	POLICY_VIOLATION_KIND.credentialTypeUnavailable,
]);

/**
 * The restricted types that the tool results of the thread report, one for each type. A later
 * result replaces an earlier one. A result without valid `violations`, as in older threads,
 * adds nothing.
 */
export function collectRestrictedTypeViolations(turns: readonly ArtifactTurn[]): PolicyViolation[] {
	const byType = new Map<string, PolicyViolation>();
	for (const toolCall of artifactToolCalls(turns)) {
		if (!RESTRICTED_TYPE_TOOLS.has(resolveBuilderToolName(toolCall.toolName, toolCall.args.action)))
			continue;
		for (const violation of getPolicyViolations(toolCall.result) ?? []) {
			if (!violation.subject || !RESTRICTED_TYPE_KINDS.has(violation.kind)) continue;
			const id = restrictedTypeId(violation);
			byType.delete(id);
			byType.set(id, violation);
		}
	}
	return [...byType.values()];
}

/** The restricted types of the thread, with the names that the chat shows for them. */
export function useRestrictedTypes(turns: MaybeRefOrGetter<readonly ArtifactTurn[]>) {
	const { subjectName, loadSubjectTypes } = useToolPolicyRefusalText();
	const violations = computed(() => collectRestrictedTypeViolations(toValue(turns)));

	// Runs when the set of types changes, not on every streamed token.
	watch(
		() => violations.value.map(restrictedTypeId).join('\n'),
		() => {
			const [first, ...rest] = violations.value;
			if (first) void loadSubjectTypes({ violations: [first, ...rest] });
		},
		{ immediate: true },
	);

	return computed<ChatRestrictedType[]>(() =>
		violations.value.flatMap((violation) => {
			const name = subjectName(violation);
			return name ? [{ name, violation }] : [];
		}),
	);
}
