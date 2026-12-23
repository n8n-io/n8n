import type { N8nLocale, N8nLocaleTranslateFn, N8nLocaleTranslateFnOptions } from '../types';
import createFormatTemplate from './format';
import defaultLang from '../locale/lang/en';

// import { ElementLocale } from 'element-plus';
// import ElementLang from 'element-plus/lib/locale/lang/en';
//
// ElementLocale.use(ElementLang);

const format = createFormatTemplate();
let lang = defaultLang;

let i18nHandler: N8nLocaleTranslateFn;

/**
 * Selects the plural form of `message` for `count`, with the default rule of vue-i18n.
 * Two forms: `singular | plural`. Three forms: `zero | one | many`.
 */
function selectPluralForm(message: string, count: number) {
	const forms = message.split('|').map((form) => form.trim());
	if (forms.length === 1) return message;

	const choice = Math.abs(count);
	const index =
		forms.length === 2 ? (choice === 1 ? 0 : 1) : choice === 0 ? 0 : Math.min(choice, 2);

	return forms[Math.min(index, forms.length - 1)];
}

function addImplicitCount(
	options: N8nLocaleTranslateFnOptions | undefined,
	count: number,
): N8nLocaleTranslateFnOptions {
	// vue-i18n sets `{count}` and `{n}` for a plural message, unless the options set them.
	if (Array.isArray(options)) return options;
	return { count, n: count, ...options };
}

export const t = function (path: string, options?: N8nLocaleTranslateFnOptions, count?: number) {
	if (typeof i18nHandler === 'function') {
		const value = i18nHandler(path, options, count);

		if (value !== null && value !== undefined && value !== path) {
			return String(value);
		}
	}

	// only support flat keys
	const message = lang[path];
	if (message === undefined) {
		return '';
	}

	if (count === undefined) {
		return format(message, ...(options ? [options] : []));
	}

	return format(selectPluralForm(message, count), addImplicitCount(options, count));
};

/** Returns `true` when the design-system catalog has a text for `path`. */
export function hasText(path: string) {
	return lang[path] !== undefined;
}

/** Returns all the texts of the design-system catalog, by key. */
export function getTexts(): Readonly<N8nLocale> {
	return lang;
}

export async function use(l: string) {
	try {
		const ndsLang = (await import(`./lang/${l}.ts`)) as { default: N8nLocale };

		lang = ndsLang.default;

		// todo breaks select empty data
		// const elLang = require(`element-ui/lib/locale/lang/${l}`);;
		// ElementLocale.use(elLang);
	} catch (e) {}
}

export function i18n(fn: N8nLocaleTranslateFn) {
	i18nHandler = fn || i18nHandler;
}

export default { use, t, i18n, hasText, getTexts };
