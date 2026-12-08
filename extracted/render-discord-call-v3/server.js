const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

app.use(express.static(path.join(__dirname, 'public')));

// In-memory state for open calls
const rooms = new Map([
  ['general', { id: 'general', name: 'General', users: new Map() }],
  ['gaming', { id: 'gaming', name: 'Gaming', users: new Map() }],
  ['chill', { id: 'chill', name: 'Chill Lounge', users: new Map() }]
]);

function getRoomsSummary() {
  const list = [];
  for (const room of rooms.values()) {
    list.push({
      id: room.id,
      name: room.name,
      users: Array.from(room.users.values())
    });
  }
  return list;
}

function broadcastRooms() {
  io.emit('rooms-updated', getRoomsSummary());
}

io.on('connection', (socket) => {
  let currentRoomId = null;
  let userInfo = null;

  // Send current list of calls immediately
  socket.emit('rooms-updated', getRoomsSummary());

  socket.on('join-room', ({ roomId, name }) => {
    // Leave previous room if any
    if (currentRoomId && rooms.has(currentRoomId)) {
      const oldRoom = rooms.get(currentRoomId);
      oldRoom.users.delete(socket.id);
      socket.leave(currentRoomId);
      socket.to(currentRoomId).emit('user-left', socket.id);
    }

    const cleanId = (roomId || 'general').toLowerCase().replace(/[^a-z0-9-_]/g, '') || 'general';
    if (!rooms.has(cleanId)) {
      rooms.set(cleanId, {
        id: cleanId,
        name: (name && roomId) ? roomId.slice(0, 24) : cleanId,
        users: new Map()
      });
    }

    const room = rooms.get(cleanId);
    currentRoomId = cleanId;
    userInfo = {
      id: socket.id,
      name: (name || 'Guest').slice(0, 24),
      mic: false,
      cam: false,
      screen: false
    };

    room.users.set(socket.id, userInfo);
    socket.join(cleanId);

    // Send existing peers in this room to the new joiner
    const existingPeers = Array.from(room.users.values()).filter(u => u.id !== socket.id);
    socket.emit('room-joined', {
      roomId: room.id,
      roomName: room.name,
      peers: existingPeers
    });

    // Notify existing peers
    socket.to(cleanId).emit('user-joined', userInfo);
    broadcastRooms();
  });

  socket.on('create-room', ({ roomName }) => {
    if (!roomName || !roomName.trim()) return;
    const label = roomName.trim().slice(0, 24);
    const id = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || ('call-' + Date.now());
    if (!rooms.has(id)) {
      rooms.set(id, { id, name: label, users: new Map() });
      broadcastRooms();
    }
    socket.emit('room-created', { id, name: rooms.get(id).name });
  });

  // WebRTC Signaling
  socket.on('webrtc-offer', ({ to, offer }) => {
    io.to(to).emit('webrtc-offer', { from: socket.id, offer, user: userInfo });
  });

  socket.on('webrtc-answer', ({ to, answer }) => {
    io.to(to).emit('webrtc-answer', { from: socket.id, answer });
  });

  socket.on('webrtc-ice-candidate', ({ to, candidate }) => {
    io.to(to).emit('webrtc-ice-candidate', { from: socket.id, candidate });
  });

  // Media status updates (mic/cam/screen indicators)
  socket.on('media-state', (state) => {
    if (!currentRoomId || !rooms.has(currentRoomId) || !userInfo) return;
    Object.assign(userInfo, state);
    rooms.get(currentRoomId).users.set(socket.id, userInfo);
    socket.to(currentRoomId).emit('peer-media-state', { id: socket.id, state: userInfo });
    broadcastRooms();
  });

  // Room text chat
  socket.on('chat-message', ({ text }) => {
    if (!currentRoomId || !userInfo || !text || !text.trim()) return;
    const msg = {
      id: Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      senderId: socket.id,
      senderName: userInfo.name,
      text: text.trim().slice(0, 1000),
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };
    io.to(currentRoomId).emit('chat-message', msg);
  });

  socket.on('disconnect', () => {
    if (currentRoomId && rooms.has(currentRoomId)) {
      const room = rooms.get(currentRoomId);
      room.users.delete(socket.id);
      socket.to(currentRoomId).emit('user-left', socket.id);
      // Remove empty custom rooms
      if (room.users.size === 0 && !['general', 'gaming', 'chill'].includes(room.id)) {
        rooms.delete(room.id);
      }
      broadcastRooms();
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on http://0.0.0.0:${PORT}`);
});
