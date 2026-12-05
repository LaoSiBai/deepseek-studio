import { memo, useCallback, useEffect, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useStudio } from '../state/studio';
import type { Message, Role } from '../types';
import { estimateTokens, parseJson } from '../lib/utils';
import { messageToWire } from '../lib/params';
import { readImageFile } from '../lib/images';
import { Icon } from './Icons';
import { IconButton, Select, TextArea, TextInput, toast } from './ui';

const ROLES: Role[] = ['system', 'developer', 'user', 'assistant', 'tool'];

const ROLE_OPTIONS = ROLES.map((role) => ({ value: role, label: role }));

interface TouchDrag {
  pointerId: number;
  id: string;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
  targetId: string | null;
  frame: number | null;
  card: HTMLElement | null;
}

function messageChars(message: Message): number {
  return (message.content?.length ?? 0) + (message.reasoning_content?.length ?? 0);
}

const tokenEstimateCache = new WeakMap<Message, number>();

/** Estimate text only. Image payloads have provider-specific token costs. */
function messageTextTokens(message: Message): number {
  const cached = tokenEstimateCache.get(message);
  if (cached !== undefined) return cached;
  const wire = messageToWire({ ...message, images: undefined });
  const text = JSON.stringify(wire, function (key, value: unknown) {
    if (typeof value === 'string') {
      if ((key === 'url' || key === 'image_url') && value.startsWith('data:image/')) return '[图片]';
      if (key === 'data' && this?.type === 'base64') return '[图片]';
    }
    return value;
  });
  const estimate = estimateTokens(text);
  tokenEstimateCache.set(message, estimate);
  return estimate;
}

export function MessagesPanel() {
  const { state, dispatch } = useStudio();
  const messages = state.workspace.messages;
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const touchDrag = useRef<TouchDrag | null>(null);

  useEffect(() => () => {
    if (touchDrag.current?.frame != null) cancelAnimationFrame(touchDrag.current.frame);
    touchDrag.current?.card?.setAttribute('draggable', 'true');
    touchDrag.current = null;
  }, []);

  // Native HTML drag-and-drop does not work reliably with touch. Capture only
  // the dedicated handle, leaving ordinary scrolling and text editing intact.
  const updateTouchTarget = useCallback(() => {
    const drag = touchDrag.current;
    const list = listRef.current;
    const pane = list?.closest<HTMLElement>('.ds-work__pane');
    if (!drag?.active || !list || !pane) return;
    const bounds = pane.getBoundingClientRect();
    const inside = drag.x >= bounds.left - 24 && drag.x <= bounds.right + 24 &&
      drag.y >= bounds.top - 24 && drag.y <= bounds.bottom + 24;
    const y = Math.max(bounds.top + 1, Math.min(bounds.bottom - 1, drag.y));
    let target: string | null = null;
    if (inside) {
      let nearest = Infinity;
      for (const card of list.querySelectorAll<HTMLElement>('.ds-msg[data-message-id]')) {
        const rect = card.getBoundingClientRect();
        const distance = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
        if (distance < nearest) {
          nearest = distance;
          target = card.dataset.messageId ?? null;
        }
      }
    }
    const next = target === drag.id ? null : target;
    if (drag.targetId !== next) {
      drag.targetId = next;
      setOverId(next);
    }

    const edge = Math.min(64, bounds.height / 4);
    let velocity = 0;
    if (inside && y < bounds.top + edge) velocity = -Math.ceil(16 * (bounds.top + edge - y) / edge);
    if (inside && y > bounds.bottom - edge) velocity = Math.ceil(16 * (y - (bounds.bottom - edge)) / edge);
    const canScroll = velocity < 0 ? pane.scrollTop > 0 :
      velocity > 0 && pane.scrollTop + pane.clientHeight < pane.scrollHeight - 1;
    if (canScroll && drag.frame === null) {
      drag.frame = requestAnimationFrame(() => {
        if (touchDrag.current !== drag) return;
        drag.frame = null;
        pane.scrollTop += velocity;
        updateTouchTarget();
      });
    } else if (!canScroll && drag.frame !== null) {
      cancelAnimationFrame(drag.frame);
      drag.frame = null;
    }
  }, []);

  const touchStart = useCallback((id: string, event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'mouse' || !event.isPrimary || event.button !== 0 || touchDrag.current) return;
    // Touch and pen pointers have implicit capture on their original target.
    const card = event.currentTarget.closest<HTMLElement>('.ds-msg');
    // Prevent a mobile browser's native HTML drag from taking over a long press.
    card?.setAttribute('draggable', 'false');
    touchDrag.current = {
      pointerId: event.pointerId, id, startX: event.clientX, startY: event.clientY,
      x: event.clientX, y: event.clientY, active: false, targetId: null, frame: null, card,
    };
  }, []);
  const touchMove = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = touchDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (!drag.active && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) >= 6) {
      drag.active = true;
      event.currentTarget.dataset.dragMoved = 'true';
      setDragId(drag.id);
    }
    if (drag.active) updateTouchTarget();
  }, [updateTouchTarget]);
  const touchEnd = useCallback((event: ReactPointerEvent<HTMLButtonElement>, cancel = false) => {
    const drag = touchDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return false;
    if (!cancel && drag.active) {
      drag.x = event.clientX;
      drag.y = event.clientY;
      updateTouchTarget();
    }
    if (drag.frame !== null) cancelAnimationFrame(drag.frame);
    touchDrag.current = null;
    drag.card?.setAttribute('draggable', 'true');
    if (!cancel && drag.active && drag.targetId) {
      dispatch({ type: 'message/reorder', fromId: drag.id, toId: drag.targetId });
    }
    setDragId(null);
    setOverId(null);
    return !cancel && !drag.active;
  }, [dispatch, updateTouchTarget]);

  const startDrag = useCallback((id: string) => {
    if (touchDrag.current) return false;
    setDragId(id);
    return true;
  }, []);
  const endDrag = useCallback(() => { if (!touchDrag.current) { setDragId(null); setOverId(null); } }, []);
  const dragOver = useCallback((id: string) => {
    if (dragId && dragId !== id) setOverId(id);
  }, [dragId]);
  const drop = useCallback((id: string) => {
    if (dragId && dragId !== id) dispatch({ type: 'message/reorder', fromId: dragId, toId: id });
    setDragId(null);
    setOverId(null);
  }, [dispatch, dragId]);

  const totalChars = messages.reduce((sum, message) => sum + messageChars(message), 0);
  const imageCount = messages.reduce((sum, message) => sum + (message.images?.length ?? 0), 0);
  const tokens = messages.reduce((sum, message) => sum + messageTextTokens(message), 0);

  return (
    <div className="ds-messages">
      <div className="ds-messages__meta">
        <span>
          <b>{messages.length}</b> 条消息
        </span>
        <span className="ds-dot-sep" />
        <span>{totalChars.toLocaleString('en-US')} 字符</span>
        <span className="ds-dot-sep" />
        <span>文本约 {tokens.toLocaleString('en-US')} tokens</span>
        {imageCount > 0 && (
          <>
            <span className="ds-dot-sep" />
            <span>{imageCount} 张图片（用量另计）</span>
          </>
        )}
        <span className="ds-messages__reorder-hint">按住左侧手柄排序</span>
        <span className="ds-muted">估算，仅供参考</span>
      </div>

      <div className="ds-messages__list" ref={listRef}>
        {messages.map((message, index) => (
          <MessageCard
            key={message.id}
            message={message}
            index={index}
            total={messages.length}
            dispatch={dispatch}
            dragging={dragId === message.id}
            dropTarget={overId === message.id && dragId !== message.id}
            onDragStart={startDrag}
            onDragEnd={endDrag}
            onDragOver={dragOver}
            onDrop={drop}
            onTouchStart={touchStart}
            onTouchMove={touchMove}
            onTouchEnd={touchEnd}
            dropPosition={overId === message.id && dragId ? (messages.findIndex((item) => item.id === dragId) < index ? 'after' : 'before') : undefined}
          />
        ))}
      </div>

      <details className="ds-msg-add">
        <summary><Icon name="plus" size={14} /> 添加消息</summary>
        <div className="ds-msg-add__roles">
          {ROLES.map((role) => <button key={role} type="button" className={`ds-addbtn role-${role}`} onClick={(event) => { dispatch({ type: 'message/add', role }); event.currentTarget.closest('details')?.removeAttribute('open'); }}>{role}</button>)}
        </div>
      </details>

      <p className="ds-hint-block">
        提示：按住消息前的手柄拖动排序，也可在更多操作中上移或下移。消息会按顺序进入 <code>messages</code> 数组；assistant 消息可以随意改写（包括 reasoning_content），用来构造任意的多轮上下文。
      </p>
    </div>
  );
}

interface CardProps {
  message: Message;
  index: number;
  total: number;
  dispatch: ReturnType<typeof useStudio>['dispatch'];
  dragging: boolean;
  dropTarget: boolean;
  onDragStart: (id: string) => boolean;
  onDragEnd: () => void;
  onDragOver: (id: string) => void;
  onDrop: (id: string) => void;
  onTouchStart: (id: string, event: ReactPointerEvent<HTMLButtonElement>) => void;
  onTouchMove: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onTouchEnd: (event: ReactPointerEvent<HTMLButtonElement>, cancel?: boolean) => boolean;
  dropPosition?: 'before' | 'after';
}

const MessageCard = memo(function MessageCard({ message, index, total, dispatch, dragging, dropTarget, onDragStart, onDragEnd, onDragOver, onDrop, onTouchStart, onTouchMove, onTouchEnd, dropPosition }: CardProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDetailsElement>(null);
  const update = (patch: Partial<Message>) => {
    dispatch({ type: 'message/update', id: message.id, patch });
  };

  const addImages = async (files: File[]) => {
    const next = [...(message.images ?? [])];
    const before = next.length;
    for (const file of files) {
      try {
        next.push(await readImageFile(file));
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error), 'error');
      }
    }
    if (next.length > before) update({ images: next });
  };

  const handlePaste = (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData.files).filter((file) =>
      file.type.startsWith('image/'),
    );
    if (files.length === 0) return;
    event.preventDefault();
    void addImages(files);
  };

  const rawParsed = parseJson(message.rawJson ?? '');
  const rawInvalid = Boolean(message.raw) && !rawParsed.ok;

  const toggleRaw = () => {
    if (message.raw) {
      const parsed = parseJson<Record<string, unknown>>(message.rawJson ?? '');
      if (!parsed.ok) {
        toast(`JSON 无效：${parsed.error}`, 'error');
        return;
      }
      const object = parsed.value;
      const supported = ['role', 'content', 'name', 'tool_call_id', 'reasoning_content', 'tool_calls', 'prefix'];
      const originalContent = messageToWire({ ...message, raw: false }).content;
      const complexContentChanged = typeof object.content !== 'string' &&
        JSON.stringify(object.content) !== JSON.stringify(originalContent);
      const unsupportedFields = Object.keys(object).some((key) => !supported.includes(key));
      const unsupportedRole = typeof object.role === 'string' && !ROLES.includes(object.role as Role);
      const unsupportedTypes =
        (object.role !== undefined && typeof object.role !== 'string') ||
        (object.name !== undefined && typeof object.name !== 'string') ||
        (object.tool_call_id !== undefined && typeof object.tool_call_id !== 'string') ||
        (object.reasoning_content !== undefined && typeof object.reasoning_content !== 'string') ||
        (object.tool_calls !== undefined && !Array.isArray(object.tool_calls)) ||
        (object.prefix !== undefined && typeof object.prefix !== 'boolean');
      if ((complexContentChanged || unsupportedFields || unsupportedRole || unsupportedTypes) &&
          !window.confirm('普通编辑不能完整表示这条 JSON，切换后部分字段或内容可能丢失。确定继续？')) return;
      update({
        raw: false,
        role: typeof object.role === 'string' ? (object.role as Role) : message.role,
        content: typeof object.content === 'string' ? object.content : message.content,
        name: typeof object.name === 'string' ? object.name : undefined,
        tool_call_id: typeof object.tool_call_id === 'string' ? object.tool_call_id : undefined,
        reasoning_content:
          typeof object.reasoning_content === 'string' ? object.reasoning_content : undefined,
        tool_calls: Array.isArray(object.tool_calls) ? (object.tool_calls as Message['tool_calls']) : undefined,
        prefix: typeof object.prefix === 'boolean' ? object.prefix : undefined,
      });
    } else {
      update({ raw: true, rawJson: JSON.stringify(messageToWire(message), null, 2) });
    }
  };

  return (
    <article
      className={`ds-msg role-${message.role} ${dragging ? 'is-dragging' : ''} ${dropTarget ? `is-drop is-drop-${dropPosition}` : ''}`}
      data-message-id={message.id}
      draggable
      onDragStart={(event) => {
        if (!onDragStart(message.id)) { event.preventDefault(); return; }
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', message.id);
      }}
      onDragEnd={onDragEnd}
      onDragOver={(event) => {
        event.preventDefault();
        onDragOver(message.id);
      }}
      onDrop={(event) => {
        event.preventDefault();
        onDrop(message.id);
      }}
    >
      <div className="ds-msg__rail" aria-hidden="true" />
      <div className="ds-msg__inner">
        <header className="ds-msg__head">
          <button
            type="button"
            className="ds-msg__grip"
            aria-label={`消息 ${index + 1} 排序：按住拖动或点击选择移动操作`}
            aria-keyshortcuts="ArrowUp ArrowDown"
            title="按住拖动排序；也可以点击打开移动操作"
            onPointerDown={(event) => { delete event.currentTarget.dataset.dragMoved; delete event.currentTarget.dataset.touchHandled; onTouchStart(message.id, event); }}
            onPointerMove={onTouchMove}
            onPointerUp={(event) => {
              const tapped = onTouchEnd(event);
              if (event.pointerType !== 'mouse') event.currentTarget.dataset.touchHandled = 'true';
              if (tapped && menuRef.current && getComputedStyle(menuRef.current).display !== 'none') menuRef.current.open = !menuRef.current.open;
            }}
            onPointerCancel={(event) => onTouchEnd(event, true)}
            onLostPointerCapture={(event) => onTouchEnd(event, true)}
            onClick={(event) => {
              if (event.detail !== 0 && (event.currentTarget.dataset.dragMoved || event.currentTarget.dataset.touchHandled)) {
                delete event.currentTarget.dataset.dragMoved;
                delete event.currentTarget.dataset.touchHandled;
                return;
              }
              delete event.currentTarget.dataset.dragMoved;
              delete event.currentTarget.dataset.touchHandled;
              if (menuRef.current && getComputedStyle(menuRef.current).display !== 'none') menuRef.current.open = !menuRef.current.open;
              else toast('使用箭头键移动，或按住拖动排序');
            }}
            onKeyDown={(event) => {
              const direction = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
              if (direction) { event.preventDefault(); dispatch({ type: 'message/move', id: message.id, direction }); }
            }}
          >
            <Icon name="grip" size={14} />
          </button>
          <Select
            className="ds-role-select"
            value={message.role}
            options={ROLE_OPTIONS}
            onChange={(role) => update({ role: role as Role })}
          />
          <span className="ds-msg__index">#{index + 1}</span>
          {message.raw && <span className="ds-msg__flag">JSON</span>}
          {rawInvalid && (
            <span className="ds-msg__flag is-error" title={rawParsed.ok ? '' : rawParsed.error}>
              无效
            </span>
          )}
          <span className="ds-spacer" />
          <span className="ds-msg__chars">{messageChars(message)} 字符</span>
          <div className="ds-msg__desktop-actions">
          <IconButton
            icon="arrowUp"
            label="上移"
            size={12}
            disabled={index === 0}
            onClick={() => dispatch({ type: 'message/move', id: message.id, direction: -1 })}
          />
          <IconButton
            icon="arrowDown"
            label="下移"
            size={12}
            disabled={index === total - 1}
            onClick={() => dispatch({ type: 'message/move', id: message.id, direction: 1 })}
          />
          <IconButton
            icon="copy"
            label="复制这条消息"
            size={12}
            onClick={() => dispatch({ type: 'message/duplicate', id: message.id })}
          />
          <IconButton
            icon="code"
            label={message.raw ? '切回普通编辑' : '以完整 JSON 编辑'}
            size={12}
            active={message.raw}
            onClick={toggleRaw}
          />
          <IconButton
            icon="trash"
            label="删除这条消息"
            size={12}
            tone="danger"
            onClick={() => dispatch({ type: 'message/remove', id: message.id })}
          />
          </div>
          <details ref={menuRef} className="ds-action-menu ds-msg__menu">
            <summary aria-label={`消息 ${index + 1} 更多操作`} title="更多操作"><Icon name="more" size={16} /></summary>
            <div className="ds-action-menu__items" onClick={(event) => { if ((event.target as HTMLElement).closest('button')) event.currentTarget.closest('details')?.removeAttribute('open'); }}>
              <button type="button" disabled={index === 0} onClick={() => dispatch({ type: 'message/move', id: message.id, direction: -1 })}>上移</button>
              <button type="button" disabled={index === total - 1} onClick={() => dispatch({ type: 'message/move', id: message.id, direction: 1 })}>下移</button>
              <button type="button" onClick={() => dispatch({ type: 'message/duplicate', id: message.id })}>复制这条消息</button>
              <button type="button" onClick={toggleRaw}>{message.raw ? '切回普通编辑' : '以完整 JSON 编辑'}</button>
              <button type="button" onClick={() => dispatch({ type: 'message/remove', id: message.id })}>删除这条消息</button>
            </div>
          </details>
        </header>

        {message.raw ? (
          <TextArea
            value={message.rawJson ?? ''}
            onChange={(value) => update({ rawJson: value })}
            mono
            rows={6}
            invalid={rawInvalid}
            placeholder={'{\n  "role": "user",\n  "content": "..." \n}'}
          />
        ) : (
          <TextArea
            value={message.content}
            onChange={(value) => update({ content: value })}
            autoGrow
            rows={2}
            onPaste={message.role === 'user' ? handlePaste : undefined}
            placeholder={
              message.role === 'assistant'
                ? 'assistant 内容，可任意改写后再发给服务器'
                : message.role === 'tool'
                  ? '工具执行结果'
                  : '输入消息内容'
            }
          />
        )}

        {message.role === 'user' && !message.raw && (
          <div className="ds-attach">
            {message.images?.some((image) => !image.url) && (
              <div className="ds-inlinewarn" role="alert">
                图片未随工作区保存，请移除未恢复的图片并重新添加后再发送。
              </div>
            )}
            {Boolean(message.images?.length) && (
              <div className="ds-images">
                {message.images?.map((image) => (
                  <div className="ds-image" key={image.id}>
                    {image.url ? (
                      <img src={image.url} alt={image.name} title={image.name} />
                    ) : (
                      <span className="ds-image__missing" title="图片数据不会持久化，请重新添加">
                        未保存
                      </span>
                    )}
                    <button
                      type="button"
                      className="ds-image__remove"
                      title="移除图片"
                      onClick={() =>
                        update({ images: message.images?.filter((item) => item.id !== image.id) })
                      }
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="ds-attach__bar">
              <button type="button" className="ds-textbtn" onClick={() => fileRef.current?.click()}>
                <Icon name="image" size={11} /> 添加图片
              </button>
              <span className="ds-muted">
                JPEG / PNG / GIF / WebP，也可直接粘贴；图片数据不随工作区持久化
              </span>
              <input
                ref={fileRef}
                type="file"
                accept="image/jpeg,image/png,image/gif,image/webp"
                multiple
                hidden
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? []);
                  if (files.length > 0) void addImages(files);
                  event.target.value = '';
                }}
              />
            </div>
          </div>
        )}

        {message.role === 'assistant' && !message.raw && (
          <details className="ds-sub" open={Boolean(message.reasoning_content)}>
            <summary>
              reasoning_content
              {message.reasoning_content ? (
                <span className="ds-muted"> · {message.reasoning_content.length} 字符</span>
              ) : (
                <span className="ds-muted"> · 空</span>
              )}
            </summary>
            <TextArea
              value={message.reasoning_content ?? ''}
              onChange={(value) => update({ reasoning_content: value || undefined })}
              mono
              rows={3}
              placeholder="DeepSeek reasoner 的思考内容；部分端点回传历史时会校验该字段"
            />
          </details>
        )}

        {Boolean(message.tool_calls?.length) && !message.raw && (
          <details className="ds-sub">
            <summary>tool_calls · {message.tool_calls?.length}</summary>
            <pre className="ds-json ds-json--tight">{JSON.stringify(message.tool_calls, null, 2)}</pre>
          </details>
        )}

        {(message.role === 'user' || message.role === 'assistant' || message.role === 'tool' || Boolean(message.name) || Boolean(message.tool_call_id)) && !message.raw && (
          <details className="ds-sub" open={message.role === 'tool'}>
            <summary>附加字段</summary>
            {message.role === 'assistant' && (
              <label className="ds-sub__check">
                <input
                  type="checkbox"
                  checked={Boolean(message.prefix)}
                  onChange={(event) => update({ prefix: event.target.checked || undefined })}
                />
                <span>
                  <code>prefix</code> · 前缀续写（Chat Prefix Completion，需 Beta 端点；只有最后一条
                  assistant 生效）
                </span>
              </label>
            )}
            <div className="ds-sub__grid">
              {message.role === 'user' && (
                <label className="ds-sub__field ds-sub__field--wide">
                  <span>文件 file_id（每行一个，DeepSeek Files API）</span>
                  <textarea
                    className="ds-input is-mono"
                    rows={2}
                    value={(message.files ?? []).map((file) => file.fileId).join('\n')}
                    placeholder="file-api-..."
                    spellCheck={false}
                    onChange={(event) => {
                      const files = event.target.value
                        .split(/\r?\n/)
                        .map((line) => line.trim())
                        .filter(Boolean)
                        .map((fileId, index) => ({
                          id: `${fileId}-${index}`,
                          fileId,
                          name: fileId,
                          purpose: 'text_recognition' as const,
                        }));
                      update({ files: files.length > 0 ? files : undefined });
                    }}
                  />
                </label>
              )}
              <label className="ds-sub__field">
                <span>name</span>
                <TextInput
                  value={message.name ?? ''}
                  onChange={(value) => update({ name: value || undefined })}
                  placeholder="可选"
                  mono
                />
              </label>
              <label className="ds-sub__field">
                <span>tool_call_id</span>
                <TextInput
                  value={message.tool_call_id ?? ''}
                  onChange={(value) => update({ tool_call_id: value || undefined })}
                  placeholder="tool 消息必填"
                  mono
                />
              </label>
            </div>
          </details>
        )}
      </div>
    </article>
  );
});
