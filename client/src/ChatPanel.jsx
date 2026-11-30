import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Avatar, displayName, Icon } from './components.jsx';
import { dateText, fromPath, sendEvent, timeText } from './api.js';

const byId = (a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1;
const version = (message) => message.deletedAt || message.editedAt || message.createdAt;
const nearBottom = (node) => node.scrollHeight - node.scrollTop - node.clientHeight < 100;

function mergeMessages(current, incoming) {
  const messages = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) {
    const old = messages.get(message.id);
    if (!old || version(message) >= version(old)) messages.set(message.id, message);
  }
  return [...messages.values()].sort(byId);
}

export function ChatPanel({ room, user, members, socket, ready, api, pending, updatePending, onRooms, onMembers, onSettings }) {
  const path = fromPath(room.id) + '/messages';
  const [messages, setMessages] = useState([]);
  const [typing, setTyping] = useState([]);
  const [loading, setLoading] = useState(true);
  const [older, setOlder] = useState(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [newMessages, setNewMessages] = useState(false);
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(null);
  const [remove, setRemove] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const state = useRef({ messages: [], loaded: false });
  const scroll = useRef(null);
  const composer = useRef(null);
  const scrollIntent = useRef('end');
  const typingClock = useRef({ last: 0, timer: null, active: false });
  const pendingSend = useRef(false);
  const sending = pending.some(({ status }) => status === 'SENDING');
  const readyRef = useRef(ready);
  readyRef.current = ready;

  function store(items, kind = 'new') {
    const node = scroll.current;
    const atBottom = node && nearBottom(node);
    const previous = state.current.messages;
    if (kind === 'new' && state.current.loaded && items.some(({ id }) => !previous.some((message) => message.id === id))) {
      if (atBottom) scrollIntent.current = 'end';
      else setNewMessages(true);
    }
    state.current.messages = mergeMessages(previous, items);
    setMessages(state.current.messages);
    const received = new Set(items.filter((item) => item.senderId === user.id).map((item) => item.clientId));
    if (received.size) updatePending(room.id, (current) => current.filter((item) => !received.has(item.clientId)));
  }

  useEffect(() => {
    const events = [];
    let initialized = false;
    let disposed = false;
    let generation = 0;
    const stop = new AbortController();

    const ingest = (kind, item) => {
      if (item.roomId !== room.id) return;
      if (!initialized) {
        events.push([kind, item]);
        return;
      }
      if (kind === 'new') store([item]);
      else {
        const existing = state.current.messages.find((message) => message.id === (item.id || item.messageId));
        if (existing) store([kind === 'delete' ? { ...existing, content: null, deletedAt: item.deletedAt } : item], 'update');
      }
    };
    const added = (item) => ingest('new', item);
    const updated = (item) => ingest('edit', item);
    const deleted = (item) => ingest('delete', item);
    const typists = ({ roomId, users }) => {
      if (roomId === room.id) setTyping(users.filter((item) => item.id !== user.id));
    };
    const disconnected = () => { generation++; setTyping([]); };
    const sync = async () => {
      const round = ++generation;
      try {
        const current = state.current.messages;
        if (!state.current.loaded || !current.length) {
          const page = await api(path, { signal: stop.signal });
          if (disposed || round !== generation) return;
          if (!state.current.loaded || !state.current.messages.length) {
            scrollIntent.current = 'end';
            store(page.items, 'history');
            setOlder(page.nextCursor);
          }
        } else {
          // Re-read the visible window so edits and soft deletes also survive disconnects.
          let cursor = current[0].id;
          const first = await api(path + '?from=' + cursor + '&limit=50', { signal: stop.signal });
          if (disposed || round !== generation) return;
          store(first.items, 'sync');
          cursor = first.nextCursor;
          while (cursor) {
            const page = await api(path + '?after=' + cursor + '&limit=50', { signal: stop.signal });
            if (disposed || round !== generation) return;
            store(page.items, 'sync');
            cursor = page.nextCursor;
          }
          if (scroll.current && nearBottom(scroll.current)) scrollIntent.current = 'end';
          else if (state.current.messages.at(-1)?.id !== current.at(-1)?.id) setNewMessages(true);
        }
        initialized = true;
        for (const [kind, item] of events.splice(0)) ingest(kind, item);
        state.current.loaded = true;
        setLoading(false);
      } catch (error) {
        if (!disposed && round === generation) {
          setError(error.message);
          setLoading(false);
        }
      }
    };
    socket.on('message:new', added);
    socket.on('message:updated', updated);
    socket.on('message:deleted', deleted);
    socket.on('typing:update', typists);
    socket.on('session:ready', sync);
    socket.on('disconnect', disconnected);
    void sync();
    return () => {
      disposed = true;
      stop.abort();
      socket.off('message:new', added);
      socket.off('message:updated', updated);
      socket.off('message:deleted', deleted);
      socket.off('typing:update', typists);
      socket.off('session:ready', sync);
      socket.off('disconnect', disconnected);
    };
  }, [api, path, reload, room.id, socket, updatePending, user.id]);

  useLayoutEffect(() => {
    const node = scroll.current;
    const intent = scrollIntent.current;
    if (intent === 'end') node.scrollTop = node.scrollHeight;
    else if (intent) node.scrollTop = node.scrollHeight - intent.height + intent.top;
    scrollIntent.current = null;
  }, [messages, pending, loading]);

  async function more() {
    if (!older || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await api(path + '?before=' + older);
      if (!scroll.current) return;
      scrollIntent.current = { height: scroll.current.scrollHeight, top: scroll.current.scrollTop };
      store(page.items, 'history');
      setOlder(page.nextCursor);
    } catch (error) {
      setError(error.message);
    } finally {
      setLoadingOlder(false);
    }
  }

  function stopTyping() {
    const clock = typingClock.current;
    clearTimeout(clock.timer);
    if (clock.active && socket.connected) socket.volatile.emit('typing:stop', { roomId: room.id });
    clock.active = false;
  }

  useEffect(() => () => {
    clearTimeout(typingClock.current.timer);
    if (typingClock.current.active && socket.connected) socket.volatile.emit('typing:stop', { roomId: room.id });
  }, [room.id, socket]);

  function changeDraft(value) {
    setDraft(value);
    if (!value.trim()) return stopTyping();
    if (!readyRef.current || editing) return;
    const clock = typingClock.current;
    const now = Date.now();
    if (now - clock.last >= 2000) {
      socket.volatile.emit('typing:start', { roomId: room.id });
      clock.last = now;
      clock.active = true;
    }
    clearTimeout(clock.timer);
    clock.timer = setTimeout(stopTyping, 3000);
  }

  async function transmit(item) {
    if (pendingSend.current || sending) return;
    pendingSend.current = true;
    setBusy(true);
    updatePending(room.id, (current) => [...current.filter(({ clientId }) => clientId !== item.clientId), { ...item, status: 'SENDING' }]);
    try {
      const message = await sendEvent(socket, 'message:send', { roomId: room.id, content: item.content, clientId: item.clientId });
      store([message]);
    } catch (error) {
      updatePending(room.id, (current) => current.map((row) => row.clientId === item.clientId ? { ...row, status: 'FAILED', error: error.message } : row));
    } finally {
      pendingSend.current = false;
      setBusy(false);
    }
  }

  async function submit(event) {
    event?.preventDefault();
    const content = draft.trim();
    if (!content || pendingSend.current || busy || sending) return;
    stopTyping();
    if (!editing) {
      setDraft('');
      scrollIntent.current = 'end';
      setNewMessages(false);
      await transmit({ clientId: crypto.randomUUID(), content, createdAt: new Date().toISOString() });
      return;
    }
    setBusy(true);
    setError('');
    try {
      const message = await sendEvent(socket, 'message:edit', { messageId: editing.id, content });
      store([message], 'update');
      setEditing(null);
      setDraft('');
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function deleteMessage() {
    setBusy(true);
    setError('');
    try {
      const result = await sendEvent(socket, 'message:delete', { messageId: remove.id });
      store([{ ...remove, deletedAt: result.deletedAt, content: null }], 'update');
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
      setRemove(null);
    }
  }

  const rows = [...messages, ...pending];
  const membersById = new Map(members.map((member) => [member.id, member]));
  return <main className="chat-pane">
    <header className="chat-header">
      <button className="icon-button mobile-only" aria-label="Sohbetler" onClick={onRooms}><Icon name="menu" /></button>
      <span className="channel-icon"><Icon name={room.kind === 'DM' ? 'chat' : room.kind === 'PRIVATE' ? 'lock' : 'hash'} /></span>
      <div className="chat-title"><h1>{room.title}</h1><p>{room.description || (room.kind === 'DM' ? 'Bire bir sohbet' : room.kind === 'PRIVATE' ? 'Özel oda' : 'Açık oda')}</p></div>
      <button className="icon-button mobile-only" aria-label="Üyeler" onClick={onMembers}><Icon name="people" /></button>
      {room.kind !== 'DM' && <button className="icon-button" aria-label="Oda ayarları" onClick={onSettings}><Icon name="settings" /></button>}
    </header>
    <section className="timeline" aria-label="Mesaj geçmişi" ref={scroll} onScroll={() => {
      if (nearBottom(scroll.current)) setNewMessages(false);
      if (scroll.current.scrollTop < 50 && scroll.current.scrollHeight > scroll.current.clientHeight) void more();
    }}>
      {older && <button className="history-button" onClick={more} disabled={loadingOlder}>{loadingOlder ? 'Yükleniyor…' : 'Daha eski mesajları yükle'}</button>}
      {loading && <p className="timeline-note">Mesajlar yükleniyor…</p>}
      {!loading && !rows.length && <div className="conversation-empty"><span className="channel-icon"><Icon name="chat" size={24} /></span><h2>Sohbetin başlangıcı</h2><p>İlk mesajı sen gönder.</p></div>}
      {rows.map((item, i) => {
        const day = dateText(item.createdAt);
        const mine = !item.id || item.senderId === user.id;
        const author = mine ? user : membersById.get(item.senderId) ?? item.sender;
        return <div key={item.id || item.clientId}>
          {(i === 0 || dateText(rows[i - 1].createdAt) !== day) && <div className="date-rule"><span>{day}</span></div>}
          {item.type === 'SYSTEM' ? <p className="system-message">{item.content}</p> : <div className={`message-line ${mine ? 'mine' : ''}`}>
            {!mine && <Avatar user={author} size="small" />}
            <div className="message-body">
              <div className="message-meta"><strong>{displayName(author)}</strong><time dateTime={item.createdAt}>{timeText(item.createdAt)}</time>
              {item.editedAt && !item.deletedAt && <span>düzenlendi</span>}</div>
              <p className={`bubble ${item.deletedAt ? 'deleted' : ''}`}>{item.deletedAt ? 'Mesaj silindi.' : item.content}</p>
              {item.status === 'SENDING' && <small className="delivery">Gönderiliyor…</small>}
              {item.status === 'FAILED' && <div className="retry"><small>{item.error || 'Mesaj gönderilemedi.'}</small><button className="text-button" disabled={!ready || busy || sending} onClick={() => transmit(item)}>Tekrar dene</button></div>}
            </div>
            {mine && item.id && !item.deletedAt && <div className="message-actions">
              <button className="icon-button" title="Mesajı düzenle" aria-label="Mesajı düzenle" disabled={!ready || busy} onClick={() => { setEditing(item); setDraft(item.content); composer.current.focus(); }}><Icon name="edit" size={15} /></button>
              <button className="icon-button" title="Mesajı sil" aria-label="Mesajı sil" disabled={!ready || busy} onClick={() => setRemove(item)}><Icon name="trash" size={15} /></button>
            </div>}
          </div>}
        </div>;
      })}
    </section>
    {newMessages && <button className="new-messages" onClick={() => { scroll.current.scrollTop = scroll.current.scrollHeight; setNewMessages(false); }}>Yeni mesajlar</button>}
    <div className="composer-area">
      {error && <div className="notice error" role="alert">{error} <button className="text-button" onClick={() => { setError(''); if (!state.current.loaded) { setLoading(true); setReload((value) => value + 1); } }}>{state.current.loaded ? 'Kapat' : 'Yenile'}</button></div>}
      {remove && <div className="notice" role="alert">Mesaj silinsin mi? <button className="text-button" disabled={busy} onClick={deleteMessage}>Sil</button> <button className="text-button" onClick={() => setRemove(null)}>Vazgeç</button></div>}
      {editing && <div className="notice">Mesajı düzenliyorsun. <button className="text-button" onClick={() => { setEditing(null); setDraft(''); }}>Vazgeç</button></div>}
      <div className="typing" aria-live="polite">{typing.length > 0 && <><span className="typing-dots" aria-hidden="true">•••</span> {typing.map((writer) => displayName(membersById.get(writer.id) ?? writer)).join(' ve ')} yazıyor…</>}</div>
      <form className="composer" onSubmit={submit}>
        <textarea ref={composer} aria-label="Mesaj" placeholder="Mesaj yaz…" rows={2} value={draft} maxLength={2000} onChange={(event) => changeDraft(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); void submit(); } }} />
        <button className="send-button" aria-label={editing ? 'Değişikliği kaydet' : 'Mesaj gönder'} disabled={busy || sending || !draft.trim() || Boolean(editing && !ready)}><Icon name={editing ? 'check' : 'send'} /></button>
      </form>
      <div className="composer-foot"><span>Enter gönderir · Shift+Enter yeni satır açar</span><span>{draft.length}/2000</span></div>
    </div>
  </main>;
}
