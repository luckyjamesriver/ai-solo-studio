import { spawn, type ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { hostEnv } from '../env/host-env.js';

/** 进程的真实结束方式。只有 exited && code === 0 才算正常成功。 */
export type ProcOutcome =
  | { kind: 'exited'; code: number }
  | { kind: 'signaled'; signal: NodeJS.Signals }
  | { kind: 'stopped' }
  | { kind: 'timed_out' }
  | { kind: 'spawn_error'; message: string };

export interface ProcResult {
  outcome: ProcOutcome;
  stdout: string;
  stderr: string;
  /** 仅当 captureStdoutBuffer 为 true 时填充，保留原始 stdout 字节流（绝不经 UTF-8 解码损坏二进制） */
  stdoutBuffer?: Buffer;
  durationMs: number;
  /** stdout 是否超出 maxOutputBytes 被截断 */
  stdoutTruncated?: boolean;
  /** stderr 是否超出 maxOutputBytes 被截断 */
  stderrTruncated?: boolean;
  /** stdout 或 stderr 任一被截断时为 true */
  truncated?: boolean;
}

export interface RunOptions {
  cwd: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  stdin?: string;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  /** 每级信号之间的等待时间（SIGINT → SIGTERM → SIGKILL） */
  killGraceMs?: number;
  maxOutputBytes?: number;
  /** 为 true 时在 ProcResult.stdoutBuffer 返回无损原始字节，用于二进制输出读取 */
  captureStdoutBuffer?: boolean;
}

export interface RunningProc {
  result: Promise<ProcResult>;
  /** 请求停止：SIGINT，宽限期后 SIGTERM，再宽限期后 SIGKILL。 */
  stop(): void;
  readonly pid: number | undefined;
}

export function isSuccess(r: ProcResult): boolean {
  return r.outcome.kind === 'exited' && r.outcome.code === 0;
}

/** 按 UTF-8 边界安全丢弃末尾被字节上限切半的不完整多字节字符，保证解码后字节数严格 <= 上限且无尾乱码。 */
function decodeUtf8WithinBudget(chunks: Buffer[]): string {
  if (chunks.length === 0) return '';
  const merged = Buffer.concat(chunks);
  let end = merged.length;
  // 最多回退 3 字节检查末尾是否是不完整的 UTF-8 序列起始字节
  let back = 0;
  while (end > 0 && back < 4 && (merged[end - 1]! & 0xc0) === 0x80) {
    end -= 1;
    back += 1;
  }
  if (end > 0) {
    const lead = merged[end - 1]!;
    let expectedLen = 1;
    if ((lead & 0xe0) === 0xc0) expectedLen = 2;
    else if ((lead & 0xf0) === 0xe0) expectedLen = 3;
    else if ((lead & 0xf8) === 0xf0) expectedLen = 4;
    if (back + 1 < expectedLen) {
      end -= 1;
    } else {
      end = merged.length;
    }
  }
  return merged.subarray(0, end).toString('utf8');
}

/** 主进程退出后允许管道排空。继承写端的后代不能无限延长等待。 */
export function onChildDrained(
  child: ChildProcess,
  done: (code: number | null, signal: NodeJS.Signals | null, forcedDrain: boolean) => void,
  onExit?: () => void,
) {
  let timer: NodeJS.Timeout | undefined;
  let finished = false;
  const finish = (code: number | null, signal: NodeJS.Signals | null, forcedDrain: boolean) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    done(code, signal, forcedDrain);
  };
  const drain = (code: number | null, signal: NodeJS.Signals | null) => {
    if (finished || timer) return;
    timer = setTimeout(() => {
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.stdin?.destroy();
      finish(code, signal, true);
    }, 250);
  };
  child.once('exit', (code, signal) => {
    onExit?.();
    drain(code, signal);
  });
  child.once('close', (code, signal) => finish(code, signal, false));
  return () => drain(null, 'SIGKILL');
}

/** 启动子进程。始终使用参数数组，不经过 shell，避免命令注入。 */
export function runProcess(command: string, args: readonly string[], opts: RunOptions): RunningProc {
  const started = Date.now();
  const grace = opts.killGraceMs ?? 5000;
  const maxBytes = Math.max(0, opts.maxOutputBytes ?? 2_000_000);
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  const stdoutStreamDecoder = opts.onStdout ? new StringDecoder('utf8') : null;
  const stderrStreamDecoder = opts.onStderr ? new StringDecoder('utf8') : null;
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let stdoutTruncated = false;
  let stderrTruncated = false;
  let reason: 'stopped' | 'timed_out' | null = null;
  let child: ChildProcess | undefined;
  const timers: NodeJS.Timeout[] = [];
  const alive = () => !!child && child.exitCode === null && child.signalCode === null;

  let afterKill: () => void;
  const escalate = () => {
    if (!alive()) return;
    child!.kill('SIGINT');
    timers.push(
      setTimeout(() => {
        if (alive()) child!.kill('SIGTERM');
        timers.push(setTimeout(() => {
          if (alive() && child!.kill('SIGKILL')) afterKill();
        }, grace));
      }, grace),
    );
  };

  const result = new Promise<ProcResult>((resolve) => {
    let settled = false;
    const finish = (outcome: ProcOutcome) => {
      if (settled) return;
      settled = true;
      timers.forEach(clearTimeout);
      if (stdoutStreamDecoder && opts.onStdout) {
        const tail = stdoutStreamDecoder.end();
        if (tail) opts.onStdout(tail);
      }
      if (stderrStreamDecoder && opts.onStderr) {
        const tail = stderrStreamDecoder.end();
        if (tail) opts.onStderr(tail);
      }
      const stdoutBuffer = opts.captureStdoutBuffer ? Buffer.concat(stdoutChunks) : undefined;
      const stdout = opts.captureStdoutBuffer ? '' : decodeUtf8WithinBudget(stdoutChunks);
      const stderr = decodeUtf8WithinBudget(stderrChunks);
      resolve({
        outcome,
        stdout,
        stderr,
        ...(stdoutBuffer !== undefined ? { stdoutBuffer } : {}),
        durationMs: Date.now() - started,
        stdoutTruncated,
        stderrTruncated,
        truncated: stdoutTruncated || stderrTruncated,
      });
    };
    try {
      child = spawn(command, [...args], {
        cwd: opts.cwd,
        env: opts.env ?? hostEnv(),
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) {
      finish({ kind: 'spawn_error', message: (e as Error).message });
      return;
    }
    child.on('error', (err) => finish({ kind: 'spawn_error', message: err.message }));
    child.stdout?.on('data', (raw: Buffer | string) => {
      const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8');
      if (buf.byteLength > 0) {
        if (stdoutBytes < maxBytes) {
          const remaining = maxBytes - stdoutBytes;
          if (buf.byteLength <= remaining) {
            stdoutChunks.push(buf);
            stdoutBytes += buf.byteLength;
          } else {
            if (remaining > 0) stdoutChunks.push(buf.subarray(0, remaining));
            stdoutBytes = maxBytes;
            stdoutTruncated = true;
          }
        } else {
          stdoutTruncated = true;
        }
      }
      if (stdoutStreamDecoder && opts.onStdout) {
        const decoded = stdoutStreamDecoder.write(buf);
        if (decoded) opts.onStdout(decoded);
      }
    });
    child.stderr?.on('data', (raw: Buffer | string) => {
      const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8');
      if (buf.byteLength > 0) {
        if (stderrBytes < maxBytes) {
          const remaining = maxBytes - stderrBytes;
          if (buf.byteLength <= remaining) {
            stderrChunks.push(buf);
            stderrBytes += buf.byteLength;
          } else {
            if (remaining > 0) stderrChunks.push(buf.subarray(0, remaining));
            stderrBytes = maxBytes;
            stderrTruncated = true;
          }
        } else {
          stderrTruncated = true;
        }
      }
      if (stderrStreamDecoder && opts.onStderr) {
        const decoded = stderrStreamDecoder.write(buf);
        if (decoded) opts.onStderr(decoded);
      }
    });
    afterKill = onChildDrained(child, (code, signal) => {
      if (reason) return finish({ kind: reason });
      if (signal) return finish({ kind: 'signaled', signal });
      finish({ kind: 'exited', code: code ?? -1 });
    }, () => timers.forEach(clearTimeout));
    child.stdin?.on('error', () => {});
    child.stdin?.end(opts.stdin ?? '');
    if (opts.timeoutMs) {
      timers.push(
        setTimeout(() => {
          if (!reason) reason = 'timed_out';
          escalate();
        }, opts.timeoutMs),
      );
    }
  });

  return {
    result,
    stop() {
      if (!alive()) return;
      if (!reason) reason = 'stopped';
      escalate();
    },
    get pid() {
      return child?.pid;
    },
  };
}

export function run(command: string, args: readonly string[], opts: RunOptions): Promise<ProcResult> {
  return runProcess(command, args, opts).result;
}
