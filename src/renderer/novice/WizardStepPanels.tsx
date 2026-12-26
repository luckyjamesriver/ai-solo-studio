import type {
  AssetReadiness,
  ColorTone,
  CustomDomainPlan,
  DeviceType,
  NoviceTemplate,
  SiteType,
} from '../api.js';
import { TemplateGallery } from '../TemplateGallery.js';
import type { WizardStepMeta } from '../NoviceWizardPage.js';

export function WizardStep1Panel({
  meta,
  disabled,
  siteName,
  siteType,
  oneLinePositioning,
  coreGoalsText,
  targetVisitors,
  successCriteria,
  onSiteNameChange,
  onSiteTypeChange,
  onPositioningChange,
  onCoreGoalsChange,
  onTargetVisitorsChange,
  onSuccessCriteriaChange,
}: {
  meta: WizardStepMeta;
  disabled: boolean;
  siteName: string;
  siteType: SiteType;
  oneLinePositioning: string;
  coreGoalsText: string;
  targetVisitors: string;
  successCriteria: string;
  onSiteNameChange: (v: string) => void;
  onSiteTypeChange: (v: SiteType) => void;
  onPositioningChange: (v: string) => void;
  onCoreGoalsChange: (v: string) => void;
  onTargetVisitorsChange: (v: string) => void;
  onSuccessCriteriaChange: (v: string) => void;
}) {
  return (
    <section className="box stack-tight" data-testid="wizard-panel-1">
      <h2>第 1 步：{meta.title}</h2>
      <p className="muted">{meta.subtitle}</p>
      <div className="wizard-form-grid">
        <label>
          <strong>站点名称（必填）</strong>
          <input
            type="text"
            data-testid="step1-site-name"
            disabled={disabled}
            value={siteName}
            placeholder="例如：光影瞬间摄影馆"
            onChange={(e) => onSiteNameChange(e.target.value)}
          />
        </label>
        <label>
          <strong>站点类型</strong>
          <select
            data-testid="step1-site-type"
            disabled={disabled}
            value={siteType}
            onChange={(e) => onSiteTypeChange(e.target.value as SiteType)}
          >
            <option value="portfolio">作品集（摄影/设计/创作）</option>
            <option value="studio">个人/创意工作室</option>
            <option value="showcase">品牌与产品展示官网</option>
            <option value="landing">新品与活动落地页</option>
            <option value="blog">图文博客与专栏</option>
          </select>
        </label>
      </div>
      <label>
        <strong>一句话定位（必填）</strong>
        <input
          type="text"
          data-testid="step1-positioning"
          disabled={disabled}
          value={oneLinePositioning}
          placeholder="例如：为城市人像客户提供极简作品展示与在线拍摄咨询"
          onChange={(e) => onPositioningChange(e.target.value)}
        />
      </label>
      <label>
        <strong>核心目标（必填，每行一条）</strong>
        <textarea
          rows={3}
          data-testid="step1-core-goals"
          disabled={disabled}
          value={coreGoalsText}
          placeholder={'展示精选作品集\n收集潜在客户咨询留言'}
          onChange={(e) => onCoreGoalsChange(e.target.value)}
        />
      </label>
      <label>
        <strong>目标访客（必填）</strong>
        <input
          type="text"
          data-testid="step1-target-visitors"
          disabled={disabled}
          value={targetVisitors}
          placeholder="例如：有个人写真或商业拍摄需求的年轻职场人士"
          onChange={(e) => onTargetVisitorsChange(e.target.value)}
        />
      </label>
      <label>
        <strong>成功标准（选填）</strong>
        <input
          type="text"
          data-testid="step1-success-criteria"
          disabled={disabled}
          value={successCriteria}
          placeholder="例如：上线首月收到 10 条真实咨询留言"
          onChange={(e) => onSuccessCriteriaChange(e.target.value)}
        />
      </label>
    </section>
  );
}

export function WizardStep2Panel({
  meta,
  disabled,
  visitorRolesText,
  primaryDevices,
  coreUserJourney,
  contactFormEnabled,
  contactFormDelivery,
  involvesTransactionsOrAdmin,
  transactionOrAdminNote,
  onVisitorRolesChange,
  onToggleDevice,
  onCoreUserJourneyChange,
  onContactFormEnabledChange,
  onContactFormDeliveryChange,
  onInvolvesTransactionsChange,
  onTransactionNoteChange,
}: {
  meta: WizardStepMeta;
  disabled: boolean;
  visitorRolesText: string;
  primaryDevices: DeviceType[];
  coreUserJourney: string;
  contactFormEnabled: boolean;
  contactFormDelivery: string;
  involvesTransactionsOrAdmin: boolean;
  transactionOrAdminNote: string;
  onVisitorRolesChange: (v: string) => void;
  onToggleDevice: (d: DeviceType) => void;
  onCoreUserJourneyChange: (v: string) => void;
  onContactFormEnabledChange: (v: boolean) => void;
  onContactFormDeliveryChange: (v: string) => void;
  onInvolvesTransactionsChange: (v: boolean) => void;
  onTransactionNoteChange: (v: string) => void;
}) {
  return (
    <section className="box stack-tight" data-testid="wizard-panel-2">
      <h2>第 2 步：{meta.title}</h2>
      <p className="muted">{meta.subtitle}</p>
      <label>
        <strong>访客角色（必填，每行一个）</strong>
        <textarea
          rows={2}
          data-testid="step2-visitor-roles"
          disabled={disabled}
          value={visitorRolesText}
          placeholder={'潜在客户\n合作机构联系人'}
          onChange={(e) => onVisitorRolesChange(e.target.value)}
        />
      </label>
      <div>
        <strong>访客主要设备</strong>
        <div className="row" style={{ marginTop: '6px' }}>
          {(
            [
              { id: 'mobile', label: '手机端' },
              { id: 'desktop', label: '电脑桌面端' },
              { id: 'tablet', label: '平板端' },
            ] as const
          ).map((dev) => (
            <label key={dev.id} className="check" style={{ marginTop: 0 }}>
              <input
                type="checkbox"
                data-testid={`step2-device-${dev.id}`}
                disabled={disabled}
                checked={primaryDevices.includes(dev.id)}
                onChange={() => onToggleDevice(dev.id)}
              />
              <span>{dev.label}</span>
            </label>
          ))}
        </div>
      </div>
      <label>
        <strong>最重要的一条访客行动路径（必填）</strong>
        <textarea
          rows={3}
          data-testid="step2-core-journey"
          disabled={disabled}
          value={coreUserJourney}
          placeholder="例如：进入首页浏览作品画廊 → 查看价格与简介 → 点击联系页填写留言并提交"
          onChange={(e) => onCoreUserJourneyChange(e.target.value)}
        />
      </label>
      <label className="check">
        <input
          type="checkbox"
          data-testid="step2-contact-enabled"
          disabled={disabled}
          checked={contactFormEnabled}
          onChange={(e) => onContactFormEnabledChange(e.target.checked)}
        />
        <span>开启留言/咨询表单（通过第三方无服务网关将访客咨询发送到你的邮箱）</span>
      </label>
      {contactFormEnabled && (
        <label>
          <strong>留言接收接口地址（开启表单时须填写完整 HTTPS 表单网关）</strong>
          <input
            type="text"
            data-testid="step2-contact-delivery"
            disabled={disabled}
            value={contactFormDelivery}
            placeholder="例如：Formspree 表单接收地址（formspree.io/f/你的表单ID）或 Cloudflare Worker 接收接口"
            onChange={(e) => onContactFormDeliveryChange(e.target.value)}
          />
        </label>
      )}
      <label className="check">
        <input
          type="checkbox"
          data-testid="step2-transactions-admin"
          disabled={disabled}
          checked={involvesTransactionsOrAdmin}
          onChange={(e) => onInvolvesTransactionsChange(e.target.checked)}
        />
        <span>未来涉及在线交易/支付或运营管理后台</span>
      </label>
      {involvesTransactionsOrAdmin && (
        <div className="box wbox" data-testid="step2-scope-reminder">
          <p>
            <strong>首期范围提醒：</strong>首期建站闭环（N1–N4）聚焦展示型网站与留言咨询表单，暂不含购物车、在线支付与完整运营后台；该提醒也会同步写入最终业务方案卡。
          </p>
          <label>
            <span>补充说明（选填）</span>
            <input
              type="text"
              data-testid="step2-transactions-note"
              disabled={disabled}
              value={transactionOrAdminNote}
              placeholder="例如：首期先通过留言引流，后续版本再评估线上预约支付"
              onChange={(e) => onTransactionNoteChange(e.target.value)}
            />
          </label>
        </div>
      )}
    </section>
  );
}

export function WizardStep3Panel({
  meta,
  disabled,
  pagesText,
  mustHaveText,
  niceToHaveText,
  outOfScopeText,
  acceptanceChecklistText,
  onPagesChange,
  onMustHaveChange,
  onNiceToHaveChange,
  onOutOfScopeChange,
  onAcceptanceChecklistChange,
}: {
  meta: WizardStepMeta;
  disabled: boolean;
  pagesText: string;
  mustHaveText: string;
  niceToHaveText: string;
  outOfScopeText: string;
  acceptanceChecklistText: string;
  onPagesChange: (v: string) => void;
  onMustHaveChange: (v: string) => void;
  onNiceToHaveChange: (v: string) => void;
  onOutOfScopeChange: (v: string) => void;
  onAcceptanceChecklistChange: (v: string) => void;
}) {
  return (
    <section className="box stack-tight" data-testid="wizard-panel-3">
      <h2>第 3 步：{meta.title}</h2>
      <p className="muted">{meta.subtitle}</p>
      <div className="wizard-form-grid">
        <label>
          <strong>页面清单（必填，每行一个页面）</strong>
          <textarea
            rows={4}
            data-testid="step3-pages"
            disabled={disabled}
            value={pagesText}
            placeholder={'首页画廊\n作品详情\n关于我们\n联系咨询'}
            onChange={(e) => onPagesChange(e.target.value)}
          />
        </label>
        <label>
          <strong>第一版必做功能 P0（必填，每行一项）</strong>
          <textarea
            rows={4}
            data-testid="step3-must-have"
            disabled={disabled}
            value={mustHaveText}
            placeholder={'自适应作品网格画廊\n服务套餐与价格展示\n留言咨询表单'}
            onChange={(e) => onMustHaveChange(e.target.value)}
          />
        </label>
        <label>
          <strong>后续可选功能 P1（选填，每行一项）</strong>
          <textarea
            rows={3}
            data-testid="step3-nice-to-have"
            disabled={disabled}
            value={niceToHaveText}
            placeholder="例如：中英文双语切换"
            onChange={(e) => onNiceToHaveChange(e.target.value)}
          />
        </label>
        <label>
          <strong>明确不做 / 排除项（必填，每行一项）</strong>
          <textarea
            rows={3}
            data-testid="step3-out-of-scope"
            disabled={disabled}
            value={outOfScopeText}
            placeholder={'在线支付与购物车\n会员登录与后台系统'}
            onChange={(e) => onOutOfScopeChange(e.target.value)}
          />
        </label>
      </div>
      <label>
        <strong>通用验收清单（必填，每行一条检查项）</strong>
        <textarea
          rows={4}
          data-testid="step3-acceptance-checklist"
          disabled={disabled}
          value={acceptanceChecklistText}
          onChange={(e) => onAcceptanceChecklistChange(e.target.value)}
        />
      </label>
    </section>
  );
}

export function WizardStep4Panel({
  meta,
  disabled,
  visualStyle,
  colorTone,
  copyAssetsStatus,
  imageAssetsStatus,
  brandNotes,
  templates,
  selectedTemplateId,
  onVisualStyleChange,
  onColorToneChange,
  onCopyAssetsChange,
  onImageAssetsChange,
  onBrandNotesChange,
  onSelectTemplate,
}: {
  meta: WizardStepMeta;
  disabled: boolean;
  visualStyle: string;
  colorTone: ColorTone;
  copyAssetsStatus: AssetReadiness;
  imageAssetsStatus: AssetReadiness;
  brandNotes: string;
  templates: NoviceTemplate[];
  selectedTemplateId: string | null;
  onVisualStyleChange: (v: string) => void;
  onColorToneChange: (v: ColorTone) => void;
  onCopyAssetsChange: (v: AssetReadiness) => void;
  onImageAssetsChange: (v: AssetReadiness) => void;
  onBrandNotesChange: (v: string) => void;
  onSelectTemplate: (tplId: string) => void;
}) {
  return (
    <section className="box stack" data-testid="wizard-panel-4">
      <div>
        <h2>第 4 步：{meta.title}</h2>
        <p className="muted">{meta.subtitle}</p>
      </div>
      <div className="wizard-form-grid">
        <label>
          <strong>视觉风格倾向（必填）</strong>
          <input
            type="text"
            data-testid="step4-visual-style"
            disabled={disabled}
            value={visualStyle}
            placeholder="例如：暗黑极简杂志画廊风，留白克制"
            onChange={(e) => onVisualStyleChange(e.target.value)}
          />
        </label>
        <label>
          <strong>明暗色调</strong>
          <select
            data-testid="step4-color-tone"
            disabled={disabled}
            value={colorTone}
            onChange={(e) => onColorToneChange(e.target.value as ColorTone)}
          >
            <option value="light">浅色明亮</option>
            <option value="dark">深色沉浸</option>
            <option value="auto">跟随系统明暗</option>
          </select>
        </label>
        <label>
          <strong>文案素材准备情况</strong>
          <select
            data-testid="step4-copy-assets"
            disabled={disabled}
            value={copyAssetsStatus}
            onChange={(e) => onCopyAssetsChange(e.target.value as AssetReadiness)}
          >
            <option value="ready">已准备好自有文案</option>
            <option value="partial">部分备好，其余先用占位</option>
            <option value="ai_placeholder">先用 AI 占位，上线前替换</option>
          </select>
        </label>
        <label>
          <strong>图片与 Logo 素材准备情况</strong>
          <select
            data-testid="step4-image-assets"
            disabled={disabled}
            value={imageAssetsStatus}
            onChange={(e) => onImageAssetsChange(e.target.value as AssetReadiness)}
          >
            <option value="ready">已准备好自有图片</option>
            <option value="partial">部分备好，其余先用占位</option>
            <option value="ai_placeholder">先用 AI 占位，上线前替换</option>
          </select>
        </label>
      </div>
      <label>
        <strong>品牌与素材备注（选填）</strong>
        <textarea
          rows={2}
          data-testid="step4-brand-notes"
          disabled={disabled}
          value={brandNotes}
          placeholder="例如：Logo 为纯白矢量字标，主图偏暖色调"
          onChange={(e) => onBrandNotesChange(e.target.value)}
        />
      </label>

      <TemplateGallery
        templates={templates}
        selectedTemplateId={selectedTemplateId}
        disabled={disabled}
        onSelectTemplate={onSelectTemplate}
      />
    </section>
  );
}

export function WizardStep5Panel({
  meta,
  disabled,
  staticZipFallback,
  customDomainPlan,
  customDomainName,
  mainlandChinaAccessConcern,
  budgetPreference,
  maintenancePreference,
  privacyAndDataNote,
  onStaticZipFallbackChange,
  onCustomDomainPlanChange,
  onCustomDomainNameChange,
  onMainlandConcernChange,
  onBudgetPreferenceChange,
  onMaintenancePreferenceChange,
  onPrivacyNoteChange,
}: {
  meta: WizardStepMeta;
  disabled: boolean;
  staticZipFallback: boolean;
  customDomainPlan: CustomDomainPlan;
  customDomainName: string;
  mainlandChinaAccessConcern: boolean;
  budgetPreference: string;
  maintenancePreference: string;
  privacyAndDataNote: string;
  onStaticZipFallbackChange: (v: boolean) => void;
  onCustomDomainPlanChange: (v: CustomDomainPlan) => void;
  onCustomDomainNameChange: (v: string) => void;
  onMainlandConcernChange: (v: boolean) => void;
  onBudgetPreferenceChange: (v: string) => void;
  onMaintenancePreferenceChange: (v: string) => void;
  onPrivacyNoteChange: (v: string) => void;
}) {
  return (
    <section className="box stack-tight" data-testid="wizard-panel-5">
      <h2>第 5 步：{meta.title}</h2>
      <p className="muted">{meta.subtitle}</p>
      <div className="box subtle-card">
        <strong>默认边缘托管平台：Cloudflare Pages（已锁定首期主选）</strong>
        <p className="muted">免费额度友好、全球边缘访问，并支持一键导出纯静态 ZIP 包随时迁移。</p>
      </div>
      <label className="check">
        <input
          type="checkbox"
          data-testid="step5-zip-fallback"
          disabled={disabled}
          checked={staticZipFallback}
          onChange={(e) => onStaticZipFallbackChange(e.target.checked)}
        />
        <span>同时开启纯静态 ZIP 包导出保底方案（推荐保持开启）</span>
      </label>
      <div className="wizard-form-grid">
        <label>
          <strong>自定义域名计划</strong>
          <select
            data-testid="step5-domain-plan"
            disabled={disabled}
            value={customDomainPlan}
            onChange={(e) => onCustomDomainPlanChange(e.target.value as CustomDomainPlan)}
          >
            <option value="have_domain">已有独立域名，计划绑定</option>
            <option value="buy_later">先用免费子域名验证，后续再购独立域名</option>
            <option value="subdomain_only">仅使用托管平台免费子域名</option>
          </select>
        </label>
        <label>
          <strong>计划使用的域名（选填，仅填域名文字）</strong>
          <input
            type="text"
            data-testid="step5-domain-name"
            disabled={disabled}
            value={customDomainName}
            placeholder="例如：studio.example.com"
            onChange={(e) => onCustomDomainNameChange(e.target.value)}
          />
        </label>
      </div>
      <label className="check">
        <input
          type="checkbox"
          data-testid="step5-mainland-concern"
          disabled={disabled}
          checked={mainlandChinaAccessConcern}
          onChange={(e) => onMainlandConcernChange(e.target.checked)}
        />
        <span>关注中国大陆访问速度与 ICP 备案合规提醒</span>
      </label>
      <div className="wizard-form-grid">
        <label>
          <strong>预算偏好</strong>
          <input
            type="text"
            data-testid="step5-budget"
            disabled={disabled}
            value={budgetPreference}
            placeholder="例如：优先零成本免费托管"
            onChange={(e) => onBudgetPreferenceChange(e.target.value)}
          />
        </label>
        <label>
          <strong>后续维护偏好</strong>
          <input
            type="text"
            data-testid="step5-maintenance"
            disabled={disabled}
            value={maintenancePreference}
            placeholder="例如：每季度更新一次作品照片"
            onChange={(e) => onMaintenancePreferenceChange(e.target.value)}
          />
        </label>
      </div>
      <label>
        <strong>数据与隐私说明</strong>
        <textarea
          rows={2}
          data-testid="step5-privacy"
          disabled={disabled}
          value={privacyAndDataNote}
          onChange={(e) => onPrivacyNoteChange(e.target.value)}
        />
      </label>
    </section>
  );
}
