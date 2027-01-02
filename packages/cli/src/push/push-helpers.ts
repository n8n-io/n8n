import { Container } from '@n8n/di';
import type { Request, Response } from 'express';

import type { PushConfig } from './push.config';
import { SSEPush } from './sse.push';
import type { PushRequest, PushResponse, SSEPushRequest, WebSocketPushRequest } from './types';
import { WebSocketPush } from './websocket.push';

export function isPushRequest(req: Request): req is PushRequest {
	return 'authSession' in req && 'pushRef' in req.query && typeof req.query.pushRef === 'string';
}

export function isSSEPushRequest(req: Request): req is SSEPushRequest {
	const hasWs = 'ws' in req;
	return isPushRequest(req) && (!hasWs || req.ws === undefined);
}

export function isWebSocketPushRequest(req: Request): req is WebSocketPushRequest {
	return isPushRequest(req) && 'ws' in req && req.ws !== undefined;
}

export function getPushBackend({ backend }: PushConfig): SSEPush | WebSocketPush {
	return backend === 'websocket' ? Container.get(WebSocketPush) : Container.get(SSEPush);
}

export function isWebSocketPush(backend: SSEPush | WebSocketPush): backend is WebSocketPush {
	return backend instanceof WebSocketPush;
}

export function isPushResponse(res: Response): res is PushResponse {
	return 'req' in res && isPushRequest(res.req);
}
