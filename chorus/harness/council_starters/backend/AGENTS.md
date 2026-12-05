# Backend starter (Express 5 + Node 24 `node:sqlite`)

- Runtime: Node 24 ESM (`"type": "module"`).
- Framework: Express 5 (`express`) and Node 24 built-in `node:sqlite` (`DatabaseSync`) — zero native C++ `node-gyp` build dependencies.
- Database helper lives in `db.mjs` (`data.sqlite` is git-excluded).
- Listens on `127.0.0.1:${Number(process.env.PORT || 3001)}` and exposes `GET /api/health` -> `{"status": "ok"}`.
- Keep `node_modules/`, `data.sqlite*`, and credentials out of source control.
