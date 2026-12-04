import type { DropdownMenuItemProps } from '../N8nDropdownMenu/DropdownMenu.types';

export interface AiModelSelectorMenuItemData {
	badgeLabel?: string;
	/** Right-aligned action pill on the item (e.g. an n8n credits balance). */
	actionPill?: { text: string; type?: 'default' | 'danger' | 'info' };
	description?: string;
	descriptionTooltipTeleported?: boolean;
	/** Secondary line rendered under the item label (e.g. a routing preset's summary). */
	subtitle?: string;
	fullName?: string;
	parts?: string[];
	/** Credential type shown as a leading `CredentialIcon` on the item and, when selected, the trigger. */
	credentialType?: string;
	/** Icon name shown instead of the credential icon (e.g. for "Configure credentials" actions). */
	leadingIcon?: string;
	/** Whether the item label represents content that is being resolved. */
	loading?: boolean;
	/** Trailing "✓ <label>" marker, e.g. for the provider currently in use. */
	connectedLabel?: string;
	/** A policy blocks this item; the label is the scope line rendered under the item label. */
	restrictedLabel?: string;
}

export type AiModelSelectorMenuItem<
	TData extends AiModelSelectorMenuItemData = AiModelSelectorMenuItemData,
> = DropdownMenuItemProps<string, TData>;
