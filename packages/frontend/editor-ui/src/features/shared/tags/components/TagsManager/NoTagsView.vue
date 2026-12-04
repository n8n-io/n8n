<script setup lang="ts">
import { useI18n } from '@n8n/i18n';
import type { BaseTextKey } from '@n8n/i18n';

import { N8nButton, N8nHeading, N8nIcon, N8nText } from '@n8n/design-system';
type Props = {
	titleLocaleKey: BaseTextKey;
	descriptionLocaleKey: BaseTextKey;
	createLocaleKey: BaseTextKey;
	canCreate?: boolean;
};

withDefaults(defineProps<Props>(), {
	titleLocaleKey: 'noTagsView.readyToOrganizeYourWorkflows',
	descriptionLocaleKey: 'noTagsView.withWorkflowTagsYouReFree',
	createLocaleKey: 'noTagsView.createTag',
	canCreate: true,
});

const i18n = useI18n();
</script>

<template>
	<div class="notags" :class="$style.column">
		<N8nIcon icon="tags" size="xxlarge" color="foreground-xdark" :stroke-width="1.5" />
		<div :class="$style.text">
			<N8nHeading size="large" align="center" :class="$style.heading">
				{{ i18n.baseText(titleLocaleKey) }}
			</N8nHeading>
			<N8nText tag="div" color="text-base" align="center" :class="$style.description">
				{{ i18n.baseText(descriptionLocaleKey) }}
			</N8nText>
		</div>
		<N8nButton
			v-if="canCreate"
			:label="i18n.baseText(`${createLocaleKey}`)"
			size="large"
			@click="$emit('enableCreate')"
		/>
	</div>
</template>

<style lang="scss" module>
.column {
	flex: 1;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	align-self: center;
	gap: var(--spacing--md);
	width: 100%;
	text-align: center;
}

.text {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--2xs);
	max-width: 32rem;
}

.heading {
	text-wrap: balance;
}

.description {
	text-wrap: pretty;
}
</style>
