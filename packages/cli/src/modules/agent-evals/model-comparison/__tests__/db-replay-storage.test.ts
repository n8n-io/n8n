import { Container } from '@n8n/di';
import { BadRequestError, UnexpectedError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { ReplayStore, type RecordedOverlay } from '@/modules/mcp-guard/replay-store';

import type {
	ModelComparisonRecordingRepository,
	RecordingKey,
} from '../../repositories/model-comparison-recording.repository';
import { DbReplayStorage, MAX_RECORDING_BYTES, useDbReplayStore } from '../db-replay-storage';

const entries: RecordedOverlay[] = [
	{ key: 'linear_list_teams:{}', overlay: { teams: [{ id: 't1' }] }, shallow: false },
	{ key: undefined, overlay: { parent: 1 }, shallow: true },
];

describe('DbReplayStorage', () => {
	const repository = mock<ModelComparisonRecordingRepository>();
	const storage = () => new DbReplayStorage(repository);

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('saves the entries with the ids of the comparison and the case, and the read count', async () => {
		await storage().save('cmp-1:case-1', entries);

		expect(repository.save).toHaveBeenCalledWith(
			{ comparisonId: 'cmp-1', goldCaseId: 'case-1' },
			entries,
			2,
		);
	});

	it('loads the entries of a recording, or nothing for an unknown id', async () => {
		repository.load.mockResolvedValueOnce(entries);
		repository.load.mockResolvedValueOnce(undefined);

		expect(await storage().load('cmp-1:case-1')).toEqual(entries);
		expect(await storage().load('cmp-1:case-2')).toBeUndefined();
		expect(repository.load).toHaveBeenCalledWith({ comparisonId: 'cmp-1', goldCaseId: 'case-1' });
	});

	it('deletes a recording by its comparison and case', async () => {
		await storage().delete('cmp-1:case-1');

		expect(repository.remove).toHaveBeenCalledWith({ comparisonId: 'cmp-1', goldCaseId: 'case-1' });
	});

	it('refuses an id that does not name a comparison and a case', async () => {
		await expect(storage().save('no-separator', entries)).rejects.toThrow(UnexpectedError);
		expect(repository.save).not.toHaveBeenCalled();
	});

	it('refuses a recording above the size limit and does not save it', async () => {
		const large: RecordedOverlay[] = [
			{ key: 'k', overlay: { text: 'x'.repeat(MAX_RECORDING_BYTES) }, shallow: false },
		];

		await expect(storage().save('cmp-1:case-1', large)).rejects.toThrow(BadRequestError);
		expect(repository.save).not.toHaveBeenCalled();
	});

	it('keeps a recording of ReplayStore through the repository', async () => {
		const saved = new Map<string, RecordedOverlay[]>();
		const keyOf = ({ comparisonId, goldCaseId }: RecordingKey) => `${comparisonId}/${goldCaseId}`;
		const fake = {
			save: async (key: RecordingKey, rows: RecordedOverlay[]) => {
				saved.set(keyOf(key), structuredClone(rows));
			},
			load: async (key: RecordingKey) => saved.get(keyOf(key)),
			remove: async (key: RecordingKey) => {
				saved.delete(keyOf(key));
			},
		} as unknown as ModelComparisonRecordingRepository;
		const store = new ReplayStore(new DbReplayStorage(fake));
		store.startRecording('run-1').record('k1', { a: 1 }, false);

		await store.saveRecording('run-1', 'cmp-1:case-1');
		const loaded = await store.loadRecording('cmp-1:case-1');

		expect(loaded?.entries()).toEqual([{ key: 'k1', overlay: { a: 1 }, shallow: false }]);
	});
});

describe('useDbReplayStore', () => {
	it('makes the container give a ReplayStore that keeps recordings in the database', async () => {
		const repository = mock<ModelComparisonRecordingRepository>();
		Container.set(DbReplayStorage, new DbReplayStorage(repository));

		useDbReplayStore();
		const store = Container.get(ReplayStore);
		store.startRecording('run-1').record('k1', { a: 1 }, false);
		await store.saveRecording('run-1', 'cmp-1:case-1');

		expect(repository.save).toHaveBeenCalledWith(
			{ comparisonId: 'cmp-1', goldCaseId: 'case-1' },
			[{ key: 'k1', overlay: { a: 1 }, shallow: false }],
			1,
		);
	});
});
