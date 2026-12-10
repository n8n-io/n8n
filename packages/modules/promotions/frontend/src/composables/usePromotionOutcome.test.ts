import { capabilities, capabilityRegistry, type ProjectContext } from '@n8n/frontend-module-sdk';
import { mock } from 'vitest-mock-extended';

import { promoted } from '../__tests__/bindings.fixtures';
import { usePromotionOutcome } from './usePromotionOutcome';

const showMessage = vi.hoisted(() => vi.fn());

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showMessage, showError: vi.fn() }),
}));

beforeEach(() => {
	vi.resetAllMocks();
	capabilityRegistry.provide(
		capabilities.projectContext,
		mock<ProjectContext>({ currentProject: () => null }),
	);
});

afterEach(() => {
	capabilityRegistry.clear();
});

describe('usePromotionOutcome', () => {
	it('names the destination environment instead of the Git branch in the promote toast', () => {
		const { showPromoted } = usePromotionOutcome();

		showPromoted(
			'project-1',
			promoted({ git: { branchName: 'release', commitSha: 'a'.repeat(40) } }),
			'Staging',
		);

		expect(showMessage).toHaveBeenCalledWith({
			title: 'Changes promoted',
			message: 'Promoted to Staging.',
			type: 'success',
		});
	});

	it('leaves the promoted sentence blank when no destination environment name is given', () => {
		const { showPromoted } = usePromotionOutcome();

		showPromoted(
			'project-1',
			promoted({ git: { branchName: 'release', commitSha: 'a'.repeat(40) } }),
		);

		expect(showMessage).toHaveBeenCalledWith({
			title: 'Changes promoted',
			message: '',
			type: 'success',
		});
	});
});
