import {
	forgetDraftId,
	isReusableDraft,
	openDraft,
	readDraftId,
	rememberDraftId,
} from './draftWorkflow';

const fetchWorkflow = vi.fn();
const resetWorkflow = vi.fn();
const createWorkflow = vi.fn();

/** What the API client throws for a response that is not a success. */
const responseError = (httpStatusCode: number) =>
	Object.assign(new Error(`Status ${httpStatusCode}`), { httpStatusCode });

const open = (userId = 'user-1') =>
	openDraft({ userId, fetchWorkflow, resetWorkflow, createWorkflow });

const readyDraft = {
	id: 'wf-old',
	versionId: 'v1',
	isArchived: false,
	active: false,
	activeVersionId: null,
};

describe('draftWorkflow', () => {
	beforeEach(() => {
		localStorage.clear();
		fetchWorkflow.mockReset();
		resetWorkflow.mockReset().mockResolvedValue({ versionId: 'v2' });
		createWorkflow.mockReset().mockResolvedValue({ id: 'wf-new', versionId: 'v-new' });
	});

	describe('when the user has no draft yet', () => {
		it('creates one and remembers it for the user', async () => {
			const draft = await open();

			expect(draft).toEqual({ id: 'wf-new', versionId: 'v-new' });
			expect(fetchWorkflow).not.toHaveBeenCalled();
			expect(readDraftId('user-1')).toBe('wf-new');
			expect(readDraftId('user-2')).toBeUndefined();
		});
	});

	describe('when the user has a draft', () => {
		beforeEach(() => rememberDraftId('user-1', 'wf-old'));

		it('opens the same draft again, and puts the starting content in it', async () => {
			fetchWorkflow.mockResolvedValue(readyDraft);

			const draft = await open();

			expect(draft).toEqual({ id: 'wf-old', versionId: 'v2' });
			expect(resetWorkflow).toHaveBeenCalledWith('wf-old', 'v1');
			expect(createWorkflow).not.toHaveBeenCalled();
		});

		it.each([
			{ reason: 'it is archived', change: { isArchived: true } },
			{ reason: 'it is active', change: { active: true } },
			{ reason: 'it is published', change: { activeVersionId: 'v9' } },
		])('makes a new draft when $reason', async ({ change }) => {
			fetchWorkflow.mockResolvedValue({ ...readyDraft, ...change });

			const draft = await open();

			expect(draft.id).toBe('wf-new');
			expect(resetWorkflow).not.toHaveBeenCalled();
			expect(readDraftId('user-1')).toBe('wf-new');
		});

		it('makes a new draft when the old one is gone', async () => {
			fetchWorkflow.mockRejectedValue(responseError(404));

			const draft = await open();

			expect(draft.id).toBe('wf-new');
			expect(readDraftId('user-1')).toBe('wf-new');
		});

		it('makes a new draft when the user cannot open the old one', async () => {
			fetchWorkflow.mockRejectedValue(responseError(403));

			expect((await open()).id).toBe('wf-new');
		});

		it.each([500, 503, undefined])(
			'makes no other draft when the old one fails to load with %s',
			async (status) => {
				fetchWorkflow.mockRejectedValue(
					status === undefined ? new Error('Network error') : responseError(status),
				);

				await expect(open()).rejects.toThrow();

				expect(createWorkflow).not.toHaveBeenCalled();
				expect(readDraftId('user-1')).toBe('wf-old');
			},
		);

		it('makes a new draft when the old one cannot be reset', async () => {
			fetchWorkflow.mockResolvedValue(readyDraft);
			resetWorkflow.mockRejectedValue(responseError(409));

			expect((await open()).id).toBe('wf-new');
		});

		it('makes no other draft when the reset fails with a server error', async () => {
			fetchWorkflow.mockResolvedValue(readyDraft);
			resetWorkflow.mockRejectedValue(responseError(500));

			await expect(open()).rejects.toThrow();

			expect(createWorkflow).not.toHaveBeenCalled();
		});
	});

	it('creates one draft when two openings happen at the same time', async () => {
		const [first, second] = await Promise.all([open(), open()]);

		expect(createWorkflow).toHaveBeenCalledTimes(1);
		expect(first).toEqual(second);
	});

	it('opens the draft that the first opening made when a later one comes', async () => {
		await open();
		fetchWorkflow.mockResolvedValue({ ...readyDraft, id: 'wf-new' });

		const second = await open();

		expect(createWorkflow).toHaveBeenCalledTimes(1);
		expect(second.id).toBe('wf-new');
	});

	it('forgets the draft once it is published', async () => {
		rememberDraftId('user-1', 'wf-old');

		forgetDraftId('user-1');

		expect(readDraftId('user-1')).toBeUndefined();
	});

	describe('isReusableDraft', () => {
		it('accepts a draft that nobody published', () => {
			expect(isReusableDraft(readyDraft)).toBe(true);
		});

		it('refuses a workflow that was published and then turned off', () => {
			expect(isReusableDraft({ ...readyDraft, activeVersionId: 'v3' })).toBe(false);
		});
	});
});
