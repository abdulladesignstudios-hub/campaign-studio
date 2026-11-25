"""Builds the Windows installer:  release\\CampaignStudio-Setup-<version>.exe

Run:  python installeruild.py          (or double-click "Build Installer.bat")
Needs PyInstaller on the build computer only:  python -m pip install pyinstaller
People who install it don't need Python: everything is bundled into the setup file.
"""
import os
import shutil
import subprocess
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # the project folder (this file is in installer\)
APP = os.path.join(ROOT, "app")
BUILD = os.path.join(ROOT, "build")
RELEASE = os.path.join(ROOT, "release")
sys.path.insert(0, APP)
import version  # noqa: E402


def version_file(path, name, desc, filename):
    nums = [int(x) for x in version.VERSION.split(".")] + [0]
    tup = tuple((nums + [0, 0, 0, 0])[:4])
    with open(path, "w", encoding="utf-8") as f:
        f.write("""VSVersionInfo(
  ffi=FixedFileInfo(filevers=%(t)r, prodvers=%(t)r, mask=0x3f, flags=0x0, OS=0x40004, fileType=0x1, subtype=0x0, date=(0, 0)),
  kids=[
    StringFileInfo([StringTable('040904B0', [
      StringStruct('CompanyName', %(pub)r),
      StringStruct('FileDescription', %(desc)r),
      StringStruct('FileVersion', %(v)r),
      StringStruct('InternalName', %(name)r),
      StringStruct('OriginalFilename', %(file)r),
      StringStruct('ProductName', %(app)r),
      StringStruct('ProductVersion', %(v)r)])]),
    VarFileInfo([VarStruct('Translation', [1033, 1200])])
  ]
)
""" % {"t": tup, "pub": version.PUBLISHER, "desc": desc, "v": version.VERSION, "name": name, "file": filename,
       "app": version.APP_NAME})


def pyinstaller(*args):
    cmd = [sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--log-level", "WARN",
           "--workpath", os.path.join(BUILD, "work"), "--specpath", BUILD] + list(args)
    print(">", " ".join(cmd[3:]))
    subprocess.run(cmd, check=True, cwd=ROOT)


def main():
    try:
        import PyInstaller  # noqa: F401
    except ImportError:
        sys.exit("PyInstaller is missing. Run:  python -m pip install pyinstaller")
    import icon
    icon.ensure()
    ico = os.path.join(APP, "app.ico")
    png = os.path.join(APP, "web", "icon.png")
    shutil.rmtree(BUILD, ignore_errors=True)
    os.makedirs(BUILD)
    os.makedirs(RELEASE, exist_ok=True)

    print("1/3  Building the app")
    vf = os.path.join(BUILD, "app_version.txt")
    version_file(vf, "CampaignStudio", version.APP_NAME, version.EXE_NAME)
    dist = os.path.join(BUILD, "dist")
    pyinstaller("--windowed", "--name", "CampaignStudio", "--icon", ico, "--version-file", vf,
                "--paths", APP, "--distpath", dist,
                "--add-data", "%s;web" % os.path.join(APP, "web"),
                "--add-data", "%s;extension" % os.path.join(ROOT, "extension"),
                "--add-data", "%s;." % ico,
                "--hidden-import", "tkinter", "--hidden-import", "tkinter.messagebox",
                "--exclude-module", "PyInstaller",
                os.path.join(APP, "main.py"))
    app_dir = os.path.join(dist, "CampaignStudio")

    print("2/3  Packing")
    payload = os.path.join(BUILD, "payload.zip")
    with zipfile.ZipFile(payload, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for base, _, files in os.walk(app_dir):
            for fn in files:
                full = os.path.join(base, fn)
                z.write(full, os.path.relpath(full, app_dir))

    print("3/3  Building the installer")
    setup_name = "CampaignStudio-Setup-%s" % version.VERSION
    vf2 = os.path.join(BUILD, "setup_version.txt")
    version_file(vf2, setup_name, version.APP_NAME + " Setup", setup_name + ".exe")
    pyinstaller("--onefile", "--windowed", "--name", setup_name, "--icon", ico, "--version-file", vf2,
                "--paths", APP, "--distpath", RELEASE,
                "--add-data", "%s;." % payload, "--add-data", "%s;." % png,
                os.path.join(ROOT, "installer", "setup_app.py"))
    out = os.path.join(RELEASE, setup_name + ".exe")
    # the browser extension as a zip too, for anyone who wants it separately
    ext_zip = os.path.join(RELEASE, "Campaign Studio Maps Extension.zip")
    with zipfile.ZipFile(ext_zip, "w", zipfile.ZIP_DEFLATED) as z:
        src = os.path.join(ROOT, "extension")
        for base, _, files in os.walk(src):
            for fn in files:
                full = os.path.join(base, fn)
                z.write(full, os.path.join("Campaign Studio Maps Extension", os.path.relpath(full, src)))
    print("Extension zip: %s" % ext_zip)
    print("\nDone: %s (%.1f MB)" % (out, os.path.getsize(out) / 1e6))


if __name__ == "__main__":
    main()
