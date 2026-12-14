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
	createdAt: string;
	/** Null when n8n created the account, or when its creator was deleted. */
	createdBy: ServiceAccountCreator | null;
};

export type ServiceAccountListResponse = {
	items: ServiceAccountResponse[];
	count: number;
};
