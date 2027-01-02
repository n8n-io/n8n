declare global {
	interface Window {
		rudderanalytics: RudderStack;
	}
}

export interface IUserNodesPanelSession {
	pushRef: string;
	data: IUserNodesPanelSessionData;
}

interface IUserNodesPanelSessionData {
	nodeFilter: string;
	resultsNodes: string[];
	filterMode: string;
}

/**
 * Simplified version of the RudderStack JavaScript SDK v3 API, together with the
 * buffering stub we install on `window.rudderanalytics` before the SDK loads:
 * https://www.npmjs.com/package/@rudderstack/analytics-js
 */
export interface RudderStack extends Array<unknown> {
	[key: string]: unknown;

	methods: string[];

	factory: (method: string) => (...args: unknown[]) => RudderStack;

	loadJS(): void;

	/**
	 * Native methods
	 */

	load(writeKey: string, dataPlaneUrl: string, options?: object): void;

	ready(): void;

	page(category?: string, name?: string, properties?: object, options?: object): void;

	track(event: string, properties?: object, options?: object): void;

	identify(id?: string, traits?: object, options?: object): void;

	alias(to: string, from?: string, options?: object): void;

	group(group: string, traits?: object, options?: object): void;

	getAnonymousId(): string | undefined;

	setAnonymousId(id?: string): void;

	reset(resetAnonymousId?: boolean): void;
}

export {};
