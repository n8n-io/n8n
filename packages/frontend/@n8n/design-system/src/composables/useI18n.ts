import { t } from '../locale';
import { type N8nLocaleTranslateFnOptions } from '../types/i18n';

export function useI18n() {
	return {
		t: (path: string, options?: N8nLocaleTranslateFnOptions, count?: number) =>
			t(path, options, count),
	};
}
