/**
 * Fire-and-forget work (phone pushes after a notification is stored, etc.).
 *
 * On a long-running server these simply run in the background. On serverless hosts
 * (Vercel) the function can be frozen as soon as the response is sent, so the server
 * flushes pending tasks before ending each response (see server.ts).
 */
const pending = new Set<Promise<unknown>>();

export function trackBackgroundTask<T>(task: Promise<T>): Promise<T> {
  const p = task.catch(() => undefined) as Promise<unknown>;
  pending.add(p);
  void p.finally(() => pending.delete(p));
  return task;
}

/** Wait (bounded) until every tracked task, including ones they start, has settled. */
export async function flushBackgroundTasks(timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (pending.size && Date.now() < deadline) {
    const remaining = deadline - Date.now();
    await Promise.race([Promise.allSettled([...pending]), new Promise((r) => setTimeout(r, remaining))]);
  }
}

export function hasBackgroundTasks() {
  return pending.size > 0;
}
