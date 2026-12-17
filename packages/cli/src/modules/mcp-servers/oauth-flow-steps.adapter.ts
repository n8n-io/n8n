import { EventService } from '@n8n/backend-services';
import { OAuthFlowStepsPort, type OAuthFlowStepSignal } from '@n8n/backend-module-mcp-servers';
import { Service } from '@n8n/di';

import type { OAuthFlowStepEvent } from '@/modules/oauth-server/oauth-server.events';

/** Hands the OAuth flow steps of the shared OAuth server to the custom MCP servers module. */
@Service()
export class OAuthFlowStepsAdapter extends OAuthFlowStepsPort {
	constructor(private readonly events: EventService) {
		super();
	}

	subscribe(listener: (signal: OAuthFlowStepSignal) => void): () => void {
		const handler = (event: OAuthFlowStepEvent) => listener(event);
		this.events.on('oauth-flow-step', handler);
		return () => {
			this.events.off('oauth-flow-step', handler);
		};
	}
}
