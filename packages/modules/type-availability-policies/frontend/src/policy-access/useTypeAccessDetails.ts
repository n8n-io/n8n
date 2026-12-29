import type { PolicyAction } from '@n8n/api-types';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { usePolicyAdminAccess } from '../composables/usePolicyAdminAccess';
import type { TypeAccessSnapshot } from './policyAccessState';
import { useRestrictReviewStore } from './restrict-review/restrict-review.store';
import type { RestrictedTypeKind } from '../type-availability-policies.constants';
import { TELEMETRY_POLICY_KIND } from '../type-availability-policies.telemetry';

type TypeAccessByKind = Record<
	RestrictedTypeKind,
	TypeAccessSnapshot<{ name: string; access: PolicyAction }> | null
>;

type TypeAccessTelemetryScope = { scope: 'instance' } | { scope: 'project'; project_id: string };

/**
 * The tab and the open access dialog of a policy page. Both live in the query, as
 * `?tab=<kind>&details=<type name>`, so a link can open them.
 */
export function useTypeAccessDetails({
	typeAccess,
	returnFocus,
	telemetryScope,
}: {
	/** The access that the page reads. The dialog of a type that it does not list closes. */
	typeAccess: TypeAccessByKind;
	/** Moves the focus to the row of the type whose dialog closed. */
	returnFocus: (name: string | undefined) => void;
	/** The policy page that the dialog opens on, for the event that reports the opening. */
	telemetryScope: () => TypeAccessTelemetryScope;
}) {
	const telemetry = useTelemetry();
	const route = useRoute();
	const router = useRouter();
	const { manageableKinds } = usePolicyAdminAccess();
	const restrictReview = useRestrictReviewStore();

	function queryWithoutDetails() {
		const { details: _closed, ...query } = route.query;
		return query;
	}

	const activeTab = computed<RestrictedTypeKind | undefined>({
		get: () => {
			const requested = route.query.tab;
			return manageableKinds.value.find((kind) => kind === requested) ?? manageableKinds.value[0];
		},
		set: (tab) => {
			// The open dialog belongs to the tab, so another tab closes it.
			void router.replace({ query: { ...queryWithoutDetails(), tab } });
		},
	});

	// A link without a tab names a node type. A link to a tab that the user cannot see opens nothing,
	// because the fallback tab is of another kind.
	const details = computed(() => {
		const { details: name, tab = 'node' } = route.query;
		return typeof name === 'string' && name && tab === activeTab.value
			? { kind: activeTab.value, name }
			: undefined;
	});

	// A name from the table or from a link reports only once a read of this visit lists the type.
	let detailsOpenedFromTable: string | undefined;

	function openDetails(name: string) {
		detailsOpenedFromTable = name;
		void router.replace({ query: { ...route.query, tab: activeTab.value, details: name } });
	}

	// The dialog's close focus runs after `details` no longer names it, so the close keeps the name.
	let closedType: string | undefined;

	function closeDetails() {
		closedType = details.value?.name;
		void router.replace({ query: queryWithoutDetails() });
	}

	// The dialog would return the focus later, to the element that had it when the dialog opened. A
	// change of access can take that row out of the filtered table by then, and a link has no such
	// element.
	function onDialogCloseAutoFocus(event: Event) {
		event.preventDefault();
		returnFocus(closedType);
	}

	// The server lists every type of a kind, so the dialog of a name that it does not list closes. The
	// access from an earlier visit can miss types installed since, so only a read of this visit decides.
	const accessBeforeVisit = { ...typeAccess };
	const readThisVisit = (kind: RestrictedTypeKind) =>
		typeAccess[kind] !== accessBeforeVisit[kind] ? typeAccess[kind] : null;

	const detailsTypeUnknown = computed(() => {
		if (!details.value) return false;
		const access = readThisVisit(details.value.kind);
		return !!access && !access.types.has(details.value.name);
	});

	let trackedDetails: string | undefined;

	watch(
		() => {
			if (!details.value) return undefined;
			const { kind, name } = details.value;
			return { kind, name, entry: readThisVisit(kind)?.types.get(name) };
		},
		(opened) => {
			if (!opened) {
				trackedDetails = undefined;
				// A dialog can close before the read lists its type, and the next opening can be a link.
				detailsOpenedFromTable = undefined;
				return;
			}
			const key = `${opened.kind}:${opened.name}`;
			if (key === trackedDetails || !opened.entry) return;
			trackedDetails = key;
			telemetry.track(TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_OPENED_TYPE_ACCESS_DIALOG, {
				kind: TELEMETRY_POLICY_KIND[opened.kind],
				type_name: opened.name,
				source: detailsOpenedFromTable === opened.name ? 'table' : 'link',
				current_access: opened.entry.access,
				...telemetryScope(),
			});
			detailsOpenedFromTable = undefined;
		},
		{ immediate: true },
	);

	watch(
		detailsTypeUnknown,
		(unknown) => {
			if (unknown) closeDetails();
		},
		{ immediate: true },
	);

	watch(
		() => details.value && `${details.value.kind}:${details.value.name}`,
		(next, previous) => {
			if (previous && next !== previous) restrictReview.cancelAll();
		},
	);

	return { activeTab, details, openDetails, closeDetails, onDialogCloseAutoFocus };
}
