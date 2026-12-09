import { DEFAULT_INSTANCE_AI_PERMISSIONS, instanceAiPermissionModeSchema } from '@n8n/api-types';
import type { InstanceAiPermissions } from '@n8n/api-types';

export interface EnvironmentPermissions {
	permissions: Partial<InstanceAiPermissions>;
	/** Pairs that name no approval setting, no valid mode, or an action listed before. They have no effect. */
	invalidEntries: string[];
}

function isPermissionKey(key: string): key is keyof InstanceAiPermissions {
	return Object.hasOwn(DEFAULT_INSTANCE_AI_PERMISSIONS, key);
}

/** The approval settings that a partial permission map sets. */
export function permissionKeys(
	permissions: Partial<InstanceAiPermissions>,
): Array<keyof InstanceAiPermissions> {
	// Stryker disable next-line MethodExpression: the keys are already permission keys, the filter narrows the type.
	return Object.keys(permissions).filter(isPermissionKey);
}

/**
 * Parses `N8N_INSTANCE_AI_PERMISSIONS`, a comma-separated list of `action=mode` pairs.
 * A blocked `runWorkflow` also blocks `executeNode` unless the list sets it, so blocking
 * workflow runs from the env var also blocks running single nodes.
 */
export function parseEnvironmentPermissions(raw: string): EnvironmentPermissions {
	const permissions: Partial<InstanceAiPermissions> = {};
	const invalidEntries: string[] = [];
	for (const entry of raw.split(',')) {
		const pair = entry.trim();
		if (!pair) continue;
		// Stryker disable next-line StringLiteral: split always returns a first part, the default only satisfies the type.
		const [key = '', mode, ...rest] = pair.split('=').map((part) => part.trim());
		const parsedMode = instanceAiPermissionModeSchema.safeParse(mode);
		if (
			rest.length > 0 ||
			!isPermissionKey(key) ||
			// A repeated action keeps its first mode, so the result does not depend on a silent override.
			permissions[key] !== undefined ||
			!parsedMode.success ||
			// The preference tool has no approval step, so it supports only always_allow and blocked.
			(key === 'createPreference' && parsedMode.data === 'require_approval')
		) {
			invalidEntries.push(pair);
			continue;
		}
		permissions[key] = parsedMode.data;
	}
	if (permissions.runWorkflow === 'blocked' && permissions.executeNode === undefined) {
		permissions.executeNode = 'blocked';
	}
	return { permissions, invalidEntries };
}
