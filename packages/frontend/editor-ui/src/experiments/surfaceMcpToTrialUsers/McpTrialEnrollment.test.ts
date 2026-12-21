import { nextTick, reactive } from 'vue';
import { createComponentRenderer } from '@/__tests__/render';
import McpTrialEnrollment from './McpTrialEnrollment.vue';

const trial = reactive({
	userId: 'owner',
	arm: 'variant' as string | undefined,
	state: { status: 'inactive', canUsePrompt: false },
	isEnabled: false,
	isTreatment: false,
	shouldShowConsentPrompt: false,
	promptReady: false,
	hasCopiedPrompt: false,
	promptSource: undefined as string | undefined,
	refresh: vi.fn(),
});
const ui = reactive({ sidebarMenuCollapsed: true });
const mcp = reactive({
	connectPopoverOpen: false,
	closeConnectPopover: vi.fn(),
	resetCurrentUserMCPKey: vi.fn(),
});
const route = reactive({ name: 'mcp' });
vi.mock('@/experiments/surfaceMcpToTrialUsers/stores/mcpTrial.store', () => ({
	useMcpTrialStore: () => trial,
}));
vi.mock('@/app/stores/ui.store', () => ({ useUIStore: () => ui }));
vi.mock('vue-router', async (original) => ({
	...(await original<typeof import('vue-router')>()),
	useRoute: () => route,
}));
vi.mock('@n8n/frontend-module-mcp', () => ({ MCP_SETTINGS_VIEW: 'mcp', useMCPStore: () => mcp }));
const render = createComponentRenderer(McpTrialEnrollment, {
	global: { stubs: { McpFirstPrompt: { template: '<div>Starter prompt</div>' } } },
});

async function assign() {
	trial.isEnabled = true;
	trial.isTreatment = trial.arm === 'variant';
	trial.shouldShowConsentPrompt = trial.isTreatment;
	trial.state = { status: 'assigned', canUsePrompt: false };
	await nextTick();
}

async function connect() {
	trial.state = { status: 'assigned', canUsePrompt: true };
	trial.promptReady = true;
	await nextTick();
}

describe('MCP trial enrollment', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.removeItem('N8N_MCP_TRIAL_SIDEBAR_EXPANDED_FOR');
		Object.assign(trial, {
			arm: 'variant',
			isEnabled: false,
			isTreatment: false,
			state: { status: 'inactive', canUsePrompt: false },
			promptReady: false,
			shouldShowConsentPrompt: false,
			promptSource: undefined,
			hasCopiedPrompt: false,
		});
		ui.sidebarMenuCollapsed = true;
		mcp.connectPopoverOpen = false;
		route.name = 'mcp';
	});
	afterEach(() => vi.useRealTimers());

	it.each(['control', 'variant'])(
		'opens the sidebar just once in %s even for a late flag',
		async (variant) => {
			trial.arm = undefined;
			render();
			expect(trial.refresh).not.toHaveBeenCalled();
			trial.arm = variant;
			await nextTick();
			expect(trial.refresh).toHaveBeenCalledOnce();
			await assign();
			expect(ui.sidebarMenuCollapsed).toBe(false);
			ui.sidebarMenuCollapsed = true;
			trial.isEnabled = false;
			await nextTick();
			await assign();
			expect(ui.sidebarMenuCollapsed).toBe(true);
		},
	);

	it('preserves a manual collapse during the first plan request', async () => {
		ui.sidebarMenuCollapsed = false;
		render();
		ui.sidebarMenuCollapsed = true;
		await nextTick();
		await assign();
		expect(ui.sidebarMenuCollapsed).toBe(true);
	});

	it('refreshes on focus and during setup, then stops after a workflow write', async () => {
		vi.useFakeTimers();
		render();
		await assign();
		trial.refresh.mockClear();
		window.dispatchEvent(new Event('focus'));
		expect(trial.refresh).toHaveBeenCalledOnce();
		mcp.connectPopoverOpen = true;
		await nextTick();
		await vi.advanceTimersByTimeAsync(5000);
		expect(trial.refresh).toHaveBeenCalledTimes(2);
		trial.shouldShowConsentPrompt = false;
		await nextTick();
		await vi.advanceTimersByTimeAsync(60000);
		expect(trial.refresh).toHaveBeenCalledTimes(2);
	});

	it('replaces only an open setup dialog on a new handshake', async () => {
		const { getByText } = render();
		await assign();
		mcp.connectPopoverOpen = true;
		await connect();
		expect(mcp.closeConnectPopover).toHaveBeenCalledOnce();
		expect(mcp.resetCurrentUserMCPKey).toHaveBeenCalledOnce();
		expect(getByText('Starter prompt')).toBeVisible();
	});

	it('shows a short reminder after copying in the consent tab', async () => {
		const { getByRole, queryByText } = render();
		await assign();
		mcp.connectPopoverOpen = true;
		trial.hasCopiedPrompt = true;
		await connect();
		expect(queryByText('Starter prompt')).toBeNull();
		getByRole('button', { name: 'View prompt' }).click();
		await nextTick();
		expect(trial.promptSource).toBe('reopen');
		expect(queryByText('Starter prompt')).toBeVisible();
	});

	it.each(['initial', 'closed', 'elsewhere'])(
		'does not interrupt the user when %s',
		async (scenario) => {
			render();
			if (scenario !== 'initial') await assign();
			else trial.isTreatment = true;
			mcp.connectPopoverOpen = scenario !== 'closed';
			if (scenario === 'elsewhere') route.name = 'canvas';
			await connect();
			expect(trial.promptSource).toBeUndefined();
			expect(mcp.closeConnectPopover).not.toHaveBeenCalled();
		},
	);
});
