"""Encrypts saved email passwords with Windows DPAPI (only your Windows user can decrypt them)."""
import base64
import sys

if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes

    class _BLOB(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

    _crypt32 = ctypes.windll.crypt32
    _kernel32 = ctypes.windll.kernel32
    _crypt32.CryptProtectData.argtypes = [ctypes.POINTER(_BLOB), wintypes.LPCWSTR, ctypes.POINTER(_BLOB),
                                          ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(_BLOB)]
    _crypt32.CryptProtectData.restype = wintypes.BOOL
    _crypt32.CryptUnprotectData.argtypes = [ctypes.POINTER(_BLOB), ctypes.c_void_p, ctypes.POINTER(_BLOB),
                                            ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(_BLOB)]
    _crypt32.CryptUnprotectData.restype = wintypes.BOOL
    _kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    _kernel32.LocalFree.restype = ctypes.c_void_p

    def _run(func, data, *extra):
        buf = ctypes.create_string_buffer(data, len(data))
        blob_in = _BLOB(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
        blob_out = _BLOB()
        if not func(ctypes.byref(blob_in), *extra, None, None, None, 0x01, ctypes.byref(blob_out)):
            raise OSError("Windows could not encrypt/decrypt the saved password")
        try:
            return ctypes.string_at(blob_out.pbData, blob_out.cbData)
        finally:
            _kernel32.LocalFree(ctypes.cast(blob_out.pbData, ctypes.c_void_p))


def encrypt(text):
    data = (text or "").encode("utf-8")
    if sys.platform == "win32":
        return "dpapi:" + base64.b64encode(_run(_crypt32.CryptProtectData, data, None)).decode()
    return "plain:" + base64.b64encode(data).decode()


def decrypt(token):
    if not token:
        return ""
    kind, _, payload = token.partition(":")
    raw = base64.b64decode(payload)
    if kind == "dpapi":
        return _run(_crypt32.CryptUnprotectData, raw, None).decode("utf-8")
    return raw.decode("utf-8")
