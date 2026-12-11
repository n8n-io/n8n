import type { BestPracticesDocument } from '../types';
import { WorkflowTechnique } from '../types';

export class SchedulingBestPractices implements BestPracticesDocument {
	readonly technique = WorkflowTechnique.SCHEDULING;
	readonly version = '1.0.0';

	private readonly documentation = `# Best Practices: Scheduling Workflows

## Flow
\`Schedule Trigger → [Data Table: mutex/catch-up] → IF/Switch (date/holiday) → Task → Update State\`

## Rules
- **Modes:** Prefer **Interval Mode** for simple schedules; name clearly (e.g. \`"Daily 08:00 Trigger"\`). **Cron Mode** supports 5-field (\`m h dom mon dow\`, e.g. \`0 9 * * 1\` = Mon 09:00) and 6-field with seconds (\`0 0 9 * * *\` = 09:00 daily). Combine timings via multiple **Trigger Rules** on one node. Specific cron dates (e.g. \`0 12 22 10 *\`) repeat annually.
- **Conditional scheduling (PREFER over complex cron):** Gate after Schedule Trigger with \`IF\`/\`Switch\`:
  - Last day of month: \`{{ $now.day === $now.endOf('month').day }}\`
  - Weekday/time routing: \`{{ $now.weekday }}\` (1–7, weekday vs weekend / morning vs afternoon)
  - Holidays: check against a holiday Data Table
- **Timezones:** \`Schedule Trigger\` has NO timezone param — uses **workflow timezone** setting (set when user specifies TZ; else instance default). \`Wait\` uses **server system time** (ignores workflow TZ); prefer relative durations (e.g. 2h) or \`Schedule Trigger\`.
- **Reliability:**
  - *Downtime:* No auto catch-up. Make idempotent, store last-run in Data Table, poll faster (e.g. every 4h for 24h job, run if >20h elapsed).
  - *Overlap:* Keep runtime < interval, or use Data Table mutex (\`running\` flag set at start, cleared at end).
  - *First run:* Recalculates from activation; run manually for immediate execution.

## Nodes
- \`n8n-nodes-base.scheduleTrigger\`: Interval or 5/6-field Cron, multiple Trigger Rules.
- \`n8n-nodes-base.wait\`: Short/relative delays, per-item timers. For >24h use Data Table + polling; never >7d.
- \`n8n-nodes-base.if\`: Date/holiday gates; enable **"Convert types where required"**.
- \`n8n-nodes-base.switch\`: Multi-path day/time routing.
- \`n8n-nodes-base.dataTable\`: Last-run timestamps, mutex flags, task queues; filter queries, clean up completed tasks.
`;

	getDocumentation(): string {
		return this.documentation;
	}
}
