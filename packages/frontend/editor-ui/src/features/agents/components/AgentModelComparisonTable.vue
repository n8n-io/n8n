<script setup lang="ts">
/**
 * The models of a comparison next to the baseline: how often each reached the goal, what a run cost,
 * how long it took, and how far it left the data of the baseline. A candidate shows its change from
 * the baseline. Every number says how many runs it covers.
 */
import type { ModelAggregate } from '@n8n/api-types';
import { N8nBadge, N8nTableBase, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import {
	deltaTone,
	formatCostUsd,
	formatLatency,
	formatPointsChange,
	formatRate,
	rateChangeToPoints,
	formatSignedPercent,
	formatTokens,
} from '@/features/agents/utils/comparison-format';

const props = defineProps<{ models: ModelAggregate[] }>();

const i18n = useI18n();

const roundOne = (value: number) => String(Math.round(value * 10) / 10);
</script>

<template>
	<N8nTableBase :class="$style.table">
		<thead>
			<tr>
				<th>{{ i18n.baseText('agentComparison.table.model') }}</th>
				<th>{{ i18n.baseText('agentComparison.table.runs') }}</th>
				<th>{{ i18n.baseText('agentComparison.table.goalAchieved') }}</th>
				<th>{{ i18n.baseText('agentComparison.table.cost') }}</th>
				<th>{{ i18n.baseText('agentComparison.table.latency') }}</th>
				<th>{{ i18n.baseText('agentComparison.table.tokens') }}</th>
				<th>{{ i18n.baseText('agentComparison.table.deviations') }}</th>
			</tr>
		</thead>
		<tbody>
			<tr
				v-for="model in props.models"
				:key="model.modelKey"
				data-test-id="comparison-row"
				:data-model-key="model.modelKey"
			>
				<td>
					<div :class="$style.modelCell">
						<N8nText size="small" color="text-dark">{{ model.model }}</N8nText>
						<N8nBadge v-if="model.isBaseline">{{
							i18n.baseText('agentComparison.baseline')
						}}</N8nBadge>
					</div>
				</td>
				<td data-test-id="comparison-runs">{{ model.runs }}</td>
				<td data-test-id="comparison-rate">
					<span :class="$style.value">
						{{
							model.achievedRate === null
								? i18n.baseText('agentComparison.unknown')
								: formatRate(model.achievedRate)
						}}
					</span>
					<span
						v-if="model.delta"
						:class="$style.delta"
						:data-tone="deltaTone('higherIsBetter', model.delta.achievedRate)"
						data-test-id="comparison-delta-rate"
					>
						{{
							model.delta.achievedRate === null
								? ''
								: formatPointsChange(i18n, rateChangeToPoints(model.delta.achievedRate))
						}}
					</span>
					<N8nText size="xsmall" color="text-light" :class="$style.note">
						{{
							i18n.baseText('agentComparison.table.counts', {
								interpolate: {
									achieved: model.achieved,
									notAchieved: model.notAchieved,
									inconclusive: model.inconclusive,
									failed: model.failed,
								},
							})
						}}
					</N8nText>
				</td>
				<td data-test-id="comparison-cost">
					<span :class="$style.value">
						{{
							model.meanCostUsd === null
								? i18n.baseText('agentComparison.unknown')
								: formatCostUsd(model.meanCostUsd)
						}}
					</span>
					<span
						v-if="model.delta"
						:class="$style.delta"
						:data-tone="deltaTone('lowerIsBetter', model.delta.meanCostPercent)"
						data-test-id="comparison-delta-cost"
					>
						{{
							model.delta.meanCostPercent === null
								? ''
								: formatSignedPercent(model.delta.meanCostPercent)
						}}
					</span>
					<N8nText
						v-if="model.costRuns < model.runs"
						size="xsmall"
						color="text-light"
						:class="$style.note"
					>
						{{
							i18n.baseText('agentComparison.table.costRuns', {
								interpolate: { count: model.costRuns, runs: model.runs },
							})
						}}
					</N8nText>
				</td>
				<td data-test-id="comparison-latency">
					<span :class="$style.value">
						{{
							model.meanLatencyMs === null
								? i18n.baseText('agentComparison.unknown')
								: formatLatency(model.meanLatencyMs)
						}}
					</span>
					<span
						v-if="model.delta"
						:class="$style.delta"
						:data-tone="deltaTone('lowerIsBetter', model.delta.meanLatencyPercent)"
						data-test-id="comparison-delta-latency"
					>
						{{
							model.delta.meanLatencyPercent === null
								? ''
								: formatSignedPercent(model.delta.meanLatencyPercent)
						}}
					</span>
				</td>
				<td data-test-id="comparison-tokens">
					{{
						model.meanTotalTokens === null
							? i18n.baseText('agentComparison.unknown')
							: formatTokens(model.meanTotalTokens)
					}}
				</td>
				<td data-test-id="comparison-deviations">
					{{
						model.meanDeviations === null
							? i18n.baseText('agentComparison.unknown')
							: roundOne(model.meanDeviations)
					}}
				</td>
			</tr>
		</tbody>
	</N8nTableBase>
</template>

<style module lang="scss">
.table {
	width: 100%;
	font-size: var(--font-size--sm);

	// Model names and metric labels keep their own case. Long labels wrap, so the table fits its
	// container.
	th {
		text-transform: none;
		white-space: normal;
	}

	td {
		padding-block: var(--spacing--xs);
		vertical-align: top;
	}
}

// The Baseline tag stays on the line of the model name, so every row has the same height.
.modelCell {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.value {
	color: var(--text-color);
	font-weight: var(--font-weight--medium);
}

.delta {
	margin-left: var(--spacing--2xs);
	font-size: var(--font-size--2xs);

	&[data-tone='better'] {
		color: var(--color--success);
	}

	&[data-tone='worse'] {
		color: var(--color--danger);
	}

	&[data-tone='neutral'] {
		color: var(--text-color--subtler);
	}
}

.note {
	display: block;
	// The counts wrap. The numbers above them stay on one line.
	white-space: normal;
}
</style>
