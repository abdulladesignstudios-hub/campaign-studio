"""Campaign Studio installer. Built into CampaignStudio-Setup.exe by installer/build.py.

Installs for the current Windows user only (no admin rights needed):
  program  -> %LOCALAPPDATA%\\Programs\\Campaign Studio
  data     -> %LOCALAPPDATA%\\Campaign Studio\\Data   (created by the app, kept on upgrades)
"""
import ctypes
import os
import shutil
import subprocess
import sys
import threading
import time
import tkinter as tk
import zipfile
from tkinter import ttk

HERE = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "app"))
try:
    import version
except ImportError:  # pragma: no cover
    class version:  # noqa: N801
        APP_NAME, VERSION, PUBLISHER, EXE_NAME = "Campaign Studio", "1.0.0", "Campaign Studio", "CampaignStudio.exe"

APP = version.APP_NAME
INSTALL_DIR = os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "Programs", APP)
EXE = os.path.join(INSTALL_DIR, version.EXE_NAME)
PAYLOAD = os.path.join(HERE, "payload.zip")
LOGO = os.path.join(HERE, "icon.png")
UNINSTALL_KEY = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\CampaignStudio"
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

INK, MUTED, BG, LINE = "#14161f", "#6b7085", "#ffffff", "#e6e8f0"
C1, C2, C3 = (79, 70, 229), (124, 58, 237), (37, 99, 235)


def folder(csidl):
    buf = ctypes.create_unicode_buffer(260)
    ctypes.windll.shell32.SHGetFolderPathW(None, csidl, None, 0, buf)
    return buf.value


def make_lnk(path, args=""):
    q = lambda s: "'" + s.replace("'", "''") + "'"  # noqa: E731
    script = ("$s=(New-Object -ComObject WScript.Shell).CreateShortcut(%s);$s.TargetPath=%s;$s.Arguments=%s;"
              "$s.WorkingDirectory=%s;$s.IconLocation=%s;$s.Description='Email campaigns on your own computer';$s.Save()"
              % (q(path), q(EXE), q(args), q(INSTALL_DIR), q(EXE + ",0")))
    subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
                   creationflags=NO_WINDOW, capture_output=True)


def register_uninstaller(size_kb):
    import winreg
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, UNINSTALL_KEY) as k:
        for name, val in (("DisplayName", APP), ("DisplayVersion", version.VERSION), ("Publisher", version.PUBLISHER),
                          ("DisplayIcon", EXE + ",0"), ("InstallLocation", INSTALL_DIR),
                          ("UninstallString", '"%s" --uninstall' % EXE)):
            winreg.SetValueEx(k, name, 0, winreg.REG_SZ, val)
        for name, val in (("NoModify", 1), ("NoRepair", 1), ("EstimatedSize", int(size_kb))):
            winreg.SetValueEx(k, name, 0, winreg.REG_DWORD, val)


def stop_running_copy():
    subprocess.run(["taskkill", "/F", "/IM", version.EXE_NAME], capture_output=True, creationflags=NO_WINDOW)
    time.sleep(0.8)


def blend(a, b, t):
    return "#%02x%02x%02x" % tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


class Setup(tk.Tk):
    W, H = 600, 430

    def __init__(self):
        super().__init__()
        try:
            ctypes.windll.shcore.SetProcessDpiAwareness(1)
        except Exception:  # noqa: BLE001
            pass
        self.title("%s Setup" % APP)
        self.configure(bg=BG)
        self.resizable(False, False)
        x = (self.winfo_screenwidth() - self.W) // 2
        y = (self.winfo_screenheight() - self.H) // 3
        self.geometry("%dx%d+%d+%d" % (self.W, self.H, x, y))
        try:
            self.logo = tk.PhotoImage(file=LOGO)
            factor = max(1, self.logo.width() // 64)
            self.logo_small = self.logo.subsample(factor, factor)
            self.iconphoto(True, self.logo)
        except tk.TclError:
            self.logo = self.logo_small = None
        style = ttk.Style(self)
        style.theme_use("clam")
        style.configure("CS.Horizontal.TProgressbar", troughcolor="#eef0f7", background="#5b5bf0", bordercolor="#eef0f7",
                        lightcolor="#5b5bf0", darkcolor="#5b5bf0", thickness=8)
        self.header = tk.Canvas(self, width=self.W, height=150, highlightthickness=0, bd=0)
        self.header.pack(fill="x")
        self.body = tk.Frame(self, bg=BG)
        self.body.pack(fill="both", expand=True, padx=34, pady=(22, 0))
        self.foot = tk.Frame(self, bg=BG)
        self.foot.pack(fill="x", padx=34, pady=22)
        self.phase = 0.0
        self.draw_header()
        self.animate()
        self.page_welcome()

    # ---------------------------------------------------------------- visuals
    def draw_header(self):
        c = self.header
        c.delete("all")
        steps = 60
        for i in range(steps):
            t = i / (steps - 1)
            shift = (t + self.phase) % 1.0
            col = blend(C1, C2, shift * 2) if shift < 0.5 else blend(C2, C3, (shift - 0.5) * 2)
            x0 = int(self.W * i / steps)
            c.create_rectangle(x0, 0, int(self.W * (i + 1) / steps) + 1, 150, fill=col, width=0)
        for r, alpha_col, cx, cy in ((120, "#8f88ff", 520, 10), (90, "#6aa2ff", 80, 150)):
            c.create_oval(cx - r, cy - r, cx + r, cy + r, outline=alpha_col, width=1)
        if self.logo_small:
            c.create_image(54, 75, image=self.logo_small)
        c.create_text(98, 62, text=APP, anchor="w", fill="white", font=("Segoe UI Semibold", 20))
        c.create_text(99, 94, text="Email outreach that runs on your own computer  ·  v" + version.VERSION, anchor="w",
                      fill="#e4e4ff", font=("Segoe UI", 10))

    def animate(self):
        self.phase = (self.phase + 0.004) % 1.0
        self.draw_header()
        self.after(60, self.animate)

    def clear(self):
        for w in list(self.body.winfo_children()) + list(self.foot.winfo_children()):
            w.destroy()

    def text(self, parent, txt, size=10, color=INK, bold=False, **kw):
        return tk.Label(parent, text=txt, bg=BG, fg=color, justify="left", anchor="w",
                        font=("Segoe UI Semibold" if bold else "Segoe UI", size), **kw)

    def button(self, parent, txt, cmd, primary=False):
        b = tk.Button(parent, text=txt, command=cmd, relief="flat", bd=0, cursor="hand2", padx=22, pady=8,
                      font=("Segoe UI Semibold", 10),
                      bg="#4f46e5" if primary else "#eef0f7", fg="white" if primary else INK,
                      activebackground="#4338ca" if primary else "#e2e5f0",
                      activeforeground="white" if primary else INK)
        return b

    def check(self, parent, txt, var, sub=""):
        row = tk.Frame(parent, bg=BG)
        cb = tk.Checkbutton(row, variable=var, bg=BG, activebackground=BG, cursor="hand2", bd=0, highlightthickness=0)
        cb.pack(side="left", anchor="n", pady=(1, 0))
        box = tk.Frame(row, bg=BG)
        box.pack(side="left", fill="x")
        lbl = self.text(box, txt, 10, bold=True)
        lbl.pack(anchor="w")
        lbl.bind("<Button-1>", lambda e: var.set(not var.get()))
        if sub:
            self.text(box, sub, 9, MUTED).pack(anchor="w")
        return row

    # ---------------------------------------------------------------- pages
    def page_welcome(self):
        self.clear()
        upgrade = os.path.exists(EXE)
        self.text(self.body, "Ready to update" if upgrade else "Ready to install", 14, bold=True).pack(anchor="w")
        self.text(self.body, ("Your leads, campaigns and settings are kept." if upgrade else
                              "No admin rights needed. Installs just for you, in about 10 seconds."),
                  10, MUTED).pack(anchor="w", pady=(2, 16))
        self.v_desktop = tk.BooleanVar(value=True)
        self.v_startup = tk.BooleanVar(value=False)
        self.check(self.body, "Create a desktop shortcut", self.v_desktop).pack(anchor="w", pady=4)
        self.check(self.body, "Start with Windows", self.v_startup,
                   "Runs quietly in the background so campaigns keep sending after a restart.").pack(anchor="w", pady=4)
        self.text(self.body, "Install folder:  " + INSTALL_DIR, 8, MUTED).pack(anchor="w", pady=(16, 0))
        self.button(self.foot, "Cancel", self.destroy).pack(side="left")
        self.button(self.foot, "Update" if upgrade else "Install", self.page_installing, primary=True).pack(side="right")

    def page_installing(self):
        self.clear()
        self.text(self.body, "Installing…", 14, bold=True).pack(anchor="w")
        self.status = self.text(self.body, "Preparing", 10, MUTED)
        self.status.pack(anchor="w", pady=(2, 20))
        self.bar = ttk.Progressbar(self.body, style="CS.Horizontal.TProgressbar", mode="determinate", maximum=100)
        self.bar.pack(fill="x")
        self.error = None
        threading.Thread(target=self.install, daemon=True).start()
        self.poll()

    def set_progress(self, pct, msg):
        self.progress = (pct, msg)

    def poll(self):
        pct, msg = getattr(self, "progress", (0, "Preparing"))
        self.bar["value"] = pct
        self.status.config(text=msg)
        if self.error:
            self.page_error(self.error)
        elif pct >= 100:
            self.after(350, self.page_done)
        else:
            self.after(50, self.poll)

    def install(self):
        try:
            self.set_progress(3, "Closing Campaign Studio if it's running")
            stop_running_copy()
            self.set_progress(8, "Removing the old version")
            if os.path.isdir(INSTALL_DIR):
                for name in os.listdir(INSTALL_DIR):
                    p = os.path.join(INSTALL_DIR, name)
                    try:
                        shutil.rmtree(p) if os.path.isdir(p) else os.remove(p)
                    except OSError:
                        pass
            os.makedirs(INSTALL_DIR, exist_ok=True)
            with zipfile.ZipFile(PAYLOAD) as z:
                items = z.infolist()
                total = sum(i.file_size for i in items) or 1
                done = 0
                for i, info in enumerate(items):
                    z.extract(info, INSTALL_DIR)
                    done += info.file_size
                    if i % 10 == 0:
                        self.set_progress(10 + int(78 * done / total), "Copying files  (%d of %d)" % (i + 1, len(items)))
            self.set_progress(90, "Creating shortcuts")
            make_lnk(os.path.join(folder(0x02), APP + ".lnk"))
            desk = os.path.join(folder(0x10), APP + ".lnk")
            if self.v_desktop.get():
                make_lnk(desk)
            startup = os.path.join(folder(0x07), APP + " (background).lnk")
            if self.v_startup.get():
                make_lnk(startup, "--background")
            elif os.path.exists(startup):
                os.remove(startup)
            self.set_progress(96, "Registering with Windows")
            register_uninstaller(total // 1024)
            self.set_progress(100, "Done")
        except Exception as e:  # noqa: BLE001
            self.error = str(e)

    def page_done(self):
        self.clear()
        self.text(self.body, "All set!", 16, bold=True).pack(anchor="w")
        self.text(self.body, "%s is installed. You'll find it in the Start menu%s." % (
            APP, " and on your desktop" if self.v_desktop.get() else ""), 10, MUTED).pack(anchor="w", pady=(2, 16))
        self.text(self.body, "First time? The Home screen walks you through 4 short steps:\n"
                             "connect Gmail, import leads, write your emails, launch.", 10).pack(anchor="w")
        self.v_launch = tk.BooleanVar(value=True)
        self.check(self.body, "Open %s now" % APP, self.v_launch).pack(anchor="w", pady=(18, 0))
        self.button(self.foot, "Finish", self.finish, primary=True).pack(side="right")

    def page_error(self, msg):
        self.clear()
        self.text(self.body, "Something went wrong", 14, bold=True).pack(anchor="w")
        self.text(self.body, msg, 10, "#c62828", wraplength=520).pack(anchor="w", pady=(6, 0))
        self.text(self.body, "Close any open Campaign Studio windows and try again.", 10, MUTED).pack(anchor="w", pady=10)
        self.button(self.foot, "Try again", self.page_installing, primary=True).pack(side="right")
        self.button(self.foot, "Close", self.destroy).pack(side="left")

    def finish(self):
        if self.v_launch.get() and os.path.exists(EXE):
            subprocess.Popen([EXE], cwd=INSTALL_DIR, close_fds=True)
        self.destroy()


if __name__ == "__main__":
    Setup().mainloop()
