"""Bridge pipes from the test runner to a real POSIX controlling terminal."""

import errno
import fcntl
import os
import pty
import select
import signal
import struct
import subprocess
import sys
import termios


def take_terminal():
    os.setsid()
    fcntl.ioctl(0, termios.TIOCSCTTY, 0)


def run_attached(argv):
    # The session leader holds the terminal through this check. macOS can revoke
    # its slave when the session leader exits.
    original = termios.tcgetattr(0)
    code = subprocess.call(argv)
    if code == 0 and termios.tcgetattr(0) != original:
        print("CLI exited without restoring the terminal attributes", file=sys.stderr)
        return 1
    return code if code >= 0 else 128 - code


def copy_output(master):
    try:
        data = os.read(master, 65536)
    except OSError as error:
        if error.errno != errno.EIO:  # Linux may signal final PTY closure with EIO.
            raise
        return False
    if not data:  # A revoked macOS PTY stays readable and returns EOF.
        return False
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()
    return True


def signal_group(child, sig):
    try:
        os.killpg(child.pid, sig)
    except ProcessLookupError:
        pass


def run(argv):
    master, slave = pty.openpty()
    child = None
    try:
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 36, 110, 0, 0))
        command = [sys.executable, __file__, "--attached", *argv]
        child = subprocess.Popen(command, stdin=slave, stdout=slave, stderr=slave,
                                 preexec_fn=take_terminal)
        os.close(slave)
        slave = None
        stdin = sys.stdin.fileno()
        tty_open = True
        while child.poll() is None:
            readable, _, _ = select.select([master, stdin] if tty_open else [stdin], [], [], 0.1)
            if master in readable:
                tty_open = copy_output(master)
            if stdin in readable:
                keys = os.read(stdin, 65536)
                if not keys:
                    return 1
                if tty_open:
                    os.write(master, keys)
        while tty_open and select.select([master], [], [], 0)[0]:
            tty_open = copy_output(master)
        return child.returncode if child.returncode >= 0 else 128 - child.returncode
    finally:
        if child is not None and child.poll() is None:
            signal_group(child, signal.SIGHUP)
            try:
                child.wait(timeout=2)
            except subprocess.TimeoutExpired:
                signal_group(child, signal.SIGKILL)
                child.wait()
        os.close(master)
        if slave is not None:
            os.close(slave)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--attached"]:
        sys.exit(run_attached(sys.argv[2:]))
    sys.exit(run(sys.argv[1:]))
