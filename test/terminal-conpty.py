"""Bridge test-runner pipes to a Windows pseudoconsole (Windows 10 1809+)."""

import ctypes
from ctypes import wintypes
import msvcrt
import os
import subprocess
import sys
import threading


kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
HANDLE = wintypes.HANDLE
HPCON = HANDLE
SIZE_T = ctypes.c_size_t


class COORD(ctypes.Structure):
    _fields_ = [("X", ctypes.c_short), ("Y", ctypes.c_short)]


class STARTUPINFOW(ctypes.Structure):
    _fields_ = [
        ("cb", wintypes.DWORD), ("lpReserved", wintypes.LPWSTR),
        ("lpDesktop", wintypes.LPWSTR), ("lpTitle", wintypes.LPWSTR),
        ("dwX", wintypes.DWORD), ("dwY", wintypes.DWORD),
        ("dwXSize", wintypes.DWORD), ("dwYSize", wintypes.DWORD),
        ("dwXCountChars", wintypes.DWORD), ("dwYCountChars", wintypes.DWORD),
        ("dwFillAttribute", wintypes.DWORD), ("dwFlags", wintypes.DWORD),
        ("wShowWindow", wintypes.WORD), ("cbReserved2", wintypes.WORD),
        ("lpReserved2", ctypes.POINTER(ctypes.c_byte)),
        ("hStdInput", HANDLE), ("hStdOutput", HANDLE), ("hStdError", HANDLE),
    ]


class STARTUPINFOEXW(ctypes.Structure):
    _fields_ = [("StartupInfo", STARTUPINFOW), ("lpAttributeList", ctypes.c_void_p)]


class PROCESS_INFORMATION(ctypes.Structure):
    _fields_ = [("hProcess", HANDLE), ("hThread", HANDLE),
                ("dwProcessId", wintypes.DWORD), ("dwThreadId", wintypes.DWORD)]


def api(name, restype, *argtypes):
    function = getattr(kernel32, name)
    function.restype = restype
    function.argtypes = argtypes
    return function


CreatePipe = api("CreatePipe", wintypes.BOOL, ctypes.POINTER(HANDLE), ctypes.POINTER(HANDLE),
                 ctypes.c_void_p, wintypes.DWORD)
CloseHandle = api("CloseHandle", wintypes.BOOL, HANDLE)
CreatePseudoConsole = api("CreatePseudoConsole", ctypes.c_long, COORD, HANDLE, HANDLE,
                          wintypes.DWORD, ctypes.POINTER(HPCON))
ClosePseudoConsole = api("ClosePseudoConsole", None, HPCON)
InitializeProcThreadAttributeList = api("InitializeProcThreadAttributeList", wintypes.BOOL,
                                       ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD,
                                       ctypes.POINTER(SIZE_T))
UpdateProcThreadAttribute = api("UpdateProcThreadAttribute", wintypes.BOOL, ctypes.c_void_p,
                                wintypes.DWORD, SIZE_T, ctypes.c_void_p, SIZE_T,
                                ctypes.c_void_p, ctypes.c_void_p)
DeleteProcThreadAttributeList = api("DeleteProcThreadAttributeList", None, ctypes.c_void_p)
CreateProcessW = api("CreateProcessW", wintypes.BOOL, wintypes.LPCWSTR, wintypes.LPWSTR,
                     ctypes.c_void_p, ctypes.c_void_p, wintypes.BOOL, wintypes.DWORD,
                     ctypes.c_void_p, wintypes.LPCWSTR, ctypes.POINTER(STARTUPINFOEXW),
                     ctypes.POINTER(PROCESS_INFORMATION))
ReadFile = api("ReadFile", wintypes.BOOL, HANDLE, ctypes.c_void_p, wintypes.DWORD,
               ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p)
WriteFile = api("WriteFile", wintypes.BOOL, HANDLE, ctypes.c_void_p, wintypes.DWORD,
                ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p)
WaitForSingleObject = api("WaitForSingleObject", wintypes.DWORD, HANDLE, wintypes.DWORD)
GetExitCodeProcess = api("GetExitCodeProcess", wintypes.BOOL, HANDLE, ctypes.POINTER(wintypes.DWORD))
TerminateProcess = api("TerminateProcess", wintypes.BOOL, HANDLE, wintypes.UINT)


def check(ok):
    if not ok:
        raise ctypes.WinError(ctypes.get_last_error())


def pipe():
    read, write = HANDLE(), HANDLE()
    check(CreatePipe(ctypes.byref(read), ctypes.byref(write), None, 0))
    return read, write


def run(argv):
    if not argv:
        print("usage: terminal-conpty.py command [args ...]", file=sys.stderr)
        return 1

    msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
    msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
    handles = []
    process = PROCESS_INFORMATION()
    console = HPCON()
    attributes = None
    attributes_initialized = False
    reader = None
    input_thread = None
    in_read = in_write = out_read = out_write = None
    exit_code = 1
    stop = threading.Event()
    input_closed = threading.Event()
    output_error = []
    try:
        in_read, in_write = pipe()
        handles.extend((in_read, in_write))
        out_read, out_write = pipe()
        handles.extend((out_read, out_write))
        print("ConPTY: creating pseudoconsole", file=sys.stderr, flush=True)
        result = CreatePseudoConsole(COORD(110, 36), in_read, out_write, 0, ctypes.byref(console))
        if result < 0:
            raise OSError("CreatePseudoConsole failed: 0x%08x" % (result & 0xffffffff))
        print("ConPTY: pseudoconsole created", file=sys.stderr, flush=True)

        def copy_output():
            try:
                buf = ctypes.create_string_buffer(65536)
                count = wintypes.DWORD()
                first_read = True
                while True:
                    if not ReadFile(out_read, buf, len(buf), ctypes.byref(count), None):
                        error = ctypes.get_last_error()
                        if error not in (109, 232):  # broken or closing pipe
                            raise ctypes.WinError(error)
                        break
                    if not count.value:
                        break
                    if first_read:
                        print("ConPTY: received first output", file=sys.stderr, flush=True)
                        first_read = False
                    data = buf.raw[:count.value]
                    offset = 0
                    while offset < len(data):
                        written = os.write(sys.stdout.fileno(), data[offset:])
                        if not written:
                            raise OSError("stdout closed")
                        offset += written
            except (OSError, ValueError) as error:
                output_error.append(error)
                input_closed.set()

        reader = threading.Thread(target=copy_output, daemon=True)
        reader.start()

        size = SIZE_T()
        InitializeProcThreadAttributeList(None, 1, 0, ctypes.byref(size))
        if not size.value:
            raise ctypes.WinError(ctypes.get_last_error())
        attributes = ctypes.create_string_buffer(size.value)
        check(InitializeProcThreadAttributeList(attributes, 1, 0, ctypes.byref(size)))
        attributes_initialized = True
        check(UpdateProcThreadAttribute(attributes, 0, 0x00020016, console,
                                        ctypes.sizeof(HPCON), None, None))
        startup = STARTUPINFOEXW()
        startup.StartupInfo.cb = ctypes.sizeof(startup)
        # With STARTF_USESTDHANDLES and NULL handles, the child uses ConPTY even
        # when the bridge's own standard streams are redirected by the runner.
        # https://github.com/microsoft/terminal/issues/11276
        startup.StartupInfo.dwFlags = 0x00000100
        startup.lpAttributeList = ctypes.cast(attributes, ctypes.c_void_p)
        command = ctypes.create_unicode_buffer(subprocess.list2cmdline(argv))
        check(CreateProcessW(None, command, None, None, False, 0x00080000, None, None,
                             ctypes.byref(startup), ctypes.byref(process)))
        print("ConPTY: client process created", file=sys.stderr, flush=True)
        CloseHandle(process.hThread)
        process.hThread = None
        # Retain the ConPTY-side ends until the client has attached, then release
        # our copies so EOF can propagate. See Creating a Pseudoconsole Session.
        CloseHandle(in_read)
        CloseHandle(out_write)
        handles.remove(in_read)
        handles.remove(out_write)

        def copy_input():
            try:
                while not stop.is_set():
                    data = os.read(sys.stdin.fileno(), 65536)
                    if not data:
                        break
                    offset = 0
                    while offset < len(data) and not stop.is_set():
                        written = wintypes.DWORD()
                        chunk = data[offset:]
                        if not WriteFile(in_write, chunk, len(chunk), ctypes.byref(written), None):
                            return
                        if not written.value:
                            return
                        offset += written.value
            except (OSError, ValueError):
                pass
            finally:
                input_closed.set()

        input_thread = threading.Thread(target=copy_input, daemon=True)
        input_thread.start()
        while True:
            status = WaitForSingleObject(process.hProcess, 100)
            if status == 0:  # WAIT_OBJECT_0
                break
            if status != 0x102:  # WAIT_TIMEOUT
                raise ctypes.WinError(ctypes.get_last_error())
            if input_closed.is_set():
                break
        if status == 0:
            code = wintypes.DWORD()
            check(GetExitCodeProcess(process.hProcess, ctypes.byref(code)))
            exit_code = code.value
    finally:
        stop.set()
        if process.hProcess:
            if WaitForSingleObject(process.hProcess, 0) == 0x102:
                TerminateProcess(process.hProcess, 1)
                WaitForSingleObject(process.hProcess, 2000)
            CloseHandle(process.hProcess)
        if process.hThread:
            CloseHandle(process.hThread)
        if attributes_initialized:
            DeleteProcThreadAttributeList(attributes)
        # On startup failure release any retained ConPTY-side ends before closing it.
        for handle in (in_read, out_write):
            if handle in handles:
                CloseHandle(handle)
                handles.remove(handle)
        if console:
            # Keep reading while ConPTY closes: ClosePseudoConsole can wait for output.
            # A stalled consumer must not make this test bridge hang indefinitely.
            closer = threading.Thread(target=ClosePseudoConsole, args=(console,), daemon=True)
            closer.start()
            closer.join(2)
            if closer.is_alive():
                exit_code = 1
        if reader:
            reader.join(2)
            if reader.is_alive():
                exit_code = 1
        # Do not race a still-blocked worker using a handle. Process exit closes it.
        if not reader or not reader.is_alive():
            if out_read in handles:
                CloseHandle(out_read)
                handles.remove(out_read)
        # The input worker may be blocked in ReadFile/WriteFile; leave its handle
        # to process teardown if it has not exited, avoiding a close/use race.
        for handle in handles:
            if handle is out_read and reader and reader.is_alive():
                continue
            if handle is in_write and input_thread and input_thread.is_alive():
                continue
            CloseHandle(handle)
    return 1 if output_error else exit_code


if __name__ == "__main__":
    sys.exit(run(sys.argv[1:]))
