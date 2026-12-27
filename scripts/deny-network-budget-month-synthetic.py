"""Restrict a fresh, offline synthetic SDK acceptance child; never grants permissions."""
import ctypes
import errno
import os
import resource
import socket
import stat
import sys


def require(condition):
    if not condition:
        raise RuntimeError("Cannot establish the offline synthetic network restriction.")


def restrict_network():
    require(all(not stat.S_ISSOCK(os.fstat(fd).st_mode) for fd in (0, 1, 2)))
    limit = resource.getrlimit(resource.RLIMIT_NOFILE)[0]
    require(limit != resource.RLIM_INFINITY)
    os.closerange(3, limit)
    lib = ctypes.CDLL("libseccomp.so.2", use_errno=True)
    lib.seccomp_init.argtypes = [ctypes.c_uint32]
    lib.seccomp_init.restype = ctypes.c_void_p
    lib.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    lib.seccomp_syscall_resolve_name.restype = ctypes.c_int
    lib.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
    lib.seccomp_rule_add.restype = ctypes.c_int
    lib.seccomp_load.argtypes = [ctypes.c_void_p]
    lib.seccomp_load.restype = ctypes.c_int
    lib.seccomp_release.argtypes = [ctypes.c_void_p]
    context = lib.seccomp_init(0x7fff0000)  # Allow other operations under the runner's existing restrictions.
    require(context)
    deny = 0x00050000 | errno.EPERM
    mandatory = (
        "socket", "socketpair", "connect", "bind", "listen", "accept", "accept4",
        "sendto", "sendmsg", "sendmmsg", "recvfrom", "recvmsg", "recvmmsg",
        "io_uring_setup", "io_uring_enter", "io_uring_register",
    )
    try:
        for name in (*mandatory, "socketcall"):
            syscall = lib.seccomp_syscall_resolve_name(name.encode())
            if syscall < 0:
                require(name == "socketcall")
                continue
            require(lib.seccomp_rule_add(context, deny, syscall, 0) == 0)
        require(lib.seccomp_load(context) == 0)
    finally:
        lib.seccomp_release(context)
    for domain in (socket.AF_INET, socket.AF_INET6, socket.AF_UNIX):
        try:
            with socket.socket(domain, socket.SOCK_STREAM):
                require(False)
        except PermissionError as error:
            require(error.errno == errno.EPERM)


if __name__ == "__main__":
    require(os.environ.get("PB_OFFLINE_SYNTHETIC_ACCEPTANCE") == "1")
    require(len(sys.argv) == 6 and os.path.basename(sys.argv[2]) == "budget-month-offline-fixture.mjs")
    restrict_network()
    print("OFFLINE_SECCOMP_SOCKET_DENIAL_OK", flush=True)
    os.execv(sys.argv[1], sys.argv[1:])
