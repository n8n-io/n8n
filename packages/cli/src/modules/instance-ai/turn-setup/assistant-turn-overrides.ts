import { Service } from '@n8n/di';

/**
 * Where the connection tests of one credential type go instead of the provider.
 * See `InstanceAiEvalCredentialTestTargetRequest`.
 */
export interface AssistantCredentialTestTarget {
	credentialType: string;
	baseUrl: string;
	urlField: string;
}

/** Runs work that makes nodes send requests, and decides where those requests go. */
export type NodeRequestScope = <T>(work: () => Promise<T>) => Promise<T>;

/**
 * Per-thread overrides of Assistant turns. The turn environment factory reads
 * the credential settings for both runtimes. The Assistant agent also reads the
 * prompt version and the observer threshold. Each method returns "no override" here,
 * so normal runtime keeps its default behavior.
 *
 * To supply overrides, extend this class and register the instance with
 * `Container.set(AssistantTurnOverrides, instance)` before the module resolves
 * a service that injects it. Product code then never imports the implementation.
 */
@Service()
export class AssistantTurnOverrides {
	/** The credential ids that the thread can see. `undefined` shows all credentials. */
	getCredentialIdAllowlist(_threadId: string): string[] | undefined {
		return undefined;
	}

	/** Whether the connection test of the credential passes without a call to the provider. */
	shouldBypassCredentialTest(_threadId: string, _credentialId: string): boolean {
		return false;
	}

	/** Where the connection tests of a credential type go instead of the provider. */
	getCredentialTestTarget(
		_threadId: string,
		_credentialType: string,
	): AssistantCredentialTestTarget | undefined {
		return undefined;
	}

	/**
	 * Runs work that makes nodes send requests for the thread: a lookup of a node's options,
	 * a credential test, a workflow run that the Assistant starts. An override decides where
	 * those requests go.
	 */
	async runNodeRequests<T>(_threadId: string, work: () => Promise<T>): Promise<T> {
		return await work();
	}

	/** The prompt profile version of the thread. `undefined` uses the experiment assignment. */
	getPromptVersion(_threadId: string): string | undefined {
		return undefined;
	}

	/** The observer threshold of the thread, in tokens. `undefined` uses the configured threshold. */
	getObserverThresholdTokens(_threadId: string): number | undefined {
		return undefined;
	}
}
