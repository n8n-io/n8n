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
	/** `userInControl`: the user has control of the browser, so the agent cannot use it. */
	| { status: 'live'; liveViewUrl: string; userInControl: boolean }
	/** The session opens, closes or changed: ask again. */
	| { status: 'starting' }
	| { status: 'no-session' }
	| { status: 'closed'; reason: CloudBrowserSessionClosedReason };

/** The fields of an approval card that asks before a cloud browser tool uses a hostname. */
export const cloudBrowserHostnameApprovalSchema = z.object({
	kind: z.literal('cloud-browser-hostname'),
	hostname: z.string(),
});

/** The extra fields of a cloud browser approval card, one member for each `kind`. */
export const cloudBrowserApprovalSchema = z.discriminatedUnion('kind', [
	cloudBrowserHostnameApprovalSchema,
]);

export type CloudBrowserApproval = z.infer<typeof cloudBrowserApprovalSchema>;
