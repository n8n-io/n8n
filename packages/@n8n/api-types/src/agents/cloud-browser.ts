/** Why the cloud browser session of a thread closed without the agent asking for it. */
export type CloudBrowserSessionClosedReason = 'idleTimeout' | 'connectionLost';

/**
 * What the person who owns a thread's cloud browser session can see of it. The link lets
 * anyone who has it control the browser, so it is only returned, never logged or stored.
 */
export type CloudBrowserLiveView =
	| { status: 'live'; liveViewUrl: string }
	/** The session opens, closes or changed: ask again. */
	| { status: 'starting' }
	| { status: 'no-session' }
	| { status: 'closed'; reason: CloudBrowserSessionClosedReason };
