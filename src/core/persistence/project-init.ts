import fs from 'node:fs/promises';
import path from 'node:path';
import { containsDotGit } from '../executor/path-guard.js';

export type BlankProjectCheckResult =
  | { ok: true; realPath: string }
  | { ok: false; reason: string; existingEntries?: string[] };

/**
 * 新建空白项目目录安全检查（A1 · APP-03）：
 * - 拒绝符号链接跳板与 .git 内部路径；
 * - 严格拒绝非空目录（除 macOS 访达自动生成的 .DS_Store 外，若包含任何已有文件、隐藏配置或子目录一律拒绝覆盖，零写入副作用）。
 */
export async function inspectBlankProjectDirectory(dirPath: string): Promise<BlankProjectCheckResult> {
  if (!dirPath || typeof dirPath !== 'string' || !path.isAbsolute(dirPath) || dirPath.includes('\0')) {
    return { ok: false, reason: '所选文件夹路径无效。' };
  }
  let lstat;
  try {
    lstat = await fs.lstat(dirPath);
  } catch {
    return { ok: false, reason: '所选文件夹不存在或无法访问。' };
  }
  if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
    return { ok: false, reason: '所选目标不是普通文件夹（拒绝符号链接），未做任何修改。' };
  }
  let realPath: string;
  try {
    realPath = await fs.realpath(dirPath);
  } catch {
    return { ok: false, reason: '无法解析所选文件夹的真实位置，未做任何修改。' };
  }
  if (containsDotGit(realPath)) {
    return { ok: false, reason: '不能在版本记录内部目录（.git）中创建项目，未做任何修改。' };
  }

  let entries: string[];
  try {
    entries = await fs.readdir(realPath);
  } catch {
    return { ok: false, reason: '无法读取所选文件夹内容，未做任何修改。' };
  }

  const meaningful = entries.filter((name) => name !== '.DS_Store').sort();
  if (meaningful.length > 0) {
    const preview = meaningful.slice(0, 4).join('、');
    const suffix = meaningful.length > 4 ? ` 等 ${meaningful.length} 项` : '';
    return {
      ok: false,
      reason: `所选文件夹不是空的（已包含 ${preview}${suffix}）。为保护你的既有资料不被覆盖，请新建一个空文件夹，或改用「打开已有项目」。原文件夹中的文件未做任何改动。`,
      existingEntries: meaningful,
    };
  }

  return { ok: true, realPath };
}
