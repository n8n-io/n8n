<script setup lang="ts">
import { POLICY_VIOLATION_SUBJECT_TYPE } from '@n8n/api-types';
import {
	RestrictedNodePopover,
	getViolationVerdict,
	useTypeAvailability,
	type RestrictedTypeKind,
} from '@n8n/frontend-module-type-availability-policies';
import { computed, useTemplateRef } from 'vue';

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
useTypeAvailability(() => restrictedType.value?.violation.projectId);

const markerRef = useTemplateRef<HTMLElement>('markerRef');
</script>

<template>
	<span
		>{{ label
		}}<span
			v-if="restrictedType"
			ref="markerRef"
			:class="$style.marker"
			data-test-id="chat-restricted-type-marker"
			><RestrictedNodePopover
				:node-type-name="restrictedType.name"
				:restriction="restriction"
				:kind="kind"
				marker-icon="circle-help"
				marker-size="xsmall"
				side="bottom"
				align="start"
				:anchor="markerRef"
				telemetry-source="assistant_chat" /></span
	></span>
</template>

<style lang="scss" module>
.marker {
	display: inline-flex;
	vertical-align: middle;
}
</style>
