import type { IconName } from '@n8n/design-system';

export type AgentTriggerListItemAlert = {
	level: 'error' | 'warning';
	reasons: string[];
	/** Defaults to 'triangle-alert' */
	icon?: IconName;
};

export type AgentTriggerListItemProps = {
	icon: IconName;
	title?: string;
	source?: string;
	/** The element for the main part of the row. Use 'div' when the row has its own controls inside */
	as?: 'button' | 'a' | 'div';
	alert?: AgentTriggerListItemAlert;
	/** Only applies when `as` is 'button' */
	disabled?: boolean;
};
