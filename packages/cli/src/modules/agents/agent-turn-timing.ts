import type { StreamChunk } from '@n8n/agents';

type Log = (message: string) => void;

/**
 * Logs how long each step of an agent turn takes: the setup, each model step (with the time to
 * the first output), each tool call and the total. It shows where a slow turn spends its time.
 */
export class AgentTurnTiming {
	private readonly startedAt = Date.now();

	private stepStartedAt?: number;

	private stepFirstOutputAt?: number;

	private stepCount = 0;

	private readonly toolStartedAt = new Map<string, number>();

	private sawFirstChunk = false;

	constructor(
		private readonly label: string,
		private readonly log: Log,
	) {}

	private elapsed(since: number = this.startedAt) {
		return `${Date.now() - since}ms`;
	}

	/** Time that the runtime needed before the stream existed. */
	setupDone() {
		this.log(`[timing ${this.label}] setup (runtime ready, stream created) ${this.elapsed()}`);
	}

	observe(chunk: StreamChunk) {
		if (!this.sawFirstChunk) {
			this.sawFirstChunk = true;
			this.log(`[timing ${this.label}] first chunk (${chunk.type}) at ${this.elapsed()}`);
		}
		switch (chunk.type) {
			case 'start-step':
				this.stepCount++;
				this.stepStartedAt = Date.now();
				this.stepFirstOutputAt = undefined;
				break;
			case 'text-delta':
			case 'reasoning-delta':
			case 'tool-input-start':
			case 'tool-call':
				if (this.stepStartedAt && this.stepFirstOutputAt === undefined) {
					this.stepFirstOutputAt = Date.now();
				}
				break;
			case 'finish-step':
				if (this.stepStartedAt) {
					const firstOutput = this.stepFirstOutputAt
						? `, first output after ${this.stepFirstOutputAt - this.stepStartedAt}ms`
						: '';
					this.log(
						`[timing ${this.label}] model step ${this.stepCount} took ${this.elapsed(this.stepStartedAt)}${firstOutput}`,
					);
					this.stepStartedAt = undefined;
				}
				break;
			case 'tool-execution-start':
				this.toolStartedAt.set(chunk.toolCallId, chunk.startTime);
				break;
			case 'tool-execution-end': {
				const started = this.toolStartedAt.get(chunk.toolCallId);
				const took = started ? `${chunk.endTime - started}ms` : 'unknown time';
				this.log(
					`[timing ${this.label}] tool ${chunk.toolName} took ${took}${chunk.isError ? ' (error)' : ''}`,
				);
				break;
			}
			case 'finish':
				this.log(
					`[timing ${this.label}] finished (${chunk.finishReason}) after ${this.stepCount} model steps, total ${this.elapsed()}`,
				);
				break;
			default:
				break;
		}
	}
}
