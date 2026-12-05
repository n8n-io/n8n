<script setup lang="ts">
import type {
	DiscoveredSkill,
	SkillPendingUpdate,
	SkillNewUpdate,
	SkillSourceListItem,
	SkillUpdateAgents,
	SkillUpdateCommit,
	SkillUpdateReview,
} from '@n8n/api-types';
import { computed, ref, watch } from 'vue';
import {
	N8nButton,
	N8nCallout,
	N8nCheckbox,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nLink,
	N8nLoading,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import { ResponseError } from '@n8n/rest-api-client';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import SkillScopeBadge from './SkillScopeBadge.vue';
import SkillSourceDialogHeader from './SkillSourceDialogHeader.vue';
import SkillSourceReview from './SkillSourceReview.vue';
import SkillSourceFilesView from './SkillSourceFilesView.vue';
import SkillDiffCount from '@/features/agents/components/skillVersions/SkillDiffCount.vue';
import { useSkillsStore } from '../skills.store';
import { SKIPPED_FILE_RULES, useSkillSourceReasons } from '../skills.utils';

const props = defineProps<{
	source: SkillSourceListItem;
	/** `new` shows the skills of the source that are not imported, as the review of an import. */
	mode?: 'updates' | 'new';
}>();
const isImport = computed(() => props.mode === 'new');
const emit = defineEmits<{ close: []; changed: [] }>();
const i18n = useI18n();
const store = useSkillsStore();
const sourceControlStore = useSourceControlStore();
const isProtectedInstance = computed(() => sourceControlStore.preferences.branchReadOnly);
const { showMessage } = useToast();
const { reasonText } = useSkillSourceReasons();
type ReviewItem = SkillPendingUpdate & { newSkill?: SkillNewUpdate };
const updates = ref<ReviewItem[]>([]);
const selected = ref<string[]>([]);
const reviewed = ref(false);
const loading = ref(true);
const saving = ref(false);
const hiding = ref(false);
const error = ref('');
const previewKey = ref<string | null>(null);
const detail = ref<SkillUpdateReview | null>(null);
/** Keep the last preview on screen until the next one is ready. */
const previewedSkill = ref<DiscoveredSkill | null>(null);
const detailLoading = ref(false);
const detailError = ref('');
const commit = ref<SkillUpdateCommit | null>(null);
let previewRequest = 0;
let listRequest = 0;
let loaded = false;
let closed = false;
const EMPTY_DISCOVERY = { skills: [], truncated: false };

const acceptable = (update: ReviewItem) =>
	!isProtectedInstance.value &&
	update.check.verdict !== 'blocked' &&
	!update.nameClash &&
	(!update.newSkill || props.source.canImport);
const disabledImportKeys = computed(() =>
	props.source.canImport
		? []
		: updates.value.filter((update) => update.newSkill).map(({ skillId }) => skillId),
);
/** The import button names the scope, as in the import of a new source. */
const importLabel = computed(() =>
	i18n.baseText(
		props.source.projectId
			? 'settings.context.skills.connect.importProject'
			: 'settings.context.skills.connect.importGlobal',
		{
			interpolate: { count: selectedUpdates.value.length, project: scopeLabel.value },
			adjustToNumber: selectedUpdates.value.length,
		},
	),
);
const selectedUpdates = computed(() =>
	updates.value.filter((update) => selected.value.includes(update.skillId) && acceptable(update)),
);
const selectedNew = computed(() => selectedUpdates.value.filter((update) => update.newSkill));
const needsReview = computed(() =>
	selectedUpdates.value.some((update) => update.check.verdict === 'needs_review'),
);
const focused = computed(() => updates.value.find((update) => update.skillId === previewKey.value));
const byId = computed(() => new Map(updates.value.map((update) => [update.skillId, update])));
const discovery = computed(() => ({
	skills: updates.value.map(
		(update): DiscoveredSkill => ({
			key: update.skillId,
			name: update.name,
			description: update.newSkill?.description ?? null,
			location: update.location,
			webUrl: update.webUrl,
			check: update.check,
			skippedFiles: update.check.findings.flatMap((finding) =>
				SKIPPED_FILE_RULES.has(finding.rule) && finding.file ? [finding.file] : [],
			),
			previewFiles: update.newSkill?.previewFiles ?? [],
			previewTruncated: update.newSkill?.previewTruncated ?? false,
			nameTaken: update.nameClash?.where === 'scope',
			error: update.nameClash?.where === 'agent' ? { reason: 'name_clash', message: '' } : null,
		}),
	),
	truncated: false,
}));
const scopeLabel = computed(
	() => props.source.projectName ?? i18n.baseText('settings.context.skills.scope.instance'),
);
const commitDate = computed(() => {
	if (!commit.value?.date) return '';
	const date = new Date(commit.value.date);
	return Number.isNaN(date.getTime())
		? ''
		: date.toLocaleString(i18n.locale, { dateStyle: 'medium', timeStyle: 'short' });
});
const commitTitle = computed(
	() => commit.value?.message?.split('\n')[0] || commit.value?.revision.slice(0, 12),
);
const sourceLine = computed(() =>
	[props.source.label, props.source.ref].filter(Boolean).join(' · '),
);
const impact = computed(() => (detail.value ? impactText(detail.value) : ''));

function impactText({ agents, hiddenAgentCount }: SkillUpdateAgents): string {
	if (!agents.length && !hiddenAgentCount)
		return i18n.baseText('settings.context.skills.updates.noFollowers');
	return [
		agents.length
			? i18n.baseText('settings.context.skills.updates.followers', {
					interpolate: { agents: agents.map(({ name }) => name).join(', ') },
				})
			: '',
		hiddenAgentCount
			? i18n.baseText('settings.context.skills.updates.hiddenFollowers', {
					interpolate: { count: hiddenAgentCount },
					adjustToNumber: hiddenAgentCount,
				})
			: '',
	]
		.filter(Boolean)
		.join(' ');
}

function isStale(cause: unknown) {
	return cause instanceof ResponseError && cause.meta?.reason === 'stale';
}
function errorText(cause: unknown) {
	const reason = cause instanceof ResponseError ? cause.meta?.reason : cause;
	return (
		(typeof reason === 'string' && reasonText(reason)) ||
		i18n.baseText(
			isImport.value
				? 'settings.context.skills.newSkills.error'
				: 'settings.context.skills.updates.error',
		)
	);
}

async function load() {
	const request = ++listRequest;
	++previewRequest;
	loading.value = true;
	detailLoading.value = false;
	reviewed.value = false;
	try {
		const result = await store.fetchSourceUpdates(props.source.id);
		if (closed || request !== listRequest) return;
		// Each mode has its own list: the updates, or the skills that are not imported.
		updates.value = [
			...(isImport.value ? [] : result.updates),
			...((isImport.value && result.newSkills) || []).map(
				(skill): ReviewItem => ({
					skillId: skill.key,
					name: skill.name ?? skill.location,
					location: skill.location,
					webUrl: skill.webUrl,
					contentHash: skill.contentHash,
					baseVersionId: '',
					revision: skill.revision,
					revisionUrl: null,
					check: skill.check ?? { verdict: 'blocked', findings: [] },
					nameClash: skill.nameTaken ? { name: skill.name ?? '', where: 'scope' } : null,
					changes: { added: 0, removed: 0 },
					nextVersion: 1,
					newSkill: skill,
				}),
			),
		];
		selected.value = updates.value
			.filter(
				(update) =>
					acceptable(update) &&
					((!loaded && !update.newSkill) || selected.value.includes(update.skillId)),
			)
			.map(({ skillId }) => skillId);
		loaded = true;
		if (isImport.value && result.newSkillsError)
			error.value = errorText(result.newSkillsError.reason);
		if (commit.value?.revision !== result.commit?.revision) commit.value = result.commit;
	} catch (cause) {
		if (!closed && request === listRequest) error.value = errorText(cause);
	} finally {
		if (request === listRequest) loading.value = false;
	}
}

async function loadPreview() {
	const update = focused.value;
	const skill = discovery.value.skills.find((item) => item.key === update?.skillId);
	const request = ++previewRequest;
	detailError.value = '';
	detailLoading.value = false;
	if (!update || !skill) {
		detail.value = null;
		previewedSkill.value = null;
		return;
	}
	if (!previewedSkill.value || update.newSkill) {
		previewedSkill.value = skill;
		detail.value = null;
	}
	// A new skill shows the files that came with the list, as an import does.
	if (update.newSkill) return;
	detailLoading.value = true;
	try {
		const result = await store.fetchSourceUpdate(props.source.id, update.skillId, {
			contentHash: update.contentHash,
			baseVersionId: update.baseVersionId,
		});
		if (!closed && request === previewRequest) {
			detail.value = result;
			previewedSkill.value = skill;
		}
	} catch (cause) {
		if (closed || request !== previewRequest) return;
		if (isStale(cause)) {
			error.value = reasonText('stale');
			await load();
		} else {
			detail.value = null;
			previewedSkill.value = skill;
			detailError.value = errorText(cause);
		}
	} finally {
		if (request === previewRequest) detailLoading.value = false;
	}
}
watch(focused, loadPreview);
// Commit metadata is shared by every skill at this revision and does not block the diff.
watch(
	() => focused.value?.revision,
	async (revision) => {
		if (!revision || isImport.value) return;
		commit.value = {
			revision,
			webUrl: focused.value?.revisionUrl ?? null,
			message: null,
			author: null,
			date: null,
		};
		try {
			const result = await store.fetchSourceCommit(props.source.id, revision);
			if (!closed && focused.value?.revision === revision) commit.value = result;
		} catch {
			// The revision link remains available when metadata cannot be read.
		}
	},
);
watch(
	selected,
	() => {
		reviewed.value = false;
	},
	{ deep: true },
);

function close() {
	if (saving.value) return;
	closed = true;
	++previewRequest;
	++listRequest;
	emit('close');
}

async function accept() {
	if (saving.value || !selectedUpdates.value.length || (needsReview.value && !reviewed.value))
		return;
	saving.value = true;
	error.value = '';
	try {
		const result = await store.acceptSourceUpdates(props.source.id, {
			updates: selectedUpdates.value
				.filter((update) => !update.newSkill)
				.map(({ skillId, contentHash, baseVersionId }) => ({
					skillId,
					contentHash,
					baseVersionId,
				})),
			newSkills: selectedNew.value.flatMap(({ newSkill, contentHash }) =>
				newSkill ? [{ key: newSkill.key, contentHash }] : [],
			),
			skippedNewSkills: [],
			reviewedWarnings: reviewed.value,
		});
		const description = result.updatedCount
			? [
					impactText(result),
					i18n.baseText('settings.context.skills.updates.publishedUnchanged'),
				].join(' ')
			: '';
		showMessage({
			type: 'success',
			dangerouslyUseHTMLString: false,
			title: [
				result.importedCount
					? i18n.baseText('settings.context.skills.updates.imported', {
							interpolate: { count: result.importedCount },
							adjustToNumber: result.importedCount,
						})
					: '',
				result.updatedCount
					? i18n.baseText('settings.context.skills.updates.success', {
							interpolate: { count: result.updatedCount },
							adjustToNumber: result.updatedCount,
						})
					: '',
			]
				.filter(Boolean)
				.join('; '),
			message: description,
		});
		emit('changed');
		saving.value = false;
		close();
	} catch (cause) {
		error.value = errorText(cause);
		if (cause instanceof ResponseError && cause.httpStatusCode === 409) await load();
	} finally {
		saving.value = false;
	}
}

async function hideNewSkill() {
	const update = focused.value;
	if (!update?.newSkill || saving.value) return;
	saving.value = true;
	hiding.value = true;
	error.value = '';
	try {
		await store.acceptSourceUpdates(props.source.id, {
			updates: [],
			newSkills: [],
			skippedNewSkills: [{ key: update.newSkill.key, contentHash: update.contentHash }],
			reviewedWarnings: false,
		});
		update.newSkill.skipped = true;
		if (selected.value.includes(update.skillId))
			selected.value = selected.value.filter((id) => id !== update.skillId);
		showMessage({
			type: 'success',
			title: i18n.baseText('settings.context.skills.updates.hiddenNew'),
		});
		emit('changed');
	} catch (cause) {
		error.value = errorText(cause);
		if (cause instanceof ResponseError && cause.httpStatusCode === 409) await load();
	} finally {
		saving.value = false;
		hiding.value = false;
	}
}
async function retry() {
	error.value = '';
	await load();
}

void load();
</script>

<template>
	<N8nDialog
		:open="true"
		:aria-description="
			isImport ? undefined : i18n.baseText('settings.context.skills.updates.description')
		"
		size="full"
		:container-class="$style.wide"
		:data-test-id="isImport ? 'skill-source-new-skills-dialog' : 'skill-source-updates-dialog'"
		@update:open="!$event && close()"
	>
		<SkillSourceDialogHeader
			:title="
				i18n.baseText(
					isImport
						? 'settings.context.skills.connect.title'
						: 'settings.context.skills.updates.title',
				)
			"
			:source-line="sourceLine"
		>
			<template v-if="isImport" #trailing>
				<SkillScopeBadge
					:skill="{ ...source, scope: source.projectId ? 'project' : 'instance' }"
					:label="scopeLabel"
				/>
			</template>
			<template v-if="commit || (loading && !isImport)" #details>
				<N8nLoading
					v-if="!commit"
					:class="$style.commitLoading"
					variant="text"
					data-test-id="skill-update-commit-loading"
				/>
				<div v-else :class="$style.commit" data-test-id="skill-update-commit">
					<N8nLink
						v-if="commit.webUrl"
						:href="commit.webUrl"
						:title="commitTitle"
						size="small"
						theme="text"
						:underline="false"
						:class="$style.commitLink"
						new-window
						>{{ commitTitle }}</N8nLink
					>
					<N8nText
						v-else
						size="small"
						color="text-light"
						:class="$style.commitLink"
						:title="commitTitle"
						>{{ commitTitle }}</N8nText
					>
					<N8nText
						v-if="commit.author || commitDate"
						size="small"
						color="text-light"
						:class="$style.commitDetails"
					>
						· {{ [commit.author, commitDate].filter(Boolean).join(' · ') }}
					</N8nText>
				</div>
			</template>
		</SkillSourceDialogHeader>
		<N8nDialogBody :class="$style.body">
			<N8nCallout v-if="isProtectedInstance" theme="info" data-test-id="skill-updates-protected">{{
				i18n.baseText('settings.context.skills.updates.protected')
			}}</N8nCallout>
			<N8nCallout v-if="error" theme="warning" data-test-id="skill-updates-error">
				{{ error }}
				<!-- With no list to review, the only way forward is to load it again. -->
				<template v-if="!loading && !updates.length" #trailingContent>
					<N8nButton
						variant="ghost"
						size="small"
						:label="i18n.baseText('generic.retry')"
						data-test-id="skill-updates-retry"
						@click="retry"
					/>
				</template>
			</N8nCallout>
			<SkillSourceReview
				v-if="loading || updates.length"
				v-model:selected="selected"
				:discovery="loading && !updates.length ? EMPTY_DISCOVERY : discovery"
				:loading="loading && !updates.length"
				:scope-label="scopeLabel"
				:disabled="saving || isProtectedInstance"
				:disabled-skill-keys="disabledImportKeys"
				@preview="previewKey = $event"
			>
				<template #row-trailing="{ skill }">
					<SkillDiffCount
						:class="$style.counts"
						:count="byId.get(skill.key)?.changes"
						:title="
							i18n.baseText('settings.context.skills.updates.lines', {
								interpolate: {
									added: byId.get(skill.key)?.changes.added ?? 0,
									removed: byId.get(skill.key)?.changes.removed ?? 0,
								},
							})
						"
						data-test-id="skill-update-counts"
					/>
				</template>
				<template #preview="{ skill }">
					<!-- The findings of the skill come with the list, so they show when the files fail to load. -->
					<SkillSourceFilesView
						:skill="{ ...(previewedSkill ?? skill), ...detail?.preview }"
						:loading="detailLoading"
						:diff-files="detail?.preview || focused?.newSkill ? undefined : (detail?.files ?? [])"
					>
						<template #footer>
							<N8nCallout
								v-if="detailError"
								theme="warning"
								data-test-id="skill-update-detail-error"
							>
								{{ detailError }}
								<template #trailingContent>
									<N8nButton
										variant="ghost"
										size="small"
										:label="i18n.baseText('generic.retry')"
										@click="loadPreview"
									/>
								</template>
							</N8nCallout>
							<N8nText
								v-if="detail && !focused?.newSkill && skill.check?.verdict !== 'blocked'"
								size="small"
								color="text-light"
								data-test-id="skill-update-impact"
							>
								{{ impact }}
								{{ i18n.baseText('settings.context.skills.updates.publishedUnchanged') }}
							</N8nText>
							<N8nCallout
								v-if="skill.check?.verdict === 'blocked' && !skill.check.findings.length"
								theme="danger"
								data-test-id="skill-update-blocked"
								>{{ i18n.baseText('settings.context.skills.updates.blocked') }}</N8nCallout
							>
							<div v-if="focused?.newSkill" :class="$style.detailActions">
								<N8nText v-if="!source.canImport" size="small" color="text-light">{{
									i18n.baseText('settings.context.skills.updates.importNotAllowed')
								}}</N8nText>
								<N8nText size="small" color="text-light">{{
									i18n.baseText('settings.context.skills.updates.newHint')
								}}</N8nText>
								<N8nButton
									variant="ghost"
									:loading="hiding"
									:disabled="saving || focused.newSkill.skipped"
									:label="
										i18n.baseText(
											focused.newSkill.skipped
												? 'settings.context.skills.updates.hiddenNew'
												: 'settings.context.skills.updates.hideNew',
										)
									"
									data-test-id="skill-new-hide"
									data-attr="skill-new-hide"
									@click="hideNewSkill"
								/>
							</div>
						</template>
					</SkillSourceFilesView>
				</template>
			</SkillSourceReview>
			<N8nText v-else-if="!error">{{
				i18n.baseText(
					isImport
						? 'settings.context.skills.newSkills.empty'
						: 'settings.context.skills.updates.empty',
				)
			}}</N8nText>
		</N8nDialogBody>
		<N8nDialogFooter :class="$style.footer">
			<N8nCheckbox
				v-if="needsReview"
				v-model="reviewed"
				:disabled="saving"
				:label="i18n.baseText('settings.context.skills.connect.check.reviewed')"
				data-test-id="skill-update-reviewed-warnings"
			/>
			<N8nButton
				variant="outline"
				:disabled="saving"
				:label="i18n.baseText('generic.cancel')"
				@click="close"
			/>
			<N8nButton
				:loading="saving && !hiding"
				:disabled="loading || saving || selectedUpdates.length === 0 || (needsReview && !reviewed)"
				:label="
					isImport
						? importLabel
						: i18n.baseText('settings.context.skills.updates.accept', {
								interpolate: { count: selectedUpdates.length },
								adjustToNumber: selectedUpdates.length,
							})
				"
				data-test-id="skill-updates-accept"
				@click="accept"
			/>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.body,
.detailActions {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.commitLoading {
	width: 40%;
}

.commit {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;
	color: var(--text-color--subtler);
}

.commitLink {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;

	&:hover {
		text-decoration: underline;
	}
}

.commitDetails {
	flex-shrink: 0;
}

/* The counts have the size of the skill name next to them. */
.counts {
	--skill-diff-count--font-size: var(--font-size--2xs);
}

.footer {
	align-items: center;
	flex-wrap: wrap;
	gap: var(--spacing--sm);
}

.detailActions {
	gap: var(--spacing--4xs);
	align-items: flex-start;
	padding-top: var(--spacing--xs);
	border-top: var(--border);
}
.wide {
	--dialog--max-width: min(1200px, calc(100dvw - var(--spacing--lg)));
}
</style>
