# Serial bridge for the espLadder helper: raw bytes from stdin go to the serial port, raw bytes from the port go
# to stdout. Run with the Python that PlatformIO installs (it comes with pyserial).
#   python serialbridge.py <port> <baud>
# After the port is open it prints "OPENED" on stderr; any failure prints "ERROR <why>" on stderr and exits.
import sys
import threading

try:
    import serial
except Exception as e:  # pyserial missing
    sys.stderr.write('ERROR pyserial is not available (%s)\n' % e)
    sys.exit(2)

port, baud = sys.argv[1], int(sys.argv[2])
try:
    s = serial.serial_for_url(port, do_not_open=True)   # a device path, or a pyserial URL such as loop:// for tests
    s.baudrate = baud
    s.timeout = 0.05
    s.write_timeout = 5
    # Both lines end up low, which keeps the cable from putting the board into its flashing mode. The computer raises both
    # when it opens the port, and RTS must drop before DTR: RTS high with DTR low is the "restart" signal of an ESP32.
    s.dtr = True
    s.rts = False
    s.open()
    s.dtr = False
except Exception as e:
    sys.stderr.write('ERROR %s\n' % e)
    sys.exit(3)
sys.stderr.write('OPENED\n')
sys.stderr.flush()

out = sys.stdout.buffer


def reader():
    try:
        while True:
            d = s.read(s.in_waiting or 1)
            if d:
                out.write(d)
                out.flush()
    except Exception:
        pass
    try:
        out.close()
    except Exception:
        pass
    import os
    os._exit(0)


threading.Thread(target=reader, daemon=True).start()
try:
    while True:
        d = sys.stdin.buffer.read1(4096)
        if not d:
            break
        s.write(d)
        s.flush()
except Exception as e:
    sys.stderr.write('ERROR %s\n' % e)
try:
    s.close()
except Exception:
    pass
