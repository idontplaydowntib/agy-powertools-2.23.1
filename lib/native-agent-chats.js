(() => {
  // Agent chats, renderer side. The inspector sidecar calls these through CDP for the chat_* MCP tools.
  // Nothing here runs on its own: no timers, observers or listeners outside a request.
  const WHEN_IDLE = 2; // exa.cortex_pb.MessageDeliveryStrategy.WHEN_IDLE: queue until the current turn ends.
  const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
  const MAX_CHATS = 2000;
  const codeError = (code, message) => Object.assign(new Error(message), { code });
  const failure = (error, extra = {}) => ({ ok: false, code: String(error?.code || 'page-error'), error: String(error?.message || error).slice(0, 400), ...extra });
  const adapter = () => {
    const a = globalThis.__agyNativeAdapter;
    if (!a?.active) throw codeError('ui-unavailable', 'Powertools is not active in this window');
    return a;
  };
  const hooks = () => globalThis.__agyNativeBindings || {};
  const textItem = text => ({ chunk: { case: 'text', value: text } });

  function composers() {
    if (typeof document?.querySelectorAll !== 'function') return [];
    return [...document.querySelectorAll('[aria-label="Message input"],[data-agy-original-aria-label="Message input"]')];
  }
  // Any element below the app providers works; a composer of the chat itself is preferred.
  function sourceFor(chatId) {
    const a = adapter();
    const list = composers();
    return (chatId && list.find(el => a.composerCascadeId(el) === chatId)) || list[0]
      || document.querySelector?.('a[href="/customizations"]')
      || document.querySelector?.('#root')?.firstElementChild
      || null;
  }
  function providerValue(src, test) {
    for (const p of adapter().providers(src)) {
      try { if (test(p.value)) return p.value; } catch {}
    }
    return null;
  }
  function folderUriOf(summary) {
    const meta = summary?.trajectoryMetadata || {};
    const candidates = [
      summary?.workspaces?.[0]?.workspaceFolderAbsoluteUri,
      meta.workspaces?.[0]?.workspaceFolderAbsoluteUri,
      meta.workspaceUris?.[0],
      summary?.workspaces?.[0]?.gitRootAbsoluteUri
    ];
    for (const uri of candidates) if (typeof uri === 'string' && uri.startsWith('file://')) return uri.slice(0, 2048);
    return '';
  }

  function snapshot() {
    try {
      const a = adapter();
      const summaries = a.store()?.getState?.()?.trajectorySummaries?.summaries;
      if (!summaries || typeof summaries !== 'object') return { ok: false, code: 'ui-unavailable', error: 'The conversation list is not loaded yet' };
      const src = sourceFor('');
      const sectionOf = new Map();
      const sections = src ? providerValue(src, v => typeof v?.sidebarSectionsProvider?.getState === 'function')?.sidebarSectionsProvider.getState()?.sidebarSections : null;
      for (const sec of Array.isArray(sections) ? sections : []) {
        const kind = sec?.sectionKind?.case;
        // The composer routes by these ids; 2.23.1 groups chats outside visible projects under 'outside-of-project'.
        if (kind !== 'workspaceSection' && kind !== 'projectSection' && kind !== 'standaloneSection') continue;
        for (const c of sec.conversations || []) {
          if (c?.conversationId && !sectionOf.has(c.conversationId)) sectionOf.set(c.conversationId, String(sec.uri || '').slice(0, 2048));
        }
      }
      const running = new Set(a.runningConversationIds?.() || []);
      const chats = [];
      for (const [id, s] of Object.entries(summaries)) {
        if (!s || !ID_RE.test(id)) continue;
        const meta = s.trajectoryMetadata || {};
        const parentId = String(meta.parentConversationId || s.parentConversationId || '');
        const modifiedSec = Number(s.lastModifiedTime?.seconds || meta.createdAt?.seconds || s.createdTime?.seconds || 0);
        chats.push({
          id,
          title: String(s.annotations?.title || s.summary || '').trim().slice(0, 200),
          archived: Boolean(s.annotations?.archived),
          running: running.has(id),
          // Runs inside another chat (nested runs, trajectory type 22) are not top-level chats and are excluded.
          isChild: Boolean(parentId || Number(meta.nestingDepth || s.nestingDepth || 0) > 0 || Number(s.trajectoryType) === 22 || Number(meta.trajectoryType) === 22),
          parentId: ID_RE.test(parentId) ? parentId : '',
          projectId: String(meta.projectId || '').slice(0, 200),
          environmentId: String(meta.environmentId || '').slice(0, 200),
          folderUri: folderUriOf(s),
          sectionId: sectionOf.get(id) || '',
          updatedAtMs: modifiedSec > 0 ? modifiedSec * 1000 : 0
        });
        if (chats.length >= MAX_CHATS) break;
      }
      return { ok: true, chats };
    } catch (error) {
      return failure(error);
    }
  }

  // Runs app hooks once inside a hidden root that copies the app providers from src, then unmounts it.
  function withAppHooks(src, useHooks, timeoutMs = 5000) {
    const R = globalThis.React, RD = globalThis.ReactDOM;
    if (!R?.createElement || !R.Component || !R.useEffect || !RD?.createRoot) return Promise.reject(codeError('unsupported', 'React is not available in this window'));
    return new Promise((resolve, reject) => {
      const host = document.createElement('div');
      host.hidden = true;
      host.setAttribute('data-agy-agent-chat-probe', '');
      let root = null, settled = false, timer = 0;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        setTimeout(() => { try { root?.unmount(); } catch {} host.remove(); }, 0);
        if (error) reject(error); else resolve(value);
      };
      class Guard extends R.Component {
        constructor(props) { super(props); this.state = { failed: false }; }
        static getDerivedStateFromError() { return { failed: true }; }
        componentDidCatch(error) { finish(error instanceof Error ? error : new Error(String(error))); }
        render() { return this.state.failed ? null : this.props.children; }
      }
      function Probe() {
        const value = useHooks();
        R.useEffect(() => { finish(null, value); }, []);
        return null;
      }
      timer = setTimeout(() => finish(codeError('ui-timeout', 'The Antigravity UI did not respond in time')), timeoutMs);
      try {
        document.body.appendChild(host);
        root = RD.createRoot(host);
        root.render(R.createElement(Guard, null, adapter().wrap(R.createElement(Probe), src)));
      } catch (error) {
        finish(error);
      }
    });
  }

  // Model choices come from the app's own picker state. Only per-chat entries are ever written (a new chat's seed);
  // the user's default model and other chats' selections are never changed.
  const modelContext = src => providerValue(src, v => typeof v?.getModelConfigForConversation === 'function');
  const modelEnumName = value => {
    const names = hooks().ModelEnum;
    const name = names && typeof value === 'number' ? names[value] : undefined;
    return typeof name === 'string' ? name : '';
  };
  function modelOptions(models) {
    const out = [], seen = new Set();
    const push = cfg => {
      if (!cfg || typeof cfg.label !== 'string' || seen.has(cfg.label)) return;
      seen.add(cfg.label);
      const value = typeof cfg.value === 'number' ? cfg.value : 0;
      // The per-turn override sets a model enum value, so alias-only entries cannot be chosen here.
      out.push({ label: cfg.label, id: modelEnumName(value) || (value ? String(value) : cfg.label), disabled: Boolean(cfg.disabled), selectable: Boolean(value) && !cfg.disabled });
    };
    for (const sort of models.modelSorts || []) for (const group of sort.groups || []) for (const option of group.options || []) push(option);
    for (const cfg of models.visibleModelConfigs || []) push(cfg);
    return out;
  }
  const findModel = (models, label) => (models.visibleModelConfigs || []).find(c => c && c.label === label && !c.disabled && typeof c.value === 'number' && c.value) || null;
  const waitFor = async (test, timeoutMs) => {
    for (const end = Date.now() + timeoutMs; Date.now() < end;) {
      try { if (test()) return true; } catch {}
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    return false;
  };

  function listModels(payload) {
    try {
      const { chatId } = payload || {};
      if (!ID_RE.test(chatId || '')) throw codeError('invalid-chat-id', 'Invalid chat id');
      const src = sourceFor(chatId);
      if (!src) throw codeError('ui-unavailable', 'Open any chat in the Antigravity window and retry');
      const models = modelContext(src);
      if (!models) throw codeError('unsupported', 'The model list is not available in this window');
      const current = models.getModelConfigForConversation(chatId);
      return { ok: true, currentLabel: typeof current?.label === 'string' ? current.label : '', options: modelOptions(models) };
    } catch (error) {
      return failure(error);
    }
  }

  function withReviewMode(config, mode) {
    const notify = config?.plannerConfig?.toolConfig?.notifyUser;
    if (mode === undefined || mode === null || !notify || notify.artifactReviewMode === mode) return config;
    // The resolved config is memoized by the app; change a copy.
    const copy = typeof tc === 'function' && I?.CascadeConfigSchema ? tc(I.CascadeConfigSchema, config) : null;
    if (!copy?.plannerConfig?.toolConfig?.notifyUser) return config;
    copy.plannerConfig.toolConfig.notifyUser.artifactReviewMode = mode;
    return copy;
  }

  async function setTitle(a, src, chatId, title) {
    const svc = a.service(src);
    if (typeof svc.updateConversationAnnotations !== 'function') return;
    const annotations = typeof YF === 'object' && YF?.ConversationAnnotationsSchema && typeof Wb === 'function'
      ? Wb(YF.ConversationAnnotationsSchema, { title })
      : { title };
    try { await svc.updateConversationAnnotations([chatId], annotations, true); } catch {}
  }

  // New chat in the caller's folder through the app's own new-chat path; the caller's model is requested.
  async function create(payload) {
    let started = false;
    try {
      const { chatId, callerId, sectionId, projectId, environmentId, folderUri, title, initialText, modelLabel } = payload || {};
      if (!ID_RE.test(chatId || '') || !ID_RE.test(callerId || '')) throw codeError('invalid-chat-id', 'Invalid chat id');
      const b = hooks();
      if (typeof b.chatStart !== 'function') throw codeError('unsupported', 'This Antigravity build does not expose the new-chat hook Powertools needs');
      const a = adapter();
      if (a.store()?.getState?.()?.trajectorySummaries?.summaries?.[chatId]) throw codeError('chat-exists', 'A chat with this id already exists');
      const src = sourceFor(callerId);
      if (!src) throw codeError('ui-unavailable', 'Open any chat in the Antigravity window and retry');
      // Without a choice the new-chat hook requests the caller's model, as before. With a choice the new chat's own
      // model entry is seeded first so the hook requests the chosen model; no default or other chat is touched.
      let startFor = callerId, seeded = false;
      if (modelLabel) {
        const models = modelContext(src);
        const cfg = models && findModel(models, modelLabel);
        if (!cfg) throw codeError('model-unavailable', `Model "${modelLabel}" is not selectable in this window`);
        if (typeof models.ensureConversationModelSeeded !== 'function') throw codeError('unsupported', 'This window cannot set a model for a new chat');
        models.ensureConversationModelSeeded(chatId, cfg.value, undefined);
        seeded = await waitFor(() => modelContext(src)?.getModelConfigForConversation(chatId)?.label === cfg.label, 1500);
        if (seeded) startFor = chatId;
      }
      const caps = await withAppHooks(src, () => ({ start: b.chatStart(sectionId || undefined, { conversationId: startFor }) }));
      if (typeof caps?.start?.startConversation !== 'function') throw codeError('unsupported', 'The new-chat hook returned no startConversation');
      const projectConfig = projectId
        ? { projectId, target: environmentId ? { case: 'environmentId', value: environmentId } : { case: 'defaultProjectEnvironment', value: {} } }
        : undefined;
      started = true;
      const response = await caps.start.startConversation({
        cascadeId: chatId,
        items: typeof initialText === 'string' && initialText ? [textItem(initialText)] : [],
        ...(projectConfig ? { sendConvoToProjectConfig: projectConfig } : folderUri ? { workspaceUri: folderUri } : {})
      });
      const newId = typeof response?.cascadeId === 'string' && ID_RE.test(response.cascadeId) ? response.cascadeId : chatId;
      if (!modelLabel) try {
        const models = modelContext(src);
        const cfg = models?.getModelConfigForConversation(callerId);
        if (cfg && cfg.value !== undefined && typeof models.ensureConversationModelSeeded === 'function') {
          const custom = Array.isArray(models.customModels) && models.customModels.some(m => m?.label && m.label === cfg.label);
          models.ensureConversationModelSeeded(newId, cfg.value, custom ? cfg.label : undefined);
        }
      } catch {}
      if (typeof title === 'string' && title) await setTitle(a, src, newId, title);
      return { ok: true, chatId: newId, ...(modelLabel ? { modelSeeded: seeded } : {}) };
    } catch (error) {
      return failure(error, { started });
    }
  }

  // A normal user message with the config the composer of that chat would use. WHEN_IDLE starts an idle
  // chat at once and queues behind a running turn instead of interrupting it.
  async function send(payload) {
    try {
      const { chatId, text, projectId, modelLabel } = payload || {};
      if (!ID_RE.test(chatId || '')) throw codeError('invalid-chat-id', 'Invalid chat id');
      if (typeof text !== 'string' || !text.trim()) throw codeError('message-required', 'Empty message');
      const b = hooks();
      if (typeof b.chatConfig !== 'function') throw codeError('unsupported', 'This Antigravity build does not expose the send-config hook Powertools needs');
      const a = adapter();
      if (typeof a.sendAgentMessage !== 'function') throw codeError('unsupported', 'The Powertools adapter cannot send messages');
      const src = sourceFor(chatId);
      if (!src) throw codeError('ui-unavailable', 'Open any chat in the Antigravity window and retry');
      const caps = await withAppHooks(src, () => ({
        resolveConfig: b.chatConfig(chatId),
        customAgentSpec: typeof b.chatAgentSpec === 'function' ? b.chatAgentSpec({ conversationId: chatId })?.customAgentSpec : undefined,
        reviewMode: typeof b.chatReviewMode === 'function' ? b.chatReviewMode(projectId || undefined) : undefined
      }));
      // A chosen model applies to this turn only, through the composer's own override path (plannerConfig.planModel);
      // the chat's selection in its composer stays as it was.
      let modelConfigOverride;
      if (modelLabel) {
        const models = modelContext(src);
        modelConfigOverride = models && findModel(models, modelLabel);
        if (!modelConfigOverride) throw codeError('model-unavailable', `Model "${modelLabel}" is not selectable in this window`);
      }
      const config = withReviewMode(caps.resolveConfig(modelConfigOverride ? { modelConfigOverride } : {}), caps.reviewMode);
      const queued = (a.runningConversationIds?.() || []).includes(chatId);
      await a.sendAgentMessage({
        cascadeId: chatId,
        items: [textItem(text)],
        cascadeConfig: config,
        ...(caps.customAgentSpec ? { customAgentSpec: caps.customAgentSpec } : {}),
        deliveryStrategy: WHEN_IDLE
      });
      return { ok: true, queued };
    } catch (error) {
      return failure(error);
    }
  }

  async function archive(payload) {
    try {
      const { chatId } = payload || {};
      if (!ID_RE.test(chatId || '')) throw codeError('invalid-chat-id', 'Invalid chat id');
      const a = adapter();
      const svc = a.service(sourceFor(chatId) || undefined);
      if (typeof svc.updateConversationAnnotations !== 'function') throw codeError('unsupported', 'Antigravity cannot update chat annotations here');
      const annotations = typeof YF === 'object' && YF?.ConversationAnnotationsSchema && typeof Wb === 'function'
        ? Wb(YF.ConversationAnnotationsSchema, { archived: true })
        : { archived: true };
      await svc.updateConversationAnnotations([chatId], annotations, true);
      return { ok: true };
    } catch (error) {
      return failure(error);
    }
  }

  globalThis.__agyAgentChats = Object.freeze({ version: 2, snapshot, models: listModels, create, send, archive });
})();
