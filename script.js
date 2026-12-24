/* Keep app variables private and avoid collisions with the Supabase CDN global. */
(() => {
/* Ethiyo — consent-based journey sharing PWA. */
const SUPABASE_URL = 'https://xuzqugbevzrmloqrjmyo.supabase.co';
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
let lastGeocodedAt = 0;
let lastGeocodedKey = '';
let emergencyContact = null;
let emergencyLoaded = false;
let knownUpdateKeys = new Set();
let notifications = [];
let notificationsReady = false;
let hasSeenJourneyLocation = false;
let lastRenderedLocationKey = '';
let lastObservedSharingStatus = null;
let routePolyline = null;
let routeStartMarker = null;
let routePoints = [];
let routeCursor = 0;
let routeCatchup = false;
let mapHasFitRoute = false;
let followMap = true;
let latestMapPoint = null;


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
    // Satellite imagery base layer.
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19,
      attribution: 'Tiles &copy; Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community'
    }).addTo(map);

    // Transparent place-name and boundary overlay for a satellite-hybrid map.
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19,
      opacity: 0.95,
      attribution: 'Labels &copy; Esri'
    }).addTo(map);
  }
  return map;
}
async function updateMap(lat, lng, points = routePoints) {
  await initMap();
  if (!map) return;
  const validPoints = (Array.isArray(points) ? points : []).filter(p =>
    Number.isFinite(Number(p.latitude)) && Number.isFinite(Number(p.longitude))
  );
  const line = validPoints.map(p => [Number(p.latitude), Number(p.longitude)]);
  if (line.length) {
    if (!routePolyline) {
      routePolyline = L.polyline(line, { color: '#477b3d', weight: 5, opacity: .88, lineCap: 'round', lineJoin: 'round' }).addTo(map);
    } else routePolyline.setLatLngs(line);
    const start = line[0];
    if (!routeStartMarker) {
      routeStartMarker = L.circleMarker(start, { radius: 7, color: '#fff', weight: 3, fillColor: '#477b3d', fillOpacity: 1 }).addTo(map).bindTooltip('Journey start');
    } else routeStartMarker.setLatLng(start);
  }
  const current = Number.isFinite(Number(lat)) && Number.isFinite(Number(lng)) ? [Number(lat), Number(lng)] : line[line.length - 1];
  if (!current) return;
  latestMapPoint = current;
  if (!marker) marker = L.marker(current).addTo(map).bindTooltip('Current location');
  else marker.setLatLng(current);
  if (!mapHasFitRoute && line.length > 1) {
    map.fitBounds(L.latLngBounds(line), { padding: [28, 28], maxZoom: 16 });
    mapHasFitRoute = true;
  } else if (followMap) {
    map.setView(current, Math.max(map.getZoom(), 15), { animate: true });
  } else if (!mapHasFitRoute) {
    map.setView(current, 15);
  }
}
function distanceKm(points) {
  if (!Array.isArray(points) || points.length < 2) return 0;
  const rad = value => value * Math.PI / 180;
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const lat1 = Number(a.latitude), lon1 = Number(a.longitude);
    const lat2 = Number(b.latitude), lon2 = Number(b.longitude);
    if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) continue;
    const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
    total += 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }
  return total;
}
function renderRouteSummary(startedAt) {
  const km = distanceKm(routePoints);
  $('routeDistance').textContent = km < 1 ? Math.round(km * 1000) + ' m' : km.toFixed(1) + ' km';
  $('routePointCount').textContent = routePoints.length.toLocaleString();
  const journeyStart = routePoints[0]?.recorded_at || startedAt;
  if (journeyStart) {
    const elapsed = Math.max(0, Date.now() - new Date(journeyStart).getTime());
    const minutes = Math.floor(elapsed / 60000);
    $('routeDuration').textContent = minutes < 60 ? minutes + ' min' : Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm';
  } else $('routeDuration').textContent = '—';
  $('routeStatus').textContent = routePoints.length > 1 ? 'Route updated live' : routePoints.length === 1 ? 'Route started' : 'Waiting for route points';
}
function resetRouteState() {
  routePoints = [];
  routeCursor = 0;
  routeCatchup = false;
  mapHasFitRoute = false;
  latestMapPoint = null;
  if (map) {
    [routePolyline, routeStartMarker, marker].forEach(layer => { if (layer) map.removeLayer(layer); });
  }
  routePolyline = null;
  routeStartMarker = null;
  marker = null;
  $('routeDistance').textContent = '—';
  $('routeDuration').textContent = '—';
  $('routePointCount').textContent = '0';
  $('routeStatus').textContent = 'Waiting for route points';
}
function parseEmergencyUpdate(item) {
  const message = String(item?.message || '');
  if (!message.startsWith('ETHIYO_EMERGENCY|')) return null;
  const parts = message.split('|');
  if (parts[1] === 'CLEAR') return { cleared: true, created_at: item.created_at };
  if (parts.length < 4) return null;
  try {
    return { name: decodeURIComponent(parts[1]), phone: decodeURIComponent(parts.slice(2).join('|')), created_at: item.created_at };
  } catch { return null; }
}
function syncEmergencyContact() {
  const form = $('emergencyForm');
  const view = $('emergencyView');
  const isTraveller = activeSession?.role === 'traveller';
  form.hidden = !isTraveller;
  view.hidden = !emergencyContact;
  $('emergencyDescription').textContent = isTraveller
    ? 'Add a trusted person. Their details will be visible to the connected viewer.'
    : 'Contact shared by the traveller for this journey.';
  if (emergencyContact) {
    $('emergencyName').textContent = emergencyContact.name;
    $('emergencyPhone').textContent = emergencyContact.phone;
    $('emergencyPhone').href = 'tel:' + emergencyContact.phone.replace(/[^+\d]/g, '');
  } else {
    $('emergencyName').textContent = 'Not added yet';
    $('emergencyPhone').textContent = '';
    $('emergencyPhone').removeAttribute('href');
  }
  $('removeEmergencyBtn').hidden = !isTraveller || !emergencyContact;
}
function syncEmergencyFromUpdates(items) {
  const entries = items.map(parseEmergencyUpdate).filter(Boolean);
  if (!entries.length) return;
  const latest = entries.sort((a,b) => new Date(b.created_at) - new Date(a.created_at))[0];
  emergencyContact = latest.cleared ? null : latest;
  emergencyLoaded = true;
  syncEmergencyContact();
}
async function reverseGeocode(lat, lng) {
  const key = lat.toFixed(4) + ',' + lng.toFixed(4);
  const now = Date.now();
  if (key === lastGeocodedKey && now - lastGeocodedAt < 60000) return;
  if (now - lastGeocodedAt < 15000) return;
  lastGeocodedAt = now;
  lastGeocodedKey = key;
  $('addressStatus').textContent = 'Finding place…';
  try {
    const url = 'https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=' + encodeURIComponent(lat) + '&lon=' + encodeURIComponent(lng) + '&zoom=18&addressdetails=1';
    const response = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('Address lookup unavailable');
    const result = await response.json();
    const a = result.address || {};
    const place = a.amenity || a.shop || a.tourism || a.leisure || a.building || a.office || a.university || a.college || a.school || a.commercial || result.name || a.road || 'Current location';
    const area = a.suburb || a.neighbourhood || a.city_district || a.town || a.city || a.village || a.county || '';
    const region = [area, a.state, a.country].filter(Boolean);
    $('locationPlace').textContent = [place, area && area.toLowerCase() !== String(place).toLowerCase() ? area : ''].filter(Boolean).join(', ');
    $('locationDetail').textContent = region.length ? region.join(', ') : (result.display_name || 'Place name unavailable');
    $('addressStatus').textContent = 'Address estimate';
  } catch (error) {
    console.warn('Address lookup:', error);
    $('locationPlace').textContent = 'Location received';
    $('locationDetail').textContent = 'Place name could not be loaded. Coordinates are still available on the map.';
    $('addressStatus').textContent = 'Unavailable';
  }
}
function renderUpdates() {
  const visibleUpdates = updates.filter(item => !String(item?.message || '').startsWith('ETHIYO_EMERGENCY|'));
  $('updateCount').textContent = visibleUpdates.length + (visibleUpdates.length === 1 ? ' update' : ' updates');
  $('updatesList').innerHTML = visibleUpdates.length ? visibleUpdates.map(item =>
    '<article class="update-item"><b>' + escapeHTML(item.message) + '</b><time>' +
    new Date(item.created_at).toLocaleString() + '</time></article>'
  ).join('') : '<p class="empty-state">Updates will appear here.</p>';
}
function notificationKey(item) {
  return String(item.id || (String(item.created_at || '') + '|' + String(item.message || '')));
}
function renderNotifications() {
  const unread = notifications.filter(item => !item.read).length;
  $('notificationBadge').hidden = unread === 0;
  $('notificationBadge').textContent = unread > 9 ? '9+' : String(unread);
  $('notificationToggle').setAttribute('aria-label', unread ? 'Open journey notifications, ' + unread + ' unread' : 'Open journey notifications');
  $('notificationList').innerHTML = notifications.length ? notifications.slice(0, 12).map(item =>
    '<article class="notification-item ' + (item.read ? '' : 'unread') + '"><span class="notification-symbol">' + (item.type === 'location' ? '⌖' : '✦') + '</span><div class="notification-copy"><b>' + escapeHTML(item.title) + '</b><p>' + escapeHTML(item.detail) + '</p><time>' + new Date(item.createdAt).toLocaleString() + '</time></div></article>'
  ).join('') : '<p class="notification-empty">You’re all caught up. New journey activity will appear here.</p>';
}
function addAppNotification(title, detail, type = 'update') {
  notifications.unshift({ title, detail, type, createdAt: new Date().toISOString(), read: false });
  notifications = notifications.slice(0, 20);
  renderNotifications();
}
function processJourneyUpdates(items) {
  const valid = items.filter(item => !String(item?.message || '').startsWith('ETHIYO_EMERGENCY|'));
  const incoming = valid.filter(item => !knownUpdateKeys.has(notificationKey(item)));
  if (!notificationsReady) {
    valid.forEach(item => knownUpdateKeys.add(notificationKey(item)));
    notificationsReady = true;
  } else if (activeSession?.role === 'viewer') {
    incoming.sort((a,b) => new Date(a.created_at) - new Date(b.created_at)).forEach(item => {
      knownUpdateKeys.add(notificationKey(item));
      addAppNotification('Journey update', item.message, 'update');
    });
  } else {
    incoming.forEach(item => knownUpdateKeys.add(notificationKey(item)));
  }
  $('metricUpdates').textContent = valid.length + (valid.length === 1 ? ' update' : ' updates');
}
function showWorkspace(role) {
  $('notificationToggle').hidden = role !== 'viewer';
  lastObservedSharingStatus = null;
  $('notificationPanel').hidden = true;
  $('homeScreen').hidden = true;
  $('connectScreen').hidden = true;
  $('codeScreen').hidden = true;
  $('pairingPanel').hidden = true;
  $('workspace').hidden = false;
  $('travellerControls').hidden = role !== 'traveller';
  syncEmergencyContact();
  $('roleLabel').textContent = role === 'traveller' ? 'TRAVELLER MODE' : 'VIEWER MODE';
  $('workspaceTitle').textContent = role === 'traveller' ? 'Your journey' : 'Following a journey';
  $('metricLocation').textContent = 'Waiting';
  $('metricUpdated').textContent = '—';
  $('metricUpdates').textContent = '0 updates';
  resetRouteState();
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
  if (pollTimer) clearTimeout(pollTimer);
  const tick = async () => {
    await refreshJourney();
    if (activeSession && lastObservedSharingStatus !== 'ended') pollTimer = setTimeout(tick, routeCatchup ? 350 : 5000);
    else pollTimer = null;
  };
  pollTimer = setTimeout(tick, 5000);
}
async function refreshJourney() {
  if (!activeSession) return;
  try {
    const data = await invokeFunction('snapshot', { session_token: activeSession.token, route_after_id: routeCursor });
    updates = Array.isArray(data.updates) ? data.updates : [];
    emergencyContact = data.emergency_contact || null;
    emergencyLoaded = true;
    syncEmergencyContact();
    renderUpdates();
    processJourneyUpdates(updates);
    const routeBatch = Array.isArray(data.route_points) ? data.route_points : [];
    routeCatchup = routeBatch.length >= 1000;
    for (const point of routeBatch) {
      const id = Number(point.id);
      if (!Number.isFinite(id) || id <= routeCursor) continue;
      routePoints.push(point);
      routeCursor = Math.max(routeCursor, id);
    }
    renderRouteSummary(data.journey_created_at);
    const sharingStatus = data.sharing_status || 'not_started';
    const journeyCard = document.querySelector('.journey-card');
    journeyCard?.classList.toggle('is-paused', sharingStatus === 'paused');
    journeyCard?.classList.toggle('is-ended', sharingStatus === 'ended');
    if (lastObservedSharingStatus === null) {
      lastObservedSharingStatus = sharingStatus;
    } else if (activeSession.role === 'viewer' && sharingStatus !== lastObservedSharingStatus) {
      if (sharingStatus === 'active') addAppNotification('Location sharing started', 'The traveller has started sharing their location.', 'location');
      if (sharingStatus === 'paused') addAppNotification('Location sharing paused', 'The traveller has paused location sharing.', 'update');
      if (sharingStatus === 'ended') addAppNotification('Journey ended', 'The traveller has ended this journey.', 'update');
      lastObservedSharingStatus = sharingStatus;
    }
    if (data.location && Number.isFinite(data.location.latitude) && Number.isFinite(data.location.longitude)) {
      const locationKey = String(data.location.recorded_at || '') + '|' + data.location.latitude + '|' + data.location.longitude;
      const locationChanged = locationKey !== lastRenderedLocationKey;
      if (locationChanged) {
        lastRenderedLocationKey = locationKey;
        reverseGeocode(data.location.latitude, data.location.longitude);
      }
      if (locationChanged || routeBatch.length) {
        updateMap(data.location.latitude, data.location.longitude, routePoints).catch(error => console.warn('Map:', error));
      }
      const updatedAt = new Date(data.location.recorded_at);
      const ageSeconds = Math.max(0, (Date.now() - updatedAt.getTime()) / 1000);
      let statusText = 'Location available';
      if (sharingStatus === 'paused') statusText = 'Location sharing paused';
      else if (sharingStatus === 'ended') statusText = 'Journey ended';
      else if (sharingStatus === 'active' && ageSeconds > 60) statusText = 'Location may be outdated';
      else if (activeSession.role === 'traveller' && watchId !== null) statusText = 'Sharing your location';
      $('journeyStatus').textContent = statusText;
      $('lastUpdated').textContent = 'Last location · ' + updatedAt.toLocaleTimeString();
      $('metricLocation').textContent = sharingStatus === 'paused' ? 'Paused' : ageSeconds > 60 ? 'May be outdated' : 'Received';
      $('metricUpdated').textContent = updatedAt.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
      if (!hasSeenJourneyLocation && activeSession.role === 'viewer') addAppNotification('Location available', 'The traveller has shared a location with you.', 'location');
      hasSeenJourneyLocation = true;
    } else {
      $('journeyStatus').textContent = sharingStatus === 'paused' ? 'Location sharing paused' : sharingStatus === 'ended' ? 'Journey ended' : 'Waiting for location';
      $('lastUpdated').textContent = sharingStatus === 'paused' ? 'The traveller paused sharing.' : 'The traveller has not shared a location yet.';
      $('metricLocation').textContent = sharingStatus === 'paused' ? 'Paused' : 'Waiting';
      $('metricUpdated').textContent = '—';
      if (routeBatch.length && routePoints.length) {
        const last = routePoints[routePoints.length - 1];
        updateMap(last.latitude, last.longitude, routePoints).catch(error => console.warn('Map:', error));
      }
    }
    if (sharingStatus === 'ended' && pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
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
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  sessionStorage.removeItem('ethiyo_session');
  activeSession = null;
}
async function sendUpdate(message) {
  if (!activeSession || activeSession.role !== 'traveller') return;
  await invokeFunction('update', { session_token: activeSession.token, message });
  await refreshJourney();
}

$('recenterMapBtn').addEventListener('click', () => {
  if (latestMapPoint && map) map.setView(latestMapPoint, Math.max(map.getZoom(), 15), { animate: true });
});
$('followMapBtn').addEventListener('click', () => {
  followMap = !followMap;
  $('followMapBtn').textContent = followMap ? 'Following: On' : 'Following: Off';
  if (followMap && latestMapPoint && map) map.setView(latestMapPoint, Math.max(map.getZoom(), 15), { animate: true });
});
$('notificationToggle').addEventListener('click', () => {
  const panel = $('notificationPanel');
  const opening = panel.hidden;
  panel.hidden = !opening;
  $('notificationToggle').setAttribute('aria-expanded', String(opening));
  if (opening) { notifications.forEach(item => { item.read = true; }); renderNotifications(); }
});
$('clearNotificationsBtn').addEventListener('click', () => { notifications.forEach(item => { item.read = true; }); renderNotifications(); });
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

$('emergencyForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (!activeSession || activeSession.role !== 'traveller') return;
  const name = $('emergencyNameInput').value.trim();
  const phone = $('emergencyPhoneInput').value.trim();
  const digits = phone.replace(/\D/g, '');
  if (name.length < 2) { $('emergencyStatus').textContent = 'Enter the contact name.'; return; }
  if (digits.length < 7 || digits.length > 15) { $('emergencyStatus').textContent = 'Enter a valid phone number with country code if needed.'; return; }
  const button = $('saveEmergencyBtn');
  button.disabled = true;
  $('emergencyStatus').textContent = 'Sharing contact…';
  try {
    await invokeFunction('emergency_contact', { session_token: activeSession.token, operation: 'set', name, phone });
    emergencyContact = { name, phone };
    emergencyLoaded = true;
    syncEmergencyContact();
    $('emergencyStatus').textContent = 'Contact shared with the connected viewer.';
  } catch (error) {
    $('emergencyStatus').textContent = error.message || 'Could not share contact.';
  } finally { button.disabled = false; }
});
$('removeEmergencyBtn').addEventListener('click', async () => {
  if (!activeSession || activeSession.role !== 'traveller' || !emergencyContact) return;
  const button = $('removeEmergencyBtn');
  button.disabled = true;
  try {
    await invokeFunction('emergency_contact', { session_token: activeSession.token, operation: 'clear' });
    emergencyContact = null;
    emergencyLoaded = true;
    syncEmergencyContact();
    $('emergencyStatus').textContent = 'Emergency contact removed.';
    $('emergencyNameInput').value = '';
    $('emergencyPhoneInput').value = '';
  } catch (error) {
    $('emergencyStatus').textContent = error.message || 'Could not remove contact.';
  } finally { button.disabled = false; }
});

$('locationBtn').addEventListener('click', () => {
  if (!activeSession || activeSession.role !== 'traveller') return;
  if (!navigator.geolocation) return alert('Location is not supported by this browser.');
  if (watchId !== null) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
    $('locationBtn').textContent = 'Start sharing location';
    $('journeyStatus').textContent = 'Pausing sharing…';
    invokeFunction('pause', { session_token: activeSession.token }).then(() => {
      $('journeyStatus').textContent = 'Location sharing paused';
      refreshJourney();
    }).catch(error => {
      $('journeyStatus').textContent = 'Pause could not be synced';
      console.warn('Pause sharing:', error);
    });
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
    reverseGeocode(latitude, longitude);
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
  knownUpdateKeys.clear();
  notifications = [];
  notificationsReady = false;
  hasSeenJourneyLocation = false;
  lastRenderedLocationKey = '';
  lastObservedSharingStatus = null;
  renderNotifications();
  emergencyContact = null;
  emergencyLoaded = false;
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