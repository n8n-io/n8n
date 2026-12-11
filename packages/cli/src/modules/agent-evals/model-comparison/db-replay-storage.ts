import { Container, Service } from '@n8n/di';
import { BadRequestError, UnexpectedError } from '@n8n/errors';

import {
	ReplayStore,
	type RecordedOverlay,
	type ReplayStorage,
} from '@/modules/mcp-guard/replay-store';

import {
	ModelComparisonRecordingRepository,
	type RecordingKey,
} from '../repositories/model-comparison-recording.repository';

/** A recording holds real data of the user's services. A larger one is refused. */
export const MAX_RECORDING_BYTES = 8 * 1024 * 1024;

/**
 * Keeps the recordings of a model comparison in the database. The id of a recording is
 * `<comparisonId>:<goldCaseId>`, and a recording goes with its comparison.
 */
@Service()
export class DbReplayStorage implements ReplayStorage {
	constructor(private readonly repository: ModelComparisonRecordingRepository) {}

	async save(id: string, entries: readonly RecordedOverlay[]): Promise<void> {
		const key = recordingKeyOf(id);
		if (Buffer.byteLength(JSON.stringify(entries)) > MAX_RECORDING_BYTES) {
			throw new BadRequestError(
				'The data that the baseline run read is too large to record for a replay.',
			);
		}
		await this.repository.save(key, entries, entries.length);
	}

	async load(id: string): Promise<RecordedOverlay[] | undefined> {
		return await this.repository.load(recordingKeyOf(id));
	}

	async delete(id: string): Promise<void> {
		await this.repository.remove(recordingKeyOf(id));
	}
}

/** The guard names a recording with one string. The table keys it by its two parts. */
function recordingKeyOf(id: string): RecordingKey {
	const separator = id.indexOf(':');
	if (separator <= 0 || separator === id.length - 1) {
		throw new UnexpectedError(`A recording id needs a comparison and a case: ${id}`);
	}
	return { comparisonId: id.slice(0, separator), goldCaseId: id.slice(separator + 1) };
}

/**
 * Makes the guard keep its recordings in the database. Call it before the first run: the guard
 * services read the store from the container when they are created.
 */
export function useDbReplayStore(): void {
	Container.set(ReplayStore, new ReplayStore(Container.get(DbReplayStorage)));
}
