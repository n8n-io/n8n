export type N8nLocaleTranslateFnOptions = string[] | Record<string, unknown>;

/**
 * Translates a design-system text. `count` selects the plural form of a message with `|` forms.
 * Return `path` when there is no translation, so that the design system shows its English text.
 */
export type N8nLocaleTranslateFn = (
	path: string,
	options?: N8nLocaleTranslateFnOptions,
	count?: number,
) => string;

/** Each message is a text template with `{name}` or `{0}` placeholders and optional `|` plural forms. */
export type N8nLocale = Record<string, string>;
