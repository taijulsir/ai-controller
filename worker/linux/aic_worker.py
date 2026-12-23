#!/usr/bin/env python3
"""Single-request, fail-closed bubblewrap worker for AI Controller V2.

Install into the Ubuntu guest by an operator. It accepts one bounded JSON
request on stdin and emits bounded JSONL frames on stdout. It never receives
provider credentials and provider execution is intentionally unsupported.
"""
import json
import os
import re
import resource
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

VERSION = 1
MAX_REQUEST = 256 * 1024
MAX_OUTPUT = 8 * 1024 * 1024
COMMANDS = {
    "npm": {("test",), ("run", "test"), ("run", "build")},
    "pnpm": {("test",), ("run", "test"), ("run", "build")},
    "yarn": {("test",), ("build",)},
}
SECRET_NAMES = re.compile(r"^(?:\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|credentials(?:\.json)?|id_(?:rsa|ed25519)|.*\.pem|.*\.key)$", re.I)
SECRET_DIRS = {".ssh", ".aws", ".azure", ".config/gh", ".claude", ".codex", "secrets"}
CHILDREN = set()


def emit(request_id, kind, **values):
    sys.stdout.write(json.dumps({"requestId": request_id, "type": kind, **values}, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def fail(request_id, message):
    emit(request_id, "error", message=message[:2048])


def validate_request(req):
    if not isinstance(req, dict) or req.get("version") != VERSION:
        raise ValueError("Unsupported worker protocol version.")
    request_id = req.get("requestId")
    if not isinstance(request_id, str) or not re.fullmatch(r"[0-9a-fA-F-]{36}", request_id):
        raise ValueError("Invalid worker request id.")
    if req.get("operation") not in ("capabilities", "command"):
        raise ValueError("Unsupported worker operation.")
    return request_id


def project_path(raw):
    if not isinstance(raw, str) or not raw.startswith("/mnt/") or "\x00" in raw:
        raise ValueError("Project path must be under a WSL mounted drive.")
    supplied = Path(raw)
    if ".." in supplied.parts:
        raise ValueError("Project path contains traversal.")
    try:
        config = json.loads(Path("/etc/aic-worker.json").read_text(encoding="utf-8"))
        root = config.get("projectsRoot") if isinstance(config, dict) else None
    except (OSError, json.JSONDecodeError):
        root = None
    if not isinstance(root, str) or not root.startswith("/mnt/"):
        raise ValueError("Worker projectsRoot is not configured under a WSL mount.")
    return resolve_project_path(raw, root)


def resolve_project_path(raw, root):
    if not isinstance(raw, str) or not isinstance(root, str) or "\x00" in raw or "\x00" in root:
        raise ValueError("Project paths are invalid.")
    supplied = Path(raw)
    if ".." in supplied.parts:
        raise ValueError("Project path contains traversal.")
    real_root = Path(root).resolve(strict=True)
    real_project = supplied.resolve(strict=True)
    if not real_project.is_dir() or real_project == real_root or real_root not in real_project.parents:
        raise ValueError("Project is outside the configured worker root.")
    for base, dirs, files in os.walk(real_project, followlinks=False):
        for name in dirs + files:
            item = Path(base) / name
            if item.is_symlink():
                try:
                    item.resolve(strict=True).relative_to(real_project)
                except (OSError, ValueError):
                    raise ValueError("Project contains a link which escapes its registered root.")
    return real_project


def validate_command(executable, args):
    if not isinstance(executable, str) or executable not in COMMANDS or not isinstance(args, list) or tuple(args) not in COMMANDS[executable]:
        raise ValueError("Command is not in the worker allowlist.")
    if any(not isinstance(arg, str) or "\x00" in arg or "\n" in arg or "\r" in arg for arg in args):
        raise ValueError("Command arguments are invalid.")


def secret_masks(project):
    masks = []
    for base, dirs, files in os.walk(project, followlinks=False):
        relative_base = Path(base).relative_to(project)
        if relative_base == Path(".git") or ".git" in relative_base.parts:
            dirs[:] = []
            continue
        for name in list(dirs):
            rel = (relative_base / name).as_posix()
            if rel.lower() in SECRET_DIRS or name.lower() in SECRET_DIRS or SECRET_NAMES.fullmatch(name):
                masks.append((project / rel, True))
                dirs.remove(name)
        for name in files:
            if SECRET_NAMES.fullmatch(name):
                masks.append((Path(base) / name, False))
    return masks


def base_bwrap(project):
    if not shutil.which("bwrap"):
        raise RuntimeError("bubblewrap is unavailable.")
    args = ["bwrap", "--die-with-parent", "--new-session", "--unshare-all", "--disable-userns", "--cap-drop", "ALL", "--ro-bind", "/", "/",
            "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--tmpfs", "/home", "--tmpfs", "/mnt", "--tmpfs", "/run",
            "--dir", "/home/aic", "--setenv", "HOME", "/home/aic", "--setenv", "PATH",
            "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "--setenv", "LANG", "C.UTF-8"]
    parent = Path("/")
    for part in project.parts[1:-1]:
        parent /= part
        args.extend(["--dir", str(parent)])
    args.extend(["--bind", str(project), str(project)])
    git = project / ".git"
    if git.is_file():
        raise ValueError("Git worktree files are unsupported by the isolated worker.")
    if git.is_dir():
        args.extend(["--ro-bind", str(git), str(git)])
        for private_git_path in git_private_paths(project):
            args.extend(["--tmpfs", str(private_git_path)] if private_git_path.is_dir() else ["--ro-bind", "/dev/null", str(private_git_path)])
    for target, is_dir in secret_masks(project):
        if is_dir:
            args.extend(["--tmpfs", str(target)])
        else:
            args.extend(["--ro-bind", "/dev/null", str(target)])
    args.extend(["--chdir", str(project)])
    return args


def git_private_paths(project):
    git = project / ".git"
    if not git.is_dir():
        return []
    return [item for item in (git / "config", git / "config.worktree", git / "hooks") if item.exists()]


def isolation_probe():
    with tempfile.TemporaryDirectory(prefix="aic-worker-probe-") as root:
        root_path = Path(root)
        project = root_path / "project"
        project.mkdir()
        (project / ".git").mkdir()
        (project / ".git" / "marker").write_text("git", encoding="utf-8")
        (project / ".env").write_text("AIC_WORKER_PROBE_SECRET=hidden", encoding="utf-8")
        home = root_path / "home"
        home.mkdir()
        (home / "credential").write_text("must-not-be-mounted", encoding="utf-8")
        command = base_bwrap(project)
        probe = ("touch .write-ok && ! touch .git/write-denied 2>/dev/null && "
                 "! touch /etc/aic-write-denied 2>/dev/null && "
                 "test ! -s .env && test ! -e /home/credential && test ! -e ../home/credential && "
                 "test ! -e /mnt/c/Users && test ! -e /run/WSL && "
                 "test ! -s /proc/net/route")
        result = subprocess.run(command + ["--", "/bin/sh", "-eu", "-c", probe], timeout=8,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
        return result.returncode == 0 and (project / ".write-ok").exists() and not (project / ".git" / "write-denied").exists()


def set_process_limits(timeout_ms):
    cpu_seconds = max(1, (timeout_ms + 999) // 1000)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_CPU, (cpu_seconds, cpu_seconds + 1))
    resource.setrlimit(resource.RLIMIT_NPROC, (128, 128))
    resource.setrlimit(resource.RLIMIT_NOFILE, (256, 256))
    resource.setrlimit(resource.RLIMIT_FSIZE, (2 * 1024 * 1024 * 1024, 2 * 1024 * 1024 * 1024))


def handle(req, request_id):
    if req["operation"] == "capabilities":
        if not isolation_probe():
            raise RuntimeError("bubblewrap filesystem, credential, process, or network isolation probe failed.")
        emit(request_id, "capabilities", capabilities={"version": VERSION, "worker": "linux-bwrap", "isolationProbe": "passed",
             "bubblewrap": True, "networkIsolation": True, "processRestrictions": True, "projectWritable": True, "gitReadOnly": True,
             "credentialsHidden": True, "providerExecution": "disabled"})
        return 0
    if req.get("operation") != "command":
        raise ValueError("Unsupported worker operation.")
    project = project_path(req.get("projectPath"))
    executable = req.get("executable")
    args = req.get("args")
    timeout_ms = req.get("timeoutMs")
    validate_command(executable, args)
    if not isinstance(timeout_ms, int) or not 1 <= timeout_ms <= 1_800_000:
        raise ValueError("Command timeout is invalid.")
    with tempfile.TemporaryDirectory(prefix="aic-task-") as temp:
        command = base_bwrap(project)
        command += ["--setenv", "CI", "1", "--", executable, *args]
        child = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True,
                                 env={"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"}, preexec_fn=lambda: set_process_limits(timeout_ms))
        CHILDREN.add(child)
        deadline = time.monotonic() + timeout_ms / 1000
        output_size = 0
        try:
            while child.poll() is None:
                for stream, kind in ((child.stdout, "stdout"), (child.stderr, "stderr")):
                    if stream is None:
                        continue
                    import select
                    ready, _, _ = select.select([stream], [], [], 0.05)
                    if ready:
                        data = os.read(stream.fileno(), 16384)
                        if data:
                            output_size += len(data)
                            if output_size > MAX_OUTPUT:
                                raise RuntimeError("Worker command output exceeded 8 MiB.")
                            emit(request_id, kind, text=data.decode("utf-8", errors="replace"))
                if time.monotonic() >= deadline:
                    raise TimeoutError("Worker command timed out.")
            code = child.wait()
            for stream, kind in ((child.stdout, "stdout"), (child.stderr, "stderr")):
                if stream:
                    rest = stream.read(65536)
                    if rest:
                        output_size += len(rest)
                        if output_size > MAX_OUTPUT:
                            raise RuntimeError("Worker command output exceeded 8 MiB.")
                        emit(request_id, kind, text=rest.decode("utf-8", errors="replace"))
            emit(request_id, "exit", code=code if 0 <= code <= 255 else None)
            return 0
        except BaseException:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            child.wait()
            raise
        finally:
            CHILDREN.discard(child)


def main():
    raw = sys.stdin.buffer.readline(MAX_REQUEST + 1)
    request_id = str(uuid.uuid4())
    try:
        if len(raw) > MAX_REQUEST or not raw.endswith(b"\n"):
            raise ValueError("Worker request exceeds its size limit.")
        req = json.loads(raw)
        request_id = validate_request(req)
        return handle(req, request_id)
    except BaseException as error:
        fail(request_id, str(error) if isinstance(error, (ValueError, RuntimeError, TimeoutError)) else "Worker operation failed.")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
