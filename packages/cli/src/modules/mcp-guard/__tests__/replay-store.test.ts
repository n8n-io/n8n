import { Container } from '@n8n/di';

import {
	InMemoryReplayStorage,
	ReplayRecording,
	ReplaySession,
	ReplayStore,
	readKey,
	type RecordedOverlay,
	type ReplayStorage,
} from '../replay-store';

describe('readKey', () => {
	it('is the same for args in another key order, also when nested', () => {
		expect(readKey('get_issue', { id: 'A', opts: { x: 1, y: 2 } })).toBe(
			readKey('get_issue', { opts: { y: 2, x: 1 }, id: 'A' }),
		);
	});

	it('differs for another tool or other args', () => {
		expect(readKey('get_issue', { id: 'A' })).not.toBe(readKey('get_team', { id: 'A' }));
		expect(readKey('get_issue', { id: 'A' })).not.toBe(readKey('get_issue', { id: 'B' }));
	});
});

describe('ReplayStore', () => {
	it('records nothing for a run that did not start a recording', () => {
		const store = new ReplayStore();
		expect(store.recordingFor('run-1')).toBeUndefined();
	});

	it('keeps the overlays of a run in the order that they were recorded', () => {
		const store = new ReplayStore();
		const recording = store.startRecording('run-1');
		recording.record('read a', { n: 1 });
		recording.record('read b', { n: 2 });
		recording.record('read a', { n: 3 });
		expect(store.recordingFor('run-1')).toBe(recording);
		expect(recording.overlays()).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
	});

	it('knows the read keys, and keeps an overlay that has no read (the parent of a write)', () => {
		const recording = new ReplayStore().startRecording('run-1');
		recording.record('read a', { n: 1 });
		recording.record(undefined, { parent: true });
		expect(recording.has('read a')).toBe(true);
		expect(recording.has('read b')).toBe(false);
		expect(recording.overlays()).toEqual([{ n: 1 }, { parent: true }]);
	});

	it('keeps a copy, so a later change of the overlay does not change the recording', () => {
		const recording = new ReplayStore().startRecording('run-1');
		const overlay = { list: [1] };
		recording.record('read a', overlay);
		overlay.list.push(2);
		expect(recording.overlays()).toEqual([{ list: [1] }]);
	});

	it('keeps runs apart, and forgets a run that stopped', () => {
		const store = new ReplayStore();
		store.startRecording('run-1').record('read a', { n: 1 });
		store.startRecording('run-2');
		expect(store.recordingFor('run-2')?.overlays()).toEqual([]);
		store.stop('run-1');
		expect(store.recordingFor('run-1')).toBeUndefined();
		expect(store.recordingFor('run-2')).toBeDefined();
	});
});

describe('ReplayRecording entries', () => {
	it('keeps the read key, the overlay and whether a list was the source', () => {
		const recording = new ReplayRecording();
		recording.record('read a', { n: 1 }, true);
		recording.record(undefined, { n: 2 });
		expect(recording.entries()).toEqual([
			{ key: 'read a', overlay: { n: 1 }, shallow: true },
			{ key: undefined, overlay: { n: 2 }, shallow: false },
		]);
	});

	it('counts the distinct reads', () => {
		const recording = new ReplayRecording();
		recording.record('read a', {});
		recording.record('read a', {});
		recording.record(undefined, {});
		recording.record('read b', {});
		expect(recording.readCount()).toBe(2);
	});
});

describe('ReplaySession', () => {
	const recorded = () => {
		const recording = new ReplayRecording();
		recording.record('read a', {});
		recording.record('read b', {});
		return recording;
	};

	it('reports the reads that it served and the reads that the recording lacked', () => {
		const session = new ReplaySession(recorded());
		session.noteServed('read a');
		session.noteServed('read a');
		session.noteDeviation('read z');
		session.noteDeviation('read z');
		session.noteDeviation('read y');
		expect(session.report()).toEqual({
			recordedReads: 2,
			served: 1,
			deviations: 2,
			deviatedReads: ['read z', 'read y'],
		});
	});

	it('is found by run id, and is forgotten when the run stops', () => {
		const store = new ReplayStore();
		const session = store.startReplay('run-2', recorded());
		expect(store.replayFor('run-2')).toBe(session);
		expect(store.replayFor('run-1')).toBeUndefined();
		store.stop('run-2');
		expect(store.replayFor('run-2')).toBeUndefined();
	});
});

describe('ReplayRecording.from', () => {
	it('rebuilds a recording from its entries, with the same reads and order', () => {
		const entries: RecordedOverlay[] = [
			{ key: 'read a', overlay: { n: 1 }, shallow: true },
			{ key: undefined, overlay: { n: 2 }, shallow: false },
		];
		const recording = ReplayRecording.from(entries);
		expect(recording.entries()).toEqual(entries);
		expect(recording.has('read a')).toBe(true);
		expect(recording.readCount()).toBe(1);
	});
});

describe('InMemoryReplayStorage', () => {
	const entries = (): RecordedOverlay[] => [
		{ key: 'read a', overlay: { list: [1] }, shallow: false },
	];

	it('loads what was saved, and nothing for an unknown id', async () => {
		const storage = new InMemoryReplayStorage();
		await storage.save('r1', entries());
		expect(await storage.load('r1')).toEqual(entries());
		expect(await storage.load('r2')).toBeUndefined();
	});

	it('keeps a copy, so a change after save or after load does not reach the stored entries', async () => {
		const storage = new InMemoryReplayStorage();
		const saved = entries();
		await storage.save('r1', saved);
		(saved[0].overlay as { list: number[] }).list.push(2);
		const loaded = (await storage.load('r1')) ?? [];
		(loaded[0].overlay as { list: number[] }).list.push(3);
		expect(await storage.load('r1')).toEqual(entries());
	});

	it('forgets a deleted id', async () => {
		const storage = new InMemoryReplayStorage();
		await storage.save('r1', entries());
		await storage.delete('r1');
		expect(await storage.load('r1')).toBeUndefined();
	});
});

describe('ReplayStore storage', () => {
	it('saves the recording of a run under a recording id, and loads it as a recording', async () => {
		const store = new ReplayStore();
		const recording = store.startRecording('run-1');
		recording.record('read a', { n: 1 }, true);
		recording.record(undefined, { n: 2 });
		await store.saveRecording('run-1', 'replay-1');

		const loaded = await store.loadRecording('replay-1');

		expect(loaded?.entries()).toEqual(recording.entries());
		expect(loaded?.has('read a')).toBe(true);
	});

	it('does not save a run that has no recording', async () => {
		await expect(new ReplayStore().saveRecording('run-1', 'replay-1')).rejects.toThrow(
			'no recording for run run-1',
		);
	});

	it('loads nothing for an unknown recording id, and forgets a deleted one', async () => {
		const store = new ReplayStore();
		expect(await store.loadRecording('replay-1')).toBeUndefined();
		store.startRecording('run-1').record('read a', {});
		await store.saveRecording('run-1', 'replay-1');
		await store.deleteRecording('replay-1');
		expect(await store.loadRecording('replay-1')).toBeUndefined();
	});

	it('uses the storage that it was given, so another storage can replace the memory', async () => {
		const saved = new Map<string, RecordedOverlay[]>();
		const storage: ReplayStorage = {
			save: async (id, entries) => {
				saved.set(id, [...entries]);
			},
			load: async (id) => saved.get(id),
			delete: async (id) => {
				saved.delete(id);
			},
		};
		const store = new ReplayStore(storage);
		store.startRecording('run-1').record('read a', { n: 1 });

		await store.saveRecording('run-1', 'replay-1');

		expect(saved.get('replay-1')).toEqual([{ key: 'read a', overlay: { n: 1 }, shallow: false }]);
		expect((await store.loadRecording('replay-1'))?.has('read a')).toBe(true);
	});

	it('has the memory as its storage when the container makes it', async () => {
		const store = Container.get(ReplayStore);
		store.startRecording('container-run').record('read a', {});
		await store.saveRecording('container-run', 'container-replay');
		expect((await store.loadRecording('container-replay'))?.has('read a')).toBe(true);
		await store.deleteRecording('container-replay');
		store.stop('container-run');
	});
});
