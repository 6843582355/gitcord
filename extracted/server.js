const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

app.use(express.static(path.join(__dirname, 'public')));

// Track active rooms and connected users
// Default open channels always visible
const DEFAULT_ROOMS = ['General', 'Gaming', 'Chill'];
const rooms = new Map();

DEFAULT_ROOMS.forEach(name => {
  rooms.set(name, new Map());
});

function getOpenCallsList() {
  const list = [];
  for (const [roomName, members] of rooms.entries()) {
    list.push({
      name: roomName,
      count: members.size,
      users: Array.from(members.values()).map(u => ({ id: u.id, name: u.name }))
    });
  }
  return list;
}

function broadcastRoomList() {
  io.emit('open-calls', getOpenCallsList());
}

io.on('connection', (socket) => {
  let currentRoom = null;
  let userName = `User-${socket.id.slice(0, 4)}`;

  // Send initial list of open calls immediately
  socket.emit('open-calls', getOpenCallsList());

  socket.on('join-room', ({ roomName, name }) => {
    const targetRoom = (roomName || 'General').trim() || 'General';
    if (name && name.trim()) {
      userName = name.trim().slice(0, 24);
    }

    // Leave previous room if any
    if (currentRoom && rooms.has(currentRoom)) {
      const prevMembers = rooms.get(currentRoom);
      prevMembers.delete(socket.id);
      socket.leave(currentRoom);
      socket.to(currentRoom).emit('user-left', { id: socket.id, name: userName });
      if (prevMembers.size === 0 && !DEFAULT_ROOMS.includes(currentRoom)) {
        rooms.delete(currentRoom);
      }
    }

    currentRoom = targetRoom;
    if (!rooms.has(currentRoom)) {
      rooms.set(currentRoom, new Map());
    }

    const members = rooms.get(currentRoom);
    const existingUsers = Array.from(members.values());

    members.set(socket.id, { id: socket.id, name: userName });
    socket.join(currentRoom);

    // Tell joining user who is already in the room
    socket.emit('room-joined', {
      roomName: currentRoom,
      selfId: socket.id,
      selfName: userName,
      users: existingUsers
    });

    // Notify others in room
    socket.to(currentRoom).emit('user-joined', { id: socket.id, name: userName });
    broadcastRoomList();
  });

  socket.on('leave-call', () => {
    if (currentRoom && rooms.has(currentRoom)) {
      const members = rooms.get(currentRoom);
      members.delete(socket.id);
      socket.leave(currentRoom);
      socket.to(currentRoom).emit('user-left', { id: socket.id, name: userName });
      if (members.size === 0 && !DEFAULT_ROOMS.includes(currentRoom)) {
        rooms.delete(currentRoom);
      }
      currentRoom = null;
      broadcastRoomList();
    }
  });

  // WebRTC Signaling
  socket.on('signal', ({ to, type, data }) => {
    io.to(to).emit('signal', {
      from: socket.id,
      fromName: userName,
      type,
      data
    });
  });

  // Media state updates (mute, cam, screenshare)
  socket.on('media-state', (state) => {
    if (currentRoom) {
      socket.to(currentRoom).emit('peer-media-state', {
        id: socket.id,
        state
      });
    }
  });

  // Chat messages inside call
  socket.on('chat-message', (text) => {
    if (!currentRoom || !text || !text.trim()) return;
    const msg = {
      id: Date.now() + '-' + socket.id.slice(0, 4),
      senderId: socket.id,
      senderName: userName,
      text: text.trim().slice(0, 1000),
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };
    io.to(currentRoom).emit('chat-message', msg);
  });

  socket.on('disconnect', () => {
    if (currentRoom && rooms.has(currentRoom)) {
      const members = rooms.get(currentRoom);
      members.delete(socket.id);
      socket.to(currentRoom).emit('user-left', { id: socket.id, name: userName });
      if (members.size === 0 && !DEFAULT_ROOMS.includes(currentRoom)) {
        rooms.delete(currentRoom);
      }
      broadcastRoomList();
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
