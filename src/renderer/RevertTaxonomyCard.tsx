import { useEffect, useRef, useState } from 'react';
import type {
  PublishReleaseRecord,
  PublishRollbackInput,
  PublishRollbackResult,
  RevertTaxonomyEntry,
} from './api.js';

export interface RevertTaxonomyCardProps {
  revertTaxonomy: readonly RevertTaxonomyEntry[];
  releases: PublishReleaseRecord[];
  latestDeploymentId: string | null;
  checkedCommitSha?: string | null;
  disclosureAccepted: boolean;
  cloudflareAvailable?: boolean;
  busy?: boolean;
  rollingBack?: boolean;
  lastRollbackResult: PublishRollbackResult | null;
  onRollback: (input: PublishRollbackInput) => Promise<boolean | void> | boolean | void;
}

type PendingRollback =
  | { kind: 'code_tag'; releaseTag: string; commitSha: string; expectedCurrentHeadSha: string }
  | { kind: 'edge_deployment'; deploymentId: string; releaseTag: string };

/**
 * 四维回退分类说明与历史发布一键回滚卡（AISS-N4B）。
 * 清晰区分代码 Tag 回退、边缘托管回滚、数据备份恢复与不可自动撤销的外部业务行为。
 */
export function RevertTaxonomyCard({
  revertTaxonomy,
  releases,
  latestDeploymentId,
  checkedCommitSha,
  disclosureAccepted,
  cloudflareAvailable = true,
  busy = false,
  rollingBack = false,
  lastRollbackResult,
  onRollback,
}: RevertTaxonomyCardProps) {
  const [pending, setPending] = useState<PendingRollback | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const submittingRef = useRef(false);

  const orderedReleases = [...releases].reverse();
  const pendingEdgeBlocked =
    pending?.kind === 'edge_deployment' && (!disclosureAccepted || !cloudflareAvailable);

  useEffect(() => {
    if (!pending) return;
    if (pending.kind === 'code_tag') {
      if (checkedCommitSha !== pending.expectedCurrentHeadSha || !releases.some((r) => r.releaseTag === pending.releaseTag)) {
        setPending(null);
        setConfirmed(false);
      }
      return;
    }
    const edgeStillValid =
      disclosureAccepted &&
      cloudflareAvailable &&
      releases.some(
        (r) =>
          r.channel === 'cloudflare_pages' && r.cloudflareDeploymentId === pending.deploymentId,
      );
    if (!edgeStillValid) {
      setPending(null);
      setConfirmed(false);
    }
  }, [pending, releases, checkedCommitSha, disclosureAccepted, cloudflareAvailable]);

  const openConfirm = (next: PendingRollback) => {
    setPending(next);
    setConfirmed(false);
  };

  const executeConfirm = async () => {
    if (!pending || !confirmed || busy || submittingRef.current || pendingEdgeBlocked) return;
    if (pending.kind === 'code_tag' && checkedCommitSha !== pending.expectedCurrentHeadSha) return;
    submittingRef.current = true;
    try {
      const res =
        pending.kind === 'code_tag'
          ? await onRollback({
              kind: 'code_tag',
              releaseTag: pending.releaseTag,
              expectedCurrentHeadSha: pending.expectedCurrentHeadSha,
              confirmRollback: true,
            })
          : await onRollback({
              kind: 'edge_deployment',
              deploymentId: pending.deploymentId,
              confirmRollback: true,
            });
      if (res !== false) {
        setPending(null);
        setConfirmed(false);
      }
    } finally {
      submittingRef.current = false;
    }
  };

  return (
    <section className="box stack" data-testid="publish-revert-card">
      <div>
        <h2>多维回退机制与发布历史</h2>
        <p className="muted">
          明确区分四类回退边界，绝不混淆本地代码恢复、云端托管回滚与不可自动撤销的外部业务行为。
        </p>
      </div>

      {/* 1. 四维回退分类说明 */}
      <div className="publish-taxonomy-grid" data-testid="publish-revert-taxonomy">
        {revertTaxonomy.map((entry) => (
          <article
            key={entry.kind}
            className="publish-taxonomy-item stack"
            data-testid={`publish-revert-dim-${entry.kind}`}
          >
            <div className="row sb">
              <h3>{entry.title}</h3>
              <span className={entry.automatedInStudio ? 'tag ok' : 'tag warn'}>
                {entry.automatedInStudio ? '工作台可自动执行' : '需人工线下跟进 / 不可自动撤销'}
              </span>
            </div>
            <p className="muted">
              <strong>影响范围：</strong>
              {entry.scope}
            </p>
            <p className="muted">{entry.plainDescription}</p>
            <p className="muted">
              <strong>边界说明：</strong>
              {entry.boundaryNote}
            </p>
            <p className="demo-plain-suggestion">操作指引：{entry.actionHint}</p>
          </article>
        ))}
      </div>

      {/* 2. 最近回退结果反馈 */}
      {lastRollbackResult && (
        <div className="box novice-banner-ready stack" data-testid="publish-rollback-result">
          {lastRollbackResult.kind === 'code_tag' ? (
            <>
              <strong>
                已完成代码版本无损回退至 <code>{lastRollbackResult.releaseTag}</code>
              </strong>
              <p className="muted">
                目标保存点：<code>{lastRollbackResult.targetCommitSha.slice(0, 7)}</code> · 新保存点：
                <code data-testid="publish-rollback-new-sha">
                  {lastRollbackResult.newHeadCommitSha.slice(0, 7)}
                </code>
              </p>
              <p className="muted">
                已自动重置机器验收状态并重新锁定发布；如需再次上线，请返回站点 Demo 工作台重新运行双轨验收。
              </p>
            </>
          ) : (
            <>
              <strong>
                已完成 Cloudflare Pages 线上部署回滚（部署编号{' '}
                <code>{lastRollbackResult.deploymentId}</code>）
              </strong>
              <p className="muted">
                当前激活边缘域名：<code>{lastRollbackResult.deploymentDomain}</code>（本地代码工作区保持不变）。
              </p>
            </>
          )}
        </div>
      )}

      {/* 3. 二次确认弹层 */}
      {pending && (
        <div className="box wbox stack" data-testid="publish-rollback-confirm-panel">
          <strong>
            {pending.kind === 'code_tag'
              ? `二次确认：将本地代码无损回退至发布保存点 ${pending.releaseTag}？`
              : `二次确认：将线上 Cloudflare Pages 部署回滚至 ${pending.deploymentId}？`}
          </strong>
          <p className="muted">
            {pending.kind === 'code_tag'
              ? `当前核验版本为 ${pending.expectedCurrentHeadSha.slice(0, 7)}。系统会生成新提交，恢复 ${pending.releaseTag}（${pending.commitSha.slice(0, 7)}）的文件内容。恢复后会重置机器验收，保留历史记录、线上部署和已发邮件。`
              : `此操作会调用 Cloudflare Pages 官方回滚接口激活历史部署 ${pending.deploymentId}（关联 ${pending.releaseTag}）；不会修改你本地工作区代码，也无法撤回已发出的邮件。`}
          </p>
          <label className="row" htmlFor="publish-rollback-confirm-checkbox" style={{ marginTop: 0 }}>
            <input
              id="publish-rollback-confirm-checkbox"
              type="checkbox"
              data-testid="publish-rollback-confirm-checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            <span>我已了解本次回退的生效范围与边界，确认立即执行</span>
          </label>
          <div className="row">
            <button
              type="button"
              data-testid="publish-rollback-confirm-btn"
              disabled={!confirmed || busy || pendingEdgeBlocked}
              onClick={() => void executeConfirm()}
            >
              {rollingBack ? '正在执行回退…' : '确认执行回退'}
            </button>
            <button
              type="button"
              className="secondary"
              data-testid="publish-rollback-cancel-btn"
              disabled={busy}
              onClick={() => {
                setPending(null);
                setConfirmed(false);
              }}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* 4. 历史发布记录列表 */}
      <div className="stack">
        <strong>历史发布记录（最新优先）</strong>
        {orderedReleases.length === 0 ? (
          <p className="muted" data-testid="publish-releases-empty">
            暂无正式发布记录。完成 Pre-flight 检查后，经由 Cloudflare Pages 部署或纯静态 ZIP 导出，系统会自动在此登记不可变发布记录与 <code>release-v*</code> 保存点。
          </p>
        ) : (
          <div className="stack" data-testid="publish-releases-list">
            {orderedReleases.map((rel) => {
              const isCf = rel.channel === 'cloudflare_pages';
              const isLatestEdge =
                isCf && rel.cloudflareDeploymentId !== null && rel.cloudflareDeploymentId === latestDeploymentId;
              return (
                <article
                  key={rel.releaseId}
                  className="publish-release-row"
                  data-testid={`publish-release-${rel.releaseTag}`}
                >
                  <div className="row sb">
                    <div className="row">
                      <span className="tag ok">{rel.releaseTag}</span>
                      <span className="tag">
                        {isCf ? 'Cloudflare Pages 部署' : '纯静态 ZIP 导出'}
                      </span>
                      {isLatestEdge && <span className="tag ok">当前线上版本</span>}
                    </div>
                    <span className="muted">{rel.createdAt}</span>
                  </div>
                  <div className="row publish-meta-strip">
                    <span className="muted">
                      提交 <code>{rel.commitSha.slice(0, 7)}</code>
                    </span>
                    <span className="muted">
                      产物指纹 <code>{rel.bundleSha256.slice(0, 12)}</code>
                    </span>
                    <span className="muted">{rel.bundleFileCount} 个文件</span>
                    {rel.exportArchiveName && (
                      <span className="muted">
                        压缩包 <code>{rel.exportArchiveName}</code>
                      </span>
                    )}
                    {rel.cloudflareDeploymentId && (
                      <span className="muted">
                        部署 ID <code>{rel.cloudflareDeploymentId}</code>
                      </span>
                    )}
                    {rel.deploymentDomain && (
                      <span className="muted">
                        分配域名 <code>{rel.deploymentDomain}</code>
                      </span>
                    )}
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      className="secondary"
                      data-testid={`publish-rollback-code-trigger-${rel.releaseTag}`}
                      disabled={busy || !checkedCommitSha}
                      onClick={() =>
                        checkedCommitSha && openConfirm({
                          kind: 'code_tag',
                          releaseTag: rel.releaseTag,
                          commitSha: rel.commitSha,
                          expectedCurrentHeadSha: checkedCommitSha,
                        })
                      }
                    >
                      {checkedCommitSha ? '代码回退至此 Tag' : '回退前请运行发布前检查'}
                    </button>
                    {isCf && rel.cloudflareDeploymentId && (
                      <button
                        type="button"
                        className="secondary"
                        data-testid={`publish-rollback-edge-trigger-${rel.cloudflareDeploymentId}`}
                        disabled={busy || !disclosureAccepted || !cloudflareAvailable}
                        onClick={() =>
                          openConfirm({
                            kind: 'edge_deployment',
                            deploymentId: rel.cloudflareDeploymentId!,
                            releaseTag: rel.releaseTag,
                          })
                        }
                      >
                        回滚线上部署至此版
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
