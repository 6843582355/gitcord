# Render Voice & Video Call App

A lightweight, Discord-style browser voice, video, screen-sharing, and chat application ready to deploy on Render.com.

## Features
- **Instant Auto-Join**: Automatically assigns a guest name and drops you into `#General` on load—no login or username prompt required.
- **Open Calls Sidebar**: Live list of open voice channels (`General`, `Gaming`, `Chill`, plus any custom calls created) showing live participant counts and active members.
- **Audio, Video & Screen Share**: WebRTC peer-to-peer calling with customizable screen share resolution (720p/1080p/1440p), frame rate (15/30/60 FPS), bitrate, and system audio.
- **In-Call Text Chat**: Real-time room chat synced with whichever call you are currently in.

## Deploy on Render.com
1. Push this folder to a GitHub/GitLab repository.
2. On Render.com, create a new **Web Service** (or use Blueprint with `render.yaml`).
3. Set Build Command to `npm install` and Start Command to `npm start`.
