import { computed, inject, toValue, type MaybeRefOrGetter } from 'vue';
import { useNodeTypeRestriction } from '@n8n/frontend-module-type-availability-policies';
import { EditorEnabledFeaturesKey } from '@/app/constants/injectionKeys';

/**
 * In a host that shows a past run, a restriction of the current policy is a hint, not a block,
 * unless the run was blocked for that type. Without a past run, every check returns `false`.
 */
export function usePastRunRestrictions() {
	const features = inject(EditorEnabledFeaturesKey, undefined);

	function nodeTypeAsHint(type: string | undefined): boolean {
		const pastRun = features?.value?.pastRun;
		return pastRun !== undefined && !!type && !pastRun.blockedNodeTypes.includes(type);
	}

	function credentialTypeAsHint(type: string): boolean {
		const pastRun = features?.value?.pastRun;
		return pastRun !== undefined && !!type && !pastRun.blockedCredentialTypes.includes(type);
	}

	return { nodeTypeAsHint, credentialTypeAsHint };
}

/**
 * Splits the current restriction of a node type into a block (`isRestricted`) and a past-run hint
 * (`restrictionHint`). `isRestrictedByPolicy` ignores the past run: guards that stop writes use it.
 */
export function usePastRunNodeTypeRestriction(nodeType: MaybeRefOrGetter<string | undefined>) {
	const {
		isRestricted: isRestrictedByPolicy,
		restriction,
		restrictionScope,
	} = useNodeTypeRestriction(nodeType);
	const { nodeTypeAsHint } = usePastRunRestrictions();
	const asHint = computed(() => nodeTypeAsHint(toValue(nodeType)));

	return {
		restriction,
		restrictionScope,
		isRestrictedByPolicy,
		isRestricted: computed(() => isRestrictedByPolicy.value && !asHint.value),
		restrictionHint: computed(() => isRestrictedByPolicy.value && asHint.value),
	};
}
