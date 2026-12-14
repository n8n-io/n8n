import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';

// Sorts object keys, so the same args in another key order give the same text.
function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical);
	if (typeof value !== 'object' || value === null) return value;
	return Object.fromEntries(
		Object.entries(value)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([key, item]) => [key, canonical(item)]),
	);
}

/** The key of a read: the tool and its args. Two models that ask the same give the same key. */
export function readKey(tool: string, args: Record<string, unknown>): string {
	return `${tool} ${JSON.stringify(canonical(args))}`;
}

export interface RecordedOverlay {
	key: string | undefined;
	overlay: unknown;
	shallow: boolean;
}

/**
 * Where a finished recording rests between the baseline run and the comparison runs. An entry is plain
 * JSON, so a storage can keep it in a database or a file. The entries are in the order that the gym
 * took them: a replay seeds them in this order. A storage must give back what it was given.
 */
export interface ReplayStorage {
	save(id: string, entries: readonly RecordedOverlay[]): Promise<void>;
	load(id: string): Promise<RecordedOverlay[] | undefined>;
	delete(id: string): Promise<void>;
}

/** Keeps recordings in the memory of this process. A restart loses them, and other mains do not see them. */
export class InMemoryReplayStorage implements ReplayStorage {
	private readonly saved = new Map<string, RecordedOverlay[]>();

	async save(id: string, entries: readonly RecordedOverlay[]): Promise<void> {
		this.saved.set(id, structuredClone([...entries]));
	}

	async load(id: string): Promise<RecordedOverlay[] | undefined> {
		const entries = this.saved.get(id);
		return entries && structuredClone(entries);
	}

	async delete(id: string): Promise<void> {
		this.saved.delete(id);
	}
}

/**
 * The overlays that the gym took during one run, in order. A comparison run seeds them into a new
 * tenant. An overlay of a read has the key of that read. The overlay of a write hydration (the
 * parent that the write needs) has no key: the data is real, but no read asked for it.
 */
export class ReplayRecording {
	private readonly items: RecordedOverlay[] = [];

	private readonly keys = new Set<string>();

	static from(entries: readonly RecordedOverlay[]): ReplayRecording {
		const recording = new ReplayRecording();
		for (const { key, overlay, shallow } of entries) recording.record(key, overlay, shallow);
		return recording;
	}

	/** shallow: a list result was the source, so the entities show only some of their fields. */
	record(key: string | undefined, overlay: unknown, shallow = false): void {
		// A copy, because the hydrator can change its overlay after the seed.
		this.items.push({ key, overlay: structuredClone(overlay), shallow });
		if (key !== undefined) this.keys.add(key);
	}

	entries(): readonly RecordedOverlay[] {
		return this.items;
	}

	overlays(): unknown[] {
		return this.items.map(({ overlay }) => overlay);
	}

	/** The number of distinct reads that have an overlay. */
	readCount(): number {
		return this.keys.size;
	}

	has(key: string): boolean {
		return this.keys.has(key);
	}
}

export interface ReplayReport {
	recordedReads: number;
	// Reads that the recording answered, without the real service.
	served: number;
	// Reads that the recording lacked. They went to the real service, as in a preview chat.
	deviations: number;
	deviatedReads: string[];
}

/** One comparison run: the recording that it replays, and how far the run kept to it. */
export class ReplaySession {
	private readonly served = new Set<string>();

	private readonly deviated = new Set<string>();

	constructor(readonly recording: ReplayRecording) {}

	noteServed(key: string): void {
		this.served.add(key);
	}

	noteDeviation(key: string): void {
		this.deviated.add(key);
	}

	report(): ReplayReport {
		return {
			recordedReads: this.recording.readCount(),
			served: this.served.size,
			deviations: this.deviated.size,
			deviatedReads: [...this.deviated],
		};
	}
}

/**
 * Recordings and replays by run id. A preview chat starts neither, so it pays for a map lookup only.
 *
 * A recording is live in memory while its run goes on, because a replay asks `has` on each read. A
 * finished recording moves to the `ReplayStorage` under a recording id, and a comparison run loads it
 * from there. A replay session holds the counters of one run and is never stored.
 */
@Service()
export class ReplayStore {
	private readonly recordings = new Map<string, ReplayRecording>();

	private readonly replays = new Map<string, ReplaySession>();

	// The container passes `undefined` for the interface type, so the default applies.
	// To keep recordings elsewhere: `Container.set(ReplayStore, new ReplayStore(storage))`.
	constructor(private readonly storage: ReplayStorage = new InMemoryReplayStorage()) {}

	startRecording(runId: string): ReplayRecording {
		const recording = new ReplayRecording();
		this.recordings.set(runId, recording);
		return recording;
	}

	recordingFor(runId: string): ReplayRecording | undefined {
		return this.recordings.get(runId);
	}

	/** Saves the recording of a run under `recordingId`, so comparison runs can load it. */
	async saveRecording(runId: string, recordingId: string): Promise<void> {
		const recording = this.recordings.get(runId);
		if (!recording) throw new UnexpectedError(`no recording for run ${runId}`);
		await this.storage.save(recordingId, recording.entries());
	}

	async loadRecording(recordingId: string): Promise<ReplayRecording | undefined> {
		const entries = await this.storage.load(recordingId);
		return entries && ReplayRecording.from(entries);
	}

	async deleteRecording(recordingId: string): Promise<void> {
		await this.storage.delete(recordingId);
	}

	/** Start it before the first call of the run: the tenant is seeded when the run is made. */
	startReplay(runId: string, recording: ReplayRecording): ReplaySession {
		const session = new ReplaySession(recording);
		this.replays.set(runId, session);
		return session;
	}

	replayFor(runId: string): ReplaySession | undefined {
		return this.replays.get(runId);
	}

	stop(runId: string): void {
		this.recordings.delete(runId);
		this.replays.delete(runId);
	}
}
