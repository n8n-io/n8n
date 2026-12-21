// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
export interface McpDiscoveryState {
	status: 'inactive' | 'unknown' | 'waiting' | 'excluded' | 'assigned';
	eligibleAt?: number;
	hasConnectedClaude?: boolean;
	hasUsedMcp?: boolean;
}
// EOF Experiment cleanup

// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
export type McpDiscoveryStateV2 =
	| { status: 'inactive' | 'unknown' | 'excluded' }
	| {
			status: 'assigned';
			eligibleAt: number;
			hasConnectedClient: boolean;
			canUsePrompt: boolean;
			hasUsedMcp: boolean;
	  };
// EOF Experiment cleanup
