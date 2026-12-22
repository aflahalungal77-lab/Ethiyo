/* Keep app variables private and avoid collisions with the Supabase CDN global. */
(() => {
/* Ethiyo — consent-based journey sharing PWA. */
const SUPABASE_URL = 'https://xuzqugbevzrmloqrqmyo.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_wr7RTh1UFOQyY_ex2wFT6A_suMOqrW9';
const $ = id => document.getElementById(id);

let supabase = null;
let selectedRole = 'traveller';
let activeSession = null;
let watchId = null;
let map = null;
let marker = null;
let pollTimer = null;
let lastLocationSentAt = 0;
let updates = [];
let generatedPinValue = '';


function setStatus(message, error = true) {
  $('pairStatus').textContent = message;
  $('pairStatus').style.color = error ? '#a34c38' : '#39734e';
}
function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
function syncRoleFields() {
  const traveller = selectedRole === 'traveller';
  $('pinInput').hidden = traveller;
  $('pinInput').previousElementSibling.hidden = traveller;
  $('pinHelp').textContent = traveller
    ? 'We’ll create a one-time PIN for you to share with your viewer.'
    : 'Enter the 6-digit PIN shared by the traveller.';
  $('pairBtn').innerHTML = traveller ? 'Create journey <span>→</span>' : 'Join journey <span>→</span>';
}
let leafletPromise = null;
function ensureLeaflet() {
  if (window.L) return Promise.resolve();
  if (leafletPromise) return leafletPromise;
  leafletPromise = new Promise((resolve, reject) => {
    if (!document.querySelector('link[data-leaflet-css]')) {
      const css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
      css.dataset.leafletCss = 'true';
      document.head.appendChild(css);
    }
    const script = document.createElement('script');
    script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    script.onload = resolve;
    script.onerror = () => { leafletPromise = null; reject(new Error('Map library could not load. Check your connection.')); };
    document.head.appendChild(script);
  });
  return leafletPromise;
}
async function initMap() {
  if (map) return map;
  await ensureLeaflet();
  if (!map) {
    map = L.map('map').setView([10.8505, 76.2711], 7);
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19,
      attribution: 'Tiles &copy; Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community'
    }).addTo(map);
  }
  return map;
}
async function updateMap(lat, lng) {
  await initMap();
  if (!map) return;
  const point = [lat, lng];
  if (!marker) marker = L.marker(point).addTo(map);
  else marker.setLatLng(point);
  map.setView(point, 15);
}
function renderUpdates() {
  $('updateCount').textContent = updates.length + (updates.length === 1 ? ' update' : ' updates');
  $('updatesList').innerHTML = updates.length ? updates.map(item =>
    '<article class="update-item"><b>' + escapeHTML(item.message) + '</b><time>' +
    new Date(item.created_at).toLocaleString() + '</time></article>'
  ).join('') : '<p class="empty-state">Updates will appear here.</p>';
}
function showWorkspace(role) {
  $('homeScreen').hidden = true;
  $('connectScreen').hidden = true;
  $('codeScreen').hidden = true;
  $('pairingPanel').hidden = true;
  $('workspace').hidden = false;
  $('travellerControls').hidden = role !== 'traveller';
  $('roleLabel').textContent = role === 'traveller' ? 'TRAVELLER MODE' : 'VIEWER MODE';
  $('workspaceTitle').textContent = role === 'traveller' ? 'Your journey' : 'Following a journey';
  initMap().then(() => setTimeout(() => map && map.invalidateSize(), 120)).catch(error => {
    $('journeyStatus').textContent = error.message;
  });
}
let supabasePromise = null;
async function ensureSupabase() {
  if (supabase) return supabase;
  if (!supabasePromise) {
    supabasePromise = new Promise((resolve, reject) => {
      if (window.supabase?.createClient) return resolve(window.supabase);
      const script = document.createElement('script');
      script.src = 'https://unpkg.com/@supabase/supabase-js@2';
      script.onload = () => window.supabase?.createClient ? resolve(window.supabase) : reject(new Error('Supabase library did not initialise.'));
      script.onerror = () => { supabasePromise = null; reject(new Error('Could not load the connection service. Check your internet.')); };
      document.head.appendChild(script);
    }).then(client => {
      supabase = client.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
      });
      return supabase;
    });
  }
  return supabasePromise;
}
async function invokeFunction(action, body = {}) {
  await ensureSupabase();
  const { data, error } = await supabase.functions.invoke('ethiyo-api', { body: { ...body, action } });
  if (error) throw error;
  if (data?.error) throw new Error(data.error);
  return data;
}
function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(refreshJourney, 8000);
}
async function refreshJourney() {
  if (!activeSession) return;
  try {
    const data = await invokeFunction('snapshot', { session_token: activeSession.token });
    updates = Array.isArray(data.updates) ? data.updates : [];
    renderUpdates();
    if (data.location && Number.isFinite(data.location.latitude) && Number.isFinite(data.location.longitude)) {
      updateMap(data.location.latitude, data.location.longitude).catch(error => console.warn('Map:', error));
      $('journeyStatus').textContent = 'Location received';
      $('lastUpdated').textContent = 'Updated ' + new Date(data.location.recorded_at).toLocaleTimeString();
    }
  } catch (error) {
    console.warn('Journey refresh:', error);
    if (String(error.message).includes('Session expired')) {
      stopLocalSession();
      setStatus('This journey session has ended. Pair again.');
    }
  }
}
function stopLocalSession() {
  if (watchId !== null) navigator.geolocation?.clearWatch(watchId);
  watchId = null;
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  sessionStorage.removeItem('ethiyo_session');
  activeSession = null;
}
async function sendUpdate(message) {
  if (!activeSession || activeSession.role !== 'traveller') return;
  await invokeFunction('update', { session_token: activeSession.token, message });
  await refreshJourney();
}

$('homeConnectBtn').addEventListener('click', openConnectScreen);
$('privacyConnectBtn').addEventListener('click', openConnectScreen);
$('bottomConnectBtn').addEventListener('click', openConnectScreen);
function openConnectScreen() { $('homeScreen').hidden = true; $('workspace').hidden = true; $('connectScreen').hidden = false; $('pairingPanel').hidden = false; $('codeScreen').hidden = true; window.scrollTo({top:0,behavior:'smooth'}); }
$('backHomeBtn').addEventListener('click', () => { $('connectScreen').hidden = true; $('codeScreen').hidden = true; $('pairingPanel').hidden = false; $('homeScreen').hidden = false; window.scrollTo({top:0,behavior:'smooth'}); });
$('continueDashboardBtn').addEventListener('click', () => { if (!activeSession) { $('pinCopyStatus').textContent = 'Your session is missing. Please create a new journey.'; return; } sessionStorage.setItem('ethiyo_session', JSON.stringify(activeSession)); showWorkspace('traveller'); $('journeyStatus').textContent = 'Ready — start sharing when you are'; refreshJourney(); startPolling(); window.scrollTo({top:0,behavior:'smooth'}); });
$('copyPinBtn').addEventListener('click', async () => { try { await navigator.clipboard.writeText(generatedPinValue); $('pinCopyStatus').textContent = 'PIN copied. Share it privately with your family.'; } catch { $('pinCopyStatus').textContent = 'Please copy the PIN manually.'; } });

document.querySelectorAll('.role-option').forEach(button => {
  button.addEventListener('click', () => {
    selectedRole = button.dataset.role;
    document.querySelectorAll('.role-option').forEach(item => item.classList.toggle('active', item === button));
    syncRoleFields();
  });
});
syncRoleFields();

$('pinInput').addEventListener('input', event => {
  event.target.value = event.target.value.replace(/\D/g, '').slice(0, 6);
});
$('pairBtn').addEventListener('click', async () => {
  const displayName = $('displayName').value.trim();
  const pin = $('pinInput').value.trim();
  if (!displayName) return setStatus('Please enter your name.');
  if (selectedRole === 'viewer' && !/^\d{6}$/.test(pin)) return setStatus('Enter a valid 6-digit pairing code.');
  $('pairBtn').disabled = true;
  $('pairBtn').textContent = 'Connecting…';
  setStatus('', false);
  try {
    const data = selectedRole === 'traveller'
      ? await invokeFunction('create', { display_name: displayName })
      : await invokeFunction('join', { display_name: displayName, pin });
    if (!data?.session_token || !data?.journey_id) throw new Error('The server response was incomplete.');
    activeSession = { token: data.session_token, journeyId: data.journey_id, role: selectedRole };
    sessionStorage.setItem('ethiyo_session', JSON.stringify(activeSession));
    if (selectedRole === 'traveller' && data.pin) {
      generatedPinValue = String(data.pin);
      $('generatedPin').textContent = generatedPinValue;
      $('homeScreen').hidden = true;
      $('connectScreen').hidden = false;
      $('pairingPanel').hidden = true;
      $('codeScreen').hidden = false;
      window.scrollTo({top:0,behavior:'smooth'});
      $('pinCopyStatus').textContent = 'This PIN is valid for 10 minutes. Share it only with someone you trust.';
      return;
    }
    showWorkspace(selectedRole);
    $('journeyStatus').textContent = 'Connected — waiting for journey activity';
    await refreshJourney();
    startPolling();
  } catch (error) {
    setStatus(error.message || 'Could not connect. Please try again.');
  } finally {
    $('pairBtn').disabled = false;
    syncRoleFields();
  }
});

document.querySelectorAll('[data-update]').forEach(button => {
  button.addEventListener('click', async () => {
    if (!activeSession || activeSession.role !== 'traveller') return;
    const previous = button.textContent;
    button.disabled = true;
    try { await sendUpdate(button.dataset.update); button.textContent = 'Sent ✓'; }
    catch (error) { alert(error.message || 'Update could not be sent.'); }
    finally { button.disabled = false; setTimeout(() => { button.textContent = previous; }, 1400); }
  });
});
$('updateForm').addEventListener('submit', async event => {
  event.preventDefault();
  const message = $('updateText').value.trim();
  if (!message) { $('updateText').focus(); return; }
  const submit = $('updateForm').querySelector('button[type="submit"]');
  if (submit) submit.disabled = true;
  try { await sendUpdate(message); $('updateText').value = ''; $('updateText').placeholder = 'Update sent ✓'; }
  catch (error) { alert(error.message || 'Update could not be sent.'); }
  finally { if (submit) submit.disabled = false; }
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
    const { latitude, longitude, accuracy } = position.coords;
    const now = Date.now();
    if (now - lastLocationSentAt < 12000) return;
    lastLocationSentAt = now;
    updateMap(latitude, longitude).catch(error => console.warn('Map:', error));
    $('journeyStatus').textContent = 'Sharing your location';
    $('lastUpdated').textContent = 'Updated ' + new Date(position.timestamp).toLocaleTimeString();
    try {
      await invokeFunction('location', { session_token: activeSession.token, latitude, longitude, accuracy_m: accuracy });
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

$('endBtn').addEventListener('click', async () => {
  const current = activeSession;
  stopLocalSession();
  if (current) {
    try { await invokeFunction('disconnect', { session_token: current.token }); }
    catch (error) { console.warn('Disconnect:', error); }
  }
  updates = [];
  $('workspace').hidden = true;
  $('codeScreen').hidden = true;
  $('connectScreen').hidden = true;
  $('pairingPanel').hidden = false;
  $('homeScreen').hidden = false;
  $('pairingPanel').hidden = false;
  $('pinInput').value = '';
  $('journeyStatus').textContent = 'Disconnected';
  renderUpdates();
});

let installPrompt = null;
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
  $('installBtn').hidden = false;
});
$('installBtn').addEventListener('click', async () => {
  if (!installPrompt) { $('installBtn').hidden = true; return; }
  const promptEvent = installPrompt;
  installPrompt = null;
  promptEvent.prompt();
  const choice = await promptEvent.userChoice;
  if (choice?.outcome === 'accepted') $('installBtn').hidden = true;
});
window.addEventListener('appinstalled', () => { installPrompt = null; $('installBtn').hidden = true; });

window.addEventListener('load', () => {
  try {
    const saved = JSON.parse(sessionStorage.getItem('ethiyo_session') || 'null');
    if (saved?.token && saved?.journeyId && ['traveller', 'viewer'].includes(saved.role)) {
      activeSession = saved;
      showWorkspace(saved.role);
      refreshJourney();
      startPolling();
    }
  } catch {
    sessionStorage.removeItem('ethiyo_session');
  }
});

})();