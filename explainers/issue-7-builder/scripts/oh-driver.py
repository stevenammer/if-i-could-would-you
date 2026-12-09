# Runs INSIDE the locked container (--network none). Starts a loopback relay
# from 127.0.0.1:8787 to the host proxy's Unix socket at /gw/gw.sock, then
# drives the OpenHands SDK agent headless against /spec/spec.md, writing only
# into /workspace/out. Prints one "EVT {json}" line per agent action.
import json
import os
import site
import socket
import sys
import threading

os.environ.setdefault("OPENHANDS_SUPPRESS_BANNER", "1")
os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")

_SITE = "/home/openhands/.local/lib/python3.13/site-packages"
sys.path.insert(0, _SITE)
site.addsitedir(_SITE)

SOCK = "/gw/gw.sock"


def _pump(a, b):
    try:
        while True:
            d = a.recv(65536)
            if not d:
                break
            b.sendall(d)
    except OSError:
        pass
    finally:
        try:
            b.shutdown(socket.SHUT_WR)
        except OSError:
            pass


def _handle(c):
    u = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        u.connect(SOCK)
    except OSError:
        c.close()
        return
    t = threading.Thread(target=_pump, args=(u, c), daemon=True)
    t.start()
    _pump(c, u)
    t.join()
    c.close()
    u.close()


def _relay(srv):
    while True:
        c, _ = srv.accept()
        threading.Thread(target=_handle, args=(c,), daemon=True).start()


srv = socket.socket()
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(("127.0.0.1", 8787))
srv.listen(16)
threading.Thread(target=_relay, args=(srv,), daemon=True).start()

from pydantic import SecretStr  # noqa: E402
from openhands.sdk import LLM, Agent, Conversation, Tool  # noqa: E402
from openhands.sdk.event import ActionEvent  # noqa: E402
from openhands.tools.file_editor import FileEditorTool  # noqa: E402
from openhands.tools.terminal import TerminalTool  # noqa: E402

MAX_ITER = int(os.environ.get("MAX_ITER", "30"))
spec = open("/spec/spec.md", encoding="utf-8").read()

llm = LLM(
    model="gemini/gemini-3.8-flash",
    api_key=SecretStr(os.environ["RUN_TOKEN"]),
    base_url="http://127.0.0.1:8787/v1/publishers/google",
    usage_id="agent",
    num_retries=2,
    max_output_tokens=8192,
)
agent = Agent(llm=llm, tools=[Tool(name=TerminalTool.name), Tool(name=FileEditorTool.name)])

actions = 0


def on_event(ev):
    global actions
    if isinstance(ev, ActionEvent):
        actions += 1
        act = ev.action
        detail = ""
        if act is not None:
            d = act.model_dump() if hasattr(act, "model_dump") else {}
            detail = d.get("path") or d.get("command") or ""
            if isinstance(detail, str):
                detail = detail.splitlines()[0][:120] if detail else ""
        print("EVT " + json.dumps({"n": actions, "tool": ev.tool_name, "detail": str(detail)}), flush=True)


prompt = f"""Build this spec as a small static web app in the current directory (/workspace/out).

Rules:
- Several files: index.html, a CSS file, and at least one JS file (plain scripts, relative paths). index.html is the entry.
- Front end only: HTML, CSS, JS, SVG. No network requests, no external URLs, CDNs or fonts, no alert/confirm/prompt, no eval.
- No npm install (there is no internet). Node is available: write a tiny node check (checks.mjs) that tests the score/reset logic, run it with node, and fix anything that fails. Keep the game logic in a module the check can import without a DOM.
- When the checks pass, stop and finish.

SPEC:
{spec}
"""

conv = Conversation(
    agent=agent,
    workspace="/workspace/out",
    max_iteration_per_run=MAX_ITER,
    callbacks=[on_event],
    visualizer=None,
)
conv.send_message(prompt)
try:
    conv.run()
    state = str(conv.state.execution_status)
except Exception as e:  # report, don't hide
    state = f"error:{type(e).__name__}:{str(e)[:200]}"
print("DONE " + json.dumps({"actions": actions, "state": state}), flush=True)
sys.exit(0)
