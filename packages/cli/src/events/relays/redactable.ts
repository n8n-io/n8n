import { isPerson, isServiceAccount, User } from '@n8n/db';
import { Redactable as mapToRedactable } from '@n8n/decorators';

import { toUserLike } from '@/utils/to-user-like';

type FieldName = NonNullable<Parameters<typeof mapToRedactable>[0]>;

/** A copy of the event with the account as a `UserLike`, or the event itself. */
function withUserLike(arg: unknown, fieldName: FieldName): unknown {
	if (typeof arg !== 'object' || arg === null) return arg;

	const account: unknown = (arg as Record<string, unknown>)[fieldName];
	if (!(account instanceof User)) return arg;
	// An account of unknown kind keeps the payload it has today.
	if (!isPerson(account) && !isServiceAccount(account)) return arg;

	return { ...arg, [fieldName]: toUserLike(account) };
}

/**
 * `Redactable` of `@n8n/decorators`, for events that carry an entity. That package
 * cannot tell a person from a service account, so the entity becomes a `UserLike` first.
 */
export const Redactable =
	(fieldName: FieldName = 'user'): MethodDecorator =>
	(target, propertyName, descriptor: PropertyDescriptor) => {
		mapToRedactable(fieldName)(target, propertyName, descriptor);
		const redact = descriptor.value as (...args: unknown[]) => unknown;

		descriptor.value = function (this: unknown, ...args: unknown[]) {
			return redact.apply(
				this,
				args.map((arg) => withUserLike(arg, fieldName)),
			);
		};

		return descriptor;
	};
