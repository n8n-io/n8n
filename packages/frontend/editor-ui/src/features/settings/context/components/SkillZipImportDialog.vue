<script setup lang="ts">
import { computed, nextTick, ref, useId, useTemplateRef } from 'vue';
import { useFocus } from '@vueuse/core';
import type { DiscoveredSkill, SkillTelemetryContext } from '@n8n/api-types';
import {
	N8nButton,
	N8nCallout,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nSelect2,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import SkillSourceReview from '@/features/settings/context/components/SkillSourceReview.vue';
import type { ImportedSkill } from '@/features/agents/composables/useAgentSkillImport';
import { agentSkillToMarkdown } from '@/features/agents/utils/agentSkillExport';
import type { AgentSkillModalScopeOption } from '@/features/agents/components/AgentSkillModal.vue';
import { isSkillNameTakenError } from '@/features/agents/utils/agentSkill';
import { useSkillsStore } from '@/features/settings/context/skills.store';
import { toScopeItem, parseScope } from '@/features/settings/context/skills.utils';

const props = defineProps<{
	skills: ImportedSkill[];
	scopeOptions: AgentSkillModalScopeOption[];
	telemetry?: SkillTelemetryContext;
}>();
const emit = defineEmits<{ close: []; imported: [count: number] }>();
const i18n = useI18n();
const skillsStore = useSkillsStore();
const scopeLabelId = useId();
const selectionErrorId = useId();
const selectionError = ref(false);
const review = useTemplateRef<InstanceType<typeof SkillSourceReview>>('review');
const { focused: reviewFocused } = useFocus(review);

/** The skills still to import. A failed import keeps only the skills that did not come in. */
const pending = ref(props.skills);
const selected = ref(props.skills.map(({ location }) => location));
const discovery = computed(() => ({
	truncated: false,
	skills: pending.value.map(
		({ location, skill }): DiscoveredSkill => ({
			key: location,
			location,
			name: skill.name,
			description: skill.description,
			previewFiles: [
				{ path: 'SKILL.md', text: agentSkillToMarkdown(skill) },
				...(skill.references ?? []).map(({ path, content }) => ({ path, text: content })),
			],
			skippedFiles: [],
			previewTruncated: false,
			nameTaken: false,
			error: null,
			check: null,
			webUrl: '',
		}),
	),
}));
const scope = ref(props.scopeOptions[0]?.value ?? '');
const importing = ref(false);
const error = ref('');

const scopeItems = computed(() => props.scopeOptions.map(toScopeItem));

function failureReason(cause: unknown): string {
	if (isSkillNameTakenError(cause)) return i18n.baseText('settings.context.skills.error.nameTaken');
	return cause instanceof Error && cause.message
		? cause.message
		: i18n.baseText('settings.context.skills.error.save');
}

async function importSkills() {
	if (importing.value || !scope.value) return;
	if (!selected.value.length) {
		selectionError.value = true;
		await nextTick();
		reviewFocused.value = true;
		return;
	}
	importing.value = true;
	error.value = '';
	const failed: Array<{ entry: ImportedSkill; reason: string }> = [];
	let imported = 0;
	for (const entry of pending.value) {
		if (!selected.value.includes(entry.location)) continue;
		try {
			await skillsStore.createSkill({
				...parseScope(scope.value),
				skill: entry.skill,
				method: 'upload',
				telemetry: props.telemetry,
			});
			imported++;
		} catch (cause) {
			failed.push({ entry, reason: failureReason(cause) });
		}
	}
	importing.value = false;
	if (imported > 0) emit('imported', imported);
	if (failed.length === 0) {
		emit('close');
		return;
	}
	pending.value = failed.map(({ entry }) => entry);
	selected.value = pending.value.map(({ location }) => location);
	error.value = i18n.baseText('settings.context.skills.zipImport.failed', {
		interpolate: {
			names: failed
				.map(({ entry, reason }) =>
					i18n.baseText('settings.context.skills.connect.failed.item', {
						interpolate: { name: entry.skill.name, reason },
					}),
				)
				.join(', '),
		},
	});
}

function close() {
	if (!importing.value) emit('close');
}
</script>

<template>
	<N8nDialog
		open
		size="full"
		:container-class="$style.wide"
		:header="i18n.baseText('settings.context.skills.zipImport.title')"
		data-test-id="skill-zip-import-dialog"
		@update:open="!$event && close()"
	>
		<N8nDialogBody :class="$style.body">
			<N8nText tag="p">
				{{ i18n.baseText('settings.context.skills.zipImport.description') }}
			</N8nText>
			<div :class="$style.field">
				<label :id="scopeLabelId" :for="`${scopeLabelId}-select`">
					<N8nText bold>{{ i18n.baseText('settings.context.skills.connect.scope.label') }}</N8nText>
				</label>
				<N8nSelect2
					:id="`${scopeLabelId}-select`"
					:aria-labelledby="scopeLabelId"
					:model-value="scope"
					:items="scopeItems"
					:disabled="importing"
					data-test-id="skill-zip-import-scope"
					@update:model-value="scope = String($event ?? '')"
				/>
			</div>
			<N8nCallout v-if="error" theme="danger" role="alert">{{ error }}</N8nCallout>
			<N8nText v-if="selectionError" :id="selectionErrorId" tag="p" color="danger">
				{{ i18n.baseText('settings.context.skills.zipImport.selectionRequired') }}
			</N8nText>
			<SkillSourceReview
				ref="review"
				v-model:selected="selected"
				role="group"
				tabindex="-1"
				:aria-label="i18n.baseText('settings.context.skills.title')"
				:aria-invalid="selectionError || undefined"
				:aria-describedby="selectionError ? selectionErrorId : undefined"
				:discovery="discovery"
				unscanned
				:disabled="importing"
				:scope-label="scopeOptions.find((option) => option.value === scope)?.label ?? ''"
				:project-id="parseScope(scope).projectId ?? null"
				@update:selected="selectionError = false"
			/>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton variant="ghost" :disabled="importing" @click="close">
				{{ i18n.baseText('generic.cancel') }}
			</N8nButton>
			<N8nButton
				:loading="importing"
				:disabled="importing || !scope"
				data-test-id="skill-zip-import-submit"
				data-attr="skill-zip-import-submit"
				@click="importSkills"
			>
				{{ i18n.baseText('settings.context.skills.zipImport.submit') }}
			</N8nButton>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style module lang="scss">
.wide {
	--dialog--max-width: min(1200px, calc(100dvw - var(--spacing--lg)));
}

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.field {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}
</style>
