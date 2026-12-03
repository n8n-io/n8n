import type { PolicyAction } from '@n8n/api-types';
import type { BaseTextKey } from '@n8n/i18n';

import { ACCESS_LABEL_KEY } from './accessDisplay';

/** One access that an admin can pick for a type, as a menu shows it. */
export type AccessOption = {
	access: PolicyAction;
	label: BaseTextKey;
	/** One line under the label that tells what the access does. */
	description?: BaseTextKey;
};

export const RESTRICTED_BY_DEFAULT_KEY: BaseTextKey =
	'typeAvailabilityPolicies.access.restrictedByDefault';

export const INSTANCE_ACCESS_OPTIONS: readonly AccessOption[] = [
	{
		access: 'allow',
		label: ACCESS_LABEL_KEY.allow,
		description: 'typeAvailabilityPolicies.access.description.allow',
	},
	{
		access: 'delegate',
		label: ACCESS_LABEL_KEY.delegate,
		description: 'typeAvailabilityPolicies.access.description.delegate',
	},
	{
		access: 'deny',
		label: ACCESS_LABEL_KEY.deny,
		description: 'typeAvailabilityPolicies.access.description.deny',
	},
];

export const PROJECT_ACCESS_OPTIONS: readonly AccessOption[] = [
	{ access: 'allow', label: ACCESS_LABEL_KEY.allow },
	{ access: 'deny', label: ACCESS_LABEL_KEY.deny },
];

/** For a type that the instance leaves to projects: it is restricted until the project allows it. */
export const OPT_IN_ACCESS_OPTIONS: readonly AccessOption[] = [
	{ access: 'allow', label: ACCESS_LABEL_KEY.allow },
	{ access: 'deny', label: RESTRICTED_BY_DEFAULT_KEY },
];

/** The label of an access in the options of a row, so a row and its menu name it the same way. */
export function accessLabelKey(
	options: readonly AccessOption[],
	access: PolicyAction,
): BaseTextKey {
	return options.find((option) => option.access === access)?.label ?? ACCESS_LABEL_KEY[access];
}
