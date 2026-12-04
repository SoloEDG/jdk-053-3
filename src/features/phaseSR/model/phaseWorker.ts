/// <reference lib="webworker" />
import { generateFrames } from '../lib/cases';
import { runPhasePipeline } from '../lib/pipeline';
import type { WorkerMessage, WorkerRequest } from './protocol';

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  const post = (msg: WorkerMessage) => scope.postMessage(msg);
  try {
    const frames = req.kind === 'runGenerated'
      ? generateFrames(req.spec)
      : req.frames.map(f => ({ h: f.h, w: f.w, data: f.data }));
    const result = runPhasePipeline({
      spec: req.spec,
      frames,
      roi: req.roi,
      reg: req.reg,
      onProgress: (stage, detail) => post({ kind: 'progress', reqId: req.reqId, stage, detail }),
    });
    post({ kind: 'done', reqId: req.reqId, result });
  } catch (err) {
    post({
      kind: 'error', reqId: req.reqId,
      message: err instanceof Error ? `${err.name}: ${err.message}\n${err.stack ?? ''}` : String(err),
    });
  }
};
