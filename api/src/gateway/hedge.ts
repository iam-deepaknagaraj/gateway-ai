/**
 * A second request when the first is slow: whichever answers first is kept and the other is cancelled. A failure does not win
 * while the other may still answer. If neither does, the first one's outcome is returned, so normal fallback handles it.
 */
type Call = (signal: AbortSignal) => Promise<Response>;

export async function hedge(first: Call, second: Call, afterMs: number, signal: AbortSignal): Promise<{ res: Response; secondWon: boolean; secondSent: boolean }> {
  const stopFirst = new AbortController();
  const stopSecond = new AbortController();
  const one = first(AbortSignal.any([signal, stopFirst.signal]));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const early = await Promise.race([one.then(() => true, () => true), new Promise<boolean>((r) => (timer = setTimeout(r, afterMs, false)))]);
  clearTimeout(timer);
  if (early || signal.aborted) return { res: await one, secondWon: false, secondSent: false };

  const two = second(AbortSignal.any([signal, stopSecond.signal]));
  const good = (p: Promise<Response>) => p.then((res) => (res.ok ? res : Promise.reject(res)));
  try {
    const winner = await Promise.any([good(one).then((res) => ({ res, secondWon: false })), good(two).then((res) => ({ res, secondWon: true }))]);
    (winner.secondWon ? stopFirst : stopSecond).abort();
    return { ...winner, secondSent: true };
  } catch {
    stopSecond.abort();
    return { res: await one, secondWon: false, secondSent: true };
  }
}
