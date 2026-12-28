import type { TaskView, VisualAnnotation } from '../api.js';
import { formatShortSha } from '../DemoDiffCard.js';
import type { PinDraftPoint, SelectorPreset } from '../NoviceDemoPage.js';

export interface DemoAnnotationSectionProps {
  projectId: string;
  pinMode: boolean;
  pinPoint: PinDraftPoint | null;
  selectorPresets: readonly SelectorPreset[];
  selectorInput: string;
  elementTextInput: string;
  commentInput: string;
  busy: boolean;
  annotating: boolean;
  createdTaskBanner: { annotation: VisualAnnotation; task: TaskView } | null;
  annotations: readonly VisualAnnotation[];
  pendingAnnotationCount: number;
  onSelectorChange: (v: string) => void;
  onElementTextChange: (v: string) => void;
  onCommentChange: (v: string) => void;
  onSubmitAnnotation: () => void;
  onCancelPin: () => void;
  recoverableIds: readonly string[];
  linkedIds: readonly string[];
  unknownIds: readonly string[];
  onRetry: (id: string) => void;
  onDismiss: (id: string) => void;
  onOpenTask: (projectId: string, taskId: string) => void;
}

export function DemoAnnotationSection({
  projectId,
  pinMode,
  pinPoint,
  selectorPresets,
  selectorInput,
  elementTextInput,
  commentInput,
  busy,
  annotating,
  createdTaskBanner,
  annotations,
  pendingAnnotationCount,
  onSelectorChange,
  onElementTextChange,
  onCommentChange,
  onSubmitAnnotation,
  onCancelPin,
  recoverableIds, linkedIds, unknownIds, onRetry, onDismiss, onOpenTask,
}: DemoAnnotationSectionProps) {
  return (
    <>
      {pinMode && pinPoint && (
        <div className="box demo-annotation-bubble stack-tight" data-testid="demo-annotation-bubble">
          <div className="row sb">
            <strong>新建画面批注（Pin &amp; Edit）</strong>
            <span className="muted" data-testid="demo-annotation-coords">
              相对区域：x={pinPoint.boundingBox.x}, y={pinPoint.boundingBox.y}, 宽={pinPoint.boundingBox.width}, 高={pinPoint.boundingBox.height}
            </span>
          </div>

          <div className="demo-selector-presets">
            <span className="muted">快速选区：</span>
            {selectorPresets.map((preset) => (
              <button
                key={preset.value}
                type="button"
                className={`secondary demo-preset-chip${selectorInput === preset.value ? ' is-picked' : ''}`}
                data-testid={`demo-selector-preset-${preset.value.replace(/[^a-zA-Z0-9_-]/g, '')}`}
                onClick={() => onSelectorChange(preset.value)}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="wizard-form-grid">
            <label>
              <strong>页面区域选择器（可手填）</strong>
              <input
                type="text"
                data-testid="demo-annotation-selector"
                value={selectorInput}
                disabled={busy}
                placeholder="例如：header、h1、#page-sec-1、#studio-contact-form"
                onChange={(e) => onSelectorChange(e.target.value)}
              />
            </label>
            <label>
              <strong>当前可见文字摘录（选填）</strong>
              <input
                type="text"
                data-testid="demo-annotation-element-text"
                value={elementTextInput}
                disabled={busy}
                placeholder="例如：首页大标题或按钮文字"
                onChange={(e) => onElementTextChange(e.target.value)}
              />
            </label>
          </div>

          <label>
            <strong>大白话修改意见（必填）</strong>
            <textarea
              rows={3}
              data-testid="demo-annotation-comment"
              value={commentInput}
              disabled={busy}
              placeholder="例如：把主标题改成「光影瞬间摄影馆」，并让手机端字体稍微柔和一点"
              onChange={(e) => onCommentChange(e.target.value)}
            />
          </label>

          <div className="row">
            <button
              type="button"
              data-testid="demo-annotation-submit"
              disabled={busy || !commentInput.trim() || !selectorInput.trim()}
              onClick={onSubmitAnnotation}
            >
              {annotating ? '正在提交并生成任务…' : '提交批注并生成修改任务'}
            </button>
            <button
              type="button"
              className="secondary"
              data-testid="demo-annotation-cancel"
              disabled={busy}
              onClick={onCancelPin}
            >
              取消此图钉
            </button>
          </div>
        </div>
      )}

      {createdTaskBanner && (
        <div
          className="box novice-banner novice-banner-ready"
          data-testid="demo-annotation-created"
        >
          <div className="row sb">
            <div className="grow">
              <strong>
                已生成标准施工任务：<code data-testid="demo-created-task-id">{createdTaskBanner.task.id}</code>
              </strong>
              <div className="muted">
                当前状态：{createdTaskBanner.task.layer.statusTag} · 目标选区：
                <code>{createdTaskBanner.annotation.selector}</code>
              </div>
            </div>
            <button
              type="button"
              className="secondary"
              data-testid="demo-open-linked-task"
              onClick={() => onOpenTask(projectId, createdTaskBanner.task.id)}
            >
              前往专业工作台查看任务
            </button>
          </div>
        </div>
      )}

      <div className="stack-tight" data-testid="demo-annotations-list">
        <div className="row sb">
          <h3>批注历史记录（{annotations.length}）</h3>
          <span className="muted">
            待解决 {pendingAnnotationCount} 条 · 已处理{' '}
            {annotations.length - pendingAnnotationCount} 条
          </span>
        </div>
        {annotations.length === 0 ? (
          <p className="muted">还没有提交过画面批注。启动预览并开启批注模式即可在页面上直接提修改意见。</p>
        ) : (
          <div className="stack-tight">
            {[...annotations].reverse().map((ann) => (
              <div
                key={ann.id}
                className="demo-annotation-row"
                data-testid={`demo-annotation-item-${ann.id}`}
                data-resolved={Boolean(ann.resolvedCommitSha)}
              >
                <div className="row sb">
                  <div className="row">
                    <span
                      className={
                        ann.resolvedCommitSha
                          ? 'tag ok'
                          : ann.status === 'discarded'
                            ? 'tag'
                            : 'tag warn'
                      }
                    >
                      {ann.resolvedCommitSha
                        ? `已落实（${formatShortSha(ann.resolvedCommitSha)}）`
                        : ann.status === 'discarded'
                          ? '关联任务已放弃'
                          : '待施工与保存'}
                    </span>
                    <code>{ann.selector}</code>
                    <span className="muted">
                      ({Math.round(ann.boundingBox.x)}, {Math.round(ann.boundingBox.y)})
                    </span>
                  </div>
                  {ann.linkedTaskId && linkedIds.includes(ann.id) && (
                    <button
                      type="button"
                      className="link"
                      data-testid={`demo-annotation-task-${ann.id}`}
                      onClick={() => onOpenTask(projectId, ann.linkedTaskId!)}
                    >
                      查看任务 {ann.linkedTaskId}
                    </button>
                  )}
                </div>
                <p>{ann.comment}</p>
                {unknownIds.includes(ann.id) && <p role="status">暂时无法核实关联任务，请刷新后重试。</p>}
                {recoverableIds.includes(ann.id) && (
                  <div className="row">
                    <span>修改未生效</span>
                    <button type="button" disabled={busy} onClick={() => onRetry(ann.id)}>重新生成修改任务</button>
                    <button type="button" disabled={busy} onClick={() => onDismiss(ann.id)}>忽略此条批注</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
