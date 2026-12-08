/** Only identifiers, declared names, enums and counters belong in these attributes. */
export type TraceMetadata = Record<string, string | number | boolean>;
export type TraceSpan = <T>(name: string, attributes: TraceMetadata, run: () => Promise<T>) => Promise<T>;

/** The work owns its result. A broken observer cannot skip, repeat or replace it. */
export async function observeWork<T>(observe: (run: () => Promise<T>) => Promise<unknown>, work: () => Promise<T>) {
  let execution: Promise<T> | undefined;
  const once = () => execution ??= Promise.resolve().then(work);
  try { await observe(once); } catch { /* The original business result is returned below. */ }
  return once();
}

export function traced<T>(hook: TraceSpan | undefined, name: string, attributes: TraceMetadata, work: () => Promise<T>) {
  return hook ? observeWork(run => hook(name, attributes, run), work) : work();
}
