import { useCallback, useEffect, useRef, useState } from 'react';
import { studio, type SiteContentWorkspaceView } from '../api.js';
import type { PromotionChannel, PromotionDraft } from '../../core/novice/content-schema.js';

export interface MaintenancePromoPanelProps {
  projectId: string;
  onRestoredOrChanged?: () => void;
}

export function MaintenancePromoPanel({
  projectId,
  onRestoredOrChanged,
}: MaintenancePromoPanelProps) {
  const canUseApi =
    typeof window !== 'undefined' &&
    Boolean(window.studio) &&
    typeof studio().siteGetWorkspace === 'function' &&
    typeof studio().siteMutateContent === 'function';

  const [workspace, setWorkspace] = useState<SiteContentWorkspaceView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editingChannel, setEditingChannel] = useState<PromotionChannel | null>(null);
  const [draftHeadline, setDraftHeadline] = useState('');
  const [draftBody, setDraftBody] = useState('');

  const reqSeqRef = useRef(0);

  const loadWorkspace = useCallback(async () => {
    if (!canUseApi || !projectId) return;
    const seq = ++reqSeqRef.current;
    try {
      const ws = await studio().siteGetWorkspace(projectId);
      if (reqSeqRef.current === seq) {
        setWorkspace(ws);
      }
    } catch (e) {
      if (reqSeqRef.current === seq) {
        setError(e instanceof Error ? e.message : String(e));
      }
    }
  }, [canUseApi, projectId]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  if (!canUseApi) {
    return null;
  }

  const runAction = async (payload: Record<string, unknown>, okMsg?: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const out = await studio().siteMutateContent(projectId, payload);
      setWorkspace(out.workspace);
      if (out.backupSummary && !out.cancelled) {
        setNotice(
          `已导出脱敏私有项目备份包「${out.backupSummary.archiveName}」（共 ${out.backupSummary.entryCount} 个条目，已排除一切密钥与会话）。`,
        );
      } else if (out.restoredSummary && !out.cancelled) {
        setNotice(
          `已从私有备份恢复 ${out.restoredSummary.restoredItemCount} 条内容与 ${out.restoredSummary.restoredAssetCount} 张照片，现在可继续编辑。`,
        );
        onRestoredOrChanged?.();
      } else if (okMsg && !out.cancelled) {
        setNotice(okMsg);
      }
      if (payload.action === 'restore_by_scope') {
        onRestoredOrChanged?.();
      }
      return out;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const rec = workspace?.record;
  const manifestSummary = workspace?.publicManifestSummary;
  const restorePreviews = workspace?.restorePreviews;

  return (
    <section
      className="box stack"
      data-testid="maintenance-promo-panel"
      style={{ background: 'var(--color-bg)' }}
    >
      <div>
        <h2 style={{ margin: 0 }}>公开资源清单、推广草稿、日常维护与备份恢复</h2>
        <p className="muted" style={{ margin: '4px 0 0' }}>
          核对将进入公开包的文件交集清单，准备小红书与公众号本地草稿，按三种范围精确恢复，或导出不含密钥的私有备份。
        </p>
      </div>

      {error && (
        <p role="alert" className="error" data-testid="maintenance-promo-error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="notice" data-testid="maintenance-promo-notice">
          {notice}
        </p>
      )}

      {/* 1. 准许公开清单交集摘要（APP-38 / APP-39） */}
      {manifestSummary && (
        <div
          className="box stack-tight"
          data-testid="public-manifest-summary-card"
          style={{ background: 'var(--color-surface-subtle)' }}
        >
          <div className="row sb" style={{ flexWrap: 'wrap' }}>
            <strong>1. 将公开的页面与资源清单（内容版本 v{rec?.contentVersion ?? 1}）</strong>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <span className="tag ok">准许公开条目 {manifestSummary.publicItemCount} 项</span>
              <span className="tag ok">脱敏公开图片 {manifestSummary.publicAssetCount} 张</span>
              {manifestSummary.privateDraftCount > 0 && (
                <span className="tag warn">
                  已隔离私有草稿 {manifestSummary.privateDraftCount} 项（不进公开包）
                </span>
              )}
              {manifestSummary.unconfirmedItemCount > 0 && (
                <span className="tag warn">
                  未确认事项 {manifestSummary.unconfirmedItemCount} 项（不进公开包）
                </span>
              )}
            </div>
          </div>
          <div className="muted">
            准许打包路径白名单：<code>{manifestSummary.allowedPaths.join(', ')}</code>
          </div>
        </div>
      )}

      {/* 2. 改一处、看影响（APP-35） */}
      {rec && rec.lastChangeImpacts.length > 0 && (
        <div
          className="box stack-tight"
          data-testid="maintenance-impact-card"
          style={{ background: 'var(--color-warn-bg)', borderColor: 'var(--color-warn)' }}
        >
          <strong>2. 最近修改影响追踪（受管引用更新、手改推广稿提示、历史已发版本保持原样）</strong>
          <ul style={{ margin: '4px 0', paddingLeft: '18px' }}>
            {rec.lastChangeImpacts.map((imp, idx) => (
              <li key={`${imp.targetId}-${idx}`}>
                <strong>{imp.label}</strong>：{imp.effectSummary}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 3. 两种可编辑本地渠道推广草稿（APP-36） */}
      <div className="box stack-tight" data-testid="promotion-drafts-card">
        <div className="row sb" style={{ flexWrap: 'wrap' }}>
          <div>
            <strong>3. 推广渠道本地备稿（小红书图文 &amp; 公众号导读）</strong>
            <p className="muted" style={{ margin: '2px 0 0' }}>
              仅根据已确认公开内容在本地生成，不自动登录任何社交平台、不代发帖；未上线前绝不编造网址或声称已发。
            </p>
          </div>
          <button
            type="button"
            className="secondary"
            data-testid="promo-generate-both-btn"
            disabled={busy}
            onClick={() =>
              void runAction(
                { action: 'generate_promo_drafts', preserveUserEdited: true },
                '已按当前准许公开内容生成双渠道草稿（你人工编辑过的草稿已保留不被覆盖）。',
              )
            }
          >
            按公开内容生成 / 刷新双渠道草稿
          </button>
        </div>

        {!rec || rec.promotionDrafts.length === 0 ? (
          <p className="muted">尚未生成渠道草稿，点击右上角按钮即可生成小红书图文与公众号导读草稿。</p>
        ) : (
          <div style={{ display: 'grid', gap: '10px', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' }}>
            {rec.promotionDrafts.map((d: PromotionDraft) => {
              const isEditing = editingChannel === d.channel;
              return (
                <div
                  key={d.id}
                  className="box stack-tight"
                  data-testid={`promo-draft-card-${d.channel}`}
                  style={{ background: 'var(--color-surface-subtle)' }}
                >
                  <div className="row sb" style={{ flexWrap: 'wrap' }}>
                    <div className="row" style={{ flexWrap: 'wrap' }}>
                      <strong>{d.channelLabel}</strong>
                      <span className="tag">来源 v{d.sourceContentVersion}</span>
                      <span className={d.userEdited ? 'tag warn' : 'tag'}>
                        {d.userEdited ? '人工修改稿' : '系统初稿'}
                      </span>
                      <span className="tag">
                        {d.status === 'ready_to_copy' ? '待自行复制发布' : '本机内部草稿（未发布）'}
                      </span>
                    </div>
                    <div className="row">
                      {!isEditing && (
                        <button
                          type="button"
                          className="secondary"
                          data-testid={`promo-edit-btn-${d.channel}`}
                          disabled={busy}
                          onClick={() => {
                            setEditingChannel(d.channel);
                            setDraftHeadline(d.headline);
                            setDraftBody(d.body);
                          }}
                        >
                          编辑草稿
                        </button>
                      )}
                      <button
                        type="button"
                        className="secondary"
                        data-testid={`promo-copy-btn-${d.channel}`}
                        onClick={() => {
                          const text = `${d.headline}\n\n${d.body}`;
                          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                            void navigator.clipboard.writeText(text);
                          }
                          setNotice(`已准备「${d.channelLabel}」全文供复制粘贴使用。`);
                        }}
                      >
                        复制全文
                      </button>
                    </div>
                  </div>

                  <div className="muted">{d.honestLinkNote}</div>
                  {d.staleImpactNotice && (
                    <div
                      className="box"
                      data-testid={`promo-stale-notice-${d.channel}`}
                      style={{ background: 'var(--color-warn-bg)', borderColor: 'var(--color-warn)' }}
                    >
                      提醒：{d.staleImpactNotice}
                    </div>
                  )}

                  {isEditing ? (
                    <div className="stack-tight">
                      <input
                        type="text"
                        data-testid={`promo-headline-input-${d.channel}`}
                        value={draftHeadline}
                        onChange={(e) => setDraftHeadline(e.target.value)}
                      />
                      <textarea
                        rows={6}
                        data-testid={`promo-body-input-${d.channel}`}
                        value={draftBody}
                        onChange={(e) => setDraftBody(e.target.value)}
                      />
                      <div className="row">
                        <button
                          type="button"
                          data-testid={`promo-save-btn-${d.channel}`}
                          disabled={busy}
                          onClick={async () => {
                            const out = await runAction(
                              {
                                action: 'save_promo_draft',
                                channel: d.channel,
                                headline: draftHeadline,
                                body: draftBody,
                                markReadyToCopy: true,
                              },
                              `已保存「${d.channelLabel}」人工修改稿。`,
                            );
                            if (out) setEditingChannel(null);
                          }}
                        >
                          保存人工修改稿
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => setEditingChannel(null)}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <strong>{d.headline}</strong>
                      <pre
                        style={{
                          whiteSpace: 'pre-wrap',
                          margin: 0,
                          fontFamily: 'var(--font-ui)',
                          fontSize: 'var(--text-body)',
                        }}
                      >
                        {d.body}
                      </pre>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 4. 三档范围精确恢复（APP-37） */}
      {restorePreviews && (
        <div className="box stack-tight" data-testid="three-scope-restore-card">
          <strong>4. 三种范围精确恢复（恢复前先核对会变回去的关键事实；仅影响本机项目，不自动篡改已发历史内容）</strong>
          <div style={{ display: 'grid', gap: '10px', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
            {(
              [
                ['undo_last_edit', '撤销本次修改', restorePreviews.undo_last_edit],
                ['restore_layout_only', '只恢复版式（保留最新文字与价格）', restorePreviews.restore_layout_only],
                ['restore_full_version', '整版恢复至早期基线快照', restorePreviews.restore_full_version],
              ] as const
            ).map(([scopeKey, title, preview]) => (
              <div
                key={scopeKey}
                className="box stack-tight"
                data-testid={`restore-scope-card-${scopeKey}`}
                style={{ background: 'var(--color-surface-subtle)' }}
              >
                <strong>{title}</strong>
                <div className="muted">{preview.preservedScopeNote}</div>
                {preview.available ? (
                  <>
                    <div className="muted">目标快照：{preview.targetLabel ?? '最近快照'}</div>
                    <ul style={{ margin: '4px 0', paddingLeft: '18px' }}>
                      {preview.revertedFacts.slice(0, 4).map((f, i) => (
                        <li key={i}>{f}</li>
                      ))}
                    </ul>
                    <button
                      type="button"
                      className="secondary"
                      data-testid={`restore-exec-btn-${scopeKey}`}
                      disabled={busy}
                      onClick={() =>
                        void runAction(
                          { action: 'restore_by_scope', restoreScope: scopeKey },
                          `已完成「${title}」；如需更新网页预览请返回看效果页刷新。`,
                        )
                      }
                    >
                      执行：{title}
                    </button>
                  </>
                ) : (
                  <p className="muted" style={{ margin: 0 }}>当前尚无可供此范围回退的历史修改快照。</p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 5. 脱敏私有项目备份与新项目恢复演练（APP-41） */}
      <div
        className="box row sb"
        data-testid="private-backup-restore-card"
        style={{ background: 'var(--color-surface-subtle)', flexWrap: 'wrap', gap: '8px' }}
      >
        <div>
          <strong>5. 私有项目副本备份与恢复（包含草稿、照片原件与推广稿，严格剔除一切密钥、托管令牌与个人会话）</strong>
          <p className="muted" style={{ margin: '2px 0 0' }}>
            换电脑或演练恢复时，可导出脱敏私有备份包，并在任意新建空白项目内一键恢复继续编辑。
          </p>
        </div>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <button
            type="button"
            className="secondary"
            data-testid="backup-export-btn"
            disabled={busy}
            onClick={() => void runAction({ action: 'export_sanitized_backup' })}
          >
            导出脱敏私有项目备份
          </button>
          <button
            type="button"
            className="secondary"
            data-testid="backup-restore-btn"
            disabled={busy}
            onClick={() => void runAction({ action: 'restore_sanitized_backup' })}
          >
            从备份包恢复到当前项目
          </button>
        </div>
      </div>
    </section>
  );
}
