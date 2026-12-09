import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import * as securityCenterApi from '@n8n/rest-api-client/api/security-center';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { mockedStore } from '@/__tests__/utils';
import { useBannersStore } from '@/features/shared/banners/banners.store';
import { useSecurityRuleFix } from './useSecurityRuleFix';

vi.mock('@n8n/rest-api-client/api/security-center', () => ({
	fixSecurityRule: vi.fn(),
}));

const { showError, showMessage } = vi.hoisted(() => ({
	showError: vi.fn(),
	showMessage: vi.fn(),
}));

vi.mock('@n8n/composables/useToast', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useToast: () => ({ showError, showMessage }),
}));

const workflow = (id: string, active: boolean, isArchived = false) => ({
	id,
	name: id,
	active,
	isArchived,
	numberOfExecutions: 0,
	lastUpdatedAt: '2026-11-01T00:00:00.000Z',
});

describe('useSecurityRuleFix', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it('should confirm only the published workflows that are not archived', () => {
		const { fixDialog, openFixDialog } = useSecurityRuleFix({
			ruleId: 'git-node',
			onFixed: vi.fn(),
		});

		openFixDialog(
			[workflow('published', true), workflow('draft', false), workflow('archived', false, true)],
			true,
		);

		expect(fixDialog.value?.workflows.map((w) => w.id)).toEqual(['published']);
	});

	it('should confirm every affected workflow for a fix that does not unpublish', () => {
		const { fixDialog, openFixDialog } = useSecurityRuleFix({
			ruleId: 'mock-migration',
			onFixed: vi.fn(),
		});

		openFixDialog([workflow('published', true), workflow('draft', false)], false);

		expect(fixDialog.value?.workflows.map((w) => w.id)).toEqual(['published', 'draft']);
	});

	it('should count the fixed workflows for a fix that does not unpublish', async () => {
		vi.mocked(securityCenterApi.fixSecurityRule).mockResolvedValue({
			fixed: true,
			fixedWorkflowIds: ['published', 'draft'],
			failedWorkflowIds: [],
		});
		const { runFix, openFixDialog } = useSecurityRuleFix({
			ruleId: 'mock-migration',
			onFixed: vi.fn(),
		});
		openFixDialog([workflow('published', true), workflow('draft', false)], false);

		await runFix();

		expect(showMessage).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'success', message: 'Fixed 2 workflows' }),
		);
	});

	it('should reload the module settings, the banners and the rule after a fix', async () => {
		vi.mocked(securityCenterApi.fixSecurityRule).mockResolvedValue({
			fixed: true,
			fixedWorkflowIds: ['published'],
			failedWorkflowIds: [],
		});
		const onFixed = vi.fn();
		const { runFix, isFixing, openFixDialog } = useSecurityRuleFix({ ruleId: 'git-node', onFixed });
		openFixDialog([workflow('published', true)], true);

		await runFix();

		expect(securityCenterApi.fixSecurityRule).toHaveBeenCalledWith(expect.anything(), 'git-node');
		expect(mockedStore(useSettingsStore).getModuleSettings).toHaveBeenCalled();
		expect(mockedStore(useBannersStore).loadSecurityRuleBanners).toHaveBeenCalled();
		expect(onFixed).toHaveBeenCalled();
		expect(isFixing.value).toBe(false);
		expect(showMessage).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'success', message: 'Unpublished 1 workflow' }),
		);
	});

	it('should show an error and reload nothing when the request fails', async () => {
		const error = new Error('Request failed');
		vi.mocked(securityCenterApi.fixSecurityRule).mockRejectedValue(error);
		const onFixed = vi.fn();
		const { runFix } = useSecurityRuleFix({ ruleId: 'git-node', onFixed });

		await runFix();

		expect(showError).toHaveBeenCalledWith(error, 'Could not resolve the security issue');
		expect(mockedStore(useSettingsStore).getModuleSettings).not.toHaveBeenCalled();
		expect(onFixed).not.toHaveBeenCalled();
	});
});
