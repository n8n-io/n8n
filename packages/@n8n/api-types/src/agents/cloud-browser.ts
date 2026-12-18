import { z } from 'zod';

/** Why the cloud browser session of a thread closed without the agent asking for it. */
export type CloudBrowserSessionClosedReason =
	| 'idleTimeout'
	| 'connectionLost'
	| 'userControlTimeout';

/**
 * What the person who owns a thread's cloud browser session can see of it. The link lets
 * anyone who has it control the browser, so it is only returned, never logged or stored.
 */
export type CloudBrowserLiveView =
	| {
			status: 'live';
			liveViewUrl: string;
			userInControl: boolean;
			/**
			 * The session and the window that the link shows. The link of a window changes on
			 * each request, so a client keeps the link it shows while these stay the same.
			 */
			sessionId: string;
			windowId: string;
			/** The login profile that keeps the sign-ins of the session. Absent when it has none. */
			loginProfile?: {
				/** The registrable domain of the login, for example "github.com". */
				domain: string;
				/** ISO date when the user saved the login that the session uses. */
				savedAt?: string;
				/** The user chose to save the login. It is saved when the session ends. */
				willBeSavedOnSessionEnd?: boolean;
			};
	  }
	/** The session opens, closes or changed: ask again. */
	| { status: 'starting' }
	| { status: 'no-session' }
	| { status: 'closed'; reason: CloudBrowserSessionClosedReason };

/** The answer when the user gives the browser of a background job back to the agent. */
export interface CloudBrowserReturnControlResponse {
	userInControl: false;
	/** The user asked to save their login, and it is saved when the session ends. */
	loginWillBeSaved: boolean;
}

/** The login that the user can save when they give the browser back, or nothing. */
export interface CloudBrowserLoginToSave {
	/** The registrable domain of the login. Absent when the user cannot save a login now. */
	domain?: string;
	/** ISO date of the user's saved login for the site, which a save replaces. */
	replacesSavedLoginFrom?: string;
}

/**
 * The extra fields of an approval card that asks before a cloud browser tool uses a hostname.
 * `kind` names the card, so a second kind of card can join this as a union later.
 */
export const cloudBrowserApprovalSchema = z.object({
	kind: z.literal('cloud-browser-hostname'),
	hostname: z.string(),
});

export type CloudBrowserApproval = z.infer<typeof cloudBrowserApprovalSchema>;
