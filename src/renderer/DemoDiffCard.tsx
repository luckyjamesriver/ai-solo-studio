import { useEffect, useId, useRef, useState } from 'react';
import type { DemoDiffSnapshot, DemoStage, DemoStageHonestyMeta } from './api.js';

export interface DemoDiffCardProps {
  snapshots: readonly DemoDiffSnapshot[];
  allStagesMeta: readonly DemoStageHonestyMeta[];
  currentCommitSha: string | null;
  /** 已经过 127.0.0.1 回环白名单校验的本地预览源（启用时在前后对比栏直接渲染真实两版页面画面） */
  safePreviewOrigin?: string | null;
  busy?: boolean;
  reverting?: boolean;
  lastRevertNotice?: {
    targetSnapshotId: string;
    revertedToBeforeSha: string;
    newHeadCommitSha: string;
  } | null;
  onRevertSnapshot: (snapshotId: string) => Promise<void> | void;
}

export interface SafeRevertContext {
  snapshotId: string | null;
  confirmed: boolean;
  busy: boolean;
  reverting: boolean;
  revertingRef: { current: boolean };
  onRevert: (snapshotId: string) => Promise<void> | void;
}

/**
 * 同步防连点与二次确认门禁（供组件与单测共用）：
 * 仅在选中快照有效、用户已进入二次确认且无在途回滚请求时执行回滚。
 */
export async function runSafeRevertAction(ctx: SafeRevertContext): Promise<boolean> {
  if (!ctx.snapshotId || !ctx.confirmed || ctx.busy || ctx.reverting || ctx.revertingRef.current) {
    return false;
  }
  ctx.revertingRef.current = true;
  try {
    await ctx.onRevert(ctx.snapshotId);
    return true;
  } finally {
    ctx.revertingRef.current = false;
  }
}

export function formatShortSha(sha: string | null | undefined): string {
  if (!sha) return '—';
  return sha.slice(0, 7);
}

function stageDisplayLabel(
  stage: DemoStage,
  allStagesMeta: readonly DemoStageHonestyMeta[],
): string {
  const matched = allStagesMeta.find((item) => item.stage === stage);
  return matched ? `${matched.title} ${matched.badge}` : stage;
}

function formatSnapshotTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}

/**
 * 前后真实对比卡与无损回滚（AISS-N3B 模块 2）：
 * 严格基于 `state.snapshots` 展示绑定真实 Git Commit SHA 的改动记录、
 * 交互式前后对比滑块与带二次确认 + 防连点锁的「恢复上一版」无损回滚。
 */
export function DemoDiffCard({
  snapshots,
  allStagesMeta,
  currentCommitSha,
  safePreviewOrigin = null,
  busy = false,
  reverting = false,
  lastRevertNotice = null,
  onRevertSnapshot,
}: DemoDiffCardProps) {
  const sliderId = useId();
  const ordered = [...snapshots].reverse();
  const latestId = ordered[0]?.id ?? null;

  const [selectedId, setSelectedId] = useState<string | null>(latestId);
  const [sliderRatio, setSliderRatio] = useState<number>(50);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const revertingRef = useRef(false);
  const prevLatestIdRef = useRef<string | null>(latestId);

  useEffect(() => {
    if (!ordered.length) {
      prevLatestIdRef.current = null;
      setSelectedId(null);
      setConfirmingId(null);
      return;
    }
    if (prevLatestIdRef.current !== latestId) {
      prevLatestIdRef.current = latestId;
      setSelectedId(latestId);
      setConfirmingId(null);
      return;
    }
    if (!selectedId || !ordered.some((s) => s.id === selectedId)) {
      setSelectedId(ordered[0]!.id);
    }
  }, [snapshots, latestId, selectedId]);

  const selected = ordered.find((s) => s.id === selectedId) ?? ordered[0] ?? null;
  const isConfirmOpen = selected !== null && confirmingId === selected.id;
  const actionDisabled = busy || reverting || !currentCommitSha;

  const beforeWeight = Math.max(20, Math.min(80, sliderRatio));
  const afterWeight = 100 - beforeWeight;

  const handleConfirmRevert = async () => {
    if (!selected || !currentCommitSha) return;
    const ran = await runSafeRevertAction({
      snapshotId: selected.id,
      confirmed: isConfirmOpen,
      busy,
      reverting,
      revertingRef,
      onRevert: onRevertSnapshot,
    });
    if (ran) {
      setConfirmingId(null);
    }
  };

  const normalizedOrigin = safePreviewOrigin ? safePreviewOrigin.replace(/\/+$/, '') : null;

  return (
    <section className="box stack-tight" data-testid="demo-diff-card" aria-label="前后真实对比卡与无损回滚">
      <div className="row sb">
        <div>
          <h2>前后真实对比与无损回滚</h2>
          <p className="muted">
            每条记录均绑定真实 Git 版本号（Commit SHA），支持左右对比改动并随时一键无损恢复上一版。
          </p>
        </div>
        <span className="tag" data-testid="demo-diff-count">
          共 {ordered.length} 条真实快照
          {currentCommitSha ? ` · 当前 ${formatShortSha(currentCommitSha)}` : ''}
        </span>
      </div>

      {lastRevertNotice && (
        <div className="box novice-banner novice-banner-ready" role="status" data-testid="demo-revert-result">
          <strong>
            已无损恢复至快照前版本 <code>{formatShortSha(lastRevertNotice.revertedToBeforeSha)}</code>
          </strong>
          <p className="muted">
            已生成新的安全保存点：
            <code data-testid="demo-revert-new-sha">{formatShortSha(lastRevertNotice.newHeadCommitSha)}</code>
            （历史版本完整保留，不会覆盖或丢失任何记录）。
          </p>
        </div>
      )}

      {ordered.length === 0 ? (
        <div className="box subtle-card" data-testid="demo-diff-empty">
          <p className="muted">
            尚未生成版本对比快照。初始化或推进 Demo 阶段、以及批注修改任务保存后，系统会自动登记前后 Commit SHA 对比记录。
          </p>
        </div>
      ) : (
        <>
          <div className="demo-diff-list" role="group" aria-label="历史快照列表" data-testid="demo-diff-list">
            {ordered.map((snap) => {
              const isSelected = selected?.id === snap.id;
              return (
                <button
                  key={snap.id}
                  type="button"
                  aria-pressed={isSelected}
                  className={`demo-diff-item${isSelected ? ' is-selected' : ''}`}
                  data-testid={`demo-snapshot-item-${snap.id}`}
                  data-selected={isSelected}
                  onClick={() => {
                    setSelectedId(snap.id);
                    setConfirmingId(null);
                  }}
                >
                  <div className="row sb">
                    <span className="demo-sha-pair">
                      <code>{formatShortSha(snap.beforeCommitSha)}</code>
                      <span aria-hidden="true"> → </span>
                      <code>{formatShortSha(snap.afterCommitSha)}</code>
                    </span>
                    <span className="tag">{stageDisplayLabel(snap.demoStage, allStagesMeta)}</span>
                  </div>
                  <div className="demo-diff-item-summary">{snap.summary}</div>
                  <div className="muted demo-diff-item-meta">
                    <span>改动 {snap.changedFiles.length} 个文件</span>
                    <span>关联批注 {snap.annotationIds.length} 条</span>
                    <span>{formatSnapshotTime(snap.createdAt)}</span>
                  </div>
                </button>
              );
            })}
          </div>

          {selected && (
            <div className="demo-diff-compare stack-tight" data-testid="demo-diff-compare" data-snapshot-id={selected.id}>
              <div className="demo-slider-bar">
                <label htmlFor={sliderId} className="demo-slider-label">
                  <strong>前后对比视野滑块</strong>
                  <span className="muted">
                    修改前 {beforeWeight}% ｜ 修改后 {afterWeight}%
                  </span>
                </label>
                <input
                  id={sliderId}
                  type="range"
                  className="demo-compare-slider"
                  data-testid="demo-diff-slider"
                  min={20}
                  max={80}
                  step={5}
                  value={sliderRatio}
                  aria-valuetext={`修改前占比 ${beforeWeight}%，修改后占比 ${afterWeight}%`}
                  onChange={(e) => setSliderRatio(Number(e.target.value))}
                />
              </div>

              <div
                className="demo-diff-split"
                style={{ gridTemplateColumns: `${beforeWeight}fr ${afterWeight}fr` }}
              >
                <article className="demo-diff-pane demo-diff-pane-before" data-testid="demo-diff-before">
                  <div className="row sb">
                    <span className="tag">修改前（Before）</span>
                    <code data-testid="demo-diff-before-sha">{formatShortSha(selected.beforeCommitSha)}</code>
                  </div>
                  {normalizedOrigin ? (
                    <iframe
                      title={`修改前页面预览 ${formatShortSha(selected.beforeCommitSha)}`}
                      src={`${normalizedOrigin}/__studio_rev/${selected.beforeCommitSha}/index.html`}
                      sandbox="allow-scripts allow-forms"
                      className="demo-diff-preview-frame"
                      data-testid="demo-diff-before-iframe"
                    />
                  ) : (
                    <p className="muted">
                      启动上方本地预览服务后，可直接在此查看并对比修改前后的真实页面渲染画面。
                    </p>
                  )}
                  <div className="demo-diff-meta-rows">
                    <div>
                      <span className="muted">完整版本前 12 位：</span>
                      <code>{selected.beforeCommitSha.slice(0, 12)}</code>
                    </div>
                    <div>
                      <span className="muted">对比基线文件数：</span>
                      <span>{selected.changedFiles.length} 个受影响文件</span>
                    </div>
                  </div>
                </article>

                <article className="demo-diff-pane demo-diff-pane-after" data-testid="demo-diff-after">
                  <div className="row sb">
                    <span className="tag ok">修改后（After）</span>
                    <code data-testid="demo-diff-after-sha">{formatShortSha(selected.afterCommitSha)}</code>
                  </div>
                  {normalizedOrigin && (
                    <iframe
                      title={`修改后页面预览 ${formatShortSha(selected.afterCommitSha)}`}
                      src={`${normalizedOrigin}/__studio_rev/${selected.afterCommitSha}/index.html`}
                      sandbox="allow-scripts allow-forms"
                      className="demo-diff-preview-frame"
                      data-testid="demo-diff-after-iframe"
                    />
                  )}
                  <strong>{selected.summary}</strong>
                  <div className="demo-diff-meta-rows">
                    <div>
                      <span className="muted">所属阶段：</span>
                      <span>{stageDisplayLabel(selected.demoStage, allStagesMeta)}</span>
                    </div>
                    <div>
                      <span className="muted">关联批注：</span>
                      <span>{selected.annotationIds.length} 条</span>
                    </div>
                    <div>
                      <span className="muted">记录时间：</span>
                      <span>{formatSnapshotTime(selected.createdAt)}</span>
                    </div>
                  </div>
                </article>
              </div>

              <div className="demo-diff-files-box" data-testid="demo-diff-files">
                <strong>本次真实改动文件清单（{selected.changedFiles.length}）</strong>
                <ul className="novice-guidance-list">
                  {selected.changedFiles.map((fileRel) => (
                    <li key={fileRel}>
                      <code>{fileRel}</code>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="demo-revert-bar">
                {!isConfirmOpen ? (
                  <div className="row sb">
                    <span className="muted">
                      不满意这版改动？可随时恢复到改动前版本 <code>{formatShortSha(selected.beforeCommitSha)}</code>。
                    </span>
                    <button
                      type="button"
                      className="secondary"
                      data-testid="demo-revert-trigger"
                      disabled={actionDisabled}
                      onClick={() => setConfirmingId(selected.id)}
                    >
                      恢复上一版
                    </button>
                  </div>
                ) : (
                  <div className="confirm-panel stack-tight" data-testid="demo-revert-confirm-panel">
                    <strong>
                      确认无损恢复到修改前版本 <code>{formatShortSha(selected.beforeCommitSha)}</code>？
                    </strong>
                    <p className="muted">
                      系统将以新提交的方式把站点内容恢复至 <code>{formatShortSha(selected.beforeCommitSha)}</code>，不会删除历史记录；恢复后自动重置机器验收状态以重新核验。
                    </p>
                    <div className="row">
                      <button
                        type="button"
                        data-testid="demo-revert-confirm"
                        disabled={actionDisabled}
                        onClick={() => void handleConfirmRevert()}
                      >
                        {reverting ? '正在恢复上一版…' : '确认恢复上一版'}
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        data-testid="demo-revert-cancel"
                        disabled={actionDisabled}
                        onClick={() => setConfirmingId(null)}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
