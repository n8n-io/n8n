import type { Repository } from '@n8n/typeorm';

import type { WorkflowStepJournal } from './entities';
import { generateId } from './generate-id';
import type { JsonValue } from '../common';
import type { JournalRef, StepJournalStore } from '../execution/step-journal-store';

export class TypeOrmStepJournalStore implements StepJournalStore {
	constructor(private readonly repo: Repository<WorkflowStepJournal>) {}

	async appendEntries(
		executionId: string,
		stepId: string,
		attempt: number,
		payloads: JsonValue[],
	): Promise<JournalRef | null> {
		if (payloads.length === 0) return null;

		// The payloads go in as JSON text, so a JSON `null` stays a JSON value and
		// does not become SQL NULL. A raw INSERT resolves to its RETURNING rows.
		// All rows of one insert have the same round.
		const rows: Array<{ round: number }> = await this.repo.query(
			`INSERT INTO workflow_step_journal (id, execution_id, step_id, attempt, round, payload)
			 SELECT entry.id, $1::uuid, $2::uuid, $3::int,
				(SELECT count(*)::int FROM workflow_step_round WHERE step_id = $2::uuid),
				entry.payload::jsonb
			 FROM unnest($4::uuid[], $5::text[]) AS entry(id, payload)
			 RETURNING round`,
			[
				executionId,
				stepId,
				attempt,
				payloads.map(() => generateId()),
				payloads.map((payload) => JSON.stringify(payload)),
			],
		);
		return { attempt, round: rows[0].round };
	}
}
