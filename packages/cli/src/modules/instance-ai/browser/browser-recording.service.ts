import { Service } from '@n8n/di';
import { BrowserStepRecorder } from '@n8n/instance-ai';

/**
 * Keeps the browser steps the Assistant took in each thread, so the user can save them as a
 * workflow. Only small step records are kept, and a thread's steps go when the thread does.
 */
@Service()
export class BrowserRecordingService {
	private readonly recordersByThread = new Map<string, BrowserStepRecorder>();

	forThread(threadId: string): BrowserStepRecorder {
		let recorder = this.recordersByThread.get(threadId);
		if (!recorder) {
			recorder = new BrowserStepRecorder();
			this.recordersByThread.set(threadId, recorder);
		}
		return recorder;
	}

	clearThread(threadId: string): void {
		this.recordersByThread.delete(threadId);
	}

	clear(): void {
		this.recordersByThread.clear();
	}
}
