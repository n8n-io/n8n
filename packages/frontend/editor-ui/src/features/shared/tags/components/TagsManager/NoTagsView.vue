<script setup lang="ts">
import { useI18n } from '@n8n/i18n';
import type { BaseTextKey } from '@n8n/i18n';

import { N8nButton, N8nHeading } from '@n8n/design-system';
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
	<div :class="$style.container">
		<div class="notags" :class="$style.column">
			<div class="icon">🗄️</div>
			<div :class="$style.content">
				<div class="mb-s">
					<N8nHeading size="large">
						{{ i18n.baseText(titleLocaleKey) }}
					</N8nHeading>
				</div>
				<div class="description">
					{{ i18n.baseText(descriptionLocaleKey) }}
				</div>
				<N8nButton
					v-if="canCreate"
					:label="i18n.baseText(`${createLocaleKey}`)"
					size="large"
					@click="$emit('enableCreate')"
				/>
			</div>
		</div>
	</div>
</template>

<style lang="scss" module>
$--footer-spacing: 45px;

.container {
	display: flex;
	justify-content: center;
	align-items: center;
	margin-top: $--footer-spacing;
}

// 16/24 keeps the empty state at the previous column width.
.column {
	box-sizing: border-box;
	width: #{'calc(16 / 24 * 100%)'};
}

.content {
	display: flex;
	flex-direction: column;
	align-items: center;

	> button {
		margin-top: var(--spacing--md);
	}
}
</style>

<style lang="scss" scoped>
.notags {
	word-break: normal;
	text-align: center;

	> * {
		margin-bottom: 32px;
	}
}

.icon {
	font-size: 36px;
	line-height: 14px;
}

.description {
	font-size: 14px;
	line-height: 21px;
}
</style>
