import { useEffect, useState } from 'react';
import type { DnsProbeSnapshot, DnsProbeState, DnsRecordGuide } from './api.js';

export interface DnsProbeCardProps {
  customDomain: string | null;
  cloudflareProjectName: string | null;
  recordsGuide: DnsRecordGuide[];
  lastProbe: DnsProbeSnapshot | null;
  disclosureAccepted: boolean;
  busy?: boolean;
  probingDns?: boolean;
  savingDomain?: boolean;
  onSaveDomain: (customDomain: string | null) => Promise<void> | void;
  onProbeDns: (opts: { customDomain?: string; checkHttps: boolean }) => Promise<void> | void;
  onOpenDisclosure?: () => void;
}

function dnsStateTagClass(state: DnsProbeState): string {
  if (state === 'active') return 'tag ok';
  if (state === 'partial_or_propagating') return 'tag warn';
  return 'tag';
}

/**
 * 域名绑定、CNAME 解析指引表与真实三态 DNS / HTTPS 探测器卡片（AISS-N4B）。
 * 严守去伪存真原则：仅展示真实三态结果，绝不使用百分比进度条或虚假预计秒数。
 */
export function DnsProbeCard({
  customDomain,
  cloudflareProjectName,
  recordsGuide,
  lastProbe,
  disclosureAccepted,
  busy = false,
  probingDns = false,
  savingDomain = false,
  onSaveDomain,
  onProbeDns,
  onOpenDisclosure,
}: DnsProbeCardProps) {
  const [domainInput, setDomainInput] = useState(customDomain ?? '');
  const [checkHttps, setCheckHttps] = useState(true);

  useEffect(() => {
    setDomainInput(customDomain ?? '');
  }, [customDomain]);

  const trimmedDomain = domainInput.trim();
  const canProbe =
    disclosureAccepted &&
    !busy &&
    Boolean(trimmedDomain || customDomain) &&
    Boolean(cloudflareProjectName);

  return (
    <section className="box stack" data-testid="publish-dns-card">
      <div className="row sb">
        <div className="grow">
          <h2>域名绑定与真实 DNS / HTTPS 状态探测</h2>
          <p className="muted">
            填写你已拥有的纯域名以生成 CNAME 解析指引，并可随时发起真实 DNS 与证书可达性探测（如实展示未检测到 / 同步中 / 已生效，不展示虚假百分比）。
          </p>
        </div>
        {cloudflareProjectName ? (
          <span className="tag" data-testid="publish-dns-target-project">
            目标项目 <code>{cloudflareProjectName}.pages.dev</code>
          </span>
        ) : (
          <span className="tag warn">尚未配置 Cloudflare Pages 项目名</span>
        )}
      </div>

      <div className="publish-domain-form">
        <div className="grow">
          <label htmlFor="publish-domain-input">自定义域名（纯域名，不含协议头或路径）</label>
          <input
            id="publish-domain-input"
            type="text"
            data-testid="publish-domain-input"
            placeholder="例如：studio.example.com（纯域名，勿带协议头或斜杠）"
            value={domainInput}
            disabled={busy}
            onChange={(e) => setDomainInput(e.target.value)}
          />
        </div>
        <div className="row publish-domain-actions">
          <button
            type="button"
            className="secondary"
            data-testid="publish-save-domain-btn"
            disabled={busy || !trimmedDomain}
            onClick={() => void onSaveDomain(trimmedDomain)}
          >
            {savingDomain ? '保存中…' : '保存域名并生成解析指引'}
          </button>
          {customDomain && (
            <button
              type="button"
              className="secondary"
              data-testid="publish-clear-domain-btn"
              disabled={busy}
              onClick={() => void onSaveDomain(null)}
            >
              清除域名
            </button>
          )}
        </div>
      </div>

      {/* 解析指引表 */}
      {recordsGuide.length > 0 ? (
        <div className="stack" data-testid="publish-dns-guide-section">
          <strong>DNS 解析记录指引表</strong>
          <div className="publish-table-wrap">
            <table className="publish-dns-table" data-testid="publish-dns-guide-table">
              <thead>
                <tr>
                  <th scope="col">主机记录</th>
                  <th scope="col">记录类型</th>
                  <th scope="col">目标记录值</th>
                  <th scope="col">TTL 建议</th>
                  <th scope="col">配置说明</th>
                </tr>
              </thead>
              <tbody>
                {recordsGuide.map((rec) => (
                  <tr key={`${rec.host}-${rec.type}-${rec.value}`}>
                    <td>
                      <code>{rec.host}</code>
                    </td>
                    <td>
                      <span className="tag">{rec.type}</span>
                    </td>
                    <td>
                      <code>{rec.value}</code>
                    </td>
                    <td>{rec.ttlHint}</td>
                    <td className="muted">{rec.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <p className="muted" data-testid="publish-dns-guide-empty">
          {customDomain && !cloudflareProjectName
            ? '已保存域名，请先在上方填写 Cloudflare Pages 项目名以生成指向 pages.dev 的 CNAME 解析记录表。'
            : '保存自定义域名并配置 Cloudflare Pages 项目名后，将在此生成对应的 CNAME 解析指引表。'}
        </p>
      )}

      {/* 真实三态探测触发与结果 */}
      <div className="row sb publish-dns-probe-bar">
        <label className="row" htmlFor="publish-dns-check-https" style={{ marginTop: 0 }}>
          <input
            id="publish-dns-check-https"
            type="checkbox"
            checked={checkHttps}
            disabled={busy}
            onChange={(e) => setCheckHttps(e.target.checked)}
          />
          <span>同时探测公网 HTTPS 证书与响应可达性</span>
        </label>
        <div className="row">
          {!disclosureAccepted && onOpenDisclosure && (
            <button
              type="button"
              className="secondary"
              data-testid="publish-dns-open-disclosure"
              onClick={onOpenDisclosure}
            >
              先确认外发说明
            </button>
          )}
          <button
            type="button"
            className="secondary"
            data-testid="publish-probe-dns-btn"
            disabled={!canProbe}
            onClick={() =>
              void onProbeDns({
                ...(trimmedDomain ? { customDomain: trimmedDomain } : {}),
                checkHttps,
              })
            }
          >
            {probingDns ? '正在发起真实 DNS 探测…' : '探测真实 DNS 与证书状态'}
          </button>
        </div>
      </div>

      {lastProbe && (
        <div
          className="box stack publish-dns-result"
          data-testid="publish-dns-result"
          data-state={lastProbe.state}
        >
          <div className="row sb">
            <div className="row">
              <span
                className={dnsStateTagClass(lastProbe.state)}
                data-testid="publish-dns-state-badge"
              >
                {lastProbe.stateBadge}
              </span>
              <strong>
                <code>{lastProbe.domain}</code> → <code>{lastProbe.expectedTarget}</code>
              </strong>
            </div>
            <span className="muted">探测时间：{lastProbe.checkedAt}</span>
          </div>

          <p className="muted">{lastProbe.plainExplanation}</p>

          {lastProbe.ssrfBlockedReason && (
            <div className="box wbox" data-testid="publish-dns-ssrf-alert">
              <strong>安全拦截提示</strong>
              <p className="muted">{lastProbe.ssrfBlockedReason}</p>
            </div>
          )}

          <div className="publish-dns-facts">
            <div>
              <strong>观测到的 CNAME：</strong>
              {lastProbe.observedCnames.length > 0 ? (
                <span>
                  {lastProbe.observedCnames.map((c) => (
                    <code key={c} className="publish-inline-code">
                      {c}
                    </code>
                  ))}
                </span>
              ) : (
                <span className="muted">无</span>
              )}
            </div>
            <div>
              <strong>观测到的 IP 记录：</strong>
              {lastProbe.observedAddresses.length > 0 ? (
                <span>
                  {lastProbe.observedAddresses.map((ip) => (
                    <code key={ip} className="publish-inline-code">
                      {ip}
                    </code>
                  ))}
                </span>
              ) : (
                <span className="muted">无</span>
              )}
            </div>
            <div>
              <strong>HTTPS 连通性：</strong>
              <span className="muted">
                {!lastProbe.httpsChecked
                  ? '本次未发起 HTTPS 探测'
                  : lastProbe.httpsReachable
                    ? `已连通（HTTP ${lastProbe.httpsStatusCode ?? 200}）`
                    : `尚未就绪${lastProbe.httpsStatusCode ? `（HTTP ${lastProbe.httpsStatusCode}）` : ''}`}
              </span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
