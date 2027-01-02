import { i18n } from '@n8n/i18n';
import {
	PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
	PERSONAL_SELF_HEALING_VIEW,
	SELF_HEALING_CONFIGURATION_VIEW,
	type SelfHealingLocation,
} from '@n8n/frontend-constants/self-healing';
import { defineFrontendModule } from '@n8n/frontend-module-sdk';
import type { LocationQuery, RouteLocationNormalized } from 'vue-router';
import { VIEWS } from '@n8n/frontend-constants/views';
import { INSTANCE_AI_MODALS } from './modals';
import {
	INSTANCE_AI_VIEW,
	INSTANCE_AI_THREAD_VIEW,
	INSTANCE_AI_THREAD_SESSION_VIEW,
	INSTANCE_AI_SETTINGS_VIEW,
	INSTANCE_AI_NEW_VIEW,
	INSTANCE_AI_THREADS_VIEW,
	INSTANCE_AI_SOURCE_QUERY,
} from './constants';
import {
	ensurePersonalProjectId,
	provisionLaunchedThread,
	provisionOnboardingThread,
	type InstanceAiOnboardingLaunch,
} from './composables/useInstanceAiHandoff';
// Experiment cleanup: remove with openWorkflowInAssistant.
import { launchWorkflowThread } from '@/experiments/openWorkflowInAssistant/launchWorkflowThread';
// Experiment cleanup: remove with openWorkflowInAssistant.
import { useOpenWorkflowInAssistantStore } from '@/experiments/openWorkflowInAssistant/stores/openWorkflowInAssistant.store';
// Experiment cleanup (158_build_manually_by_default)
import { resolveFirstLanding } from '@/experiments/buildManuallyByDefault/landing';
// EOF Experiment cleanup
// Experiment cleanup (151_force_first_workflow)
import { FORCE_FIRST_WORKFLOW_ROUTE } from '@/experiments/forceFirstWorkflow/constants';
import { useForceFirstWorkflowStore } from '@/experiments/forceFirstWorkflow/stores/forceFirstWorkflow.store';
// EOF Experiment cleanup
import {
	useInstanceAiAvailable,
	useInstanceAiReady,
} from './composables/useInstanceAiAvailability';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useCloudPlanStore } from '@n8n/stores/cloudPlan.store';
import { canManageInstanceAi } from './instanceAiPermissions';

/**
 * The settings page renders its sections only for a viewer who can manage
 * Instance AI. Everybody else gets a page with nothing but its header. The one
 * exception is the default editor row, which the openWorkflowInAssistant
 * experiment adds for members in its treatment group. The sidebar entry and the
 * route use the same gate, so n8n does not offer or serve an empty page.
 *
 * Experiment cleanup: drop the treatment term with openWorkflowInAssistant.
 */
function hasInstanceAiSettingsContent(): boolean {
	if (canManageInstanceAi()) return true;

	// The view drops the default editor row while the assistant is off — it shows
	// the empty state instead — so the row is the member's only reason to visit.
	// A member never loads the admin settings, so `enabled` on the module
	// settings is the flag the view falls back to for them.
	const isAssistantEnabled = useSettingsStore().moduleSettings['instance-ai']?.enabled === true;

	return isAssistantEnabled && useOpenWorkflowInAssistantStore().isTreatment;
}

/** `?team=` on the onboarding handoff URL answers the survey's team question, on any deployment. */
const ONBOARDING_TEAM_QUERY = 'team';

/**
 * The team question of the n8n Cloud signup survey: from the URL when it carries one (a test
 * run, or a handoff that passes it), otherwise from the cloud account. Only n8n Cloud has one;
 * elsewhere the onboarding card asks the team itself.
 */
async function readSignupSurvey(
	query: LocationQuery,
): Promise<InstanceAiOnboardingLaunch | undefined> {
	const teamFromUrl = query[ONBOARDING_TEAM_QUERY];
	if (typeof teamFromUrl === 'string' && teamFromUrl) {
		return { survey: { what_team_are_you_on: teamFromUrl }, surveySource: 'url' };
	}
	if (!useSettingsStore().isCloudDeployment) return undefined;
	const cloudPlanStore = useCloudPlanStore();
	// Idempotent; a failed fetch leaves the account empty and logs a warning.
	await cloudPlanStore.initialize();
	const team = cloudPlanStore.currentUserCloudInfo?.information?.what_team_are_you_on;
	return typeof team === 'string' && team
		? { survey: { what_team_are_you_on: team }, surveySource: 'cloud' }
		: undefined;
}

const InstanceAiView = async () => await import('./InstanceAiView.vue');
const InstanceAiEmptyView = async () => await import('./InstanceAiEmptyView.vue');
const InstanceAiThreadRouteView = async () => await import('./InstanceAiThreadRouteView.vue');
const InstanceAiThreadsView = async () => await import('./InstanceAiThreadsView.vue');
const AssistantAgentSessionView = async () =>
	await import('./assistantAgent/AssistantAgentSessionView.vue');
const SettingsInstanceAiView = async () => await import('./views/SettingsInstanceAiView.vue');

const SelfHealingConfigView = async () =>
	(await import('@n8n/frontend-module-self-healing')).SelfHealingConfigView;

function selfHealingGuard(location: SelfHealingLocation) {
	return async (to: RouteLocationNormalized) => {
		const { canOpenSelfHealingRoute } = await import(
			'@/features/collaboration/projects/projects.utils'
		);
		return (await canOpenSelfHealingRoute(to.params.projectId, location))
			? true
			: { name: VIEWS.HOMEPAGE };
	};
}

export const InstanceAiModule = defineFrontendModule({
	id: 'instance-ai',
	name: 'n8n Assistant',
	description: 'Chat with your n8n instance.',
	icon: 'n8n-assistant',
	routes: [
		{
			path: 'settings/self-healing/:configurationId',
			name: SELF_HEALING_CONFIGURATION_VIEW,
			component: SelfHealingConfigView,
			props: true,
			meta: { projectRoute: true },
			beforeEnter: selfHealingGuard('projectSettings'),
		},
		// The personal project kept self-healing in its own tab. It is on the settings page
		// now, like in other projects, so the old links go there.
		{
			path: 'self-healing',
			name: PERSONAL_SELF_HEALING_VIEW,
			redirect: (to) => ({
				name: VIEWS.PROJECT_SETTINGS,
				params: { projectId: to.params.projectId, section: 'self-healing' },
			}),
			meta: { projectRoute: true },
		},
		{
			path: 'self-healing/:configurationId',
			name: PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
			redirect: (to) => ({
				name: SELF_HEALING_CONFIGURATION_VIEW,
				params: {
					projectId: to.params.projectId,
					configurationId: to.params.configurationId,
				},
				query: to.query,
			}),
			meta: { projectRoute: true },
		},
		{
			path: '/assistant',
			component: InstanceAiView,
			beforeEnter: () => (useInstanceAiAvailable().value ? true : { name: VIEWS.HOMEPAGE }),
			meta: {
				layout: 'instanceAi',
				middleware: ['authenticated', 'custom'],
			},
			children: [
				{
					name: INSTANCE_AI_NEW_VIEW,
					path: 'new',
					component: InstanceAiEmptyView,
					beforeEnter: async (to) => {
						// Experiment cleanup: remove with openWorkflowInAssistant.
						const workflowRedirect = await launchWorkflowThread(to.query);
						if (workflowRedirect) return workflowRedirect;

						// Numeric ids only, so a crafted URL can't inject prompt text.
						const raw = to.query.templateId;
						if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
							return { name: INSTANCE_AI_VIEW };
						}
						const templateId = raw;

						// Same canonical gate as the button and website beacon, so the guard
						// never refuses an entry point they advertise. Whoever can't use
						// the assistant — including an admin who hasn't finished setup, since
						// the launched thread sends its kickoff on arrival — still gets the
						// template.
						if (!useInstanceAiReady().value) {
							return { name: VIEWS.TEMPLATE_SETUP, params: { id: templateId } };
						}

						// Threads are project-bound; deep links launch into the personal project.
						const projectId = await ensurePersonalProjectId();
						if (!projectId) {
							return { name: INSTANCE_AI_VIEW };
						}

						// The thread view sends the stashed kickoff after it hydrates, so the
						// guard never races the runtime.
						const threadId = await provisionLaunchedThread(
							projectId,
							{
								message: i18n.baseText('instanceAi.launch.templateById.message', {
									interpolate: { id: templateId },
								}),
								authorship: { kind: 'prefill', prefillType: 'template_adjustment' },
							},
							{ source: 'website-template', origin: 'external', sourceContext: { templateId } },
						);
						if (!threadId) {
							return { name: INSTANCE_AI_VIEW };
						}

						// Redirect with no query → URL cleared, back-button won't re-fire this.
						return { name: INSTANCE_AI_THREAD_VIEW, params: { threadId } };
					},
				},
				{
					name: INSTANCE_AI_VIEW,
					path: '',
					component: InstanceAiEmptyView,
					// n8n Cloud sends a new signup to `/assistant?source=onboarding` after its survey.
					// The onboarding thread opens with the greeting and the first question card in
					// place, so the guard creates it with the survey and lands on it. `&team=Sales`
					// answers the team question from the URL, so one account can run it again.
					beforeEnter: async (to) => {
						if (to.query[INSTANCE_AI_SOURCE_QUERY] !== 'onboarding') return true;
						// Experiment cleanup (151_force_first_workflow)
						// The read starts before the first-landing check below, which can take 2 s. The trial
						// intro modal waits while it runs.
						const forceFirstWorkflowStore = useForceFirstWorkflowStore();
						const eligibilityRead = forceFirstWorkflowStore.loadEligibility();
						// EOF Experiment cleanup
						// Experiment cleanup (158_build_manually_by_default)
						// The canvas arms replace this landing, so they get no onboarding thread.
						// The redirect drops the query, so the back button creates none later.
						if (await resolveFirstLanding('onboarding_link')) {
							// Experiment cleanup (151_force_first_workflow): the user does not go to the flow.
							forceFirstWorkflowStore.discardEligibility();
							// EOF Experiment cleanup
							return { name: VIEWS.NEW_WORKFLOW };
						}
						// EOF Experiment cleanup
						// Experiment cleanup (151_force_first_workflow)
						// An eligible treatment user builds one first workflow before the assistant.
						// The flow ends in the assistant, so whoever cannot use it yet keeps the old path.
						if (useInstanceAiReady().value) {
							await eligibilityRead;
							forceFirstWorkflowStore.trackExposure();
							if (forceFirstWorkflowStore.shouldForceFlow)
								return { path: FORCE_FIRST_WORKFLOW_ROUTE };
						} else {
							forceFirstWorkflowStore.discardEligibility();
						}
						// EOF Experiment cleanup
						// Whoever cannot use the assistant yet lands on the empty view and its setup.
						const projectId = useInstanceAiReady().value ? await ensurePersonalProjectId() : null;
						const threadId = projectId
							? await provisionOnboardingThread(projectId, await readSignupSurvey(to.query))
							: null;
						// Both redirects drop the query, so the back button creates no second thread.
						return threadId
							? { name: INSTANCE_AI_THREAD_VIEW, params: { threadId } }
							: { name: INSTANCE_AI_VIEW };
					},
				},
				{
					name: INSTANCE_AI_THREADS_VIEW,
					path: 'history',
					component: InstanceAiThreadsView,
				},
				{
					name: INSTANCE_AI_THREAD_VIEW,
					path: ':threadId',
					component: InstanceAiThreadRouteView,
					props: true,
				},
				{
					name: INSTANCE_AI_THREAD_SESSION_VIEW,
					path: ':threadId/session',
					component: AssistantAgentSessionView,
					props: true,
				},
			],
		},
		// Permanent redirects from the legacy `/instance-ai` path to `/assistant`.
		{
			path: '/instance-ai',
			redirect: (to) => ({ name: INSTANCE_AI_VIEW, query: to.query, hash: to.hash }),
		},
		{
			path: '/instance-ai/:threadId',
			redirect: (to) => ({
				name: INSTANCE_AI_THREAD_VIEW,
				params: { threadId: to.params.threadId },
				query: to.query,
				hash: to.hash,
			}),
		},
		{
			path: 'assistant',
			name: INSTANCE_AI_SETTINGS_VIEW,
			component: SettingsInstanceAiView,
			beforeEnter: () => (hasInstanceAiSettingsContent() ? true : { name: VIEWS.HOMEPAGE }),
			meta: {
				layout: 'settings',
				middleware: ['authenticated', 'rbac', 'custom'],
				middlewareOptions: {
					// `beforeEnter` is the gate that matters. Keep `instanceAi:message`
					// here, because a member in the openWorkflowInAssistant treatment
					// must also pass this check to reach their default editor row.
					rbac: {
						scope: ['instanceAi:message', 'instanceAi:manage'],
					},
				},
				telemetry: {
					pageCategory: 'settings',
				},
			},
		},
		// Permanent redirect from the legacy `/settings/instance-ai` path.
		{
			path: 'instance-ai',
			redirect: (to) => ({ name: INSTANCE_AI_SETTINGS_VIEW, query: to.query, hash: to.hash }),
			meta: {
				telemetry: {
					pageCategory: 'settings',
				},
			},
		},
		// Permanent redirect from the removed `/settings/assistant/credentials` page.
		{
			path: 'assistant/credentials',
			redirect: (to) => ({ name: INSTANCE_AI_SETTINGS_VIEW, query: to.query, hash: to.hash }),
			meta: {
				telemetry: {
					pageCategory: 'settings',
				},
			},
		},
	],
	projectTabs: {
		overview: [],
		project: [],
	},
	resources: [],
	modals: INSTANCE_AI_MODALS,
	pushHandlers: {
		// Credits are instance-level state, so the module owns this push type through
		// the SDK registry instead of a view-scoped store listener. The store is
		// imported lazily so it stays out of the startup bundle.
		updateInstanceAiCredits: async (event) => {
			const { useAssistantCreditsStore } = await import('./assistantCredits.store');
			useAssistantCreditsStore().setCredits(event.data);
			// A claim also carries the running total of its thread. Each runtime keeps the
			// totals of its own threads. A tab cannot always tell the runtime of a thread
			// (a new thread can open from a launch marker only), so both stores get the
			// total. The current Assistant store ignores a thread that it does not hold.
			const perThread = event.data.creditsPerThread;
			if (!perThread) return;
			const [{ useAssistantAgentThreadsStore }, { useInstanceAiStore }] = await Promise.all([
				import('./assistantAgent/assistantAgentThreads.store'),
				import('./instanceAi.store'),
			]);
			const { threadId, totalCreditsUsed } = perThread;
			useAssistantAgentThreadsStore().setThreadCreditsUsed(threadId, totalCreditsUsed);
			useInstanceAiStore().setThreadCreditsUsed(threadId, totalCreditsUsed);
		},
		// Title generation stores the title of a new thread while its first turn
		// runs. The push lets the lists show it at once. The store ignores
		// threads of other agents.
		agentThreadTitleUpdated: async (event) => {
			const { useAssistantAgentThreadsStore } = await import(
				'./assistantAgent/assistantAgentThreads.store'
			);
			useAssistantAgentThreadsStore().applyGeneratedTitle(event.data);
		},
		instanceAiMcpToolCallFailed: async (event) => {
			const { useInstanceAiMcpStore } = await import('./instanceAiMcp.store');
			useInstanceAiMcpStore().handleToolCallFailed(event.data.connectionId);
		},
	},
	settingsPages: [
		{
			id: 'settings-instance-ai',
			order: 20,
			section: 'ai',
			icon: 'n8n-assistant',
			label: i18n.baseText('settings.n8nAgent'),
			position: 'top',
			route: { to: { name: INSTANCE_AI_SETTINGS_VIEW } },
			get available() {
				return hasInstanceAiSettingsContent();
			},
		},
	],
});
