/**
 * DESIGN PREVIEW ONLY. The state of the Inbox preview: the mock items, the filters by project and by
 * workflow or agent (kept in the route query), and the items that the preview closed.
 */
import { i18n } from '@n8n/i18n';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import {
	FINDING_QUERY,
	PROJECT_FILTER_QUERY,
	SHOW_INBOX_FINDINGS_PREVIEW,
	SOURCE_FILTER_QUERY,
	SOURCE_MODEL_QUERY,
	SOURCE_NAME_QUERY,
	inboxFindings,
	isFinding,
	projectIdOf,
	sourceKey,
	sourceLabel,
	type InboxFinding,
	type InboxListEntry,
} from './inboxFindings';

function queryValue(value: unknown): string | undefined {
	return typeof value === 'string' && value.length > 0 ? value : undefined;
}

// Module state, so a closed preview item stays closed while you move around the app.
const closedIds = reactive(new Set<string>());
const projectNames = ref<Record<string, string>>({});
let projectNamesRequested = false;

export function useInboxFindingsPreview() {
	const route = useRoute();
	const router = useRouter();
	const rootStore = useRootStore();
	const enabled = SHOW_INBOX_FINDINGS_PREVIEW;

	if (enabled && !projectNamesRequested) {
		projectNamesRequested = true;
		makeRestApiRequest<Array<{ id: string; name: string | null; type?: string }>>(
			rootStore.restApiContext,
			'GET',
			'/projects/my-projects',
		)
			.then((projects) => {
				// A personal project is named after its owner, with the email. "Personal" reads better.
				projectNames.value = Object.fromEntries(
					projects.map(({ id, name, type }) => [
						id,
						type === 'personal' ? i18n.baseText('projects.menu.personal') : (name ?? ''),
					]),
				);
			})
			.catch(() => {
				projectNamesRequested = false;
			});
	}

	const projectFilter = computed(() => queryValue(route.query[PROJECT_FILTER_QUERY]));
	const sourceFilter = computed(() => queryValue(route.query[SOURCE_FILTER_QUERY]));
	const selectedFindingId = computed(() => queryValue(route.query[FINDING_QUERY]));

	/** The agent that a link from its Improve tab names. */
	const linkedAgent = computed(() => {
		const source = sourceFilter.value;
		const name = queryValue(route.query[SOURCE_NAME_QUERY]);
		if (!source?.startsWith('agent:') || !name) return undefined;
		return {
			id: source.slice('agent:'.length),
			name,
			projectId: projectFilter.value,
			model: queryValue(route.query[SOURCE_MODEL_QUERY]),
		};
	});

	const findings = computed<InboxFinding[]>(() => {
		if (!enabled) return [];
		return inboxFindings(linkedAgent.value).map((finding) => ({
			...finding,
			state: closedIds.has(finding.id) ? 'closed' : finding.state,
			projectName: finding.projectName || projectNames.value[finding.projectId] || '',
		}));
	});

	function projectName(entry: InboxListEntry) {
		if (isFinding(entry)) return entry.projectName;
		const id = projectIdOf(entry);
		return id ? projectNames.value[id] : undefined;
	}

	function matches(entry: InboxListEntry) {
		if (projectFilter.value && projectIdOf(entry) !== projectFilter.value) return false;
		if (sourceFilter.value && sourceKey(entry) !== sourceFilter.value) return false;
		return true;
	}

	/** Options for both filters, from every item that the Inbox loaded. */
	function filterOptions(entries: InboxListEntry[]) {
		const projects = new Map<string, string>();
		const sources = new Map<string, { label: string; icon: 'workflow' | 'bot' }>();
		for (const entry of entries) {
			const id = projectIdOf(entry);
			if (id) projects.set(id, projectName(entry) || id);
			const key = sourceKey(entry);
			const label = sourceLabel(entry);
			if (key && label) sources.set(key, { label: label.name, icon: label.icon });
		}
		// A filter from a link stays shown, also when nothing matches it.
		if (projectFilter.value && !projects.has(projectFilter.value)) {
			projects.set(projectFilter.value, projectNames.value[projectFilter.value] ?? '');
		}
		return {
			projects: [...projects].map(([value, label]) => ({ value, label })),
			sources: [...sources].map(([value, { label, icon }]) => ({ value, label, icon })),
		};
	}

	function setFilter(
		key: typeof PROJECT_FILTER_QUERY | typeof SOURCE_FILTER_QUERY,
		value?: string,
	) {
		const query = { ...route.query, [key]: value || undefined };
		if (key === SOURCE_FILTER_QUERY) {
			delete query[SOURCE_NAME_QUERY];
			delete query[SOURCE_MODEL_QUERY];
		}
		void router.replace({ query });
	}

	function clearFilters() {
		const query = { ...route.query };
		for (const key of [
			PROJECT_FILTER_QUERY,
			SOURCE_FILTER_QUERY,
			SOURCE_NAME_QUERY,
			SOURCE_MODEL_QUERY,
		]) {
			delete query[key];
		}
		void router.replace({ query });
	}

	function close(id: string) {
		closedIds.add(id);
	}

	return {
		enabled,
		findings,
		projectFilter,
		sourceFilter,
		selectedFindingId,
		projectName,
		matches,
		filterOptions,
		setFilter,
		clearFilters,
		close,
	};
}
