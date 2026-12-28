/** 仅在上一次读取完成后安排下次。清理同时使在途读取失效。 */
export function startPolling(delay: number, read: (alive: () => boolean) => Promise<void>) {
  let active = true;
  const alive = () => active;
  const tick = async () => {
    try {
      await read(alive);
    } finally {
      if (active) timer = setTimeout(tick, delay);
    }
  };
  let timer = setTimeout(tick, delay);
  return () => {
    active = false;
    clearTimeout(timer);
  };
}
