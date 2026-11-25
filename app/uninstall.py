"""Removes an installed copy of Campaign Studio (run as: CampaignStudio.exe --uninstall)."""
import os
import shutil
import subprocess
import sys

import db
import shortcuts
import version

UNINSTALL_KEY = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\CampaignStudio"
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def _stop_other_copies():
    exe = os.path.basename(sys.executable)
    subprocess.run(["taskkill", "/F", "/IM", exe, "/FI", "PID ne %d" % os.getpid()],
                   capture_output=True, creationflags=NO_WINDOW)


def _remove_registry():
    try:
        import winreg
        winreg.DeleteKey(winreg.HKEY_CURRENT_USER, UNINSTALL_KEY)
    except OSError:
        pass


def run():
    import tkinter as tk
    from tkinter import messagebox

    root = tk.Tk()
    root.withdraw()
    name = version.APP_NAME
    if not messagebox.askyesno("Uninstall " + name, "Remove %s from this computer?\n\nAny running campaigns will stop."
                               % name, parent=root):
        return
    keep = messagebox.askyesno(
        "Keep your data?",
        "Do you want to keep your leads, campaigns and settings?\n\n"
        "Yes: keep them, so everything is still there if you install again.\n"
        "No: delete them permanently.", parent=root)
    _stop_other_copies()
    shortcuts.remove_all()
    _remove_registry()
    if not keep:
        try:
            db.conn().close()
        except Exception:  # noqa: BLE001
            pass
        shutil.rmtree(os.path.dirname(db.DATA_DIR), ignore_errors=True)
    if getattr(sys, "frozen", False):
        install_dir = os.path.dirname(sys.executable)
        # the program can't delete itself while running, so a short-lived helper does it a moment later
        subprocess.Popen('cmd /c ping 127.0.0.1 -n 4 > nul & rmdir /s /q "%s"' % install_dir,
                         creationflags=NO_WINDOW | getattr(subprocess, "DETACHED_PROCESS", 0), close_fds=True)
    messagebox.showinfo(name, "%s has been removed.%s" % (
        name, "\n\nYour data was kept in:\n" + db.DATA_DIR if keep else ""), parent=root)
    root.destroy()
