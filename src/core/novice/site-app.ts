import { getDemoStageHonesty, DemoStageSchema, type DemoStage } from './demo-state.js';

const START = '/* __STUDIO_MANAGED_APP_START__ */';
const END = '/* __STUDIO_MANAGED_APP_END__ */';
const menu = `  const menuBtn = document.getElementById('mobile-menu-toggle');
  const navList = document.getElementById('primary-nav-list');
  if (menuBtn && navList) {
    menuBtn.addEventListener('click', function () {
      const expanded = menuBtn.getAttribute('aria-expanded') === 'true';
      menuBtn.setAttribute('aria-expanded', expanded ? 'false' : 'true');
      navList.classList.toggle('is-open', !expanded);
    });
  }

  const form = document.getElementById('studio-contact-form');
  const feedback = document.getElementById('form-feedback');
`;
const fields = `    const nameInput = document.getElementById('visitor-name');
    const contactInput = document.getElementById('visitor-contact');
    const messageInput = document.getElementById('visitor-message');

    const visitorName = nameInput && 'value' in nameInput ? String(nameInput.value).trim() : '';
    const visitorContact = contactInput && 'value' in contactInput ? String(contactInput.value).trim() : '';
    const visitorMessage = messageInput && 'value' in messageInput ? String(messageInput.value).trim() : '';

    if (!visitorName || !visitorContact || !visitorMessage) {
      feedback.textContent = '请先完整填写称呼、回访联系方式与咨询内容。';
      return;
    }

`;

// 保持旧模板的字节布局，迁移时只认可以完整重建的旧脚本。
function demoScript(stage: DemoStage, contactEnabled: boolean, delivery: string): string {
  return `// 纯本地展示站交互脚本（零外网依赖，按三级 Demo 诚实状态切换行为）
(function () {
  const STAGE = ${JSON.stringify(stage)};
  const HONESTY_LABEL = ${JSON.stringify(getDemoStageHonesty(stage).honestyLabel)};
  const CONTACT_ENABLED = ${JSON.stringify(contactEnabled)};
  const CONTACT_DELIVERY = ${JSON.stringify(delivery)};
  const memorySandboxSubmissions = [];

${menu}  const sandboxList = document.getElementById('sandbox-submissions');

  if (!form || !feedback) return;

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (STAGE === 'demo_1_visual') {
      feedback.textContent = HONESTY_LABEL;
      return;
    }

${fields}    if (STAGE === 'demo_2_interactive') {
      memorySandboxSubmissions.push({
        visitorName: visitorName,
        visitorContact: visitorContact,
        visitorMessage: visitorMessage,
        submittedAt: new Date().toLocaleTimeString('zh-CN'),
      });
      feedback.textContent =
        '【交互演示稿】已在当前页面内存沙箱记录本次模拟提交（刷新页面即清空，未写入外部存储）。';
      if (sandboxList) {
        sandboxList.innerHTML = '';
        memorySandboxSubmissions.forEach(function (entry, idx) {
          const li = document.createElement('li');
          li.textContent =
            '#' + (idx + 1) + ' ' + entry.visitorName + '（' + entry.visitorContact + '）：' + entry.visitorMessage;
          sandboxList.appendChild(li);
        });
      }
      form.reset();
      return;
    }

    if (!CONTACT_ENABLED) {
      feedback.textContent =
        '【真实预览稿】当前站点按冻结方案不启用在线留言收集，访客可通过页面公示的联系渠道沟通。';
      return;
    }

    feedback.textContent =
      '【真实预览稿】表单校验通过，正式上线后将按已确认去向（' +
      CONTACT_DELIVERY +
      '）投递；上线后请从外网实测并确认收到真实通知邮件。';
    form.reset();
  });
})();
`;
}

function productionScript(validEndpoint: string, deliveryLabel: string): string {
  return `// 生产态静态展示站交互脚本（由受控发布流水线合成真实留言表单投递逻辑）
(function () {
  const DELIVERY_ENDPOINT = ${JSON.stringify(validEndpoint)};
  const DELIVERY_LABEL = ${JSON.stringify(deliveryLabel)};

${menu}  const submitBtn = document.getElementById('contact-submit-btn');

  if (!form || !feedback) return;

  let submitting = false;

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (submitting) return;

${fields}    const endpoint =
      (form.getAttribute && (form.getAttribute('data-delivery-endpoint') || form.getAttribute('action'))) ||
      DELIVERY_ENDPOINT;

    if (!endpoint || !/^https:\\/\\//i.test(endpoint)) {
      feedback.textContent = '留言投递地址未正确配置，你填写的内容已保留，请联系站点负责人。';
      return;
    }

    if (typeof fetch !== 'function') {
      feedback.textContent = '当前浏览环境不支持异步发送留言，你填写的内容已保留。';
      return;
    }

    submitting = true;
    if (submitBtn && 'disabled' in submitBtn) submitBtn.disabled = true;
    feedback.textContent = '正在发送留言，请稍候…';

    Promise.resolve()
      .then(function () {
        return fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            name: visitorName,
            contact: visitorContact,
            message: visitorMessage,
            visitorName: visitorName,
            visitorContact: visitorContact,
            visitorMessage: visitorMessage,
            source: DELIVERY_LABEL,
          }),
        });
      })
      .then(function (response) {
        if (response && response.ok) {
          feedback.textContent = '留言已发送成功，我们会尽快通过你留下的联系方式回访。';
          if (typeof form.reset === 'function') {
            form.reset();
          }
          return;
        }
        const statusCode = response && typeof response.status === 'number' ? response.status : 0;
        feedback.textContent =
          '留言发送失败（服务端返回状态 ' +
          statusCode +
          '），你填写的内容已保留，请稍后重试。';
      })
      .catch(function () {
        feedback.textContent = '网络异常，留言未能发送，你填写的内容已保留，请检查网络后重试。';
      })
      .then(function () {
        submitting = false;
        if (submitBtn && 'disabled' in submitBtn) submitBtn.disabled = false;
      });
  });
})();
`;
}

type AppMode =
  | { stage: DemoStage; contactEnabled: boolean; delivery: string }
  | { endpoint: string | null; label: string };

export function mergeSiteApp(source: string, mode: AppMode): string {
  const script = 'stage' in mode
    ? demoScript(mode.stage, mode.contactEnabled, mode.delivery)
    : mode.endpoint
      ? productionScript(mode.endpoint, mode.label)
      : `(function () {
${menu})();
`;
  const block = START + '\n' + script + END;
  const markers = [...source.matchAll(/^\/\* __STUDIO_MANAGED_APP_(START|END)__ \*\/(?=\r?$)/gm)];
  if (markers.length) {
    const [start, end] = markers;
    if (markers.length !== 2 || start?.[0] !== START || end?.[0] !== END) {
      throw new Error('app.js 的受管区块标记重复或不完整，请核对后重试。');
    }
    return source.slice(0, start.index) + block + source.slice(end.index + END.length);
  }

  const legacyListener = /studio-contact-form|mobile-menu-toggle|const\s+STAGE\s*=\s*["']demo_/;
  const normalized = source.replace(/\r\n/g, '\n');
  const legacy = normalized.match(/  const STAGE = "(demo_\w+)";\n[^\n]*\n  const CONTACT_ENABLED = (true|false);\n  const CONTACT_DELIVERY = ("(?:[^"\\]|\\.)*");/);
  const stage = DemoStageSchema.safeParse(legacy?.[1]);
  if (legacy && stage.success) {
    const original = demoScript(stage.data, legacy[2] === 'true', JSON.parse(legacy[3]!)).trimEnd();
    const start = normalized.indexOf(original);
    if (start >= 0) {
      const originalOffset = (pos: number) => {
        let extra = 0;
        for (let i = 0; i < pos + extra; i++) if (source[i] === '\r' && source[i + 1] === '\n') extra++;
        return pos + extra;
      };
      const prefix = source.slice(0, originalOffset(start));
      const suffix = source.slice(originalOffset(start + original.length));
      if (!legacyListener.test(prefix + suffix)) return prefix + block + suffix;
    }
  }
  if (legacyListener.test(source)) throw new Error('app.js 旧版交互脚本存在冲突，请先核对定制代码。');
  if ('endpoint' in mode && !mode.endpoint) return source;
  return (source ? source + '\n;\n' : '') + block + '\n';
}
