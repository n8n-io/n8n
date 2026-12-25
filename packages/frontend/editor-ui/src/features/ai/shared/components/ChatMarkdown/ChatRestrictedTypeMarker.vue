<script setup lang="ts">
import { POLICY_VIOLATION_SUBJECT_TYPE } from '@n8n/api-types';
import {
	ContactAdminModal,
	RestrictedNodePopover,
	getViolationVerdict,
	type ContactAudience,
	type RestrictedTypeKind,
} from '@n8n/frontend-module-type-availability-policies';
import { getProject, type Project } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, shallowRef, useTemplateRef, watch } from 'vue';

import {
	parseRestrictedTypeHref,
	restrictedTypeId,
	type ChatRestrictedType,
} from './ChatMarkdown.utils';

const props = defineProps<{
	/** The text that the marker follows, usually "restricted". */
	label: string;
	/** The link that `decorateRestrictedTypeMentions` made. */
	href: string;
	restrictedTypes: readonly ChatRestrictedType[];
}>();

const rootStore = useRootStore();

const restrictedType = computed(() => {
	const id = parseRestrictedTypeHref(props.href);
	return props.restrictedTypes.find(({ violation }) => restrictedTypeId(violation) === id);
});
const kind = computed<RestrictedTypeKind>(() =>
	restrictedType.value?.violation.subjectType === POLICY_VIOLATION_SUBJECT_TYPE.credentialType
		? 'credential'
		: 'node',
);
const restriction = computed(() =>
	restrictedType.value ? getViolationVerdict(restrictedType.value.violation) : undefined,
);

// The contact for a project restriction is the admin of the project that the policy belongs to.
// The chat can name types of several projects, so each marker loads its own project. The
// policies store holds the project that the editor shows, and the marker must not replace it.
// Until the project loads, or if it fails, the copy names the instance admin.
const project = shallowRef<Project | null>(null);
watch(
	() => restrictedType.value?.violation.projectId,
	async (projectId) => {
		project.value = null;
		if (!projectId) return;
		const loaded = await getProject(rootStore.restApiContext, projectId).catch(() => null);
		if (projectId === restrictedType.value?.violation.projectId) project.value = loaded;
	},
	{ immediate: true },
);

const isContactAdminOpen = ref(false);
const contactAudience = ref<ContactAudience>('instance');

function openContactAdmin(audience: ContactAudience) {
	contactAudience.value = audience;
	isContactAdminOpen.value = true;
}

const markerRef = useTemplateRef<HTMLElement>('markerRef');
</script>

<template>
	<span
		>{{ label
		}}<template v-if="restrictedType"
			><span ref="markerRef" :class="$style.marker" data-test-id="chat-restricted-type-marker"
				><RestrictedNodePopover
					:node-type-name="restrictedType.name"
					:restriction="restriction"
					:kind="kind"
					:project-type="project?.type ?? null"
					marker-icon="circle-help"
					marker-size="xsmall"
					side="bottom"
					align="start"
					:anchor="markerRef"
					telemetry-source="assistant_chat"
					@contact-admin="openContactAdmin" /></span
			><ContactAdminModal
				v-model:open="isContactAdminOpen"
				:type-name="restrictedType.name"
				:kind="kind"
				:audience="contactAudience"
				:project="project"
				telemetry-source="assistant_chat" /></template
	></span>
</template>

<style lang="scss" module>
.marker {
	display: inline-flex;
	vertical-align: middle;
}
</style>
