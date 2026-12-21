<script setup lang="ts">
/**
 * The toggle that marks a session as a gold case: a bare medal for a row of the Sessions list
 * (`icon`) and a gold pill with a label for the header of a session (`pill`). A click on a gold case
 * removes it. A click on any other state makes the session a gold case. The parent owns the state
 * and the request.
 */
import { N8nButton, N8nIconButton, N8nText, N8nTooltip } from '@n8n/design-system';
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
const ariaLabel = computed(() => i18n.baseText(ARIA_KEYS[props.state]));
</script>

<template>
	<N8nTooltip placement="bottom">
		<N8nIconButton
			v-if="props.variant === 'thumb'"
			variant="ghost"
			size="small"
			icon="thumbs-up"
			:class="[$style.thumb, { [$style.kept]: isGold }]"
			:disabled="props.disabled"
			:aria-label="ariaLabel"
			:aria-pressed="isGold"
			:data-state="props.state"
			data-test-id="agent-gold-case-toggle"
			@click.stop="emit('toggle')"
		/>
		<N8nIconButton
			v-else-if="props.variant === 'icon'"
			variant="ghost"
			size="small"
			:class="[$style.toggle, $style.icon, { [$style.gold]: isGold }]"
			:disabled="props.disabled"
			:aria-label="ariaLabel"
			:aria-pressed="isGold"
			:data-state="props.state"
			data-test-id="agent-gold-case-toggle"
			@click.stop="emit('toggle')"
		>
			<template #icon>
				<AgentGoldMedalIcon :filled="isGold" />
			</template>
		</N8nIconButton>
		<N8nButton
			v-else
			variant="outline"
			size="medium"
			:class="[$style.toggle, $style.pill, { [$style.gold]: isGold }]"
			:disabled="props.disabled"
			:aria-label="ariaLabel"
			:aria-pressed="isGold"
			:data-state="props.state"
			data-test-id="agent-gold-case-toggle"
			@click.stop="emit('toggle')"
		>
			<template #icon>
				<AgentGoldMedalIcon :filled="isGold" />
			</template>
			<N8nText size="small" bold :color="isGold ? 'warning' : 'text-base'">
				{{ i18n.baseText(PILL_KEYS[props.state]) }}
			</N8nText>
		</N8nButton>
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
.toggle {
	--button--color: var(--color--text--tint-1);

	&:hover:not(:disabled) {
		--button--color: var(--color--warning);
	}
}

.icon {
	--button--font-size: var(--font-size--lg);
}

.toggle.gold {
	--button--color: var(--color--warning);
}

// Your own thumbs up: quiet when off, a dark disc when it keeps the example.
.thumb {
	--button--color: var(--text-color--subtler);
	--button--font-size: var(--font-size--lg);

	&:hover:not(:disabled) {
		--button--color: var(--text-color);
	}
}

.thumb.kept {
	--button--color: var(--text-color--inverse);
	--button--color--background: var(--background--inverse);
	border-radius: var(--radius--full);

	&:hover:not(:disabled) {
		--button--color: var(--text-color--inverse);
		--button--color--background: var(--background--inverse);
	}
}

// The Figma pill: a dark gold fill and a gold border around the medal and the label.
.toggle.pill.gold {
	--button--border-color: var(--callout--border-color--warning);
	--button--color--background: var(--callout--color--background--warning);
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
