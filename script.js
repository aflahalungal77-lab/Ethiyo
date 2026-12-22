/* Ethiyo — browser client. Pairing and journey data are handled by server-side Edge Functions. */
const SUPABASE_URL = 'https://xuzqugbevzrmloqrjmyo.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_wr7RTh1UFOQyY_ex2wFT6A_suMOqrW9';

const $ = (id) => document.getElementById(id);
let selectedRole = 'traveller';
let supabase = null;
let activeSession = null;
let watchId = null;
let map = null;
let marker = null;
let updates = [];\nlet pollTimer = null;\nlet lastLocationSentAt = 0;

function setStatus(message, error = true) {
  $('pairStatus').textContent = message;
  $('pairStatus').style.color = error ? '#a34c38' : '#39734e';
}
function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
function initMap() {
  if (map || !window.L) return;
  map = L.map('map', { zoomControl: true }).setView([10.8505, 76.2711], 7);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors'
  }).addTo(map);
}
function renderUpdates() {
  $('updateCount').textContent = updates.length + (updates.length === 1 ? ' update' : ' updates');
  $('updatesList').innerHTML = updates.length ? updates.map(item =>
    '<article class="update-item"><b>' + escapeHTML(item.message) + '</b><time>' +
    new Date(item.created_at).toLocaleString() + '</time></article>'
  ).join('') : '<p class="empty-state">Updates will appear here.</p>';
}
function showWorkspace(role) {
  $('pairingPanel').hidden = true;
  $('workspace').hidden = false;
  $('travellerControls').hidden = role !== 'traveller';
  $('roleLabel').textContent = role === 'traveller' ? 'TRAVELLER MODE' : 'VIEWER MODE';
  $('workspaceTitle').textContent = role === 'traveller' ? 'Your journey' : 'Following a journey';
  initMap();
  setTimeout(() => map && map.invalidateSize(), 100);
}
async function invokeFunction(name, body) {
  if (!supabase) throw new Error('Supabase client is not available.');
  const { data, error } = await supabase.functions.invoke('ethiyo-api', { body: { ...body, action: name } });
  if (error) throw error;
  if (data?.error) throw new Error(data.error);
  return data;
}

function syncRoleFields() {
  const isTraveller = selectedRole === 'traveller';
  $('pinInput').hidden = isTraveller;
  $('pinInput').previousElementSibling.hidden = isTraveller;
  $('pinHelp').textContent = isTraveller
    ? 'We’ll create a one-time code for you to share privately with your viewer.'
    : 'Enter the one-time code shared by the traveller.';
}
syncRoleFields();

document.querySelectorAll('.role-option').forEach(button => {
  button.addEventListener('click', () => {
    selectedRole = button.dataset.role;
    document.querySelectorAll('.role-option').forEach(item => item.classList.toggle('active', item === button));
    $('pinHelp').textContent = selectedRole === 'traveller'
      ? 'Create a journey code and share it privately with the viewer.'
      : 'Enter the one-time code shared by the traveller.';
  });
});

$('pinInput').addEventListener('input', event => {
  event.target.value = event.target.value.replace(/\D/g, '').slice(0, 6);
});

$('pairBtn').addEventListener('click', async () => {
  const displayName = $('displayName').value.trim();
  const pin = $('pinInput').value.trim();
  if (!displayName) return setStatus('Please enter your name.');
  if (!/^\d{6}$/.test(pin)) return setStatus('Enter a valid 6-digit pairing code.');
  if (!supabase) return setStatus('Connection is not ready. Refresh the page and try again.');
  $('pairBtn').disabled = true;
  $('pairBtn').textContent = 'Connecting…';
  setStatus('', false);
  try {
    const data = selectedRole === 'traveller'\n      ? await invokeFunction('create', { display_name: displayName })\n      : await invokeFunction('join', { display_name: displayName, pin });
    if (!data?.session_token || !data?.journey_id) throw new Error('The server response was incomplete.');
    activeSession = { token: data.session_token, journeyId: data.journey_id, role: selectedRole };\n    if (selectedRole === 'traveller' && data.pin) {\n      alert('Your one-time Ethiyo code is: ' + data.pin + '\\nShare it privately with the person following your journey. It expires in 10 minutes.');\n    }
    sessionStorage.setItem('ethiyo_session', JSON.stringify(activeSession));
    showWorkspace(selectedRole);
    $('journeyStatus').textContent = 'Connected — waiting for journey activity';
    await refreshJourney();\n    if (pollTimer) clearInterval(pollTimer);\n    pollTimer = setInterval(refreshJourney, 8000);
  } catch (error) {
    setStatus(error.message || 'Could not connect. Please try again.');
  } finally {
    $('pairBtn').disabled = false;
    $('pairBtn').innerHTML = 'Continue <span>→</span>';
  }
});

async function refreshJourney() {
  if (!activeSession) return;
  try {
    const data = await invokeFunction('snapshot', { session_token: activeSession.token });
    updates = Array.isArray(data.updates) ? data.updates : [];
    renderUpdates();
    if (data.location && Number.isFinite(data.location.latitude) && Number.isFinite(data.location.longitude)) {
      updateMap(data.location.latitude, data.location.longitude);
      $('journeyStatus').textContent = 'Location received';
      $('lastUpdated').textContent = 'Updated ' + new Date(data.location.recorded_at).toLocaleTimeString();
    }
  } catch (error) {
    console.warn('Journey refresh:', error);
  }
}
function updateMap(lat, lng) {
  initMap();
  if (!map) return;
  const point = [lat, lng];
  if (!marker) marker = L.marker(point).addTo(map);
  else marker.setLatLng(point);
  map.setView(point, 15);
}
async function sendUpdate(message) {
  if (!activeSession || activeSession.role !== 'traveller') return;
  await invokeFunction('update', { session_token: activeSession.token, message });
  await refreshJourney();
}
document.querySelectorAll('[data-update]').forEach(button => button.addEventListener('click', () => {
  sendUpdate(button.dataset.update).catch(error => alert(error.message || 'Update could not be sent.'));
}));
$('updateForm').addEventListener('submit', async event => {
  event.preventDefault();
  const message = $('updateText').value.trim();
  if (!message) return;
  try { await sendUpdate(message); $('updateText').value = ''; }
  catch (error) { alert(error.message || 'Update could not be sent.'); }
});

$('locationBtn').addEventListener('click', () => {
  if (!activeSession || activeSession.role !== 'traveller') return;
  if (!navigator.geolocation) return alert('Location is not supported by this browser.');
  if (watchId !== null) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
    $('locationBtn').textContent = 'Start sharing location';
    $('journeyStatus').textContent = 'Location sharing paused';
    return;
  }
  $('locationBtn').textContent = 'Stop sharing location';
  $('journeyStatus').textContent = 'Requesting location permission…';
  watchId = navigator.geolocation.watchPosition(async position => {
    const { latitude, longitude, accuracy } = position.coords;\n    const now = Date.now();\n    if (now - lastLocationSentAt < 12000) return;\n    lastLocationSentAt = now;
    updateMap(latitude, longitude);
    $('journeyStatus').textContent = 'Sharing your location';
    $('lastUpdated').textContent = 'Updated ' + new Date(position.timestamp).toLocaleTimeString();
    try {
      await invokeFunction('location', {
        session_token: activeSession.token, latitude, longitude, accuracy_m: accuracy
      });
    } catch (error) {
      console.warn('Location upload failed:', error);
      $('journeyStatus').textContent = 'Location captured — upload pending';
    }
  }, error => {
    $('journeyStatus').textContent = 'Location unavailable';
    alert(error.message || 'Please check location permission.');
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
    $('locationBtn').textContent = 'Start sharing location';
  }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 });
});

$('endBtn').addEventListener('click', () => {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  sessionStorage.removeItem('ethiyo_session');
  activeSession = null;
  updates = [];
  $('workspace').hidden = true;
  $('pairingPanel').hidden = false;
  $('pinInput').value = '';
  $('journeyStatus').textContent = 'Disconnected';
});

let installPrompt = null;
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
  $('installBtn').hidden = false;
});
$('installBtn').addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $('installBtn').hidden = true;
});

window.addEventListener('load', () => {
  if (window.supabase?.createClient) {
    supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    });
  }
  try {
    const saved = JSON.parse(sessionStorage.getItem('ethiyo_session') || 'null');
    if (saved?.token && saved?.journeyId && ['traveller','viewer'].includes(saved.role)) {
      activeSession = saved;
      showWorkspace(saved.role);
      refreshJourney();
      setInterval(refreshJourney, 8000);
    }
  } catch { sessionStorage.removeItem('ethiyo_session'); }
});