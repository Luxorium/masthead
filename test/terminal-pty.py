"""Bridge pipes from the test runner to a real POSIX controlling terminal."""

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


def run(argv):
    master, slave = pty.openpty()
    child = None
    try:
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 36, 110, 0, 0))
        original = termios.tcgetattr(slave)
        child = subprocess.Popen(argv, stdin=slave, stdout=slave, stderr=slave,
                                 preexec_fn=take_terminal)
        stdin = sys.stdin.fileno()
        while child.poll() is None:
            readable, _, _ = select.select([master, stdin], [], [], 0.1)
            if master in readable:
                sys.stdout.buffer.write(os.read(master, 65536))
                sys.stdout.buffer.flush()
            if stdin in readable:
                keys = os.read(stdin, 65536)
                if not keys:
                    return 1
                os.write(master, keys)
        while select.select([master], [], [], 0)[0]:
            sys.stdout.buffer.write(os.read(master, 65536))
        sys.stdout.buffer.flush()
        if child.returncode == 0 and termios.tcgetattr(slave) != original:
            print("CLI exited without restoring the terminal attributes", file=sys.stderr)
            return 1
        return child.returncode if child.returncode >= 0 else 128 - child.returncode
    finally:
        if child is not None and child.poll() is None:
            child.send_signal(signal.SIGHUP)
            try:
                child.wait(timeout=2)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        os.close(master)
        os.close(slave)


if __name__ == "__main__":
    sys.exit(run(sys.argv[1:]))
