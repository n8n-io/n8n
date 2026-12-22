// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
import { declareCapability } from '../declareCapability';

/** Start with the client picker unselected for the trial treatment. */
export const mcpTrial = declareCapability<{ isActive(): boolean }>('mcp-trial');
// EOF Experiment cleanup
