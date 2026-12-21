import { createPinia, disposePinia, getActivePinia, setActivePinia } from 'pinia';
import { reactive } from 'vue';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { MCP_TRIAL_EXPERIMENT as EXPERIMENT } from '@/app/constants/experiments';
import { useMcpTrialStore } from './mcpTrial.store';

const mocks = vi.hoisted(() => ({
	request: vi.fn(),
	track: vi.fn(),
	setEligible: vi.fn(),
	expose: vi.fn(),
	push: vi.fn(),
	open: vi.fn(),
	getPlan: vi.fn(),
	data: {
		variant: 'variant' as string | boolean,
		isInstanceOwner: true,
		isCloudDeployment: true,
		hasCloudPlan: true,
		currentUser: { id: 'owner' },
		moduleSettings: { mcp: { mcpAccessEnabled: true } },
	},
}));
vi.mock('@n8n/stores/cloudPlan.store', () => ({
	useCloudPlanStore: () =>
		reactive({
			...mocks.data,
			currentPlanData: { metadata: { group: 'trial' } },
			getOwnerCurrentPlan: mocks.getPlan,
		}),
}));
vi.mock('@n8n/stores/users.store', () => ({ useUsersStore: () => reactive(mocks.data) }));
vi.mock('@n8n/stores/settings.store', () => ({ useSettingsStore: () => reactive(mocks.data) }));
vi.mock('@n8n/stores/useRootStore', () => ({ useRootStore: () => ({ restApiContext: {} }) }));
vi.mock('@n8n/rest-api-client/utils', () => ({ makeRestApiRequest: mocks.request }));
vi.mock('@n8n/composables/useTelemetry', () => ({ useTelemetry: () => ({ track: mocks.track }) }));
vi.mock('@/app/stores/posthog.store', () => ({
	usePostHog: () => ({
		setExperimentEligible: mocks.setEligible,
		trackExposure: mocks.expose,
		getVariant: (name: string) =>
			name === EXPERIMENT.name ? reactive(mocks.data).variant : undefined,
	}),
}));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@n8n/frontend-module-mcp', () => ({
	MCP_SETTINGS_VIEW: 'mcp',
	useMCPStore: () => ({ openConnectPopover: mocks.open }),
}));

const assigned = {
	status: 'assigned',
	eligibleAt: 100,
	hasUsedMcp: false,
	hasConnectedClient: false,
	canUsePrompt: false,
};
const connected = { ...assigned, hasConnectedClient: true, canUsePrompt: true };
describe('Trial MCP discovery', () => {
	beforeEach(() => {
		vi.resetAllMocks();
		localStorage.clear();
		setActivePinia(createPinia());
		Object.assign(mocks.data, {
			currentUser: { id: 'owner' },
			isInstanceOwner: true,
			isCloudDeployment: true,
			hasCloudPlan: true,
			variant: 'variant',
		});
		mocks.data.moduleSettings.mcp.mcpAccessEnabled = true;
		mocks.getPlan.mockResolvedValue({ metadata: { group: 'trial' } });
		mocks.request.mockResolvedValue(assigned);
	});
	afterEach(() => disposePinia(getActivePinia()!));

	it.each([
		{ isInstanceOwner: false },
		{ isCloudDeployment: false },
		{ hasCloudPlan: false },
		{ variant: false },
		{ variant: 'other' },
	])('does no work for %j', async (settings) => {
		Object.assign(mocks.data, settings);
		const store = useMcpTrialStore();
		await store.refresh();
		expect(mocks.request).not.toHaveBeenCalled();
		expect(mocks.getPlan).not.toHaveBeenCalled();
		expect(store.isEnabled).toBe(false);
	});

	it.each(['control', 'variant'])(
		'enrolls %s with just the plan and reports a single exposure',
		async (variant) => {
			mocks.data.variant = variant;
			const store = useMcpTrialStore();
			await store.refresh();
			await store.refresh();
			expect(mocks.request).toHaveBeenNthCalledWith(1, {}, 'POST', '/me/mcp-discovery/visit-v2', {
				isTrial: true,
			});
			expect(mocks.getPlan).toHaveBeenCalledTimes(1);
			expect(mocks.setEligible).toHaveBeenCalledWith(EXPERIMENT.name, true);
			expect(mocks.expose).toHaveBeenCalledExactlyOnceWith(EXPERIMENT.name);
			expect(mocks.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.MCP.DISCOVERY_EXPOSED,
				expect.objectContaining({
					variant,
					eligible_at: 100,
					[`$feature/${EXPERIMENT.name}`]: variant,
				}),
			);
			expect(store.shouldShowEntryPoints).toBe(variant === 'variant');
			expect(store.shouldShowConsentPrompt).toBe(variant === 'variant');
		},
	);

	it('does not enroll from a cached trial when the current plan is paid', async () => {
		mocks.getPlan.mockResolvedValue({ metadata: { group: 'opt-in' } });
		mocks.request.mockResolvedValue({ status: 'excluded' });
		const store = useMcpTrialStore();
		await store.refresh();
		expect(mocks.request).toHaveBeenCalledWith({}, 'POST', '/me/mcp-discovery/visit-v2', {
			isTrial: false,
		});
		expect(store.isEnabled).toBe(false);
	});

	it('clears the treatment and prompt immediately when the live arm changes', async () => {
		mocks.request.mockResolvedValue(connected);
		const store = useMcpTrialStore();
		await store.refresh();
		await store.openEntry('canvas');
		reactive(mocks.data).variant = 'control';
		expect(store.promptSource).toBeUndefined();
		expect(store.shouldShowEntryPoints).toBe(false);
		await store.refresh();
		expect(store.isEnabled).toBe(true);
		expect(store.shouldShowConsentPrompt).toBe(false);
		reactive(mocks.data).variant = false;
		expect(store.isEnabled).toBe(false);
		expect(mocks.setEligible).toHaveBeenLastCalledWith(EXPERIMENT.name, false);
	});

	it('waits for verified eligibility on partial or transient responses', async () => {
		mocks.getPlan.mockRejectedValue(new Error('Unavailable'));
		mocks.request
			.mockResolvedValueOnce({ status: 'assigned' })
			.mockResolvedValueOnce({ status: 'unknown' });
		const store = useMcpTrialStore();
		await store.refresh();
		expect(store.isEnabled).toBe(false);
		await store.refresh();
		expect(mocks.track).not.toHaveBeenCalled();
		await store.refresh();
		expect(store.isEnabled).toBe(true);
	});

	it('ignores a stale response from another login', async () => {
		const store = useMcpTrialStore();
		const deferred = Promise.withResolvers<typeof connected>();
		mocks.request.mockReturnValueOnce(deferred.promise);
		const pending = store.refresh();
		await vi.waitFor(() => expect(mocks.request).toHaveBeenCalled());
		reactive(mocks.data).currentUser.id = 'newOwner';
		deferred.resolve(connected);
		await pending;
		expect(store.isEnabled).toBe(false);
	});

	it('deduplicates views, dismisses just the sidebar and never turns on access', async () => {
		const store = useMcpTrialStore();
		mocks.data.moduleSettings.mcp.mcpAccessEnabled = false;
		await store.refresh();
		store.trackView('sidebar');
		store.trackView('sidebar');
		store.dismissSidebar();
		expect(store.shouldShowSidebar).toBe(false);
		expect(store.shouldShowEntryPoints).toBe(true);
		await store.openEntry('canvas');
		expect(mocks.track).toHaveBeenCalledTimes(3);
		expect(mocks.push).toHaveBeenCalledWith({ name: 'mcp' });
		expect(mocks.open).not.toHaveBeenCalled();
	});

	it('uses setup, then the prompt until a write, with no prompt on revocation', async () => {
		const store = useMcpTrialStore();
		await store.refresh();
		await store.openEntry('sidebar');
		expect(mocks.open).toHaveBeenCalledOnce();
		mocks.request.mockResolvedValueOnce(connected);
		await store.refresh();
		await store.openEntry('canvas');
		expect(store.promptSource).toBe('reopen');
		store.trackPrompt('reopen', 'copied');
		expect(store.hasCopiedPrompt).toBe(true);
		expect(mocks.track).toHaveBeenLastCalledWith(
			TELEMETRY_EVENT.MCP.FIRST_PROMPT_COPIED,
			expect.objectContaining({ source: 'reopen' }),
		);
		await store.refresh();
		expect(store.promptSource).toBeUndefined();
		expect(store.hasConnectedClient).toBe(false);
		mocks.request.mockResolvedValueOnce({ ...connected, hasUsedMcp: true });
		await store.refresh();
		expect(store.shouldShowConsentPrompt).toBe(false);
		expect(store.shouldShowSidebar).toBe(false);
		expect(store.shouldShowEntryPoints).toBe(false);
	});

	it('does not advertise a build to a read-only connection', async () => {
		mocks.request.mockResolvedValueOnce({ ...connected, canUsePrompt: false });
		const store = useMcpTrialStore();
		await store.refresh();
		expect(store.shouldShowEntryPoints).toBe(false);
		expect(store.shouldShowConsentPrompt).toBe(true);
	});
});
