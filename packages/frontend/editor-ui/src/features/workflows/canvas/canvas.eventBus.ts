import type { CanvasEventBusEvents } from './canvas.types';
import { createEventBus, type EventBus } from '@n8n/utils/event-bus';
import { hasInjectionContext, inject, type InjectionKey } from 'vue';

/** Event bus of the main editor canvas. */
export const canvasEventBus = createEventBus<CanvasEventBusEvents>();

export type CanvasEventBus = EventBus<CanvasEventBusEvents>;

/**
 * Event bus of the canvas in this subtree. A host that renders a second canvas
 * next to the editor, such as the execution preview, provides its own bus.
 * Then its events do not reach the other canvas.
 */
export const CanvasEventBusKey: InjectionKey<CanvasEventBus> = Symbol('CanvasEventBus');

/** Returns the event bus of the closest canvas host, or the main editor bus. */
export function injectCanvasEventBus(): CanvasEventBus {
	return hasInjectionContext() ? inject(CanvasEventBusKey, canvasEventBus) : canvasEventBus;
}
