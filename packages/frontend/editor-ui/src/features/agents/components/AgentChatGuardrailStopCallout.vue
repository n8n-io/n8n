<script setup lang="ts">
import type { GuardrailCheckFailure } from '@n8n/api-types';
import { N8nCallout } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';
import { I18nT } from 'vue-i18n';

import {
	guardrailCheckFailureKey,
	guardrailStopLabelKey,
	guardrailStopType,
	type GuardrailStop,
} from '../utils/guardrail-stop';
import { resolveToolNameForDisplay } from '../utils/toolDisplayName';

const props = defineProps<{
	stop?: GuardrailStop;
	/** Replaces the stop when the check could not run, so the callout does not read as a refusal. */
	checkFailure?: GuardrailCheckFailure;
}>();

const i18n = useI18n();

const label = computed(() => {
	if (!props.stop) return '';
	return i18n.baseText(guardrailStopLabelKey(props.stop), {
		interpolate: { type: i18n.baseText(guardrailStopType(props.stop)) },
	});
});
</script>

<template>
	<N8nCallout
		theme="info"
		icon="crosshair"
		:class="$style.blue"
		data-test-id="agent-chat-guardrail-stop-callout"
	>
		<!-- Each name is isolated, so a right-to-left name cannot move the punctuation. -->
		<span v-if="checkFailure">
			<I18nT :keypath="guardrailCheckFailureKey(checkFailure)" scope="global">
				<template #name>
					<bdi>{{ checkFailure.guardrailName }}</bdi>
				</template>
				<template #tool>
					<bdi>{{ resolveToolNameForDisplay(checkFailure.toolName, i18n) }}</bdi>
				</template>
			</I18nT>
			{{ checkFailure.cause }}
		</span>
		<template v-else>{{ label }}</template>
	</N8nCallout>
</template>

<style module lang="scss">
/* The guardrail-blue theme, built from the shared semantic info palette so
   light and dark modes both stay blue. Scoped here until a second surface
   wants it; then it moves to the design system as a named callout theme. */
.blue {
	--callout--border-color--info: var(--border-color--info);
	--callout--color--background--info: var(--background--info);
	--callout--color--text--info: var(--text-color--info);
	--callout--icon-color--info: var(--icon-color--info);
}
</style>
