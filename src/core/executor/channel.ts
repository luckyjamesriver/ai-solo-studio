import type { ExecutorEvent } from './types.js';

function isLog(value: unknown): value is Extract<ExecutorEvent, { type: 'log' }> {
  return !!value && typeof value === 'object' && 'type' in value && value.type === 'log' &&
    'stream' in value && 'text' in value && typeof value.text === 'string';
}

/** 极简异步事件通道：生产者 push，消费者 for await。 */
export class Channel<T> implements AsyncIterable<T> {
  private queue: T[] = [];
  private waiters: ((r: IteratorResult<T>) => void)[] = [];
  private closed = false;

  push(v: T): void {
    if (this.closed) return;
    const w = this.waiters.shift();
    if (w) w({ value: v, done: false });
    else {
      // 仅合并相邻同流输出，绝不合并权限请求、状态或结构化消息。
      const last = this.queue.at(-1);
      if (isLog(v) && isLog(last) && last.stream === v.stream && last.text.length + v.text.length <= 16384) {
        this.queue[this.queue.length - 1] = { ...last, text: last.text + v.text };
      } else this.queue.push(v);
    }
  }

  close(): void {
    this.closed = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined as never, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.queue.length) return Promise.resolve({ value: this.queue.shift()!, done: false });
        if (this.closed) return Promise.resolve({ value: undefined as never, done: true });
        return new Promise((r) => this.waiters.push(r));
      },
    };
  }
}
