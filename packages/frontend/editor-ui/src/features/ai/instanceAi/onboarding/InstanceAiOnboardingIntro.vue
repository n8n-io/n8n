<script setup lang="ts">
import {
	N8nButton,
	N8nIcon,
	N8nItem,
	N8nItemGroup,
	N8nSettingsRowConfigure,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

defineProps<{
	incomplete: boolean;
	connectModelOnly: boolean;
	returnVisit: boolean;
	/** An env var keeps the n8n Assistant on, so it can't be turned off here. */
	turnOffLocked?: boolean;
	modelValue: string;
	sandboxValue: string;
	searchValue: string;
	searchLocked?: boolean;
}>();

const emit = defineEmits<{
	setup: [];
	setupLater: [];
	openStep: [step: 'model' | 'sandbox' | 'search'];
	turnOff: [];
}>();

const i18n = useI18n();
</script>

<template>
	<div
		:class="$style.page"
		:data-test-id="incomplete ? 'assistant-setup-incomplete' : 'assistant-setup-intro'"
	>
		<div :class="[$style.content, incomplete && $style.wide]">
			<N8nIcon icon="n8n-assistant" :size="32" :class="$style.heroIcon" />
			<N8nText tag="h1" step="2xl" bold :class="$style.title">
				{{ i18n.baseText('instanceAi.onboarding.title') }}
			</N8nText>

			<N8nText v-if="incomplete" tag="p" color="text-base" size="large" :class="$style.lede">
				{{ i18n.baseText('instanceAi.onboarding.incomplete.lede') }}
			</N8nText>

			<div v-if="!incomplete" :class="$style.benefits">
				<div :class="$style.benefit">
					<N8nIcon icon="workflow" size="large" />
					<N8nText size="large">{{ i18n.baseText('instanceAi.onboarding.benefit.build') }}</N8nText>
				</div>
				<div :class="$style.benefit">
					<N8nIcon icon="flask-conical" size="large" />
					<N8nText size="large">{{ i18n.baseText('instanceAi.onboarding.benefit.debug') }}</N8nText>
				</div>
				<div :class="$style.benefit">
					<N8nIcon icon="circle-help" size="large" />
					<N8nText size="large">{{ i18n.baseText('instanceAi.onboarding.benefit.help') }}</N8nText>
				</div>
			</div>

			<N8nItemGroup v-else as="ul" :class="$style.checklist">
				<N8nItem
					v-for="item in [
						{
							id: 'model' as const,
							title: i18n.baseText('instanceAi.onboarding.model.label'),
							description: i18n.baseText('instanceAi.onboarding.model.description'),
							value: modelValue,
							locked: false,
						},
						{
							id: 'sandbox' as const,
							title: i18n.baseText('instanceAi.onboarding.sandbox.label'),
							description: i18n.baseText('instanceAi.onboarding.sandbox.description'),
							value: sandboxValue,
							locked: false,
						},
						{
							id: 'search' as const,
							title: i18n.baseText('instanceAi.onboarding.search.label'),
							description: searchLocked
								? i18n.baseText('instanceAi.onboarding.env.title')
								: i18n.baseText('instanceAi.onboarding.search.description'),
							value: searchValue,
							locked: searchLocked,
						},
					]"
					:key="item.id"
					:description="item.description"
				>
					<template #title>
						<!-- N8nItem makes a plain title button the click target for the whole item. -->
						<N8nText v-if="item.locked" bold step="sm" color="text-dark">{{ item.title }}</N8nText>
						<button
							v-else
							type="button"
							:data-test-id="`assistant-setup-checklist-${item.id}`"
							@click="emit('openStep', item.id)"
						>
							<N8nText bold step="sm" color="text-dark">{{ item.title }}</N8nText>
						</button>
					</template>
					<template #actions>
						<N8nText v-if="item.locked" size="small" color="text-light">{{ item.value }}</N8nText>
						<N8nSettingsRowConfigure v-else :value="item.value" />
					</template>
				</N8nItem>
			</N8nItemGroup>

			<div :class="$style.actions">
				<N8nButton
					variant="solid"
					size="medium"
					:data-test-id="incomplete ? 'assistant-finish-setup-cta' : 'assistant-setup-cta'"
					:label="
						incomplete
							? i18n.baseText('instanceAi.onboarding.finishSetup')
							: connectModelOnly
								? i18n.baseText('instanceAi.onboarding.connectModel')
								: i18n.baseText('instanceAi.onboarding.setUp')
					"
					@click="emit('setup')"
				/>
				<N8nButton
					v-if="!returnVisit"
					variant="ghost"
					size="medium"
					:label="i18n.baseText('instanceAi.onboarding.setUpLater')"
					data-test-id="assistant-set-up-later"
					@click="emit('setupLater')"
				/>
			</div>

			<div v-if="returnVisit && !turnOffLocked" :class="$style.turnOff">
				<N8nButton
					variant="ghost"
					size="small"
					:label="i18n.baseText('instanceAi.onboarding.turnOff.action')"
					:class="$style.turnOffButton"
					data-test-id="assistant-turn-off"
					@click="emit('turnOff')"
				/>
			</div>
		</div>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/motion.scss' as motion;

.page {
	flex: 1;
	min-width: 0;
	overflow: auto;
	display: flex;
	justify-content: center;
	padding: var(--spacing--lg) var(--spacing--lg) var(--spacing--3xl);
}

.content {
	@include motion.fade-in-up;

	width: 100%;
	max-width: 27.5rem;
	margin: auto 0;
	display: flex;
	flex-direction: column;
	align-items: center;
	text-align: center;
}

.wide {
	max-width: 35rem;
}

.heroIcon {
	color: var(--icon-color);
}

.title {
	margin: var(--spacing--sm) 0 0;
}

.lede {
	margin: var(--spacing--sm) 0 0;
}

.benefits {
	margin-top: var(--spacing--md);
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--2xs);
	text-align: left;
}

.benefit {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
}

.benefit svg {
	flex-shrink: 0;
	color: var(--icon-color);
}

.checklist {
	width: 100%;
	margin-top: var(--spacing--lg);
	text-align: start;
}

.actions {
	margin-top: var(--spacing--lg);
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: var(--spacing--xs);
}

.turnOff {
	width: auto;
	align-self: stretch;
	margin-inline: var(--spacing--lg);
	margin-top: var(--spacing--lg);
	padding-top: var(--spacing--sm);
	border-top: var(--border);
	display: flex;
	justify-content: center;
}

.turnOffButton {
	color: var(--text-color--subtler);
}
</style>
