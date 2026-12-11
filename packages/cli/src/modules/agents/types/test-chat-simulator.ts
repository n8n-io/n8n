import type { TestChatSimulator } from '@n8n/api-types';

/** The simulator that a test chat uses for all its turns. */
export interface TestChatSimulatorChoice {
	simulator: TestChatSimulator;
	/** The AI Gym providers of the chat. Absent: all built-in providers. Only for `gym`. */
	providers?: string[];
}
