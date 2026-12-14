import { AGENT_SANDBOX_FILES_FLAG } from '@n8n/api-types';
import { computed } from 'vue';

import { usePostHog } from '@/app/stores/posthog.store';

/**
 * Instance flag for the sandbox files of project agents. Mirrors the backend
 * `AgentSandboxFilesService.isEnabled` check: only an explicit `true` enables it.
 */
export function useAgentSandboxFilesFlag() {
	const posthog = usePostHog();
	return computed(() => posthog.isFeatureEnabled(AGENT_SANDBOX_FILES_FLAG));
}
