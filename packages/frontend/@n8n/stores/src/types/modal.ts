/**
 * The state a modal starts in and accumulates at runtime.
 *
 * Structurally identical to `ModalState` in `@n8n/frontend-module-sdk`. It is
 * declared here because this package does not depend on the SDK. The shell uses
 * the two declarations against each other, so a difference fails its typecheck.
 */
export type ModalState = {
	open: boolean;
	mode?: string | null;
	data?: Record<string, unknown>;
	activeId?: string | null;
	curlCommand?: string;
	httpNodeParameters?: string;
};
