<script setup lang="ts">
/**
 * The toggle that marks a session as a gold case: a bare medal for a row of the Sessions list
 * (`icon`) and a gold pill with a label for the header of a session (`pill`). A click on a gold case
 * removes it. A click on any other state makes the session a gold case. The parent owns the state
 * and the request.
 */
import { N8nIcon, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed } from 'vue';

import type { GoldCaseUiState } from '@/features/agents/agentGoldCases.store';
import AgentGoldMedalIcon from '@/features/agents/components/AgentGoldMedalIcon.vue';

const props = withDefaults(
	defineProps<{
		state: GoldCaseUiState;
		/** `thumb`: the Sessions list, where your own thumbs up keeps an example. */
		variant: 'icon' | 'pill' | 'thumb';
		disabled?: boolean;
	}>(),
	{ disabled: false },
);

const emit = defineEmits<{ toggle: [] }>();

const i18n = useI18n();

const PILL_KEYS = {
	gold: 'agentSessions.goldCase.pill.gold',
	rejected: 'agentSessions.goldCase.pill.rejected',
	empty: 'agentSessions.goldCase.pill.empty',
} as const satisfies Record<GoldCaseUiState, BaseTextKey>;

// Names what a click does, not what the state is.
const ARIA_KEYS = {
	gold: 'agentSessions.goldCase.aria.gold',
	rejected: 'agentSessions.goldCase.aria.rejected',
	empty: 'agentSessions.goldCase.aria.empty',
} as const satisfies Record<GoldCaseUiState, BaseTextKey>;

const TOOLTIP_TITLE_KEYS = {
	gold: 'agentSessions.goldCase.tooltip.gold.title',
	rejected: 'agentSessions.goldCase.tooltip.rejected.title',
	empty: 'agentSessions.goldCase.tooltip.empty.title',
} as const satisfies Record<GoldCaseUiState, BaseTextKey>;

const TOOLTIP_BODY_KEYS = {
	gold: 'agentSessions.goldCase.tooltip.gold.body',
	rejected: 'agentSessions.goldCase.tooltip.rejected.body',
	empty: 'agentSessions.goldCase.tooltip.empty.body',
} as const satisfies Record<GoldCaseUiState, BaseTextKey>;

const isGold = computed(() => props.state === 'gold');
</script>

<template>
	<N8nTooltip placement="bottom">
		<!-- A native button: the Figma pill and the bare medal are not a variant of N8nButton. -->
		<button
			type="button"
			:class="[
				$style.toggle,
				props.variant === 'pill' ? $style.pill : $style.icon,
				{ [$style.gold]: isGold && props.variant !== 'thumb' },
				{
					[$style.thumb]: props.variant === 'thumb',
					[$style.kept]: isGold && props.variant === 'thumb',
				},
			]"
			:disabled="props.disabled"
			:aria-label="i18n.baseText(ARIA_KEYS[props.state])"
			:aria-pressed="isGold"
			:data-state="props.state"
			data-test-id="agent-gold-case-toggle"
			@click.stop="emit('toggle')"
		>
			<N8nIcon v-if="props.variant === 'thumb'" icon="thumbs-up" size="large" />
			<AgentGoldMedalIcon v-else :filled="isGold" />
			<N8nText
				v-if="props.variant === 'pill'"
				size="small"
				bold
				:color="isGold ? 'warning' : 'text-base'"
			>
				{{ i18n.baseText(PILL_KEYS[props.state]) }}
			</N8nText>
		</button>
		<template #content>
			<div :class="$style.tooltip">
				<span :class="$style.tooltipTitle">
					{{ i18n.baseText(TOOLTIP_TITLE_KEYS[props.state]) }}
				</span>
				<span>{{ i18n.baseText(TOOLTIP_BODY_KEYS[props.state]) }}</span>
			</div>
		</template>
	</N8nTooltip>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/_focus.scss' as focus;

.toggle {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: var(--spacing--2xs);
	padding: 0;
	border: var(--border-width) var(--border-style) transparent;
	background: transparent;
	color: var(--color--text--tint-1);
	font: inherit;
	cursor: pointer;

	&:hover:not(:disabled) {
		color: var(--color--warning);
	}

	@include focus.focus-visible-ring-offset;

	&:disabled {
		cursor: not-allowed;
		opacity: 0.6;
	}
}

.gold {
	color: var(--color--warning);
}

.icon {
	width: var(--spacing--md);
	height: var(--spacing--md);
	border-radius: var(--radius--full);
	font-size: var(--font-size--lg);
}

// The Figma pill: a dark gold fill and a gold border around the medal and the label.
.pill {
	height: var(--spacing--xl);
	padding: 0 var(--spacing--sm);
	border-radius: var(--radius--full);
	font-size: var(--font-size--sm);

	&.gold {
		border-color: var(--callout--border-color--warning);
		background-color: var(--callout--color--background--warning);
	}

	&:not(.gold) {
		border-color: var(--border-color);
	}
}

// Your own thumbs up: quiet when off, a dark disc when it keeps the example.
.thumb {
	color: var(--text-color--subtler);

	&:hover:not(:disabled) {
		color: var(--text-color);
	}
}

.kept {
	width: var(--spacing--lg);
	height: var(--spacing--lg);
	border-radius: var(--radius--full);
	background: var(--background--inverse);
	color: var(--text-color--inverse);

	&:hover:not(:disabled) {
		color: var(--text-color--inverse);
	}
}

.tooltip {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	max-width: 18rem;
}

.tooltipTitle {
	font-weight: var(--font-weight--medium);
}
</style>
