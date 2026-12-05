import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StudioProvider, useStudio } from './state/studio';
import type { Endpoint, ImageAttachment, Message, RunRecord, RunState, Workspace } from './types';
import { buildRequestBody } from './lib/request';
import { ApiError, runChatRequest, type RunEvent, type RunOutcome } from './lib/api';
import { clone, joinUrl, truncate, uid } from './lib/utils';
import { onRestoreRun } from './lib/runBridge';
import { TopBar } from './components/TopBar';
import { Sidebar } from './components/Sidebar';
import { EndpointPanel } from './components/EndpointPanel';
import { MessagesPanel } from './components/MessagesPanel';
import { ParamsPanel } from './components/ParamsPanel';
import { RawPanel } from './components/RawPanel';
import { ResponsePanel } from './components/ResponsePanel';
import { ChatPanel } from './components/ChatPanel';
import { ImagePanel } from './components/ImagePanel';
import { ToastHost, toast } from './components/ui';
import { Icon } from './components/Icons';
import { useDrawerLayout, useSinglePaneLayout } from './lib/useMediaQuery';
import { useMotionDirection, useSlidingIndicator } from './lib/useMotion';

type WorkTab = 'messages' | 'params' | 'raw';
type Mode = 'studio' | 'chat' | 'image';

const WORK_TABS: { id: WorkTab; label: string }[] = [
  { id: 'messages', label: '上下文' },
  { id: 'params', label: '参数' },
  { id: 'raw', label: '请求体' },
];

const MODE_KEY = 'dss.mode.v1';
const MODE_ORDER: readonly Mode[] = ['studio', 'chat', 'image'];
const TAB_ORDER: readonly WorkTab[] = ['messages', 'params', 'raw'];

function applyRunEvents(run: RunState, events: RunEvent[]): RunState {
  const next = { ...run };
  let frames = run.frames;
  let copiedFrames = false;
  for (const event of events) {
    switch (event.type) {
      case 'request':
        next.requestUrl = event.url;
        next.requestHeaders = event.headers;
        next.requestBody = event.body;
        break;
      case 'status':
        next.httpStatus = event.status;
        next.responseHeaders = event.headers;
        break;
      case 'first-byte':
        next.ttftMs = event.at;
        break;
      case 'delta':
        next.content += event.content ?? '';
        next.reasoning += event.reasoning ?? '';
        next.toolCalls = event.toolCalls ?? next.toolCalls;
        break;
      case 'usage':
        next.usage = event.usage;
        break;
      case 'finish':
        next.finishReason = event.finishReason;
        break;
      case 'frame':
        if (!copiedFrames) { frames = [...frames]; copiedFrames = true; }
        frames.push({ index: frames.length, t: event.at, kind: event.kind, text: event.text.slice(0, 2000) });
        break;
      case 'raw':
        next.rawResponse = event.text;
        break;
    }
  }
  next.frames = frames;
  return next;
}

function Studio() {
  const { state, dispatch, storageWarning, restoreWarning, dismissRestoreWarning } = useStudio();
  const [tab, setTab] = useState<WorkTab>('messages');
  const [mode, setMode] = useState<Mode>(() => {
    try {
      const saved = localStorage.getItem(MODE_KEY);
      return saved === 'chat' || saved === 'image' ? saved : 'studio';
    } catch {
      return 'studio';
    }
  });
  const [run, setRun] = useState<RunState | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [mobilePane, setMobilePane] = useState<'edit' | 'response'>('edit');
  const [sharedSettingsOpen, setSharedSettingsOpen] = useState(false);
  const [settingsEverOpened, setSettingsEverOpened] = useState(false);
  const [settingsPresent, setSettingsPresent] = useState(false);
  useEffect(() => {
    if (sharedSettingsOpen) { setSettingsPresent(true); return; }
    const timer = window.setTimeout(() => setSettingsPresent(false), 300);
    return () => window.clearTimeout(timer);
  }, [sharedSettingsOpen]);
  const openSharedSettings = useCallback(() => { setSettingsEverOpened(true); setSharedSettingsOpen(true); }, []);
  const modeDirection = useMotionDirection(mode, MODE_ORDER);
  const tabDirection = useMotionDirection(tab, TAB_ORDER);
  const workTabsRef = useSlidingIndicator(tab);
  const isSingle = useSinglePaneLayout();
  const isDrawer = useDrawerLayout();
  const abortRef = useRef<AbortController | null>(null);
  const pendingEvents = useRef<RunEvent[]>([]);
  const flushTimer = useRef<number | null>(null);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const resize = () => {
      // Do not override the layout viewport during a user pinch zoom.
      if (viewport.scale === 1) document.documentElement.style.setProperty('--app-height', `${viewport.height}px`);
      else document.documentElement.style.removeProperty('--app-height');
      const active = document.activeElement;
      if (viewport.scale === 1 && active instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) {
        requestAnimationFrame(() => active.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
      }
    };
    resize();
    viewport.addEventListener('resize', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      document.documentElement.style.removeProperty('--app-height');
    };
  }, []);

  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      document.querySelectorAll<HTMLDetailsElement>('.ds-action-menu[open]').forEach((menu) => {
        if (!menu.contains(event.target as Node)) menu.open = false;
      });
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const menu = document.querySelector<HTMLDetailsElement>('.ds-action-menu[open]');
      if (!menu) return;
      event.preventDefault();
      event.stopPropagation();
      menu.open = false;
      menu.querySelector<HTMLElement>('summary')?.focus();
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, []);

  const closeDrawer = useCallback(() => {
    if (document.activeElement?.closest('.ds-sidebar')) document.querySelector<HTMLElement>('.ds-brand__collapse')?.focus();
    setDrawerOpen(false);
  }, []);
  const toggleSidebar = useCallback(() => {
    if (isDrawer) {
      if (drawerOpen) closeDrawer();
      else setDrawerOpen(true);
    } else {
      setSidebarCollapsed((value) => !value);
    }
  }, [isDrawer, drawerOpen, closeDrawer]);

  const closeSharedSettings = useCallback(() => setSharedSettingsOpen(false), []);
  const isRequestActive = useCallback(() => Boolean(abortRef.current), []);

  useEffect(() => {
    if (state.commitSkippedId) {
      toast('上下文在请求期间已改变，响应未自动追加；可在响应面板手动追加。', 'info');
    }
  }, [state.commitSkippedId]);

  useEffect(() => {
    if (!storageWarning && !(state.workspace.rawMode && state.workspace.rawBody.length >= 500_000)) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
  }, [storageWarning, state.workspace.rawMode, state.workspace.rawBody]);

  const changeMode = useCallback((next: Mode) => {
    setMode(next);
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {
      /* 隐私模式忽略 */
    }
  }, []);

  /** 流式事件先进缓冲，每 50ms 批量提交一次，避免每个 token 都重渲染整棵树 */
  const flushRunEvents = useCallback(() => {
    if (flushTimer.current !== null) {
      window.clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }
    const events = pendingEvents.current;
    pendingEvents.current = [];
    if (events.length === 0) return;
    setRun((prev) => (prev ? applyRunEvents(prev, events) : prev));
  }, []);

  const queueRunEvent = useCallback(
    (event: RunEvent) => {
      pendingEvents.current.push(event);
      if (flushTimer.current === null) {
        flushTimer.current = window.setTimeout(() => {
          flushTimer.current = null;
          flushRunEvents();
        }, 50);
      }
    },
    [flushRunEvents],
  );

  const [settledRawBody, setSettledRawBody] = useState(state.workspace.rawBody);
  useEffect(() => {
    if (!state.workspace.rawMode) return;
    const timer = window.setTimeout(() => setSettledRawBody(state.workspace.rawBody), 180);
    return () => window.clearTimeout(timer);
  }, [state.workspace.rawBody, state.workspace.rawMode]);
  const rawValidationPending = state.workspace.rawMode && settledRawBody !== state.workspace.rawBody;
  const build = useMemo(
    () => rawValidationPending
      ? { body: state.workspace.rawBody, parsed: null, error: null, warnings: [] }
      : buildRequestBody(state.workspace, { serialize: tab === 'raw' }),
    [state.workspace, tab, rawValidationPending],
  );
  const running = run?.phase === 'running';
  const canSend = !running && !build.error && !rawValidationPending;
  const paramCount = useMemo(
    () => Object.values(state.workspace.params).filter((value) => value?.trim()).length,
    [state.workspace.params],
  );

  const pushHistory = useCallback(
    (input: {
      id: string;
      endpoint: Endpoint;
      params: Record<string, string | undefined>;
      messages: Message[];
      extraBody: string;
      body: string;
      status: number | null;
      durationMs: number;
      ttftMs: number | null;
      usage: RunState['usage'];
      finishReason: string | null;
      content: string;
      reasoning: string;
      error: string | null;
    }) => {
      const record: RunRecord = {
        id: input.id,
        at: Date.now(),
        label: `${input.endpoint.model} · ${input.messages.length} 条消息`,
        endpoint: { ...input.endpoint, apiKey: '' },
        params: { ...input.params },
        extraBody: input.extraBody,
        messages: clone(input.messages),
        status: input.status,
        durationMs: input.durationMs,
        ttftMs: input.ttftMs,
        usage: input.usage,
        finishReason: input.finishReason,
        content: truncate(input.content, 12000),
        reasoning: truncate(input.reasoning, 12000),
        error: input.error,
        requestBody: truncate(input.body, 12000),
        stream: input.endpoint.stream,
      };
      dispatch({ type: 'history/push', record });
    },
    [dispatch],
  );

  const send = useCallback(async (override?: Workspace): Promise<RunOutcome | null> => {
    if (abortRef.current) return null;
    const workspace = override ?? state.workspace;
    // 上一次运行自动追加的 assistant 不算上下文：重发/重新回答时不应把它带给模型
    const rawMessages = workspace.messages;
    const lastMessage = rawMessages[rawMessages.length - 1];
    const requestMessages =
      lastMessage?.role === 'assistant' && lastMessage.id.startsWith('auto-')
        ? rawMessages.slice(0, -1)
        : rawMessages;
    const requestWorkspace = { ...workspace, messages: requestMessages };
    const snapshot = buildRequestBody(requestWorkspace);
    if (snapshot.error) {
      toast(snapshot.error.split('\n')[0], 'error');
      setTab('raw');
      return null;
    }

    const endpoint = workspace.endpoint;
    const params = workspace.params;
    const messages = requestMessages;
    const extraBody = workspace.extraBody;
    const body = snapshot.body;
    const controller = new AbortController();
    abortRef.current = controller;
    const id = uid('run');
    const startedAt = performance.now();
    const acc = { content: '', reasoning: '' };
    let usage: RunState['usage'] = null;
    let finishReason: string | null = null;

    pendingEvents.current = [];
    if (flushTimer.current !== null) {
      window.clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }

    if (mode === 'studio' && isSingle) setMobilePane('response');
    setRun({
      id,
      phase: 'running',
      startedAt,
      httpStatus: null,
      content: '',
      reasoning: '',
      toolCalls: [],
      usage: null,
      finishReason: null,
      error: null,
      ttftMs: null,
      durationMs: 0,
      frames: [],
      rawResponse: '',
      responseHeaders: {},
      requestUrl: '',
      requestHeaders: {},
      requestBody: body,
      stream: endpoint.stream,
      contentTruncated: false,
    });

    try {
      const outcome = await runChatRequest({
        endpoint,
        body,
        signal: controller.signal,
        onEvent: (event) => {
          if (event.type === 'delta') {
            if (event.content) acc.content += event.content;
            if (event.reasoning) acc.reasoning += event.reasoning;
          }
          if (event.type === 'usage') usage = event.usage;
          if (event.type === 'finish') finishReason = event.finishReason;
          queueRunEvent(event);
        },
      });
      flushRunEvents();
      const durationMs = performance.now() - startedAt;
      setRun((prev) =>
        prev
          ? {
              ...prev,
              phase: 'done',
              durationMs,
              ttftMs: prev.ttftMs ?? outcome.ttftMs,
              usage: outcome.usage ?? prev.usage,
              finishReason: outcome.finishReason ?? prev.finishReason,
              rawResponse: outcome.rawResponse || prev.rawResponse,
            }
          : prev,
      );
      pushHistory({
        id,
        endpoint,
        params,
        messages,
        extraBody,
        body,
        status: outcome.httpStatus,
        durationMs,
        ttftMs: outcome.ttftMs,
        usage: outcome.usage,
        finishReason: outcome.finishReason,
        content: outcome.content,
        reasoning: outcome.reasoning,
        error: null,
      });
      if (outcome.content || outcome.toolCalls.length > 0) {
        dispatch({
          type: 'run/commit',
          expectedMessages: workspace.messages,
          message: {
            id: `auto-${id}`,
            role: 'assistant',
            content: outcome.content,
            reasoning_content: outcome.reasoning || undefined,
            tool_calls: outcome.toolCalls.length > 0 ? clone(outcome.toolCalls) : undefined,
          },
        });
      }
      return outcome;
    } catch (err) {
      flushRunEvents();
      const durationMs = performance.now() - startedAt;
      if (err instanceof DOMException && err.name === 'AbortError') {
        setRun((prev) => (prev ? { ...prev, phase: 'aborted', durationMs } : prev));
        pushHistory({
          id,
          endpoint,
          params,
          messages,
          extraBody,
          body,
          status: null,
          durationMs,
          ttftMs: null,
          usage,
          finishReason,
          content: acc.content,
          reasoning: acc.reasoning,
          error: '请求被取消',
        });
      } else {
        const status = err instanceof ApiError ? err.status : null;
        const message =
          err instanceof ApiError
            ? err.body || err.message
            : err instanceof Error
              ? err.message
              : String(err);
        setRun((prev) => (prev ? { ...prev, phase: 'error', httpStatus: status, error: message, durationMs } : prev));
        pushHistory({
          id,
          endpoint,
          params,
          messages,
          extraBody,
          body,
          status,
          durationMs,
          ttftMs: null,
          usage,
          finishReason,
          content: acc.content,
          reasoning: acc.reasoning,
          error: message,
        });
      }
      return null;
    } finally {
      abortRef.current = null;
      pendingEvents.current = [];
      if (flushTimer.current !== null) {
        window.clearTimeout(flushTimer.current);
        flushTimer.current = null;
      }
    }
  }, [state.workspace, pushHistory, queueRunEvent, flushRunEvents, mode, isSingle]);

  /** Chat 模式：先落一条 user 消息，再把整段上下文发出去（结果由 send 统一入上下文） */
  const sendChat = useCallback(
    async (text: string, images: ImageAttachment[] = []) => {
      if (abortRef.current) return;
      const trimmed = text.trim();
      if (!trimmed && images.length === 0) return;
      const messages = state.workspace.messages;
      const last = messages[messages.length - 1];
      const base =
        last && last.role === 'user' && !last.content.trim() && !last.images?.length
          ? messages.slice(0, -1)
          : messages;
      const userMessage: Message = {
        id: uid('m'),
        role: 'user',
        content: trimmed,
        images: images.length > 0 ? images : undefined,
      };
      const nextMessages = [...base, userMessage];
      dispatch({ type: 'messages/set', messages: nextMessages });
      await send({ ...state.workspace, messages: nextMessages, rawMode: false });
    },
    [state.workspace, dispatch, send],
  );

  /** 直接发送上下文中已有的最后一条 user（Studio 写好提示词后切到 Chat 用） */
  const sendExisting = useCallback(async () => {
    if (abortRef.current) return;
    await send({ ...state.workspace, messages: state.workspace.messages, rawMode: false });
  }, [state.workspace, send]);

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const appendAssistant = useCallback(() => {
    if (!run) return;
    const message: Message = {
      id: uid('m'),
      role: 'assistant',
      content: run.content,
      reasoning_content: run.reasoning || undefined,
      tool_calls: run.toolCalls.length > 0 ? clone(run.toolCalls) : undefined,
    };
    dispatch({ type: 'messages/set', messages: [...state.workspace.messages, message] });
    setTab('messages');
    setMobilePane('edit');
    toast('已追加为 assistant 消息，可直接编辑后再发送', 'success');
  }, [run, state.workspace.messages, dispatch]);

  useEffect(() => {
    if (run?.phase !== 'running') return;
    const started = run.startedAt;
    const timer = setInterval(() => {
      setRun((prev) =>
        prev && prev.phase === 'running' ? { ...prev, durationMs: performance.now() - started } : prev,
      );
    }, 200);
    return () => clearInterval(timer);
  }, [run?.phase, run?.startedAt]);

  useEffect(
    () =>
      onRestoreRun((record) => {
        if (abortRef.current) {
          toast('请求运行中，请先停止或等待完成后再载入历史。', 'error');
          return;
        }
        const rawResponse = JSON.stringify(
          {
            note: '从历史记录恢复（非原始响应字节）',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: record.content,
                  ...(record.reasoning ? { reasoning_content: record.reasoning } : {}),
                },
                finish_reason: record.finishReason,
              },
            ],
            usage: record.usage,
          },
          null,
          2,
        );
        setRun({
          id: record.id,
          phase: record.error === '请求被取消' ? 'aborted' : record.error ? 'error' : 'done',
          startedAt: record.at,
          httpStatus: record.status,
          content: record.content,
          reasoning: record.reasoning,
          toolCalls: [],
          usage: record.usage,
          finishReason: record.finishReason,
          error: record.error,
          ttftMs: record.ttftMs,
          durationMs: record.durationMs,
          frames: [],
          rawResponse,
          responseHeaders: {},
          requestUrl: joinUrl(record.endpoint.baseUrl, record.endpoint.path),
          requestHeaders: { 'content-type': 'application/json' },
          requestBody: record.requestBody,
          stream: record.stream,
          contentTruncated: record.content.includes('已截断'),
        });
        setTab('messages');
      }),
    [],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      if (mode === 'studio' && mod && event.key === 'Enter') {
        event.preventDefault();
        void send();
        return;
      }
      if (mod && event.key.toLowerCase() === 's') {
        event.preventDefault();
        dispatch({ type: 'preset/save', id: state.activePresetId ?? undefined });
        toast('已保存预设', 'success');
        return;
      }
      if (event.key === 'Escape' && abortRef.current) {
        event.preventDefault();
        abortRef.current.abort();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [send, dispatch, state.activePresetId, mode]);

  const buildError = build.error;
  const statusTone = buildError ? 'error' : rawValidationPending || build.warnings.length ? 'warn' : 'ok';

  return (
    <div
      className={`ds-app mode-${mode} ${sidebarCollapsed ? 'sidebar-collapsed' : ''} ${drawerOpen ? 'drawer-open' : ''} ${mobilePane === 'response' && mode === 'studio' ? 'show-response' : ''}`}
    >
      <TopBar
        mode={mode}
        onModeChange={changeMode}
        run={run}
        canSend={canSend}
        blockReason={buildError ?? (rawValidationPending ? '请求体校验中' : null)}
        sidebarCollapsed={sidebarCollapsed}
        drawerLayout={isDrawer}
        drawerOpen={drawerOpen}
        onToggleSidebar={toggleSidebar}
        onSend={() => void send()}
        onStop={stop}
        isRequestActive={isRequestActive}
      />

      {restoreWarning && (
        <div className="ds-storage-warning" role="alert">
          <Icon name="alert" size={14} /><span>{restoreWarning}</span>
          <button type="button" onClick={dismissRestoreWarning}>知道了</button>
        </div>
      )}
      {storageWarning && (
        <div className="ds-storage-warning" role="alert">
          <Icon name="alert" size={14} /><span>{storageWarning}</span>
        </div>
      )}
      <ToastHost />
      <div className="ds-body">
        <MemoSidebar collapsed={sidebarCollapsed} running={Boolean(running)} isRequestActive={isRequestActive} onNavigate={closeDrawer} inactive={isDrawer && !drawerOpen} />
        <div className="ds-mobile-backdrop" onClick={closeDrawer} aria-hidden="true" />

        <div className="ds-mode-group" hidden={mode !== 'image'} data-direction={modeDirection}>
          <ImagePanel onConfigureKey={openSharedSettings} />
        </div>
        <div className="ds-mode-group" hidden={mode !== 'chat'} data-direction={modeDirection}>
          <ChatPanel
            run={run}
            running={Boolean(running)}
            onSend={sendChat}
            onSendExisting={sendExisting}
            onStop={stop}
            onConfigureConnection={openSharedSettings}
          />
        </div>
        <div className="ds-mode-group" hidden={mode !== 'studio'} data-direction={modeDirection}>
            <main className="ds-main">
          <MemoEndpointPanel onOpen={openSharedSettings} />

          <div className="ds-worktabs" ref={workTabsRef}>
            <span className="ds-worktabs__indicator" aria-hidden="true" />
            {WORK_TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`ds-tab ${tab === item.id ? 'is-active' : ''}`}
                onClick={() => setTab(item.id)}
              >
                {item.label}
                {item.id === 'messages' && <span className="ds-tab__count">{state.workspace.messages.length}</span>}
                {item.id === 'params' && paramCount > 0 && <span className="ds-tab__count">{paramCount}</span>}
                {item.id === 'raw' && buildError && <span className="ds-tab__dot" />}
                {item.id === 'raw' && state.workspace.rawMode && <span className="ds-tab__flag">RAW</span>}
              </button>
            ))}
            <span className="ds-spacer" />
            <span className={`ds-buildstate tone-${statusTone}`}>
              {buildError ? '请求体有误' : rawValidationPending ? '校验中…' : build.warnings.length ? `${build.warnings.length} 条提醒` : '请求体就绪'}
            </span>
          </div>

          <div className="ds-work">
            <div className="ds-work__pane" hidden={tab !== 'messages'} data-direction={tabDirection}><MemoMessagesPanel active={mode === 'studio' && tab === 'messages' && (!isSingle || mobilePane === 'edit')} /></div>
            <div className="ds-work__pane" hidden={tab !== 'params'} data-direction={tabDirection}><MemoParamsPanel /></div>
            <div className="ds-work__pane" hidden={tab !== 'raw'} data-direction={tabDirection}><RawPanel build={build} active={tab === 'raw'} pending={rawValidationPending} /></div>
          </div>

          <footer className="ds-statusbar">
            <Icon name="terminal" size={11} />
            <span className="ds-statusbar__url" title={state.workspace.endpoint.baseUrl + state.workspace.endpoint.path}>
              {state.workspace.endpoint.baseUrl.replace(/^https?:\/\//, '')}
              {state.workspace.endpoint.path}
            </span>
            <span className="ds-spacer" />
            <span className="ds-muted">Ctrl/⌘ + Enter 发送</span>
            <span className="ds-muted">Esc 停止</span>
            <span className="ds-muted">Ctrl/⌘ + S 保存预设</span>
          </footer>
            </main>

            <ResponsePanel
              run={run}
              onAppend={appendAssistant}
              onRetry={() => void send()}
              onStop={stop}
            />
        </div>
        {settingsEverOpened && <EndpointPanel settingsOnly open={sharedSettingsOpen} present={sharedSettingsOpen || settingsPresent} onClose={closeSharedSettings} />}
      </div>

      {mode === 'studio' && isSingle && (
        <div className="ds-mobile-actions">
          <span className="ds-mobile-actions__status" aria-live="polite">
            {running ? '运行中' : run?.phase === 'done' ? '已完成' : run?.phase === 'error' ? '请求失败' : run?.phase === 'aborted' ? '已停止' : '就绪'}
            {run && <> · {Math.round(run.durationMs)} ms</>}
          </span>
          <button type="button" className="ds-mobile-actions__view" onClick={() => setMobilePane(mobilePane === 'edit' ? 'response' : 'edit')}>
            {mobilePane === 'edit' ? '查看响应' : '返回编辑'}
          </button>
          <button type="button" className={`ds-send ${running ? 'is-stop' : ''}`} onClick={running ? stop : () => void send()} disabled={!running && !canSend}>
            <Icon name={running ? 'stop' : 'play'} size={13} />{running ? '停止' : '发送请求'}
          </button>
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <StudioProvider>
      <Studio />
    </StudioProvider>
  );
}

const MemoSidebar = memo(Sidebar);
const MemoEndpointPanel = memo(EndpointPanel);
const MemoMessagesPanel = memo(MessagesPanel);
const MemoParamsPanel = memo(ParamsPanel);
