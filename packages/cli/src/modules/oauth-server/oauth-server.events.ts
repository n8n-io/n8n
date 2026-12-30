export type OAuthFlowStep = 'register' | 'authorize' | 'consent' | 'token' | 'refresh';

export type OAuthFlowOutcome =
	| 'ok'
	| 'approved'
	| 'denied'
	| 'refused'
	| 'invalid_request'
	| 'invalid_target'
	| 'invalid_grant'
	| 'unavailable'
	| 'limit_reached'
	| 'error';

export interface OAuthFlowStepEvent {
	step: OAuthFlowStep;
	outcome: OAuthFlowOutcome;
	/** The resource the client named, or the resource of the grant once it is known. */
	resourceUrl?: string;
	/** The surface of the resolved protected resource, when the step resolved one. */
	surface?: string;
	/** Local lookup key for the issued access token. Never send this ID to telemetry. */
	tokenId?: string;
}

export interface OAuthServerEventMap {
	/**
	 * One step of an OAuth flow, for every protected resource. The OAuth server does not know
	 * the surfaces behind the resources, so each consumer keeps only the steps it owns.
	 */
	'oauth-flow-step': OAuthFlowStepEvent;
}

declare module '@n8n/backend-services' {
	interface EventMap extends OAuthServerEventMap {}
}
