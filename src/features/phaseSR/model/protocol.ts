import type { PhaseCaseSpec, PhaseResult, Rect } from '../lib/types';

export interface FramePayload {
  h: number;
  w: number;
  data: Float32Array;
}

export interface RunAssetRequest {
  kind: 'runAsset';
  reqId: number;
  spec: PhaseCaseSpec;
  frames: FramePayload[];
  roi?: Rect;
  reg?: number;
}

export interface RunGeneratedRequest {
  kind: 'runGenerated';
  reqId: number;
  spec: PhaseCaseSpec;
  roi?: Rect;
  reg?: number;
}

export type WorkerRequest = RunAssetRequest | RunGeneratedRequest;

export interface WorkerProgress {
  kind: 'progress';
  reqId: number;
  stage: string;
  detail?: string;
}

export interface WorkerDone {
  kind: 'done';
  reqId: number;
  result: PhaseResult;
}

export interface WorkerError {
  kind: 'error';
  reqId: number;
  message: string;
}

export type WorkerMessage = WorkerProgress | WorkerDone | WorkerError;
