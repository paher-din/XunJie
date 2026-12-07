import type { createScheduledTaskService } from './service.js';

/**
 * A local app has no external clock. The page and the scheduler share one process, so a
 * short interval is enough: due times are stored as instants and missed runs only need the
 * most recent slot, never a replay of every slot that passed while the app was closed.
 */
export function startScheduledTaskScheduler(service: ReturnType<typeof createScheduledTaskService>) {
  let stopped = false;
  const tick = () => { if (!stopped) void service.tick(); };
  const warmup = setTimeout(tick, 4_000);
  const timer = setInterval(tick, 20_000);
  timer.unref?.();
  warmup.unref?.();
  return {
    stop() {
      stopped = true;
      clearTimeout(warmup);
      clearInterval(timer);
    },
    tick: service.tick,
  };
}
