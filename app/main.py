"""Campaign Studio launcher. Double-click the desktop shortcut (or run: python app/main.py)."""
import json
import logging
import os
import socket
import subprocess
import sys
import threading
import urllib.request
import webbrowser

APP_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, APP_DIR)
for _arg in sys.argv[1:]:
    if _arg.startswith("--data-dir="):
        os.environ["CS_DATA_DIR"] = _arg.split("=", 1)[1]

import db  # noqa: E402

PORT_FILE = os.path.join(db.DATA_DIR, "port.txt")
LOG_FILE = os.path.join(db.DATA_DIR, "app.log")
DEFAULT_PORT = 8765


def ping(port):
    try:
        with urllib.request.urlopen("http://127.0.0.1:%d/api/ping" % port, timeout=1.5) as r:
            info = json.loads(r.read().decode())
        # only reuse a running copy that uses the same data folder (an older or test copy may be on this port)
        mine = os.path.normcase(os.path.abspath(db.DATA_DIR))
        return info.get("app") == "campaign-studio" and info.get("data") == mine
    except Exception:  # noqa: BLE001
        return False


def saved_port():
    try:
        with open(PORT_FILE) as f:
            return int(f.read().strip())
    except (OSError, ValueError):
        return DEFAULT_PORT


_LOCK = None


def take_lock(wait=10.0):
    """Only one Campaign Studio may send from this data folder, or every email would go out twice (e.g. a quick
    double-click, or the start-with-Windows copy and your click at the same moment). A copy that is restarting
    may still be closing, so wait a little."""
    import time as _t
    try:
        import msvcrt
    except ImportError:  # not Windows
        return True
    f = open(os.path.join(db.DATA_DIR, "running.lock"), "a+")
    end = _t.time() + wait
    while True:
        try:
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
            return f
        except OSError:
            if _t.time() >= end:
                f.close()
                return None
            _t.sleep(0.25)


def free_port(start):
    for port in range(start, start + 50):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            s.bind(("127.0.0.1", port))
            return port
        except OSError:
            continue
        finally:
            s.close()
    raise RuntimeError("No free port found")


def open_window(url):
    candidates = [
        os.path.join(os.environ.get("ProgramFiles(x86)", ""), "Microsoft", "Edge", "Application", "msedge.exe"),
        os.path.join(os.environ.get("ProgramFiles", ""), "Microsoft", "Edge", "Application", "msedge.exe"),
        os.path.join(os.environ.get("ProgramFiles", ""), "Google", "Chrome", "Application", "chrome.exe"),
        os.path.join(os.environ.get("ProgramFiles(x86)", ""), "Google", "Chrome", "Application", "chrome.exe"),
        os.path.join(os.environ.get("LOCALAPPDATA", ""), "Google", "Chrome", "Application", "chrome.exe"),
    ]
    for exe in candidates:
        if exe and os.path.exists(exe):
            try:
                subprocess.Popen([exe, "--app=" + url, "--window-size=1360,900"],
                                 creationflags=getattr(subprocess, "DETACHED_PROCESS", 0))
                return
            except OSError:
                continue
    webbrowser.open(url)


def main():
    if "--uninstall" in sys.argv:
        import uninstall
        uninstall.run()
        return
    os.makedirs(db.DATA_DIR, exist_ok=True)
    if sys.stderr is None or sys.stdout is None:  # started with pythonw or the .exe (no console)
        sys.stdout = sys.stderr = open(LOG_FILE, "a", encoding="utf-8", buffering=1)
    logging.basicConfig(filename=LOG_FILE, level=logging.INFO,
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    background = "--background" in sys.argv

    import icon
    import shortcuts
    if "--install" in sys.argv:
        icon.ensure()
        print("Desktop shortcut created:", shortcuts.create_desktop_shortcut())
        return

    port = saved_port()
    for arg in sys.argv[1:]:
        if arg.startswith("--port="):
            port = int(arg.split("=", 1)[1])
    if ping(port):
        if not background:
            open_window("http://127.0.0.1:%d/" % port)
        return

    global _LOCK
    _LOCK = take_lock()
    if not _LOCK:  # another copy is already running: show it instead of starting a second sender
        logging.info("another copy is running; opening it")
        for _ in range(20):
            if ping(saved_port()):
                break
            threading.Event().wait(0.5)
        if not background:
            open_window("http://127.0.0.1:%d/" % saved_port())
        return

    import engine
    import server
    db.init()
    try:
        icon.ensure()
    except Exception:  # noqa: BLE001
        logging.exception("icon generation failed")
    port = free_port(port if port else DEFAULT_PORT)
    with open(PORT_FILE, "w") as f:
        f.write(str(port))
    srv = server.make_server(port)
    engine.start()
    logging.info("Campaign Studio running on http://127.0.0.1:%d", port)
    print("Campaign Studio is running at http://127.0.0.1:%d  (close this window to stop)" % port)
    if not background and "--no-window" not in sys.argv:
        threading.Timer(0.5, open_window, ["http://127.0.0.1:%d/" % port]).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
