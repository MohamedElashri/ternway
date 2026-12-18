"""Disposable FTPS peer for TLS-required browsing and transfer tests."""
import socket
import ssl
import sys
from pathlib import Path

root = Path(sys.argv[1])
implicit = sys.argv[2] == "implicit"
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain(root / "cert.pem", root / "key.pem")
files = {"read me.txt": b"fixture download\x00\xff"}


def serve(control):
    encrypted = implicit
    if implicit:
        control = context.wrap_socket(control, server_side=True)
    stream = control.makefile("rb")
    data_listener = None
    staged = None
    private_data = False

    def reply(text):
        control.sendall((text + "\r\n").encode())

    try:
        reply("220 FTPS fixture")
        while line := stream.readline():
            method, _, arg = line.decode().rstrip("\r\n").partition(" ")
            if method == "AUTH" and not encrypted:
                reply("234 Begin TLS")
                stream.close()
                control = context.wrap_socket(control, server_side=True)
                encrypted = True
                stream = control.makefile("rb")
                continue
            if method in {"USER", "PASS"} and not encrypted:
                raise AssertionError("FTPS sent credentials before TLS")
            if method == "QUIT":
                reply("221 Goodbye")
                break
            data_listener, staged, private_data = request(
                method, arg, reply, data_listener, staged, private_data
            )
    finally:
        stream.close()
        control.close()
        if data_listener is not None:
            data_listener.close()

def request(method, arg, reply, listener, staged, private_data):
    if method == "USER":
        reply("331 Password required")
    elif method == "PASS":
        reply("230 Logged in" if arg == 'fixture:pass"word' else "530 Invalid credentials")
    elif method == "PWD":
        reply('257 "/"')
    elif method == "PROT":
        private_data = arg == "P"
        reply("200 Protection set")
    elif method == "EPSV":
        if listener is not None:
            listener.close()
        listener = socket.create_server(("127.0.0.1", 0))
        listener.settimeout(4)
        reply(f"229 Entering Extended Passive Mode (|||{listener.getsockname()[1]}|)")
    elif method == "SIZE":
        reply(f"213 {len(files[arg])}" if arg in files else "550 File unavailable")
    elif method in {"MLSD", "RETR", "STOR"}:
        assert private_data
        reply("150 Data transfer ready")
        connection, _ = listener.accept()
        connection.settimeout(4)
        with context.wrap_socket(connection, server_side=True) as channel:
            if method == "STOR":
                with channel.makefile("rb") as source:
                    files[arg] = source.read()
            elif method == "RETR":
                channel.sendall(files[arg])
            else:
                listing = "".join(f"type=file;size={len(data)}; {name}\r\n" for name, data in files.items())
                channel.sendall(listing.encode())
            try:
                # End the data stream with TLS close_notify before closing the socket.
                channel.unwrap().close()
            except (BrokenPipeError, ConnectionResetError, ssl.SSLEOFError):
                # Some upload clients close the data socket after sending the payload.
                if method != "STOR":
                    raise
        listener.close()
        listener = None
        reply("226 Transfer done")
    elif method == "RNFR":
        staged = arg
        reply("350 Rename target expected")
    elif method == "RNTO":
        files[arg] = files.pop(staged)
        reply("250 Renamed")
    elif method == "DELE":
        files.pop(arg, None)
        reply("250 Deleted")
    else:
        reply("200 OK")
    return listener, staged, private_data


with socket.create_server(("127.0.0.1", 0)) as control_listener:
    print(control_listener.getsockname()[1], flush=True)
    while True:
        control, _ = control_listener.accept()
        control.settimeout(6)
        try:
            serve(control)
        except (OSError, EOFError):
            control.close()
