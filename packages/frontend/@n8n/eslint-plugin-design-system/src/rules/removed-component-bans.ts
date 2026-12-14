/**
 * Design-system components and aliases that were removed.
 * Every script and template usage is reported so removed names do not come back.
 */
export type RemovedComponentBan = {
	/** Removed component or alias name. */
	name: string;
	/** Template tag names that match this component. */
	templateNames: readonly string[];
	/** Replacement design-system component name. */
	replacement: string;
};

export const removedComponentBans = [
	{
		name: 'N8nSwitch2',
		templateNames: ['N8nSwitch2', 'n8n-switch2', 'n8n-switch-2'],
		replacement: 'N8nSwitch',
	},
] as const satisfies readonly RemovedComponentBan[];
