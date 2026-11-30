import { useEffect, useRef, useState } from 'react';
import { request } from './api.js';

const icons = {
  chat: 'M20 11.5a7.5 7.5 0 0 1-7.5 7.5H5l1.4-3.2A7.5 7.5 0 1 1 20 11.5Z M9 10h7m-7 4h4',
  plus: 'M12 5v14M5 12h14',
  search: 'M21 21l-5.2-5.2M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  lock: 'M7 10V7a5 5 0 0 1 10 0v3M5 10h14v11H5zM12 14v3',
  hash: 'M10 4 7 20m10-16-3 16M4 9h16M3 15h16',
  people: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m19 0v-2a4 4 0 0 0-3-4m-4.5-8a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0Zm4-4a4 4 0 0 1 0 8',
  menu: 'M4 6h16M4 12h16M4 18h16',
  send: 'm21 3-7 18-3.5-7.5L3 10l18-7Zm0 0L10.5 13.5',
  close: 'm6 6 12 12M6 18 18 6',
  settings: 'M4 7h16M4 17h16M8 4v6m8 4v6',
  edit: 'm4 20 4-.7L19 8l-3-3L5 16l-1 4Zm10-13 3 3',
  trash: 'M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5',
  check: 'm5 12 4 4L19 6'
};

export function Icon({ name, size = 20 }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]} /></svg>;
}

export function Brand() {
  return <div className="brand"><span className="brand-icon"><Icon name="chat" size={23} /></span><span>Sohbet<span className="brand-period">.</span></span></div>;
}

export function displayName(user) {
  return user?.displayName || user?.username || 'Kullanıcı';
}

export function DeveloperCredit() {
  return <p className="developer-credit">Geliştirici <a href="https://github.com/aardaagul" target="_blank" rel="noreferrer">Arda Gül</a></p>;
}

export function Avatar({ user, size = 'normal', presence = false }) {
  const [failed, setFailed] = useState(null);
  const name = user ? displayName(user) : '?';
  const hue = name.charCodeAt(0) % 4;
  return <span className={`avatar avatar-${size} hue-${hue}`} aria-hidden="true">
    {user?.avatarUrl && failed !== user.avatarUrl
      ? <img src={user.avatarUrl} alt="" onError={() => setFailed(user.avatarUrl)} />
      : name.slice(0, 2).toLocaleUpperCase('tr-TR')}
    {presence && <span className={`presence-dot ${user.status === 'ONLINE' ? 'online' : ''}`} />}
  </span>;
}

export function Modal({ title, onClose, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const node = ref.current;
    node.showModal();
    return () => node.close();
  }, []);
  return <dialog ref={ref} onCancel={(event) => { event.preventDefault(); onClose(); }} aria-labelledby="dialog-title">
    <header className="modal-header"><h2 id="dialog-title">{title}</h2><button className="icon-button" aria-label="Kapat" onClick={onClose}><Icon name="close" /></button></header>
    {children}
  </dialog>;
}

export function AuthScreen({ onSession, notice }) {
  const [register, setRegister] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    setError('');
    setBusy(true);
    try {
      onSession(await request('/auth/' + (register ? 'register' : 'login'), { method: 'POST', body }));
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  }

  return <main className="auth-shell">
    <aside className="auth-feature">
      <Brand />
      <div className="auth-copy"><h1>Bir mesajla <br />bir araya gel.</h1><p>Odalar oluştur, arkadaşlarınla özel sohbet başlat ve konuşmalarına kaldığın yerden devam et.</p></div>
      <div className="auth-orbit" aria-hidden="true"><span><Icon name="chat" size={54} /></span><i /><b /></div>
    </aside>
    <section className="auth-side">
      <div className="auth-card">
        <h2>{register ? 'Hesap oluştur' : 'Giriş yap'}</h2>
        <p>{register ? 'Sohbete katılmak için bilgilerini gir.' : 'Konuşmalarına devam etmek için giriş yap.'}</p>
        {notice && <p role="status" className="notice">{notice}</p>}
        <form className="stack" onSubmit={submit} key={String(register)}>
          {register && <label>Kullanıcı adı<input name="username" autoComplete="username" required minLength={3} maxLength={24} pattern="[a-zA-Z0-9_]+" placeholder="kullanici_adi" /></label>}
          <label>E-posta<input type="email" name="email" autoComplete="email" required maxLength={254} placeholder="ornek@eposta.com" /></label>
          <label>Şifre<input type="password" name="password" autoComplete={register ? 'new-password' : 'current-password'} required minLength={register ? 12 : 1} maxLength={128} placeholder="Şifreni gir" /></label>
          {register && <small>En az 12 karakter, bir büyük harf, bir küçük harf ve bir rakam.</small>}
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary" disabled={busy}>{busy ? 'Bekle…' : register ? 'Hesap oluştur' : 'Giriş yap'}</button>
        </form>
        <p className="auth-switch">{register ? 'Zaten hesabın var mı?' : 'Hesabın yok mu?'} <button className="text-button" disabled={busy} onClick={() => { setRegister(!register); setError(''); }}>{register ? 'Giriş yap' : 'Kayıt ol'}</button></p>
        <DeveloperCredit />
      </div>
    </section>
  </main>;
}
