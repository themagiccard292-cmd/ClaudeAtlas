#!/usr/bin/env python3
"""A stand-in for the OpenAI `codex` CLI used by the test-suite (follows the documented non-interactive interface).

  FAKE_CODEX_AUTH_TEXT / FAKE_CODEX_AUTH_RC   what `codex login status` prints / exit code
  FAKE_CODEX_SCRIPT   JSON list of steps: {"say": str} | {"tool": name, "args": {...}} | {"sleep": s} | {"shell": cmd} | {"fail": msg}
  FAKE_CODEX_LOG      file to append one JSON record per `exec` invocation
"""
import json
import os
import sys
import time
import urllib.request

EXEC_HELP = """Usage: codex exec [OPTIONS] [PROMPT] [COMMAND]
      --json
      --skip-git-repo-check
      --ignore-user-config
      --ignore-rules
  -s, --sandbox <MODE>
      --color <COLOR>
  -C, --cd <DIR>
  -c, --config <key=value>
  -m, --model <MODEL>
      --ephemeral
"""
FEATURES = "shell_tool stable true\nview_image stable true\nweb_search stable true\nmulti_agent experimental false\nmemories experimental false\nhooks experimental false\napps stable true\n"


def log(rec):
    p = os.environ.get("FAKE_CODEX_LOG")
    if p:
        with open(p, "a", encoding="utf-8") as f:
            f.write(json.dumps(rec) + "\n")


def emit(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def rpc(url, token, method, params=None, id_=1):
    body = {"jsonrpc": "2.0", "method": method, "params": params or {}}
    if id_ is not None:
        body["id"] = id_
    req = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json", "Accept": "application/json, text/event-stream", "Authorization": f"Bearer {token}"})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = r.read()
        return json.loads(data) if data else None


def overrides(argv):
    out = {}
    for i, a in enumerate(argv):
        if a == "-c" and i + 1 < len(argv):
            k, _, v = argv[i + 1].partition("=")
            out[k] = json.loads(v) if v[:1] in '"[{' or v in ("true", "false") or v.replace(".", "").isdigit() else v
    return out


def main(argv):
    if argv[:1] == ["--version"]:
        print("codex-cli 9.9.9")
        return 0
    if argv[:2] == ["exec", "--help"]:
        print(EXEC_HELP)
        return 0
    if argv[:2] == ["features", "list"]:
        print(FEATURES)
        return 0
    if argv[:2] == ["login", "status"]:
        text = os.environ.get("FAKE_CODEX_AUTH_TEXT", "Logged in using ChatGPT")
        rc = int(os.environ.get("FAKE_CODEX_AUTH_RC", "0"))
        print(text) if rc == 0 else sys.stderr.write(text + "\n")
        return rc
    if argv[:1] == ["login"]:
        print("Starting local login server on http://localhost:1455.")
        print("If your browser did not open, navigate to this URL to authenticate: https://auth.openai.com/oauth/authorize?client_id=fake")
        sys.stdout.flush()
        time.sleep(0.4)
        return 0
    if argv[:1] == ["logout"]:
        return 0
    if argv[:1] != ["exec"]:
        sys.stderr.write("unknown command\n")
        return 2

    prompt = sys.stdin.read() if argv[-1] == "-" else argv[-1]
    ov = overrides(argv)
    resume = argv[argv.index("resume") + 1] if "resume" in argv else None
    token = os.environ.get("DZA_OSAGENT_MCP_TOKEN", "")
    url = ov.get("mcp_servers.osagent.url", "")
    log({"argv": argv, "prompt": prompt, "resume": resume, "overrides": ov, "has_openai_key": any(k in os.environ for k in ("OPENAI_API_KEY", "CODEX_API_KEY")), "token_env_set": bool(token), "token_in_argv": bool(token) and any(token in a for a in argv), "cwd": os.getcwd()})
    thread = resume or "thr-" + str(int(time.time() * 1000))
    if os.environ.get("FAKE_CODEX_RESUME_FAILS") and resume:
        sys.stderr.write("Error: no saved session with that id\n")
        return 1
    emit({"type": "thread.started", "thread_id": thread})
    emit({"type": "turn.started"})
    tools = []
    try:
        rpc(url, token, "initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "fake-codex", "version": "0"}})
        rpc(url, token, "notifications/initialized", id_=None)
        tools = rpc(url, token, "tools/list", id_=2)["result"]["tools"]
    except Exception as e:  # noqa: BLE001
        sys.stderr.write(f"MCP client for `osagent` failed to start: {e}\n")  # required = true -> exec exits with an error
        return 1
    n = 0
    for step in json.loads(os.environ.get("FAKE_CODEX_SCRIPT") or "[]"):
        if (step.get("when") == "fresh" and resume) or (step.get("when") == "resumed" and not resume):
            continue
        if "say" in step:
            n += 1
            emit({"type": "item.completed", "item": {"id": f"item_{n}", "type": "agent_message", "text": step["say"]}})
        elif "sleep" in step:
            time.sleep(step["sleep"])
        elif "shell" in step:
            n += 1
            emit({"type": "item.started", "item": {"id": f"item_{n}", "type": "command_execution", "command": step["shell"], "status": "in_progress"}})
            time.sleep(0.2)
        elif "fail" in step:
            emit({"type": "turn.failed", "error": {"message": step["fail"]}})
            return 1
        elif "tool" in step:
            n += 1
            name = step["tool"]
            emit({"type": "item.started", "item": {"id": f"item_{n}", "type": "mcp_tool_call", "server": "osagent", "tool": name, "arguments": step.get("args", {}), "status": "in_progress"}})
            res = rpc(url, token, "tools/call", {"name": name, "arguments": step.get("args", {})}, id_=100 + n)["result"]
            emit({"type": "item.completed", "item": {"id": f"item_{n}", "type": "mcp_tool_call", "server": "osagent", "tool": name, "status": "failed" if res.get("isError") else "completed"}})
            (os.environ.get("FAKE_CODEX_TOOLLOG") and open(os.environ["FAKE_CODEX_TOOLLOG"], "a").write(json.dumps({"tool": name, "text": res["content"][0]["text"], "images": sum(1 for c in res["content"] if c["type"] == "image")}) + "\n"))
    emit({"type": "turn.completed", "usage": json.loads(os.environ.get("FAKE_CODEX_USAGE") or '{"input_tokens": 10, "cached_input_tokens": 0, "output_tokens": 5, "reasoning_output_tokens": 0}')})
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
