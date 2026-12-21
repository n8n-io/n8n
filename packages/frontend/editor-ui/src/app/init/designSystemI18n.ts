import { locale as designSystemLocale } from '@n8n/design-system';
import type { N8nLocaleTranslateFn, N8nLocaleTranslateFnOptions } from '@n8n/design-system';
import { i18nInstance, i18nVersion } from '@n8n/i18n';
import { isRecord } from '@n8n/utils/is-record';

/** The prefix of the design-system keys in the editor catalog, for example in `ui.json`. */
export const DESIGN_SYSTEM_KEY_PREFIX = 'designSystem.';

const FALLBACK_LOCALE = 'en';

function hasMessage(key: string) {
	const { te, locale } = i18nInstance.global;
	return te(key, locale.value) || te(key, FALLBACK_LOCALE);
}

function translate(key: string, options: N8nLocaleTranslateFnOptions | undefined, count?: number) {
	const { t } = i18nInstance.global;

	if (Array.isArray(options)) {
		return count === undefined ? t(key, options) : t(key, options, count);
	}

	const named = options ?? {};
	return count === undefined ? t(key, named) : t(key, named, count);
}

/**
 * Translates a design-system text with the editor catalog.
 *
 * 1. `designSystem.<path>` in the catalog of the user's language, then in the English catalog.
 *    Operators add these keys to `ui.json`.
 * 2. For a key that the design system does not have, the key of the editor catalog. Editor
 *    validators of `N8nFormInput` return editor keys with `{ interpolate }` options.
 * 3. Else `path`, so that the design system shows its English text.
 */
export const translateDesignSystemText: N8nLocaleTranslateFn = (path, options, count) => {
	// Read the version so that computed texts update when the language or the messages change.
	// eslint-disable-next-line @typescript-eslint/no-unused-expressions
	i18nVersion.value;

	const designSystemKey = `${DESIGN_SYSTEM_KEY_PREFIX}${path}`;
	if (hasMessage(designSystemKey)) {
		return translate(designSystemKey, options, count);
	}

	if (!designSystemLocale.hasText(path) && hasMessage(path)) {
		const interpolate =
			isRecord(options) && isRecord(options.interpolate) ? options.interpolate : options;
		return translate(path, interpolate, count);
	}

	return path;
};
