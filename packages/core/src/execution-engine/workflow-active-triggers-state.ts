import type { IDataObject, ITriggerResponse } from 'n8n-workflow';

export type TriggerRegistrationToken = symbol;

export type TriggerRegistration = {
	token: TriggerRegistrationToken;
	response?: ITriggerResponse;
	/** Closes started and not yet failed. The registration is not current while any is in flight. */
	closesInFlight: number;
	isPoller: boolean;
};

/**
 * Holds the in-memory trigger registrations for a single workflow, keyed by node id.
 * Poll nodes are registered here even though they do not have a trigger response.
 */
export class WorkflowActiveTriggersState {
	private readonly registrationsByNodeId = new Map<string, TriggerRegistration>();

	private pendingRegistrations = 0;

	/** Static data of the workflow object that the registered triggers save from, so a node added later shares it. */
	staticData?: IDataObject;

	/** Marks an in-flight registration using this state object. */
	beginRegistration() {
		this.pendingRegistrations += 1;
	}

	/** Marks an in-flight registration as finished. */
	finishRegistration() {
		this.pendingRegistrations -= 1;
	}

	/** Whether this state object is still being populated by an activation. */
	get hasPendingRegistrations() {
		return this.pendingRegistrations > 0;
	}

	/** Records a trigger response for a registered node. */
	addTriggerResponse(nodeId: string, response: ITriggerResponse): TriggerRegistrationToken {
		// A different response is another connection, so it gets its own token and close count.
		const existing = this.registrationsByNodeId.get(nodeId);
		if (existing?.response && existing.response !== response) this.delete(nodeId);

		const registration = this.getOrCreateRegistration(nodeId);
		registration.response = response;

		return registration.token;
	}

	/** Records a schedule trigger that registered cron state but has no response. */
	addScheduledTrigger(nodeId: string): TriggerRegistrationToken {
		return this.getOrCreateRegistration(nodeId).token;
	}

	/** Records a poller for a registered node. */
	addPoller(nodeId: string): TriggerRegistrationToken {
		return this.getOrCreateRegistration(nodeId, true).token;
	}

	private getOrCreateRegistration(nodeId: string, isPoller = false): TriggerRegistration {
		const existing = this.registrationsByNodeId.get(nodeId);
		if (existing) return existing;

		const registration: TriggerRegistration = {
			token: Symbol(nodeId),
			closesInFlight: 0,
			isPoller,
		};
		this.registrationsByNodeId.set(nodeId, registration);

		return registration;
	}

	/** The trigger response recorded for a node, if any. */
	get(nodeId: string) {
		return this.registrationsByNodeId.get(nodeId)?.response;
	}

	/** Whether the given node is registered in memory. */
	has(nodeId: string) {
		return this.registrationsByNodeId.has(nodeId);
	}

	/** Whether a node registration is still the current generation and no close of it is in flight. */
	isCurrent(nodeId: string, token: TriggerRegistrationToken) {
		const registration = this.registrationsByNodeId.get(nodeId);
		return registration?.token === token && registration.closesInFlight === 0;
	}

	/**
	 * Marks the start of a close; the node stays registered but is not current until the close fails.
	 * Returns the registration, for `reinstate`.
	 */
	retire(nodeId: string): TriggerRegistration | undefined {
		const registration = this.registrationsByNodeId.get(nodeId);
		if (registration) registration.closesInFlight += 1;

		return registration;
	}

	/** Ends a close that failed; the connection may still run, so it is current again once no other close is in flight. */
	reinstate(registration: TriggerRegistration): void {
		registration.closesInFlight -= 1;
	}

	/** Drops the registration only if it still holds the given response, so a late teardown cannot untrack a newer one. */
	deleteIfResponse(nodeId: string, response: ITriggerResponse | undefined) {
		if (this.registrationsByNodeId.get(nodeId)?.response === response) this.delete(nodeId);
	}

	/** Drops the registration recorded for a node. */
	delete(nodeId: string) {
		this.registrationsByNodeId.delete(nodeId);
	}

	/** Whether no trigger registrations have been recorded yet. */
	get isEmpty() {
		return this.registrationsByNodeId.size === 0;
	}

	/** Ids of the registered poll nodes. */
	get pollerNodeIds(): string[] {
		return [...this.registrationsByNodeId]
			.filter(([, registration]) => registration.isPoller)
			.map(([nodeId]) => nodeId);
	}

	/** Ids of the nodes registered in memory. */
	get nodeIds(): IterableIterator<string> {
		return this.registrationsByNodeId.keys();
	}

	/**
	 * Registrations that hold a trigger response to close, with their node ids,
	 * in insertion order. Response-less registrations (schedule and poll
	 * markers) are excluded — they have nothing to close.
	 */
	*closableTriggers() {
		for (const [nodeId, registration] of this.registrationsByNodeId.entries()) {
			if (registration.response) yield { nodeId, response: registration.response };
		}
	}
}
