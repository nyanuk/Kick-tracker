import type { DomProfileSnapshot, DomRewardsModalSnapshot } from '@kick-tracker/core';

export const WORKER_IPC_CHANNELS = {
  HEARTBEAT: 'kick-worker:heartbeat',
  API_TAP: 'kick-worker:api-tap',
  DOM_PROFILE: 'kick-worker:dom-profile',
  DOM_REWARDS: 'kick-worker:dom-rewards',
  AUTO_CLAIM_RESULT: 'kick-worker:auto-claim-result',
  COMMAND: 'kick-worker:command',
  SET_CHAT_CSS_ENABLED: 'kick-worker:set-chat-css-enabled',
} as const;

export interface WorkerApiTapPayload {
  endpointPath: string;
  payload: unknown;
  capturedAt: string;
}

export interface WorkerDomProfilePayload {
  snapshot: DomProfileSnapshot;
  capturedAt: string;
}

export interface WorkerDomRewardsPayload {
  snapshot: DomRewardsModalSnapshot;
  capturedAt: string;
}
