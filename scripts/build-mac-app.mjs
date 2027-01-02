// 构建独立可双击/可脱离源码终端启动的 macOS 桌面应用包（dist/AI Solo Studio.app）
// 用法：npm run build:app（先执行 npm run build，再组装 Contents/Resources/app 并执行本地 ad-hoc 签名校验）
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runChecked(cmd, args, label, allowNonZero = false) {
  const res = spawnSync(cmd, args, {
    cwd: root,
    shell: false,
    encoding: 'utf8',
  });
  if (res.error) {
    throw new Error(`${label} 启动失败：${res.error.message}`);
  }
  if (!allowNonZero && res.status !== 0) {
    throw new Error(
      `${label} 失败（exit=${res.status}）：${(res.stderr || res.stdout || '').trim()}`,
    );
  }
  return res;
}

function resolveRuntimeDependencyClosure(rootDir, seedPackages) {
  const nodeModulesDir = path.join(rootDir, 'node_modules');
  const visited = new Set();
  const queue = [...seedPackages];

  while (queue.length > 0) {
    const pkgName = queue.shift();
    if (!pkgName || visited.has(pkgName)) continue;
    const pkgDir = path.join(nodeModulesDir, ...pkgName.split('/'));
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    if (!fs.existsSync(pkgJsonPath)) {
      continue;
    }
    visited.add(pkgName);
    const meta = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    const deps = {
      ...(meta.dependencies ?? {}),
      ...(meta.optionalDependencies ?? {}),
    };
    for (const depName of Object.keys(deps)) {
      if (!visited.has(depName)) {
        queue.push(depName);
      }
    }
  }

  return [...visited].sort();
}

async function computeFileSha256(filePath) {
  const buf = await fsp.readFile(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function walkRegularFiles(baseDir, relPrefix = '') {
  const entries = await fsp.readdir(baseDir, { withFileTypes: true });
  const results = [];
  for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
    const full = path.join(baseDir, ent.name);
    if (ent.isDirectory()) {
      results.push(...(await walkRegularFiles(full, rel)));
    } else if (ent.isFile()) {
      results.push({ rel, full });
    }
  }
  return results;
}

async function main() {
  if (process.platform !== 'darwin') {
    throw new Error(`当前脚本仅面向 macOS 应用打包（当前平台：${process.platform}）。`);
  }

  const pkgJson = JSON.parse(await fsp.readFile(path.join(root, 'package.json'), 'utf8'));
  const electronTemplateApp = path.join(root, 'node_modules', 'electron', 'dist', 'Electron.app');
  const distElectronDir = path.join(root, 'dist-electron');
  const distRendererDir = path.join(root, 'dist-renderer');

  for (const requiredPath of [
    electronTemplateApp,
    path.join(distElectronDir, 'main', 'index.js'),
    path.join(distElectronDir, 'preload', 'index.cjs'),
    path.join(distRendererDir, 'index.html'),
  ]) {
    if (!fs.existsSync(requiredPath)) {
      throw new Error(`缺少构建产物或 Electron 运行时模板：${requiredPath}（请先运行 npm run build）`);
    }
  }

  const distDir = path.join(root, 'dist');
  const appBundlePath = path.join(distDir, 'AI Solo Studio.app');
  await fsp.mkdir(distDir, { recursive: true });
  await fsp.rm(appBundlePath, { recursive: true, force: true });

  // 1. 优先使用 macOS /bin/cp -Rc 利用 APFS 克隆并保留 Framework 符号链接；若目标卷不支持 clonefile 则自动回退 -R
  const cloneRes = runChecked('/bin/cp', ['-Rc', electronTemplateApp, appBundlePath], '复制 Electron.app 骨架', true);
  if (cloneRes.status !== 0) {
    await fsp.rm(appBundlePath, { recursive: true, force: true });
    runChecked('/bin/cp', ['-R', electronTemplateApp, appBundlePath], '复制 Electron.app 骨架（标准回退）');
  }

  // 2. 移除默认占位 default_app.asar，注入正式 Contents/Resources/app 载荷（触发 app.isPackaged === true）
  const resourcesDir = path.join(appBundlePath, 'Contents', 'Resources');
  await fsp.rm(path.join(resourcesDir, 'default_app.asar'), { force: true });

  const appPayloadDir = path.join(resourcesDir, 'app');
  await fsp.mkdir(appPayloadDir, { recursive: true });

  const runtimeSeeds = Object.keys(pkgJson.dependencies ?? {}).filter(
    (dep) => dep !== 'react' && dep !== 'react-dom',
  );
  const bundledRuntimePackages = resolveRuntimeDependencyClosure(root, runtimeSeeds);

  const runtimePkgJson = {
    name: pkgJson.name,
    productName: 'AI Solo Studio',
    version: pkgJson.version,
    private: true,
    description: pkgJson.description,
    license: pkgJson.license,
    type: pkgJson.type,
    main: pkgJson.main,
    dependencies: Object.fromEntries(
      runtimeSeeds.map((k) => [k, pkgJson.dependencies[k]]),
    ),
  };
  await fsp.writeFile(
    path.join(appPayloadDir, 'package.json'),
    `${JSON.stringify(runtimePkgJson, null, 2)}\n`,
    'utf8',
  );

  await fsp.cp(distElectronDir, path.join(appPayloadDir, 'dist-electron'), { recursive: true });
  await fsp.cp(distRendererDir, path.join(appPayloadDir, 'dist-renderer'), { recursive: true });

  const targetNodeModules = path.join(appPayloadDir, 'node_modules');
  await fsp.mkdir(targetNodeModules, { recursive: true });
  for (const pkgName of bundledRuntimePackages) {
    const srcPkgDir = path.join(root, 'node_modules', ...pkgName.split('/'));
    const dstPkgDir = path.join(targetNodeModules, ...pkgName.split('/'));
    await fsp.mkdir(path.dirname(dstPkgDir), { recursive: true });
    await fsp.cp(srcPkgDir, dstPkgDir, { recursive: true });
  }

  // 3. 重命名主可执行文件与 4 个 Chromium Helper 子包为正式应用名（使 Electron 原生判定 app.isPackaged === true）
  const appExecName = 'AI Solo Studio';
  const frameworksDir = path.join(appBundlePath, 'Contents', 'Frameworks');
  const helperVariants = [
    { suffix: '', idSuffix: '' },
    { suffix: ' (GPU)', idSuffix: '.gpu' },
    { suffix: ' (Plugin)', idSuffix: '.plugin' },
    { suffix: ' (Renderer)', idSuffix: '.renderer' },
  ];
  for (const hv of helperVariants) {
    const oldHelperName = `Electron Helper${hv.suffix}`;
    const newHelperName = `${appExecName} Helper${hv.suffix}`;
    const oldHelperApp = path.join(frameworksDir, `${oldHelperName}.app`);
    const newHelperApp = path.join(frameworksDir, `${newHelperName}.app`);
    if (fs.existsSync(oldHelperApp)) {
      await fsp.rename(
        path.join(oldHelperApp, 'Contents', 'MacOS', oldHelperName),
        path.join(oldHelperApp, 'Contents', 'MacOS', newHelperName),
      );
      const helperPlist = path.join(oldHelperApp, 'Contents', 'Info.plist');
      const setExecRes = runChecked(
        '/usr/libexec/PlistBuddy',
        ['-c', `Set :CFBundleExecutable "${newHelperName}"`, helperPlist],
        `Helper CFBundleExecutable(${newHelperName})`,
        true,
      );
      if (setExecRes.status !== 0) {
        runChecked(
          '/usr/libexec/PlistBuddy',
          ['-c', `Add :CFBundleExecutable string "${newHelperName}"`, helperPlist],
          `Helper Add CFBundleExecutable(${newHelperName})`,
        );
      }
      runChecked(
        '/usr/libexec/PlistBuddy',
        ['-c', `Set :CFBundleName "${newHelperName}"`, helperPlist],
        `Helper CFBundleName(${newHelperName})`,
      );
      runChecked(
        '/usr/libexec/PlistBuddy',
        ['-c', `Set :CFBundleIdentifier studio.aisolo.desktop.helper${hv.idSuffix}`, helperPlist],
        `Helper CFBundleIdentifier(${newHelperName})`,
      );
      await fsp.rename(oldHelperApp, newHelperApp);
    }
  }

  const macOsBinDir = path.join(appBundlePath, 'Contents', 'MacOS');
  await fsp.rename(path.join(macOsBinDir, 'Electron'), path.join(macOsBinDir, appExecName));

  // 4. 更新主应用 Info.plist 元数据并移除 default_app.asar 的旧完整性校验段
  const infoPlistPath = path.join(appBundlePath, 'Contents', 'Info.plist');
  const plistCommands = [
    [`Set :CFBundleExecutable "${appExecName}"`, false],
    [`Set :CFBundleDisplayName "${appExecName}"`, false],
    [`Set :CFBundleName "${appExecName}"`, false],
    ['Set :CFBundleIdentifier studio.aisolo.desktop', false],
    [`Set :CFBundleShortVersionString ${pkgJson.version}`, false],
    [`Set :CFBundleVersion ${pkgJson.version}`, false],
    ['Delete :ElectronAsarIntegrity', true],
  ];
  for (const [cmdStr, allowFail] of plistCommands) {
    runChecked('/usr/libexec/PlistBuddy', ['-c', cmdStr, infoPlistPath], `PlistBuddy(${cmdStr})`, allowFail);
  }

  // 5. 执行本地 ad-hoc 深度签名与严格签名结构校验（不关闭 macOS Gatekeeper，Apple 公证需独立开发者证书另行配置）
  runChecked('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', appBundlePath], 'codesign ad-hoc 签名');
  runChecked('/usr/bin/codesign', ['--verify', '--deep', '--strict', appBundlePath], 'codesign 严格校验');

  // 6. 计算主可执行文件与 Resources/app 载荷清单 SHA-256 指纹并输出可核验摘要
  const executablePath = path.join(appBundlePath, 'Contents', 'MacOS', appExecName);
  const executableSha256 = await computeFileSha256(executablePath);
  const payloadFiles = await walkRegularFiles(appPayloadDir);
  const manifestHash = crypto.createHash('sha256');
  for (const f of payloadFiles) {
    const fileSha = await computeFileSha256(f.full);
    manifestHash.update(`${f.rel}:${fileSha}\n`);
  }
  const appPayloadManifestSha256 = manifestHash.digest('hex');

  const gitHeadRes = runChecked('/usr/bin/git', ['rev-parse', 'HEAD'], '读取 Git HEAD', true);
  const gitTreeRes = runChecked('/usr/bin/git', ['rev-parse', 'HEAD^{tree}'], '读取 Git Tree', true);
  const gitStatusRes = runChecked('/usr/bin/git', ['status', '--porcelain'], '读取 Git 工作区净度', true);

  const summary = {
    appName: 'AI Solo Studio',
    version: pkgJson.version,
    gitHeadSha: gitHeadRes.status === 0 ? gitHeadRes.stdout.trim() : null,
    gitTreeSha: gitTreeRes.status === 0 ? gitTreeRes.stdout.trim() : null,
    gitWorktreeCleanAtBuild: gitStatusRes.status === 0 ? gitStatusRes.stdout.trim().length === 0 : null,
    appBundlePath,
    executablePath,
    executableSha256,
    appPayloadFileCount: payloadFiles.length,
    appPayloadManifestSha256,
    bundledRuntimePackages,
    codesignAdHocVerified: true,
    appleNotarizationStatus: 'NOT_CONFIGURED (ad-hoc local build; macOS Gatekeeper kept enabled)',
    builtAt: new Date().toISOString(),
  };

  const metaOutPath = path.join(distDir, 'build-mac-app-manifest.json');
  await fsp.writeFile(metaOutPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(summary, null, 2));
}

await main();
