import type { McpServerOAuthOutcome, McpServerOAuthStep } from '@n8n/api-types';

/** One step of an OAuth flow of the shared OAuth server, for any protected resource. */
export interface OAuthFlowStepSignal {
	step: McpServerOAuthStep;
	outcome: McpServerOAuthOutcome;
	resourceUrl?: string;
	surface?: string;
}

/**
 * The steps of the shared OAuth server. It serves every protected resource of the instance,
 * so the module keeps only the steps of its own servers.
 */
export abstract class OAuthFlowStepsPort {
	/** Returns a function that ends the subscription. */
	abstract subscribe(listener: (signal: OAuthFlowStepSignal) => void): () => void;
}
