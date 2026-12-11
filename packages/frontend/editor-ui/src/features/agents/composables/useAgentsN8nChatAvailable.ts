import { computed, type ComputedRef } from 'vue';

import { useCanExecuteAnyAgent } from './useAgentPermissions';
import { useAgentsN8nChatFlag } from './useAgentsN8nChatFlag';
import { useAgentsInChat } from './useAgentsN8nChatVariantC';

/**
 * True when the n8n Chat flag is on and this user can execute an agent.
 * Variant C stays on here: its entry still reads "New chat".
 */
export function useAgentsN8nChatEntry(): ComputedRef<boolean> {
	const isAgentsN8nChatFlag = useAgentsN8nChatFlag();
	const canExecuteAnyAgent = useCanExecuteAnyAgent();
	return computed(() => isAgentsN8nChatFlag.value && canExecuteAnyAgent.value);
}

/**
 * True when this user can see agent threads inside Chat.
 * Variant C keeps those threads on their own page.
 */
export function useAgentsN8nChatAvailable(): ComputedRef<boolean> {
	const agentsInChat = useAgentsInChat();
	const canExecuteAnyAgent = useCanExecuteAnyAgent();
	return computed(() => agentsInChat.value && canExecuteAnyAgent.value);
}
