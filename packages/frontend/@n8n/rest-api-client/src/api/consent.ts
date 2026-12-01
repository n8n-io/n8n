import type { ConsentScopeDetails, ConsentUiHints } from '@n8n/api-types';

import type { IRestApiContext } from '../types';
import { makeRestApiRequest } from '../utils';

export interface ConsentDetailsPicker {
	clientName: string;
	clientId: string;
	redirectUri?: string;
	resourceName?: string;
	/**
	 * Scopes the user can grant (already capped by what the client requested).
	 * Empty = full user delegation (no picker shown).
	 */
	scopes: string[];
	/** Scopes this user granted to this client last time, used to preselect the picker. */
	previousScopes?: string[];
	/** Tool names each scope unlocks, shown per scope group in the picker. */
	scopeTools?: Record<string, string[]>;
	/** Details shown next to some scopes, such as the daily spend limit of `aiGateway:token`. */
	scopeDetails?: Record<string, ConsentScopeDetails>;
	/** Presentation hints from the resource (icon, consent noun) for first-party clients. */
	uiHints?: ConsentUiHints;
	/** True only for first-party clients (e.g. form triggers) that skip the trust gate. */
	isFirstParty?: boolean;
}

export type ConsentDetails =
	| {
			/**
			 * A prior consent already covers this request — e.g. the visitor only
			 * authenticated as part of reaching this page. There is nothing left to
			 * show a picker for.
			 */
			autoApproved: true;
			redirectUrl: string;
			/** Presentation hints from the resource, used for the header icon while redirecting. */
			uiHints?: ConsentUiHints;
	  }
	| ({ autoApproved?: false } & ConsentDetailsPicker);

export interface ConsentApprovalResponse {
	status: string;
	redirectUrl: string;
}

/**
 * `flow` is the id the /authorize redirect put in this page's URL. It names the
 * pending authorization request, so the screen reads and decides the one
 * request it was opened for, even when the browser holds several.
 */
export async function getConsentDetails(
	context: IRestApiContext,
	flow: string,
): Promise<ConsentDetails> {
	return await makeRestApiRequest(context, 'GET', '/consent/details', { flow });
}

export async function approveConsent(
	context: IRestApiContext,
	flow: string,
	approved: boolean,
	scopes?: string[],
): Promise<ConsentApprovalResponse> {
	return await makeRestApiRequest(context, 'POST', '/consent/approve', { flow, approved, scopes });
}
