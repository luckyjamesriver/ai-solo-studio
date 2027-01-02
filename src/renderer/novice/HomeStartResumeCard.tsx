import type { NoviceCapabilityMatrix, ProjectResumeCardView } from '../api.js';

export interface HomeStartResumeCardProps {
  cards: readonly ProjectResumeCardView[];
  capabilityMatrix?: NoviceCapabilityMatrix | null;
  busy?: boolean;
  onCreateBlankSite: () => void;
  onContinueProject: (card: ProjectResumeCardView) => void;
  onOpenExistingProject: () => void;
  onOpenSetupCapabilities?: () => void;
  onOpenInspirationLibrary?: () => void;
}

function stateBadgeClass(kind: ProjectResumeCardView['stateKind']): string {
  if (kind === 'error' || kind === 'recovering') return 'tag warn';
  if (kind === 'has_version') return 'tag ok';
  return 'tag';
}

/**
 * A1 首屏「开始与继续」入口卡片（APP-02 / APP-03 / APP-04）：
 * - 提供“建一个新站”“继续上次”“打开已有项目”三个清晰入口，无需理解版本工具或先配 AI 密钥；
 * - 回访时展示最近站点的版式缩略图、最新草稿、最近可用版本、最后核验时间与诚实状态（未公开绝不写“运行正常”）；
 * - 清晰区分“创建项目必需（离线可用）”“文字生成”“图片识别”“上线发布”四项能力状态。
 */
export function HomeStartResumeCard({
  cards,
  capabilityMatrix = null,
  busy = false,
  onCreateBlankSite,
  onContinueProject,
  onOpenExistingProject,
  onOpenSetupCapabilities,
  onOpenInspirationLibrary,
}: HomeStartResumeCardProps) {
  const latestCard = cards[0] ?? null;

  return (
    <section className="box stack" data-testid="home-start-resume-card" aria-label="开始或继续建站">
      <div className="row sb">
        <div className="grow">
          <strong>{latestCard ? '继续你的网站，或新建一个网站' : '从空白文件夹开始做你的第一个网站'}</strong>
          <p className="muted">
            离线也能新建项目、整理图文与价目、在手机与电脑尺寸预览、点选图片标记并导出网站压缩包；需要 AI 写方案或准备上线时再按需开启。
          </p>
        </div>
        <div className="row">
          {latestCard && latestCard.exists ? (
            <>
              <button
                type="button"
                data-testid="home-continue-last-site"
                disabled={busy}
                onClick={() => onContinueProject(latestCard)}
              >
                继续上次站点
              </button>
              <button
                type="button"
                className="secondary"
                data-testid="home-create-blank-site"
                disabled={busy}
                onClick={onCreateBlankSite}
              >
                建一个新站
              </button>
            </>
          ) : (
            <button
              type="button"
              data-testid="home-create-blank-site"
              disabled={busy}
              onClick={onCreateBlankSite}
            >
              建一个新站
            </button>
          )}
          <button
            type="button"
            className="secondary"
            data-testid="home-open-existing-project"
            disabled={busy}
            onClick={onOpenExistingProject}
          >
            打开已有项目
          </button>
          {onOpenInspirationLibrary && (
            <button
              type="button"
              className="secondary"
              data-testid="home-open-inspiration-library"
              disabled={busy}
              onClick={onOpenInspirationLibrary}
            >
              我的灵感库
            </button>
          )}
        </div>
      </div>

      {latestCard && (
        <div
          className="box stack-tight"
          data-testid="home-latest-project-card"
          data-project-id={latestCard.projectId}
          data-state-kind={latestCard.stateKind}
          style={{
            background: 'var(--color-surface-subtle)',
            borderColor: 'var(--color-border)',
          }}
        >
          <div className="row sb">
            <div className="row" style={{ gap: 'var(--space-grid)' }}>
              <div
                aria-hidden="true"
                data-testid="home-latest-thumbnail"
                style={{
                  width: '72px',
                  height: '52px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--color-border)',
                  background: 'var(--color-selected-bg)',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  padding: '6px',
                  flexShrink: 0,
                }}
              >
                <div
                  style={{
                    height: '6px',
                    width: '60%',
                    borderRadius: '3px',
                    background: 'var(--color-primary)',
                  }}
                />
                <div
                  style={{
                    height: '18px',
                    width: '100%',
                    borderRadius: '3px',
                    background: 'var(--color-bg)',
                    border: '1px solid var(--color-border)',
                  }}
                />
              </div>
              <div className="grow">
                <div className="row">
                  <strong data-testid="home-latest-site-name">{latestCard.siteName}</strong>
                  <span className={stateBadgeClass(latestCard.stateKind)} data-testid="home-latest-state-badge">
                    {latestCard.stateBadge}
                  </span>
                  <span className="tag" data-testid="home-latest-online-honesty">
                    {latestCard.honestOnlineStatus}
                  </span>
                  <span className="muted">
                    模式：{latestCard.entryMode === 'pro' ? '专业工作台' : '新手建站'}
                  </span>
                </div>
                <div className="muted" data-testid="home-latest-draft-summary">
                  最新草稿：{latestCard.latestDraftSummary}
                </div>
                <div className="muted" data-testid="home-latest-version-summary">
                  最近可用版本：{latestCard.latestVerifiedVersion ?? '尚未生成已核验版本'} · 最后核验时间：
                  {latestCard.lastVerifiedAt ? new Date(latestCard.lastVerifiedAt).toLocaleString() : '尚未核验'}
                </div>
                {latestCard.errorHint && (
                  <div className="error" data-testid="home-latest-error-hint">
                    待处理提示：{latestCard.errorHint}
                  </div>
                )}
              </div>
            </div>
            <button
              type="button"
              className="secondary"
              data-testid="home-latest-primary-action"
              disabled={busy || !latestCard.exists}
              onClick={() => onContinueProject(latestCard)}
            >
              {latestCard.primaryActionLabel}
            </button>
          </div>
        </div>
      )}

      {cards.length > 1 && (
        <div className="stack-tight" data-testid="home-other-recent-cards">
          <span className="muted">其他最近项目：</span>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {cards.slice(1, 5).map((card) => (
              <div key={card.projectId} className="row" style={{ gap: '6px' }}>
                <span className="muted">
                  {card.siteName}（{card.stateBadge}）
                </span>
                <button
                  type="button"
                  className="secondary"
                  data-testid={`home-resume-card-${card.projectId}`}
                  disabled={busy || !card.exists}
                  onClick={() => onContinueProject(card)}
                >
                  继续此站点
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {capabilityMatrix && (
        <div className="stack-tight" data-testid="home-capability-tiers">
          <div className="row sb">
            <span className="muted">本机当前可用能力（离线与联网分开报告）：</span>
            {onOpenSetupCapabilities && (
              <button
                type="button"
                className="link"
                data-testid="home-view-capability-details"
                onClick={onOpenSetupCapabilities}
              >
                查看环境与 AI 接入详情
              </button>
            )}
          </div>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <span
              className={capabilityMatrix.createProject.ready ? 'tag ok' : 'tag warn'}
              data-testid="cap-pill-create"
            >
              创建与编辑：{capabilityMatrix.createProject.statusLabel}
            </span>
            <span
              className={capabilityMatrix.aiText.ready ? 'tag ok' : 'tag'}
              data-testid="cap-pill-ai-text"
            >
              文字生成：{capabilityMatrix.aiText.statusLabel}
            </span>
            <span
              className={capabilityMatrix.aiVision.ready ? 'tag ok' : 'tag'}
              data-testid="cap-pill-ai-vision"
            >
              图片识别：{capabilityMatrix.aiVision.statusLabel}
            </span>
            <span
              className={capabilityMatrix.onlinePublish.ready ? 'tag ok' : 'tag'}
              data-testid="cap-pill-online-publish"
            >
              外部发布：{capabilityMatrix.onlinePublish.statusLabel}
            </span>
          </div>
          {!capabilityMatrix.createProject.ready && capabilityMatrix.createProject.missingImpact && (
            <div className="error" data-testid="cap-create-missing-impact">
              <strong>必要环境缺失影响：</strong>
              {capabilityMatrix.createProject.missingImpact}
              {capabilityMatrix.createProject.recoverySteps.length > 0 && (
                <div>恢复步骤：{capabilityMatrix.createProject.recoverySteps.join('；')}</div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
