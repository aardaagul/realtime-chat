import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { io } from 'socket.io-client';
import { AuthScreen, Avatar, Brand, DeveloperCredit, displayName, Icon, Modal } from './components.jsx';
import { ChatPanel } from './ChatPanel.jsx';
import { fromPath, request, timeText } from './api.js';
import './styles.css';

const sessionKey = 'sohbet-session';
const noPending = [];
const readSession = () => {
  try { return JSON.parse(sessionStorage.getItem(sessionKey)); } catch { return null; }
};

function TaskForm({ submit, children, label }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <form className="stack" onSubmit={async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError('');
    try { await submit(data); } catch (error) { setError(error.message); } finally { setBusy(false); }
  }}>
    {children}
    {error && <p role="alert" className="error">{error}</p>}
    <button className="primary" disabled={busy}>{busy ? 'Bekle…' : label}</button>
  </form>;
}

function Discover({ api, select, inviteRoom }) {
  const [mode, setMode] = useState(inviteRoom ? 'users' : 'rooms');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [resultKey, setResultKey] = useState('');
  const key = mode + '|' + query.trim();
  const searching = loading || resultKey !== key;
  useEffect(() => {
    const controller = new AbortController();
    const q = query.trim();
    if (mode === 'users' && !q) {
      setResults([]);
      setError('');
      setResultKey(key);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    const timer = setTimeout(() => {
      api((mode === 'users' ? '/users/search' : '/rooms/public') + '?q=' + encodeURIComponent(q), { signal: controller.signal })
        .then((items) => { if (!controller.signal.aborted) setResults(items); })
        .catch((error) => { if (!controller.signal.aborted) { setResults([]); setError(error.message); } })
        .finally(() => { if (!controller.signal.aborted) { setResultKey(key); setLoading(false); } });
    }, 220);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [api, key, mode, query]);
  return <div className="stack">
    {!inviteRoom && <div className="tabs" aria-label="Arama türü">
      <button className={mode === 'rooms' ? 'active' : ''} onClick={() => { setMode('rooms'); setQuery(''); }} aria-pressed={mode === 'rooms'}>Açık odalar</button>
      <button className={mode === 'users' ? 'active' : ''} onClick={() => { setMode('users'); setQuery(''); }} aria-pressed={mode === 'users'}>Kullanıcılar</button>
    </div>}
    <label>{mode === 'users' ? 'Kullanıcı adı' : 'Oda adı'}<input autoFocus value={query} maxLength={mode === 'users' ? 24 : 60} onChange={(event) => setQuery(event.target.value)} placeholder={mode === 'users' ? 'Kullanıcı ara…' : 'Oda ara…'} /></label>
    {error && <p role="alert" className="error">{error}</p>}
    <div className="results">
      {searching && <p>Aranıyor…</p>}
      {!searching && !results.length && !error && <p>{mode === 'users' && !query.trim() ? 'Aramak için bir kullanıcı adı gir.' : 'Sonuç bulunamadı.'}</p>}
      {!searching && results.map((item) => <div className="result" key={item.id}>
        {mode === 'users' ? <Avatar user={item} size="small" /> : <span className="channel-icon"><Icon name="hash" /></span>}
        <div><strong>{mode === 'users' ? displayName(item) : item.title}</strong>
          {mode === 'users' && item.displayName && <small>@{item.username}</small>}
          {item.description && <small>{item.description}</small>}</div>
        <button className="secondary" disabled={busy} onClick={async () => {
          setBusy(true);
          setError('');
          try {
            const room = inviteRoom ? await api(fromPath(inviteRoom.id) + '/invite', { method: 'POST', body: { userId: item.id } })
              : mode === 'users' ? await api('/dm/' + item.id, { method: 'POST' })
                : item.role ? item : await api(fromPath(item.id) + '/join', { method: 'POST' });
            await select(room);
          } catch (error) { setError(error.message); } finally { setBusy(false); }
        }}>{inviteRoom ? 'Davet et' : mode === 'users' ? 'Mesaj yaz' : item.role ? 'Aç' : 'Katıl'}</button>
      </div>)}
    </div>
  </div>;
}

function Workspace({ session, setSession, expire }) {
  const { user, token } = session;
  const [socket] = useState(() => io({
    auth: { token }, autoConnect: false, reconnectionDelay: 1000, reconnectionDelayMax: 12000
  }));
  const [status, setStatus] = useState('connecting');
  const [rooms, setRooms] = useState([]);
  const [current, setCurrent] = useState(() => sessionStorage.getItem('sohbet-room'));
  const [members, setMembers] = useState([]);
  const [pendingByRoom, setPendingByRoom] = useState({});
  const [panel, setPanel] = useState('rooms');
  const [modal, setModal] = useState(null);
  const [notice, setNotice] = useState('');
  const active = rooms.find(({ id }) => id === current);
  const ready = status === 'connected';

  const api = useCallback((path, options) => request(path, { ...options, token }).catch((error) => {
    if (error.status === 401) expire('Oturumun sona erdi. Yeniden giriş yap.');
    throw error;
  }), [token, expire]);
  const refreshRooms = useCallback(async () => {
    setRooms(await api('/rooms'));
  }, [api]);
  const report = useCallback((error) => setNotice(error.message), []);
  const updatePending = useCallback((roomId, update) => {
    setPendingByRoom((current) => {
      const next = { ...current };
      const rows = update(current[roomId] ?? noPending);
      if (rows.length) next[roomId] = rows;
      else delete next[roomId];
      return next;
    });
  }, []);

  useEffect(() => {
    const onReady = () => {
      setStatus('connected');
      void refreshRooms().catch(report);
    };
    const connecting = () => setStatus(socket.connected ? 'connected' : navigator.onLine ? 'connecting' : 'offline');
    const connectError = (error) => {
      if (error.data?.code === 'UNAUTHORIZED') expire('Oturumun sona erdi. Yeniden giriş yap.');
      else setStatus('offline');
    };
    const socketError = (error) => { if (error.code === 'UNAUTHORIZED') expire(error.message); };
    const refresh = () => { void refreshRooms().catch(report); };
    const removed = ({ roomId }) => {
      setCurrent((value) => value === roomId ? null : value);
      setModal((value) => value === 'settings' || value === 'invite' ? null : value);
      refresh();
    };
    socket.on('session:ready', onReady);
    socket.on('disconnect', connecting);
    socket.on('connect_error', connectError);
    socket.on('error', socketError);
    socket.on('room:changed', refresh);
    socket.on('room:profile_changed', refresh);
    socket.on('room:removed', removed);
    socket.io.on('reconnect_attempt', connecting);
    window.addEventListener('offline', connecting);
    window.addEventListener('online', connecting);
    socket.connect();
    void refreshRooms().catch(report);
    return () => {
      window.removeEventListener('offline', connecting);
      window.removeEventListener('online', connecting);
      socket.io.off('reconnect_attempt', connecting);
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [expire, refreshRooms, report, socket]);

  useEffect(() => {
    const timer = setTimeout(() => expire('Oturum süren doldu. Yeniden giriş yap.'), Math.max(0, new Date(session.expiresAt).getTime() - Date.now()));
    return () => clearTimeout(timer);
  }, [expire, session.expiresAt]);
  useEffect(() => {
    if (current) sessionStorage.setItem('sohbet-room', current);
    else sessionStorage.removeItem('sohbet-room');
  }, [current]);

  const activeId = active?.id;
  useEffect(() => {
    setMembers([]);
    if (!activeId) return;
    let sequence = 0;
    const controller = new AbortController();
    const refresh = ({ roomId } = {}) => {
      if (roomId && roomId !== activeId) return;
      const round = ++sequence;
      api(fromPath(activeId) + '/members', { signal: controller.signal }).then((data) => {
        if (!controller.signal.aborted && sequence === round) setMembers(data);
      }).catch((error) => { if (!controller.signal.aborted && error.status !== 403) report(error); });
    };
    const presence = ({ userId, status, lastSeen }) => {
      setMembers((items) => items.map((item) => item.id === userId ? { ...item, status, lastSeen: lastSeen || item.lastSeen } : item));
    };
    refresh();
    socket.on('presence:update', presence);
    for (const event of ['session:ready', 'room:member_joined', 'room:member_left', 'room:profile_changed']) socket.on(event, refresh);
    return () => {
      controller.abort();
      socket.off('presence:update', presence);
      for (const event of ['session:ready', 'room:member_joined', 'room:member_left', 'room:profile_changed']) socket.off(event, refresh);
    };
  }, [activeId, api, report, socket]);

  function showRoom(roomId) {
    setCurrent(roomId);
    setPanel('chat');
  }

  async function select(room) {
    setRooms((current) => current.some(({ id }) => id === room.id) ? current : [room, ...current]);
    showRoom(room.id);
    setModal(null);
    void refreshRooms().catch(report);
  }

  async function logout() {
    try {
      await api('/auth/logout', { method: 'POST' });
      expire('');
    } catch (error) { report(error); }
  }

  const caption = { connected: 'Bağlı', connecting: 'Yeniden bağlanıyor…', offline: 'Çevrimdışı' }[status];
  const online = members.filter((item) => item.status === 'ONLINE').length;
  const roomList = (direct) => rooms.filter(({ kind }) => (kind === 'DM') === direct).map((room) =>
    <button className={`room-link ${activeId === room.id ? 'selected' : ''}`} key={room.id} onClick={() => showRoom(room.id)} aria-current={activeId === room.id ? 'page' : undefined}><Icon name={direct ? 'chat' : room.kind === 'PRIVATE' ? 'lock' : 'hash'} size={17} /><span>{room.title}</span></button>
  );
  return <div className={`workspace panel-${panel}`}>
    <aside className="sidebar" aria-label="Sohbetler">
      <div className="sidebar-top"><Brand /><button className="icon-button accent" aria-label="Oda oluştur" onClick={() => setModal('create')}><Icon name="plus" /></button></div>
      <button className="discover-button" onClick={() => setModal('discover')}><Icon name="search" size={18} /> Oda veya kullanıcı ara</button>
      <nav className="room-nav" aria-label="Odalar ve özel sohbetler">
        <div className="nav-group"><h2>Odalarım</h2>{roomList(false)}{!rooms.some(({ kind }) => kind !== 'DM') && <p>Henüz bir odaya katılmadın.</p>}</div>
        <div className="nav-group"><h2>Özel sohbetler</h2>{roomList(true)}{!rooms.some(({ kind }) => kind === 'DM') && <p>Henüz bir özel sohbetin yok.</p>}</div>
      </nav>
      <footer className="sidebar-footer">
        <p className={`connection ${status}`} role="status"><span />{caption}</p>
        <button className="account" onClick={() => setModal('profile')}>
          <Avatar user={user} /><span><strong>{displayName(user)}</strong><small>Profil ve ayarlar</small></span><Icon name="settings" size={19} />
        </button>
        <DeveloperCredit />
      </footer>
    </aside>
    {active ? <ChatPanel key={active.id} room={active} user={user} members={members} socket={socket} ready={ready} api={api}
      pending={pendingByRoom[active.id] ?? noPending} updatePending={updatePending}
      onRooms={() => setPanel('rooms')} onMembers={() => setPanel('members')} onSettings={() => setModal('settings')} /> :
      <main className="chat-pane chat-empty">
        <button className="icon-button mobile-only" aria-label="Sohbetler" onClick={() => setPanel('rooms')}><Icon name="menu" /></button>
        <div><span className="empty-icon"><Icon name="chat" size={33} /></span><h1>Sohbeti başlat</h1><p>Bir odaya katıl veya bire bir konuşmak istediğin kişiyi bul.</p>
        <button className="primary" onClick={() => setModal('discover')}><Icon name="search" size={17} /> Sohbet bul</button></div>
      </main>}
    <aside className="members-pane" aria-label="Üyeler">
      <header><button className="icon-button mobile-only" aria-label="Sohbete dön" onClick={() => setPanel('chat')}><Icon name="close" /></button><Icon name="people" /><h2>Üyeler</h2></header>
      {active && <><p className="member-summary"><span />{online} çevrimiçi · {members.length} üye</p>
      {active.kind !== 'DM' && active.role === 'OWNER' && <button className="secondary invite-button" onClick={() => setModal('invite')}><Icon name="plus" size={16} /> Üye davet et</button>}
      <ul className="member-list">{members.map((item) => <li key={item.id}>
        <Avatar user={item} presence /><div><strong>{displayName(item)}{item.id === user.id ? ' (sen)' : ''}</strong><small>{item.role === 'OWNER' ? 'Oda sahibi · ' : ''}{item.status === 'ONLINE' ? 'Çevrimiçi' : item.lastSeen ? 'Son görülme ' + timeText(item.lastSeen) : 'Çevrimdışı'}</small></div>
      </li>)}</ul></>}
      {!active && <p className="member-summary">Üyeleri görmek için bir sohbet aç.</p>}
    </aside>
    {!ready && active && panel === 'chat' && <p className="mobile-connection" role="status">{caption}</p>}
    {notice && <div className="global-notice notice" role="alert">{notice}<button className="icon-button" aria-label="Bildirimi kapat" onClick={() => setNotice('')}><Icon name="close" size={16} /></button></div>}
    {modal && <Modal key={modal} title={{ create: 'Oda oluştur', discover: 'Sohbet bul', invite: 'Üye davet et', profile: 'Profil ve ayarlar', settings: 'Oda ayarları' }[modal]} onClose={() => setModal(null)}>
      {modal === 'create' && <TaskForm label="Oluştur" submit={async (body) => select(await api('/rooms', { method: 'POST', body }))}>
        <label>Oda adı<input name="name" required maxLength={60} placeholder="ör. yazılım" /></label>
        <label>Açıklama<input name="description" maxLength={240} placeholder="Oda ne hakkında?" /></label>
        <label>Görünürlük<select name="kind"><option value="PUBLIC">Açık · Herkes katılabilir</option><option value="PRIVATE">Özel · Davet gerekir</option></select></label>
      </TaskForm>}
      {modal === 'discover' && <Discover api={api} select={select} />}
      {modal === 'invite' && active && <Discover api={api} select={select} inviteRoom={active} />}
      {modal === 'profile' && <div className="profile-forms">
        <TaskForm label="Profili kaydet" submit={async (body) => {
          const updated = await api('/auth/me', { method: 'PATCH', body: { ...body, displayName: body.displayName.trim() || null, avatarUrl: body.avatarUrl.trim() || null } });
          setSession({ ...session, user: updated });
          setModal(null);
        }}>
          <label>E-posta<input type="email" value={user.email} readOnly /></label>
          <label>Kullanıcı adı<input name="username" minLength={3} maxLength={24} required defaultValue={user.username} /></label>
          <label>Görünen ad<input name="displayName" autoComplete="nickname" maxLength={40} defaultValue={user.displayName || ''} placeholder={user.username} /></label>
          <label>Avatar bağlantısı<input type="url" name="avatarUrl" defaultValue={user.avatarUrl || ''} placeholder="https://" /></label>
        </TaskForm>
        <TaskForm label="Şifreyi değiştir" submit={async (body) => { await api('/auth/password', { method: 'POST', body }); expire('Şifren değişti. Yeniden giriş yap.'); }}>
          <label>Mevcut şifre<input type="password" name="currentPassword" autoComplete="current-password" required maxLength={128} /></label>
          <label>Yeni şifre<input type="password" name="newPassword" autoComplete="new-password" required minLength={12} maxLength={128} /></label>
          <small>En az 12 karakter, bir büyük harf, bir küçük harf ve bir rakam.</small>
        </TaskForm>
        <button className="secondary danger" onClick={logout}>Oturumu kapat</button>
      </div>}
      {modal === 'settings' && active && <div className="stack">
        {active.role === 'OWNER' && members.some((item) => item.id !== user.id) && <TaskForm label="Üyeyi çıkar" submit={async ({ member }) => {
          await api(fromPath(active.id) + '/members/' + member, { method: 'DELETE' });
          setMembers((items) => items.filter((item) => item.id !== member));
          setModal(null);
        }}><label>Çıkarılacak üye<select name="member" required defaultValue=""><option value="" disabled>Üye seç</option>{members.filter((item) => item.id !== user.id).map((item) => <option key={item.id} value={item.id}>{displayName(item)} (@{item.username})</option>)}</select></label></TaskForm>}
        <TaskForm label={active.role === 'OWNER' ? 'Odayı sil' : 'Odadan ayrıl'} submit={async () => {
          await api(fromPath(active.id) + (active.role === 'OWNER' ? '' : '/leave'), { method: active.role === 'OWNER' ? 'DELETE' : 'POST' });
          setCurrent(null);
          setPanel('rooms');
          setModal(null);
          await refreshRooms();
        }}>
          <label className="checkbox"><input type="checkbox" required /> {active.role === 'OWNER' ? 'Odayı ve mesaj geçmişini silmeyi onaylıyorum.' : 'Bu odadan ayrılmayı onaylıyorum.'}</label>
        </TaskForm>
      </div>}
    </Modal>}
  </div>;
}

function App() {
  const [session, setSession] = useState(readSession);
  const [notice, setNotice] = useState('');
  const updateSession = useCallback((newSession) => {
    if (newSession) sessionStorage.setItem(sessionKey, JSON.stringify(newSession));
    else { sessionStorage.removeItem(sessionKey); sessionStorage.removeItem('sohbet-room'); }
    setSession(newSession);
  }, []);
  const expire = useCallback((message) => {
    setNotice(message);
    updateSession(null);
  }, [updateSession]);
  return session ? <Workspace key={session.token} session={session} setSession={updateSession} expire={expire} />
    : <AuthScreen notice={notice} onSession={(data) => { setNotice(''); updateSession(data); }} />;
}

createRoot(document.getElementById('root')).render(<App />);
