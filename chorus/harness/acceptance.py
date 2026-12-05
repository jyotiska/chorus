"""Objective checks selected from the original experiment brief."""
from __future__ import annotations

from hashlib import sha256
from itertools import product
import re

from chorus.harness.models import AcceptanceCheck, CUSTOM_PROBLEM_ID, Problem
from chorus.services.errors import ChorusError

VERSION = "+acceptance-v1"
TYPEFORM_VERSION = "+acceptance-v2"
LINEAR_VERSION = "+acceptance-v3"
INBOX = "todoist_inbox_create"
NOTION = "notion_page_create"
STARTUP = "app_services_start"
TYPEFORM = "typeform_response_roundtrip"
LINEAR = "linear_issue_status"
WORKSHOP = "workshop_earliest_finish"
WEBAPP = "webapp_smoke"
# The original workshop brief and its saved three-agent and solo role variants.
WORKSHOP_BRIEFS = {
    "9d7a5ebdf5323a750e3306d71d99172cb4cdde77e43e18bde4b04f09abf4dc23",
    "89c60ae67c76e4e7638cbb951d65f005626db395e71e36a43fe8faa9fca0d024",
    "08a3723164c4b587d8a839607517754b93d1f540215312a24fce31f7836afa18",
}
WORKSHOP_PATH = "deliverables/workshop-schedule.md"
SLOTS = ("09:00", "09:30", "10:00", "10:30")
ENDS = ("09:30", "10:00", "10:30", "11:00")
HALL = ("Intro", "Q&A")
LAB = ("Demo", "Clinic")
SESSIONS = ("Intro", "Demo", "Clinic", "Q&A")


def saved_version(engine_version: str) -> str:
    return next((version for version in (LINEAR_VERSION, TYPEFORM_VERSION, VERSION) if engine_version.endswith(version)), "")


def without_version(engine_version: str) -> str:
    return engine_version.removesuffix(saved_version(engine_version))


def version_for(problem: Problem) -> str:
    if problem.id == "linear":
        return LINEAR_VERSION
    if problem.id == "typeform":
        return TYPEFORM_VERSION
    return VERSION if check_id(problem, VERSION) else ""


def check_id(problem: Problem, version: str = VERSION):
    if version == LINEAR_VERSION:
        return LINEAR if problem.id == "linear" else None
    if version == TYPEFORM_VERSION:
        return TYPEFORM if problem.id == "typeform" else None
    if version != VERSION:
        return None
    if problem.id == "todoist":
        return INBOX
    if problem.id == "notion":
        return NOTION
    if problem.id in {"linear", "typeform"}:
        return STARTUP
    if problem.id == CUSTOM_PROBLEM_ID and sha256(" ".join(problem.statement.split()).encode()).hexdigest() in WORKSHOP_BRIEFS:
        return WORKSHOP
    return None


def _feasible(intro, demo, clinic, questions):
    return intro < demo < questions and intro < clinic and clinic >= 2 and demo != clinic


def _cells(line):
    line = line.strip()
    if line.startswith("|") and line.endswith("|"):
        return tuple(cell.strip() for cell in line[1:-1].split("|"))
    return ()


def _assignment(markdown):
    lines = markdown.splitlines()
    tables = [index for index, line in enumerate(lines) if _cells(line) == ("Start", "Hall", "Lab")]
    if len(tables) != 1:
        raise ValueError("Expected one schedule table headed Start | Hall | Lab.")
    header = tables[0]
    separator = _cells(lines[header + 1]) if header + 1 < len(lines) else ()
    if len(separator) != 3 or not all(re.fullmatch(r":?-{3,}:?", cell) for cell in separator):
        raise ValueError("The schedule table needs a Markdown separator after its header.")
    starts, positions = set(), {}
    for line in lines[header + 2:]:
        cells = _cells(line)
        if not cells:
            break
        if len(cells) != 3 or cells[0] not in SLOTS or cells[0] in starts:
            raise ValueError("The schedule table has an invalid or repeated start time.")
        starts.add(cells[0])
        for session, allowed in zip(cells[1:], (HALL, LAB)):
            if session in {"", "-", "–", "—"}:
                continue
            if session not in allowed or session in positions:
                raise ValueError("The schedule has a repeated session or a session in the wrong room.")
            positions[session] = SLOTS.index(cells[0])
    if positions.keys() != set(SESSIONS):
        raise ValueError("The schedule must contain all four sessions.")
    return tuple(positions[session] for session in SESSIONS)


def workshop_result(revision, artifact):
    try:
        assignment = _assignment(artifact.decode("utf-8"))
    except UnicodeDecodeError:
        detail = "The workshop schedule needs to be UTF-8 Markdown."
    except ValueError as error:
        detail = str(error)
    else:
        if _feasible(*assignment):
            optimum = min(max(row) for row in product(range(len(SLOTS)), repeat=len(SESSIONS)) if _feasible(*row))
            finish = max(assignment)
            gap = (finish - optimum) * 30
            return AcceptanceCheck(id=WORKSHOP, revision=revision, status="failed" if gap else "passed",
                                   detail=f"The submitted table finishes at {ENDS[finish]}. The earliest feasible finish is {ENDS[optimum]}.",
                                   feasible=True, optimalityGapMinutes=gap)
        detail = "The submitted table violates the original timing or room constraints."
    return AcceptanceCheck(id=WORKSHOP, revision=revision, status="failed", detail=detail, feasible=False)


async def run(id, sid, revision, git, smoke):
    try:
        if id == WORKSHOP:
            try:
                artifact = git.artifact_bytes(sid, revision, WORKSHOP_PATH)
            except ChorusError as error:
                if error.code != "NOT_FOUND":
                    raise
                return AcceptanceCheck(id=id, revision=revision, status="failed",
                                       detail="The required schedule file is missing or invalid on frozen main.")
            return workshop_result(revision, artifact)
        if smoke is not None:
            result = await smoke(sid, revision)
            if result["revision"] == revision:
                return AcceptanceCheck(id=id, revision=revision, status=result["status"], detail=result["detail"])
    except Exception:
        # The objective verdict remains independent of judge availability and vice versa.
        pass
    return AcceptanceCheck(id=id, revision=revision, status="unavailable",
                           detail="Chorus could not collect a check result for this revision.")
