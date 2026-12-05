"""Local repositories and Git operations for application experiments."""

from __future__ import annotations

from contextlib import contextmanager
import fcntl
from fnmatch import fnmatch
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
from tempfile import NamedTemporaryFile, TemporaryFile, mkdtemp
from typing import BinaryIO
from uuid import uuid4

from chorus.harness import app_coordination, typescript_exports
from chorus.harness.models import (
    ArtifactCheck, DeliverablePreviewFile, DeliverablePreviewList, FrozenRepositoryIntegration,
    FrozenWorkerIntegration, FrozenWorktreeChanges, RepositoryCommitDiff, RepositoryEntry,
    RepositoryFile, RepositoryTree,
)
from chorus.harness.experiment_paths import experiment_output_path
from chorus.harness.experiment_tools import file_path, write_file
from chorus.services.errors import ChorusError


_IDENTIFIER = re.compile(r"[a-z0-9][a-z0-9-]{0,79}")
_OBJECT_ID = re.compile(r"(?:[a-f0-9]{40}|[a-f0-9]{64})")
_SPEC_PATH = ":(top,icase,literal)SPEC.md"
_MAX_PREVIEW = 128 * 1024
_MAX_TREE_ENTRIES = 1000
_GENERATED = {
    ".git", ".DS_Store", ".next", "node_modules", "out", "build", "dist",
    "coverage", "next-env.d.ts", "data.sqlite-shm", "data.sqlite-wal",
}
_PRIVATE = {".ssh", ".aws", ".azure", ".gcloud", ".gnupg", ".npmrc", ".netrc", ".pypirc", "credentials", "credentials.json", "id_rsa", "id_ed25519"}
_PRIVATE_PATTERNS = ("*.pem", "*.key", "*.p12", "*.pfx", "*.sqlite*", "*.db", "*.db-*", "*.log", "*.zip", "*.tar*", "*.gguf", "*.safetensors")
_MAX_STARTER_FILE = 5 * 1024 * 1024
_MAX_STARTER_BYTES = 50 * 1024 * 1024
PREVIEW_MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".wasm": "application/wasm",
    ".md": "text/markdown; charset=utf-8",
    ".markdown": "text/markdown; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
}


def _preview_mime(path: str) -> str:
    return PREVIEW_MIME_TYPES.get(Path(path).suffix.lower(), "application/octet-stream")


def _deliverable_kind(path: str) -> str:
    suffix = Path(path).suffix.lower()
    if suffix in {".html", ".htm"}:
        return "html"
    if suffix in {".md", ".markdown"}:
        return "markdown"
    return "asset"


def validate_scaffold(source: Path) -> None:
    """Check the two project roots without touching an experiment workspace."""
    for name in ("frontend", "backend"):
        part = source / name
        if not part.is_dir() or part.is_symlink():
            raise ChorusError("SCAFFOLD_UNAVAILABLE", "Starter frontend/backend directories are unavailable. Check CHORUS_EXPERIMENT_SCAFFOLD or reinstall Chorus.", 503)


def _save_journal(path: Path, data: dict) -> None:
    temporary = None
    try:
        with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as stream:
            temporary = Path(stream.name)
            json.dump(data, stream)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if temporary:
            temporary.unlink(missing_ok=True)


def _identifier(value: str) -> str:
    if not _IDENTIFIER.fullmatch(value):
        raise ChorusError("INVALID_REQUEST", "Invalid workspace identifier.", 400)
    return value


def _git(path: Path, *args: str, actor: str = "chorus", check: bool = True, reflog: str | None = None,
         binary: bool = False, output: BinaryIO | None = None, input_bytes: bytes | None = None):
    # A server invocation must not read the operator's Git configuration or
    # inherit checkout, hook, filter, signing, or repository environment overrides.
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env.update(
        LC_ALL="C", GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
        GIT_ATTR_NOSYSTEM="1", GIT_TERMINAL_PROMPT="0", GIT_EDITOR="true",
        GIT_AUTHOR_NAME=actor, GIT_AUTHOR_EMAIL=f"{actor}@chorus.invalid",
        GIT_COMMITTER_NAME=actor, GIT_COMMITTER_EMAIL=f"{actor}@chorus.invalid",
    )
    if reflog:
        env["GIT_REFLOG_ACTION"] = reflog
    try:
        result = subprocess.run(
            ["git", "-c", f"core.hooksPath={os.devnull}", "-c", f"core.attributesFile={os.devnull}",
             "-c", f"core.excludesFile={os.devnull}", "-c", "core.logAllRefUpdates=true",
             "-c", "commit.gpgSign=false", *args],
            cwd=path, env=env, stdout=subprocess.PIPE if output is None else output, stderr=subprocess.PIPE,
            encoding=None if binary else "utf-8", errors=None if binary else "replace", timeout=30, input=input_bytes,
        )
    except (OSError, subprocess.TimeoutExpired):
        raise ChorusError("GIT_FAILED", "Git could not complete the workspace operation.", 500) from None
    if check and result.returncode:
        raise ChorusError("GIT_FAILED", "Git could not complete the workspace operation.", 409)
    return result


def _copy_scaffold(source: Path, destination: Path) -> None:
    if not source.is_dir() or source.is_symlink():
        raise ChorusError("SCAFFOLD_UNAVAILABLE", f"The {source.name} starter directory is unavailable.", 503)

    copied_bytes = 0

    def ignore(directory: str, names: list[str]) -> set[str]:
        nonlocal copied_bytes
        folder = Path(directory)
        excluded = _GENERATED.intersection(names)
        for name in set(names) - excluded:
            child = folder / name
            lower = name.lower()
            private_env = lower.startswith(".env") and lower != ".env.example"
            if private_env or lower in _PRIVATE or any(fnmatch(lower, pattern) for pattern in _PRIVATE_PATTERNS):
                excluded.add(name)
            elif name.endswith(".tsbuildinfo") or child == source / "data.sqlite":
                excluded.add(name)
            elif child.is_symlink():
                # Reject even internal links: an innocuous name can point to an excluded secret.
                raise ChorusError("INVALID_SCAFFOLD", "Starter projects must contain regular files and directories, not symbolic links.", 503)
            elif child.is_file():
                size = child.stat().st_size
                copied_bytes += size
                if size > _MAX_STARTER_FILE or copied_bytes > _MAX_STARTER_BYTES:
                    raise ChorusError("INVALID_SCAFFOLD", "Starter project exceeds the 5 MiB per-file or 50 MiB per-project limit.", 503)
            elif not child.is_dir():
                raise ChorusError("INVALID_SCAFFOLD", "Starter projects must contain only regular files and directories.", 503)
        return excluded

    shutil.copytree(source, destination, ignore=ignore, symlinks=True)


class ExperimentGit:
    def __init__(self, runs_root: Path, scaffold_root: Path, council_scaffold_root: Path | None = None):
        self.runs_root = Path(runs_root).resolve()
        self.scaffold_root = Path(scaffold_root).resolve()
        self.council_scaffold_root = Path(council_scaffold_root).resolve() if council_scaffold_root is not None else self.scaffold_root

    def _session(self, session_id: str) -> Path:
        return self.runs_root / _identifier(session_id)

    def discard_unpublished(self, session_id: str):
        shutil.rmtree(self._session(session_id))

    @contextmanager
    def _locked(self, session_id: str):
        session = self._session(session_id)
        metadata, git_dir = session / "metadata", session / "repository" / ".git"
        if not metadata.is_dir() or metadata.resolve() != metadata or not git_dir.is_dir() or git_dir.resolve() != git_dir:
            raise ChorusError("WORKSPACE_UNAVAILABLE", "The experiment repository is unavailable.", 409)
        with (metadata / "git.lock").open("a") as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            yield session

    def initialize(self, session_id: str, participant_ids: list[str], *, source: Path | None = None,
                   base_commit: str | None = None, base_tree: str | None = None,
                   workspace_mode: str | None = None, use_council_starter: bool = False) -> dict:
        active_scaffold = self.council_scaffold_root if use_council_starter else self.scaffold_root
        if source is None and workspace_mode != "deliverables":
            validate_scaffold(active_scaffold)
        session = self._session(session_id)
        branches = [(actor, f"agents/{_identifier(actor)}") for actor in participant_ids]
        if len({actor for actor, _ in branches}) != len(branches):
            raise ChorusError("INVALID_REQUEST", "Agent workspaces must be distinct.", 400)
        session.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        try:
            session.mkdir(mode=0o700)
        except FileExistsError:
            raise ChorusError("CONFLICT", "This experiment workspace already exists.", 409) from None
        repo = session / "repository"
        metadata = session / "metadata"
        try:
            repo.mkdir()
            _git(repo, "init", "--template=", "--initial-branch=main")
            if source is None:
                info = repo / ".git" / "info"
                info.mkdir(exist_ok=True)
                if workspace_mode == "deliverables":
                    deliverables = repo / "deliverables"
                    deliverables.mkdir()
                    (deliverables / ".gitkeep").write_text("", encoding="utf-8")
                    (info / "exclude").write_text("/.DS_Store\n", encoding="utf-8")
                    _git(repo, "add", "--all")
                    _git(repo, "commit", "--allow-empty", "-m", "Deliverables workspace baseline")
                else:
                    for folder in ("frontend", "backend"):
                        _copy_scaffold(active_scaffold / folder, repo / folder)
                    (info / "exclude").write_text("/SPEC.md\n/backend/data.sqlite\n/backend/data.sqlite-shm\n/backend/data.sqlite-wal\n", encoding="utf-8")
                    _git(repo, "add", "--all")
                    _git(repo, "commit", "--allow-empty", "-m", "Starter scaffold baseline")
            else:
                if not base_commit or not _OBJECT_ID.fullmatch(base_commit):
                    raise ChorusError("INVALID_REQUEST", "A pinned repository commit is required.", 400)
                _git(repo, "fetch", "--no-tags", "--no-recurse-submodules", "--depth=1", str(source), base_commit)
                _git(repo, "checkout", "-B", "main", "FETCH_HEAD")
                if self._head(repo) != base_commit or self._head(repo, "HEAD^{tree}") != base_tree:
                    raise ChorusError("GIT_FAILED", "The imported repository tree does not match the task baseline.", 409)
            baseline = self._head(repo, "refs/heads/main")
            (session / "worktrees").mkdir()
            worktrees = []
            for actor, branch in branches:
                path = session / "worktrees" / actor
                _git(repo, "worktree", "add", "-b", branch, str(path), baseline)
                worktrees.append({"agentId": actor, "branch": branch, "path": str(path)})
            metadata.mkdir()
        except BaseException:
            shutil.rmtree(session)
            raise
        return {"path": str(repo), "metadataPath": str(metadata), "baselineCommit": baseline,
                "mainCommit": baseline, "worktrees": worktrees}

    @staticmethod
    def _head(path: Path, ref: str = "HEAD") -> str:
        return _git(path, "rev-parse", "--verify", ref).stdout.strip()

    @staticmethod
    def _branch(session: Path, actor: str) -> tuple[Path, str]:
        actor = _identifier(actor)
        path, branch = session / "worktrees" / actor, f"agents/{actor}"
        if not path.is_dir() or path.resolve() != path or not (path / ".git").is_file() or (path / ".git").is_symlink():
            raise ChorusError("WORKSPACE_UNAVAILABLE", "This agent's worktree is unavailable.", 409)
        common = _git(path, "rev-parse", "--path-format=absolute", "--git-common-dir").stdout.strip()
        if Path(common) != session / "repository" / ".git":
            raise ChorusError("WORKSPACE_UNAVAILABLE", "This worktree does not belong to the experiment repository.", 409)
        actual = _git(path, "symbolic-ref", "--quiet", "--short", "HEAD", check=False)
        if actual.returncode or actual.stdout.strip() != branch:
            raise ChorusError("WRONG_BRANCH", f"Switch the assigned worktree back to {branch} first.", 409)
        return path, branch

    @staticmethod
    def _ancestor(path: Path, older: str, newer: str) -> bool:
        result = _git(path, "merge-base", "--is-ancestor", older, newer, check=False)
        if result.returncode not in (0, 1):
            raise ChorusError("GIT_FAILED", "Git could not compare the requested revisions.", 409)
        return result.returncode == 0

    @staticmethod
    def _stash_entries(path: Path, fmt: str) -> list[list[str]]:
        return [line.split("\0", 1) for line in _git(path, "stash", "list", f"--format=%H%x00{fmt}").stdout.splitlines()]

    @staticmethod
    def _dirty(path: Path) -> bool:
        return bool(_git(path, "status", "--porcelain", "--untracked-files=normal").stdout)

    def _save_work(self, path: Path, actor: str, journal: Path, pending: dict) -> dict:
        marker = pending["marker"]
        matches = [commit for commit, subject in self._stash_entries(path, "%gs") if subject.endswith(f": {marker}")]
        if not matches and self._dirty(path):
            _git(path, "stash", "push", "--include-untracked", "--message", marker, actor=actor)
            matches = [commit for commit, subject in self._stash_entries(path, "%gs") if subject.endswith(f": {marker}")]
        if len(matches) != 1:
            raise ChorusError("GIT_FAILED", f"Find the saved work in the stash list using {marker}.", 409)
        saved = {**pending, "state": "saved", "stash": matches[0]}
        _save_journal(journal, saved)
        return saved

    def _restore_work(self, path: Path, actor: str, journal: Path, pending: dict, resolved: bool) -> dict:
        stash = pending["stash"]
        restoring = {**pending, "state": "restoring"}
        error = f"Resolve the saved changes against current main. Your saved work is stash object {stash}."
        if pending["state"] == "restoring" and self._dirty(path):
            if not resolved:
                raise ChorusError("GIT_CONFLICT", error, 409)
            pending = {**pending, "preserve": True}
        elif pending["state"] in {"saved", "restoring"}:
            _save_journal(journal, restoring)
            if _git(path, "stash", "apply", stash, actor=actor, check=False).returncode:
                raise ChorusError("GIT_CONFLICT", error, 409)
        restored = {**pending, "state": "restored"}
        _save_journal(journal, restored)
        return restored

    def _drop_work(self, path: Path, stash: str, actor: str) -> None:
        for commit, selector in self._stash_entries(path, "%gd"):
            if commit == stash:
                _git(path, "stash", "drop", selector, actor=actor, check=False)
                return

    def _finish_recovery(self, path: Path, actor: str, journal: Path, pending: dict) -> None:
        if not pending.get("preserve"):
            self._drop_work(path, pending["stash"], actor)
        journal.unlink(missing_ok=True)

    @staticmethod
    def _unmerged(path: Path) -> list[str]:
        return [name for name in _git(path, "diff", "--name-only", "--diff-filter=U", "-z").stdout.split("\0") if name]

    @staticmethod
    def _check_resolution(path: Path, unmerged: list[str]) -> None:
        for name in unmerged:
            target = path / name
            if target.resolve() != target or not target.is_file():
                continue
            with target.open("rb") as stream:
                if any(line.startswith((b"<<<<<<< ", b">>>>>>> ", b"||||||| ")) for line in stream):
                    raise ChorusError("GIT_CONFLICT", f"Resolve the conflict markers in {name} before continuing.", 409)

    def commit(self, session_id: str, agent_id: str, message: str, *, resolve_conflicts: bool = False,
               operation_id: str | None = None, repository_task: bool = False) -> dict:
        if not message.strip():
            raise ChorusError("INVALID_REQUEST", "A commit message is required.", 400)
        with self._locked(session_id) as session:
            path, branch = self._branch(session, agent_id)
            journal = session / "metadata" / f"sync-{agent_id}.json"
            pending = json.loads(journal.read_text()) if journal.is_file() else None
            action = None
            if operation_id:
                action = "chorus commit " + sha256(operation_id.encode()).hexdigest()
                reflog = _git(path, "reflog", "show", "--format=%H%x00%gs", f"refs/heads/{branch}").stdout.splitlines()
                entries = [line.split("\0", 1) for line in reflog]
                previous_sync = next((head for head, subject in entries if subject.startswith(action + " sync: ")), None)
                for head, subject in entries:
                    if subject.startswith(action + ": "):
                        if pending and pending.get("operation") == operation_id and pending["state"] == "restored":
                            self._finish_recovery(path, agent_id, journal, pending)
                        return self._commit_view(path, branch, agent_id, head, previous_sync)
                if previous_sync and not pending and not self._dirty(path):
                    return self._commit_view(path, branch, agent_id, previous_sync)
            if not repository_task and _git(path, "ls-files", "--", _SPEC_PATH).stdout:
                raise ChorusError("SPEC_RESERVED", "Use the shared specification tools to edit SPEC.md.", 409)
            unmerged = self._unmerged(path)
            merging = _git(path, "rev-parse", "--verify", "MERGE_HEAD", check=False).returncode == 0
            if (unmerged or merging) and not resolve_conflicts:
                raise ChorusError("GIT_CONFLICT", "Resolve conflicts in your worktree, then continue the Git operation.", 409)
            self._check_resolution(path, unmerged)
            sync_commit = None
            if merging:
                _git(path, "add", "--all")
                sync_action = action + " sync" if action and pending else action
                _git(path, "commit", "--no-edit", actor=agent_id, reflog=sync_action)
                sync_commit = self._head(path)
            if pending and pending["state"] == "saving":
                pending = self._save_work(path, agent_id, journal, pending)
            main = self._head(session / "repository", "refs/heads/main")
            branch_head = self._head(path)
            behind = not self._ancestor(path, main, branch_head)
            if pending and pending["state"] != "saved":
                pending = self._restore_work(path, agent_id, journal, pending, resolve_conflicts)
                if behind:
                    # Restage explicit resolutions before saving them on their new base.
                    # Retain the previous stash even if the second save is interrupted.
                    _git(path, "add", "--all")
                    journal.unlink(missing_ok=True)
                    pending = None
            if behind:
                if not pending and self._dirty(path):
                    pending = {"marker": f"chorus-recovery-{agent_id}-{uuid4()}", "state": "saving", "operation": operation_id}
                    _save_journal(journal, pending)
                    pending = self._save_work(path, agent_id, journal, pending)
                saved = f" Your saved work is stash object {pending['stash']}." if pending else ""
                diverged = not self._ancestor(path, branch_head, main)
                sync_action = None
                if diverged and action:
                    sync_action = action + " sync" if pending else action
                if _git(path, "merge", "--no-edit", main, actor=agent_id, check=False, reflog=sync_action).returncode:
                    conflicts = self._unmerged(path)
                    files = f" Conflicting files: {', '.join(conflicts[:8])}." if conflicts else ""
                    raise ChorusError("GIT_CONFLICT", "Resolve the main synchronization in your worktree." + files + saved, 409)
                if diverged:
                    sync_commit = self._head(path)
            if pending and pending["state"] != "restored":
                pending = self._restore_work(path, agent_id, journal, pending, resolve_conflicts)
            _git(path, "add", "--all")
            staged = _git(path, "diff", "--cached", "--quiet", "--", check=False)
            if staged.returncode not in (0, 1):
                raise ChorusError("GIT_FAILED", "Git could not inspect the staged changes.", 409)
            if staged.returncode == 1:
                _git(path, "commit", "-m", message, actor=agent_id, reflog=action)
            if pending:
                self._finish_recovery(path, agent_id, journal, pending)
            if staged.returncode == 0 and not sync_commit:
                raise ChorusError("NO_CHANGES", "There are no new changes to commit.", 409)
            return self._commit_view(path, branch, agent_id, self._head(path), sync_commit)

    @staticmethod
    def _commit_view(path: Path, branch: str, agent: str, head: str, sync_commit: str | None = None) -> dict:
        subject = _git(path, "show", "--no-patch", "--format=%s", head).stdout.rstrip("\n")
        result = {"commit": head, "subject": subject, "branch": branch, "agentId": agent}
        if sync_commit and sync_commit != head:
            result["syncCommit"] = sync_commit
        return result

    @staticmethod
    def _check_spec_history(path: Path, target: str, source: str) -> None:
        if _git(path, "log", "-1", "--format=%H", f"{target}..{source}", "--", _SPEC_PATH).stdout:
            raise ChorusError("SPEC_RESERVED", "An application PR cannot replace the shared SPEC.md.", 409)

    def open_pr(self, session_id: str, agent_id: str, description: str, task_ids: list[str], *, repository_task: bool = False) -> dict:
        if not description.strip():
            raise ChorusError("INVALID_REQUEST", "A pull request description is required.", 400)
        with self._locked(session_id) as session:
            path, branch = self._branch(session, agent_id)
            source = self._head(path)
            target = self._head(session / "repository", "refs/heads/main")
            if self._ancestor(path, source, target):
                raise ChorusError("NO_CHANGES", "This branch has no commits outside main.", 409)
            if not repository_task:
                self._check_spec_history(path, target, source)
            diff = _git(path, "diff", "--no-ext-diff", "--no-textconv", "--binary", f"{target}...{source}", "--").stdout
            return {"id": str(uuid4()), "agentId": agent_id, "branch": branch, "sourceCommit": source,
                    "targetCommit": target, "description": description, "taskIds": list(task_ids),
                    "diff": diff, "status": "open"}

    def restore_file(self, session_id: str, agent_id: str, relative: str, revision: str,
                     *, flexible_revision: bool = False) -> dict:
        if not flexible_revision and not _OBJECT_ID.fullmatch(revision):
            raise ValueError("Use a full commit ID on main or your branch.")
        with self._locked(session_id) as session:
            path, _ = self._branch(session, agent_id)
            target = file_path(path, relative, repository_task=True)
            main = self._head(path, "refs/heads/main")
            head = self._head(path)
            resolved = revision.strip()
            if flexible_revision:
                if resolved == "main":
                    resolved = main
                elif resolved == "HEAD":
                    resolved = head
                elif re.fullmatch(r"[0-9a-fA-F]{7,40}", resolved):
                    lookup = _git(path, "rev-parse", "--verify", f"{resolved.lower()}^{{commit}}", check=False)
                    if lookup.returncode != 0:
                        raise ValueError("The revision must be on main or your branch.")
                    resolved = lookup.stdout.strip()
                else:
                    raise ValueError("Use a commit SHA, 'main', or 'HEAD'.")
            if _git(path, "cat-file", "-t", resolved, check=False).stdout.strip() != "commit" or not (
                self._ancestor(path, resolved, main) or self._ancestor(path, resolved, head)
            ):
                raise ValueError("The revision must be on main or your branch.")
            entry = self._artifact_entry(path, resolved, target.relative_to(path).as_posix())
            if not entry or entry[0] not in {b"100644", b"100755"} or (target.exists() and not target.is_file()):
                raise ValueError("Choose a tracked regular file at the specified revision.")
            if int(_git(path, "cat-file", "-s", entry[2]).stdout) > _MAX_STARTER_FILE:
                raise ValueError("This file exceeds the 5 MiB restore limit.")
            content = _git(path, "cat-file", "blob", entry[2], binary=True).stdout
            target.parent.mkdir(parents=True, exist_ok=True)
            write_file(target, content, int(entry[0], 8) & 0o777)
            return {"path": relative, "revision": resolved, "bytes": len(content)}

    def worktree_diff(self, session_id: str, agent_id: str, relative: str = "",
                      *, repository_task: bool = False) -> tuple[str, list[str]]:
        with self._locked(session_id) as session:
            path, _ = self._branch(session, agent_id)
            main = self._head(session / "repository", "refs/heads/main")
            args = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", main, "--"]
            if relative.strip():
                target = file_path(path, relative.strip(), repository_task=repository_task)
                args.append(target.relative_to(path).as_posix())
            diff = _git(path, *args).stdout
            untracked = [row[3:] for row in self._worktree_changes(path) if row.startswith("?? ")]
            return diff, untracked[:50]

    @staticmethod
    def _destructive_paths(repo, before, after):
        diff = _git(repo, "diff", "--raw", "-z", "--no-abbrev", "--no-ext-diff", "--find-renames=100%",
                    before, after, "--", binary=True).stdout
        entries = iter(diff.rstrip(b"\0").split(b"\0")) if diff else iter(())
        paths = []
        for header in entries:
            old_mode, new_mode, old_blob, new_blob, status = header.split()
            path = os.fsdecode(next(entries))
            if status.startswith((b"R", b"C")):
                next(entries)
                continue
            if old_mode not in {b":100644", b":100755"}:
                continue
            if new_mode not in {b"100644", b"100755"}:
                paths.append(path)
            elif old_blob != new_blob:
                old_size = int(_git(repo, "cat-file", "-s", old_blob.decode()).stdout)
                new_size = int(_git(repo, "cat-file", "-s", new_blob.decode()).stdout)
                if old_size and (new_size == 0 or (old_size - new_size >= 512 and new_size * 4 <= old_size)):
                    paths.append(path)
        return paths

    def merge_pr(self, session_id: str, agent_id: str, pr: dict, *, repository_task: bool = False,
                 app_checks: bool = False, safe_publication: bool = False,
                 check_named_imports: bool = False, merge_fence=None,
                 confirmation: tuple[list[str], str] | None = None,
                 auto_sync: bool = False) -> dict:
        if pr["agentId"] != agent_id:
            raise ChorusError("FORBIDDEN", "Only the PR owner can merge this contribution.", 403)
        with self._locked(session_id) as session:
            path, branch = self._branch(session, agent_id)
            repo = session / "repository"
            source, target = pr["sourceCommit"], pr["targetCommit"]
            if pr["branch"] != branch or not _OBJECT_ID.fullmatch(source) or not _OBJECT_ID.fullmatch(target):
                raise ChorusError("INVALID_REQUEST", "Invalid pull request revision or branch.", 400)
            merge_action = f"chorus merge {_identifier(pr['id'])} by {agent_id}"
            merged = {**pr, "status": "merged", "mergedCommit": source, "mergedBy": agent_id}
            reflog = _git(repo, "reflog", "show", "--format=%H%x00%gs", "refs/heads/main").stdout.splitlines()
            for index, row in enumerate(reflog):
                if row == f"{source}\0{merge_action}: Fast-forward" and self._ancestor(repo, source, self._head(repo, "refs/heads/main")):
                    if safe_publication and confirmation:
                        merged["confirmedDestructivePaths"], merged["confirmationReason"] = confirmation
                    if app_checks:
                        previous = reflog[index + 1].split("\0", 1)[0] if index + 1 < len(reflog) else target
                        merged["applicationAreas"] = self._application_areas(repo, previous, source)
                    return merged
            if self._head(path) != source:
                raise ChorusError("PR_STALE_SOURCE", "The feature branch moved. Open a PR for its current commit.", 409)
            main = self._head(repo, "refs/heads/main")
            if self._ancestor(repo, source, main):
                raise ChorusError("PR_ALREADY_INTEGRATED", "The PR source is already integrated into main.", 409)
            if auto_sync and not self._ancestor(repo, main, source) and main != target:
                journal = session / "metadata" / f"sync-{agent_id}.json"
                if not journal.exists() and not self._dirty(path) and not self._unmerged(path):
                    synced = _git(path, "merge", "--no-edit", main, actor=agent_id, check=False)
                    if synced.returncode == 0:
                        source = self._head(path)
                        merged["sourceCommit"] = merged["mergedCommit"] = source
                    else:
                        _git(path, "merge", "--abort", check=False)
            if not self._ancestor(repo, main, source):
                code = "PR_STALE_TARGET" if main != target else "PR_CONFLICT"
                raise ChorusError(code, "Reconcile your worktree with current main and open a new PR.", 409)
            if not repository_task:
                self._check_spec_history(repo, main, source)
            if _git(repo, "symbolic-ref", "--quiet", "--short", "HEAD").stdout.strip() != "main":
                raise ChorusError("WRONG_BRANCH", "The primary worktree must stay on main.", 409)
            if _git(repo, "status", "--porcelain").stdout:
                raise ChorusError("PR_CONFLICT", "The primary worktree contains uncommitted changes.", 409)
            if app_checks:
                merged["applicationAreas"] = self._application_areas(repo, main, source)
            if safe_publication:
                paths = self._destructive_paths(repo, main, source)
                broken = []
                if check_named_imports:
                    broken = typescript_exports.broken_imports(lambda *args, **kwargs: _git(repo, *args, **kwargs), main, source)
                paths = sorted(set(paths) | {item["path"] for item in broken})
                if paths or confirmation:
                    if not confirmation or sorted(confirmation[0]) != sorted(paths) or not paths:
                        return {**pr, "status": "needs_confirmation", "paths": paths,
                                "code": "PR_DESTRUCTIVE_CHANGE",
                                "reason": ("Named TypeScript exports used by existing callers were removed. Restore the exports or update the callers. "
                                           if broken else "Restore accidental damage or abandon the PR. ")
                                          + "For reviewed intentional changes, confirm the exact paths.",
                                **({"brokenImports": broken} if broken else {})}
                    merged["confirmedDestructivePaths"], merged["confirmationReason"] = paths, confirmation[1]
                    if broken:
                        merged["brokenImports"] = broken
            if merge_fence:
                merge_fence()
            if _git(repo, "merge", "--ff-only", source, actor=agent_id, reflog=merge_action, check=False).returncode:
                raise ChorusError("PR_CONFLICT", "Git could not integrate this PR cleanly into main.", 409)
            if merge_fence:
                try:
                    merge_fence()
                except ChorusError as error:
                    if error.code == "RUN_LIMIT":
                        # Main was clean under this lock. Restore it and preserve the author's branch.
                        _git(repo, "reset", "--hard", main, reflog="chorus late merge rejected")
                    raise
            return merged

    def main_commit(self, session_id: str) -> str:
        with self._locked(session_id) as session:
            return self._head(session / "repository", "refs/heads/main")

    @staticmethod
    def _application_areas(repo: Path, before: str, after: str) -> list[str]:
        paths = _git(repo, "diff", "--no-renames", "--name-only", "-z", before, after, "--", "frontend/", "backend/").stdout
        return app_coordination.changed_areas(paths.split("\0"))

    @staticmethod
    def _worktree_changes(path: Path) -> list[str]:
        # Disable rename detection so each NUL-delimited record has one path.
        rows = _git(path, "--no-optional-locks", "status", "--porcelain=v1", "-z",
                    "--no-renames", "--untracked-files=all").stdout
        return [row for row in rows.split("\0") if row]

    def _frozen_changes(self, path: Path) -> FrozenWorktreeChanges:
        rows = self._worktree_changes(path)
        untracked = sum(row.startswith("?? ") for row in rows)
        return FrozenWorktreeChanges(trackedChangeCount=len(rows) - untracked, untrackedFileCount=untracked)

    def freeze_integration(self, session_id: str, agent_ids: list[str]) -> tuple[str, FrozenRepositoryIntegration]:
        """Read the frozen main and publication evidence under the same Git lock."""
        with self._locked(session_id) as session:
            repo = session / "repository"
            main = self._head(repo, "refs/heads/main")
            main_changes = None
            try:
                branch = _git(repo, "symbolic-ref", "--quiet", "HEAD", check=False).stdout.strip()
                if branch == "refs/heads/main":
                    main_changes = self._frozen_changes(repo)
            except ChorusError:
                # Use null when worktree status could not be inspected.
                pass
            workers = []
            for actor in agent_ids:
                branch = f"agents/{_identifier(actor)}"
                tip = ahead = changes = None
                try:
                    tip = self._head(repo, f"refs/heads/{branch}")
                    ahead = int(_git(repo, "rev-list", "--count", tip, "--not", main).stdout)
                except ChorusError:
                    pass
                try:
                    path, _ = self._branch(session, actor)
                    changes = self._frozen_changes(path)
                except ChorusError:
                    pass
                workers.append(FrozenWorkerIntegration(
                    agentId=actor, branch=branch, tipCommit=tip, aheadOfMainCount=ahead, changes=changes,
                    syncPending=(session / "metadata" / f"sync-{actor}.json").exists(),
                ))
            return main, FrozenRepositoryIntegration(mainChanges=main_changes, worktrees=workers)

    def submission_status(self, session_id: str, actor: str) -> dict:
        with self._locked(session_id) as session:
            path, _ = self._branch(session, actor)
            main = self._head(path, "refs/heads/main")
            head = self._head(path)
            changes = self._worktree_changes(path)
            return {
                "mainCommit": main, "workerCommit": head,
                "unmergedCommits": not self._ancestor(path, head, main),
                "changedFileCount": len(changes), "changes": changes[:12],
                "syncPending": (session / "metadata" / f"sync-{actor}.json").exists(),
            }

    def freeze_patch(self, session_id: str, base: str, commit: str, maximum: int) -> tuple[str, str]:
        with self._locked(session_id) as session, TemporaryFile() as stream:
            repo = session / "repository"
            tree = self._head(repo, f"{commit}^{{tree}}")
            _git(repo, "diff", "--binary", "--full-index", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color",
                 "--src-prefix=a/", "--dst-prefix=b/", base, commit, "--", output=stream)
            stream.seek(0)
            patch = stream.read(maximum + 1)
            if len(patch) > maximum:
                raise ChorusError("INVALID_STATE", "The submitted patch exceeds the supported size for this DeepSWE task.", 409)
            digest = sha256(patch).hexdigest()
            with NamedTemporaryFile(dir=session / "metadata", delete=False) as temporary:
                path = Path(temporary.name)
                try:
                    temporary.write(patch)
                    temporary.flush()
                    os.fsync(temporary.fileno())
                    os.replace(path, session / "metadata" / f"{digest}.patch")
                finally:
                    path.unlink(missing_ok=True)
        return digest, tree

    def frozen_patch(self, session_id: str, digest: str, maximum: int) -> bytes:
        if not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ChorusError("INVALID_STATE", "The submitted patch digest is invalid.", 409)
        with self._locked(session_id) as session:
            try:
                with (session / "metadata" / f"{digest}.patch").open("rb") as stream:
                    patch = stream.read(maximum + 1)
            except OSError as error:
                raise ChorusError("NOT_FOUND", "The frozen DeepSWE patch is missing from this workspace.", 404) from error
            if len(patch) > maximum or sha256(patch).hexdigest() != digest:
                raise ChorusError("INVALID_STATE", "The frozen DeepSWE patch failed its integrity check.", 409)
            return patch

    @staticmethod
    def _artifact_entry(repo: Path, commit: str, path: str):
        result = _git(repo, "ls-tree", "-z", commit, "--", f":(top,literal){path}", binary=True).stdout
        if not result:
            return None
        mode, kind, oid = result.split(b"\t", 1)[0].split()
        return mode, kind, oid.decode("ascii")

    @staticmethod
    def _artifact_blob(repo: Path, entry) -> bytes:
        mode, kind, oid = entry
        if kind != b"blob" or mode not in {b"100644", b"100755"}:
            raise ValueError("The path is not a regular file.")
        if int(_git(repo, "cat-file", "-s", oid).stdout) > 120_000:
            raise ValueError("The file exceeds the 120 KB artifact limit.")
        return _git(repo, "cat-file", "blob", oid, binary=True).stdout

    def artifact_checks(self, session_id, baseline, commit, plan) -> list[ArtifactCheck]:
        with self._locked(session_id) as session:
            repo = session / "repository"
            checks = []
            for output in plan.outputs:
                if output.kind == "unavailable":
                    check = ArtifactCheck(status="unavailable", detail="The experiment lacks the capability required for this output.")
                elif output.kind == "repository":
                    changed = _git(repo, "diff", "--name-only", baseline, commit, "--", "frontend/", "backend/").stdout
                    check = (ArtifactCheck(status="ready", detail="Software changes are present in the frozen commit.") if changed
                             else ArtifactCheck(status="missing", detail="No software changes were merged into main."))
                else:
                    check = self._check_artifact_file(repo, baseline, commit, output.path)
                checks.append(check)
            return checks

    def _check_artifact_file(self, repo, baseline, commit, path):
        entry = self._artifact_entry(repo, commit, path)
        if entry is None or entry == self._artifact_entry(repo, baseline, path):
            return ArtifactCheck(status="missing", detail="No new or changed file was merged at this path.")
        try:
            data = self._artifact_blob(repo, entry)
            content = data.decode("utf-8")
            if "\0" in content or not content.strip():
                raise ValueError("The file must contain nonempty UTF-8 text without NUL characters.")
            if path.casefold().endswith(".json"):
                json.loads(content)
        except UnicodeDecodeError:
            return ArtifactCheck(status="invalid", detail="The file is not UTF-8 text.")
        except (json.JSONDecodeError, RecursionError):
            return ArtifactCheck(status="invalid", detail="The file is not valid JSON.")
        except ValueError as error:
            return ArtifactCheck(status="invalid", detail=str(error))
        return ArtifactCheck(status="ready", detail="Present in the frozen commit.", size=len(data))

    def artifact_bytes(self, session_id: str, commit: str, path: str) -> bytes:
        experiment_output_path(path)
        with self._locked(session_id) as session:
            repo = session / "repository"
            entry = self._artifact_entry(repo, commit, path)
            if entry is None:
                raise ChorusError("NOT_FOUND", "Artifact file not found.", 404)
            try:
                return self._artifact_blob(repo, entry)
            except ValueError as error:
                raise ChorusError("NOT_FOUND", "Artifact file is unavailable.", 404) from error

    def unmerged_commits(self, session_id: str, commits: set[str]) -> set[str]:
        if not commits:
            return set()
        with self._locked(session_id) as session:
            repo = session / "repository"
            main = self._head(repo, "refs/heads/main")
            return {commit for commit in commits if not self._ancestor(repo, commit, main)}

    @staticmethod
    def _browse_head(repo: Path, branch: str) -> str:
        if branch != "main" and not (branch.startswith("agents/") and _IDENTIFIER.fullmatch(branch[7:])):
            raise ChorusError("NOT_FOUND", "Experiment branch not found.", 404)
        return ExperimentGit._head(repo, f"refs/heads/{branch}")

    def browse_tree(self, session_id: str, branch: str, revision: str | None = None) -> RepositoryTree:
        with self._locked(session_id) as session:
            repo = session / "repository"
            head = self._browse_head(repo, branch)
            if revision is None:
                revision = head
            elif not _OBJECT_ID.fullmatch(revision) or not self._ancestor(repo, revision, head):
                raise ChorusError("NOT_FOUND", "That revision is not on the selected branch.", 404)
            output = _git(repo, "ls-tree", "-r", "-t", "-z", revision, binary=True).stdout
        entries = []
        for row in output.rstrip(b"\0").split(b"\0")[:_MAX_TREE_ENTRIES]:
            if not row:
                continue
            metadata, _, path = row.partition(b"\t")
            mode, _, _ = metadata.split()
            kind = {b"040000": "directory", b"120000": "link", b"160000": "submodule"}.get(mode, "file")
            try:
                entries.append(RepositoryEntry(path=path.decode("utf-8"), kind=kind))
            except UnicodeDecodeError:
                continue
        return RepositoryTree(revision=revision, entries=entries, truncated=output.count(b"\0") > _MAX_TREE_ENTRIES)

    def browse_file(self, session_id: str, branch: str, revision: str, path: str) -> RepositoryFile:
        if (not _OBJECT_ID.fullmatch(revision) or not path or len(path) > 1024
                or any(part in {"", ".", ".."} or part.casefold() == ".git" for part in path.split("/"))
                or "\0" in path or "\\" in path):
            raise ChorusError("INVALID_REQUEST", "Choose a file from the repository tree.", 400)
        with self._locked(session_id) as session:
            repo = session / "repository"
            head = self._browse_head(repo, branch)
            if not self._ancestor(repo, revision, head):
                raise ChorusError("NOT_FOUND", "That revision is not on the selected branch.", 404)
            # Read the committed blob directly, including a link's target text.
            # Git never opens the target or reads uncommitted files.
            ref = f"{revision}:{path}"
            if _git(repo, "cat-file", "-t", ref, check=False).stdout.strip() != "blob":
                raise ChorusError("NOT_FOUND", "Repository file not found.", 404)
            size = int(_git(repo, "cat-file", "-s", ref).stdout)
            if size > _MAX_PREVIEW:
                return RepositoryFile(status="too_large", size=size, content=None)
            content = _git(repo, "cat-file", "blob", ref, binary=True).stdout
        try:
            decoded = content.decode("utf-8")
        except UnicodeDecodeError:
            decoded = None
        if decoded is None or "\0" in decoded:
            return RepositoryFile(status="binary", size=size, content=None)
        return RepositoryFile(status="text", size=size, content=decoded)

    def browse_commit_diff(self, session_id: str, branch: str, revision: str) -> RepositoryCommitDiff:
        if not _OBJECT_ID.fullmatch(revision):
            raise ChorusError("INVALID_REQUEST", "Choose a commit from the repository history.", 400)
        with self._locked(session_id) as session, TemporaryFile() as patch:
            repo = session / "repository"
            head = self._browse_head(repo, branch)
            if not self._ancestor(repo, revision, head):
                raise ChorusError("NOT_FOUND", "That revision is not on the selected branch.", 404)
            _git(repo, "show", "--format=", "--diff-merges=first-parent", "--no-color",
                 "--no-ext-diff", "--no-textconv", revision, "--", output=patch)
            patch.seek(0)
            data = patch.read(_MAX_PREVIEW + 1)
        truncated = len(data) > _MAX_PREVIEW
        if truncated:
            data = data[:_MAX_PREVIEW].rpartition(b"\n")[0]
        return RepositoryCommitDiff(patch=data.decode("utf-8", errors="replace"), truncated=truncated)

    def commit_file_count(self, session_id: str, revision: str) -> int:
        if not revision or not _OBJECT_ID.fullmatch(revision):
            return 0
        with self._locked(session_id) as session:
            repo = session / "repository"
            out = _git(repo, "diff-tree", "--no-commit-id", "--name-only", "-r", "--first-parent", revision, check=False)
            if out.returncode != 0:
                return 0
            return sum(1 for line in out.stdout.splitlines() if line.strip())

    def runtime_snapshot(self, session_id: str, revision: str) -> bytes:
        """Export bounded regular blobs, without attributes, filters or Git metadata."""
        with self._locked(session_id) as session:
            repo = session / "repository"
            if not _OBJECT_ID.fullmatch(revision) or not self._ancestor(repo, revision, self._browse_head(repo, "main")):
                raise ChorusError("NOT_FOUND", "That revision is not on main.", 404)
            listing = _git(repo, "ls-tree", "-rlz", revision, binary=True).stdout
            if listing.count(b"\0") > 4000:
                raise ChorusError("CAPACITY", "The preview supports up to 4,000 repository files.", 409)
            entries = []
            total = 0
            for row in listing.split(b"\0")[:-1]:
                metadata, path = row.split(b"\t", 1)
                mode, kind, oid, size = metadata.split()
                if kind != b"blob" or mode not in {b"100644", b"100755"}:
                    raise ChorusError("INVALID_STATE", "The preview needs a repository with regular files and no submodules or symbolic links.", 409)
                name = path.decode("utf-8", errors="surrogateescape")
                if any(part.casefold() in {"", ".", "..", ".git"} for part in name.split("/")):
                    raise ChorusError("INVALID_STATE", "The preview cannot copy a reserved repository path.", 409)
                length = int(size)
                total += length
                if total > 100 * 1024 * 1024:
                    raise ChorusError("CAPACITY", "The committed repository exceeds the 100 MiB preview limit.", 409)
                entries.append((mode, oid, length, name))
            request = b"".join(oid + b"\n" for _, oid, _, _ in entries)
            with TemporaryFile() as blobs:
                _git(repo, "cat-file", "--batch", binary=True, input_bytes=request, output=blobs)
                blobs.seek(0)
                buffer = BytesIO()
                with tarfile.open(fileobj=buffer, mode="w") as archive:
                    for mode, oid, length, name in entries:
                        if blobs.readline().split() != [oid, b"blob", str(length).encode()]:
                            raise ChorusError("GIT_FAILED", "A committed file could not be read.", 409)
                        member = tarfile.TarInfo(name)
                        member.size = length
                        member.mode = 0o755 if mode == b"100755" else 0o644
                        archive.addfile(member, blobs)
                        blobs.read(1)
                return buffer.getvalue()

    def browse_image(self, session_id: str, branch: str, revision: str, path: str) -> tuple[bytes, str]:
        if (not _OBJECT_ID.fullmatch(revision) or not path or "\0" in path or "\\" in path
                or any(part in {"", ".", ".."} or part.casefold() == ".git" for part in path.split("/"))):
            raise ChorusError("INVALID_REQUEST", "Choose an image from the repository tree.", 400)
        with self._locked(session_id) as session:
            repo = session / "repository"
            if not self._ancestor(repo, revision, self._browse_head(repo, branch)):
                raise ChorusError("NOT_FOUND", "That revision is not on the selected branch.", 404)
            entry = self._artifact_entry(repo, revision, path)
            if entry is None or entry[0] not in {b"100644", b"100755"}:
                raise ChorusError("NOT_FOUND", "Repository image not found.", 404)
            oid = entry[2]
            if int(_git(repo, "cat-file", "-s", oid).stdout) > 2 * 1024 * 1024:
                raise ChorusError("CAPACITY", "Repository images are limited to 2 MiB.", 409)
            content = _git(repo, "cat-file", "blob", oid, binary=True).stdout
        formats = {".png": (b"\x89PNG\r\n\x1a\n", "image/png"), ".jpg": (b"\xff\xd8\xff", "image/jpeg"),
                   ".jpeg": (b"\xff\xd8\xff", "image/jpeg"), ".gif": (b"GIF8", "image/gif")}
        signature, mime = formats.get(Path(path).suffix.lower(), (b"", ""))
        if not signature or not content.startswith(signature):
            raise ChorusError("NOT_FOUND", "This repository image format cannot be previewed.", 404)
        return content, mime

    def list_deliverables(
        self,
        session_id: str,
        revision: str | None = None,
        *,
        preferred_entry: str | None = None,
        workspace_mode: str | None = None,
    ) -> DeliverablePreviewList:
        with self._locked(session_id) as session:
            repo = session / "repository"
            head = self._browse_head(repo, "main")
            if revision is None:
                revision = head
            elif not _OBJECT_ID.fullmatch(revision) or not self._ancestor(repo, revision, head):
                raise ChorusError("NOT_FOUND", "That revision is not on main.", 404)
            listing = _git(repo, "ls-tree", "-rlz", revision, "--", "deliverables", binary=True).stdout
        raw_rows = [row for row in listing.rstrip(b"\0").split(b"\0") if row]
        files: list[DeliverablePreviewFile] = []
        truncated = False
        for row in raw_rows:
            metadata, _, encoded_path = row.partition(b"\t")
            parts = metadata.split()
            if len(parts) < 4:
                continue
            mode, kind, _, size_raw = parts[:4]
            if kind != b"blob" or mode not in {b"100644", b"100755"}:
                continue
            try:
                rel_path = encoded_path.decode("utf-8")
            except UnicodeDecodeError:
                continue
            segments = rel_path.split("/")
            if len(segments) < 2 or segments[0] != "deliverables":
                continue
            if any(part in {"", ".", ".."} or part.startswith(".") for part in segments[1:]):
                continue
            if len(files) >= _MAX_TREE_ENTRIES:
                truncated = True
                break
            files.append(DeliverablePreviewFile(
                path=rel_path,
                kind=_deliverable_kind(rel_path),  # type: ignore[arg-type]
                mime=_preview_mime(rel_path),
                size=int(size_raw),
            ))
        previewable_paths = {item.path for item in files if item.kind in {"html", "markdown"}}
        entry_path: str | None = None
        if preferred_entry and preferred_entry in previewable_paths:
            entry_path = preferred_entry
        elif "deliverables/index.html" in previewable_paths:
            entry_path = "deliverables/index.html"
        else:
            html_files = sorted(
                (item.path for item in files if item.kind == "html"),
                key=lambda value: (value.count("/"), value),
            )
            md_files = sorted(
                (item.path for item in files if item.kind == "markdown"),
                key=lambda value: (value.count("/"), value),
            )
            if html_files:
                entry_path = html_files[0]
            elif md_files:
                entry_path = md_files[0]
        return DeliverablePreviewList(
            revision=revision,
            workspaceMode=workspace_mode,  # type: ignore[arg-type]
            entryPath=entry_path,
            files=files,
            truncated=truncated,
        )

    def read_deliverable_blob(self, session_id: str, revision: str, path: str) -> tuple[bytes, str]:
        if (not _OBJECT_ID.fullmatch(revision) or not path or len(path) > 1024 or "\0" in path or "\\" in path
                or path.startswith("/")):
            raise ChorusError("INVALID_REQUEST", "Choose a valid file inside deliverables/.", 400)
        segments = path.split("/")
        if any(part in {"", ".", ".."} or part.casefold() == ".git" for part in segments):
            raise ChorusError("INVALID_REQUEST", "Choose a valid file inside deliverables/.", 400)
        if segments[0] != "deliverables" or len(segments) < 2:
            raise ChorusError("FORBIDDEN", "Preview is restricted to committed files inside deliverables/.", 403)
        with self._locked(session_id) as session:
            repo = session / "repository"
            if not self._ancestor(repo, revision, self._browse_head(repo, "main")):
                raise ChorusError("NOT_FOUND", "That revision is not on main.", 404)
            entry = self._artifact_entry(repo, revision, path)
            if entry is None or entry[1] != b"blob" or entry[0] not in {b"100644", b"100755"}:
                raise ChorusError("NOT_FOUND", "Deliverable file not found.", 404)
            oid = entry[2]
            if int(_git(repo, "cat-file", "-s", oid).stdout) > _MAX_STARTER_FILE:
                raise ChorusError("CAPACITY", "Deliverable preview files are limited to 5 MiB.", 409)
            content = _git(repo, "cat-file", "blob", oid, binary=True).stdout
        return content, _preview_mime(path)

    def judge_checkout(self, session_id: str, commit: str) -> Path:
        if not _OBJECT_ID.fullmatch(commit):
            raise ChorusError("INVALID_REQUEST", "The frozen commit identifier is invalid.", 400)
        with self._locked(session_id) as session:
            source = session / "repository"
            if not self._ancestor(source, commit, self._head(source, "refs/heads/main")):
                raise ChorusError("INVALID_REQUEST", "The frozen commit must come from main.", 400)
            root = session / "judge"
            root.mkdir(exist_ok=True)
            if root.resolve() != root:
                raise ChorusError("WORKSPACE_UNAVAILABLE", "The judge checkout location is unavailable.", 409)
            checkout = Path(mkdtemp(prefix="attempt-", dir=root))
            try:
                _git(checkout, "init", "--template=")
                _git(checkout, "-c", "protocol.file.allow=always", "fetch", "--no-tags", "--no-recurse-submodules", str(source), commit)
                _git(checkout, "checkout", "--detach", commit)
            except BaseException:
                shutil.rmtree(checkout)
                raise
            return checkout
