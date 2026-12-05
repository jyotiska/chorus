# Bundled council web application starter

Modern full-stack starter used by `council-v1` sessions with `workspaceMode == "webapp"`.

- **`frontend/`**: Vite + React 19 + Tailwind CSS + `lucide-react` (TypeScript), listening on `127.0.0.1:3000` (`--strictPort`) and proxying `/api` to `BACKEND_URL` (default `http://127.0.0.1:3001`).
- **`backend/`**: Express 5 + Node 24 built-in `node:sqlite` (`DatabaseSync`), listening on `127.0.0.1:3001` (or `PORT`) and exposing `GET /api/health` -> `{"status": "ok"}`.

Run `npm run dev` (or `npm start`) in each project. Keep local databases, `node_modules/`, and build artifacts out of source control.
