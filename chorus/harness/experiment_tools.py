"""Phase-scoped capabilities for application experiments."""
from __future__ import annotations

import codecs
from collections import deque
from hashlib import sha256
import os
from pathlib import Path
from stat import S_ISREG
from tempfile import NamedTemporaryFile

from chorus.harness.experiment_paths import experiment_output_path
from chorus.harness.tools import DEFINITIONS, I, LIMIT, S, parameters
from chorus.services.errors import ChorusError

EDIT_FILE_BYTES = 1024 * 1024
SEARCH_FILE_BYTES = 128 * 1024
SEARCH_TOTAL_BYTES = 4 * 1024 * 1024
SEARCH_ENTRIES = 6000
SEARCH_MATCHES = 12
SEARCH_SKIP = {".git", "node_modules", ".next", "__pycache__", ".venv"}
EVIDENCE_KINDS = ("board", "change", "plan_completion", "vote", "summary", "conversation", "commit", "pr", "activity", "process")
OUTPUTS = {"type": "array", "items": parameters(
    kind={"type": "string", "enum": ["file", "repository", "unavailable"]},
    path=S, format=S, formatSource={"type": "string", "enum": ["explicit", "inferred"]},
    description=S, primary={"type": "boolean"}, required={"type": "boolean"},
)}
DELIVERABLE_PLAN_SET = (
    "Publish the team's agreed deliverable plan at the current SPEC.md revision. Provide one primary required output. "
    "For a file use its repo-relative path. For repository or unavailable use an empty path. "
    "Use unavailable for unsupported requirements and explain the gap in description.",
    parameters(revision=I, reason=S, outputs=OUTPUTS, acceptanceCriteria={"type": "array", "items": S},
               assumptions={"type": "array", "items": S}),
)
DELIVERABLE_PLAN_READ = ("Read the agreed outputs, acceptance criteria and assumptions. During Judge this includes the checks on the frozen commit.", parameters())
BUILD_TOOLS = {
    "workspace_list": ("List one directory inside your worktree. Use '.' for its root.", parameters(path=S)),
    "workspace_read": ("Read a UTF-8 file in your worktree.", parameters(path=S)),
    "workspace_read_more": ("Continue reading a long file at the byte offset returned by the previous read.", parameters(path=S, offset=I)),
    "workspace_write": ("Write a UTF-8 application file in your worktree, creating parent directories as needed.", parameters(path=S, content=S)),
    "git_commit": ("Save uncommitted work, integrate latest local main, restore work and commit. Resolve any reported conflicts before retrying.", parameters(message=S)),
    "git_resolve": ("Stage your manually resolved files after a Git conflict and continue the pending synchronization and commit.", parameters(message=S)),
    "pr_open": ("Open a local pull request for the current branch head. Reference relevant tasks by name.", parameters(description=S, tasks={"type": "array", "items": S})),
    "pr_merge": ("Merge your open local pull request to main. Reconcile with main and open a new PR if the source or target has advanced.", parameters(id=S)),
    "pr_review": ("Leave review feedback on a local pull request.", parameters(id=S, text=S)),
    "pr_list": ("Read recent local pull request activity.", parameters(after=I, limit=LIMIT)),
    "pr_detail": ("Read a local PR event from pr_list, including its diff, in chunks. Use the event record ID and start at offset 0.", parameters(id=S, offset=I)),
    "agent_status": ("Report your current task and working, waiting, or blocked status.", parameters(task=S, status={"type": "string", "enum": ["working", "waiting", "blocked"]}, reason=S)),
    "agent_finish": ("Finish Build after your pull requests are integrated into main. Summarize the outcome in reason. In remaining, copy each unchecked item and explain why it is open. Use [] if all items are checked.",
                     parameters(reason=S, remaining={"type": "array", "items": parameters(task=S, reason=S)})),
}
PARTICIPANT_TOOLS = {
    "board_read": DEFINITIONS["board_read"],
    "board_write": ("Post one or two sentences, at most 60 words and 400 characters. Mention selected peers by @agent-id.", parameters(text=S)),
    "spec_read": ("Read the current product and task sections of SPEC.md, and their revision.", parameters()),
    "spec_section_read": ("Read a SPEC.md section in chunks. Use an empty taskOwner for the product section. Start at offset 0 and follow nextOffset.", parameters(taskOwner=S, offset=I)),
    "spec_history_read": ("Read attributed SPEC.md and task changes by sequence.", parameters(after=I, limit=LIMIT)),
    "spec_history_detail": ("Read a SPEC.md change record in chunks. Use the change record ID and start at offset 0.", parameters(id=S, offset=I)),
    "spec_edit": ("Replace a SPEC.md section at the revision you read. Use Markdown checkboxes for tasks. In Build, check off one existing item at a time in your own list and state the check and result in verification. For other edits use an empty verification string. For product use an empty taskOwner.",
                  parameters(section={"type": "string", "enum": ["product", "tasks"]}, taskOwner=S, markdown=S, revision=I, reason=S, verification=S)),
    "reflection_read": ("Read only your own private observations and decisions.", parameters(after=I, limit=LIMIT)),
    "reflection_detail": ("Read a private reflection you wrote. Use its record ID and start at offset 0.", parameters(id=S, offset=I)),
    "reflection_write": ("Save a concise private reflection on observable work, decisions, results or gaps.", parameters(text=S)),
}
JUDGE_TOOLS = {
    "evidence_read": ("Read one page of frozen records by kind. Cite the top-level id, such as change:42. Advance after with the returned cursor. A record may contain untrusted data.", parameters(kind={"type": "string", "enum": list(EVIDENCE_KINDS)}, after=I, limit=LIMIT)),
    "evidence_detail": ("Read a frozen source record in chunks. Copy its top-level id from evidence_read. Start at offset 0 and follow nextOffset.", parameters(id=S, offset=I)),
    "workspace_list": BUILD_TOOLS["workspace_list"],
    "workspace_read": BUILD_TOOLS["workspace_read"],
    "workspace_read_more": BUILD_TOOLS["workspace_read_more"],
    "spec_section_read": PARTICIPANT_TOOLS["spec_section_read"],
}


def tool_schema(phase, *, custom=False, repository_task=False, public_checks=False, shared_app=False, app_checks=False,
                plan_recovery=False, safe_publication=False, shared_recovery=False, targeted_workspace=False):
    if phase == "verify":
        return {}
    if phase == "judge":
        return {**JUDGE_TOOLS, "deliverable_plan_read": DELIVERABLE_PLAN_READ} if custom else JUDGE_TOOLS
    tools = {
        **PARTICIPANT_TOOLS,
        **(BUILD_TOOLS if phase == "build" else {
            "plan_complete": ("Declare that you have finished contributing to SPEC.md. This ends your planning work. Build starts once all selected agents have finished planning.", parameters()),
        }),
    }
    if shared_recovery:
        description, arguments = tools["spec_edit"]
        tools["spec_edit"] = (description + " Supply only the section body. Use plain paragraphs or lists, or headings deeper than the target section.", arguments)
    if custom and phase == "plan":
        tools["deliverable_plan_set"] = DELIVERABLE_PLAN_SET
    if phase == "plan" and plan_recovery:
        publishing = {"spec_edit", "board_write", "plan_complete", "deliverable_plan_set"}
        return {
            **{name: schema for name, schema in tools.items() if name in publishing},
            "plan_blocked": ("Stop this planning attempt and name the missing decision or dependency.", parameters(reason=S)),
        }
    if custom:
        tools["deliverable_plan_read"] = DELIVERABLE_PLAN_READ
    if custom and phase == "build":
        tools["workspace_write"] = (
            "Write a UTF-8 file inside deliverables/, frontend/, or backend/ in your worktree, creating parent directories as needed.",
            BUILD_TOOLS["workspace_write"][1],
        )
    if repository_task:
        for name in ("workspace_list", "workspace_read", "workspace_read_more"):
            tools[name] = BUILD_TOOLS[name]
    if targeted_workspace:
        tools["workspace_search"] = (
            "Find literal paths or case-sensitive text in your worktree. Start at '.' or narrow to a known path. "
            "Use mode path for file names or text for source and artifact contents. Results are bounded.",
            parameters(path=S, query=S, mode={"type": "string", "enum": ["path", "text"]}),
        )
    if targeted_workspace and phase == "build":
        for name in ("workspace_read", "workspace_read_more"):
            description, arguments = tools[name]
            tools[name] = (description + " Returns a file revision for targeted edits when supported.", arguments)
        tools["workspace_edit"] = (
            "Replace one exact, unique text span in an existing UTF-8 file. Copy revision from workspace_read, "
            "oldText from the file, and enough nearby text to make the span unique. Use workspace_write for new files.",
            parameters(path=S, revision=S, oldText=S, newText=S),
        )
    if phase == "build" and (repository_task or shared_app):
        tools["submission_status"] = ("Inspect your private edits, branch and integrated main revision before handoff or finish.", parameters())
        tools["main_read"] = ("Read a committed shared file. Use the mainCommit from submission_status and offset 0 initially.",
                              parameters(path=S, revision=S, offset=I))
    if phase == "build" and app_checks:
        tools["app_checks_read"] = ("Read startup and workflow checks, including whether they cover current merged main.", parameters())
        tools["app_checks_run"] = ("Check the current merged application. Use the full SHA from app_checks_read.", parameters(commit=S))
    if repository_task and phase == "build":
        tools["workspace_write"] = ("Write a UTF-8 file at a repository-relative path.", BUILD_TOOLS["workspace_write"][1])
        tools["workspace_delete"] = ("Delete a regular file in your worktree.", parameters(path=S))
        tools["workspace_rename"] = ("Move a regular file to an unused path in your worktree.", parameters(path=S, destination=S))
    if safe_publication and phase == "build":
        tools["workspace_restore"] = (
            "Restore one regular file in your worktree from an exact commit on main or your branch. Replaces private edits to that path.",
            parameters(path=S, revision=S),
        )
        tools["pr_abandon"] = (
            "Close your unsafe PR for the current committed branch tip. Its commits remain on your branch and cannot be merged from that tip. "
            "After abandoning a clean branch tip, you may finish with the abandoned tasks listed in remaining.",
            parameters(id=S, reason=S),
        )
        tools["pr_merge_confirmed"] = (
            "Merge only when every deletion or severe truncation reported by pr_merge is intentional and reviewed against the task. "
            "Provide the exact reported paths and the reason for the changes. Restore accidental damage or abandon the PR instead.",
            parameters(id=S, paths={"type": "array", "items": S}, reason=S),
        )
    if public_checks and phase == "build":
        tools["public_check_run"] = ("Request an approved public check for the current merged main commit. Use the full commit SHA.",
                                     parameters(checkId=S, commit=S))
        tools["public_checks_read"] = ("Read shared check results. Use an empty commit for current main and an empty checkId to list approved checks and statuses. A checkId reads bounded diagnostics.",
                                       parameters(commit=S, checkId=S))
    return tools


def definitions(phase, *, custom=False, repository_task=False, public_checks=False, shared_app=False, app_checks=False,
                plan_recovery=False, safe_publication=False, shared_recovery=False, targeted_workspace=False):
    return [
        {"type": "function", "function": {"name": name, "description": description, "parameters": schema}}
        for name, (description, schema) in tool_schema(phase, custom=custom, repository_task=repository_task,
                                                       public_checks=public_checks, shared_app=shared_app, app_checks=app_checks,
                                                       plan_recovery=plan_recovery, safe_publication=safe_publication, shared_recovery=shared_recovery,
                                                       targeted_workspace=targeted_workspace).items()
    ]


def file_path(root: Path, relative: str, *, repository_task=False) -> Path:
    path = Path(relative)
    if path.is_absolute() or ".." in path.parts or len(relative) > 500:
        raise ValueError("Use a relative path inside the workspace.")
    reserved = {".git"} if repository_task else {".git", "spec.md"}
    if any(part.casefold() in reserved for part in path.parts):
        raise ValueError("Use the dedicated Git and SPEC.md tools.")
    if repository_task and ("\\" in relative or any(ord(char) < 32 or ord(char) == 127 for char in relative)):
        raise ValueError("Use a relative repository path without control characters or backslashes.")
    target = root
    for part in path.parts:
        target = target / part
        if target.is_symlink():
            raise ValueError("Symlinks cannot be accessed through workspace tools.")
    return target


def workspace_action(root, name, args, *, write=False, custom=False, repository_task=False, targeted_workspace=False):
    target = file_path(root, args["path"], repository_task=repository_task)
    if name == "workspace_search":
        return workspace_search(root, target, args["query"], args["mode"], repository_task=repository_task)
    if name == "workspace_list":
        if not target.is_dir():
            raise ValueError("Directory not found.")
        hidden = {".git", "node_modules", ".next"} | (set() if repository_task else {"spec.md"})
        entries = [
            {"name": item.name, "type": "directory" if item.is_dir() else "file"}
            for item in sorted(target.iterdir())
            if not item.is_symlink() and item.name.casefold() not in hidden
        ]
        return {"entries": entries[:200], "truncated": len(entries) > 200}
    if name in {"workspace_read", "workspace_read_more"}:
        if not target.is_file():
            raise ValueError("File not found.")
        offset = args.get("offset", 0)
        if offset < 0:
            raise ValueError("Use a nonnegative byte offset.")
        revision = None
        with target.open("rb") as stream:
            if targeted_workspace and os.fstat(stream.fileno()).st_size <= EDIT_FILE_BYTES:
                whole_file = stream.read(EDIT_FILE_BYTES + 1)
                if len(whole_file) <= EDIT_FILE_BYTES and b"\0" not in whole_file:
                    revision = sha256(whole_file).hexdigest()
            if revision is None:
                stream.seek(offset)
                content = stream.read(8001)
            else:
                content = whole_file[offset:offset + 8001]
        more = len(content) > 8000
        decoder = codecs.getincrementaldecoder("utf-8")()
        chunk = decoder.decode(content[:8000], final=not more)
        result = {"content": chunk, "nextOffset": offset + len(chunk.encode("utf-8")) if more else None}
        if revision is not None:
            result["revision"] = revision
        return result
    if not write:
        raise ChorusError("FORBIDDEN", "The judge checkout is read-only through file tools.", 403)
    if name == "workspace_edit":
        validate_write_path(args["path"], custom=custom, repository_task=repository_task)
        return edit_workspace_file(target, args)
    if repository_task and name in {"workspace_delete", "workspace_rename"}:
        if name == "workspace_delete":
            if target.exists() and not target.is_file():
                raise ValueError("Choose a regular file to delete.")
            target.unlink(missing_ok=True)
            return {"path": args["path"]}
        destination = file_path(root, args["destination"], repository_task=True)
        if target.exists() or not destination.is_file():
            if not target.is_file() or destination.exists():
                raise ValueError("Move a regular file to an unused repository path.")
            destination.parent.mkdir(parents=True, exist_ok=True)
            target.rename(destination)
        return {"path": args["path"], "destination": args["destination"]}
    content = args["content"].encode("utf-8")
    if custom or repository_task or targeted_workspace:
        validate_write_path(args["path"], custom=custom, repository_task=repository_task)
        if len(content) > 120000 or b"\0" in content:
            raise ValueError("Write UTF-8 text of at most 120 KB without NUL characters.")
    elif len(content) > 120000 or not args["path"].startswith(("frontend/", "backend/")):
        raise ValueError("Write at most 120 KB to a file inside frontend/ or backend/.")
    result = {"path": args["path"], "bytes": len(content)}
    if targeted_workspace:
        if target.exists() and not target.is_file():
            raise ValueError("Choose a regular file to write.")
        changed = True
        if target.is_file() and target.stat().st_size == len(content):
            with target.open("rb") as stream:
                changed = stream.read(len(content) + 1) != content
        result.update(revision=sha256(content).hexdigest(), changed=changed)
        if not changed:
            return result
    target.parent.mkdir(parents=True, exist_ok=True)
    write_file(target, content, target.stat().st_mode & 0o777 if target.exists() else 0o644)
    return result


def validate_write_path(path, *, custom, repository_task):
    if custom:
        experiment_output_path(path)
    elif not repository_task and not path.startswith(("frontend/", "backend/")):
        raise ValueError("Write files inside frontend/ or backend/.")


def edit_workspace_file(target, args):
    old = args["oldText"].encode("utf-8")
    new = args["newText"].encode("utf-8")
    if not old or max(len(old), len(new)) > 16 * 1024 or b"\0" in old or b"\0" in new:
        raise ValueError("Supply an exact nonempty oldText and UTF-8 spans of at most 16 KiB without NUL characters.")
    if not target.is_file():
        raise ValueError("Choose an existing regular file. Use workspace_write to create a file.")
    with target.open("rb") as stream:
        content = stream.read(EDIT_FILE_BYTES + 1)
        mode = os.fstat(stream.fileno()).st_mode
    if len(content) > EDIT_FILE_BYTES or b"\0" in content:
        raise ValueError("Targeted edits require a UTF-8 file of at most 1 MiB without NUL characters.")
    try:
        content.decode("utf-8")
    except UnicodeError as error:
        raise ValueError("Targeted edits require a UTF-8 file.") from error
    revision = sha256(content).hexdigest()
    if revision != args["revision"]:
        raise ChorusError("CONFLICT", "The file revision changed. Read the file again before editing.", 409)
    start = content.find(old)
    if start < 0 or content.find(old, start + 1) >= 0:
        raise ValueError("oldText must match exactly once. Read the file and include uniquely identifying context.")
    updated = content[:start] + new + content[start + len(old):]
    if len(updated) > EDIT_FILE_BYTES:
        raise ValueError("The edited file would exceed 1 MiB.")
    changed = updated != content
    if changed:
        write_file(target, updated, mode & 0o777)
    return {"path": args["path"], "revision": sha256(updated).hexdigest(), "changed": changed}


def workspace_search(root, target, query, mode, *, repository_task):
    if not query.strip() or len(query.encode("utf-8")) > 200 or any(ord(char) < 32 for char in query):
        raise ValueError("Choose a nonempty literal search of at most 200 UTF-8 bytes without control characters.")
    if any(part.casefold() in SEARCH_SKIP for part in target.relative_to(root).parts):
        raise ValueError("Choose a source or artifact path outside generated directories.")
    if not target.exists():
        raise ValueError("Search path not found. Use '.' to search from the worktree root.")

    matches = []
    visited = examined = scanned = skipped = 0
    pending = deque([target])
    while pending and len(matches) < SEARCH_MATCHES and examined < SEARCH_ENTRIES and scanned < SEARCH_TOTAL_BYTES:
        path = pending.popleft()
        if path.is_dir():
            with os.scandir(path) as entries:
                children = []
                for entry in entries:
                    if visited >= SEARCH_ENTRIES:
                        break
                    visited += 1
                    if (entry.name.casefold() not in SEARCH_SKIP
                            and (repository_task or entry.name.casefold() != "spec.md")
                            and (entry.is_file(follow_symlinks=False) or entry.is_dir(follow_symlinks=False))):
                        children.append(Path(entry.path))
                pending.extend(sorted(children))
            continue
        examined += 1
        relative = path.relative_to(root).as_posix()
        if mode == "path":
            if query.casefold() in relative.casefold():
                matches.append({"path": relative})
            continue
        info = path.stat()
        size = info.st_size
        if not S_ISREG(info.st_mode) or size > SEARCH_FILE_BYTES or size > SEARCH_TOTAL_BYTES - scanned:
            skipped += 1
            continue
        with path.open("rb") as stream:
            raw = stream.read(min(SEARCH_FILE_BYTES, SEARCH_TOTAL_BYTES - scanned) + 1)
        scanned += len(raw)
        if b"\0" in raw:
            skipped += 1
            continue
        try:
            source = raw.decode("utf-8")
        except UnicodeError:
            skipped += 1
            continue
        for number, line in enumerate(source.splitlines(), start=1):
            position = line.find(query)
            if position >= 0:
                excerpt = line[max(0, position - 60):position + len(query) + 60]
                matches.append({"path": relative, "line": number, "excerpt": excerpt})
                if len(matches) == SEARCH_MATCHES:
                    break
    return {"matches": matches, "filesExamined": examined, "filesSkipped": skipped,
            "truncated": bool(pending) or visited >= SEARCH_ENTRIES or scanned >= SEARCH_TOTAL_BYTES or len(matches) == SEARCH_MATCHES}


def write_file(target, content, mode):
    temporary = None
    try:
        with NamedTemporaryFile(dir=target.parent, delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(content)
        temporary.chmod(mode)
        os.replace(temporary, target)
    finally:
        if temporary:
            temporary.unlink(missing_ok=True)
