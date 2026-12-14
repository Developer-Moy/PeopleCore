# PeopleCore HRMS

Basic pure MERN monorepo setup for DataPollex PeopleCore HRMS.

## Structure

- `client/` — React + Vite frontend
- `server/` — Node.js + Express + Mongoose backend

## Setup

1. Install dependencies from the root:

   ```bash
   npm install
   ```

2. Create environment files:

   ```bash
   cp server/.env.example server/.env
   cp client/.env.example client/.env
   ```

3. Start backend and frontend in separate terminals:

   ```bash
   npm run dev:server
   npm run dev:client
   ```
