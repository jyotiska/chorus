"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Monitor,
  Play,
  RefreshCw,
  RotateCw,
  Smartphone,
  Square,
} from "lucide-react";
import {
  HarnessClient,
  type DeliverablePreviewList,
  type WorkspaceAction,
  type WorkspaceRuntime,
} from "@/lib/api/chorus/harness-client";
import { RuntimeTerminal } from "./runtime-terminal";
import { message } from "./shell";

const client = new HarnessClient();

function resolveDeliverableRelative(basePath: string, href: string): string | null {
  if (!href || /^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(href)) return null;
  try {
    const [rawPath] = href.split(/[?#]/);
    const parts = rawPath.startsWith("/") ? [] : basePath.split("/").slice(0, -1);
    for (const part of decodeURIComponent(rawPath).split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") {
        if (!parts.length) return null;
        parts.pop();
      } else if (part.includes("\\") || part.includes("\0")) return null;
      else parts.push(part);
    }
    const joined = parts.join("/");
    return joined.startsWith("deliverables/") ? joined : null;
  } catch {
    return null;
  }
}

function DeliverablesPreview({
  id,
  deliverables,
  liveUpdatedRevision,
  error,
  loading,
  onReloadList,
  onClearUpdatedNotice,
}: {
  id: string;
  deliverables: DeliverablePreviewList | undefined;
  liveUpdatedRevision: string | null;
  error: string;
  loading: boolean;
  onReloadList: () => void;
  onClearUpdatedNotice: () => void;
}) {
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
  const [autoReload, setAutoReload] = useState(true);
  const [pinnedDeliverables, setPinnedDeliverables] = useState<DeliverablePreviewList | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [reloadCount, setReloadCount] = useState(0);
  const [markdown, setMarkdown] = useState<{ key: string; text: string; error: string } | null>(null);

  const displayed = !autoReload && pinnedDeliverables ? pinnedDeliverables : deliverables;
  const activeRevision = displayed?.revision ?? null;
  const latestRevision = deliverables?.revision ?? null;
  const hasPendingUpdate = Boolean(!autoReload && latestRevision && activeRevision && latestRevision !== activeRevision);
  const showAutoUpdated = Boolean(autoReload && liveUpdatedRevision && liveUpdatedRevision === activeRevision);

  const previewableFiles = (displayed?.files ?? []).filter(
    (file) => file.kind === "html" || file.kind === "markdown",
  );

  let activeFile = previewableFiles[0] ?? null;
  if (selectedPath) {
    const match = previewableFiles.find((file) => file.path === selectedPath);
    if (match) activeFile = match;
  } else if (displayed?.entryPath) {
    const entry = previewableFiles.find((file) => file.path === displayed.entryPath);
    if (entry) activeFile = entry;
  }

  const previewUrl =
    activeFile && activeRevision
      ? client.deliverablePreviewUrl(id, activeRevision, activeFile.path)
      : null;

  const markdownKey =
    activeFile?.kind === "markdown" && previewUrl ? `${previewUrl}#${reloadCount}` : null;

  useEffect(() => {
    if (!markdownKey || !previewUrl) return;
    let cancelled = false;
    fetch(previewUrl, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Could not load deliverable (HTTP ${response.status}).`);
        return response.text();
      })
      .then((text) => {
        if (!cancelled) setMarkdown({ key: markdownKey, text, error: "" });
      })
      .catch((fetchError: unknown) => {
        if (!cancelled) setMarkdown({ key: markdownKey, text: "", error: message(fetchError) });
      });
    return () => {
      cancelled = true;
    };
  }, [markdownKey, previewUrl]);

  function reloadNow() {
    if (!autoReload) setPinnedDeliverables(deliverables ?? null);
    onClearUpdatedNotice();
    setReloadCount((count) => count + 1);
    onReloadList();
  }

  function toggleAutoReload() {
    if (autoReload) {
      setAutoReload(false);
      setPinnedDeliverables(deliverables ?? null);
    } else {
      setAutoReload(true);
      setPinnedDeliverables(null);
    }
  }

  const loadedMarkdown = markdown?.key === markdownKey ? markdown : null;

  return (
    <section className="runtime-pane" aria-label="Browser workspace">
      <div className="runtime-toolbar deliverables-toolbar">
        {previewableFiles.length > 1 ? (
          <label className="runtime-select">
            Deliverable
            <select
              aria-label="Deliverable file"
              value={activeFile?.path ?? ""}
              onChange={(event) => setSelectedPath(event.target.value)}
            >
              {previewableFiles.map((file) => (
                <option key={file.path} value={file.path}>
                  {file.path.replace(/^deliverables\//, "")}
                </option>
              ))}
            </select>
          </label>
        ) : activeFile ? (
          <code className="deliverable-path" title={activeFile.path}>
            {activeFile.path}
          </code>
        ) : null}

        <div role="group" aria-label="Preview viewport" className="runtime-segmented">
          <button
            type="button"
            aria-pressed={viewport === "desktop"}
            onClick={() => setViewport("desktop")}
          >
            <Monitor />
            Desktop
          </button>
          <button
            type="button"
            aria-pressed={viewport === "mobile"}
            onClick={() => setViewport("mobile")}
          >
            <Smartphone />
            Mobile
          </button>
        </div>

        <button type="button" onClick={reloadNow}>
          <RotateCw />
          Reload
        </button>

        <button
          type="button"
          className={autoReload ? "runtime-toggle-active" : undefined}
          aria-pressed={autoReload}
          onClick={toggleAutoReload}
        >
          Auto-reload
        </button>

        {activeFile?.kind === "html" && previewUrl && (
          <a
            className="runtime-link-btn"
            aria-label="Open in new tab"
            title="Open in new tab"
            href={previewUrl}
            target="_blank"
            rel="noreferrer"
          >
            <ExternalLink />
            Open in new tab
          </a>
        )}

        {activeRevision && (
          <code className="runtime-commit" title={activeRevision}>
            {activeRevision.slice(0, 12)}
          </code>
        )}

        {hasPendingUpdate ? (
          <button type="button" className="runtime-update-pill" onClick={reloadNow}>
            <RefreshCw />
            Updated on main · Reload
          </button>
        ) : showAutoUpdated ? (
          <span role="status" className="runtime-updated-pill">
            Updated on main
          </span>
        ) : null}
      </div>

      {error && (
        <p role="alert" className="runtime-error">
          {error}
        </p>
      )}

      {loading && !displayed ? (
        <div className="runtime-placeholder" role="status">
          Loading deliverables…
        </div>
      ) : !activeFile ? (
        <div className="runtime-placeholder runtime-empty" role="status">
          Waiting for council to merge the first deliverable into main…
        </div>
      ) : activeFile.kind === "html" && previewUrl ? (
        <div className={`runtime-stage${viewport === "mobile" ? " runtime-stage-mobile" : ""}`}>
          <iframe
            key={`${activeRevision}:${activeFile.path}:${reloadCount}`}
            src={previewUrl}
            title="Deliverable preview"
            className={`runtime-frame${viewport === "mobile" ? " runtime-frame-mobile" : ""}`}
            sandbox="allow-scripts allow-downloads"
            referrerPolicy="no-referrer"
          />
        </div>
      ) : (
        <div className={`runtime-stage${viewport === "mobile" ? " runtime-stage-mobile" : ""}`}>
          {loadedMarkdown?.error ? (
            <p role="alert" className="runtime-error">
              {loadedMarkdown.error}
            </p>
          ) : !loadedMarkdown ? (
            <div className="runtime-placeholder" role="status">
              Loading Markdown preview…
            </div>
          ) : (
            <article
              aria-label="Markdown deliverable preview"
              className={`runtime-markdown${viewport === "mobile" ? " runtime-frame-mobile" : ""}`}
            >
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                skipHtml
                components={{
                  pre: ({ children }) => <pre tabIndex={0}>{children}</pre>,
                  a: ({ children, href }) => {
                    if (href?.startsWith("#")) return <a href={href}>{children}</a>;
                    if (href && /^(https?:|mailto:)/i.test(href)) {
                      return (
                        <a href={href} target="_blank" rel="noreferrer">
                          {children}
                        </a>
                      );
                    }
                    const target = href && resolveDeliverableRelative(activeFile.path, href);
                    if (target && previewableFiles.some((item) => item.path === target)) {
                      return (
                        <button
                          type="button"
                          className="runtime-md-link"
                          onClick={() => setSelectedPath(target)}
                        >
                          {children}
                        </button>
                      );
                    }
                    return <span>{children}</span>;
                  },
                  img: ({ alt, src }) => {
                    const target =
                      typeof src === "string" && activeRevision
                        ? resolveDeliverableRelative(activeFile.path, src)
                        : null;
                    if (!target || !activeRevision) return <span>{alt || "Image omitted"}</span>;
                    return (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        alt={alt || ""}
                        loading="lazy"
                        src={client.deliverablePreviewUrl(id, activeRevision, target)}
                      />
                    );
                  },
                }}
              >
                {loadedMarkdown.text}
              </ReactMarkdown>
            </article>
          )}
        </div>
      )}
    </section>
  );
}

function PreviewFrame({ home }: { home: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const origin = new URL(home).origin;
  const [navigation, setNavigation] = useState({ url: home, back: false, forward: false, available: true });
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState("");
  const source = `${origin}/.chorus-preview/?${new URLSearchParams({ parent: window.location.origin })}`;

  useEffect(() => {
    function receive(event: MessageEvent) {
      const data = event.data;
      if (event.origin !== origin || event.source !== frame.current?.contentWindow ||
          data?.type !== "chorus-preview-location" || typeof data.url !== "string") return;
      try {
        if (new URL(data.url).origin !== origin) return;
      } catch { return; }
      setNavigation({ url: data.url, back: data.back === true, forward: data.forward === true, available: data.available === true });
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [origin]);

  function command(action: "open" | "back" | "forward" | "refresh", url?: string) {
    frame.current?.contentWindow?.postMessage({ type: "chorus-preview-command", action, url }, origin);
  }

  function open(event: FormEvent) {
    event.preventDefault();
    try {
      const url = new URL((draft ?? navigation.url).trim(), origin);
      if (url.origin !== origin || url.pathname.startsWith("/.chorus-preview/")) throw new Error();
      setError("");
      setDraft(undefined);
      command("open", url.href);
    } catch {
      setError("Enter a path or a URL for the selected forwarded port.");
    }
  }

  return <>
    <form className="runtime-navigation" onSubmit={open}>
      <button type="button" aria-label="Back" disabled={!navigation.back} onClick={() => command("back")}><ArrowLeft /></button>
      <button type="button" aria-label="Forward" disabled={!navigation.forward} onClick={() => command("forward")}><ArrowRight /></button>
      <button type="button" aria-label="Refresh" onClick={() => command("refresh")}><RotateCw /></button>
      <input aria-label="Address" spellCheck={false} value={draft ?? navigation.url} onChange={(event) => setDraft(event.target.value)} />
      <button type="submit">Go</button>
      <a aria-label="Open in new tab" title="Open in new tab" href={navigation.url} target="_blank" rel="noreferrer"><ExternalLink /></a>
    </form>
    {error && <p role="alert" className="runtime-error">{error}</p>}
    {!navigation.available && <p role="status">The page could not be displayed in the preview. Try opening it in a new tab.</p>}
    <iframe ref={frame} src={source} title="Application preview" className="runtime-frame"
      sandbox="allow-scripts allow-same-origin allow-forms" referrerPolicy="no-referrer" />
  </>;
}

export function RepositoryRuntime({
  id,
  view,
  terminalOpened,
  workspaceMode,
  mainCommit,
  runtimeReset,
}: {
  id: string;
  view: "Browser" | "Terminal" | null;
  terminalOpened: boolean;
  workspaceMode: "deliverables" | "webapp" | null;
  mainCommit: string;
  runtimeReset: () => void;
}) {
  const [runtime, setRuntime] = useState<WorkspaceRuntime>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState("");
  const [port, setPort] = useState("");
  const [selectedPort, setSelectedPort] = useState<number>();
  const [deliverablesState, setDeliverablesState] = useState<{
    commit: string;
    data?: DeliverablePreviewList;
    error: string;
  } | null>(null);
  const [liveUpdatedRevision, setLiveUpdatedRevision] = useState<string | null>(null);
  const [deliverablesTick, setDeliverablesTick] = useState(0);
  const mutation = useRef(false);
  const sequence = useRef(0);
  const selected = runtime?.forwards.find((route) => route.port === (selectedPort ?? 3000)) ?? runtime?.forwards[0];
  const active = view !== null;
  const isDeliverablesMode = workspaceMode === "deliverables";
  const needDockerStatus = active && (view === "Terminal" || !isDeliverablesMode);
  const shouldLoadDeliverables = active && view === "Browser" && (isDeliverablesMode || (runtime !== undefined && !runtime.enabled));

  useEffect(() => {
    if (!needDockerStatus) return;
    let cancelled = false;
    let timeout: ReturnType<typeof setTimeout>;
    async function refresh() {
      const generation = sequence.current;
      if (!mutation.current) {
        try {
          const next = await client.runtime(id);
          if (!cancelled && generation === sequence.current) setRuntime(next);
        } catch (err) {
          if (!cancelled && generation === sequence.current) setError(message(err));
        }
      }
      if (!cancelled) timeout = setTimeout(refresh, 1000);
    }
    void refresh();
    return () => { cancelled = true; clearTimeout(timeout); };
  }, [id, needDockerStatus]);

  useEffect(() => {
    if (!shouldLoadDeliverables) return;
    let cancelled = false;
    client
      .deliverables(id, mainCommit)
      .then((list) => {
        if (cancelled) return;
        setDeliverablesState((previous) => {
          if (previous?.data && previous.data.revision !== list.revision) {
            setLiveUpdatedRevision(list.revision);
          }
          return { commit: mainCommit, data: list, error: "" };
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setDeliverablesState((previous) => ({
          commit: mainCommit,
          data: previous?.data,
          error: message(err),
        }));
      });
    return () => {
      cancelled = true;
    };
  }, [id, mainCommit, shouldLoadDeliverables, deliverablesTick]);

  const reloadDeliverables = useCallback(() => {
    setDeliverablesTick((tick) => tick + 1);
  }, []);

  const clearUpdatedNotice = useCallback(() => {
    setLiveUpdatedRevision(null);
  }, []);

  async function perform(action: WorkspaceAction["action"], portNumber?: number) {
    if (mutation.current) return;
    mutation.current = true;
    sequence.current++;
    setPending(action);
    setError("");
    try {
      const next = await client.runtimeAction(id, { action, port: portNumber ?? null });
      setRuntime(next);
      if (action === "reset") {
        setSelectedPort(undefined);
        runtimeReset();
      }
      if (action === "run") setSelectedPort(3000);
      if (action === "forward") {
        setSelectedPort(portNumber);
        setPort("");
      }
    } catch (err) {
      setError(message(err));
    } finally {
      mutation.current = false;
      setPending("");
    }
  }

  const initializing = pending === "run" || runtime?.state === "starting";
  const running = runtime?.state === "running";
  const source = runtime?.revision ?? runtime?.availableRevision;
  const outOfDate = runtime?.revision && runtime.revision !== runtime.availableRevision;
  const deliverables = deliverablesState?.data;
  const deliverablesLoading = shouldLoadDeliverables && deliverablesState?.commit !== mainCommit;

  const useStaticDeliverablesBrowser =
    view === "Browser" && (isDeliverablesMode || (runtime !== undefined && !runtime.enabled && Boolean(deliverables?.entryPath)));

  return <>
    {useStaticDeliverablesBrowser && (
      <DeliverablesPreview
        id={id}
        deliverables={deliverables}
        liveUpdatedRevision={liveUpdatedRevision}
        error={deliverablesState?.error ?? ""}
        loading={deliverablesLoading}
        onReloadList={reloadDeliverables}
        onClearUpdatedNotice={clearUpdatedNotice}
      />
    )}
    {active && !useStaticDeliverablesBrowser && (!runtime || !runtime.enabled) && <div className="runtime-pane">
      {error ? <p role="alert" className="runtime-error">{error}</p>
        : <p role="status">{runtime ? "Start Chorus with Docker Compose to use Browser and Terminal." : "Checking workspace…"}</p>}
    </div>}
    {runtime?.enabled && <>
      <section hidden={view !== "Browser" || useStaticDeliverablesBrowser} className="runtime-pane" aria-label="Browser workspace">
        <div className="runtime-toolbar">
          <button type="button" disabled={Boolean(pending) || initializing || running} onClick={() => void perform("run")}><Play />Run</button>
          {(initializing || running) && <button type="button" disabled={Boolean(pending)} onClick={() => void perform("stop")}><Square />Stop</button>}
          <span role="status">{initializing ? "Starting" : running ? "Running" : runtime.state === "failed" ? "Failed" : "Stopped"}</span>
          {source && <code title={source}>{source.slice(0, 12)}</code>}
          {runtime.revision && <button type="button" disabled={Boolean(pending)} onClick={() => {
            if (window.confirm("Reset the workspace? This stops its apps and shell and discards temporary changes.")) void perform("reset");
          }}>{outOfDate ? "Load latest commit" : "Reset workspace"}</button>}
        </div>
        {(error || runtime.error) && <p role="alert" className="runtime-error">{error || runtime.error}</p>}
        {runtime.forwards.length > 1 && <label className="runtime-select">Forwarded port
          <select value={selected?.port} onChange={(event) => setSelectedPort(Number(event.target.value))}>
            {runtime.forwards.map((route) => <option key={route.port} value={route.port}>{route.port}</option>)}
          </select>
        </label>}
        {selected ? <PreviewFrame key={selected.url} home={selected.url} />
          : <div className="runtime-placeholder">Run the repository or forward a server port from Terminal.</div>}
        {(runtime.logs.frontend || runtime.logs.backend) && <details className="runtime-logs" open={runtime.state === "failed" || undefined}>
          <summary>Service logs</summary>
          {(["backend", "frontend"] as const).map((service) => runtime.logs[service] && <div key={service}>
            <strong>{service === "backend" ? "Backend" : "Frontend"}</strong><pre tabIndex={0}>{runtime.logs[service]}</pre>
          </div>)}
        </details>}
      </section>
      <section hidden={view !== "Terminal"} className="runtime-pane" aria-label="Terminal workspace">
        <form className="runtime-toolbar" onSubmit={(event) => { event.preventDefault(); void perform("forward", Number(port)); }}>
          <label className="runtime-port">Workspace port <input type="number" min="1024" max="65535" required value={port}
            onChange={(event) => setPort(event.target.value)} /></label>
          <button type="submit" disabled={Boolean(pending)}>Forward port</button>
          {selected && <span>Port {selected.port} is available in Browser.</span>}
        </form>
        {error && <p role="alert" className="runtime-error">{error}</p>}
        {terminalOpened && <RuntimeTerminal id={id} />}
        <p className="runtime-note">Shell changes are temporary and shared with the preview.</p>
      </section>
    </>}
  </>;
}
