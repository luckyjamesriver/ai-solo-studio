import type { HealthReport, NoviceCapabilityMatrix, ProjectResumeCardView } from './api.js';
import { HealthList } from './HealthList.js';
import { COPY } from './copy.js';
import { HomeStartResumeCard } from './novice/HomeStartResumeCard.js';

/** 首次启动环境体检引导页（B8：仅首次启动时出现，之后仅检测到问题时出现在工作台待我处理）。 */
export function EnvOnboarding({
  env,
  resumeCards = [],
  capabilityMatrix = null,
  notice,
  error,
  onRefresh,
  onContinue,
  onEnterNoviceMode,
  onCreateBlankSite,
  onContinueProject,
  onOpenExistingProject,
  onOpenInspirationLibrary,
}: {
  env: HealthReport | null;
  resumeCards?: readonly ProjectResumeCardView[];
  capabilityMatrix?: NoviceCapabilityMatrix | null;
  notice: string | null;
  error: string | null;
  onRefresh: () => void;
  onContinue: () => void;
  onEnterNoviceMode?: () => void;
  onCreateBlankSite?: () => void;
  onContinueProject?: (card: ProjectResumeCardView) => void;
  onOpenExistingProject?: () => void;
  onOpenInspirationLibrary?: () => void;
}) {
  return (
    <main className="main" data-testid="env-onboarding" aria-label={COPY.onboardingTitle}>
      <div className="row sb">
        <div>
          <h1>{COPY.onboardingTitle}</h1>
          <p className="lede">{COPY.onboardingSubtitle}</p>
        </div>
        <div className="row">
          {onEnterNoviceMode && (
            <button
              type="button"
              className="secondary"
              data-testid="enter-novice-mode"
              onClick={onEnterNoviceMode}
            >
              进入新手建站引导
            </button>
          )}
          <button type="button" data-testid="onboarding-continue" onClick={onContinue}>
            {COPY.onboardingContinue}
          </button>
        </div>
      </div>
      {error && <p role="alert" className="error" data-testid="app-error">{error}</p>}
      {notice && <p role="status" className="notice" data-testid="notice">{notice}</p>}
      {onCreateBlankSite && onContinueProject && onOpenExistingProject && (
        <HomeStartResumeCard
          cards={resumeCards}
          capabilityMatrix={capabilityMatrix}
          onCreateBlankSite={onCreateBlankSite}
          onContinueProject={onContinueProject}
          onOpenExistingProject={onOpenExistingProject}
          {...(onEnterNoviceMode ? { onOpenSetupCapabilities: onEnterNoviceMode } : {})}
          {...(onOpenInspirationLibrary ? { onOpenInspirationLibrary } : {})}
        />
      )}
      <section className="box">
        <HealthList env={env} primaryRefresh={false} onRefresh={onRefresh} />
      </section>
    </main>
  );
}
