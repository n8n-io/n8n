import { isRecord } from '@n8n/utils/is-record';

export interface IExecutionCallerUser {
	id: string;
	email: string | null;
	firstName: string | null;
	lastName: string | null;
}

export interface IExecutionCallerClient {
	id: string | null;
	name: string | null;
}

/** The authenticated person and client that started a workflow execution. */
export interface IExecutionCaller {
	user: IExecutionCallerUser;
	client?: IExecutionCallerClient;
}

function toNullableString(value: unknown): string | null {
	return typeof value === 'string' ? value : null;
}

/**
 * Copies only the declared scalar fields of an execution caller so user code
 * cannot mutate `runExecutionData.caller` or read unexpected properties.
 * Returns `undefined` when the value does not contain a caller with a user.
 */
export function cloneExecutionCaller(caller: unknown): IExecutionCaller | undefined {
	if (!isRecord(caller)) {
		return undefined;
	}

	const { user, client } = caller;
	if (!isRecord(user)) {
		return undefined;
	}

	return {
		user: {
			id: typeof user.id === 'string' ? user.id : '',
			email: toNullableString(user.email),
			firstName: toNullableString(user.firstName),
			lastName: toNullableString(user.lastName),
		},
		...(isRecord(client) && {
			client: {
				id: toNullableString(client.id),
				name: toNullableString(client.name),
			},
		}),
	};
}
