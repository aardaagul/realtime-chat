export async function request(path, { token, method = 'GET', body, signal } = {}) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api' + path, {
    method, headers, signal, body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (response.status === 204) return undefined;
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.message || 'İşlem tamamlanamadı.'), { status: response.status });
  return data;
}

export async function sendEvent(socket, event, data) {
  if (!socket.connected) throw new Error('Bağlantı kesildi. Yeniden bağlandıktan sonra tekrar dene.');
  const result = await socket.timeout(5500).emitWithAck(event, data);
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

export const fromPath = (roomId) => '/rooms/' + roomId;
export const timeText = (value) => new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' }).format(new Date(value));
export const dateText = (value) => new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(value));
