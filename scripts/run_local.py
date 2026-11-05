"""Start the loopback-only server from a vertical DashScope workspace CSV."""
import argparse
import csv
import io
import os
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit


def parse_config_csv(text):
    fields = {}
    try:
        for row in csv.reader(io.StringIO(text.lstrip("\ufeff")), strict=True):
            if not row or not any(value.strip() for value in row):
                continue
            if len(row) != 2 or not row[0].strip():
                raise ValueError("Config CSV must contain two-column key/value rows.")
            name, value = (item.strip() for item in row)
            if name in fields:
                raise ValueError("Config CSV contains duplicate fields.")
            fields[name] = value
    except csv.Error:
        raise ValueError("Config CSV format is invalid.") from None
    required = ("apiKey", "apiHost", "openAiCompatible", "dashScope", "workspaceId")
    if any(not fields.get(name) for name in required):
        raise ValueError("Config CSV is missing required workspace fields.")

    hosts = []
    for name, path in (("apiHost", ""), ("openAiCompatible", "/compatible-mode/v1"), ("dashScope", "/api/v1")):
        value = fields[name]
        if name == "apiHost" and "://" not in value:
            value = "https://" + value
        try:
            url = urlsplit(value)
            valid = (url.scheme == "https" and url.hostname and url.port is None
                     and url.username is None and url.password is None and not url.query and not url.fragment
                     and url.path.rstrip("/") == path)
        except ValueError:
            valid = False
        if not valid:
            raise ValueError("Config CSV contains an invalid workspace endpoint.")
        hosts.append(url.hostname)
    match = re.fullmatch(r"([a-z0-9-]+)\.(cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com", hosts[0])
    if not match or len(set(hosts)) != 1 or match[1] != fields["workspaceId"]:
        raise ValueError("Config CSV endpoint, region and workspace do not match.")
    return dict(DASHSCOPE_API_KEY=fields["apiKey"], DASHSCOPE_WORKSPACE=match[1], DASHSCOPE_REGION=match[2],
                REALTIME_WORKSPACE_ID=match[1], REALTIME_REGION=match[2], HOSTED_PREVIEW="0", UPSTREAM_PROVIDER="dashscope")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config-csv", required=True, type=Path)
    parser.add_argument("--port", type=int, default=7893)
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("Port must be between 1 and 65535.")
    try:
        config = parse_config_csv(args.config_csv.read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeError):
        parser.error("Cannot read the configuration CSV as UTF-8.")
    except ValueError as error:
        parser.error(str(error))
    return subprocess.run([sys.executable, "-m", "uvicorn", "server:app", "--host", "127.0.0.1",
                           "--port", str(args.port)], cwd=Path(__file__).resolve().parents[1],
                          env={**os.environ, **config}, check=False).returncode


if __name__ == "__main__":
    raise SystemExit(main())
