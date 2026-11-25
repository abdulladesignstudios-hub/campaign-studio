"""Desktop, Start menu and Windows start-up shortcuts."""
import ctypes
import os
import subprocess
import sys

APP_DIR = os.path.dirname(os.path.abspath(__file__))
FROZEN = bool(getattr(sys, "frozen", False))
MAIN = os.path.join(APP_DIR, "main.py")
ICON = os.path.join(APP_DIR, "app-red.ico") if os.path.exists(os.path.join(APP_DIR, "app-red.ico")) else os.path.join(APP_DIR, "app.ico")
NAME = "Campaign Studio"


def pythonw():
    d = os.path.dirname(sys.executable)
    w = os.path.join(d, "pythonw.exe")
    return w if os.path.exists(w) else sys.executable


def launch_target(extra_args=""):
    """(program, arguments, working folder, icon) that start Campaign Studio."""
    if FROZEN:
        exe = sys.executable
        return exe, extra_args, os.path.dirname(exe), exe + ",0"
    return pythonw(), ('"%s" %s' % (MAIN, extra_args)).strip(), APP_DIR, ICON + ",0"


def _folder(csidl):
    buf = ctypes.create_unicode_buffer(260)
    ctypes.windll.shell32.SHGetFolderPathW(None, csidl, None, 0, buf)
    return buf.value


def desktop_dir():
    return _folder(0x10)


def startup_dir():
    return _folder(0x07)


def programs_dir():
    return _folder(0x02)


def _ps_quote(s):
    return "'" + s.replace("'", "''") + "'"


def create_lnk(lnk_path, extra_args=""):
    target, args, workdir, icon = launch_target(extra_args)
    script = ("$s=(New-Object -ComObject WScript.Shell).CreateShortcut(%s);$s.TargetPath=%s;$s.Arguments=%s;"
              "$s.WorkingDirectory=%s;$s.IconLocation=%s;$s.Description='Email campaigns on your own computer';$s.Save()"
              % (_ps_quote(lnk_path), _ps_quote(target), _ps_quote(args), _ps_quote(workdir), _ps_quote(icon)))
    subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
                   check=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), capture_output=True)


def desktop_shortcut_path():
    return os.path.join(desktop_dir(), NAME + ".lnk")


def start_menu_path():
    return os.path.join(programs_dir(), NAME + ".lnk")


def startup_shortcut_path():
    return os.path.join(startup_dir(), NAME + " (background).lnk")


def create_desktop_shortcut():
    create_lnk(desktop_shortcut_path())
    return desktop_shortcut_path()


def create_start_menu_shortcut():
    create_lnk(start_menu_path())
    return start_menu_path()


def startup_enabled():
    return os.path.exists(startup_shortcut_path())


def set_startup(enabled):
    path = startup_shortcut_path()
    if enabled:
        create_lnk(path, "--background")
    elif os.path.exists(path):
        os.remove(path)
    return startup_enabled()


def remove_all():
    for p in (desktop_shortcut_path(), start_menu_path(), startup_shortcut_path()):
        try:
            if os.path.exists(p):
                os.remove(p)
        except OSError:
            pass
