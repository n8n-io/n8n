import { OperationalError } from '@n8n/errors';

export class CodeSandboxScopeClosedError extends OperationalError {
	constructor(cause?: unknown) {
		super('The code sandbox scope closed before the task ended', { cause });
	}
}

export class CodeSandboxShutdownError extends OperationalError {
	constructor() {
		super('The code sandbox accepts no new task during the shutdown');
	}
}

interface OpenScope {
	names: Set<string>;
	close: AbortController;
}

/**
 * The sandbox names that this process used for each scope that it did not close.
 * Holds at most `maxScopes` scopes. A new scope over the max drops the oldest scope,
 * and the sandbox service expires the sandboxes of a dropped scope.
 */
export class OpenScopes {
	private readonly openScopes = new Map<string, OpenScope>();

	private readonly newScopesRefusal = new AbortController();

	constructor(private readonly maxScopes: number) {}

	/** After this call, `add` throws for a scope that is not open. */
	refuseNewScopes() {
		this.newScopesRefusal.abort(new CodeSandboxShutdownError());
	}

	/** Aborts with a `CodeSandboxShutdownError` when new scopes are refused. */
	get newScopesRefused(): AbortSignal {
		return this.newScopesRefusal.signal;
	}

	/**
	 * Adds the names to the scope. Returns a signal that aborts when the scope closes.
	 * @throws {CodeSandboxShutdownError} when the scope is not open and new scopes are refused
	 */
	add(scope: string, names: string[]): AbortSignal {
		const { names: known, close } = this.openScopes.get(scope) ?? this.open(scope);
		names.forEach((name) => known.add(name));
		return close.signal;
	}

	/** Closes the scope and returns its sandbox names. An unknown scope has no names. */
	take(scope: string): string[] {
		const taken = this.openScopes.get(scope);
		this.openScopes.delete(scope);
		taken?.close.abort(new CodeSandboxScopeClosedError());
		return [...(taken?.names ?? [])];
	}

	scopes(): string[] {
		return [...this.openScopes.keys()];
	}

	private open(scope: string) {
		this.newScopesRefused.throwIfAborted();
		if (this.openScopes.size >= this.maxScopes) {
			this.dropOldestScope();
		}
		const opened = { names: new Set<string>(), close: new AbortController() };
		this.openScopes.set(scope, opened);
		return opened;
	}

	private dropOldestScope() {
		const [oldest] = this.openScopes.keys();
		this.openScopes.delete(oldest);
	}
}
