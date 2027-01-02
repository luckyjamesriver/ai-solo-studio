// 预加载脚本：只暴露白名单 API。sandbox 模式下必须是 CommonJS。
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

const api = {
  detectEnvironment: () => ipcRenderer.invoke('env:detect'),
  getNoviceEnvSummary: () => ipcRenderer.invoke('novice:envSummary'),
  getEntryMode: () => ipcRenderer.invoke('novice:getEntryMode'),
  setEntryMode: (mode: string) => ipcRenderer.invoke('novice:setEntryMode', mode),
  listNoviceTemplates: () => ipcRenderer.invoke('novice:listTemplates'),
  getRequirementDraft: (projectId: string) => ipcRenderer.invoke('novice:getRequirementDraft', projectId),
  saveRequirementDraft: (projectId: string, patch: RequirementDraftPatchInput) => ipcRenderer.invoke('novice:saveRequirementDraft', projectId, patch),
  freezeRequirementSpec: (projectId: string) => ipcRenderer.invoke('novice:freezeRequirementSpec', projectId),
  siteGetWorkspace: (projectId: string) => ipcRenderer.invoke('novice:siteGetWorkspace', projectId),
  siteMutateContent: (projectId: string, input: SiteContentMutationInput) => ipcRenderer.invoke('novice:siteMutateContent', projectId, input),
  inspirationGetGlobal: (category?: string) => ipcRenderer.invoke('novice:inspirationGetGlobal', category),
  inspirationMutateGlobal: (input: InspirationGlobalMutationInput) => ipcRenderer.invoke('novice:inspirationMutateGlobal', input),
  inspirationGetProject: (projectId: string, category?: string) => ipcRenderer.invoke('novice:inspirationGetProject', projectId, category),
  inspirationMutateProject: (projectId: string, input: InspirationProjectMutationInput) => ipcRenderer.invoke('novice:inspirationMutateProject', projectId, input),
  demoGetState: (projectId: string) => ipcRenderer.invoke('novice:demoGetState', projectId),
  demoBootstrap: (projectId: string, input?: DemoBootstrapInput) => ipcRenderer.invoke('novice:demoBootstrap', projectId, input),
  demoStartPreview: (projectId: string) => ipcRenderer.invoke('novice:demoStartPreview', projectId),
  demoStopPreview: (projectId: string) => ipcRenderer.invoke('novice:demoStopPreview', projectId),
  demoSubmitAnnotation: (projectId: string, input: DemoAnnotationInput) => ipcRenderer.invoke('novice:demoSubmitAnnotation', projectId, input),
  demoRunAcceptance: (projectId: string, input?: DemoAcceptanceInput) => ipcRenderer.invoke('novice:demoRunAcceptance', projectId, input),
  demoRevertSnapshot: (projectId: string, id: string) => ipcRenderer.invoke('novice:demoRevertSnapshot', projectId, id),
  publishGetCloudflareConfig: () => ipcRenderer.invoke('novice:publishGetCloudflareConfig'),
  publishSaveCloudflareConfig: (input: PublishCloudflareConfigInput) => ipcRenderer.invoke('novice:publishSaveCloudflareConfig', input),
  publishClearCloudflareConfig: () => ipcRenderer.invoke('novice:publishClearCloudflareConfig'),
  publishGetState: (projectId: string) => ipcRenderer.invoke('novice:publishGetState', projectId),
  publishRunPreflight: (projectId: string) => ipcRenderer.invoke('novice:publishRunPreflight', projectId),
  publishSaveDomain: (projectId: string, input: PublishDomainInput) => ipcRenderer.invoke('novice:publishSaveDomain', projectId, input),
  publishProbeDns: (projectId: string, input?: PublishDnsProbeInput) => ipcRenderer.invoke('novice:publishProbeDns', projectId, input),
  publishExportStaticZip: (projectId: string) => ipcRenderer.invoke('novice:publishExportStaticZip', projectId),
  publishDeployCloudflare: (projectId: string, input: PublishDeployInput) => ipcRenderer.invoke('novice:publishDeployCloudflare', projectId, input),
  publishRollback: (projectId: string, input: PublishRollbackInput) => ipcRenderer.invoke('novice:publishRollback', projectId, input),
  getBudgetGuard: () => ipcRenderer.invoke('budget:get'),
  saveBudgetGuard: (input: BudgetGuardPatchInput) => ipcRenderer.invoke('budget:save', input),
  createBlankProject: () => ipcRenderer.invoke('project:createBlank'),
  listResumeCards: () => ipcRenderer.invoke('project:listResumeCards'),
  saveProjectSession: (id: string, input: ProjectSessionPatchInput) => ipcRenderer.invoke('project:saveSession', id, input),
  chooseProject: () => ipcRenderer.invoke('project:choose'),
  recentProjects: () => ipcRenderer.invoke('project:recent'),
  openRecent: (id: string) => ipcRenderer.invoke('project:openRecent', id),
  listOpenProjects: () => ipcRenderer.invoke('projects:listOpen'),
  closeProject: (projectId: string) => ipcRenderer.invoke('projects:close', projectId),
  getWorkbench: () => ipcRenderer.invoke('workbench:get'),
  projectStatus: (projectId: string) => ipcRenderer.invoke('project:status', projectId),
  getProjectBrief: (projectId: string) => ipcRenderer.invoke('project:getBrief', projectId),
  saveProjectBrief: (projectId: string, brief: ProjectBriefInput) => ipcRenderer.invoke('project:saveBrief', projectId, brief),
  initProject: (consent: boolean) => ipcRenderer.invoke('project:init', consent),
  getDisclosure: () => ipcRenderer.invoke('disclosure:get'),
  acceptDisclosure: () => ipcRenderer.invoke('disclosure:accept'),
  getAiSettings: () => ipcRenderer.invoke('settings:getAi'),
  saveAiRoles: (chief: string, reviewer: string) => ipcRenderer.invoke('settings:saveAiRoles', chief, reviewer),
  listProviderCatalog: () => ipcRenderer.invoke('providers:catalog'),
  listProviderProfiles: () => ipcRenderer.invoke('providers:list'),
  fetchProviderModels: (input: ProviderModelFetchInput) => ipcRenderer.invoke('providers:models', input),
  saveAndTestProvider: (input: ProviderSaveInput) => ipcRenderer.invoke('providers:saveAndTest', input),
  deleteProviderProfile: (id: string) => ipcRenderer.invoke('providers:delete', id),
  saveDefaultExecutor: (id: string) => ipcRenderer.invoke('settings:saveDefaultExecutor', id),
  listSubscriptionClis: () => ipcRenderer.invoke('subscriptions:list'),
  enableSubscriptionCli: (input: SubscriptionEnableInput) => ipcRenderer.invoke('subscriptions:testAndEnable', input),
  disableSubscriptionCli: (id: string) => ipcRenderer.invoke('subscriptions:disable', id),
  getProjectRoles: (projectId: string) => ipcRenderer.invoke('project:getRoles', projectId),
  saveProjectRoles: (projectId: string, mode: string, chief: string, reviewer: string) => ipcRenderer.invoke('project:saveRoles', projectId, mode, chief, reviewer),
  saveProjectExecutor: (projectId: string, mode: string, id: string) => ipcRenderer.invoke('project:saveExecutor', projectId, mode, id),
  // B3-2 + 阶段 2 多项目：任务。第一个参数固定为已打开的 projectId；没有任何路径参数——
  // 额外文件夹由主进程弹出系统选择框取得并校验。
  listTasks: (projectId: string) => ipcRenderer.invoke('tasks:list', projectId),
  createTask: (projectId: string, request: string) => ipcRenderer.invoke('tasks:create', projectId, request),
  getTask: (projectId: string, id: string) => ipcRenderer.invoke('tasks:get', projectId, id),
  setTaskExecutor: (projectId: string, id: string, executorId: string) => ipcRenderer.invoke('tasks:setExecutor', projectId, id, executorId),
  savePlan: (projectId: string, id: string, plan: PlanInput) => ipcRenderer.invoke('tasks:savePlan', projectId, id, plan),
  addExtraDir: (projectId: string, id: string) => ipcRenderer.invoke('tasks:addExtraDir', projectId, id),
  removeExtraDir: (projectId: string, id: string, key: string) => ipcRenderer.invoke('tasks:removeExtraDir', projectId, id, key),
  startTask: (projectId: string, id: string, ack: boolean) => ipcRenderer.invoke('tasks:start', projectId, id, ack),
  exportExternalTask: (projectId: string, id: string, ack: boolean) => ipcRenderer.invoke('tasks:exportExternal', projectId, id, ack),
  importExternalReport: (projectId: string, id: string) => ipcRenderer.invoke('tasks:importExternal', projectId, id),
  revealHandoff: (projectId: string, id: string, target: string) => ipcRenderer.invoke('tasks:revealHandoff', projectId, id, target),
  stopTask: (projectId: string, id: string) => ipcRenderer.invoke('tasks:stop', projectId, id),
  continueTask: (projectId: string, id: string) => ipcRenderer.invoke('tasks:continue', projectId, id),
  reworkTask: (projectId: string, id: string, feedback: string) => ipcRenderer.invoke('tasks:rework', projectId, id, feedback),
  reworkExternalTask: (projectId: string, id: string, feedback: string) => ipcRenderer.invoke('tasks:reworkExternal', projectId, id, feedback),
  editReworkPermissions: (projectId: string, id: string, feedback: string) => ipcRenderer.invoke('tasks:editReworkPermissions', projectId, id, feedback),
  // 阶段 5：讨论与流程引擎驱动（无路径或宽松参数；仅传项目编号、任务编号与明确裁决选项）
  getDiscussionView: (projectId: string, id: string) => ipcRenderer.invoke('discussion:get', projectId, id),
  startDiscussion: (projectId: string, id: string, preset: string) => ipcRenderer.invoke('discussion:start', projectId, id, preset),
  confirmDiscussionSend: (projectId: string, id: string, service: string, allow: boolean) => ipcRenderer.invoke('discussion:consent', projectId, id, service, allow),
  confirmDiscussionRequirements: (projectId: string, id: string, edits: RequirementEditInput[]) => ipcRenderer.invoke('discussion:confirmReqs', projectId, id, edits),
  resolveDiscussionFailure: (projectId: string, id: string, choice: string, note: string) => ipcRenderer.invoke('discussion:resolveFailure', projectId, id, choice, note),
  adjudicateDiscussion: (projectId: string, id: string, kind: string, key: string, decision: string, reason: string) => ipcRenderer.invoke('discussion:adjudicate', projectId, id, kind, key, decision, reason),
  decideDiscussionApproval: (projectId: string, id: string, decision: string) => ipcRenderer.invoke('discussion:approve', projectId, id, decision),
  modifyDiscussionRequirements: (projectId: string, id: string, newRequest: string) => ipcRenderer.invoke('discussion:modifyReqs', projectId, id, newRequest),
  sendDiscussionChat: (projectId: string, id: string, target: string, message: string) => ipcRenderer.invoke('discussion:chat', projectId, id, target, message),
  skipDiscussion: (projectId: string, id: string) => ipcRenderer.invoke('discussion:skip', projectId, id),
  // B4-2 + 阶段 2 多项目：验收、保存、放弃、撤销。参数只有已打开项目编号、任务编号、条目编号（c0 / d0）与验收版本；没有路径、分支或 Git 参数。
  getAcceptanceView: (projectId: string, id: string) => ipcRenderer.invoke('acceptance:get', projectId, id),
  openPreview: (projectId: string, id: string, version: string) => ipcRenderer.invoke('acceptance:openPreview', projectId, id, version),
  skipPreview: (projectId: string, id: string, version: string) => ipcRenderer.invoke('acceptance:skipPreview', projectId, id, version),
  confirmCriterion: (projectId: string, id: string, itemId: string, version: string) => ipcRenderer.invoke('acceptance:confirmCriterion', projectId, id, itemId, version),
  rejectCriterion: (projectId: string, id: string, itemId: string, version: string, reason: string) => ipcRenderer.invoke('acceptance:rejectCriterion', projectId, id, itemId, version, reason),
  confirmOverall: (projectId: string, id: string, version: string) => ipcRenderer.invoke('acceptance:confirmOverall', projectId, id, version),
  ackDenied: (projectId: string, id: string, itemId: string, version: string) => ipcRenderer.invoke('acceptance:ackDenied', projectId, id, itemId, version),
  recheck: (projectId: string, id: string) => ipcRenderer.invoke('acceptance:recheck', projectId, id),
  confirmScopeChange: (projectId: string, id: string, version: string) => ipcRenderer.invoke('acceptance:confirm-scope-change', projectId, id, version),
  saveTask: (projectId: string, id: string, version: string) => ipcRenderer.invoke('acceptance:save', projectId, id, version),
  saveUncheckedTask: (projectId: string, id: string, version: string) => ipcRenderer.invoke('acceptance:saveUnchecked', projectId, id, version),
  discardTask: (projectId: string, id: string) => ipcRenderer.invoke('acceptance:discard', projectId, id),
  undoSave: (projectId: string, id: string) => ipcRenderer.invoke('acceptance:undo', projectId, id),
  retryCleanup: (projectId: string, id: string) => ipcRenderer.invoke('acceptance:retryCleanup', projectId, id),
  reworkConflictTask: (projectId: string, id: string) => ipcRenderer.invoke('acceptance:reworkConflict', projectId, id),
  getSaveHistory: (projectId: string) => ipcRenderer.invoke('project:saveHistory', projectId),
  undoFromHistory: (projectId: string, id: string) => ipcRenderer.invoke('project:undoHistory', projectId, id),
  // 项目状态异常时在访达中显示项目；无参数，位置由主进程决定
  revealProject: () => ipcRenderer.invoke('project:reveal'),
  onSaveProgress: (listener: (ev: SaveProgressEvent) => void) => {
    const handler = (_e: IpcRendererEvent, ev: SaveProgressEvent) => listener(ev);
    ipcRenderer.on('acceptance:saveProgress', handler);
    return () => {
      ipcRenderer.removeListener('acceptance:saveProgress', handler);
    };
  },
};

/** 计划表单：只有文字、模式与布尔值 */
interface PlanInput {
  goal: string;
  criteria: string[];
  mode: 'standard' | 'full_trust';
  network: boolean;
}

/** 需求条目确认编辑项 */
interface RequirementEditInput {
  id?: string;
  text: string;
}

/** 项目简介（三个问题，写入 .studio/project-brief.md） */
interface ProjectBriefInput {
  whatItIs: string;
  principles: string;
  targetUsers: string;
}

interface ProviderModelFetchInput {
  presetId: string;
  endpoint: string;
  secret?: string;
  savedId?: string;
}

interface ProviderSaveInput {
  id?: string;
  presetId: string;
  label?: string;
  endpoint: string;
  model: string;
  secret?: string;
}

interface SubscriptionEnableInput {
  cliId: string;
  riskAck: boolean;
  model?: string;
}

interface BudgetGuardPatchInput {
  enabled?: boolean;
  monthlyLimitCny?: number;
  monthlyRequestLimit?: number | null;
  warnThresholdRatio?: number;
}

interface ProjectSessionPatchInput {
  entryMode?: 'novice' | 'pro';
  lastScreen?: 'novice_wizard' | 'novice_demo' | 'novice_publish' | 'project';
  lastWizardStep?: 1 | 2 | 3 | 4 | 5 | 6;
  siteName?: string;
  siteTypeLabel?: string;
  templateName?: string | null;
  stateKind?: 'blank' | 'processing' | 'error' | 'recovering' | 'needs_confirmation' | 'has_version';
  latestDraftSummary?: string;
  latestVerifiedVersion?: string | null;
  lastVerifiedAt?: string | null;
  onlineDeploymentVerified?: boolean;
  errorHint?: string | null;
}

interface RequirementOpenQuestionInput {
  id: string;
  question: string;
  blocking: boolean;
  answer?: string;
}

interface RequirementAssumptionInput {
  id: string;
  statement: string;
  confirmed: boolean;
}

interface RequirementDraftPatchInput {
  currentStep?: number;
  reopenForRevision?: boolean;
  revisionReason?: string;
  step1?: {
    siteName?: string;
    oneLinePositioning?: string;
    siteType?: 'showcase' | 'portfolio' | 'studio' | 'landing' | 'blog';
    coreGoals?: string[];
    targetVisitors?: string;
    successCriteria?: string;
  };
  step2?: {
    visitorRoles?: string[];
    primaryDevices?: ('mobile' | 'desktop' | 'tablet')[];
    coreUserJourney?: string;
    contactFormEnabled?: boolean;
    contactFormDelivery?: string;
    involvesTransactionsOrAdmin?: boolean;
    transactionOrAdminNote?: string;
  };
  step3?: {
    pages?: string[];
    mustHaveFeatures?: string[];
    niceToHaveFeatures?: string[];
    outOfScope?: string[];
    acceptanceChecklist?: string[];
  };
  step4?: {
    visualStyle?: string;
    colorTone?: 'light' | 'dark' | 'auto';
    templateId?: string | null;
    copyAssetsStatus?: 'ready' | 'partial' | 'ai_placeholder';
    imageAssetsStatus?: 'ready' | 'partial' | 'ai_placeholder';
    brandNotes?: string;
  };
  step5?: {
    deployPlatform?: 'cloudflare_pages';
    staticZipFallback?: boolean;
    customDomainPlan?: 'have_domain' | 'buy_later' | 'subdomain_only';
    customDomainName?: string;
    mainlandChinaAccessConcern?: boolean;
    budgetPreference?: string;
    maintenancePreference?: string;
    privacyAndDataNote?: string;
  };
  step6?: {
    openQuestions?: RequirementOpenQuestionInput[];
    assumptions?: RequirementAssumptionInput[];
  };
}

interface DemoBootstrapInput {
  stage?: 'demo_1_visual' | 'demo_2_interactive' | 'demo_3_candidate';
  confirmOverwriteExisting?: boolean;
  confirmedConflictSignature?: string;
}

interface DemoAnnotationBoundingBoxInput {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface DemoAnnotationInput {
  replaceAnnotationId?: string;
  dismissAnnotationId?: string;
  demoStage?: 'demo_1_visual' | 'demo_2_interactive' | 'demo_3_candidate';
  route?: string;
  selector?: string;
  elementText?: string;
  boundingBox?: DemoAnnotationBoundingBoxInput;
  comment?: string;
}

interface DemoUserConfirmationsInput {
  layoutResponsive?: boolean;
  coreFlow?: boolean;
  copyAndAssets?: boolean;
  annotationsResolved?: boolean;
}

interface DemoAcceptanceInput {
  expectedCommitSha?: string | null;
  expectedStage?: DemoBootstrapInput['stage'];
  userConfirmations?: DemoUserConfirmationsInput;
  rejectedReason?: string | null;
  mode?: 'full' | 'machine_only' | 'user_only';
}

interface PublishCloudflareConfigInput {
  accountId: string;
  projectName: string;
  token?: string;
  verify?: boolean;
}

interface PublishDomainInput {
  customDomain: string | null;
  projectName?: string | null;
}

interface PublishDnsProbeInput {
  customDomain?: string;
  projectName?: string;
  checkHttps?: boolean;
}

interface PublishDeployInput {
  confirmDeploy: boolean;
  expectedAccountId?: string;
  expectedCommitSha?: string;
  projectName?: string;
  expectedProjectName?: string;
}

interface PublishRollbackInput {
  kind: 'code_tag' | 'edge_deployment';
  expectedCurrentHeadSha?: string;
  releaseTag?: string;
  deploymentId?: string;
  confirmRollback: boolean;
}

interface SiteUnconfirmedFactInput {
  id: string;
  label: string;
  draftNote: string;
  confirmed: boolean;
}

interface SiteHotspotInput {
  id: string;
  label: string;
  xRatio: number;
  yRatio: number;
  description?: string;
  shortDescription?: string;
  linkedItemId?: string | null;
  needsReviewAfterReplace?: boolean;
}

interface SiteActionButtonInput {
  id: string;
  label: string;
  emphasis?: 'primary' | 'secondary';
  targetKind: 'section' | 'detail_page' | 'copy_text' | 'map_search' | 'contact';
  sectionId?: 'content_list' | 'hotspot_showcase' | 'pricing' | 'arrival_copy';
  targetItemId?: string;
  copyValue?: string;
  successHint?: string;
  mapQuery?: string;
}

interface SiteStylePatchInput {
  spacingScale?: 'compact' | 'balanced' | 'airy';
  headingHierarchy?: 'calm' | 'editorial' | 'bold_contrast';
  cardImageRatio?: '16:10' | '4:3' | '1:1' | '3:4';
  motionIntensity?: 'none' | 'subtle';
  appliedInspirationIds?: string[];
}

interface SiteVisionVerifiedRowInput {
  rowId?: string;
  decision: 'accept' | 'discard' | 'added_missed';
  title: string;
  group?: string;
  rawPriceYuan?: string;
  summary?: string;
}

interface SiteContentMutationInput {
  action:
    | 'save_brief'
    | 'upsert_item'
    | 'delete_item'
    | 'reorder_items'
    | 'pick_and_import_images'
    | 'replace_asset_via_dialog'
    | 'update_asset_meta'
    | 'set_asset_hotspots'
    | 'delete_asset'
    | 'preview_csv'
    | 'pick_and_preview_csv'
    | 'commit_csv'
    | 'set_layout_and_actions'
    | 'create_proposal'
    | 'decide_proposal'
    | 'generate_promo_drafts'
    | 'save_promo_draft'
    | 'restore_by_scope'
    | 'resolve_manual_conflict'
    | 'export_sanitized_backup'
    | 'restore_sanitized_backup'
    | 'extract_vision_candidates'
    | 'commit_vision_proofread'
    | 'cancel_vision_batch';
  siteTitle?: string;
  whatWeDo?: string;
  whoReads?: string;
  desiredVisitorAction?: string;
  showPublicContactSection?: boolean;
  publicContactNotice?: string;
  arrivalCopyNote?: string;
  unconfirmedFacts?: SiteUnconfirmedFactInput[];
  itemId?: string;
  itemKind?: 'service_item' | 'article_note' | 'gallery_piece' | 'faq_note';
  group?: string;
  title?: string;
  summary?: string;
  body?: string;
  tags?: string[];
  priceKind?: 'unset' | 'free' | 'unconfirmed' | 'amount';
  currency?: 'CNY' | 'USD';
  amountMinor?: number;
  priceNote?: string;
  assetIds?: string[];
  hasDetailPage?: boolean;
  copySnippet?: string | null;
  mapSearchQuery?: string | null;
  confirmationStatus?: 'confirmed' | 'unconfirmed';
  visibility?: 'public' | 'private_draft';
  hidden?: boolean;
  orderedIds?: string[];
  rawCsvText?: string;
  validRowsOnly?: boolean;
  assetId?: string;
  altText?: string;
  publicApproved?: boolean;
  usageRole?: 'hero' | 'gallery' | 'item_photo' | 'hotspot_map' | 'reference_only';
  setAsHotspotShowcase?: boolean;
  confirmReferencedDelete?: boolean;
  hotspots?: SiteHotspotInput[];
  layoutVariant?: 'content_first' | 'action_first';
  sectionOrder?: ('content_list' | 'hotspot_showcase' | 'pricing' | 'arrival_copy')[];
  primaryAction?: SiteActionButtonInput | null;
  secondaryAction?: SiteActionButtonInput | null;
  styleOverrides?: SiteStylePatchInput;
  sourceKind?: 'real_model' | 'template_rule';
  allowedFields?: ('title' | 'summary' | 'body' | 'tags' | 'ctaLabel')[];
  instruction?: string;
  proposalId?: string;
  decision?: 'apply' | 'reject' | 'undo';
  channel?: 'xiaohongshu_note' | 'wechat_article_lead';
  headline?: string;
  referencedAssetIds?: string[];
  markReadyToCopy?: boolean;
  preserveUserEdited?: boolean;
  restoreScope?: 'undo_last_edit' | 'restore_layout_only' | 'restore_full_version';
  snapshotId?: string;
  slotKey?: string;
  resolution?: 'keep_manual' | 'accept_suggested';
  allowOverwriteExisting?: boolean;
  batchId?: string;
  verifiedRows?: SiteVisionVerifiedRowInput[];
}

interface InspirationCropBoxInput {
  xRatio: number;
  yRatio: number;
  widthRatio: number;
  heightRatio: number;
}

interface InspirationGlobalMutationInput {
  action:
    | 'update_settings'
    | 'discover_category'
    | 'import_material'
    | 'import_from_clipboard'
    | 'supplement_restricted_body'
    | 'pick_reference_screenshot'
    | 'toggle_bookmark'
    | 'delete_cross_project_style'
    | 'clear_global_preferences';
  category?:
    | 'service_pricing'
    | 'gallery_portfolio'
    | 'editorial_notes'
    | 'chinese_typography'
    | 'responsive_audit';
  topN?: number;
  onlineDiscoveryMode?: 'local_only' | 'consented_online';
  usableOnlyFilter?: boolean;
  usableOnly?: boolean;
  language?: string;
  forceRefresh?: boolean;
  learningPaused?: boolean;
  allowExploration?: boolean;
  sourceTitle?: string;
  rawText?: string;
  candidateId?: string;
  bodyText?: string;
  userNote?: string;
  cropBox?: InspirationCropBoxInput;
  bookmarked?: boolean;
  styleId?: string;
}

interface InspirationProjectMutationInput {
  action:
    | 'set_field_locks'
    | 'save_preference'
    | 'delete_preference'
    | 'reset_preferences'
    | 'run_principle_digest'
    | 'run_model_design_digest'
    | 'run_image_region_digest'
    | 'run_approved_tool_audit'
    | 'generate_just_change_one'
    | 'run_mix_and_match'
    | 'apply_trial'
    | 'undo_trial'
    | 'save_serendipity_fragment'
    | 'promote_style_to_global'
    | 'apply_cross_project_style'
    | 'trial_upgrade_pinned_resource';
  category?:
    | 'service_pricing'
    | 'gallery_portfolio'
    | 'editorial_notes'
    | 'chinese_typography'
    | 'responsive_audit';
  lockTitle?: boolean;
  lockBody?: boolean;
  lockPhotos?: boolean;
  lockPalette?: boolean;
  candidateId?: string | null;
  dimension?: 'spacing' | 'palette' | 'typography' | 'layout' | 'motion';
  polarity?: 'like' | 'exclude';
  desiredValueHint?: string;
  userQuote?: string;
  scope?: 'this_time' | 'this_project' | 'all_projects';
  preferenceId?: string;
  alsoClearGlobal?: boolean;
  principleText?: string;
  designMaterialText?: string;
  rebuttalOfTrialId?: string | null;
  userRebuttal?: string;
  targetScope?: 'whole_site' | 'hero' | 'content_list' | 'pricing' | 'hotspot_showcase';
  cropBox?: InspirationCropBoxInput;
  selectedDimension?: 'spacing' | 'palette';
  spacingCandidateId?: string | null;
  paletteCandidateId?: string | null;
  layoutVariantOverride?: 'content_first' | 'action_first';
  trialId?: string;
  label?: string;
  styleName?: string;
  tags?: string[];
  whyChosen?: string;
  notSuitableFor?: string;
  styleId?: string;
  newVersion?: string;
  newCodeLicense?: string;
  newStylePatch?: SiteStylePatchInput;
  breakingChangeNote?: string | null;
  upgradeCheckMode?: 'upgrade_if_available' | 'detect_only' | 'recheck_only';
}

interface SaveProgressEvent {
  projectId?: string;
  taskId: string;
  saveSteps: { key: string; label: string; status: string; detail?: string }[];
  finished: boolean;
}

contextBridge.exposeInMainWorld('studio', api);
export type StudioApi = typeof api;
