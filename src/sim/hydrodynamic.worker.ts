import {
  ShallowWaterCore,
  type HydroWorkerRequest,
  type HydroWorkerResponse,
} from './hydrodynamic.ts';

const core = new ShallowWaterCore();

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<HydroWorkerRequest>) => void) | null;
  postMessage: (message: HydroWorkerResponse, transfer?: Transferable[]) => void;
};

workerScope.onmessage = (ev: MessageEvent<HydroWorkerRequest>) => {
  const msg = ev.data;

  if (msg.type === 'initDem') {
    core.setDem(msg.dem);
    workerScope.postMessage({ type: 'ready' });
    return;
  }

  const res =
    msg.type === 'warmStart'
      ? core.warmStart(msg.orbitalConfig, msg.targetTimeHours, msg.spinUpHours ?? 1.5)
      : core.advanceTo(msg.orbitalConfig, msg.targetTimeHours);

  if (!res) return;

  const response: HydroWorkerResponse = {
    type: 'frame',
    requestId: msg.requestId,
    timeHours: res.timeHours,
    width: res.width,
    height: res.height,
    waterSurface: res.waterSurface,
    depth: res.depth,
    velocityU: res.velocityU,
    velocityV: res.velocityV,
    wetMask: res.wetMask,
    stats: res.stats,
  };

  workerScope.postMessage(response, [
    res.waterSurface.buffer,
    res.depth.buffer,
    res.velocityU.buffer,
    res.velocityV.buffer,
    res.wetMask.buffer,
  ]);
};
