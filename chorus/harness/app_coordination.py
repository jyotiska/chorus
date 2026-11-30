"""Shared implementation ownership for app teams with both engineering roles."""

LEGACY_VERSION = "+app-coordination-v1"
VERSION = "+app-coordination-v2"
FRONTEND = "frontend-engineer"
BACKEND = "backend-engineer"
CONTRACT_PATH = "backend/API.md"
INTERIM_CHECK_LIMIT = 4
REVISIT_CALL_LIMIT = 8
GUIDANCE_FILES = {"AGENTS.md", "DESIGN.md", "README.md", "QA-ACCEPTANCE.md", "QA-REPORT.md"}


def saved_version(engine_version):
    return next((version for version in (VERSION, LEGACY_VERSION) if engine_version.endswith(version)), "")


def changed_areas(paths):
    areas = set()
    for path in paths:
        area, _, name = path.partition("/")
        if area in {"frontend", "backend"} and name and name not in GUIDANCE_FILES:
            areas.add(area)
    return sorted(areas)


def supported(participants):
    return {FRONTEND, BACKEND}.issubset(participants)


def guidance(actor, phase):
    ownership = (
        "\nApplication ownership: @frontend-engineer owns frontend runtime code; "
        "@backend-engineer owns backend runtime code and publishes the implemented interface in " + CONTRACT_PATH + ". "
        "Product owns scope, Design owns interaction guidance, Architecture reviews the shared interface, "
        "and QA owns independent acceptance checks when those roles are selected. "
        "Put feedback in SPEC.md, the Board, or a PR review. Keep runtime edits with the assigned owner. "
        "Give the owner the exact path and suggested change if you find a defect.\n"
    )
    if phase == "plan":
        return ownership + (
            "Agree on the smallest end-to-end user journey in SPEC.md. Make its routes, identity, "
            "payloads, responses and testable outcome explicit before completing your part of Plan. "
            "Report your proposal and any open dependency once so peers can unblock you during Build."
        )
    shared = (
        "Use submission_status for current merged main and main_read to inspect shared files there. "
        "Your worktree can predate a peer's merge. Cite the revision you inspected. "
        "Recheck the shared journey on current merged main after relevant changes, and report any remaining runtime-verification gap.\n"
    )
    if actor == BACKEND:
        return ownership + shared + (
            "Publish the implemented API contract with your first usable PR. Include the route, "
            "identity requirements, exact request and response fields, error cases, and one concrete "
            "request and response for the agreed journey. After merging, tell @frontend-engineer its SHA and path."
        )
    if actor == FRONTEND:
        return ownership + shared + (
            "Before finalizing the client and proxy, compare their route, identity and payload "
            "with the merged backend code and contract. If the backend is still pending, publish independent UI work "
            "and state what remains provisional. Keep integration open until you have evidence from shared main."
        )
    return ownership + shared + (
        "Review the shared journey and report any contract mismatch with file paths and the revision. "
        "When implementation is still pending, record exactly which check remains open."
    )
