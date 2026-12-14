import { inject } from 'vue';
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
