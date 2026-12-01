"""Calibrate and register the ten-task DeepSWE suite on a local Chorus verifier host."""

import argparse
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import tomllib

ROOT = Path(__file__).resolve().parents[1]
PINS = ROOT / "scripts/deepswe-suite.toml"


def install(root, task_id, suite):
    dataset = root / "dataset"
    pier = root / "pier-venv/bin/pier"
    dataset_commit = suite["dataset_commit"]
    manifest_text = subprocess.check_output(
        ["git", "-C", str(dataset), "show", f"{dataset_commit}:tasks/{task_id}/task.toml"],
        text=True,
    )
    task = tomllib.loads(manifest_text)
    base_commit = task["metadata"]["base_commit_hash"]
    repository = root / "repositories" / task_id
    image = task["environment"]["docker_image"] + "@" + suite["images"][task_id]
    profile = {
        "task_id": task_id,
        "dataset": str(dataset),
        "dataset_commit": dataset_commit,
        "repository": str(repository),
        "base_commit": base_commit,
        "image": image,
        "verifier_image": image,
        "platform": suite["platform"],
        "pier": str(pier),
    }
    destination = root / "profiles" / f"{task_id}.toml"
    installed = destination.exists()
    if installed and tomllib.loads(destination.read_text()) != profile:
        raise ValueError(f"Existing profile has different settings: {destination}")

    if not repository.exists():
        repository.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(
            ["git", "init", "--bare", "--initial-branch=main", "--template=", str(repository)], check=True
        )
    git = ["git", "-C", str(repository)]
    base = subprocess.run([*git, "cat-file", "-e", f"{base_commit}^{{commit}}"], stderr=subprocess.DEVNULL)
    if base.returncode:
        subprocess.run(
            [
                *git,
                "fetch",
                "--no-tags",
                "--no-recurse-submodules",
                "--depth=1",
                task["metadata"]["repository_url"],
                f"{base_commit}:refs/chorus/deepswe-base",
            ],
            check=True,
        )
    if installed:
        print(f"{task_id}: matching profile already installed", flush=True)
        return

    destination.parent.mkdir(parents=True, exist_ok=True)
    print(f"{task_id}: calibrating pinned verifier", flush=True)
    subprocess.run(["docker", "pull", "--platform", profile["platform"], image], check=True)
    with tempfile.TemporaryDirectory(prefix=".calibration-", dir=destination.parent) as directory:
        staged = Path(directory) / destination.name
        staged.write_text(
            "".join(f"{key} = {json.dumps(value, ensure_ascii=False)}\n" for key, value in profile.items())
        )
        subprocess.run(
            [sys.executable, "-m", "chorus.harness.deepswe", "--profile", str(staged)],
            cwd=ROOT,
            check=True,
        )
        try:
            os.link(staged, destination)
        except FileExistsError:
            if tomllib.loads(destination.read_text()) != profile:
                raise
    print(f"{task_id}: installed {destination}", flush=True)


def main():
    suite = tomllib.loads(PINS.read_text())
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path, help="Verifier directory containing dataset/ and pier-venv/.")
    parser.add_argument(
        "--task", action="append", choices=suite["images"], help="Install only this task (repeatable)."
    )
    args = parser.parse_args()
    root = args.root.expanduser().resolve()
    if not os.access(root / "pier-venv/bin/pier", os.X_OK):
        parser.error(f"Install the pinned Pier version under {root / 'pier-venv'} first.")
    try:
        profiles = root / "profiles"
        profiles.mkdir(parents=True, exist_ok=True)
        for task_id in dict.fromkeys(args.task or suite["images"]):
            with (profiles / f".{task_id}.lock").open("a") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                install(root, task_id, suite)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
