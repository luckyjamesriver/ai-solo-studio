import { useEffect, useState } from 'react';
import type {
  DualTrackAcceptance,
  MachineCheckCategory,
  MachineCheckItemStatus,
  UserExperienceConfirmations,
} from './api.js';

export interface DualTrackAcceptanceCardProps {
  acceptance: DualTrackAcceptance;
  pendingAnnotationCount: number;
  allowsPublishAttempt?: boolean;
  busy?: boolean;
  runningMachine?: boolean;
  publishNotice?: string | null;
  onRunMachineAcceptance: () => Promise<void> | void;
  onUpdateUserConfirmations: (next: UserExperienceConfirmations) => Promise<void> | void;
  onProceedToPublish?: () => void;
}

interface UserTrackCheckDescriptor {
  key: keyof UserExperienceConfirmations;
  label: string;
  hint: string;
}

const USER_TRACK_CHECKS: readonly UserTrackCheckDescriptor[] = [
  {
    key: 'layoutResponsive',
    label: '桌面端与手机竖屏排版美观',
    hint: '已切换桌面端与手机端预览，确认文字、图片和按钮无错位或遮挡。',
  },
  {
    key: 'coreFlow',
    label: '关键路径顺畅无卡顿',
    hint: '导航跳转、内容浏览与核心互动链路体验流畅。',
  },
  {
    key: 'copyAndAssets',
    label: '文案与素材符合预期',
    hint: '站点标题、介绍文案、配图及开源模板版权署名均准确无误。',
  },
  {
    key: 'annotationsResolved',
    label: '视觉批注修改项全部落实',
    hint: '已确认每一条点选批注都已完成施工保存并达到预期效果。',
  },
];

const MACHINE_CATEGORY_BADGE: Record<MachineCheckCategory, string> = {
  build: '构建编译',
  test: '自动化自检',
  a11y: '无障碍可读性',
  security: '敏感凭证扫描',
};

function machineStatusTag(status: MachineCheckItemStatus): { text: string; cls: string } {
  if (status === 'passed') return { text: '已通过', cls: 'tag ok' };
  if (status === 'failed') return { text: '未通过', cls: 'tag warn' };
  return { text: '未检查', cls: 'tag' };
}

function userStatusTag(status: DualTrackAcceptance['userTrack']['status']): { text: string; cls: string } {
  if (status === 'passed') return { text: '已确认通过', cls: 'tag ok' };
  if (status === 'failed') return { text: '待修改', cls: 'tag warn' };
  return { text: '待逐项确认', cls: 'tag' };
}

/**
 * 汇总当前所有阻断发布的具体原因（供发布解锁栏与单测复用）。
 */
export function collectPublishBlockers(
  acceptance: DualTrackAcceptance,
  pendingAnnotationCount: number,
  allowsPublishAttempt = true,
): string[] {
  const effectiveUnlocked = acceptance.publishUnlocked && allowsPublishAttempt;
  if (effectiveUnlocked) return [];
  const reasons: string[] = [];
  if (!allowsPublishAttempt) {
    reasons.push('阶段边界 · 当前仍处于演示草稿阶段，请先推进至「Demo 3：全功能发布候选稿」后再解锁发布。');
  }
  if (acceptance.lockReason) {
    reasons.push(acceptance.lockReason);
  }
  if (acceptance.machineTrack.status !== 'passed') {
    for (const item of acceptance.machineTrack.items) {
      if (item.status !== 'passed') {
        reasons.push(`机器轨道 · ${item.label}：${item.plainSummary}`);
      }
    }
  }
  if (acceptance.userTrack.status !== 'passed') {
    if (acceptance.userTrack.rejectedReason) {
      reasons.push(`体验轨道 · 存在未处理退回项：${acceptance.userTrack.rejectedReason}`);
    }
    const c = acceptance.userTrack.confirmations;
    if (!c.layoutResponsive) reasons.push('体验轨道 · 尚未勾选「桌面端与手机竖屏排版美观」');
    if (!c.coreFlow) reasons.push('体验轨道 · 尚未勾选「关键路径顺畅无卡顿」');
    if (!c.copyAndAssets) reasons.push('体验轨道 · 尚未勾选「文案与素材符合预期」');
    if (!c.annotationsResolved) {
      reasons.push(
        pendingAnnotationCount > 0
          ? `体验轨道 · 尚有 ${pendingAnnotationCount} 条视觉批注任务未完成保存，完成后方可勾选落实`
          : '体验轨道 · 尚未勾选「视觉批注修改项全部落实」',
      );
    }
  }
  const unique = [...new Set(reasons)];
  if (unique.length === 0) {
    unique.push('双轨验收尚未全部满足解锁条件，发布按钮已锁定。');
  }
  return unique;
}

/**
 * 双轨阶段验收卡（AISS-N3B 模块 3）：
 * 轨道一（机器自动化验收：build / test / a11y / security 白话展示，零裸堆栈）
 * + 轨道二（用户业务体验 4 项勾选 + 留言表单外网实测诚实提醒）
 * + 发布解锁栏（严格消费 `acceptance.publishUnlocked`，任一轨道未过强制锁死）。
 */
export function DualTrackAcceptanceCard({
  acceptance,
  pendingAnnotationCount,
  allowsPublishAttempt = true,
  busy = false,
  runningMachine = false,
  publishNotice = null,
  onRunMachineAcceptance,
  onUpdateUserConfirmations,
  onProceedToPublish,
}: DualTrackAcceptanceCardProps) {
  const { machineTrack, userTrack, publishUnlocked } = acceptance;
  const effectivePublishUnlocked = publishUnlocked && allowsPublishAttempt;
  const machineBadge = machineStatusTag(machineTrack.status);
  const userBadge = userStatusTag(userTrack.status);
  const blockers = collectPublishBlockers(acceptance, pendingAnnotationCount, allowsPublishAttempt);
  const controlsDisabled = busy || runningMachine;
  const [confirmationsDraft, setConfirmationsDraft] = useState<UserExperienceConfirmations>(
    userTrack.confirmations,
  );

  useEffect(() => {
    if (!busy && !runningMachine) {
      setConfirmationsDraft(userTrack.confirmations);
    }
  }, [userTrack.confirmations, busy, runningMachine]);

  const handleToggleUserCheck = (key: keyof UserExperienceConfirmations, checked: boolean) => {
    if (controlsDisabled) return;
    if (key === 'annotationsResolved' && pendingAnnotationCount > 0) return;
    const next: UserExperienceConfirmations = {
      ...confirmationsDraft,
      [key]: checked,
    };
    setConfirmationsDraft(next);
    void onUpdateUserConfirmations(next);
  };

  return (
    <section className="box stack-tight" data-testid="dual-track-acceptance" aria-label="双轨阶段验收卡">
      <div className="row sb">
        <div>
          <h2>双轨阶段验收</h2>
          <p className="muted">
            只有「机器自动化验收」与「用户业务体验验收」双轨同时通过，才会解锁进入发布准备（N4）。
          </p>
        </div>
        <span
          className={effectivePublishUnlocked ? 'tag ok' : 'tag warn'}
          data-testid="demo-publish-status-badge"
          data-unlocked={effectivePublishUnlocked}
        >
          {effectivePublishUnlocked ? '双轨通过 · 已解锁发布' : '发布已锁定'}
        </span>
      </div>

      <div className="demo-dual-track-grid">
        {/* 轨道一：机器自动化验收 */}
        <article className="demo-track-panel stack-tight" data-testid="demo-machine-track">
          <div className="row sb">
            <div>
              <h3>轨道一：机器自动化验收</h3>
              <span className="muted">
                {machineTrack.checkedCommitSha
                  ? `已核验版本：${machineTrack.checkedCommitSha.slice(0, 7)}`
                  : '尚未对当前干净版本运行自动验收'}
              </span>
            </div>
            <span className={machineBadge.cls} data-testid="demo-machine-status" data-status={machineTrack.status}>
              {machineBadge.text}
            </span>
          </div>

          <div className="stack-tight" data-testid="demo-machine-items">
            {machineTrack.items.map((item) => {
              const badge = machineStatusTag(item.status);
              return (
                <div
                  key={item.category}
                  className="demo-machine-item"
                  data-testid={`demo-machine-item-${item.category}`}
                  data-status={item.status}
                >
                  <div className="row sb">
                    <strong>
                      {MACHINE_CATEGORY_BADGE[item.category]} · {item.label}
                    </strong>
                    <span className={badge.cls}>{badge.text}</span>
                  </div>
                  <p className="muted">{item.plainSummary}</p>
                  {item.plainSuggestion && (
                    <p className="demo-plain-suggestion">建议：{item.plainSuggestion}</p>
                  )}
                </div>
              );
            })}
          </div>

          {machineTrack.diagnostics.length > 0 && (
            <div className="box wbox stack-tight" data-testid="demo-machine-diagnostics">
              <strong>白话诊断与修复建议（{machineTrack.diagnostics.length}）</strong>
              {machineTrack.diagnostics.map((diag) => (
                <div key={`${diag.category}-${diag.code}`} className="demo-diagnostic-row">
                  <div>
                    <span className="tag warn">{MACHINE_CATEGORY_BADGE[diag.category]}</span>{' '}
                    <strong>{diag.title}</strong>
                  </div>
                  <p>{diag.plainReason}</p>
                  <p className="muted">修复建议：{diag.plainSuggestion}</p>
                </div>
              ))}
            </div>
          )}

          <div className="row">
            <button
              type="button"
              data-testid="demo-run-machine-acceptance"
              disabled={controlsDisabled}
              onClick={() => void onRunMachineAcceptance()}
            >
              {runningMachine ? '正在运行机器验收…' : '运行机器验收'}
            </button>
          </div>
        </article>

        {/* 轨道二：用户业务体验验收 */}
        <article className="demo-track-panel stack-tight" data-testid="demo-user-track">
          <div className="row sb">
            <div>
              <h3>轨道二：用户业务体验验收</h3>
              <span className="muted">逐项确认视觉排版、交互路径、文案素材与批注落实。</span>
            </div>
            <span className={userBadge.cls} data-testid="demo-user-status" data-status={userTrack.status}>
              {userBadge.text}
            </span>
          </div>

          {userTrack.contactFormEnabled && (
            <div className="box wbox" data-testid="demo-contact-honesty-reminder">
              <strong>留言表单诚实提醒（需上线后外网实测真实邮箱收信）</strong>
              <p>
                {userTrack.contactFormHonestyReminder ??
                  '本站开启了留言表单：本地预览仅验证页面与去向配置，最终验收需在上线后从外网实测提交并确认真实邮箱收到通知邮件。'}
              </p>
            </div>
          )}

          <div className="stack-tight" data-testid="demo-user-checklist">
            {USER_TRACK_CHECKS.map((item) => {
              const checked = confirmationsDraft[item.key];
              const blockedByAnnotations =
                item.key === 'annotationsResolved' && pendingAnnotationCount > 0;
              return (
                <label
                  key={item.key}
                  className="check demo-user-check-row"
                  data-testid={`demo-user-row-${item.key}`}
                >
                  <input
                    type="checkbox"
                    data-testid={`demo-user-check-${item.key}`}
                    checked={checked}
                    disabled={controlsDisabled || blockedByAnnotations}
                    onChange={(e) => handleToggleUserCheck(item.key, e.target.checked)}
                  />
                  <span className="stack-tight">
                    <strong>{item.label}</strong>
                    <span className="muted">
                      {blockedByAnnotations
                        ? `当前还有 ${pendingAnnotationCount} 条点选批注对应的任务尚未保存合入，请先在工作台完成保存后再确认。`
                        : item.hint}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>

          {userTrack.rejectedReason && (
            <p role="alert" className="error" data-testid="demo-user-rejected">
              待修改项：{userTrack.rejectedReason}
            </p>
          )}
        </article>
      </div>

      {/* 发布解锁栏 */}
      <div
        className={`box demo-publish-bar${effectivePublishUnlocked ? ' novice-banner-ready' : ' wbox'}`}
        data-testid="demo-publish-unlock-bar"
        data-unlocked={effectivePublishUnlocked}
      >
        <div className="row sb">
          <div className="grow">
            <strong>
              {effectivePublishUnlocked
                ? '双轨验收全部通过，已解锁发布准备（N4）'
                : '发布准备（N4）当前处于锁定状态'}
            </strong>
            {effectivePublishUnlocked ? (
              <p className="muted">
                机器自动化检查与业务体验确认均已达标，可以进入下一阶段受控发布流程。
              </p>
            ) : (
              <ul className="novice-guidance-list" data-testid="demo-publish-blockers">
                {blockers.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            )}
          </div>
          <button
            type="button"
            data-testid="demo-publish-btn"
            disabled={!effectivePublishUnlocked || controlsDisabled}
            onClick={() => onProceedToPublish?.()}
          >
            进入发布准备（N4）
          </button>
        </div>
        {publishNotice && (
          <p role="status" className="notice" data-testid="demo-publish-notice">
            {publishNotice}
          </p>
        )}
      </div>
    </section>
  );
}
