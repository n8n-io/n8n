import { computed, type ComputedRef } from 'vue';

import { useCanExecuteAnyAgent } from './useAgentPermissions';
import { useAgentsN8nChatFlag } from './useAgentsN8nChatFlag';

export function useAgentsN8nChatAvailable(): ComputedRef<boolean> {
	const isAgentsN8nChatFlag = useAgentsN8nChatFlag();
	const canExecuteAnyAgent = useCanExecuteAnyAgent();
	return computed(() => isAgentsN8nChatFlag.value && canExecuteAnyAgent.value);
}
