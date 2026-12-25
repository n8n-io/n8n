import { isRecord } from '@n8n/utils/is-record';

import type { GymAdmin } from './gym-admin';
import type { ReplayRecording } from './replay-store';
import type { SeededEntities } from './seeded-entities';

/**
 * Seeds the overlays of a recording into a new tenant, in the order that the gym took them. The
 * hydrator of the run is told too, so it does not seed the same entities again.
 */
export async function seedRecording(
	admin: GymAdmin,
	tenant: string,
	recording: ReplayRecording,
	seeded: SeededEntities,
): Promise<void> {
	for (const { overlay, shallow } of recording.entries()) {
		await admin.seed(tenant, overlay);
		if (isRecord(overlay)) seeded.record(overlay, shallow);
	}
}
