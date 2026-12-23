import type {
  ComplianceRoutingGuide,
  PreflightCheckCategory,
  PreflightReport,
} from './api.js';

export interface PublishPreflightCardProps {
  preflight: PreflightReport | null;
  complianceGuide: ComplianceRoutingGuide;
  busy?: boolean;
  runningPreflight?: boolean;
  onRunPreflight: () => Promise<void> | void;
}

const CATEGORY_LABELS: Record<PreflightCheckCategory, string> = {
  gate: '发布前置门禁',
  workspace: '版本与工作区',
  privacy_contact: '隐私与联系方式',
  not_found_page: '404 静态兜底页',
  contact_form: '留言表单与收信',
  license: '开源许可证署名',
  security: '敏感凭证扫描',
  a11y: '无障碍基线',
};

/**
 * 发布前准备检查卡（Pre-flight）与地区合规分流指引卡（AISS-N4B）。
 * 100% 消费核心层确定的检查报告与深度冻结合规指引，不伪造通过状态。
 */
export function PublishPreflightCard({
  preflight,
  complianceGuide,
  busy = false,
  runningPreflight = false,
  onRunPreflight,
}: PublishPreflightCardProps) {
  const isReady = preflight?.status === 'ready';

  return (
    <div className="stack" data-testid="publish-preflight-section">
      {/* 1. Pre-flight 确定性离线发布前检查 */}
      <section className="box stack" data-testid="publish-preflight-card">
        <div className="row sb">
          <div className="grow">
            <h2>发布前准备检查（Pre-flight）</h2>
            <p className="muted">
              离线核验冻结规格、Demo 3 双轨解锁、干净工作区与版本一致性、404 兜底、隐私联系、开源署名、零明文密钥及无障碍基线。
            </p>
          </div>
          <div className="row">
            <span
              className={`tag${preflight ? (isReady ? ' ok' : ' warn') : ''}`}
              data-testid="publish-preflight-status"
              data-status={preflight?.status ?? 'not_run'}
            >
              {preflight
                ? isReady
                  ? 'Pre-flight 通过，可进入发布'
                  : 'Pre-flight 存在阻断项'
                : '尚未运行 Pre-flight'}
            </span>
            <button
              type="button"
              data-testid="publish-run-preflight"
              disabled={busy}
              onClick={() => void onRunPreflight()}
            >
              {runningPreflight ? '正在运行发布前检查…' : '运行发布前检查（Pre-flight）'}
            </button>
          </div>
        </div>

        {!preflight ? (
          <p className="muted" data-testid="publish-preflight-empty">
            点击上方「运行发布前检查（Pre-flight）」核实当前干净版本是否满足上线条件；只有 8 项检查全部通过后，才会开放部署与静态包导出按钮。
          </p>
        ) : (
          <div className="stack">
            <div className="row publish-meta-strip">
              {preflight.specVersion && <span className="tag">冻结规格 {preflight.specVersion}</span>}
              {preflight.checkedCommitSha && (
                <span className="tag">
                  核验版本 <code>{preflight.checkedCommitSha.slice(0, 7)}</code>
                </span>
              )}
              {preflight.willAutoGenerate404Page && (
                <span className="tag ok" data-testid="publish-404-autogen-badge">
                  打包时自动生成零外链离线 404.html
                </span>
              )}
              {preflight.hasExisting404Page && (
                <span className="tag ok" data-testid="publish-404-existing-badge">
                  已核验自定义 404.html
                </span>
              )}
            </div>

            {preflight.postLaunchEmailCheckRequired && preflight.postLaunchEmailCheckNote && (
              <div className="box wbox" data-testid="publish-postlaunch-email-note">
                <strong>留言表单上线后必做实测提醒</strong>
                <p className="muted">{preflight.postLaunchEmailCheckNote}</p>
              </div>
            )}

            <div className="publish-preflight-grid" data-testid="publish-preflight-items">
              {preflight.items.map((item) => (
                <article
                  key={`${item.category}-${item.code}`}
                  className="publish-check-item"
                  data-testid={`publish-preflight-item-${item.category}`}
                  data-status={item.status}
                >
                  <div className="row sb">
                    <div className="row">
                      <span className="tag">{CATEGORY_LABELS[item.category]}</span>
                      <strong>{item.label}</strong>
                    </div>
                    <span className={item.status === 'passed' ? 'tag ok' : 'tag warn'}>
                      {item.status === 'passed' ? '通过' : '未通过'}
                    </span>
                  </div>
                  <p className="muted">{item.plainSummary}</p>
                  {item.plainSuggestion && (
                    <p className="demo-plain-suggestion">建议：{item.plainSuggestion}</p>
                  )}
                  {item.postLaunchAction && (
                    <p className="muted">上线核验：{item.postLaunchAction}</p>
                  )}
                </article>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 2. 中国大陆与海外边缘合规分流指引 */}
      <section className="box stack" data-testid="publish-compliance-card">
        <div>
          <h2>{complianceGuide.headline}</h2>
          <div className="box wbox" data-testid="publish-compliance-disclaimer">
            <strong>责任与合规边界声明</strong>
            <p className="muted">{complianceGuide.honestyDisclaimer}</p>
          </div>
        </div>

        <div className="publish-compliance-grid">
          {complianceGuide.routes.map((route) => (
            <article
              key={route.id}
              className="publish-route-card stack"
              data-testid={`publish-compliance-route-${route.id}`}
            >
              <div className="row sb">
                <h3>{route.title}</h3>
                <span className={route.icpFilingRequired ? 'tag warn' : 'tag ok'}>
                  {route.icpFilingRequired ? '需法定 ICP 与公安备案' : '免 ICP 备案'}
                </span>
              </div>
              <p className="muted">{route.summary}</p>
              <p className="muted">
                <strong>周期预期：</strong>
                {route.estimatedTimeline}
              </p>
              <div>
                <strong>关键说明</strong>
                <ul className="novice-guidance-list">
                  {route.keyNotes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              </div>
              <div>
                <strong>操作核对清单</strong>
                <ul className="novice-guidance-list">
                  {route.checklist.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ul>
              </div>
              <p className="muted">
                <strong>工具边界：</strong>
                {route.studioBoundary}
              </p>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
