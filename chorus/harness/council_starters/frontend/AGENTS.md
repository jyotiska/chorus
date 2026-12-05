# Frontend starter (Vite + React 19 + Tailwind CSS + Lucide)

- Runtime: Node 24.
- Framework: Vite 6, React 19, TypeScript, Tailwind CSS v4 (`@tailwindcss/vite`), and `lucide-react`.
- Dev and preview servers bind `127.0.0.1:3000` (`--strictPort`) and proxy `/api` to `process.env.BACKEND_URL || "http://127.0.0.1:3001"`.
- Build with `npm run build`. Keep `node_modules/`, `dist/`, and secrets out of source control.
