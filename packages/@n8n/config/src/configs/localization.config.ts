import { Config, Env } from '../decorators';

@Config
export class LocalizationConfig {
	/** Language of the editor for all users, as a language code such as `en` or `de`. */
	@Env('N8N_DEFAULT_LOCALE')
	defaultLocale: string = 'en';
}
