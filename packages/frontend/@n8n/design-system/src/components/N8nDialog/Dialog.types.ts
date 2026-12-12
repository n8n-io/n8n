/** Width presets of the dialog, from narrow to wide, then the content-based and full-size presets. */
export const DIALOG_SIZES = [
	'small',
	'medium',
	'large',
	'xlarge',
	'2xlarge',
	'3xlarge',
	'4xlarge',
	'fit',
	'full',
	'cover',
] as const;

/** Width preset of the dialog. */
export type DialogSize = (typeof DIALOG_SIZES)[number];
