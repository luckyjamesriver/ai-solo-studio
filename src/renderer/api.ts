export type LayerState = 'pass' | 'fail' | 'unknown' | 'na';
export interface Layer { state: LayerState; note?: string }
export type LayerKey = 'installed' | 'starts' | 'compatible' | 'loggedIn' | 'secured';
export interface HealthItem {
  id: 'git' | 'node' | 'npm' | 'codex';
  label: string;
  layers: Record<LayerKey, Layer>;
  overall: 'pass' | 'fail' | 'unknown';
  foundVia: 'bundled' | 'path' | 'fallback' | null;
  location?: string;
  version?: string;
  advice?: string;
  help?: string;
}
export interface HealthReport {
  items: HealthItem[];
  limitations: string[];
  pathInfo: { processPath: string; supplementalDirs: string[] };
  project: { name: string } | null;
  firstRun?: boolean;
}
export interface SavePoint { sha: string; message: string; date: string; checked?: boolean; checksText?: '检查通过' | '未检查' }
export interface ProjectStatus { id: string; path: string; name: string; isRepo: boolean; uncommitted: number; savePoints: SavePoint[]; tasks: { id: string; request: string; state: string }[] }
export type OpenResult =
  | { kind: 'opened'; status: ProjectStatus }
  | { kind: 'needs_init'; name: string; path: string }
  | { kind: 'rejected'; reason: string }
  | { kind: 'cancelled' }
  | { kind: 'declined' };
export interface RecentProject { id: string; name: string; path: string; lastOpened: string; exists: boolean }
export interface DisclosureState {
  content: { version: number; services: { name: string; role: string }[]; when: string[]; never: string[] };
  accepted: { acceptedAt: string; services: string[] } | null;
}

export type {
  TaskView,
  HandoffView,
  ResultView,
  FactView,
  ExtraDirView,
  BuildingView,
  BuildingStep,
  BuildingProblem,
  ExecLogEntry,
  StoppedInfo,
} from '../core/app/task-view.js';
export type { TaskClassification, TaskStage, TaskOutcome, WorkbenchGroup } from '../core/app/task-state-view.js';
export type { OpenProjectSummary, CloseProjectResult, WorkbenchEntry, WorkbenchNextAction, WorkbenchView } from '../core/app/open-projects.js';
export type {
  UserAcceptanceView,
  RoundSnapshotView,
  ReworkContextView,
  ExternalReportView,
  ViewItem,
  ViewItemStatus,
  ViewChange,
  ActionState,
  SaveRecordView,
  SaveOutcomeView,
  SaveOutcomeKind,
  SaveOutcomeButton,
  SaveOutcomeButtonAction,
  SaveFailedCheckSummary,
  SaveConflictView,
  SaveConflictDiffView,
  SaveConflictSideView,
  UncheckedConfirmView,
  AcceptanceStatusView,
  AcceptanceStatusKind,
  AcceptedRiskView,
  ProofTab,
  SingleCheckProof,
  TaskProofView,
  TestCaseProof,
  ProofDeniedEntry,
  ProofChangeEntry,
} from '../core/acceptance/view.js';
export type { SaveProgressEvent, SaveProgressStep, SaveStepKey, SaveStepStatus } from '../core/task/model.js';
export type { ChangePreview, Hunk } from '../core/acceptance/snippets.js';
export type { AcceptanceActionResult, UndoHistoryResult } from '../core/app/task-controller.js';
export type {
  SaveHistoryEntryKind,
  SaveHistoryEntryView,
  SaveHistoryProjectLock,
  SaveHistoryView,
  UndoConfirmView,
} from '../core/acceptance/history.js';
export type {
  AiChannelId,
  ChiefRoleChoice,
  ConcreteAiChannelId,
  EffectiveExecutorResult,
  EffectiveRolesResult,
  GlobalAiRoles,
  GlobalAiSettingsView,
  ProjectAiRolesConfig,
  ProjectRoleMode,
  ProjectRolesView,
  ReviewerRoleChoice,
  VerifiedAiChannel,
  VerifiedExecutorOption,
} from '../core/app/ai-settings.js';
export type { ApiProtocol, ApiProviderPreset, BuiltinApiProviderId } from '../core/executor/api/catalog.js';
export type { ProviderProfileView, SaveProviderProfileResult } from '../core/app/provider-profiles.js';
export type {
  CapabilityStageSummary,
  CheckState,
  ExternalCliPlatformSupport,
  NoviceCapabilityMatrix,
  NoviceEnvSummary,
  PreviewPortProbeResult,
  PrimaryChannelSummary,
  Sha256VerifyResult,
  SystemDiagnostics,
  TypeASummary,
  TypeAToolSource,
  TypeAToolSummary,
  TypeBSummary,
  TypeCSummary,
} from '../core/env/runtime-tiers.js';
export type {
  ProjectLifecycleState,
  ProjectResumeCardView,
  ProjectResumeScreen,
  ProjectSessionPatch,
  ProjectSessionRecord,
} from '../core/app/project-sessions.js';
export type { BudgetGuardPatch, BudgetGuardStatus } from '../core/app/budget-guard.js';
export type { EntryMode, EntryModeState } from '../core/novice/entry-mode.js';
export type {
  NoviceTemplate,
  TemplateCategory,
  TemplateLicense,
  TemplatePreviewLayout,
  TemplatePreviewPalette,
  TemplatePreviewSection,
} from '../core/novice/template-catalog.js';
export type {
  AssetReadiness,
  BusinessPlanCard,
  ColorTone,
  CustomDomainPlan,
  DeployPlatform,
  DeviceType,
  FrozenHistoryEntry,
  RequirementAssumption,
  RequirementDraft,
  RequirementDraftPatch,
  RequirementOpenQuestion,
  RequirementStatus,
  SiteType,
  Step1Positioning,
  Step2RolesAndFlow,
  Step3PagesAndScope,
  Step4VisualAndAssets,
  Step5ConstraintsAndLaunch,
  Step6SummaryAndFreeze,
} from '../core/novice/requirements-schema.js';
export type { FreezeRequirementResult, RequirementDraftView } from '../core/novice/requirements-store.js';
export type {
  AnnotationBoundingBox,
  DemoAcceptanceInput,
  DemoAnnotationInput,
  DemoBootstrapInput,
  DemoDiffSnapshot,
  DemoFormBehavior,
  DemoStage,
  DemoStageHonestyMeta,
  DualTrackAcceptance,
  MachineCheckCategory,
  MachineCheckItem,
  MachineCheckItemStatus,
  MachineTrackAcceptance,
  MachineTrackStatus,
  PlainLanguageDiagnostic,
  UserExperienceConfirmations,
  UserTrackAcceptance,
  UserTrackStatus,
  VisualAnnotation,
  VisualAnnotationInput,
} from '../core/novice/demo-state.js';
export type {
  DemoPreviewView,
  NoviceDemoStateView,
  RevertDemoSnapshotResult,
  SubmitDemoAnnotationResult,
} from '../core/novice/demo-store.js';
export type {
  ComplianceRouteOption,
  ComplianceRoutingGuide,
  DnsProbeSnapshot,
  DnsProbeState,
  DnsRecordGuide,
  PreflightCheckCategory,
  PreflightCheckItem,
  PreflightCheckStatus,
  PreflightReport,
  PreflightStatus,
  PublishChannel,
  PublishCloudflareConfigInput,
  PublishDeployInput,
  PublishDnsProbeInput,
  PublishDomainInput,
  PublishReleaseRecord,
  PublishRollbackInput,
  RevertDimensionKind,
  RevertTaxonomyEntry,
} from '../core/novice/publish-state.js';
export type {
  CloudflareConfigView,
  SaveCloudflareConfigResult,
} from '../core/novice/cloudflare-pages.js';
export type {
  ExportedZipMetadata,
  NovicePublishStateView,
  PublishDeployCloudflareResult,
  PublishDnsProbeResult,
  PublishDomainResult,
  PublishExportStaticZipResult,
  PublishPreflightResult,
  PublishRollbackResult,
} from '../core/novice/publish-store.js';
export type { SubscriptionCliId } from '../core/executor/cli/subscriptions.js';
export type {
  SubscriptionCliView,
  SubscriptionEnableInput,
  SubscriptionEnableResult,
} from '../core/app/subscription-clis.js';
export type { DiscussionView, DiscussionPreset } from '../core/app/discussion-service.js';
export type {
  BasisStatus,
  ChatStepName,
  ChatTarget,
  Decision,
  DiscussionBudgetView,
  DiscussionChatMessage,
  DiscussionChatsView,
  DiscussionStepStatus,
  PauseKind,
  PendingAdjudicationItem,
  ProjectBriefInput,
  ProjectBriefView,
  RequirementItem,
  ReviewFindingRecord,
  ReviewRecordSnapshot,
  StepName,
} from '../core/thinking/flow/index.js';
import type { GlobalAiSettingsView, ProjectRolesView } from '../core/app/ai-settings.js';
import type { ApiProviderPreset } from '../core/executor/api/catalog.js';
import type { ProviderProfileView, SaveProviderProfileResult } from '../core/app/provider-profiles.js';
import type {
  SubscriptionCliView,
  SubscriptionEnableInput,
  SubscriptionEnableResult,
} from '../core/app/subscription-clis.js';
import type { ProjectBriefInput as BriefIn, ProjectBriefView as BriefView } from '../core/thinking/flow/index.js';
import type { UserAcceptanceView } from '../core/acceptance/view.js';
import type { SaveProgressEvent } from '../core/task/model.js';
import type { DiscussionView } from '../core/app/discussion-service.js';
import type { AcceptanceActionResult, ImportExternalResult, UndoHistoryResult } from '../core/app/task-controller.js';
import type { SaveHistoryView } from '../core/acceptance/history.js';
import type { CloseProjectResult, OpenProjectSummary, WorkbenchView } from '../core/app/open-projects.js';
import type { TaskView } from '../core/app/task-view.js';
import type { NoviceEnvSummary } from '../core/env/runtime-tiers.js';
import type { BudgetGuardPatch, BudgetGuardStatus } from '../core/app/budget-guard.js';
import type {
  ProjectResumeCardView,
  ProjectSessionPatch,
  ProjectSessionRecord,
} from '../core/app/project-sessions.js';
import type { EntryMode } from '../core/novice/entry-mode.js';
import type { NoviceTemplate } from '../core/novice/template-catalog.js';
import type { RequirementDraftPatch } from '../core/novice/requirements-schema.js';
import type { FreezeRequirementResult, RequirementDraftView } from '../core/novice/requirements-store.js';
import type {
  DemoAcceptanceInput,
  DemoAnnotationInput,
  DemoBootstrapInput,
} from '../core/novice/demo-state.js';
import type {
  DemoPreviewView,
  NoviceDemoStateView,
  RevertDemoSnapshotResult,
  SubmitDemoAnnotationResult,
} from '../core/novice/demo-store.js';
import type {
  PublishCloudflareConfigInput,
  PublishDeployInput,
  PublishDnsProbeInput,
  PublishDomainInput,
  PublishRollbackInput,
} from '../core/novice/publish-state.js';
import type {
  CloudflareConfigView,
  SaveCloudflareConfigResult,
} from '../core/novice/cloudflare-pages.js';
import type {
  NovicePublishStateView,
  PublishDeployCloudflareResult,
  PublishDnsProbeResult,
  PublishDomainResult,
  PublishExportStaticZipResult,
  PublishPreflightResult,
  PublishRollbackResult,
} from '../core/novice/publish-store.js';
import type {
  SiteContentMutationOutcome,
  SiteContentWorkspaceView,
} from '../core/novice/content-store.js';
import type {
  GlobalInspirationView,
  ProjectInspirationView,
  TrialAuditFindingsPageResult,
} from '../core/novice/inspiration-store.js';
import type {
  CrossProjectStylePreset,
  DigestTrialRecord,
  InspirationCategory,
  SerendipityFragment,
  ToolAuditFinding,
} from '../core/novice/inspiration-schema.js';

export type {
  GlobalInspirationView,
  InspirationCategory,
  ProjectInspirationView,
  SiteContentMutationOutcome,
  SiteContentWorkspaceView,
  ToolAuditFinding,
  TrialAuditFindingsPageResult,
};
/** 计划表单：只有文字、模式与布尔值，没有任何路径 */
export interface PlanInput { goal: string; criteria: string[]; mode: 'standard' | 'full_trust'; network: boolean }
export interface RequirementEditInput { id?: string; text: string }
export interface AddDirResult { view: TaskView; cancelled: boolean; rejected: string | null }

interface StudioApi {
  listTasks(projectId: string): Promise<{ tasks: TaskView[]; preferredMode: 'standard' | 'full_trust' }>;
  createTask(projectId: string, request: string): Promise<TaskView>;
  getTask(projectId: string, id: string): Promise<TaskView>;
  setTaskExecutor(projectId: string, id: string, executorId: string): Promise<TaskView>;
  savePlan(projectId: string, id: string, plan: PlanInput): Promise<TaskView>;
  addExtraDir(projectId: string, id: string): Promise<AddDirResult>;
  removeExtraDir(projectId: string, id: string, key: string): Promise<TaskView>;
  startTask(projectId: string, id: string, ack: boolean): Promise<TaskView>;
  exportExternalTask(projectId: string, id: string, ack: boolean): Promise<TaskView>;
  importExternalReport(projectId: string, id: string): Promise<ImportExternalResult>;
  revealHandoff(projectId: string, id: string, target: string): Promise<void>;
  stopTask(projectId: string, id: string): Promise<TaskView>;
  continueTask(projectId: string, id: string): Promise<TaskView>;
  reworkTask(projectId: string, id: string, feedback: string): Promise<TaskView>;
  reworkExternalTask(projectId: string, id: string, feedback: string): Promise<TaskView>;
  editReworkPermissions(projectId: string, id: string, feedback: string): Promise<TaskView>;
  getDiscussionView(projectId: string, id: string): Promise<DiscussionView>;
  startDiscussion(projectId: string, id: string, preset: string): Promise<DiscussionView>;
  confirmDiscussionSend(projectId: string, id: string, service: string, allow: boolean): Promise<DiscussionView>;
  confirmDiscussionRequirements(projectId: string, id: string, edits: RequirementEditInput[]): Promise<DiscussionView>;
  resolveDiscussionFailure(projectId: string, id: string, choice: string, note: string): Promise<DiscussionView>;
  adjudicateDiscussion(projectId: string, id: string, kind: string, key: string, decision: string, reason: string): Promise<DiscussionView>;
  decideDiscussionApproval(projectId: string, id: string, decision: string): Promise<{ view: DiscussionView; task: TaskView }>;
  modifyDiscussionRequirements(projectId: string, id: string, newRequest: string): Promise<TaskView>;
  sendDiscussionChat(projectId: string, id: string, target: string, message: string): Promise<DiscussionView>;
  skipDiscussion(projectId: string, id: string): Promise<TaskView>;
  getAcceptanceView(projectId: string, id: string): Promise<UserAcceptanceView>;
  openPreview(projectId: string, id: string, version: string): Promise<AcceptanceActionResult>;
  skipPreview(projectId: string, id: string, version: string): Promise<AcceptanceActionResult>;
  confirmCriterion(projectId: string, id: string, itemId: string, version: string): Promise<AcceptanceActionResult>;
  rejectCriterion(projectId: string, id: string, itemId: string, version: string, reason: string): Promise<AcceptanceActionResult>;
  confirmOverall(projectId: string, id: string, version: string): Promise<AcceptanceActionResult>;
  ackDenied(projectId: string, id: string, itemId: string, version: string): Promise<AcceptanceActionResult>;
  recheck(projectId: string, id: string): Promise<AcceptanceActionResult>;
  confirmScopeChange(projectId: string, id: string, version: string): Promise<AcceptanceActionResult>;
  saveTask(projectId: string, id: string, version: string): Promise<AcceptanceActionResult>;
  saveUncheckedTask(projectId: string, id: string, version: string): Promise<AcceptanceActionResult>;
  discardTask(projectId: string, id: string): Promise<AcceptanceActionResult>;
  undoSave(projectId: string, id: string): Promise<AcceptanceActionResult>;
  retryCleanup(projectId: string, id: string): Promise<AcceptanceActionResult>;
  reworkConflictTask(projectId: string, id: string): Promise<AcceptanceActionResult>;
  getSaveHistory(projectId: string): Promise<SaveHistoryView>;
  undoFromHistory(projectId: string, id: string): Promise<UndoHistoryResult>;
  revealProject(): Promise<void>;
  onSaveProgress(listener: (ev: SaveProgressEvent) => void): () => void;
  detectEnvironment(): Promise<HealthReport>;
  getNoviceEnvSummary(): Promise<NoviceEnvSummary>;
  getEntryMode(): Promise<EntryMode>;
  setEntryMode(mode: EntryMode): Promise<EntryMode>;
  listNoviceTemplates(): Promise<NoviceTemplate[]>;
  getRequirementDraft(projectId: string): Promise<RequirementDraftView>;
  saveRequirementDraft(projectId: string, patch: RequirementDraftPatch): Promise<RequirementDraftView>;
  freezeRequirementSpec(projectId: string): Promise<FreezeRequirementResult>;
  siteGetWorkspace(projectId: string): Promise<SiteContentWorkspaceView>;
  siteMutateContent(projectId: string, input: Record<string, unknown>): Promise<SiteContentMutationOutcome>;
  inspirationGetGlobal(category?: InspirationCategory): Promise<GlobalInspirationView>;
  inspirationMutateGlobal(input: Record<string, unknown>): Promise<{
    view: GlobalInspirationView;
    cancelled?: boolean;
    addedIds?: string[];
    mergedDuplicateIds?: string[];
    explicitIds?: string[];
    ambiguousIds?: string[];
    extendedIds?: string[];
    restrictedCandidateId?: string | null;
    savedPreset?: CrossProjectStylePreset;
  }>;
  inspirationGetProject(projectId: string, category?: InspirationCategory): Promise<ProjectInspirationView>;
  inspirationMutateProject(projectId: string, input: Record<string, unknown>): Promise<{
    view?: ProjectInspirationView;
    trial?: DigestTrialRecord;
    trials?: DigestTrialRecord[];
    auditFindingsPage?: TrialAuditFindingsPageResult;
    fragment?: SerendipityFragment;
    savedPreset?: CrossProjectStylePreset;
    upgradeOutcome?: {
      upgraded: boolean;
      checkStatus:
        | 'no_update_available'
        | 'rechecked_unchanged'
        | 'unverified_version'
        | 'update_detected_pending'
        | 'succeeded'
        | 'rolled_back_on_failure';
      failureReason: string | null;
    };
    contentWorkspace?: SiteContentWorkspaceView;
  }>;
  demoGetState(projectId: string): Promise<NoviceDemoStateView>;
  demoBootstrap(projectId: string, input?: DemoBootstrapInput): Promise<NoviceDemoStateView>;
  demoStartPreview(projectId: string): Promise<DemoPreviewView>;
  demoStopPreview(projectId: string): Promise<DemoPreviewView>;
  demoSubmitAnnotation(projectId: string, input: DemoAnnotationInput): Promise<SubmitDemoAnnotationResult<TaskView | null>>;
  demoRunAcceptance(projectId: string, input?: DemoAcceptanceInput): Promise<NoviceDemoStateView>;
  demoRevertSnapshot(projectId: string, id: `${string}@${string}`): Promise<RevertDemoSnapshotResult>;
  publishGetCloudflareConfig(): Promise<CloudflareConfigView>;
  publishSaveCloudflareConfig(input: PublishCloudflareConfigInput): Promise<SaveCloudflareConfigResult>;
  publishClearCloudflareConfig(): Promise<CloudflareConfigView>;
  publishGetState(projectId: string): Promise<NovicePublishStateView>;
  publishRunPreflight(projectId: string): Promise<PublishPreflightResult>;
  publishSaveDomain(projectId: string, input: PublishDomainInput): Promise<PublishDomainResult>;
  publishProbeDns(projectId: string, input?: PublishDnsProbeInput): Promise<PublishDnsProbeResult>;
  publishExportStaticZip(projectId: string): Promise<PublishExportStaticZipResult>;
  publishDeployCloudflare(projectId: string, input: PublishDeployInput): Promise<PublishDeployCloudflareResult>;
  publishRollback(projectId: string, input: PublishRollbackInput): Promise<PublishRollbackResult>;
  getBudgetGuard(): Promise<BudgetGuardStatus>;
  saveBudgetGuard(input: BudgetGuardPatch): Promise<BudgetGuardStatus>;
  createBlankProject(): Promise<OpenResult>;
  listResumeCards(): Promise<ProjectResumeCardView[]>;
  saveProjectSession(id: string, input: ProjectSessionPatch): Promise<ProjectSessionRecord>;
  chooseProject(): Promise<OpenResult>;
  recentProjects(): Promise<RecentProject[]>;
  openRecent(id: string): Promise<OpenResult>;
  listOpenProjects(): Promise<OpenProjectSummary[]>;
  closeProject(projectId: string): Promise<CloseProjectResult>;
  getWorkbench(): Promise<WorkbenchView>;
  projectStatus(projectId: string): Promise<ProjectStatus>;
  getProjectBrief(projectId: string): Promise<BriefView>;
  saveProjectBrief(projectId: string, brief: BriefIn): Promise<BriefView>;
  getProjectRoles(projectId: string): Promise<ProjectRolesView>;
  saveProjectRoles(projectId: string, mode: string, chief: string, reviewer: string): Promise<ProjectRolesView>;
  saveProjectExecutor(projectId: string, mode: string, id: string): Promise<ProjectRolesView>;
  initProject(consent: boolean): Promise<OpenResult>;
  getDisclosure(): Promise<DisclosureState>;
  acceptDisclosure(): Promise<DisclosureState>;
  getAiSettings(): Promise<GlobalAiSettingsView>;
  saveAiRoles(chief: string, reviewer: string): Promise<GlobalAiSettingsView>;
  listProviderCatalog(): Promise<readonly ApiProviderPreset[]>;
  listProviderProfiles(): Promise<ProviderProfileView[]>;
  fetchProviderModels(input: { presetId: string; endpoint: string; secret?: string; savedId?: string }): Promise<{ ok: boolean; models?: string[]; message?: string }>;
  saveAndTestProvider(input: { id?: string; presetId: string; label?: string; endpoint: string; model: string; secret?: string }): Promise<SaveProviderProfileResult>;
  deleteProviderProfile(id: string): Promise<GlobalAiSettingsView>;
  saveDefaultExecutor(id: string): Promise<GlobalAiSettingsView>;
  listSubscriptionClis(): Promise<SubscriptionCliView[]>;
  enableSubscriptionCli(input: SubscriptionEnableInput): Promise<SubscriptionEnableResult>;
  disableSubscriptionCli(id: string): Promise<GlobalAiSettingsView>;
}

declare global {
  interface Window { studio?: StudioApi }
}

export const studio = (): StudioApi => {
  if (!window.studio) throw new Error('请在 AI Solo Studio 桌面应用中打开此界面。');
  return window.studio;
};
