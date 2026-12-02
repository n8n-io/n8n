import type { AppTemplateSummary } from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';

export function useAppTemplateLabels() {
	const i18n = useI18n();

	/** For example "Includes 1 data table and 2 workflows". */
	function includesLabel({ includes }: Pick<AppTemplateSummary, 'includes'>) {
		return i18n.baseText('apps.templates.includes', {
			interpolate: {
				dataTables: i18n.baseText('apps.templates.includes.dataTables', {
					interpolate: { count: includes.dataTables },
					adjustToNumber: includes.dataTables,
				}),
				workflows: i18n.baseText('apps.templates.includes.workflows', {
					interpolate: { count: includes.workflows },
					adjustToNumber: includes.workflows,
				}),
			},
		});
	}

	return { includesLabel };
}
