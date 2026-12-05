import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useStudio } from '../state/studio';
import type { Endpoint, FileRef, ProtocolId } from '../types';
import { joinUrl } from '../lib/utils';
import { useEnv } from '../lib/useEnv';
import { PROTOCOLS, getProtocol } from '../lib/protocols';
import { listFiles, uploadFile, type RemoteFile } from '../lib/files';
import { Icon } from './Icons';
import { Button, CopyButton, IconButton, Select, TextInput, toast } from './ui';

export interface ProviderTemplate {
  id: string;
  name: string;
  protocol: ProtocolId;
  baseUrl: string;
  path: string;
  models: string[];
}

export const PROVIDERS: ProviderTemplate[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    protocol: 'openai-chat',
    baseUrl: 'https://api.deepseek.com',
    path: '/chat/completions',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
  },
  {
    id: 'deepseek-responses',
    name: 'DeepSeek Responses',
    protocol: 'deepseek-responses',
    baseUrl: 'https://api.deepseek.com',
    path: '/responses',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
  },
  {
    id: 'deepseek-anthropic',
    name: 'DeepSeek Anthropic',
    protocol: 'anthropic-messages',
    baseUrl: 'https://api.deepseek.com/anthropic',
    path: '/v1/messages',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
  },
  {
    id: 'deepseek-beta',
    name: 'DeepSeek Beta',
    protocol: 'openai-chat',
    baseUrl: 'https://api.deepseek.com/beta',
    path: '/chat/completions',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
  },
  {
    id: 'deepseek-fim',
    name: 'DeepSeek FIM',
    protocol: 'openai-chat',
    baseUrl: 'https://api.deepseek.com/beta',
    path: '/completions',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
  },
  {
    id: 'minimax',
    name: 'MiniMax（国内）',
    protocol: 'minimax-chat',
    baseUrl: 'https://api.minimaxi.com',
    path: '/v1/text/chatcompletion_v2',
    models: ['MiniMax-M3.1-Flash', 'MiniMax-M3'],
  },
  {
    id: 'minimax-intl',
    name: 'MiniMax（国际）',
    protocol: 'minimax-chat',
    baseUrl: 'https://api.minimax.io',
    path: '/v1/text/chatcompletion_v2',
    models: ['MiniMax-M3.1-Flash', 'MiniMax-M3'],
  },
  {
    id: 'minimax-openai',
    name: 'MiniMax OpenAI 兼容',
    protocol: 'openai-chat',
    baseUrl: 'https://api.minimaxi.com/v1',
    path: '/chat/completions',
    models: ['MiniMax-M3.1-Flash', 'MiniMax-M3'],
  },
  {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'openai-chat',
    baseUrl: 'https://api.openai.com/v1',
    path: '/chat/completions',
    models: ['gpt-5', 'gpt-5-mini', 'gpt-4.1', 'gpt-4o', 'o3'],
  },
  {
    id: 'custom',
    name: '自定义 / 中转',
    protocol: 'openai-chat',
    baseUrl: '',
    path: '/chat/completions',
    models: [],
  },
];

function detectProvider(baseUrl: string, path: string): ProviderTemplate {
  if (baseUrl.includes('api.deepseek.com')) {
    if (baseUrl.includes('/beta')) {
      const isFim = /\/completions\/?$/.test(path) && !path.includes('/chat/');
      return isFim ? PROVIDERS[4] : PROVIDERS[3];
    }
    if (path.includes('/responses')) return PROVIDERS[1];
    if (baseUrl.includes('/anthropic')) return PROVIDERS[2];
    return PROVIDERS[0];
  }
  if (baseUrl.includes('api.minimax')) {
    if (path.includes('chatcompletion_v2')) {
      return baseUrl.includes('minimax.io') ? PROVIDERS[6] : PROVIDERS[5];
    }
    return PROVIDERS[7];
  }
  if (baseUrl.includes('api.openai.com')) return PROVIDERS[8];
  return PROVIDERS[9];
}

export function EndpointPanel({ settingsOnly = false, open = false, present = true, onOpen, onClose }: { settingsOnly?: boolean; open?: boolean; present?: boolean; onOpen?: () => void; onClose?: () => void } = {}) {
  const { state, dispatch } = useStudio();
  const endpoint = state.workspace.endpoint;
  const env = useEnv();
  const advancedOpen = settingsOnly && open;
  const panelRef = useRef<HTMLDivElement>(null);
  const close = () => {
    onClose?.();
  };
  useEffect(() => {
    if (!advancedOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    panel?.querySelector<HTMLButtonElement>('.ds-settings__close')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose?.();
      }
      if (event.key !== 'Tab' || !panel) return;
      const controls = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]',
        ),
      ).filter((element) => element.offsetParent !== null);
      if (!controls.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      previous?.focus();
    };
  }, [advancedOpen, onClose]);
  const [files, setFiles] = useState<RemoteFile[]>([]);
  const [filePurpose, setFilePurpose] = useState<FileRef['purpose']>('text_recognition');
  const [fileBusy, setFileBusy] = useState(false);
  const [fileError, setFileError] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const refreshFiles = async () => {
    setFileBusy(true);
    setFileError('');
    try {
      setFiles(await listFiles(endpoint));
    } catch (error) {
      setFileError(error instanceof Error ? error.message : String(error));
    } finally {
      setFileBusy(false);
    }
  };

  const handleUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setFileBusy(true);
    setFileError('');
    try {
      await uploadFile(endpoint, file, filePurpose);
      toast(`已上传 ${file.name}`, 'success');
      setFiles(await listFiles(endpoint));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setFileError(message);
      toast(message.split('\n')[0], 'error');
    } finally {
      setFileBusy(false);
    }
  };

  const provider = detectProvider(endpoint.baseUrl, endpoint.path);
  const providerOptions = PROVIDERS.map((item) => ({ value: item.id, label: item.name }));
  const keyState = endpoint.apiKey.trim()
    ? 'local'
    : env?.hasServerKey
      ? 'server'
      : 'missing';

  const patch = (value: Partial<Endpoint>) => dispatch({ type: 'endpoint', patch: value });

  const applyProvider = (id: string) => {
    const next = PROVIDERS.find((item) => item.id === id);
    if (!next) return;
    patch({
      protocol: next.protocol,
      baseUrl: next.baseUrl,
      path: next.path,
      model: next.id === 'custom' ? endpoint.model : next.models[0],
    });
  };

  const protocol = getProtocol(endpoint.protocol);

  return (
    <div
      className={`ds-endpoint ${settingsOnly ? 'ds-endpoint--dialog' : ''} ${advancedOpen ? 'is-open' : ''}`}
      inert={settingsOnly && !advancedOpen ? true : undefined}
      aria-hidden={settingsOnly && !advancedOpen ? true : undefined}
      onClick={settingsOnly ? (event) => { if (event.target === event.currentTarget) close(); } : undefined}
    >
      {(!settingsOnly || present) && <>
      {!settingsOnly && (
        <div className="ds-connection-summary">
          <div className="ds-connection-summary__identity">
            <strong>{provider.name}</strong>
            <span title={endpoint.model}>{endpoint.model || '未指定模型'}</span>
          </div>
          <div className="ds-connection-summary__meta">
            <span>Key：{keyState === 'local' ? '已配置' : keyState === 'server' ? '服务端' : '未配置'}</span>
            <span>Stream：{endpoint.stream ? '开' : '关'}</span>
          </div>
          <button type="button" className="ds-connection-summary__settings" onClick={onOpen}>
            <Icon name="settings" size={15} /> 设置
          </button>
        </div>
      )}
      <div
        ref={panelRef}
        className={`ds-endpoint__controls ${advancedOpen ? 'is-open' : ''}`}
        role={advancedOpen ? 'dialog' : undefined}
        aria-modal={advancedOpen ? true : undefined}
        aria-label={advancedOpen ? '连接设置' : undefined}
      >
        <div className="ds-settings__head">
          <strong>连接设置</strong>
          <button type="button" className="ds-settings__close" onClick={close} aria-label="关闭连接设置">完成</button>
        </div>
      <div className="ds-endpoint__row">
        <Select className="ds-provider" value={provider.id} options={providerOptions} onChange={applyProvider} />
        <label className="ds-inline">
          <span>base URL</span>
          <TextInput
            mono
            type="url"
            value={endpoint.baseUrl}
            onChange={(value) => patch({ baseUrl: value })}
            placeholder="https://api.deepseek.com"
            title={endpoint.baseUrl}
          />
        </label>
        <label className="ds-inline ds-inline--path">
          <span>path</span>
          <TextInput
            mono
            value={endpoint.path}
            onChange={(value) => patch({ path: value })}
            placeholder="/chat/completions"
            title={endpoint.path}
          />
        </label>
      </div>

      <div className="ds-endpoint__row">
        <label className="ds-inline ds-inline--model">
          <span>model</span>
          <input
            className="ds-input is-mono"
            value={endpoint.model}
            list={settingsOnly ? 'dss-settings-model-list' : 'dss-model-list'}
            spellCheck={false}
            autoCapitalize="none"
            autoCorrect="off"
            placeholder="deepseek-chat"
            onChange={(event) => patch({ model: event.target.value })}
          />
          <datalist id={settingsOnly ? 'dss-settings-model-list' : 'dss-model-list'}>
            {[...new Set(PROVIDERS.flatMap((item) => item.models))].map((model) => (
              <option key={model} value={model} />
            ))}
          </datalist>
        </label>

        <button
          type="button"
          className={`ds-switch ${endpoint.stream ? 'is-on' : ''}`}
          title="是否使用 SSE 流式响应（会写入 body.stream）"
          onClick={() => patch({ stream: !endpoint.stream })}
        >
          <span className="ds-switch__track">
            <span className="ds-switch__thumb" />
          </span>
          stream
        </button>

        {!settingsOnly && <><button
          type="button"
          className={`ds-chip ${advancedOpen ? 'is-active' : ''}`}
          onClick={onOpen}
        >
          <Icon name="settings" size={12} />
          连接设置
          {endpoint.headers.length > 0 && <span className="ds-chip__count">{endpoint.headers.length}</span>}
        </button>

        <span className="ds-spacer" />

        <button
          type="button"
          className={`ds-keychip is-${keyState}`}
          onClick={onOpen}
          title={
            keyState === 'local'
              ? '使用浏览器里保存的 key，点击修改'
              : keyState === 'server'
                ? '使用服务端 .env 里的 LLM_API_KEY，点击可覆盖'
                : '还没有可用的 key，点击配置'
          }
        >
          <Icon name="key" size={11} />
          {keyState === 'local' ? '本地 key' : keyState === 'server' ? '.env key' : '配置 key'}
        </button></>}
      </div>

      {settingsOnly && (
        <div className="ds-endpoint__advanced">
          <div className="ds-advanced__block">
            <div className="ds-advanced__title">
              协议
              <span className="ds-muted">决定请求体结构和响应解析方式</span>
            </div>
            <div className="ds-advanced__keyrow">
              <Select
                value={endpoint.protocol}
                options={PROTOCOLS.map((item) => ({ value: item.id, label: item.label }))}
                onChange={(value) => patch({ protocol: value as ProtocolId })}
              />
            </div>
            <div className="ds-advanced__url">
              <span>支持</span>
              <code>
                {[
                  protocol.capabilities.supportsTools && 'tools',
                  protocol.capabilities.supportsImages && 'vision',
                  protocol.capabilities.supportsJsonSchema && 'json_schema',
                  protocol.capabilities.supportsFiles && 'files',
                  `temperature ${protocol.capabilities.temperature.min}–${protocol.capabilities.temperature.max}`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </code>
            </div>
          </div>

          <div className="ds-advanced__block">
            <div className="ds-advanced__title">
              API Key
              <span className="ds-muted">
                {endpoint.apiKey
                  ? '保存在本机浏览器 localStorage，不会写入预设或导出'
                  : env?.proxyAvailable
                    ? '留空即使用服务端 .env 中的 LLM_API_KEY'
                    : '当前是静态部署（没有本地代理），必须填写 key'}
              </span>
            </div>
            <div className="ds-advanced__keyrow">
              <input
                className="ds-input is-mono"
                type="password"
                value={endpoint.apiKey}
                placeholder={
                  env?.proxyAvailable && env.hasServerKey ? '使用 .env key（可覆盖）' : 'sk-…'
                }
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                onChange={(event) => patch({ apiKey: event.target.value })}
              />
              {endpoint.apiKey && (
                <Button variant="ghost" onClick={() => patch({ apiKey: '' })}>
                  清除
                </Button>
              )}
            </div>
          </div>

          <div className="ds-advanced__block">
            <div className="ds-advanced__title">
              文件（Files API）
              <span className="ds-muted">上传后把 file_id 引用进 user 消息；需要本地 key</span>
            </div>
            <div className="ds-files">
              <div className="ds-files__row">
                <Select
                  value={filePurpose}
                  options={[
                    { value: 'text_recognition', label: 'text_recognition（只要文字）' },
                    { value: 'rich_layout_recognition', label: 'rich_layout_recognition（含图）' },
                    { value: 'user_data', label: 'user_data（图片/文本/表格）' },
                  ]}
                  onChange={(value) => setFilePurpose(value as FileRef['purpose'])}
                />
                <Button
                  variant="ghost"
                  icon="plus"
                  disabled={fileBusy || !endpoint.apiKey.trim()}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {fileBusy ? '处理中…' : '上传'}
                </Button>
                <Button
                  variant="ghost"
                  disabled={fileBusy || !endpoint.apiKey.trim()}
                  onClick={() => void refreshFiles()}
                >
                  刷新列表
                </Button>
                <input ref={fileInputRef} type="file" hidden onChange={handleUpload} />
              </div>
              {fileError && <div className="ds-inlinewarn">{fileError}</div>}
              {files.length > 0 ? (
                <div className="ds-files__list">
                  {files.map((file) => (
                    <div className="ds-files__item" key={file.id}>
                      <span className="ds-files__name" title={file.filename ?? file.id}>
                        {file.filename ?? file.id}
                      </span>
                      <code className="ds-files__id">{file.id}</code>
                      <CopyButton text={file.id} label="复制 file_id" />
                    </div>
                  ))}
                </div>
              ) : (
                <div className="ds-muted">
                  填好 key 后点「刷新列表」，或直接上传；上传的文件会出现在这里。
                </div>
              )}
            </div>
          </div>

          <div className="ds-advanced__block">
            <div className="ds-advanced__title">
              自定义 headers
              <span className="ds-muted">同名时覆盖自动生成的 authorization</span>
            </div>
            <div className="ds-headers">
              {endpoint.headers.map((row) => (
                <div className="ds-header-row" key={row.id}>
                  <button
                    type="button"
                    className={`ds-check ${row.enabled ? 'is-on' : ''}`}
                    title={row.enabled ? '停用' : '启用'}
                    onClick={() =>
                      dispatch({
                        type: 'header/update',
                        id: row.id,
                        patch: { enabled: !row.enabled },
                      })
                    }
                  >
                    <Icon name="check" size={10} />
                  </button>
                  <input
                    className="ds-input is-mono"
                    value={row.name}
                    placeholder="header-name"
                    spellCheck={false}
                    onChange={(event) =>
                      dispatch({ type: 'header/update', id: row.id, patch: { name: event.target.value } })
                    }
                  />
                  <input
                    className="ds-input is-mono"
                    value={row.value}
                    placeholder="value"
                    spellCheck={false}
                    onChange={(event) =>
                      dispatch({ type: 'header/update', id: row.id, patch: { value: event.target.value } })
                    }
                  />
                  <IconButton
                    icon="x"
                    label="删除"
                    size={12}
                    onClick={() => dispatch({ type: 'header/remove', id: row.id })}
                  />
                </div>
              ))}
              <Button variant="ghost" icon="plus" onClick={() => dispatch({ type: 'header/add' })}>
                添加 header
              </Button>
            </div>
          </div>

          <div className="ds-advanced__url">
            <span>最终 URL</span>
            <code>{joinUrl(endpoint.baseUrl, endpoint.path) || '—'}</code>
          </div>

          <div className="ds-advanced__url">
            <span>传输</span>
            <code>
              {env
                ? env.proxyAvailable
                  ? '本地代理 /api/proxy（可绕过 CORS）'
                  : '浏览器直连（静态部署；需要端点允许跨域）'
                : '检测中…'}
            </code>
          </div>
        </div>
      )}
      </div>
      </>}
    </div>
  );
}
