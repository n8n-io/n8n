import type { PromotionPreview } from '@n8n/api-types';
import { ResponseError } from '@n8n/rest-api-client';
import { ref } from 'vue';

import type { ApplyCheckResult } from '../promotions.types';
import { applyProjectSelection, continueApplyProjectSelection } from '../promotions.api';
import { usePromotionOperation, type OperationRequest } from './usePromotionOperation';

const confirm = vi.hoisted(() => vi.fn());
const confirmUnresolved = vi.fn<() => Promise<boolean>>();

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ publicApiContext: { baseUrl: '/custom/api/v1' } }),
}));
vi.mock('vue-router', () => ({
	useRouter: () => ({ currentRoute: { value: { name: 'other' } }, replace: vi.fn() }),
}));
vi.mock('@n8n/design-system/legacy', async () => ({
	...(await vi.importActual<object>('@n8n/design-system/legacy')),
	useMessage: () => ({ confirm }),
}));
vi.mock('./usePromotionOutcome', () => ({ usePromotionOutcome: () => ({}) }));
vi.mock('../promotions.api');

const check = {
	environmentId: 'env-1',
	git: { branchName: 'main', commitSha: 'a'.repeat(40) },
} as ApplyCheckResult;

function setup() {
	const refresh = vi.fn(async () => {});
	const operation = usePromotionOperation(ref('project-1'), ref('apply'), {
		preview: ref<PromotionPreview | null>(null),
		check: ref<ApplyCheckResult | null>(check),
		refresh,
		confirmUnresolved,
	});
	return { operation, refresh };
}

const request = (fields: Partial<OperationRequest> = {}): OperationRequest => ({
	workflowIds: ['wf-1'],
	folderIds: [],
	credentialIds: [],
	confirmDestructiveChanges: false,
	confirmMissingDependencies: false,
	...fields,
});

beforeEach(() => {
	vi.resetAllMocks();
	confirm.mockResolvedValue('confirm');
	confirmUnresolved.mockResolvedValue(true);
});

it('reads a server error as uncertain and reloads the preview', async () => {
	const message = 'The server refused the request.';
	vi.mocked(applyProjectSelection).mockRejectedValue(
		new ResponseError(message, { httpStatusCode: 503 }),
	);
	const { operation, refresh } = setup();

	await operation.submit(request());

	expect(operation.error.value).toEqual({ message, kind: 'uncertain' });
	expect(refresh).toHaveBeenCalledTimes(1);
});

it('applies nothing and asks no other question when the user does not accept the unresolved dependencies', async () => {
	confirmUnresolved.mockResolvedValue(false);
	const { operation, refresh } = setup();

	await operation.submit(
		request({ confirmDestructiveChanges: true, confirmMissingDependencies: true }),
	);

	expect(confirm).not.toHaveBeenCalled();
	expect(applyProjectSelection).not.toHaveBeenCalled();
	expect(continueApplyProjectSelection).not.toHaveBeenCalled();
	expect(refresh).not.toHaveBeenCalled();
	expect(operation.isBusy.value).toBe(false);
});
