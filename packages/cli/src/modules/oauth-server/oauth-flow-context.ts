import { AsyncLocalStorage } from 'node:async_hooks';

// The controller and SDK can reject a request before the provider records its outcome.
export const oauthFlowContext = new AsyncLocalStorage<{
	reported: boolean;
	// The SDK checks PKCE after the code lookup. Null means the grant used the default.
	approvedResource?: string | null;
}>();
