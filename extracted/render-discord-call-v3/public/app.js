const socket = io();

// Generate automatic guest name without a popup
const ADJ = ['Swift', 'Calm', 'Bright', 'Bold', 'Lucky', 'Chill', 'Solar', 'Pixel'];
const NOUN = ['Fox', 'Panda', 'Otter', 'Hawk', 'Wolf', 'Koala', 'Lynx', 'Bear'];
let selfName = `${ADJ[Math.floor(Math.random() * ADJ.length)]}${NOUN[Math.floor(Math.random() * NOUN.length)]}${Math.floor(10 + Math.random() * 89)}`;

let currentRoomId = 'general';
let micStream = null;
let camStream = null;
let screenStream = null;

let micEnabled = false;
let camEnabled = false;
let screenEnabled = false;

// Peer connections: peerId -> { pc, audioSender, camSender, screenSender, user, streams: Map }
const peers = new Map();

const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ]
};

// DOM elements
const selfNameInput = document.getElementById('selfNameInput');
const selfAvatar = document.getElementById('selfAvatar');
const callsList = document.getElementById('callsList');
const currentRoomTitle = document.getElementById('currentRoomTitle');
const chatRoomName = document.getElementById('chatRoomName');
const peerCountBadge = document.getElementById('peerCountBadge');
const videoGrid = document.getElementById('videoGrid');

const btnMic = document.getElementById('btnMic');
const micLabel = document.getElementById('micLabel');
const btnCam = document.getElementById('btnCam');
const camLabel = document.getElementById('camLabel');
const btnScreen = document.getElementById('btnScreen');
const screenLabel = document.getElementById('screenLabel');
const btnScreenSettings = document.getElementById('btnScreenSettings');

const mediaAlert = document.getElementById('mediaAlert');
const mediaAlertText = document.getElementById('mediaAlertText');
const btnCloseAlert = document.getElementById('btnCloseAlert');

const chatPanel = document.getElementById('chatPanel');
const btnToggleChat = document.getElementById('btnToggleChat');
const chatMessages = document.getElementById('chatMessages');
const chatForm = document.getElementById('chatForm');
const chatInput = document.getElementById('chatInput');

const btnNewCall = document.getElementById('btnNewCall');
const newCallBox = document.getElementById('newCallBox');
const newCallInput = document.getElementById('newCallInput');
const btnCreateCall = document.getElementById('btnCreateCall');

const qualityModal = document.getElementById('qualityModal');
const btnCloseModal = document.getElementById('btnCloseModal');
const btnSaveAndShare = document.getElementById('btnSaveAndShare');

selfNameInput.value = selfName;
selfAvatar.textContent = selfName[0].toUpperCase();

function showAlert(msg) {
  mediaAlertText.textContent = msg;
  mediaAlert.classList.remove('hidden');
}

function hideAlert() {
  mediaAlert.classList.add('hidden');
}

btnCloseAlert.addEventListener('click', hideAlert);

// Format browser media errors clearly
function explainMediaError(err, deviceLabel) {
  if (!window.isSecureContext) {
    return `Browser blocked ${deviceLabel} because the site is not loaded over HTTPS (or localhost).`;
  }
  if (!err) return `Could not access ${deviceLabel}.`;
  if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
    return `${deviceLabel} permission was denied or dismissed. Click the lock/camera icon in your browser address bar to allow access, then try again.`;
  }
  if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
    return `No ${deviceLabel} device was detected on your computer.`;
  }
  if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
    return `Your ${deviceLabel} is currently in use by another app or tab.`;
  }
  return `${deviceLabel} error: ${err.message || err.name}`;
}

// ==========================================
// 1. MICROPHONE (Triggers browser permission popup directly on click)
// ==========================================
btnMic.addEventListener('click', async () => {
  hideAlert();

  // First click: request permission & get microphone stream
  if (!micStream) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showAlert(explainMediaError(null, 'microphone'));
      return;
    }
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        },
        video: false
      });
      micEnabled = true;

      // Attach audio track to all existing peer connections
      const audioTrack = micStream.getAudioTracks()[0];
      for (const peerData of peers.values()) {
        if (peerData.audioSender) {
          await peerData.audioSender.replaceTrack(audioTrack);
        } else {
          peerData.audioSender = peerData.pc.addTrack(audioTrack, micStream);
          await negotiateWithPeer(peerData.user.id);
        }
      }
    } catch (err) {
      console.error('Mic error:', err);
      showAlert(explainMediaError(err, 'microphone'));
      return;
    }
  } else {
    // Toggle mute on existing mic track
    micEnabled = !micEnabled;
    micStream.getAudioTracks().forEach(t => { t.enabled = micEnabled; });
  }

  updateControlsUI();
  renderLocalTiles();
  syncMediaState();
});

// ==========================================
// 2. CAMERA (Triggers browser permission popup directly on click)
// ==========================================
btnCam.addEventListener('click', async () => {
  hideAlert();

  if (!camEnabled) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showAlert(explainMediaError(null, 'camera'));
      return;
    }
    try {
      camStream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 }
        },
        audio: false
      });
      camEnabled = true;

      const camTrack = camStream.getVideoTracks()[0];
      camTrack.onended = () => stopCamera();

      for (const peerData of peers.values()) {
        if (peerData.camSender) {
          await peerData.camSender.replaceTrack(camTrack);
        } else {
          peerData.camSender = peerData.pc.addTrack(camTrack, camStream);
          await negotiateWithPeer(peerData.user.id);
        }
      }
    } catch (err) {
      console.error('Camera error:', err);
      showAlert(explainMediaError(err, 'camera'));
      return;
    }
  } else {
    stopCamera();
  }

  updateControlsUI();
  renderLocalTiles();
  syncMediaState();
});

function stopCamera() {
  if (camStream) {
    camStream.getTracks().forEach(t => t.stop());
    camStream = null;
  }
  camEnabled = false;
  for (const peerData of peers.values()) {
    if (peerData.camSender) {
      peerData.camSender.replaceTrack(null).catch(() => {});
    }
  }
  updateControlsUI();
  renderLocalTiles();
  syncMediaState();
}

// ==========================================
// 3. SCREEN SHARE (Triggers browser screen picker popup directly on click)
// ==========================================
async function startScreenShare() {
  hideAlert();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    showAlert('Screen sharing is not supported in this browser.');
    return;
  }

  const [width, height] = document.getElementById('screenRes').value.split('x').map(Number);
  const frameRate = Number(document.getElementById('screenFps').value);
  const maxBitrate = Number(document.getElementById('screenBitrate').value);
  const shareAudio = document.getElementById('screenAudio').checked;

  try {
    // Must be called directly inside user gesture handler so browser shows picker popup
    screenStream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        width: { ideal: width, max: width },
        height: { ideal: height, max: height },
        frameRate: { ideal: frameRate, max: frameRate }
      },
      audio: shareAudio
    });

    screenEnabled = true;
    const screenTrack = screenStream.getVideoTracks()[0];
    if ('contentHint' in screenTrack) {
      screenTrack.contentHint = frameRate >= 60 ? 'motion' : 'detail';
    }

    screenTrack.onended = () => stopScreenShare();

    for (const peerData of peers.values()) {
      if (peerData.screenSender) {
        await peerData.screenSender.replaceTrack(screenTrack);
      } else {
        peerData.screenSender = peerData.pc.addTrack(screenTrack, screenStream);
        await negotiateWithPeer(peerData.user.id);
      }
      applySenderBitrate(peerData.screenSender, maxBitrate);
    }

    updateControlsUI();
    renderLocalTiles();
    syncMediaState();
  } catch (err) {
    console.error('Screen share error:', err);
    if (err.name !== 'AbortError') {
      showAlert(explainMediaError(err, 'screen share'));
    }
  }
}

function stopScreenShare() {
  if (screenStream) {
    screenStream.getTracks().forEach(t => t.stop());
    screenStream = null;
  }
  screenEnabled = false;
  for (const peerData of peers.values()) {
    if (peerData.screenSender) {
      peerData.screenSender.replaceTrack(null).catch(() => {});
    }
  }
  updateControlsUI();
  renderLocalTiles();
  syncMediaState();
}

async function applySenderBitrate(sender, maxBitrate) {
  if (!sender || !sender.getParameters) return;
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    params.encodings[0].maxBitrate = maxBitrate;
    await sender.setParameters(params);
  } catch (_) {}
}

btnScreen.addEventListener('click', () => {
  if (!screenEnabled) {
    startScreenShare();
  } else {
    stopScreenShare();
  }
});

btnScreenSettings.addEventListener('click', () => {
  qualityModal.classList.remove('hidden');
});

btnCloseModal.addEventListener('click', () => {
  qualityModal.classList.add('hidden');
});

btnSaveAndShare.addEventListener('click', () => {
  qualityModal.classList.add('hidden');
  if (screenEnabled) {
    stopScreenShare();
  }
  startScreenShare();
});

function updateControlsUI() {
  // Mic button
  btnMic.classList.remove('active', 'muted');
  if (!micStream) {
    micLabel.textContent = 'Enable Mic';
  } else if (micEnabled) {
    btnMic.classList.add('active');
    micLabel.textContent = 'Mic On';
  } else {
    btnMic.classList.add('muted');
    micLabel.textContent = 'Muted';
  }

  // Cam button
  btnCam.classList.remove('active');
  if (camEnabled) {
    btnCam.classList.add('active');
    camLabel.textContent = 'Stop Cam';
  } else {
    camLabel.textContent = 'Enable Cam';
  }

  // Screen button
  btnScreen.classList.remove('active');
  if (screenEnabled) {
    btnScreen.classList.add('active');
    screenLabel.textContent = 'Stop Share';
  } else {
    screenLabel.textContent = 'Share Screen';
  }
}

function syncMediaState() {
  socket.emit('media-state', {
    name: selfName,
    mic: micEnabled,
    cam: camEnabled,
    screen: screenEnabled
  });
}

// ==========================================
// 4. WEBRTC PEER CONNECTIONS
// ==========================================
function createPeerConnection(peerUser, shouldCreateOffer) {
  if (peers.has(peerUser.id)) {
    return peers.get(peerUser.id);
  }

  const pc = new RTCPeerConnection(ICE_CONFIG);
  const peerData = {
    pc,
    user: peerUser,
    audioSender: null,
    camSender: null,
    screenSender: null,
    remoteStreams: new Map()
  };
  peers.set(peerUser.id, peerData);

  // Add any active local tracks
  if (micStream) {
    const t = micStream.getAudioTracks()[0];
    if (t) peerData.audioSender = pc.addTrack(t, micStream);
  }
  if (camStream && camEnabled) {
    const t = camStream.getVideoTracks()[0];
    if (t) peerData.camSender = pc.addTrack(t, camStream);
  }
  if (screenStream && screenEnabled) {
    const t = screenStream.getVideoTracks()[0];
    if (t) peerData.screenSender = pc.addTrack(t, screenStream);
  }

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      socket.emit('webrtc-ice-candidate', {
        to: peerUser.id,
        candidate: event.candidate
      });
    }
  };

  pc.ontrack = (event) => {
    const stream = event.streams[0];
    if (!stream) return;

    if (event.track.kind === 'audio') {
      let audioEl = document.getElementById(`audio-${peerUser.id}`);
      if (!audioEl) {
        audioEl = document.createElement('audio');
        audioEl.id = `audio-${peerUser.id}`;
        audioEl.autoplay = true;
        document.body.appendChild(audioEl);
      }
      audioEl.srcObject = stream;
    } else if (event.track.kind === 'video') {
      peerData.remoteStreams.set(stream.id, stream);
      event.track.onended = () => {
        peerData.remoteStreams.delete(stream.id);
        renderAllTiles();
      };
      renderAllTiles();
    }
  };

  pc.onconnectionstatechange = () => {
    if (['failed', 'closed'].includes(pc.connectionState)) {
      removePeer(peerUser.id);
    }
  };

  if (shouldCreateOffer) {
    negotiateWithPeer(peerUser.id);
  }

  return peerData;
}

async function negotiateWithPeer(peerId) {
  const peerData = peers.get(peerId);
  if (!peerData) return;
  try {
    const offer = await peerData.pc.createOffer();
    await peerData.pc.setLocalDescription(offer);
    socket.emit('webrtc-offer', {
      to: peerId,
      offer: peerData.pc.localDescription
    });
  } catch (err) {
    console.error('Offer error:', err);
  }
}

function removePeer(peerId) {
  const peerData = peers.get(peerId);
  if (peerData) {
    peerData.pc.close();
    peers.delete(peerId);
  }
  const audioEl = document.getElementById(`audio-${peerId}`);
  if (audioEl) audioEl.remove();
  renderAllTiles();
}

function clearAllPeers() {
  for (const peerId of Array.from(peers.keys())) {
    removePeer(peerId);
  }
}

// ==========================================
// 5. VIDEO GRID RENDERING
// ==========================================
function renderLocalTiles() {
  renderAllTiles();
}

function renderAllTiles() {
  videoGrid.innerHTML = '';

  // 1. Local User Tile (Camera or Avatar)
  const localTile = document.createElement('div');
  localTile.className = 'tile' + (camEnabled ? ' local-cam' : '');

  if (camEnabled && camStream) {
    const video = document.createElement('video');
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.srcObject = camStream;
    localTile.appendChild(video);
  } else {
    const av = document.createElement('div');
    av.className = 'tile-avatar';
    av.textContent = selfName[0].toUpperCase();
    localTile.appendChild(av);
  }

  localTile.innerHTML += `
    <div class="tile-footer">
      <span class="tile-name">${escapeHtml(selfName)} (You)</span>
      <div class="tile-badges">
        <span class="status-pill ${micEnabled ? 'live' : 'muted'}">${micEnabled ? '🎤 Live' : '🔇 Muted'}</span>
      </div>
    </div>
  `;
  videoGrid.appendChild(localTile);

  // 2. Local Screen Share Tile
  if (screenEnabled && screenStream) {
    const screenTile = document.createElement('div');
    screenTile.className = 'tile screen-tile';
    const video = document.createElement('video');
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.srcObject = screenStream;
    screenTile.appendChild(video);

    const footer = document.createElement('div');
    footer.className = 'tile-footer';
    footer.innerHTML = `
      <span class="tile-name">🖥️ Your Screen</span>
      <div class="tile-badges"><span class="status-pill live">LIVE</span></div>
    `;
    screenTile.appendChild(footer);
    videoGrid.appendChild(screenTile);
  }

  // 3. Remote Peers Tiles
  for (const peerData of peers.values()) {
    const u = peerData.user;
    const activeVideoStreams = Array.from(peerData.remoteStreams.values()).filter(
      s => s.getVideoTracks().some(t => t.readyState === 'live')
    );

    if (activeVideoStreams.length === 0) {
      const tile = document.createElement('div');
      tile.className = 'tile';
      tile.innerHTML = `
        <div class="tile-avatar">${escapeHtml((u.name || 'G')[0].toUpperCase())}</div>
        <div class="tile-footer">
          <span class="tile-name">${escapeHtml(u.name || 'Guest')}</span>
          <div class="tile-badges">
            <span class="status-pill ${u.mic ? 'live' : 'muted'}">${u.mic ? '🎤 Live' : '🔇 Muted'}</span>
          </div>
        </div>
      `;
      videoGrid.appendChild(tile);
    } else {
      activeVideoStreams.forEach((stream, idx) => {
        const isScreen = idx > 0 || (u.screen && !u.cam);
        const tile = document.createElement('div');
        tile.className = 'tile' + (isScreen ? ' screen-tile' : '');

        const video = document.createElement('video');
        video.autoplay = true;
        video.playsInline = true;
        video.srcObject = stream;
        tile.appendChild(video);

        const footer = document.createElement('div');
        footer.className = 'tile-footer';
        footer.innerHTML = `
          <span class="tile-name">${isScreen ? '🖥️ ' : ''}${escapeHtml(u.name || 'Guest')}</span>
          <div class="tile-badges">
            <span class="status-pill ${u.mic ? 'live' : 'muted'}">${u.mic ? '🎤' : '🔇'}</span>
          </div>
        `;
        tile.appendChild(footer);
        videoGrid.appendChild(tile);
      });
    }
  }

  const totalUsers = 1 + peers.size;
  peerCountBadge.textContent = `${totalUsers} in call`;
}

// ==========================================
// 6. SOCKET.IO ROOMS, SIGNALING & CHAT
// ==========================================
socket.on('connect', () => {
  document.getElementById('connectionStatus').textContent = 'Connected';
  // Automatically join General on load with no username prompt
  joinRoom(currentRoomId);
});

socket.on('disconnect', () => {
  document.getElementById('connectionStatus').textContent = 'Reconnecting...';
});

function joinRoom(roomId) {
  clearAllPeers();
  currentRoomId = roomId;
  chatMessages.innerHTML = '';
  socket.emit('join-room', { roomId, name: selfName });
}

socket.on('room-joined', ({ roomId, roomName, peers: existingPeers }) => {
  currentRoomId = roomId;
  currentRoomTitle.textContent = roomName;
  chatRoomName.textContent = roomName.toLowerCase().replace(/\s+/g, '-');
  chatInput.placeholder = `Message #${chatRoomName.textContent}...`;

  appendSystemMessage(`Joined ${roomName}. Click Enable Mic, Enable Cam, or Share Screen below.`);

  for (const peerUser of existingPeers) {
    createPeerConnection(peerUser, true);
  }
  syncMediaState();
  renderAllTiles();
});

socket.on('user-joined', (peerUser) => {
  appendSystemMessage(`${peerUser.name} joined the call.`);
  createPeerConnection(peerUser, false);
  renderAllTiles();
});

socket.on('user-left', (peerId) => {
  const peerData = peers.get(peerId);
  if (peerData) {
    appendSystemMessage(`${peerData.user.name} left the call.`);
  }
  removePeer(peerId);
});

socket.on('peer-media-state', ({ id, state }) => {
  const peerData = peers.get(id);
  if (peerData) {
    peerData.user = state;
    renderAllTiles();
  }
});

socket.on('webrtc-offer', async ({ from, offer, user }) => {
  const peerData = createPeerConnection(user || { id: from, name: 'Guest' }, false);
  try {
    await peerData.pc.setRemoteDescription(new RTCSessionDescription(offer));
    const answer = await peerData.pc.createAnswer();
    await peerData.pc.setLocalDescription(answer);
    socket.emit('webrtc-answer', {
      to: from,
      answer: peerData.pc.localDescription
    });
  } catch (err) {
    console.error('Answer error:', err);
  }
});

socket.on('webrtc-answer', async ({ from, answer }) => {
  const peerData = peers.get(from);
  if (!peerData) return;
  try {
    await peerData.pc.setRemoteDescription(new RTCSessionDescription(answer));
  } catch (err) {
    console.error('Set remote answer error:', err);
  }
});

socket.on('webrtc-ice-candidate', async ({ from, candidate }) => {
  const peerData = peers.get(from);
  if (!peerData) return;
  try {
    await peerData.pc.addIceCandidate(new RTCIceCandidate(candidate));
  } catch (_) {}
});

// Open Calls Sidebar List
socket.on('rooms-updated', (roomsList) => {
  callsList.innerHTML = '';
  roomsList.forEach(room => {
    const group = document.createElement('div');
    group.className = 'call-group';

    const item = document.createElement('div');
    item.className = 'call-item' + (room.id === currentRoomId ? ' active' : '');
    item.innerHTML = `
      <span>🔊 ${escapeHtml(room.name)}</span>
      <span class="call-count">${room.users.length}</span>
    `;
    item.addEventListener('click', () => {
      if (room.id !== currentRoomId) {
        joinRoom(room.id);
      }
    });
    group.appendChild(item);

    if (room.users.length > 0) {
      const membersDiv = document.createElement('div');
      membersDiv.className = 'call-members';
      room.users.forEach(u => {
        const m = document.createElement('div');
        m.className = 'call-member';
        const icons = `${u.mic ? '🎤' : ''}${u.cam ? '📷' : ''}${u.screen ? '🖥️' : ''}`;
        m.innerHTML = `
          <span class="member-dot"></span>
          <span>${escapeHtml(u.name)}</span>
          <span style="margin-left:auto;font-size:11px;">${icons}</span>
        `;
        membersDiv.appendChild(m);
      });
      group.appendChild(membersDiv);
    }

    callsList.appendChild(group);
  });
});

// Create new open call
btnNewCall.addEventListener('click', () => {
  newCallBox.classList.toggle('hidden');
  if (!newCallBox.classList.contains('hidden')) {
    newCallInput.focus();
  }
});

btnCreateCall.addEventListener('click', () => {
  const val = newCallInput.value.trim();
  if (!val) return;
  socket.emit('create-room', { roomName: val });
  newCallInput.value = '';
  newCallBox.classList.add('hidden');
});

newCallInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') btnCreateCall.click();
});

socket.on('room-created', ({ id }) => {
  joinRoom(id);
});

// Inline name change
selfNameInput.addEventListener('change', () => {
  const val = selfNameInput.value.trim();
  if (val) {
    selfName = val.slice(0, 20);
  } else {
    selfNameInput.value = selfName;
  }
  selfAvatar.textContent = selfName[0].toUpperCase();
  renderAllTiles();
  syncMediaState();
});

// Text Chat
chatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text) return;
  socket.emit('chat-message', { text });
  chatInput.value = '';
});

socket.on('chat-message', (msg) => {
  const div = document.createElement('div');
  div.className = 'chat-msg';
  div.innerHTML = `
    <div class="chat-msg-head">
      <span class="chat-author">${escapeHtml(msg.senderName)}</span>
      <span class="chat-time">${escapeHtml(msg.time)}</span>
    </div>
    <div class="chat-body">${escapeHtml(msg.text)}</div>
  `;
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
});

function appendSystemMessage(text) {
  const div = document.createElement('div');
  div.className = 'chat-system';
  div.textContent = text;
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

btnToggleChat.addEventListener('click', () => {
  chatPanel.classList.toggle('hidden');
  btnToggleChat.classList.toggle('active');
});

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
