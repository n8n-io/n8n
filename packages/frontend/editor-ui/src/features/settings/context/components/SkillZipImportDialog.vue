<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import type { AgentSkill, SkillTelemetryContext } from '@n8n/api-types';
import {
	N8nButton,
	N8nCallout,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nIcon,
	N8nSelect2,
	N8nText,
	type SelectOptionBase,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import type { AgentSkillModalScopeOption } from '@/features/agents/components/AgentSkillModal.vue';
import { isSkillNameTakenError } from '@/features/agents/utils/agentSkill';
import { useSkillsStore } from '@/features/settings/context/skills.store';
import { parseScope } from '@/features/settings/context/skills.utils';

const props = defineProps<{
	skills: AgentSkill[];
	scopeOptions: AgentSkillModalScopeOption[];
	telemetry?: SkillTelemetryContext;
}>();
const emit = defineEmits<{ close: []; imported: [count: number] }>();
const i18n = useI18n();
const skillsStore = useSkillsStore();
const scopeLabelId = useId();

/** The skills still to import. A failed import keeps only the skills that did not come in. */
const pending = ref<AgentSkill[]>([...props.skills]);
const scope = ref(props.scopeOptions[0]?.value ?? '');
const importing = ref(false);
const error = ref('');

const scopeItems = computed<SelectOptionBase[]>(() =>
	props.scopeOptions.map((option) => ({
		value: option.value,
		label: option.label,
		icon: { type: 'icon', value: option.icon },
	})),
);

function failureReason(cause: unknown): string {
	if (isSkillNameTakenError(cause)) return i18n.baseText('settings.context.skills.error.nameTaken');
	return cause instanceof Error && cause.message
		? cause.message
		: i18n.baseText('settings.context.skills.error.save');
}

async function importSkills() {
	if (importing.value || !scope.value) return;
	importing.value = true;
	error.value = '';
	const failed: Array<{ skill: AgentSkill; reason: string }> = [];
	let imported = 0;
	for (const skill of pending.value) {
		try {
			await skillsStore.createSkill({
				...parseScope(scope.value),
				skill,
				method: 'upload',
				telemetry: props.telemetry,
			});
			imported++;
		} catch (cause) {
			failed.push({ skill, reason: failureReason(cause) });
		}
	}
	importing.value = false;
	if (imported > 0) emit('imported', imported);
	if (failed.length === 0) {
		emit('close');
		return;
	}
	pending.value = failed.map(({ skill }) => skill);
	error.value = i18n.baseText('settings.context.skills.zipImport.failed', {
		interpolate: {
			names: failed
				.map(({ skill, reason }) =>
					i18n.baseText('settings.context.skills.connect.failed.item', {
						interpolate: { name: skill.name, reason },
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
		:header="i18n.baseText('settings.context.skills.zipImport.title')"
		data-test-id="skill-zip-import-dialog"
		@update:open="!$event && close()"
	>
		<N8nDialogBody :class="$style.body">
			<N8nText tag="p">
				{{ i18n.baseText('settings.context.skills.zipImport.description') }}
			</N8nText>
			<ul :class="$style.skills" data-test-id="skill-zip-import-skills">
				<li v-for="(skill, index) in pending" :key="index" :class="$style.skill">
					<N8nIcon icon="book-open" size="small" />
					<div :class="$style.skillText">
						<N8nText bold>{{ skill.name }}</N8nText>
						<N8nText size="small" color="text-light">{{ skill.description }}</N8nText>
					</div>
				</li>
			</ul>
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
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.skills {
	display: flex;
	flex-direction: column;
	max-height: calc(var(--spacing--5xl) * 2);
	overflow-y: auto;
	margin: 0;
	padding: 0;
	list-style: none;
	border: var(--border);
	border-radius: var(--radius);
}

.skill {
	display: flex;
	align-items: flex-start;
	gap: var(--spacing--2xs);
	padding: var(--spacing--xs);

	& + & {
		border-top: var(--border);
	}
}

.skillText {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	min-width: 0;
	overflow-wrap: anywhere;
}

.field {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}
</style>
