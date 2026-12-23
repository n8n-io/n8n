/** The user who created a service account. */
export type ServiceAccountCreator = {
	id: string;
	firstName: string | null;
	lastName: string | null;
	email: string | null;
};

/** A service account as the management API returns it. */
export type ServiceAccountResponse = {
	id: string;
	name: string;
	description: string | null;
	/** Slug of the global role. */
	role: string;
	/** ID of the client of the account at the OAuth server of n8n. It is not the account ID. */
	clientId: string | null;
	/** A disabled account cannot act. An admin can enable it again. */
	disabled: boolean;
	/** The last login with any credential of the account. Null when it never logged in. */
	lastUsedAt: string | null;
	/** The team projects that the account is a member of, sorted by name. Not its personal project. */
	projects: Array<{ id: string; name: string }>;
	createdAt: string;
	/** Null when n8n created the account, or when its creator was deleted. */
	createdBy: ServiceAccountCreator | null;
};

export type ServiceAccountListResponse = {
	items: ServiceAccountResponse[];
	count: number;
};

/**
 * A credential with which a service account logs in at the OAuth server of n8n.
 * No read returns the secret: n8n shows it one time, at the creation.
 */
export type ServiceAccountCredentialResponse = {
	id: string;
	name: string;
	type: 'client_secret';
	/** `expired` and `revoked` credentials cannot log in. */
	status: 'active' | 'expired' | 'revoked';
	createdAt: string;
	/** Null when n8n created the credential, or when its creator was deleted. */
	createdBy: ServiceAccountCreator | null;
	/** Null when the credential was never used. */
	lastUsedAt: string | null;
	/** Null when the credential does not expire. */
	expiresAt: string | null;
	revokedAt: string | null;
	revokedBy: ServiceAccountCreator | null;
};

/** The response of the creation: the only time n8n shows the secret. */
export type ServiceAccountCredentialCreatedResponse = {
	credential: ServiceAccountCredentialResponse;
	/** The client ID to send together with the secret. */
	clientId: string;
	clientSecret: string;
};
