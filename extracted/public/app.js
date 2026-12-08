const socket = io();

const ICE_SERVERS = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ]
};

// State
let selfId = null;
let selfName = '';
let currentRoom = null;
let localStream = null;
let screenStream = null;
let micEnabled = true;
let camEnabled = false;
let isSharingScreen = false;

// peerId -> { pc, name, stream, screenStream, mediaState }
const peers = new Map();

// DOM Elements
const openCallsList = document.getElementById('openCallsList');
const selfAvatar = document.getElementById('selfAvatar');
const selfNameDisplay = document.getElementById('selfNameDisplay');
const connectionStatus = document.getElementById('connectionStatus');
const activeRoomName = document.getElementById('activeRoomName');
const participantCount = document.getElementById('participantCount');
const videoGrid = document.getElementById('videoGrid');

const btnMic = document.getElementById('btnMic');
const micIcon = document.getElementById('micIcon');
const micLabel = document.getElementById('micLabel');

const btnCam = document.getElementById('btnCam');
const camLabel = document.getElementById('camLabel');

const btnScreen = document.getElementById('btnScreen');
const screenLabel = document.getElementById('screenLabel');

const btnToggleChat = document.getElementById('btnToggleChat');
const chatPanel = document.getElementById('chatPanel');
const chatRoomTitle = document.getElementById('chatRoomTitle');
const chatMessages = document.getElementById('chatMessages');
const chatForm = document.getElementById('chatForm');
const chatInput = document.getElementById('chatInput');

// Modals
const screenModal = document.getElementById('screenModal');
const newRoomModal = document.getElementById('newRoomModal');
const newRoomInput = document.getElementById('newRoomInput');

// Auto-generate friendly guest name and join General immediately on load
function generateGuestName() {
  const adjectives = ['Swift', 'Calm', 'Bright', 'Bold', 'Lucky', 'Clever', 'Chill', 'Nova'];
  const nouns = ['Fox', 'Panda', 'Falcon', 'Otter', 'Lynx', 'Wolf', 'Hawk', 'Bear'];
  const adj = adjectives[Math.floor(Math.random() * adjectives.length)];
  const noun = nouns[Math.floor(Math.random() * nouns.length)];
  const num = Math.floor(10 + Math.random() * 90);
  return `${adj}${noun}${num}`;
}

async function initMedia() {
  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: false
    });
  } catch (err) {
    console.warn('Mic access denied or unavailable:', err);
    localStream = new MediaStream();
    micEnabled = false;
    updateMicUI();
  }
}

window.addEventListener('DOMContentLoaded', async () => {
  selfName = generateGuestName();
  selfNameDisplay.textContent = selfName;
  selfAvatar.textContent = selfName[0];

  await initMedia();
  joinCall('General');
});

function joinCall(roomName) {
  if (currentRoom === roomName) return;
  cleanupPeers();
  chatMessages.innerHTML = '';
  socket.emit('join-room', { roomName, name: selfName });
}

function leaveCurrentCall() {
  if (!currentRoom) return;
  if (isSharingScreen) stopScreenShare();
  cleanupPeers();
  socket.emit('leave-call');
  currentRoom = null;
  activeRoomName.textContent = 'Not in a call';
  participantCount.textContent = '0 in call';
  connectionStatus.textContent = 'Disconnected';
  connectionStatus.style.color = 'var(--text-muted)';
  videoGrid.innerHTML = '';
  addSystemMessage('You left the call. Click any open call on the left to rejoin.');
}

function cleanupPeers() {
  for (const [, peer] of peers.entries()) {
    peer.pc.close();
  }
  peers.clear();
  renderGrid();
}

// Socket Events
socket.on('open-calls', (calls) => {
  renderOpenCalls(calls);
});

socket.on('room-joined', async ({ roomName, selfId: id, selfName: confirmedName, users }) => {
  selfId = id;
  selfName = confirmedName;
  currentRoom = roomName;

  selfNameDisplay.textContent = selfName;
  selfAvatar.textContent = selfName[0];
  activeRoomName.textContent = roomName;
  chatRoomTitle.textContent = roomName;
  chatInput.placeholder = `Message #${roomName}`;
  connectionStatus.textContent = `Connected • ${roomName}`;
  connectionStatus.style.color = 'var(--green)';

  addSystemMessage(`Joined #${roomName} as ${selfName}`);

  for (const user of users) {
    await createPeerConnection(user.id, user.name, true);
  }
  renderGrid();
});

socket.on('user-joined', async ({ id, name }) => {
  addSystemMessage(`${name} joined the call`);
  await createPeerConnection(id, name, false);
  renderGrid();
});

socket.on('user-left', ({ id, name }) => {
  if (peers.has(id)) {
    peers.get(id).pc.close();
    peers.delete(id);
    addSystemMessage(`${name} left the call`);
    renderGrid();
  }
});

socket.on('peer-media-state', ({ id, state }) => {
  if (peers.has(id)) {
    peers.get(id).mediaState = state;
    renderGrid();
  }
});

socket.on('signal', async ({ from, fromName, type, data }) => {
  let peer = peers.get(from);
  if (!peer) {
    peer = await createPeerConnection(from, fromName || 'Guest', false);
  }
  const pc = peer.pc;

  if (type === 'offer') {
    await pc.setRemoteDescription(new RTCSessionDescription(data));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    socket.emit('signal', { to: from, type: 'answer', data: pc.localDescription });
  } else if (type === 'answer') {
    await pc.setRemoteDescription(new RTCSessionDescription(data));
  } else if (type === 'candidate') {
    try {
      await pc.addIceCandidate(new RTCIceCandidate(data));
    } catch (e) {
      console.error('ICE error:', e);
    }
  }
});

socket.on('chat-message', (msg) => {
  const div = document.createElement('div');
  div.className = 'chat-msg';
  div.innerHTML = `
    <div class="chat-msg-header">
      <span class="chat-author">${escapeHtml(msg.senderName)}</span>
      <span class="chat-time">${msg.time}</span>
    </div>
    <div class="chat-text">${escapeHtml(msg.text)}</div>
  `;
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
});

function addSystemMessage(text) {
  const div = document.createElement('div');
  div.className = 'chat-system';
  div.textContent = text;
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

// WebRTC Peer Management
async function createPeerConnection(peerId, peerName, isInitiator) {
  const pc = new RTCPeerConnection(ICE_SERVERS);
  const peerObj = {
    pc,
    name: peerName,
    stream: new MediaStream(),
    mediaState: { mic: true, cam: false, screen: false }
  };
  peers.set(peerId, peerObj);

  // Add local audio/video tracks
  if (localStream) {
    localStream.getTracks().forEach(track => pc.addTrack(track, localStream));
  }

  // Add screen track if currently sharing
  if (isSharingScreen && screenStream) {
    screenStream.getTracks().forEach(track => pc.addTrack(track, screenStream));
  }

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      socket.emit('signal', { to: peerId, type: 'candidate', data: event.candidate });
    }
  };

  pc.ontrack = (event) => {
    event.streams[0].getTracks().forEach(track => {
      if (!peerObj.stream.getTrackById(track.id)) {
        peerObj.stream.addTrack(track);
      }
    });
    renderGrid();
  };

  if (isInitiator) {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    socket.emit('signal', { to: peerId, type: 'offer', data: pc.localDescription });
  }

  return peerObj;
}

async function renegotiateAll() {
  for (const [peerId, peer] of peers.entries()) {
    try {
      const offer = await peer.pc.createOffer();
      await peer.pc.setLocalDescription(offer);
      socket.emit('signal', { to: peerId, type: 'offer', data: peer.pc.localDescription });
    } catch (e) {
      console.error('Renegotiation failed:', e);
    }
  }
}

function broadcastMediaState() {
  socket.emit('media-state', {
    mic: micEnabled,
    cam: camEnabled,
    screen: isSharingScreen
  });
}

// Controls: Microphone
btnMic.addEventListener('click', async () => {
  if (!localStream || localStream.getAudioTracks().length === 0) {
    try {
      const audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const audioTrack = audioStream.getAudioTracks()[0];
      if (!localStream) localStream = new MediaStream();
      localStream.addTrack(audioTrack);
      for (const [, peer] of peers.entries()) {
        peer.pc.addTrack(audioTrack, localStream);
      }
      await renegotiateAll();
      micEnabled = true;
    } catch (e) {
      alert('Could not access microphone.');
      return;
    }
  } else {
    micEnabled = !micEnabled;
    localStream.getAudioTracks().forEach(t => (t.enabled = micEnabled));
  }
  updateMicUI();
  broadcastMediaState();
  renderGrid();
});

function updateMicUI() {
  if (micEnabled) {
    btnMic.classList.remove('muted');
    micIcon.textContent = '🎤';
    micLabel.textContent = 'Mute';
  } else {
    btnMic.classList.add('muted');
    micIcon.textContent = '🔇';
    micLabel.textContent = 'Unmute';
  }
}

// Controls: Camera
btnCam.addEventListener('click', async () => {
  if (!camEnabled) {
    try {
      const camStream = await navigator.mediaDevices.getUserMedia({ video: true });
      const videoTrack = camStream.getVideoTracks()[0];
      if (!localStream) localStream = new MediaStream();
      localStream.addTrack(videoTrack);

      for (const [, peer] of peers.entries()) {
        peer.pc.addTrack(videoTrack, localStream);
      }
      await renegotiateAll();
      camEnabled = true;
      btnCam.classList.add('active');
      camLabel.textContent = 'Stop Cam';
    } catch (e) {
      alert('Could not access camera.');
    }
  } else {
    camEnabled = false;
    btnCam.classList.remove('active');
    camLabel.textContent = 'Camera';

    if (localStream) {
      localStream.getVideoTracks().forEach(track => {
        track.stop();
        localStream.removeTrack(track);
        for (const [, peer] of peers.entries()) {
          const sender = peer.pc.getSenders().find(s => s.track === track);
          if (sender) peer.pc.removeTrack(sender);
        }
      });
      await renegotiateAll();
    }
  }
  broadcastMediaState();
  renderGrid();
});

// Controls: Screen Share
btnScreen.addEventListener('click', () => {
  if (isSharingScreen) {
    stopScreenShare();
  } else {
    screenModal.classList.remove('hidden');
  }
});

document.getElementById('btnCancelScreen').addEventListener('click', () => {
  screenModal.classList.add('hidden');
});

document.getElementById('btnStartScreen').addEventListener('click', async () => {
  screenModal.classList.add('hidden');
  const height = parseInt(document.getElementById('ssResolution').value, 10);
  const frameRate = parseInt(document.getElementById('ssFps').value, 10);
  const maxBitrate = parseInt(document.getElementById('ssBitrate').value, 10);
  const shareAudio = document.getElementById('ssAudio').checked;

  try {
    screenStream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        height: { ideal: height },
        frameRate: { ideal: frameRate }
      },
      audio: shareAudio
    });

    const screenVideoTrack = screenStream.getVideoTracks()[0];
    screenVideoTrack.onended = () => stopScreenShare();

    for (const [, peer] of peers.entries()) {
      screenStream.getTracks().forEach(track => {
        const sender = peer.pc.addTrack(track, screenStream);
        if (track.kind === 'video') {
          const params = sender.getParameters();
          if (!params.encodings) params.encodings = [{}];
          params.encodings[0].maxBitrate = maxBitrate;
          sender.setParameters(params).catch(() => {});
        }
      });
    }

    await renegotiateAll();
    isSharingScreen = true;
    btnScreen.classList.add('active');
    screenLabel.textContent = 'Stop Share';
    broadcastMediaState();
    renderGrid();
  } catch (err) {
    console.warn('Screen share cancelled or failed:', err);
  }
});

async function stopScreenShare() {
  if (!isSharingScreen) return;
  isSharingScreen = false;
  btnScreen.classList.remove('active');
  screenLabel.textContent = 'Share Screen';

  if (screenStream) {
    screenStream.getTracks().forEach(track => {
      track.stop();
      for (const [, peer] of peers.entries()) {
        const sender = peer.pc.getSenders().find(s => s.track === track);
        if (sender) peer.pc.removeTrack(sender);
      }
    });
    screenStream = null;
    await renegotiateAll();
  }
  broadcastMediaState();
  renderGrid();
}

// Leave & Chat Toggle
document.getElementById('btnLeaveMain').addEventListener('click', leaveCurrentCall);
document.getElementById('btnDisconnect').addEventListener('click', leaveCurrentCall);

btnToggleChat.addEventListener('click', () => {
  chatPanel.classList.toggle('hidden');
  btnToggleChat.classList.toggle('active');
});

chatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text || !currentRoom) return;
  socket.emit('chat-message', text);
  chatInput.value = '';
});

// Create New Call Room Modal
function openNewRoomModal() {
  newRoomInput.value = '';
  newRoomModal.classList.remove('hidden');
  newRoomInput.focus();
}

document.getElementById('btnNewRoom').addEventListener('click', openNewRoomModal);
document.getElementById('btnCreateCallSmall').addEventListener('click', openNewRoomModal);
document.getElementById('btnCancelRoom').addEventListener('click', () => {
  newRoomModal.classList.add('hidden');
});

document.getElementById('btnConfirmRoom').addEventListener('click', () => {
  const name = newRoomInput.value.trim();
  if (name) {
    newRoomModal.classList.add('hidden');
    joinCall(name);
  }
});

newRoomInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    document.getElementById('btnConfirmRoom').click();
  }
});

// Render Open Calls List in Sidebar
function renderOpenCalls(calls) {
  openCallsList.innerHTML = '';
  calls.forEach(call => {
    const group = document.createElement('div');
    group.className = 'call-group';

    const item = document.createElement('div');
    item.className = `call-item ${call.name === currentRoom ? 'active' : ''}`;
    item.innerHTML = `
      <div class="call-item-left">
        <span>🔊</span>
        <span>${escapeHtml(call.name)}</span>
      </div>
      <span class="call-count">${call.count}</span>
    `;
    item.addEventListener('click', () => joinCall(call.name));
    group.appendChild(item);

    if (call.users && call.users.length > 0) {
      const sub = document.createElement('div');
      sub.className = 'call-members-sub';
      call.users.forEach(u => {
        const memberDiv = document.createElement('div');
        memberDiv.className = 'sub-member';
        memberDiv.innerHTML = `<span class="sub-dot"></span><span>${escapeHtml(u.name)}</span>`;
        sub.appendChild(memberDiv);
      });
      group.appendChild(sub);
    }

    openCallsList.appendChild(group);
  });
}

// Render Video & Participant Tiles
function renderGrid() {
  if (!currentRoom) return;
  videoGrid.innerHTML = '';

  const totalCount = 1 + peers.size;
  participantCount.textContent = `${totalCount} in call`;

  // 1. Self Tile
  const selfTile = document.createElement('div');
  selfTile.className = 'tile';
  if (camEnabled && localStream && localStream.getVideoTracks().length > 0) {
    const vid = document.createElement('video');
    vid.autoplay = true;
    vid.muted = true;
    vid.playsInline = true;
    vid.srcObject = localStream;
    selfTile.appendChild(vid);
  } else {
    const av = document.createElement('div');
    av.className = 'tile-avatar';
    av.textContent = selfName[0] || 'U';
    selfTile.appendChild(av);
  }
  const selfLabel = document.createElement('div');
  selfLabel.className = 'tile-label';
  selfLabel.textContent = `${selfName} (You) ${micEnabled ? '' : '🔇'}`;
  selfTile.appendChild(selfLabel);
  videoGrid.appendChild(selfTile);

  // 2. Self Screen Share Tile
  if (isSharingScreen && screenStream) {
    const screenTile = document.createElement('div');
    screenTile.className = 'tile screen-tile';
    const vid = document.createElement('video');
    vid.autoplay = true;
    vid.muted = true;
    vid.playsInline = true;
    vid.srcObject = screenStream;
    screenTile.appendChild(vid);

    const lbl = document.createElement('div');
    lbl.className = 'tile-label';
    lbl.textContent = `🖥️ Your Screen`;
    screenTile.appendChild(lbl);
    videoGrid.appendChild(screenTile);
  }

  // 3. Remote Peer Tiles
  for (const [, peer] of peers.entries()) {
    const videoTracks = peer.stream.getVideoTracks();

    // Primary camera/avatar tile
    const tile = document.createElement('div');
    tile.className = 'tile';

    // Always attach audio element for peer audio
    const audioEl = document.createElement('audio');
    audioEl.autoplay = true;
    audioEl.srcObject = peer.stream;
    tile.appendChild(audioEl);

    if (videoTracks.length > 0) {
      const camStream = new MediaStream([videoTracks[0]]);
      const vid = document.createElement('video');
      vid.autoplay = true;
      vid.playsInline = true;
      vid.muted = true;
      vid.srcObject = camStream;
      tile.appendChild(vid);
      if (peer.mediaState.screen && videoTracks.length === 1) {
        tile.classList.add('screen-tile');
      }
    } else {
      const av = document.createElement('div');
      av.className = 'tile-avatar';
      av.textContent = (peer.name || 'G')[0].toUpperCase();
      tile.appendChild(av);
    }

    const lbl = document.createElement('div');
    lbl.className = 'tile-label';
    lbl.textContent = `${peer.name} ${peer.mediaState.mic ? '' : '🔇'}`;
    tile.appendChild(lbl);
    videoGrid.appendChild(tile);

    // Extra tile if peer has both camera AND screen share active
    if (videoTracks.length > 1) {
      const extraTile = document.createElement('div');
      extraTile.className = 'tile screen-tile';
      const screenOnlyStream = new MediaStream([videoTracks[1]]);
      const vid = document.createElement('video');
      vid.autoplay = true;
      vid.playsInline = true;
      vid.muted = true;
      vid.srcObject = screenOnlyStream;
      extraTile.appendChild(vid);

      const extraLbl = document.createElement('div');
      extraLbl.className = 'tile-label';
      extraLbl.textContent = `🖥️ ${peer.name}'s Screen`;
      extraTile.appendChild(extraLbl);
      videoGrid.appendChild(extraTile);
    }
  }
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, (m) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[m]));
}
