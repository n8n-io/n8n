import type { Plugin } from 'vue';

import * as directives from './directives';
import { i18n as setI18nHandler } from './locale';
import type { N8nLocaleTranslateFn } from './types/i18n';

/** Options of the design-system plugin. */
export interface N8nPluginOptions {
	/**
	 * Translates the design-system texts. The design system shows its English text when the
	 * handler returns the path unchanged.
	 */
	translateText?: N8nLocaleTranslateFn;
}

export const N8nPlugin: Plugin<[N8nPluginOptions?]> = {
	install: (app, options) => {
		for (const [name, directive] of Object.entries(directives)) {
			app.directive(name, directive);
		}

		if (options?.translateText) {
			setI18nHandler(options.translateText);
		}
	},
};
