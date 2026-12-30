<script setup lang="ts">
import type { TeamProjectTypeAccess } from '@n8n/api-types';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nDialogFooter,
	N8nIcon,
	N8nInput,
	N8nSegmentControl,
	N8nSpinner,
	N8nTableBase,
	N8nText,
	type IconName,
	type TextColor,
} from '@n8n/design-system';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { matchesAllTerms } from '@n8n/utils/search/matches-all-terms';
import { computed, ref } from 'vue';
import { RouterLink } from 'vue-router';

import { useInstancePolicy } from './useInstancePolicy';
import ProjectPolicyIcon from '../components/ProjectPolicyIcon.vue';
import { useProjectPolicies } from '../composables/useProjectPolicies';
import { ACCESS_ICON, ACCESS_LABEL_KEY } from '../policy-access/accessDisplay';
import { useTypeProjectAccess } from '../policy-access/useTypeProjectAccess';
import {
	PROJECT_POLICY_VIEW,
	type RestrictedTypeKind,
} from '../type-availability-policies.constants';

const props = defineProps<{
	kind: RestrictedTypeKind;
	typeName: string;
	typeLabel: string;
}>();

const open = defineModel<boolean>('open', { default: false });

type Segment = 'all' | 'restricted' | 'allowed';

// From this many projects, a search box helps to find one.
const SEARCH_FROM = 8;

/**
 * The access of a project row. A project that follows a type that projects decide, without opting
 * in, is restricted by default.
 */
type RowStatus = TeamProjectTypeAccess['access'] | 'byDefault';

const STATUS: Record<
	RowStatus,
	{ label: BaseTextKey; icon: { icon: IconName; color: TextColor } }
> = {
	allow: { label: ACCESS_LABEL_KEY.allow, icon: ACCESS_ICON.allow },
	deny: { label: ACCESS_LABEL_KEY.deny, icon: ACCESS_ICON.deny },
	byDefault: {
		label: 'typeAvailabilityPolicies.instancePolicy.projects.dialog.access.byDefault',
		icon: ACCESS_ICON.delegate,
	},
};

const statusOf = ({ access, source }: TeamProjectTypeAccess): RowStatus =>
	access === 'deny' && source === 'instance' ? 'byDefault' : access;

const TITLE_KEY: Record<RestrictedTypeKind, BaseTextKey> = {
	node: 'typeAvailabilityPolicies.instancePolicy.projects.dialog.title.node',
	credential: 'typeAvailabilityPolicies.instancePolicy.projects.dialog.title.credential',
};

const i18n = useI18n();
const telemetry = useTelemetry();
const instancePolicy = useInstancePolicy();
const typeAccess = useTypeProjectAccess();
// Only to know which projects have a policy, for the telemetry of a click on a project.
const projectPolicies = useProjectPolicies();
void projectPolicies.load();

const segment = ref<Segment>('all');
const search = ref('');

// The page mounts the dialog for one type, and the dialog is modal, so the type does not change.
typeAccess.picked.value = { kind: props.kind, name: props.typeName, displayName: props.typeLabel };

const state = computed(() => typeAccess.column.value?.state ?? 'loading');

function retry() {
	void typeAccess.refresh();
}

// The event counts the policies that exist, as on the landing page. A project without a policy,
// or a click before the list loads, reports nothing.
function onOpenProject(projectId: string) {
	const project = projectPolicies.projects.value?.find(
		(candidate) => candidate.projectId === projectId,
	);
	if (!project?.hasPolicy) return;
	telemetry.track(
		TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_OPENED_PROJECT_TYPE_AVAILABILITY_POLICY,
		{
			project_id: projectId,
			source: 'type_projects',
		},
	);
}

const collator = new Intl.Collator();

// The page read the project names already. A project added since that read has no name yet, so
// it shows after the page reads again.
const rows = computed(() =>
	[...(typeAccess.column.value?.projects.values() ?? [])]
		.flatMap((entry) => {
			const project = instancePolicy.projectOf(props.kind, entry.projectId);
			return project ? [{ ...project, access: entry.access, status: statusOf(entry) }] : [];
		})
		.sort(
			(a, b) =>
				Number(a.access === 'allow') - Number(b.access === 'allow') ||
				collator.compare(a.name, b.name),
		),
);

const restrictedCount = computed(() => rows.value.filter((row) => row.access === 'deny').length);
const allowedCount = computed(() => rows.value.length - restrictedCount.value);
const instanceAccess = computed(() => typeAccess.column.value?.instance);

const summary = computed(() => {
	const total = rows.value.length;
	if (instanceAccess.value === 'deny') {
		return i18n.baseText(
			'typeAvailabilityPolicies.instancePolicy.projects.dialog.summary.instance',
			{
				adjustToNumber: total,
				interpolate: { total: String(total) },
			},
		);
	}

	const restricted = restrictedCount.value;
	if (restricted === 0) {
		return i18n.baseText('typeAvailabilityPolicies.instancePolicy.projects.dialog.summary.none');
	}

	const headline =
		restricted === total && total > 1
			? i18n.baseText('typeAvailabilityPolicies.instancePolicy.projects.dialog.summary.all', {
					interpolate: { total: String(total) },
				})
			: i18n.baseText('typeAvailabilityPolicies.instancePolicy.projects.dialog.summary.some', {
					adjustToNumber: total,
					interpolate: { count: String(restricted), total: String(total) },
				});

	const others =
		allowedCount.value > 0
			? i18n.baseText('typeAvailabilityPolicies.instancePolicy.projects.dialog.others.allowed', {
					adjustToNumber: allowedCount.value,
					interpolate: { count: String(allowedCount.value) },
				})
			: instanceAccess.value === 'delegate'
				? i18n.baseText(
						'typeAvailabilityPolicies.instancePolicy.projects.dialog.others.noneAllowed',
					)
				: null;
	if (others === null) return headline;

	// One string, so a language can order the two sentences, and join them, its own way.
	return i18n.baseText(
		'typeAvailabilityPolicies.instancePolicy.projects.dialog.summary.withOthers',
		{
			interpolate: { headline, others },
		},
	);
});

// The segment shows the count after the name, in a lighter text. The label, which names the
// segment for a screen reader, holds both.
const segmentOption = (value: Segment, name: string, count: number) => ({
	value,
	label: i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.filter.option', {
		interpolate: { label: name, count },
	}),
	data: { name, count },
});

const segmentOptions = computed(() => [
	segmentOption(
		'all',
		i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.filter.all'),
		rows.value.length,
	),
	segmentOption('restricted', i18n.baseText(ACCESS_LABEL_KEY.deny), restrictedCount.value),
	segmentOption('allowed', i18n.baseText(ACCESS_LABEL_KEY.allow), allowedCount.value),
]);

const showSearch = computed(() => rows.value.length >= SEARCH_FROM);

const visibleRows = computed(() =>
	rows.value.filter(
		(row) =>
			(segment.value === 'all' || (segment.value === 'restricted') === (row.access === 'deny')) &&
			matchesAllTerms(search.value, [row.name]),
	),
);

const emptyText = computed(() => {
	const query = search.value.trim();
	const name = props.typeLabel;
	if (query) {
		return i18n.baseText('typeAvailabilityPolicies.instancePolicy.projects.dialog.empty.search', {
			interpolate: { query },
		});
	}
	// A segment is empty only when the other one holds every project, unless there is no project.
	if (rows.value.length === 0 || segment.value === 'all') {
		return i18n.baseText(
			'typeAvailabilityPolicies.instancePolicy.projects.dialog.empty.noProjects',
		);
	}
	if (segment.value === 'restricted') {
		return i18n.baseText(
			'typeAvailabilityPolicies.instancePolicy.projects.dialog.empty.restricted',
			{ interpolate: { name } },
		);
	}
	return i18n.baseText(
		instanceAccess.value === 'delegate'
			? 'typeAvailabilityPolicies.instancePolicy.projects.dialog.empty.allowed.delegate'
			: 'typeAvailabilityPolicies.instancePolicy.projects.dialog.empty.allowed',
		{ interpolate: { name } },
	);
});

const personalNote = computed(() =>
	i18n.baseText(
		instanceAccess.value === 'allow'
			? 'typeAvailabilityPolicies.instancePolicy.projects.dialog.personal.allowed'
			: 'typeAvailabilityPolicies.instancePolicy.projects.dialog.personal.restricted',
		{ interpolate: { name: props.typeLabel } },
	),
);
</script>

<template>
	<N8nDialog
		v-model:open="open"
		:header="i18n.baseText(TITLE_KEY[kind], { interpolate: { name: typeLabel } })"
		size="xlarge"
		data-test-id="type-projects-dialog"
	>
		<N8nDialogBody :class="$style.body">
			<N8nText
				v-if="state === 'failed'"
				tag="p"
				color="danger"
				:class="$style.failed"
				data-test-id="type-projects-load-failed"
			>
				{{ i18n.baseText('typeAvailabilityPolicies.instancePolicy.projects.dialog.loadFailed') }}
				<N8nButton variant="ghost" size="small" data-test-id="type-projects-retry" @click="retry">
					{{ i18n.baseText('generic.retry') }}
				</N8nButton>
			</N8nText>
			<div
				v-else-if="state === 'loading'"
				:class="$style.loading"
				data-test-id="type-projects-loading"
			>
				<N8nSpinner type="dots" />
			</div>
			<template v-else>
				<N8nDialogDescription data-test-id="type-projects-summary">
					{{ summary }}
				</N8nDialogDescription>
				<div :class="$style.toolbar">
					<N8nSegmentControl
						v-model="segment"
						:options="segmentOptions"
						size="xlarge"
						data-test-id="type-projects-segments"
					>
						<template #option="{ data }">
							<span :class="$style.segment">
								{{ data?.name }}
								<span :class="$style.segmentCount">{{ data?.count }}</span>
							</span>
						</template>
					</N8nSegmentControl>
					<N8nInput
						v-if="showSearch"
						v-model="search"
						:class="$style.search"
						size="large"
						:placeholder="
							i18n.baseText('typeAvailabilityPolicies.instancePolicy.projects.dialog.search')
						"
						clearable
						data-test-id="type-projects-search"
					>
						<template #prefix>
							<N8nIcon icon="search" />
						</template>
					</N8nInput>
				</div>
				<!-- About eight rows show before the table scrolls, as in the design. -->
				<N8nTableBase v-if="visibleRows.length > 0" :max-displayed-rows="8">
					<thead>
						<tr>
							<th scope="col">{{ i18n.baseText('generic.project') }}</th>
							<th scope="col" :class="$style.accessColumn">
								{{ i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.access') }}
							</th>
						</tr>
					</thead>
					<tbody>
						<tr
							v-for="row in visibleRows"
							:key="row.projectId"
							:data-test-id="`type-projects-row-${row.projectId}`"
						>
							<td>
								<span :class="$style.project">
									<ProjectPolicyIcon :icon="row.icon" size="small" />
									<RouterLink
										:to="{ name: PROJECT_POLICY_VIEW, params: { teamProjectId: row.projectId } }"
										:class="$style.projectName"
										:title="row.name"
										@click="onOpenProject(row.projectId)"
									>
										{{ row.name }}
									</RouterLink>
								</span>
							</td>
							<td :class="$style.accessColumn">
								<span :class="$style.access">
									<N8nIcon v-bind="STATUS[row.status].icon" size="small" />
									<N8nText>{{ i18n.baseText(STATUS[row.status].label) }}</N8nText>
								</span>
							</td>
						</tr>
					</tbody>
				</N8nTableBase>
				<N8nText
					v-else
					tag="p"
					color="text-light"
					role="status"
					:class="$style.empty"
					data-test-id="type-projects-empty"
				>
					{{ emptyText }}
				</N8nText>
				<N8nText tag="p" size="small" color="text-light" data-test-id="type-projects-personal">
					{{ personalNote }}
				</N8nText>
			</template>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton variant="solid" data-test-id="type-projects-done" @click="open = false">
				{{ i18n.baseText('generic.done') }}
			</N8nButton>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.failed {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.loading {
	display: flex;
	justify-content: center;
	padding: var(--spacing--lg);
}

.toolbar {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
}

.segment {
	display: inline-flex;
	align-items: baseline;
	gap: var(--spacing--3xs);
}

.segmentCount {
	color: var(--color--text--tint-1);
	font-size: var(--font-size--2xs);
	font-variant-numeric: tabular-nums;
}

.search {
	flex: 1;
	min-width: 0;
}

.accessColumn {
	/* As narrow as its widest label, which stays on one line. */
	width: 1%;
	white-space: nowrap;
}

.project,
.access {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;
}

.projectName {
	overflow: hidden;
	font-size: var(--font-size--sm);
	color: var(--color--text--shade-1);
	text-overflow: ellipsis;
	white-space: nowrap;

	&:hover {
		color: var(--color--primary);
		text-decoration: underline;
	}
}

.empty {
	padding: var(--spacing--sm);
	border: var(--border);
	border-radius: var(--radius);
}
</style>
