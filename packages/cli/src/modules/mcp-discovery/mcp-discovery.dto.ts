// Experiment cleanup (123_surface_mcp_to_claude_trial_users, 175_surface_mcp_to_trial_users_v2)
import { Z } from '@n8n/api-types';
import { z } from 'zod';
// EOF Experiment cleanup

// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
export class McpDiscoveryVisitRequestDto extends Z.class({
	pickedClaude: z.boolean().optional(),
	isTrial: z.boolean().optional(),
}) {}
// EOF Experiment cleanup

// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
export class McpDiscoveryVisitV2RequestDto extends Z.class({
	isTrial: z.boolean().optional(),
}) {}
// EOF Experiment cleanup
