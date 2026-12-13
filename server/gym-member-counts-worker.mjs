import { parentPort, workerData } from 'node:worker_threads';
import { readGymMemberCounts, readGymSnapshots } from './gym-member-counts.ts';

// El mismo hilo sirve los dos trabajos de solo lectura: los totales de socios y el resumen.
parentPort.postMessage(
  workerData.job === 'snapshots'
    ? readGymSnapshots(workerData.root, workerData.ids)
    : readGymMemberCounts(workerData.root, workerData.ids),
);
