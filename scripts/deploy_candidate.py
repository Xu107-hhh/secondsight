"""Publish a verified commit to the existing isolated ModelScope candidate.

Environment: MODELSCOPE_API_KEY; optional DASHSCOPE_API_KEY,
REALTIME_WORKSPACE_ID and REALTIME_REGION to update candidate secrets.
Never deploys to the stable V3 or V1 spaces. No filesystem deletion.
"""
import argparse
import base64
import json
import io
import os
import re
import subprocess
import zipfile
from pathlib import Path

import httpx


CANDIDATE = "XuYi137/secondsight-v31-mobile"
ALLOW = ["Dockerfile", "requirements.txt", "requirements-lock.txt", "server.py", "realtime_service.py",
         "task_service.py", "speech_service.py", "shopping_service.py", "shopping_web.py", "aid_dialogue.py", "aid_dispatcher.py", "aid_reply.py", "travel_rules.py", "local_ocr.py", "data", "web"]


def git(directory, *args, env=None):
    return subprocess.check_output(["git", "-C", str(directory), *args], env=env,
                                   encoding="utf-8").strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True, help="Verified 40-character source SHA")
    parser.add_argument("--runtime-dir", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    repo = Path(__file__).resolve().parents[1]
    runtime = args.runtime_dir.resolve()
    if not re.fullmatch(r"[a-f0-9]{40}", args.source) or git(repo, "rev-parse", "HEAD") != args.source:
        raise SystemExit("Source must equal the verified checkout HEAD")
    if git(repo, "status", "--porcelain") or git(runtime, "status", "--porcelain"):
        raise SystemExit("Source and deployment checkouts must be clean")
    remote = git(runtime, "remote", "get-url", "origin")
    if remote not in {f"https://modelscope.cn/studios/{CANDIDATE}.git",
                      f"https://www.modelscope.cn/studios/{CANDIDATE}.git"}:
        raise SystemExit("Deployment remote is not the isolated candidate")
    token = os.environ.get("MODELSCOPE_API_KEY", "")
    if not token:
        raise SystemExit("Set MODELSCOPE_API_KEY in the process environment")
    base = f"https://modelscope.cn/openapi/v1/studios/{CANDIDATE}"
    with httpx.Client(headers={"Authorization": "Bearer " + token}, timeout=30) as client:
        def api(method, suffix="", body=None):
            response = client.request(method, base + suffix, json=body)
            if not response.is_success:
                raise SystemExit(f"Candidate API {method} {suffix}: HTTP {response.status_code}")
            payload = response.json()
            if payload.get("success", payload.get("Success", True)) is False:
                raise SystemExit(f"Candidate API {method} {suffix} did not succeed")
            return payload.get("data", payload.get("Data"))

        config = api("GET")
        if any(config.get(key) != value for key, value in {
            "id": CANDIDATE, "visibility": "protected", "hardware": "platform/2v-cpu-8g-mem", "sdk_type": "docker"
        }.items()):
            raise SystemExit("Candidate settings differ from the approved protected/free Docker space")
        head = subprocess.run(["git", "-C", str(runtime), "rev-parse", "--verify", "HEAD"],
                              capture_output=True, text=True)
        prior = subprocess.run(["git", "-C", str(runtime), "show", "HEAD:web/release.json"],
                               capture_output=True, text=True)
        release = {"version": git(repo, "show", args.source + ":VERSION"), "source_commit": args.source,
                   "previous_deployment_commit": head.stdout.strip() if head.returncode == 0 and prior.returncode == 0 else None,
                   "candidate": CANDIDATE}
        if not args.apply:
            print(json.dumps({**release, "dry_run": True}))
            return
        api("PATCH", "/settings", {"display_name": "看见 SecondSight"})
        # git archive exports only the allowlisted committed runtime, including new modules.
        with io.BytesIO(subprocess.check_output(["git", "-C", str(repo), "archive", "--format=zip", args.source, "--", *ALLOW])) as archive_file:
            with zipfile.ZipFile(archive_file) as archive:
                for item in archive.infolist():
                    if item.is_dir():
                        continue
                    target = (runtime / item.filename).resolve()
                    if not target.is_relative_to(runtime):
                        raise SystemExit("Invalid archive member")
                    content = archive.read(item)
                    if re.search(rb"(?:sk-|ms-)[A-Za-z0-9]{24,}", content):
                        raise SystemExit("Possible credential in runtime file: " + item.filename)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(content)
        (runtime / "web" / "release.json").write_text(json.dumps(release) + "\n", encoding="utf-8")
        (runtime / "README.md").write_text(
            "# 看见 " + release["version"] + " 候选版\n\n拍照、读文字、实时互动、辅具信息与出行准备。\n"
            "本空间的音视频功能联网处理；真实手机与读屏验收独立记录。\n\n源码：" + args.source + "\n",
            encoding="utf-8")
        secrets = api("GET", "/secrets")
        rows = secrets.get("secrets", secrets.get("items", [])) if isinstance(secrets, dict) else secrets
        keys = {item["key"] for item in rows}
        for name in ("DASHSCOPE_API_KEY", "REALTIME_WORKSPACE_ID", "REALTIME_REGION", "REALTIME_PUBLIC_ORIGIN"):
            value = config["host"] if name == "REALTIME_PUBLIC_ORIGIN" else os.environ.get(name)
            if value:
                api("PUT" if name in keys else "POST", "/secrets", {"key": name, "value": value})
        git(runtime, "add", "--", *ALLOW, "README.md")
        git(runtime, "diff", "--cached", "--check")
        git(runtime, "commit", "-m", "Deploy " + release["version"] + " candidate from " + args.source)
        environment = os.environ.copy()
        environment.update({"GIT_CONFIG_COUNT": "2", "GIT_CONFIG_KEY_0": "http.extraHeader",
                            "GIT_CONFIG_VALUE_0": "Authorization: Basic " + base64.b64encode(("oauth2:" + token).encode()).decode(),
                            "GIT_CONFIG_KEY_1": "http.proxy", "GIT_CONFIG_VALUE_1": "", "GIT_TERMINAL_PROMPT": "0"})
        git(runtime, "push", "origin", "HEAD:refs/heads/master", env=environment)
        deploy = api("POST", "/deploy", {})
        release.update(deployment_commit=git(runtime, "rev-parse", "HEAD"),
                       deployment_status=deploy.get("status") if isinstance(deploy, dict) else None)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(release, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(release, ensure_ascii=False))


if __name__ == "__main__":
    main()
