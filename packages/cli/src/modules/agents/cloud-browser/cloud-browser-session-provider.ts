import type { AiGatewayRequestAttribution } from '@/services/ai-gateway.service';

/**
 * Who the requests of a session are for. The AI gateway bills and attributes them by this.
 */
export type CloudBrowserRequestAttribution = AiGatewayRequestAttribution;

/**
 * How the cloud browser handles approval before it acts on a site: "require_approval" asks
 * the user unless they approved the site before, "always_allow" skips approval, "blocked"
 * refuses all sites.
 */
export type CloudBrowserSiteApprovalPolicy = 'require_approval' | 'always_allow' | 'blocked';

/**
 * How the cloud browser handles credential creation: "require_approval" asks the user for each
 * credential, "blocked" refuses all. There is no "always allow": the card is the only place
 * where the user sees the values of a new credential that are not secret.
 */
export type CloudBrowserCredentialPolicy = 'require_approval' | 'blocked';

/**
 * The credentials that a run of the cloud browser can create. The agent that started the run
 * gives them, so the browser agent cannot create others, or create them in another project.
 */
export interface CloudBrowserAllowedCredentials {
	/** The project that each credential is created in. */
	projectId: string;
	/** How the approval card names the project, such as `your personal project`. */
	projectLabel: string;
	credentials: Array<{
		type: string;
		name: string;
		secretFields: string[];
	}>;
}

/** The user, the agent and the thread that a session is for. The thread owns the session. */
export interface CloudBrowserSessionScope {
	userId: string;
	agentId: string;
	threadId: string;
	attribution: CloudBrowserRequestAttribution;
}

/** The user whose saved logins a call reads or deletes. These calls are not part of a run. */
export type CloudBrowserUserScope = Pick<CloudBrowserSessionScope, 'userId'>;

/** Where a session runs. A login is saved with it, and a session that uses the login must run there too. */
export interface CloudBrowserSessionLocation {
	/** The provider's id of the region, for example "eu-central-1". */
	regionId: string;
	/** Browse through a residential proxy in this country, for example "DE". */
	proxyCountry?: string;
	/** A city in `proxyCountry`. */
	proxyCity?: string;
}

/** A new session runs where it is asked to. Without a region, the provider picks one. */
export interface CloudBrowserSessionOptions extends Partial<CloudBrowserSessionLocation> {
	/** The login profile that keeps the sign-ins of the session. */
	loginProfileId?: string;
}

/**
 * A browser profile that keeps the cookies and site storage of a session. When the user signs
 * in to a site and saves the login, the profile is kept for that site. Otherwise it is deleted
 * when the session ends.
 */
export interface CloudBrowserLoginProfile {
	id: string;
	/** The registrable domain it is for, for example "linkedin.com". */
	domain: string;
	/** When the user saved it. Absent while it is not saved. */
	savedAt?: Date;
	/** Where it was saved. A session that uses it must open there. Set together with `savedAt`. */
	savedLocation?: CloudBrowserSessionLocation;
}

export interface CloudBrowserSession {
	id: string;
	/** The provider's id of the region the browser runs in, for example "eu-central-1". */
	regionId: string;
	/**
	 * The country of the region, as a two-letter code such as "DE". Sites see the browser
	 * there unless it uses a proxy. Absent when unknown.
	 */
	regionCountry?: string;
	/** The country of the residential proxy that the browser uses, when it uses one. */
	proxyCountry?: string;
	/** The city of the residential proxy, when the session asked for one. */
	proxyCity?: string;
}

/**
 * Where cloud browser sessions come from. The session manager never knows how a
 * session was created or paid for.
 */
export interface CloudBrowserSessionProvider {
	/** Whether the provider can open a session now. It can change while the instance runs. */
	isAvailable(): boolean;

	createSession(
		scope: CloudBrowserSessionScope,
		options?: CloudBrowserSessionOptions,
	): Promise<{
		session: CloudBrowserSession;
		/** The CDP endpoint of the browser. It carries a signing key, so it must never be logged or stored. */
		connectUrl: string;
	}>;

	releaseSession(scope: CloudBrowserSessionScope, sessionId: string): Promise<void>;

	/**
	 * A link that shows the browser of the session live and lets the viewer control it.
	 * Anyone with the link can do that, so it must never be logged or stored.
	 * With `targetId`, the link shows that window of the browser, when the provider knows it.
	 */
	getLiveViewUrl(
		scope: CloudBrowserSessionScope,
		sessionId: string,
		targetId?: string,
	): Promise<string>;

	/**
	 * Creates an empty login profile for a new session, so the sign-ins made in the session
	 * can be saved later. Returns its id.
	 */
	createLoginProfile(scope: CloudBrowserSessionScope): Promise<string>;

	/** Saves a login profile for `domain`. `location` is where its session ran. */
	saveLoginProfile(
		scope: CloudBrowserSessionScope,
		loginProfile: { id: string; domain: string; location: CloudBrowserSessionLocation },
	): Promise<void>;

	/** Deletes a login profile, saved or not. */
	deleteLoginProfile(scope: CloudBrowserUserScope, id: string): Promise<void>;

	/** The user's saved login profiles for `domain`, most recently used first. */
	listSavedLoginProfiles(
		scope: CloudBrowserUserScope,
		domain: string,
	): Promise<CloudBrowserLoginProfile[]>;
}
