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
		name: 'N8nCombobox2',
		templateNames: ['N8nCombobox2', 'n8n-combobox2', 'n8n-combobox-2'],
		replacement: 'N8nCombobox',
	},
	{
		name: 'N8nCombobox2Item',
		templateNames: ['N8nCombobox2Item', 'n8n-combobox2-item', 'n8n-combobox-2-item'],
		replacement: 'N8nComboboxItem',
	},
	{
		name: 'N8nSwitch2',
		templateNames: ['N8nSwitch2', 'n8n-switch2', 'n8n-switch-2'],
		replacement: 'N8nSwitch',
	},
] as const satisfies readonly RemovedComponentBan[];
