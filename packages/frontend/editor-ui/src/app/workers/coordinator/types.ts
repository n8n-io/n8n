/**
 * Coordinator Types
 *
 * This module defines types used by the coordinator SharedWorker.
 * These types are specific to the coordination layer that tracks
 * which tab's dedicated worker owns the database.
 */

import type * as Comlink from 'comlink';
import type { IDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { DataWorkerApi } from '@/app/workers/data/worker';
import type { DataWorkerContext } from '@/app/workers/data/types';

/**
 * Represents a connected tab in the coordinator
 */
export interface TabConnection {
	id: string;
	dataWorker: Comlink.Remote<DataWorkerApi>;
	/** Rejects when the tab leaves or dies, so a call routed to it does not wait forever. */
	gone: Promise<never>;
	leave: (error: Error) => void;
	/** Why this tab's data worker could not open the database. */
	openError?: Error;
}

/**
 * State of the coordinator SharedWorker
 */
export interface CoordinatorState {
	tabs: Map<string, TabConnection>;
	/** The tab whose data worker holds the database lock. */
	activeTabId: string | null;
	/** Resolves with the active tab. Rejects with `openError` when no tab can open the database. */
	owner: IDeferredPromise<TabConnection>;
	openError: Error | null;
	/** The latest context a tab sent. Each new owner gets it. */
	context: DataWorkerContext | null;
}
