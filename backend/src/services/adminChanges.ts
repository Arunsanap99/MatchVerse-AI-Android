import { randomUUID } from 'node:crypto';
import type { Response } from 'express';

// No payload or user identifiers. Normal authorized reads fetch the affected view.
export function adminChanges() {
  let revision = randomUUID();
  const listeners = new Set<() => void>();
  return {
    notify() {
      revision = randomUUID();
      for (const wake of listeners) wake();
    },
    wait(since:unknown, res:Response) {
      if (since !== revision) { res.json({ revision }); return; }
      if (listeners.size >= 64) { res.sendStatus(503); return; }
      const cleanup = () => {
        clearTimeout(timer);
        listeners.delete(wake);
        res.off('close', cleanup);
      };
      const wake = () => {
        cleanup();
        if (!res.destroyed) res.json({ revision });
      };
      const timer = setTimeout(wake, 14000);
      listeners.add(wake);
      res.once('close', cleanup);
    },
  };
}
