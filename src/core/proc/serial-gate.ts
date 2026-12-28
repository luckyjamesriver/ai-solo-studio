export class SerialGate {
  private tail = Promise.resolve();
  private active = 0;

  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  // 排队中的写入也要阻止关闭项目。
  runTracked<T>(fn: () => Promise<T>): Promise<T> {
    this.active++;
    return this.run(fn).finally(() => { this.active--; });
  }

  hasActive(): boolean {
    return this.active > 0;
  }
}
