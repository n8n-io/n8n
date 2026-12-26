import { INSTANCE_AI_SANDBOX_FILES_FLAG } from '@n8n/api-types';
import { computed } from 'vue';

import { usePostHog } from '@/app/stores/posthog.store';

/**
 * Instance flag for the sandbox files of the Assistant. Mirrors the backend
 * `AssistantAgentProvider.usesSandboxFiles` check: only an explicit `true` enables it.
 */
export function useAssistantSandboxFilesFlag() {
	const posthog = usePostHog();
	return computed(() => posthog.isFeatureEnabled(INSTANCE_AI_SANDBOX_FILES_FLAG));
}
