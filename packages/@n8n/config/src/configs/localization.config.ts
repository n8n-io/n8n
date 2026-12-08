import { Config, Env } from '../decorators';

@Config
export class LocalizationConfig {
	/**
	 * Language of the editor for all users. Set to `en` or to the name of a language folder in
	 * `N8N_LOCALES_DIR`, for example `de`. With a locales folder, n8n shows English when the
	 * language isn't available.
	 */
	@Env('N8N_DEFAULT_LOCALE')
	defaultLocale: string = 'en';

	/**
	 * Path to a folder with your translations of the editor. Each folder directly inside it is one
	 * language, named with a language tag such as `de` or `pt-BR`, and can hold a `ui.json` file
	 * with the translated text. Takes effect only when `N8N_CANVAS_ONLY` is `true`, and n8n reads
	 * the folder at startup.
	 */
	@Env('N8N_LOCALES_DIR')
	localesDir: string = '';
}
