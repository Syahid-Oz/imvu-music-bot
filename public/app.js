const state = {
  csrf: null,
  status: null,
  page: 'overview',
  logs: [],
  scopes: [],
  visitors: [],
  positions: [],
  outfit: null,
  outfitPresets: [],
  commands: [],
  playlists: [],
  welcome: null,
  visitorDetail: null,
  inbox: { threads: [], open: [], messages: [] },
  activeConversation: null,
  memories: [],
  memoryUsers: [],
  diagnostics: null,
  socket: null,
  autoLogs: true,
  lastRender: 0,
};

const PAGES = [
  { id: 'overview', label: 'Overview', icon: 'i-overview', sub: 'Live health of your room assistant', render: renderOverview },
  { id: 'connection', label: 'IMVU Connection', icon: 'i-plug', sub: 'Account, room and reconnect controls', render: renderConnection },
  { id: 'avatar', label: 'Avatar Management', icon: 'i-avatar', sub: 'How the bot appears in the room', render: renderAvatar },
  { id: 'outfit', label: 'Outfit Manager', icon: 'i-avatar', sub: 'Current look and saved outfit presets', render: renderOutfit, enter: loadOutfit },
  { id: 'position', label: 'Position Manager', icon: 'i-move', sub: 'Saved presets and IMVU capability limits', render: renderPosition, enter: loadPositions },
  { id: 'welcome', label: 'Welcome System', icon: 'i-hand', sub: 'Greetings for visitors', render: renderWelcome, enter: loadWelcome },
  { id: 'ai', label: 'AI Assistant', icon: 'i-ai', sub: 'Provider, personality and behaviour', render: renderAi },
  { id: 'music', label: 'Music Player', icon: 'i-music', sub: 'Playback engine and IMVU room radio', render: renderMusic },
  { id: 'queue', label: 'Music Queue', icon: 'i-queue', sub: 'Queue and playlists', render: renderQueue, enter: loadPlaylists },
  { id: 'room', label: 'Room Settings', icon: 'i-room', sub: 'Room, bot identity and command permissions', render: renderRoom, enter: loadCommands },
  { id: 'visitors', label: 'Visitor Management', icon: 'i-people', sub: 'Profiles, presence and visit history', render: renderVisitors, enter: loadVisitors },
  { id: 'inbox', label: 'Inbox & Conversations', icon: 'i-inbox', sub: 'Private and group IM threads', render: renderInbox, enter: loadInbox },
  { id: 'memory', label: 'AI Memory', icon: 'i-brain', sub: 'What the assistant remembers about visitors', render: renderMemory, enter: loadMemory },
  { id: 'diagnostics', label: 'System Diagnostics', icon: 'i-pulse', sub: 'Runtime, database and capability checks', render: renderDiagnostics, enter: loadDiagnostics },
  { id: 'logs', label: 'Logs', icon: 'i-logs', sub: 'Structured activity log', render: renderLogs, enter: loadLogs },
  { id: 'config', label: 'Configuration', icon: 'i-config', sub: 'Runtime, security and maintenance', render: renderConfig, enter: loadDbInfo },
];

const $ = (selector) => document.querySelector(selector);

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'value') node.value = value;
    else if (key === 'checked') node.checked = Boolean(value);
    else if (key === 'disabled') node.disabled = Boolean(value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (key === 'html') node.innerHTML = value;
    // Set styles through CSSOM: a style attribute would be blocked by the CSP.
    else if (key === 'style') node.style.cssText = value;
    else node.setAttribute(key, value);
  }
  const add = (child) => {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) child.forEach(add);
    else if (child instanceof Node) node.appendChild(child);
    else node.appendChild(document.createTextNode(String(child)));
  };
  children.forEach(add);
  return node;
}

function icon(name) {
  return h('svg', { 'aria-hidden': 'true' }, h('use', { href: `#${name}` }));
}

async function api(path, options = {}) {
  const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) };
  if (options.method && options.method !== 'GET' && state.csrf) headers['x-csrf-token'] = state.csrf;
  const response = await fetch(path, { ...options, headers, body: options.body ? JSON.stringify(options.body) : undefined });
  if (response.status === 401) {
    showLogin();
    throw new Error('Not signed in');
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) throw new Error((data && (data.error || data.message)) || `Request failed (${response.status})`);
  return data;
}

function toast(message, kind = 'ok') {
  const node = h('div', { class: `toast ${kind === 'err' ? 'err' : 'ok'}` }, message);
  $('#toasts').appendChild(node);
  setTimeout(() => node.remove(), kind === 'err' ? 6500 : 4000);
}

function fmtDuration(seconds) {
  const s = Math.max(0, Math.round(seconds));
  const d = Math.floor(s / 86400);
  const hh = Math.floor((s % 86400) / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  if (d > 0) return `${d}d ${hh}h`;
  if (hh > 0) return `${hh}h ${mm}m`;
  if (mm > 0) return `${mm}m ${ss}s`;
  return `${ss}s`;
}

function fmtMs(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00';
  const total = Math.floor(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function relTime(iso) {
  if (!iso) return '—';
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 0) return 'just now';
  if (diff < 60) return `${Math.floor(diff)}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function tagClassForCapability(status) {
  const map = {
    supported_api: 'tag green',
    supported_room_client: 'tag blue',
    supported_external: 'tag blue',
    readonly: 'tag gray',
    experimental: 'tag amber',
    unsupported: 'tag red',
  };
  return map[status] || 'tag gray';
}

function statePill(stateValue) {
  const map = {
    online: ['ok', 'Online'],
    connecting: ['warn', 'Connecting'],
    authenticating: ['warn', 'Signing in'],
    joining: ['warn', 'Joining room'],
    reconnecting: ['warn', 'Reconnecting'],
    offline: ['', 'Offline'],
    disabled: ['', 'Disabled'],
    unconfigured: ['bad', 'Not configured'],
    error: ['bad', 'Error'],
  };
  const [cls, label] = map[stateValue] || ['', stateValue || 'Unknown'];
  return h('span', { class: `pill ${cls}` }, label);
}

function card(title, subtitle, ...body) {
  return h(
    'div',
    { class: 'card' },
    h('div', { class: 'card-head' }, h('div', {}, h('h2', {}, title), subtitle ? h('p', {}, subtitle) : null)),
    ...body,
  );
}

function statCard(label, value, sub, cls = '') {
  return h(
    'div',
    { class: 'card stat' },
    h('span', { class: 'label' }, label),
    h('span', { class: `value ${cls}` }, value),
    sub ? h('span', { class: 'sub' }, sub) : null,
  );
}

function kvRow(label, value) {
  const node = value instanceof Node ? value : h('span', { class: 'mono' }, value === undefined || value === null || value === '' ? '—' : String(value));
  return h('div', {}, h('span', {}, label), node);
}

function notReady() {
  return h('div', { class: 'card' }, h('p', { class: 'muted' }, 'Waiting for the first status update from the server…'));
}

/* ---------------------------------- Overview --------------------------------- */

function renderOverview(S) {
  if (!S) return notReady();
  const imvu = S.imvu;
  const music = S.music;
  const track = music.track;
  const activity = state.logs.slice(0, 8);
  return h(
    'div',
    { class: 'grid' },
    h(
      'div',
      { class: 'grid cols-4' },
      statCard('IMVU', statePill(imvu.state), imvu.account ? `${imvu.account.displayName} (@${imvu.account.username})` : imvu.lastError || 'No account'),
      statCard('Room', imvu.room.joined ? imvu.room.name || imvu.room.id : 'Not joined', imvu.room.joined ? `${imvu.room.occupancy} visitor${imvu.room.occupancy === 1 ? '' : 's'} · ${imvu.room.id}` : 'Configure a room id'),
      statCard('AI assistant', S.ai.enabled ? 'On' : 'Off', `${S.ai.provider}${S.ai.provider !== 'none' ? ` · ${S.ai.model}` : ''}`),
      statCard('Music', music.enabled ? (music.state === 'playing' ? 'Playing' : music.state) : 'Disabled', track ? `${track.title}${track.artist ? ` — ${track.artist}` : ''}` : 'Queue is empty'),
    ),
    h(
      'div',
      { class: 'grid cols-4' },
      statCard('Listeners', String(music.stream.listeners), music.listenerStatus?.connected ? 'Listener connected' : 'No listeners connected'),
      statCard('Queue', String(music.queueLength), 'Pending tracks'),
      statCard('Visitors', String(S.counts.visitors), 'Stored visitor records'),
      statCard('Uptime', fmtDuration(S.system.uptimeSeconds), `${S.system.memoryMb} MB RSS · Node ${S.system.node}`),
    ),
    h(
      'div',
      { class: 'split' },
      card(
        'Live in the room',
        imvu.room.joined ? `${imvu.participantsOnline} present` : 'Bot is not in a room',
        imvu.participants.length
          ? h(
              'div',
              { class: 'list' },
              imvu.participants.slice(0, 14).map((p) =>
                h(
                  'div',
                  { class: 'list-row' },
                  h('span', { class: 'grow' }, p.displayName || p.username || p.userId),
                  h('span', { class: 'tag gray' }, p.seatNumber !== null ? `seat ${p.seatNumber}` : 'standing'),
                ),
              ),
            )
          : h('p', { class: 'muted' }, imvu.room.joined ? 'No participants are visible right now.' : 'Join a room to see visitors here.'),
      ),
      card(
        'Recent activity',
        'From the structured log',
        activity.length
          ? h(
              'div',
              { class: 'list' },
              activity.map((entry) =>
                h(
                  'div',
                  { class: 'list-row' },
                  h('span', { class: `lvl ${entry.level}` }, entry.level),
                  h('span', { class: 'grow' }, entry.message),
                  h('span', { class: 'muted mono' }, relTime(entry.ts)),
                ),
              ),
            )
          : h('p', { class: 'muted' }, 'No log entries yet.'),
      ),
    ),
    h(
      'div',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Quick actions')),
      h(
        'div',
        { class: 'btn-row' },
        h('button', { class: 'btn', onclick: () => navigate('connection') }, 'Manage connection'),
        h('button', { class: 'btn', onclick: () => navigate('music') }, 'Open player'),
        h(
          'button',
          {
            class: 'btn',
            onclick: async () => {
              try {
                await api('/api/imvu/reconnect', { method: 'POST' });
                toast('Reconnect started');
              } catch (error) {
                toast(error.message, 'err');
              }
            },
          },
          'Reconnect IMVU',
        ),
        h(
          'button',
          {
            class: 'btn',
            onclick: async () => {
              try {
                const result = await api('/api/settings', {
                  method: 'PATCH',
                  body: { settings: { 'ai.enabled': !S.ai.enabled } },
                });
                toast(result.settings.ai.enabled ? 'AI enabled' : 'AI disabled');
              } catch (error) {
                toast(error.message, 'err');
              }
            },
          },
          S.ai.enabled ? 'Disable AI' : 'Enable AI',
        ),
      ),
    ),
  );
}

/* --------------------------------- Connection -------------------------------- */

function renderConnection(S) {
  if (!S) return notReady();
  const imvu = S.imvu;
  const caps = imvu.capabilities;
  return h(
    'div',
    { class: 'grid' },
    h(
      'div',
      { class: 'grid cols-3' },
      statCard('Connection', statePill(imvu.state), imvu.lastError || 'No errors'),
      statCard('Account', imvu.account ? `@${imvu.account.username}` : 'Not signed in', imvu.account ? imvu.account.displayName : 'Set IMVU_USERNAME / IMVU_PASSWORD'),
      statCard('Room', imvu.room.joined ? imvu.room.name || imvu.room.id : 'Not joined', imvu.room.joined ? `${imvu.room.occupancy}/${imvu.room.capacity} · ${imvu.room.type || 'classic'}` : 'Use the form below'),
    ),
    h(
      'div',
      { class: 'split' },
      card(
        'Account details',
        'Credentials stay in the environment, never in the database',
        h(
          'div',
          { class: 'kv' },
          kvRow('State', statePill(imvu.state)),
          kvRow('Username', imvu.account ? `@${imvu.account.username}` : imvu.credentialsConfigured ? 'Configured, not signed in' : 'Missing'),
          kvRow('User id', imvu.account?.userId || '—'),
          kvRow('Display name', imvu.account?.displayName || '—'),
          kvRow('Room id', imvu.room.id || '—'),
          kvRow('Room owner', imvu.room.owner || '—'),
          kvRow('Connected since', imvu.connectedAt ? relTime(imvu.connectedAt) : '—'),
          kvRow('Reconnect attempts', String(imvu.reconnectAttempts)),
          kvRow('Last event', imvu.lastEventAt ? relTime(imvu.lastEventAt) : '—'),
          kvRow('Session cookies', imvu.cookieSessionPath),
        ),
      ),
      card(
        'Join a room',
        'Use the room id from the IMVU room URL or the room page',
        h(
          'form',
          {
            class: 'grid',
            onsubmit: async (event) => {
              event.preventDefault();
              const input = event.target.elements.roomId;
              try {
                await api('/api/imvu/join', { method: 'POST', body: { roomId: input.value.trim() } });
                toast('Joining room…');
              } catch (error) {
                toast(error.message, 'err');
              }
            },
          },
          h('label', {}, 'Room id', h('input', { name: 'roomId', placeholder: '12345678-1', value: state.status?.settings?.imvu?.roomId || '' })),
          h(
            'div',
            { class: 'btn-row' },
            h('button', { class: 'btn primary', type: 'submit' }, 'Join room'),
            h(
              'button',
              {
                class: 'btn',
                type: 'button',
                onclick: async () => {
                  try {
                    await api('/api/imvu/leave', { method: 'POST' });
                    toast('Left the room');
                  } catch (error) {
                    toast(error.message, 'err');
                  }
                },
              },
              'Leave room',
            ),
            h(
              'button',
              {
                class: 'btn',
                type: 'button',
                onclick: async () => {
                  try {
                    await api('/api/imvu/reconnect', { method: 'POST' });
                    toast('Reconnecting');
                  } catch (error) {
                    toast(error.message, 'err');
                  }
                },
              },
              'Reconnect',
            ),
          ),
          h('p', { class: 'muted' }, 'The dashboard never shows the password or session cookies.'),
        ),
      ),
    ),
    h(
      'div',
      { class: 'split' },
      card(
        'Say something in the room',
        'Sends as the bot account',
        h(
          'form',
          {
            class: 'row',
            onsubmit: async (event) => {
              event.preventDefault();
              const input = event.target.elements.text;
              try {
                await api('/api/imvu/say', { method: 'POST', body: { text: input.value } });
                input.value = '';
                toast('Message sent');
              } catch (error) {
                toast(error.message, 'err');
              }
            },
          },
          h('label', { style: 'flex:1 1 100%' }, 'Message', h('input', { name: 'text', placeholder: 'Hello room!', maxlength: '900' })),
          h('button', { class: 'btn primary', type: 'submit' }, 'Send'),
        ),
      ),
      card(
        'Room radio',
        'IMVU’s supported room audio mechanism',
        h(
          'div',
          { class: 'kv' },
          kvRow('Supported', imvu.radio.supported ? h('span', { class: 'tag green' }, 'Yes') : h('span', { class: 'tag red' }, 'No')),
          kvRow('On air', imvu.radio.playing ? h('span', { class: 'tag green' }, 'Playing') : h('span', { class: 'tag gray' }, 'Stopped')),
          kvRow('Station URL', imvu.radio.stationUrl || '—'),
          kvRow('Station name', imvu.radio.stationName || '—'),
          kvRow('Bot room role', imvu.radioPermission?.role || '—'),
          kvRow('Can read radio', imvu.radioPermission?.canRead ? h('span', { class: 'tag green' }, 'Yes') : h('span', { class: 'tag amber' }, 'No')),
          kvRow('Can change radio', imvu.radioPermission?.canControl ? h('span', { class: 'tag green' }, 'Yes') : h('span', { class: 'tag amber' }, 'No')),
          imvu.radioPermission?.reason ? kvRow('Permission note', imvu.radioPermission.reason) : null,
          imvu.radio.lastError ? kvRow('Last error', imvu.radio.lastError) : null,
        ),
        h(
          'div',
          { class: 'btn-row', style: 'margin-top:14px' },
          h(
            'button',
            {
              class: 'btn',
              onclick: async () => {
                try {
                  const result = await api('/api/music/radio/push', { method: 'POST' });
                  toast('Room radio updated');
                  void result;
                } catch (error) {
                  toast(error.message, 'err');
                }
              },
            },
            'Push bot stream',
          ),
          h(
            'button',
            {
              class: 'btn',
              onclick: async () => {
                try {
                  await api('/api/music/radio/start', { method: 'POST' });
                  toast('Radio on air');
                } catch (error) {
                  toast(error.message, 'err');
                }
              },
            },
            'Start radio',
          ),
          h(
            'button',
            {
              class: 'btn',
              onclick: async () => {
                try {
                  await api('/api/music/radio/stop', { method: 'POST' });
                  toast('Radio stopped');
                } catch (error) {
                  toast(error.message, 'err');
                }
              },
            },
            'Stop radio',
          ),
        ),
      ),
    ),
    card(
      'Presence diagnostic',
      'Separate states, not a single online flag',
      h(
        'div',
        { class: 'kv' },
        kvRow('Authenticated', imvu.presence?.authenticated ? h('span', { class: 'tag green' }, 'Yes') : h('span', { class: 'tag red' }, 'No')),
        kvRow('Client connected', imvu.presence?.clientConnected ? h('span', { class: 'tag green' }, 'Yes') : h('span', { class: 'tag red' }, 'No')),
        kvRow('Room session', imvu.presence?.roomJoined ? h('span', { class: 'tag green' }, 'Connected') : h('span', { class: 'tag gray' }, 'Not connected')),
        kvRow('Participant presence', imvu.presence?.inRoom ? h('span', { class: 'tag green' }, 'Confirmed') : h('span', { class: 'tag amber' }, 'Not yet confirmed')),
        kvRow('Account identity', imvu.account ? `${imvu.account.displayName} (@${imvu.account.username})` : '—'),
        kvRow('Bot user id', imvu.presence?.botUserId || '—'),
        kvRow('Participants visible', String(imvu.presence?.participantCount ?? imvu.participantsOnline)),
        kvRow('Last event', imvu.lastEventAt ? relTime(imvu.lastEventAt) : '—'),
      ),
      h(
        'div',
        { class: 'btn-row', style: 'margin-top:14px' },
        h(
          'button',
          {
            class: 'btn',
            onclick: async () => {
              try {
                const result = await api('/api/imvu/presence');
                toast(result.check?.present ? 'Bot presence confirmed' : (result.check?.reason || 'Presence not confirmed'));
              } catch (error) {
                toast(error.message, 'err');
              }
            },
          },
          'Check presence',
        ),
        h(
          'button',
          {
            class: 'btn',
            onclick: async () => {
              try {
                await api('/api/imvu/account/refresh', { method: 'POST' });
                toast('Account information refreshed');
              } catch (error) {
                toast(error.message, 'err');
              }
            },
          },
          'Refresh account',
        ),
      ),
    ),
    card(
      'What the IMVU API supports',
      'Investigated against @imvu/client 0.3 and IMVU’s published scripting docs',
      Object.entries(caps).map(([key, cap]) =>
        h(
          'div',
          { class: 'cap' },
          h(
            'div',
            { class: 'cap-head' },
            h('span', { class: tagClassForCapability(cap.status) }, cap.label),
            h('span', {}, key.replace(/([A-Z])/g, ' $1').replace(/^./, (s) => s.toUpperCase())),
          ),
          h('p', {}, cap.detail),
        ),
      ),
    ),
  );
}

/* ----------------------------------- Avatar ---------------------------------- */

function renderAvatar(S) {
  if (!S) return notReady();
  const imvu = S.imvu;
  return h(
    'div',
    { class: 'grid' },
    h(
      'div',
      { class: 'banner' },
      h('b', {}, 'Real presence, limited control. '),
      'The bot signs in as its own IMVU account and joins the room chat, so visitors see that account join and read its messages. IMVU does not give third-party clients a way to render or steer the 3D avatar body. Its look is the one saved on the account in the IMVU client.',
    ),
    h(
      'div',
      { class: 'split' },
      card(
        'Bot account',
        'Identity used in the room',
        h(
          'div',
          { class: 'now' },
          h(
            'div',
            { class: 'art' },
            imvu.account?.avatarUrl ? h('img', { src: imvu.account.avatarUrl, alt: 'Bot avatar' }) : icon('i-avatar'),
          ),
          h(
            'div',
            {},
            h('div', { class: 'track-title' }, imvu.account?.displayName || S.settings.bot.name),
            h('div', { class: 'track-artist' }, imvu.account ? `@${imvu.account.username}` : 'Not signed in'),
            h('div', { class: 'inline', style: 'margin-top:10px' }, statePill(imvu.state), h('span', { class: 'tag gray' }, `id ${imvu.account?.userId || '—'}`)),
          ),
        ),
        h(
          'div',
          { class: 'kv', style: 'margin-top:16px' },
          kvRow('Avatar image', imvu.account?.avatarUrl ? h('a', { href: imvu.account.avatarUrl, target: '_blank', rel: 'noreferrer' }, 'Open image') : '—'),
          kvRow('Portrait', imvu.account?.avatarPortrait ? h('a', { href: imvu.account.avatarPortrait, target: '_blank', rel: 'noreferrer' }, 'Open portrait') : '—'),
          kvRow('Room presence', imvu.room.joined ? h('span', { class: 'tag green' }, 'In room chat') : h('span', { class: 'tag gray' }, 'Not joined')),
          kvRow('3D avatar control', h('span', { class: 'tag amber' }, 'Not available')),
        ),
      ),
      card(
        'Capability status',
        'Actual implementation status detected from the backend',
        h(
          'div',
          { class: 'list' },
          ...Object.entries(S.imvu.capabilities).map(([key, cap]) =>
            h('div', { class: 'list-row' }, h('span', { class: 'grow' }, key.replace(/([A-Z])/g, ' $1').replace(/^./, (s) => s.toUpperCase())), h('span', { class: tagClassForCapability(cap.status) }, cap.label)),
          ),
        ),
      ),
    ),
    card(
      'Visibility checklist',
      'What this bot really confirms',
      h(
        'div',
        { class: 'kv' },
        kvRow('Account signed in', imvu.account ? 'Yes' : 'No'),
        kvRow('Joined the room chat', imvu.room.joined ? 'Yes' : 'No'),
        kvRow('Visitors can see the account in chat', imvu.room.joined ? 'Yes — IMVU shows joined accounts' : 'No'),
        kvRow('Bot claims physical 3D presence', 'No — never reported'),
        kvRow('Avatar stays visible', 'Depends on the IMVU client; the bot keeps the chat session alive'),
      ),
    ),
  );
}

async function loadOutfit() {
  try {
    const outfit = await api('/api/imvu/outfit');
    state.outfit = outfit.outfit;
    const presets = await api('/api/outfits');
    state.outfitPresets = presets.presets || [];
  } catch (error) {
    toast(error.message, 'err');
  }
  renderPage();
}

function renderOutfit(S) {
  if (!S) return notReady();
  const outfit = state.outfit;
  const presets = state.outfitPresets || [];
  const productIds = outfit?.productIds || [];
  return h(
    'div',
    { class: 'grid' },
    h(
      'div',
      { class: 'banner' },
      h('b', {}, 'Outfit changes are read-only. '),
      'The bot can read the account look and product ids, but IMVU has no API to change worn products. Change the outfit in the IMVU client.',
    ),
    h(
      'div',
      { class: 'split' },
      card(
        'Current outfit',
        'Read from the IMVU account',
        h(
          'div',
          { class: 'kv' },
          kvRow('Account', outfit?.account ? `${outfit.account.displayName} (@${outfit.account.username})` : '—'),
          kvRow('Look URL', outfit?.lookUrl ? h('a', { href: outfit.lookUrl, target: '_blank', rel: 'noreferrer' }, 'Open look') : '—'),
          kvRow('Product IDs', productIds.length ? productIds.join(', ') : '—'),
          kvRow('Applied status', h('span', { class: 'tag amber' }, 'Read-only — cannot be changed here')),
        ),
        productIds.length
          ? h(
              'div',
              { class: 'list', style: 'margin-top:14px' },
              productIds.map((id) =>
                h(
                  'div',
                  { class: 'list-row' },
                  h('span', { class: 'grow mono' }, id),
                  h(
                    'button',
                    {
                      class: 'btn small',
                      onclick: async () => {
                        try {
                          const result = await api(`/api/imvu/product/${id}`);
                          toast(result.product ? `${result.product.name} by ${result.product.creatorName}` : 'Product not found');
                        } catch (error) {
                          toast(error.message, 'err');
                        }
                      },
                    },
                    'Lookup',
                  ),
                ),
              ),
            )
          : h('p', { class: 'muted', style: 'margin-top:14px' }, 'No product ids were returned for the current look.'),
      ),
      card(
        'Save an outfit preset',
        'Stores product ids for reference only',
        h(
          'form',
          {
            class: 'grid',
            onsubmit: async (event) => {
              event.preventDefault();
              const form = event.target;
              try {
                await api('/api/outfits', { method: 'POST', body: { name: form.elements.name.value, productIds: form.elements.productIds.value, isDefault: form.elements.isDefault.checked } });
                toast('Outfit preset saved (not applied)');
                form.reset();
                await loadOutfit();
              } catch (error) {
                toast(error.message, 'err');
              }
            },
          },
          h('label', { class: 'span2' }, 'Preset name', h('input', { name: 'name', required: true, placeholder: 'Stage look' })),
          h('label', { class: 'span2' }, 'Product ids (comma or space separated)', h('input', { name: 'productIds', required: true, placeholder: '12345 67890' })),
          h('label', { class: 'span2 check' }, h('input', { name: 'isDefault', type: 'checkbox' }), 'Make default'),
          h('div', { class: 'span2' }, h('button', { class: 'btn primary', type: 'submit' }, 'Save outfit')),
        ),
      ),
    ),
    card(
      'Saved outfit presets',
      `${presets.length} preset${presets.length === 1 ? '' : 's'}`,
      presets.length
        ? h(
            'table',
            { class: 'table' },
            h('thead', {}, h('tr', {}, ['Name', 'Product ids', 'Default', ''].map((t) => h('th', {}, t)))),
            h(
              'tbody',
              {},
              presets.map((p) =>
                h(
                  'tr',
                  {},
                  h('td', {}, p.name),
                  h('td', { class: 'mono' }, p.product_ids),
                  h('td', {}, p.is_default ? h('span', { class: 'tag green' }, 'Default') : h('span', { class: 'tag gray' }, '—')),
                  h(
                    'td',
                    { class: 'actions' },
                    h('button', { class: 'btn small danger', onclick: async () => { if (!confirm(`Delete preset “${p.name}”?`)) return; await api(`/api/outfits/${p.id}`, { method: 'DELETE' }); await loadOutfit(); } }, 'Delete'),
                  ),
                ),
              ),
            ),
          )
        : h('p', { class: 'muted' }, 'No outfit presets saved yet.'),
    ),
  );
}

/* ---------------------------------- Position --------------------------------- */

async function loadPositions() {
  try {
    const data = await api('/api/positions');
    state.positions = data.positions || [];
    state.positionLimit = data.limitation;
  } catch (error) {
    toast(error.message, 'err');
  }
  renderPage();
}

function renderPosition(S) {
  if (!S) return notReady();
  return h(
    'div',
    { class: 'grid' },
    h(
      'div',
      { class: 'banner' },
      h('b', {}, 'Avatar positioning is not supported by the IMVU API. '),
      'IMVU exposes no X/Y/Z or rotation control for avatars to third-party clients. You can save named presets here for reference, but applying them is impossible and the bot will not pretend otherwise. Only IMVU room scripts (VIP Live Room alpha) can move a presenter to a seat node, and that is not reachable from this API.',
    ),
    h(
      'div',
      { class: 'split' },
      card(
        'Save a preset',
        'Stored in SQLite; no movement is attempted',
        h(
          'form',
          {
            class: 'form-grid',
            onsubmit: async (event) => {
              event.preventDefault();
              const form = event.target;
              const body = {
                name: form.elements.name.value,
                x: Number(form.elements.x.value || 0),
                y: Number(form.elements.y.value || 0),
                z: Number(form.elements.z.value || 0),
                rotation: Number(form.elements.rotation.value || 0),
                seat: form.elements.seat.value === '' ? null : Number(form.elements.seat.value),
                furnishingId: form.elements.furnishing.value === '' ? null : form.elements.furnishing.value.trim(),
                isDefault: form.elements.isDefault.checked,
              };
              try {
                await api('/api/positions', { method: 'POST', body });
                toast('Preset saved (not applied — IMVU has no positioning API)');
                form.reset();
                await loadPositions();
              } catch (error) {
                toast(error.message, 'err');
              }
            },
          },
          h('label', { class: 'span2' }, 'Preset name', h('input', { name: 'name', placeholder: 'Stage centre', required: true })),
          h('label', {}, 'Position X', h('input', { name: 'x', type: 'number', step: '0.01', value: '0' })),
          h('label', {}, 'Position Y', h('input', { name: 'y', type: 'number', step: '0.01', value: '0' })),
          h('label', {}, 'Position Z', h('input', { name: 'z', type: 'number', step: '0.01', value: '0' })),
          h('label', {}, 'Rotation (degrees)', h('input', { name: 'rotation', type: 'number', step: '1', value: '0' })),
          h('label', {}, 'Seat number (optional)', h('input', { name: 'seat', type: 'number', step: '1' })),
          h('label', {}, 'Furnishing id (optional)', h('input', { name: 'furnishing', type: 'text' })),
          h('label', { class: 'span2 check' }, h('input', { name: 'isDefault', type: 'checkbox' }), 'Make this the default preset'),
          h('div', { class: 'span2 inline' }, h('button', { class: 'btn primary', type: 'submit' }, 'Save position')),
        ),
      ),
      card(
        'Status',
        'Capability report',
        h(
          'div',
          { class: 'kv' },
          kvRow('Position API', h('span', { class: 'tag red' }, 'Unsupported')),
          kvRow('Presets saved', String(state.positions.length)),
          kvRow('Apply behaviour', 'Returns a documented error, never fakes success'),
          kvRow('Alternative', 'IMVU room scripts (seat nodes only)'),
        ),
      ),
    ),
    card(
      'Saved presets',
      `${state.positions.length} preset${state.positions.length === 1 ? '' : 's'}`,
      state.positions.length
        ? h(
            'table',
            { class: 'table' },
            h('thead', {}, h('tr', {}, ['Name', 'X', 'Y', 'Z', 'Rotation', 'Seat', 'Furnishing', 'Default', ''].map((t) => h('th', {}, t)))),
            h(
              'tbody',
              {},
              state.positions.map((p) =>
                h(
                  'tr',
                  {},
                  h('td', {}, p.name),
                  h('td', { class: 'mono' }, String(p.x)),
                  h('td', { class: 'mono' }, String(p.y)),
                  h('td', { class: 'mono' }, String(p.z)),
                  h('td', { class: 'mono' }, `${p.rotation}°`),
                  h('td', {}, p.seat === null ? '—' : String(p.seat)),
                  h('td', { class: 'mono' }, p.furnishing_id || '—'),
                  h('td', {}, p.is_default ? h('span', { class: 'tag green' }, 'Default') : h('span', { class: 'tag gray' }, '—')),
                  h(
                    'td',
                    { class: 'actions' },
                    h(
                      'button',
                      {
                        class: 'btn small',
                        onclick: async () => {
                          const name = prompt('New preset name', p.name);
                          if (!name) return;
                          try {
                            await api(`/api/positions/${p.id}`, { method: 'PATCH', body: { name } });
                            toast('Preset renamed');
                            await loadPositions();
                          } catch (error) {
                            toast(error.message, 'err');
                          }
                        },
                      },
                      'Rename',
                    ),
                    ' ',
                    h('span', { class: 'tag gray' }, 'Reference only'),
                    ' ',
                    h(
                      'button',
                      {
                        class: 'btn small',
                        onclick: async () => {
                          await api(`/api/positions/${p.id}/default`, { method: 'POST' });
                          toast('Default preset updated');
                          await loadPositions();
                        },
                      },
                      'Default',
                    ),
                    ' ',
                    h(
                      'button',
                      {
                        class: 'btn small danger',
                        onclick: async () => {
                          if (!confirm(`Delete preset “${p.name}”?`)) return;
                          await api(`/api/positions/${p.id}`, { method: 'DELETE' });
                          await loadPositions();
                        },
                      },
                      'Delete',
                    ),
                  ),
                ),
              ),
            ),
          )
        : h('p', { class: 'muted' }, 'No presets yet. Save one above.'),
    ),
  );
}

/* ---------------------------------- Welcome ---------------------------------- */

async function loadWelcome() {
  try {
    state.welcome = await api('/api/welcome');
  } catch (error) {
    toast(error.message, 'err');
  }
  renderPage();
}

function renderWelcome(S) {
  if (!S) return notReady();
  const welcome = S.welcome;
  const templates = (state.welcome && state.welcome.templates) || welcome.templates || [];
  const languages = ['en', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'pl', 'tr', 'ru', 'ja', 'ko', 'zh'];
  return h(
    'div',
    { class: 'grid' },
    h(
      'div',
      { class: 'grid cols-3' },
      statCard('Welcome system', welcome.enabled ? 'On' : 'Off', `${welcome.language} · ${welcome.cooldownMinutes} min cooldown`),
      statCard('Greetings sent', String(welcome.stats.greetingsSent), welcome.stats.lastGreetingAt ? `Last ${relTime(welcome.stats.lastGreetingAt)}` : 'None yet'),
      statCard('Skipped', String(welcome.stats.skipped), 'Cooldown or disabled'),
    ),
    h(
      'div',
      { class: 'split' },
      card(
        'Behaviour',
        'Saved immediately',
        h(
          'form',
          {
            class: 'form-grid',
            onsubmit: async (event) => {
              event.preventDefault();
              const form = event.target;
              try {
                await api('/api/settings', {
                  method: 'PATCH',
                  body: {
                    settings: {
                      'welcome.enabled': form.elements.enabled.checked,
                      'welcome.language': form.elements.language.value,
                      'welcome.cooldownMinutes': Number(form.elements.cooldown.value),
                      'welcome.personalize': form.elements.personalize.checked,
                      'welcome.random': form.elements.random.checked,
                      'welcome.useAi': form.elements.useAi.checked,
                    },
                  },
                });
                toast('Welcome settings saved');
              } catch (error) {
                toast(error.message, 'err');
              }
            },
          },
          h('label', { class: 'span2 check' }, h('input', { name: 'enabled', type: 'checkbox', checked: welcome.enabled }), 'Enable automatic welcomes'),
          h(
            'label',
            {},
            'Language',
            h('select', { name: 'language' }, languages.map((code) => h('option', { value: code, selected: welcome.language === code }, code))),
          ),
          h('label', {}, 'Cooldown per visitor (minutes)', h('input', { name: 'cooldown', type: 'number', min: '0', value: welcome.cooldownMinutes })),
          h('label', { class: 'check' }, h('input', { name: 'personalize', type: 'checkbox', checked: welcome.personalize }), 'Use the visitor’s name'),
          h('label', { class: 'check' }, h('input', { name: 'random', type: 'checkbox', checked: welcome.random }), 'Pick a random template'),
          h('label', { class: 'span2 check' }, h('input', { name: 'useAi', type: 'checkbox', checked: welcome.useAi }), 'Let the AI write the welcome (falls back to templates)'),
          h('div', { class: 'span2' }, h('button', { class: 'btn primary', type: 'submit' }, 'Save settings')),
        ),
        h('p', { class: 'muted', style: 'margin-top:12px' }, 'Placeholders: {username}, {displayname}, {room}, {count}, {returning}.'),
      ),
      card(
        'Add a template',
        'Shown at random when it matches the language',
        h(
          'form',
          {
            class: 'grid',
            onsubmit: async (event) => {
              event.preventDefault();
              const form = event.target;
              try {
                await api('/api/welcome/messages', {
                  method: 'POST',
                  body: { language: form.elements.language.value, template: form.elements.template.value },
                });
                form.reset();
                toast('Template added');
                await loadWelcome();
              } catch (error) {
                toast(error.message, 'err');
              }
            },
          },
          h(
            'label',
            {},
            'Language',
            h('select', { name: 'language' }, languages.map((code) => h('option', { value: code }, code))),
          ),
          h('label', {}, 'Message', h('textarea', { name: 'template', placeholder: 'Hey {username}, welcome! Enjoy the music.', required: true, maxlength: '300' })),
          h('button', { class: 'btn primary', type: 'submit' }, 'Add template'),
        ),
      ),
    ),
    card(
      'Templates',
      `${templates.length} total`,
      h(
        'div',
        { class: 'list' },
        templates.map((template) =>
          h(
            'div',
            { class: 'list-row' },
            h('span', { class: 'tag gray' }, template.language),
            h('span', { class: 'grow' }, template.template),
            h(
              'button',
              {
                class: 'btn small',
                onclick: async () => {
                  await api(`/api/welcome/messages/${template.id}`, { method: 'PATCH', body: { enabled: !template.enabled } });
                  await loadWelcome();
                },
              },
              template.enabled ? 'Disable' : 'Enable',
            ),
            h(
              'button',
              {
                class: 'btn small danger',
                onclick: async () => {
                  await api(`/api/welcome/messages/${template.id}`, { method: 'DELETE' });
                  await loadWelcome();
                },
              },
              'Delete',
            ),
          ),
        ),
      ),
    ),
  );
}

/* ------------------------------------- AI ------------------------------------ */

function renderAi(S) {
  if (!S) return notReady();
  const ai = S.ai;
  const cfg = S.settings.ai;
  return h(
    'div',
    { class: 'grid' },
    h(
      'div',
      { class: 'grid cols-4' },
      statCard('AI assistant', ai.enabled ? 'On' : 'Off', `${ai.provider} · ${ai.model}`),
      statCard('Requests', String(ai.requests), `${ai.replies} replies · ${ai.ignored} ignored`),
      statCard('Errors', String(ai.errors), ai.lastError || 'No errors'),
      statCard('Last reply', ai.lastReplyAt ? relTime(ai.lastReplyAt) : '—', ai.configured ? 'Provider configured' : 'No API key'),
    ),
    h(
      'div',
      { class: 'split' },
      card(
        'Provider and behaviour',
        'OpenAI-compatible or local Ollama',
        h(
          'form',
          {
            class: 'form-grid',
            onsubmit: async (event) => {
              event.preventDefault();
              const form = event.target;
              const settingsPatch = {
                'ai.enabled': form.elements.enabled.checked,
                'ai.provider': form.elements.provider.value,
                'ai.baseUrl': form.elements.baseUrl.value,
                'ai.model': form.elements.model.value,
                'ai.temperature': Number(form.elements.temperature.value),
                'ai.chattiness': Number(form.elements.chattiness.value),
                'ai.cooldownMs': Number(form.elements.cooldown.value),
                'ai.rateLimit': Number(form.elements.rateLimit.value),
                'ai.maxContext': Number(form.elements.maxContext.value),
                'ai.language': form.elements.language.value,
                'ai.personality': form.elements.personality.value,
                'ai.systemPrompt': form.elements.systemPrompt.value,
              };
              if (form.elements.apiKey.value.trim()) settingsPatch['ai.apiKey'] = form.elements.apiKey.value.trim();
              try {
                await api('/api/settings', { method: 'PATCH', body: { settings: settingsPatch } });
                toast('AI settings saved');
              } catch (error) {
                toast(error.message, 'err');
              }
            },
          },
          h('label', { class: 'span2 check' }, h('input', { name: 'enabled', type: 'checkbox', checked: cfg.enabled }), 'Enable AI chat in the room'),
          h(
            'label',
            {},
            'Provider',
            h(
              'select',
              { name: 'provider' },
              ['openai', 'ollama', 'none'].map((provider) => h('option', { value: provider, selected: cfg.provider === provider }, provider === 'openai' ? 'OpenAI-compatible' : provider === 'ollama' ? 'Ollama (local)' : 'None')),
            ),
          ),
          h('label', {}, 'Model', h('input', { name: 'model', value: cfg.model, placeholder: 'gpt-4o-mini or llama3.2' })),
          h('label', { class: 'span2' }, 'Base URL', h('input', { name: 'baseUrl', value: cfg.baseUrl, placeholder: 'https://api.openai.com/v1 or http://127.0.0.1:11434' })),
          h('label', { class: 'span2' }, 'API key (leave blank to keep)', h('input', { name: 'apiKey', type: 'password', placeholder: cfg.apiKeyHint || 'sk-…' })),
          h('label', {}, 'Temperature', h('input', { name: 'temperature', type: 'number', step: '0.05', min: '0', max: '2', value: cfg.temperature })),
          h('label', {}, 'Chattiness (0–1)', h('input', { name: 'chattiness', type: 'number', step: '0.05', min: '0', max: '1', value: cfg.chattiness })),
          h('label', {}, 'Per-user cooldown (ms)', h('input', { name: 'cooldown', type: 'number', min: '0', step: '500', value: cfg.cooldownMs })),
          h('label', {}, 'Replies per minute', h('input', { name: 'rateLimit', type: 'number', min: '1', max: '30', value: cfg.rateLimit })),
          h('label', {}, 'Context lines', h('input', { name: 'maxContext', type: 'number', min: '0', max: '40', value: cfg.maxContext })),
          h(
            'label',
            {},
            'Reply language',
            h(
              'select',
              { name: 'language' },
              ['auto', 'en', 'ms'].map((code) => h('option', { value: code, selected: cfg.language === code }, code === 'auto' ? 'Auto (match visitor)' : code === 'ms' ? 'Bahasa Malaysia' : 'English')),
            ),
          ),
          h('label', { class: 'span2' }, 'Personality', h('textarea', { name: 'personality', rows: '3' }, cfg.personality)),
          h('label', { class: 'span2' }, 'System prompt (advanced instructions)', h('textarea', { name: 'systemPrompt', rows: '5' }, cfg.systemPrompt)),
          h('div', { class: 'span2 btn-row' }, h('button', { class: 'btn primary', type: 'submit' }, 'Save AI settings')),
        ),
      ),
      card(
        'Test the provider',
        'Sends one short completion',
        h(
          'form',
          {
            class: 'grid',
            onsubmit: async (event) => {
              event.preventDefault();
              const form = event.target;
              const out = form.querySelector('.test-output');
              out.textContent = 'Testing…';
              try {
                const result = await api('/api/ai/test', { method: 'POST', body: { prompt: form.elements.prompt.value } });
                out.textContent = result.reply;
              } catch (error) {
                out.textContent = `Error: ${error.message}`;
              }
            },
          },
          h('label', {}, 'Prompt', h('input', { name: 'prompt', value: 'Say hello to the room in one short sentence.' })),
          h('button', { class: 'btn', type: 'submit' }, 'Run test'),
          h('div', { class: 'mono-block test-output' }, 'No test run yet.'),
        ),
        h('h3', { style: 'margin:18px 0 8px' }, 'How replies are decided'),
        h(
          'ul',
          { class: 'muted', style: 'margin:0;padding-left:18px;font-size:12.5px;line-height:1.7' },
          h('li', {}, 'Mentions of the bot name or whispers always get a reply (rate limited).'),
          h('li', {}, 'Questions and greetings get a reply only some of the time, based on chattiness.'),
          h('li', {}, 'Plain statements are ignored so the bot does not answer every line.'),
          h('li', {}, 'Per-user cooldown, a 1.5s speaking gap and a per-minute cap stop spam.'),
          h('li', {}, 'Replies are checked against recent lines and regenerated once if duplicated.'),
        ),
        h(
          'button',
          {
            class: 'btn small',
            style: 'margin-top:14px',
            onclick: async () => {
              await api('/api/ai/reset', { method: 'POST' });
              toast('Conversation context cleared');
            },
          },
          'Clear conversation context',
        ),
      ),
    ),
  );
}

/* ----------------------------------- Music ----------------------------------- */

function renderMusic(S) {
  if (!S) return notReady();
  const music = S.music;
  const track = music.track;
  const stream = music.stream;
  return h(
    'div',
    { class: 'grid' },
    h(
      'div',
      { class: 'banner ' + (music.streamHealth?.healthy ? '' : 'blue'), style: music.streamHealth?.healthy ? 'border-color:rgba(61,220,151,.35);background:rgba(61,220,151,.07);color:#c8f7e2' : '' },
      h('b', {}, music.listenerStatus?.connected ? 'Listener connected. ' : 'No listeners connected. '),
      'Radio configured: ' + (music.radioConfigured ? 'yes' : 'no') + '; radio playing: ' + (music.radioPlaying ? 'yes' : 'no') + '; stream healthy: ' + (music.streamHealth?.healthy ? 'yes' : 'no') + '. ' + music.audibleNote,
    ),
    music.lastError
      ? h(
          'div',
          { class: 'banner', style: 'border-color:rgba(255,99,99,.4);background:rgba(255,99,99,.08);color:#ffd7d7' },
          h('b', {}, 'Last music error. '),
          music.lastError,
        )
      : null,
    card(
      'Now playing',
      music.pipeline || 'Playback engine idle',
      h(
        'div',
        { class: 'now' },
        h('div', { class: 'art' }, track && track.thumbnail ? h('img', { src: track.thumbnail, alt: '' }) : icon('i-music')),
        h(
          'div',
          {},
          h('div', { class: 'track-title' }, track ? track.title : 'Nothing playing'),
          h('div', { class: 'track-artist' }, track ? track.artist || (track.isLive ? 'Live stream' : 'Unknown artist') : 'Queue a track to start'),
          h(
            'div',
            { class: 'inline', style: 'margin-top:8px' },
            h('span', { class: `pill ${music.state === 'playing' ? 'ok' : music.state === 'error' ? 'bad' : 'warn'}` }, music.state),
            h('span', { class: 'tag gray' }, `volume ${music.volume}%`),
            h('span', { class: 'tag gray' }, `repeat ${music.repeat}`),
            music.shuffle ? h('span', { class: 'tag gray' }, 'shuffle on') : null,
            track?.requestedBy ? h('span', { class: 'tag gray' }, `by ${track.requestedBy}`) : null,
          ),
          h('div', { class: 'progress' }, h('div', { style: `width:${Math.round((music.progress || 0) * 100)}%` })),
          h(
            'div',
            { class: 'times' },
            h('span', {}, fmtMs(music.positionMs)),
            h('span', {}, track?.durationMs ? fmtMs(track.durationMs) : track?.isLive ? 'LIVE' : '—'),
          ),
          h(
            'div',
            { class: 'controls' },
            actionButton('⏮', 'previous'),
            actionButton(music.state === 'playing' ? '⏸' : '▶', music.state === 'playing' ? 'pause' : 'resume'),
            actionButton('⏭', 'skip'),
            actionButton('⏹', 'stop'),
            actionButton('⇄', 'shuffle'),
            actionButton('↻', 'repeat'),
          ),
          h(
            'div',
            { class: 'vol' },
            h('span', { class: 'muted mono' }, 'VOL'),
            h('input', {
              type: 'range',
              min: '0',
              max: '150',
              value: String(music.volume),
              onchange: async (event) => {
                try {
                  await api('/api/music/action', { method: 'POST', body: { action: 'volume', value: Number(event.target.value) } });
                  toast(`Volume ${event.target.value}%`);
                } catch (error) {
                  toast(error.message, 'err');
                }
              },
            }),
            h('span', { class: 'mono' }, `${music.volume}%`),
          ),
        ),
      ),
    ),
    h(
      'div',
      { class: 'split' },
      card(
        'Queue a track',
        'YouTube, direct audio, radio streams or local files',
        h(
          'form',
          {
            class: 'row',
            onsubmit: async (event) => {
              event.preventDefault();
              const input = event.target.elements.input;
              const button = event.target.querySelector('button');
              button.disabled = true;
              try {
                await api('/api/music/play', { method: 'POST', body: { input: input.value.trim() } });
                input.value = '';
                toast('Added to queue');
              } catch (error) {
                toast(error.message, 'err');
              } finally {
                button.disabled = false;
              }
            },
          },
          h('label', { style: 'flex:1 1 100%' }, 'Song or URL', h('input', { name: 'input', placeholder: 'Song name, https://youtube.com/watch?v=…, or /music/file.mp3', required: true })),
          h('button', { class: 'btn primary', type: 'submit' }, 'Play / queue'),
        ),
        h('p', { class: 'muted', style: 'margin-top:10px' }, 'Playback runs on this server. For IMVU visitors to hear it, the room radio must point at the public stream URL below.'),
        h('h3', { style: 'margin:18px 0 8px' }, 'Stream endpoints'),
        h('div', { class: 'kv' },
          kvRow('Local URL', h('span', { class: 'mono-block' }, stream.localUrl)),
          kvRow('Public URL', h('span', { class: 'mono-block' }, stream.publicUrl)),
          kvRow('Public URL configured', stream.publicUrlConfigured ? h('span', { class: 'tag green' }, 'Yes') : h('span', { class: 'tag amber' }, 'No')),
          kvRow('Stream server', stream.listening ? h('span', { class: 'tag green' }, `Listening :${stream.port}`) : h('span', { class: 'tag red' }, 'Down')),
          kvRow('Listeners', String(stream.listeners)),
          kvRow('Last audio chunk', stream.lastAudioChunkAt ? relTime(stream.lastAudioChunkAt) : '—'),
          kvRow('Stream health', music.streamHealth?.healthy ? h('span', { class: 'tag green' }, 'Healthy') : h('span', { class: 'tag amber' }, 'Not verified')),
          kvRow('Listener status', music.listenerStatus?.connected ? h('span', { class: 'tag green' }, 'Connected') : h('span', { class: 'tag gray' }, 'No listeners')),
        ),
      ),
      card(
        'IMVU integration',
        'Room radio control',
        h(
          'form',
          {
            class: 'grid',
            onsubmit: async (event) => {
              event.preventDefault();
              const mode = event.target.elements.mode.value;
              try {
                await api('/api/music/action', { method: 'POST', body: { action: 'mode', value: mode } });
                toast(`Music mode: ${mode}`);
              } catch (error) {
                toast(error.message, 'err');
              }
            },
          },
          h(
            'label',
            {},
            'Mode',
            h(
              'select',
              { name: 'mode' },
              h('option', { value: 'radio', selected: music.mode === 'radio' }, 'Radio — control the IMVU room radio'),
              h('option', { value: 'local', selected: music.mode === 'local' }, 'Local — engine only, IMVU not touched'),
            ),
          ),
          h('div', { class: 'check' }, h('input', { type: 'checkbox', checked: music.radioPush ? music.radioPush.lastPushedUrl === stream.publicUrl : false, disabled: true }), 'Auto-push stream to the room radio on track change'),
          h('button', { class: 'btn', type: 'submit' }, 'Save mode'),
        ),
        h(
          'div',
          { class: 'kv', style: 'margin-top:14px' },
          kvRow('Radio available', S.imvu.radio.supported ? h('span', { class: 'tag green' }, 'Yes') : h('span', { class: 'tag amber' }, 'No')),
          kvRow('Radio on air', S.imvu.radio.playing ? h('span', { class: 'tag green' }, 'Playing') : h('span', { class: 'tag gray' }, 'Stopped')),
          kvRow('Station URL', S.imvu.radio.stationUrl || '—'),
          kvRow('Last push', music.radioPush?.lastPushedAt ? relTime(music.radioPush.lastPushedAt) : 'Never'),
          music.radioPush?.lastError ? kvRow('Push error', music.radioPush.lastError) : null,
          music.lastError ? kvRow('Player error', music.lastError) : null,
        ),
        h(
          'div',
          { class: 'btn-row', style: 'margin-top:14px' },
          h(
            'button',
            {
              class: 'btn primary',
              onclick: async () => {
                try {
                  await api('/api/music/radio/push', { method: 'POST' });
                  toast('Pushed stream to the IMVU radio');
                } catch (error) {
                  toast(error.message, 'err');
                }
              },
            },
            'Push to IMVU radio',
          ),
          h(
            'button',
            {
              class: 'btn',
              onclick: async () => {
                try {
                  await api('/api/music/radio/start', { method: 'POST' });
                  toast('Radio on air');
                } catch (error) {
                  toast(error.message, 'err');
                }
              },
            },
            'Radio on',
          ),
          h(
            'button',
            {
              class: 'btn',
              onclick: async () => {
                try {
                  await api('/api/music/radio/stop', { method: 'POST' });
                  toast('Radio off');
                } catch (error) {
                  toast(error.message, 'err');
                }
              },
            },
            'Radio off',
          ),
        ),
      ),
    ),
  );
}

function actionButton(label, action) {
  return h(
    'button',
    {
      class: 'btn',
      title: action,
      onclick: async () => {
        try {
          await api('/api/music/action', { method: 'POST', body: { action } });
        } catch (error) {
          toast(error.message, 'err');
        }
      },
    },
    label,
  );
}

/* ----------------------------------- Queue ----------------------------------- */

async function loadPlaylists() {
  try {
    const data = await api('/api/playlists');
    state.playlists = data.playlists || [];
  } catch (error) {
    toast(error.message, 'err');
  }
  renderPage();
}

function renderQueue(S) {
  if (!S) return notReady();
  const queue = S.music.queue || [];
  return h(
    'div',
    { class: 'grid' },
    h(
      'div',
      { class: 'grid cols-3' },
      statCard('Playing', S.music.track ? S.music.track.title : 'Nothing', S.music.track?.artist || ''),
      statCard('Queue', `${S.music.queueLength} / ${S.music.maxQueue ?? 50}`, 'Pending tracks'),
      statCard('Playlists', String(state.playlists.length), 'Saved collections'),
    ),
    card(
      'Upcoming tracks',
      `Order is the play order. The oldest song is removed when the queue is full (limit ${S.music.maxQueue ?? 50}).`,
      queue.length
        ? h(
            'table',
            { class: 'table' },
            h('thead', {}, h('tr', {}, ['#', 'Title', 'Artist', 'Duration', 'Requested by', ''].map((t) => h('th', {}, t)))),
            h(
              'tbody',
              {},
              queue.map((item, index) =>
                h(
                  'tr',
                  {},
                  h('td', { class: 'mono' }, String(index + 1)),
                  h('td', {}, item.title || item.input),
                  h('td', { class: 'muted' }, item.artist || '—'),
                  h('td', { class: 'mono' }, item.duration_ms ? fmtMs(item.duration_ms) : '—'),
                  h('td', { class: 'muted' }, item.requested_by || '—'),
                  h(
                    'td',
                    { class: 'actions' },
                    h(
                      'button',
                      {
                        class: 'btn small danger',
                        onclick: async () => {
                          await api(`/api/music/queue/${item.id}`, { method: 'DELETE' });
                          toast('Removed from queue');
                        },
                      },
                      'Remove',
                    ),
                  ),
                ),
              ),
            ),
          )
        : h('p', { class: 'muted' }, 'The queue is empty. Add a track from the player or below.'),
      h(
        'form',
        {
          class: 'row',
          style: 'margin-top:14px',
          onsubmit: async (event) => {
            event.preventDefault();
            const input = event.target.elements.input;
            try {
              await api('/api/music/play', { method: 'POST', body: { input: input.value.trim() } });
              input.value = '';
              toast('Queued');
            } catch (error) {
              toast(error.message, 'err');
            }
          },
        },
        h('label', { style: 'flex:1 1 100%' }, 'Add a track', h('input', { name: 'input', placeholder: 'Song name or URL', required: true })),
        h('button', { class: 'btn', type: 'submit' }, 'Add'),
      ),
    ),
    card(
      'Playlists',
      'Load a whole playlist into the queue',
      h(
        'form',
        {
          class: 'row',
          onsubmit: async (event) => {
            event.preventDefault();
            const name = event.target.elements.name.value.trim();
            try {
              await api('/api/playlists', { method: 'POST', body: { name } });
              event.target.reset();
              await loadPlaylists();
            } catch (error) {
              toast(error.message, 'err');
            }
          },
        },
        h('label', { style: 'flex:1 1 160px' }, 'New playlist', h('input', { name: 'name', placeholder: 'Chill mix', required: true })),
        h('button', { class: 'btn', type: 'submit' }, 'Create'),
      ),
      h(
        'div',
        { class: 'list', style: 'margin-top:14px' },
        state.playlists.length
          ? state.playlists.map((playlist) =>
              h(
                'div',
                { class: 'card', style: 'padding:14px' },
                h(
                  'div',
                  { class: 'card-head', style: 'margin-bottom:10px' },
                  h('div', {}, h('h2', {}, playlist.name), h('p', {}, `${playlist.items.length} tracks`)),
                  h(
                    'div',
                    { class: 'btn-row' },
                    h(
                      'button',
                      {
                        class: 'btn small',
                        onclick: async () => {
                          try {
                            const result = await api(`/api/playlists/${playlist.id}/load`, { method: 'POST' });
                            toast(`Queued ${result.queued} tracks`);
                          } catch (error) {
                            toast(error.message, 'err');
                          }
                        },
                      },
                      'Load',
                    ),
                    h(
                      'button',
                      {
                        class: 'btn small danger',
                        onclick: async () => {
                          if (!confirm(`Delete playlist “${playlist.name}”?`)) return;
                          await api(`/api/playlists/${playlist.id}`, { method: 'DELETE' });
                          await loadPlaylists();
                        },
                      },
                      'Delete',
                    ),
                  ),
                ),
                playlist.items.length
                  ? h('div', { class: 'list' }, playlist.items.map((item) =>
                      h('div', { class: 'list-row' },
                        h('span', { class: 'grow' }, item.title || item.input),
                        h('button', {
                          class: 'btn small danger',
                          onclick: async () => {
                            await api(`/api/playlists/items/${item.id}`, { method: 'DELETE' });
                            await loadPlaylists();
                          },
                        }, 'Remove'),
                      ),
                    ))
                  : h('p', { class: 'muted' }, 'No tracks yet.'),
                h(
                  'form',
                  {
                    class: 'row',
                    style: 'margin-top:10px',
                    onsubmit: async (event) => {
                      event.preventDefault();
                      const input = event.target.elements.input;
                      try {
                        await api(`/api/playlists/${playlist.id}/items`, { method: 'POST', body: { input: input.value.trim() } });
                        input.value = '';
                        await loadPlaylists();
                      } catch (error) {
                        toast(error.message, 'err');
                      }
                    },
                  },
                  h('label', { style: 'flex:1 1 180px' }, 'Add track', h('input', { name: 'input', placeholder: 'URL or title', required: true })),
                  h('button', { class: 'btn small', type: 'submit' }, 'Add'),
                ),
              ),
            )
          : h('p', { class: 'muted' }, 'No playlists yet.'),
      ),
    ),
  );
}

/* -------------------------------- Room settings ------------------------------- */

async function loadCommands() {
  try {
    const data = await api('/api/commands');
    state.commands = data.commands || [];
  } catch (error) {
    toast(error.message, 'err');
  }
  renderPage();
}

function renderRoom(S) {
  if (!S) return notReady();
  const cfg = S.settings;
  return h(
    'div',
    { class: 'grid' },
    h(
      'div',
      { class: 'split' },
      card(
        'Bot identity',
        'Chat prefix changes apply on the next reconnect',
        h(
          'form',
          {
            class: 'form-grid',
            onsubmit: async (event) => {
              event.preventDefault();
              const form = event.target;
              try {
                await api('/api/settings', {
                  method: 'PATCH',
                  body: {
                    settings: {
                      'bot.name': form.elements.name.value,
                      'bot.prefix': form.elements.prefix.value,
                      'imvu.ownerId': form.elements.ownerId.value,
                    },
                  },
                });
                toast('Bot identity saved');
              } catch (error) {
                toast(error.message, 'err');
              }
            },
          },
          h('label', { class: 'span2' }, 'Bot name (used for AI triggers)', h('input', { name: 'name', value: cfg.bot.name })),
          h('label', {}, 'Command prefix', h('input', { name: 'prefix', value: cfg.bot.prefix, maxlength: '3' })),
          h('label', {}, 'Owner IMVU user id', h('input', { name: 'ownerId', value: cfg.bot.ownerId, placeholder: '123456789' })),
          h('div', { class: 'span2' }, h('button', { class: 'btn primary', type: 'submit' }, 'Save identity')),
        ),
      ),
      card(
        'Room',
        'Bot connects to one room at a time',
        h(
          'form',
          {
            class: 'form-grid',
            onsubmit: async (event) => {
              event.preventDefault();
              const form = event.target;
              try {
                await api('/api/settings', {
                  method: 'PATCH',
                  body: {
                    settings: {
                      'imvu.roomId': form.elements.roomId.value,
                      'imvu.roomName': form.elements.roomName.value,
                      'imvu.autoJoin': form.elements.autoJoin.checked,
                      'imvu.enabled': form.elements.enabled.checked,
                    },
                  },
                });
                toast('Room settings saved. Reconnect to apply a new room.');
              } catch (error) {
                toast(error.message, 'err');
              }
            },
          },
          h('label', { class: 'span2' }, 'Room id', h('input', { name: 'roomId', value: cfg.imvu.roomId, placeholder: '12345678-1' })),
          h('label', { class: 'span2' }, 'Room label', h('input', { name: 'roomName', value: cfg.imvu.roomName, placeholder: 'Main hangout' })),
          h('label', { class: 'check span2' }, h('input', { name: 'autoJoin', type: 'checkbox', checked: cfg.imvu.autoJoin }), 'Join automatically on startup and reconnect'),
          h('label', { class: 'check span2' }, h('input', { name: 'enabled', type: 'checkbox', checked: cfg.imvu.enabled }), 'Enable the IMVU connection'),
          h('div', { class: 'span2' }, h('button', { class: 'btn primary', type: 'submit' }, 'Save room settings')),
        ),
      ),
    ),
    card(
      'Command permissions',
      `Prefix ${cfg.bot.prefix} · visitors only get the roles you allow`,
      h(
        'table',
        { class: 'table' },
        h('thead', {}, h('tr', {}, ['Command', 'Minimum role', ''])),
        h(
          'tbody',
          {},
          state.commands.map((entry) =>
            h(
              'tr',
              {},
              h('td', { class: 'mono' }, `${cfg.bot.prefix}${entry.command}`),
              h(
                'td',
                {},
                h(
                  'select',
                  {
                    onchange: async (event) => {
                      try {
                        await api(`/api/commands/${encodeURIComponent(entry.command)}`, {
                          method: 'PUT',
                          body: { role: event.target.value },
                        });
                        toast('Permission updated');
                      } catch (error) {
                        toast(error.message, 'err');
                      }
                    },
                  },
                  ['everyone', 'moderator', 'owner', 'admin'].map((role) =>
                    h('option', { value: role, selected: entry.role === role }, role),
                  ),
                ),
              ),
              h('td', { class: 'muted' }, entry.role === 'everyone' ? 'All visitors' : entry.role === 'moderator' ? 'Room moderators' : entry.role === 'owner' ? 'Room owner + bot admins' : 'Bot admins'),
            ),
          ),
        ),
      ),
      h('p', { class: 'muted', style: 'margin-top:10px' }, 'Roles follow the room hierarchy: everyone < moderator < owner < admin. Position and configuration commands default to owner.'),
    ),
  );
}

/* ------------------------------------ Logs ----------------------------------- */

async function loadLogs() {
  try {
    const level = $('#logLevel')?.value || 'all';
    const scope = $('#logScope')?.value || 'all';
    const data = await api(`/api/logs?limit=250&level=${encodeURIComponent(level)}&scope=${encodeURIComponent(scope)}`);
    state.logs = data.logs || [];
    state.scopes = data.scopes || [];
  } catch (error) {
    toast(error.message, 'err');
  }
  renderPage();
}

function renderLogs() {
  const levels = ['all', 'debug', 'info', 'warn', 'error'];
  return h(
    'div',
    { class: 'grid' },
    h(
      'div',
      { class: 'card' },
      h(
        'div',
        { class: 'row' },
        h('label', {}, 'Level', h('select', { id: 'logLevel', onchange: () => loadLogs() }, levels.map((l) => h('option', { value: l }, l)))),
        h('label', {}, 'Scope', h('select', { id: 'logScope', onchange: () => loadLogs() }, ['all', ...state.scopes].map((s) => h('option', { value: s }, s)))),
        h('button', { class: 'btn', onclick: () => loadLogs() }, 'Refresh'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: state.autoLogs, onchange: (event) => { state.autoLogs = event.target.checked; } }), 'Auto refresh'),
      ),
    ),
    card(
      'Activity log',
      `${state.logs.length} entries (newest first, max 5000 stored)`,
      h(
        'div',
        {},
        state.logs.length
          ? state.logs.map((entry) =>
              h(
                'div',
                { class: 'log-line' },
                h('span', { class: 'muted mono' }, new Date(entry.ts).toLocaleTimeString()),
                h('span', { class: `lvl ${entry.level}` }, entry.level),
                h('span', { class: 'scope muted' }, entry.scope),
                h('span', {}, entry.message),
              ),
            )
          : h('p', { class: 'muted' }, 'No log entries for this filter.'),
      ),
    ),
  );
}

/* --------------------------------- Configuration ------------------------------ */

async function loadDbInfo() {
  try {
    state.dbInfo = await api('/api/system/db');
  } catch {
    state.dbInfo = null;
  }
  renderPage();
}

function renderConfig(S) {
  if (!S) return notReady();
  return h(
    'div',
    { class: 'grid' },
    h(
      'div',
      { class: 'split' },
      card(
        'Runtime',
        'Read-only view of the running process',
        h(
          'div',
          { class: 'kv' },
          kvRow('Version', S.version),
          kvRow('Environment', S.system.env),
          kvRow('Node', S.system.node),
          kvRow('Uptime', fmtDuration(S.system.uptimeSeconds)),
          kvRow('Memory', `${S.system.memoryMb} MB`),
          kvRow('Data directory', S.system.dataDir),
          kvRow('Dashboard port', String(S.system.dashboardPort)),
          kvRow('SQLite', state.dbInfo ? state.dbInfo.sqlite : '—'),
        ),
      ),
      card(
        'Secrets and security',
        'Values are never printed in the dashboard',
        h(
          'div',
          { class: 'kv' },
          kvRow('IMVU username', S.settings.imvu.username || 'Not set'),
          kvRow('IMVU password', 'Environment only'),
          kvRow('AI API key', S.settings.ai.hasApiKey ? `Stored encrypted (${S.settings.ai.apiKeyHint})` : 'Not set'),
          kvRow('Dashboard auth', 'Session cookie + CSRF token'),
          kvRow('Login rate limit', '8 attempts / 15 min'),
          kvRow('Session lifetime', '12 hours'),
        ),
      ),
    ),
    card(
      'Generate a password hash',
      'For ADMIN_PASSWORD_HASH in your environment file',
      h(
        'form',
        {
          class: 'row',
          onsubmit: async (event) => {
            event.preventDefault();
            const input = event.target.elements.password;
            const out = event.target.querySelector('.hash-out');
            try {
              const result = await api('/api/tools/password-hash', { method: 'POST', body: { password: input.value } });
              out.textContent = result.hash;
            } catch (error) {
              out.textContent = error.message;
            }
          },
        },
        h('label', { style: 'flex:1 1 240px' }, 'New password', h('input', { name: 'password', type: 'password', minlength: '8', required: true })),
        h('button', { class: 'btn', type: 'submit' }, 'Hash'),
        h('div', { class: 'mono-block hash-out', style: 'flex:1 1 100%' }, 'Hash appears here.'),
      ),
    ),
    card(
      'Deployment notes',
      'What the bot can and cannot do',
      h(
        'div',
        { class: 'banner blue' },
        'Music reaches IMVU visitors only through the room radio (web_radio). The stream must be publicly reachable over HTTPS in MP3 format. Run this container behind a reverse proxy with TLS, or set MUSIC_PUBLIC_STREAM_URL to a public HTTPS URL that forwards to the stream port.',
      ),
      h(
        'p',
        { class: 'muted', style: 'margin-top:12px' },
        'Avatar movement, outfit changes and 3D rendering are not available through the IMVU API. The Position page stores presets only and never claims the avatar moved.',
      ),
    ),
    card(
      'Maintenance',
      'These actions affect the live bot',
      h(
        'div',
        { class: 'btn-row' },
        h(
          'button',
          {
            class: 'btn',
            onclick: async () => {
              try {
                await api('/api/imvu/reconnect', { method: 'POST' });
                toast('Reconnect requested');
              } catch (error) {
                toast(error.message, 'err');
              }
            },
          },
          'Reconnect IMVU',
        ),
        h(
          'button',
          {
            class: 'btn',
            onclick: async () => {
              await api('/api/ai/reset', { method: 'POST' });
              toast('AI context cleared');
            },
          },
          'Clear AI context',
        ),
        h(
          'button',
          {
            class: 'btn danger',
            onclick: async () => {
              try {
                await api('/api/music/action', { method: 'POST', body: { action: 'stop' } });
                toast('Music stopped');
              } catch (error) {
                toast(error.message, 'err');
              }
            },
          },
          'Stop music',
        ),
      ),
    ),
  );
}

/* ---------------------------------- App shell --------------------------------- */

/* ------------------------------- Visitors ---------------------------------- */

async function loadVisitors() {
  try {
    const data = await api('/api/visitors');
    state.visitors = data.visitors || [];
    state.visitorDetail = null;
  } catch (error) {
    toast(error.message, 'err');
  }
  renderPage();
}

async function loadVisitorDetail(userId) {
  try {
    state.visitorDetail = await api(`/api/visitors/${encodeURIComponent(userId)}`);
  } catch (error) {
    toast(error.message, 'err');
  }
  renderPage();
}

function renderVisitors(S) {
  if (!S) return notReady();
  const present = S.imvu.participants || [];
  const returning = state.visitors.filter((v) => v.visits > 1).length;
  const detail = state.visitorDetail;
  return h(
    'div',
    { class: 'grid' },
    h(
      'div',
      { class: 'grid cols-3' },
      statCard('Known visitors', String(state.visitors.length), 'Stored visitor profiles'),
      statCard('Returning', String(returning), 'More than one visit'),
      statCard('In the room now', String(present.length), S.imvu.room.joined ? S.imvu.room.name : 'Bot is not in a room'),
    ),
    h(
      'div',
      { class: 'split' },
      card(
        'Present now',
        'Live participant list from the IMVU room',
        present.length
          ? h(
              'div',
              { class: 'list' },
              present.map((p) =>
                h(
                  'div',
                  { class: 'list-row' },
                  h('span', { class: 'grow' }, p.displayName || p.username || p.userId),
                  h('span', { class: 'tag gray' }, p.seatNumber !== null ? `seat ${p.seatNumber}` : 'standing'),
                  h('span', { class: 'mono muted' }, p.userId),
                ),
              ),
            )
          : h('p', { class: 'muted' }, 'No participants are visible.'),
      ),
      detail
        ? card(
            'Visitor profile',
            `${detail.visitor.display_name || detail.visitor.username || detail.visitor.user_id}`,
            h(
              'div',
              { class: 'kv' },
              kvRow('User id', detail.visitor.user_id),
              kvRow('Username', detail.visitor.username || '—'),
              kvRow('Visits', String(detail.visitor.visits)),
              kvRow('First seen', relTime(detail.visitor.first_seen)),
              kvRow('Last seen', relTime(detail.visitor.last_seen)),
              kvRow('Last greeted', detail.visitor.last_greeted_at ? relTime(detail.visitor.last_greeted_at) : 'Never'),
            ),
            h(
              'div',
              { class: 'list', style: 'margin-top:10px' },
              (detail.events || []).map((event) =>
                h(
                  'div',
                  { class: 'list-row' },
                  h('span', { class: 'tag gray' }, event.type),
                  h('span', { class: 'grow' }, event.detail || '—'),
                  h('span', { class: 'muted mono' }, relTime(event.created_at)),
                ),
              ),
              (detail.events || []).length === 0 ? h('p', { class: 'muted' }, 'No events recorded yet.') : null,
            ),
            h(
              'button',
              { class: 'btn small', style: 'margin-top:10px', onclick: () => { state.visitorDetail = null; renderPage(); } },
              'Close profile',
            ),
          )
        : card(
            'No profile selected',
            'Choose a visitor to inspect their history',
            h('p', { class: 'muted' }, 'Visit history is recorded when a visitor joins or leaves the room.'),
          ),
    ),
    card(
      'Visitor profiles',
      'Stored in SQLite and kept across restarts',
      h(
        'table',
        { class: 'table' },
        h('thead', {}, h('tr', {}, ['Visitor', 'Visits', 'First seen', 'Last seen', ''])),
        h(
          'tbody',
          {},
          state.visitors.map((visitor) =>
            h(
              'tr',
              {},
              h(
                'td',
                {},
                h('strong', {}, visitor.display_name || visitor.username || visitor.user_id),
                h('span', { class: 'mono muted' }, ` ${visitor.user_id}`),
              ),
              h('td', {}, String(visitor.visits)),
              h('td', { class: 'muted' }, relTime(visitor.first_seen)),
              h('td', { class: 'muted' }, relTime(visitor.last_seen)),
              h(
                'td',
                {},
                h('button', { class: 'btn small', onclick: () => loadVisitorDetail(visitor.user_id) }, 'View'),
              ),
            ),
          ),
        ),
      ),
      state.visitors.length === 0 ? h('p', { class: 'muted' }, 'No visitors recorded yet.') : null,
    ),
  );
}

/* --------------------------------- Inbox ----------------------------------- */

async function loadInbox() {
  try {
    const data = await api('/api/imvu/conversations');
    state.inbox.threads = data.threads || [];
    state.inbox.open = data.open || [];
  } catch (error) {
    toast(error.message, 'err');
  }
  renderPage();
}

async function openConversation(id) {
  try {
    const data = await api(`/api/imvu/conversations/${encodeURIComponent(id)}`);
    state.activeConversation = id;
    state.inbox.messages = data.messages || [];
    state.inbox.threads = state.inbox.threads.map((thread) =>
      thread.conversation_id === id ? { ...thread, messages: thread.messages } : thread,
    );
  } catch (error) {
    toast(error.message, 'err');
  }
  renderPage();
}

function renderInbox(S) {
  if (!S) return notReady();
  const active = state.activeConversation;
  const threads = state.inbox.threads;
  return h(
    'div',
    { class: 'grid' },
    h(
      'div',
      { class: 'grid cols-3' },
      statCard('Conversations', String(threads.length), 'Stored IM threads'),
      statCard('Open now', String(state.inbox.open.length), 'Live IM conversations'),
      statCard('IM replies', S.ai.enabled ? 'On' : 'Off', 'AI answers private messages while enabled'),
    ),
    h(
      'div',
      { class: 'split' },
      card(
        'Conversations',
        'Private and group messages received by the bot',
        threads.length
          ? h(
              'div',
              { class: 'list' },
              threads.map((thread) =>
                h(
                  'button',
                  {
                    class: `btn ghost small ${active === thread.conversation_id ? 'active' : ''}`,
                    style: 'text-align:left',
                    onclick: () => openConversation(thread.conversation_id),
                  },
                  h('strong', {}, thread.author || thread.user_id),
                  h('span', { class: 'muted' }, ` · ${thread.messages} messages · ${relTime(thread.created_at)}`),
                  h('div', { class: 'muted' }, thread.content.slice(0, 90)),
                ),
              ),
            )
          : h('p', { class: 'muted' }, 'No private messages yet. IM the bot account in IMVU to start a thread.'),
      ),
      card(
        active ? `Conversation ${active}` : 'No conversation selected',
        active ? 'Replies are sent as a normal IM from the bot account' : 'Select a thread to read it',
        active
          ? h(
              'div',
              {},
              h(
                'div',
                { class: 'list', style: 'max-height:340px;overflow:auto' },
                state.inbox.messages.map((message) =>
                  h(
                    'div',
                    { class: 'list-row' },
                    h('span', { class: `tag ${message.direction === 'out' ? 'blue' : 'gray'}` }, message.direction === 'out' ? 'bot' : 'visitor'),
                    h('span', { class: 'grow' }, message.content),
                    h('span', { class: 'muted mono' }, relTime(message.created_at)),
                  ),
                ),
              ),
              h(
                'form',
                {
                  class: 'grid',
                  style: 'margin-top:10px',
                  onsubmit: async (event) => {
                    event.preventDefault();
                    const input = event.target.elements.text;
                    const text = input.value.trim();
                    if (!text) return;
                    try {
                      const result = await api(`/api/imvu/conversations/${encodeURIComponent(active)}/reply`, {
                        method: 'POST',
                        body: { text },
                      });
                      state.inbox.messages = result.messages || state.inbox.messages;
                      input.value = '';
                      toast('Reply sent');
                      renderPage();
                    } catch (error) {
                      toast(error.message, 'err');
                    }
                  },
                },
                h('label', {}, 'Reply', h('textarea', { name: 'text', rows: '3', maxlength: '900', placeholder: 'Type a private reply…' })),
                h('button', { class: 'btn primary', type: 'submit' }, 'Send IM'),
              ),
            )
          : h('p', { class: 'muted' }, 'The bot only keeps threads it has received. It cannot start a new IM to an arbitrary user id.'),
      ),
    ),
  );
}

/* -------------------------------- AI memory -------------------------------- */

async function loadMemory() {
  try {
    const data = await api('/api/ai/memory');
    state.memories = data.memories || [];
    state.memoryUsers = data.users || [];
  } catch (error) {
    toast(error.message, 'err');
  }
  renderPage();
}

function renderMemory(S) {
  if (!S) return notReady();
  return h(
    'div',
    { class: 'grid' },
    h(
      'div',
      { class: 'grid cols-3' },
      statCard('Memory entries', String(state.memories.length), 'Recent private-chat lines'),
      statCard('Remembered visitors', String(state.memoryUsers.length), 'People the AI can recognise'),
      statCard('AI', S.ai.enabled ? 'On' : 'Off', `${S.ai.provider} · ${S.ai.model}`),
    ),
    card(
      'Remembered visitors',
      'Each visitor keeps a short private-chat history that is added to the AI prompt',
      h(
        'table',
        { class: 'table' },
        h('thead', {}, h('tr', {}, ['Visitor', 'Entries', 'Last update', ''])),
        h(
          'tbody',
          {},
          state.memoryUsers.map((user) =>
            h(
              'tr',
              {},
              h(
                'td',
                {},
                h('strong', {}, user.username || user.user_id),
                h('span', { class: 'mono muted' }, ` ${user.user_id}`),
              ),
              h('td', {}, String(user.entries)),
              h('td', { class: 'muted' }, relTime(user.last_seen)),
              h(
                'td',
                {},
                h(
                  'button',
                  {
                    class: 'btn small',
                    onclick: async () => {
                      if (!confirm(`Clear memory for ${user.username || user.user_id}?`)) return;
                      try {
                        await api(`/api/ai/memory/user/${encodeURIComponent(user.user_id)}`, { method: 'DELETE' });
                        toast('Memory cleared');
                        loadMemory();
                      } catch (error) {
                        toast(error.message, 'err');
                      }
                    },
                  },
                  'Forget',
                ),
              ),
            ),
          ),
        ),
      ),
      state.memoryUsers.length === 0 ? h('p', { class: 'muted' }, 'The assistant has no stored visitor memory yet.') : null,
    ),
    card(
      'Recent memory entries',
      'Newest first. These lines are included only in private replies to that visitor.',
      h(
        'table',
        { class: 'table' },
        h('thead', {}, h('tr', {}, ['Visitor', 'Content', 'When', ''])),
        h(
          'tbody',
          {},
          state.memories.slice(0, 100).map((memory) =>
            h(
              'tr',
              {},
              h('td', { class: 'mono' }, memory.username || memory.user_id),
              h('td', {}, memory.content),
              h('td', { class: 'muted' }, relTime(memory.created_at)),
              h(
                'td',
                {},
                h(
                  'button',
                  {
                    class: 'btn small',
                    onclick: async () => {
                      try {
                        await api(`/api/ai/memory/${memory.id}`, { method: 'DELETE' });
                        loadMemory();
                      } catch (error) {
                        toast(error.message, 'err');
                      }
                    },
                  },
                  'Delete',
                ),
              ),
            ),
          ),
        ),
      ),
      h(
        'div',
        { class: 'btn-row', style: 'margin-top:10px' },
        h(
          'button',
          {
            class: 'btn',
            onclick: async () => {
              if (!confirm('Clear all AI memory? This cannot be undone.')) return;
              try {
                await api('/api/ai/memory', { method: 'DELETE' });
                toast('All memory cleared');
                loadMemory();
              } catch (error) {
                toast(error.message, 'err');
              }
            },
          },
          'Clear all memory',
        ),
      ),
    ),
  );
}

/* ------------------------------- Diagnostics -------------------------------- */

async function loadDiagnostics() {
  try {
    const [db, health] = await Promise.all([api('/api/system/db'), fetch('/healthz').then((r) => r.json())]);
    state.diagnostics = { db, health };
  } catch (error) {
    toast(error.message, 'err');
  }
  renderPage();
}

function renderDiagnostics(S) {
  if (!S) return notReady();
  const diag = state.diagnostics || {};
  const caps = S.imvu.capabilities || {};
  const checks = [
    ['IMVU connection', S.imvu.state === 'online', S.imvu.state === 'online' ? 'Connected' : S.imvu.lastError || S.imvu.state],
    ['Room joined', Boolean(S.imvu.room.joined), S.imvu.room.joined ? S.imvu.room.name || S.imvu.room.id : 'Not in a room'],
    ['Bot present', Boolean(S.imvu.presence && S.imvu.presence.inRoom), 'Confirmed from the participant list'],
    ['AI provider', Boolean(S.ai.configured || S.ai.provider === 'ollama'), S.ai.lastError || `${S.ai.provider} · ${S.ai.requests} requests`],
    ['Music stream', Boolean(S.music.stream && S.music.stream.listening), S.music.stream?.publicUrl || 'Stream not listening'],
    ['Room radio', Boolean(S.music.imvuRadio && S.music.imvuRadio.supported), S.music.imvuRadio?.stationUrl || 'No radio in this room'],
    ['Database', Boolean(diag.db), diag.db ? `SQLite ${diag.db.sqlite} · ${diag.db.file}` : 'Not checked'],
    ['Health endpoint', Boolean(diag.health && diag.health.ok), diag.health ? `ok · uptime ${fmtDuration(diag.health.uptime)}` : 'Not checked'],
  ];
  return h(
    'div',
    { class: 'grid' },
    h(
      'div',
      { class: 'grid cols-4' },
      statCard('Uptime', fmtDuration(S.system.uptimeSeconds), S.system.startedAt),
      statCard('Memory', `${S.system.memoryMb} MB`, `Node ${S.system.node}`),
      statCard('Environment', S.system.env, `Port ${S.system.dashboardPort}`),
      statCard('Data directory', S.system.dataDir.split(/[\\/]/).pop() || S.system.dataDir, S.system.dataDir),
    ),
    card(
      'Health checks',
      'Live checks from the running process',
      h(
        'div',
        { class: 'list' },
        checks.map(([label, ok, detail]) =>
          h(
            'div',
            { class: 'list-row' },
            h('span', { class: `tag ${ok ? 'green' : 'red'}` }, ok ? 'ok' : 'check'),
            h('span', { class: 'grow' }, label),
            h('span', { class: 'muted mono' }, String(detail)),
          ),
        ),
      ),
    ),
    card(
      'IMVU capabilities',
      'What the platform actually allows this bot to do',
      h(
        'table',
        { class: 'table' },
        h('thead', {}, h('tr', {}, ['Capability', 'Status', 'Detail'])),
        h(
          'tbody',
          {},
          Object.entries(caps).map(([name, entry]) =>
            h(
              'tr',
              {},
              h('td', { class: 'mono' }, name),
              h('td', {}, h('span', { class: tagClassForCapability(entry.status) }, entry.label)),
              h('td', { class: 'muted' }, entry.detail),
            ),
          ),
        ),
      ),
    ),
    card(
      'Errors',
      'Last error from each subsystem',
      h(
        'div',
        { class: 'kv' },
        kvRow('IMVU', S.imvu.lastError || 'None'),
        kvRow('AI', S.ai.lastError || 'None'),
        kvRow('Music', S.music.radioPush?.lastError || 'None'),
        kvRow('Welcome', S.welcome.stats?.lastError || 'None'),
      ),
    ),
  );
}

function navigate(page) {
  const target = PAGES.find((p) => p.id === page) ? page : 'overview';
  state.page = target;
  location.hash = target;
  scrollToTop();
  renderNav();
  renderPage();
  const config = PAGES.find((p) => p.id === target);
  if (config && config.enter) config.enter();
}

function renderNav() {
  const nav = $('#nav');
  nav.replaceChildren(
    ...PAGES.map((page) =>
      h(
        'button',
        { class: page.id === state.page ? 'active' : '', onclick: () => navigate(page.id), title: page.label },
        icon(page.icon),
        h('span', {}, page.label),
      ),
    ),
  );
  const page = PAGES.find((p) => p.id === state.page);
  $('#pageTitle').textContent = page.label;
  $('#pageSub').textContent = page.sub;
}

function renderPage() {
  const page = PAGES.find((p) => p.id === state.page) || PAGES[0];
  $('#view').replaceChildren(page.render(state.status));
  state.lastRender = Date.now();
}

function scrollToTop() {
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function updateChrome() {
  const S = state.status;
  if (!S) return;
  const imvu = S.imvu;
  const online = imvu.state === 'online';
  const cls = online ? 'ok' : imvu.state === 'error' || imvu.state === 'unconfigured' ? 'bad' : 'warn';
  $('#connPill').className = `pill ${cls}`;
  $('#connPill').textContent = online ? `Online · ${imvu.room.name || imvu.room.id || 'room'}` : imvu.state;
  $('#sideDot').className = `dot ${online ? 'online' : imvu.state === 'error' ? 'off' : 'warn'}`;
  $('#sideState').textContent = online ? `In ${imvu.room.name || imvu.room.id}` : imvu.state;
  $('#uptime').textContent = `up ${fmtDuration(S.system.uptimeSeconds)}`;
  $('#brandName').textContent = S.settings.bot.name || 'Room Assistant';
  $('#brandMark').textContent = (S.settings.bot.name || 'R').slice(0, 1).toUpperCase();
}

function setStatus(data) {
  state.status = data;
  updateChrome();
  const active = document.activeElement;
  const editing = active && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName) && $('#view').contains(active);
  const page = state.page;
  if (!editing && Date.now() - state.lastRender > 900) {
    if (['overview', 'connection', 'avatar', 'music', 'config'].includes(page)) renderPage();
    else if (page === 'logs' && state.autoLogs) loadLogs();
  }
}

function connectSocket() {
  if (state.socket) state.socket.close();
  const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
  const socket = new WebSocket(`${protocol}://${location.host}/ws`);
  state.socket = socket;
  socket.onmessage = (event) => {
    try {
      const payload = JSON.parse(event.data);
      if (payload.type === 'status' && payload.data) setStatus(payload.data);
    } catch {
      /* ignore malformed frames */
    }
  };
  socket.onclose = () => {
    state.socket = null;
    setTimeout(() => {
      if (!$('#shell').classList.contains('hidden')) connectSocket();
    }, 4000);
  };
}

function showLogin() {
  $('#login').classList.remove('hidden');
  $('#shell').classList.add('hidden');
  if (state.socket) {
    state.socket.close();
    state.socket = null;
  }
}

async function showDashboard() {
  $('#login').classList.add('hidden');
  $('#shell').classList.remove('hidden');
  renderNav();
  navigate(location.hash.replace('#', '') || 'overview');
  connectSocket();
  try {
    const status = await api('/api/status');
    setStatus(status);
  } catch {
    /* socket will deliver status */
  }
}

async function boot() {
  $('#loginForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.target;
    $('#loginError').textContent = '';
    try {
      const result = await api('/api/auth/login', {
        method: 'POST',
        body: { username: form.elements.username.value, password: form.elements.password.value },
        headers: {},
      });
      state.csrf = result.csrf;
      form.reset();
      await showDashboard();
    } catch (error) {
      $('#loginError').textContent = error.message;
    }
  });

  $('#logout').addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {
      /* ignore */
    }
    state.csrf = null;
    showLogin();
  });

  window.addEventListener('hashchange', () => {
    const page = location.hash.replace('#', '');
    if (page && page !== state.page && PAGES.some((p) => p.id === page)) navigate(page);
  });

  try {
    const session = await api('/api/auth/session');
    if (session.authenticated) {
      state.csrf = session.csrf;
      await showDashboard();
    } else {
      showLogin();
    }
  } catch {
    showLogin();
  }
}

boot();
