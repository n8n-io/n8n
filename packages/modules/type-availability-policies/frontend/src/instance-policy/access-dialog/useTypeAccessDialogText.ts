import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed } from 'vue';

import type { RestrictedTypeKind } from '../../type-availability-policies.constants';

const TITLE_KEY: Record<'instance' | 'project', Record<RestrictedTypeKind, BaseTextKey>> = {
	instance: {
		node: 'typeAvailabilityPolicies.nodeDialog.title',
		credential: 'typeAvailabilityPolicies.credentialDialog.title',
	},
	project: {
		node: 'typeAvailabilityPolicies.projectPolicy.nodeDialog.title',
		credential: 'typeAvailabilityPolicies.projectPolicy.credentialDialog.title',
	},
};

/**
 * The title of an access dialog, and the note that names the project whose policy it changes.
 * Without a project, the dialog changes the instance policy and has no note.
 */
export function useTypeAccessDialogText(
	kind: RestrictedTypeKind,
	typeName: () => string,
	projectName: () => string | undefined,
) {
	const i18n = useI18n();

	const title = computed(() => {
		const project = projectName();
		return project === undefined
			? i18n.baseText(TITLE_KEY.instance[kind], { interpolate: { name: typeName() } })
			: i18n.baseText(TITLE_KEY.project[kind], { interpolate: { name: typeName(), project } });
	});

	const projectNote = computed(() => {
		const project = projectName();
		return project === undefined
			? undefined
			: i18n.baseText('typeAvailabilityPolicies.projectPolicy.accessDialog.description', {
					interpolate: { project },
				});
	});

	return { title, projectNote };
}
