type BusyRef = { current: boolean };

// 单独记录锁的持有者。加载新项目也会推进序号，但不一定已发起新操作。
const owners = new WeakMap<BusyRef, number>();

export async function runGuardedAsyncAction<T>(ctx: {
  busyRef: BusyRef;
  seqRef: { current: number };
  mountedRef: { current: boolean };
  setBusy: (busy: boolean) => void;
  setError: (error: string | null) => void;
  setNotice?: (notice: null) => void;
  run: () => Promise<T>;
  onSuccess: (value: T) => void;
  onSettled?: () => void;
}): Promise<T | null> {
  if (!ctx.mountedRef.current || ctx.busyRef.current) return null;
  ctx.busyRef.current = true;
  const seq = ++ctx.seqRef.current;
  owners.set(ctx.busyRef, seq);
  const current = () => ctx.mountedRef.current && ctx.seqRef.current === seq;
  try {
    ctx.setBusy(true);
    ctx.setError(null);
    ctx.setNotice?.(null);
    const value = await ctx.run();
    if (!current()) return null;
    ctx.onSuccess(value);
    return value;
  } catch (err) {
    if (current()) ctx.setError(err instanceof Error ? err.message : String(err));
    return null;
  } finally {
    if (owners.get(ctx.busyRef) === seq) {
      owners.delete(ctx.busyRef);
      ctx.busyRef.current = false;
      if (current()) {
        ctx.setBusy(false);
        ctx.onSettled?.();
      }
    }
  }
}
