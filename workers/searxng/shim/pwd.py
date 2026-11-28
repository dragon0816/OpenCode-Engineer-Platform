# OEP shim: searx/valkeydb.py imports the Unix-only pwd module, but only uses it to name the user in a log message
# when Valkey is unreachable. OEP disables Valkey. Upstream fix would be a guarded import.
import collections, getpass
struct_passwd = collections.namedtuple('struct_passwd', 'pw_name pw_passwd pw_uid pw_gid pw_gecos pw_dir pw_shell')
def getpwuid(uid):
    return struct_passwd(getpass.getuser(), 'x', uid, uid, '', '', '')
