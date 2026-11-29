"""Static checks for builder Python (design OEP_AGENT_CAPABILITY_BUILDER A.6). Parses only; never runs the code.

Input on stdin: {"files": {"path.py": "source", ...}}. Output: {"findings": [...]} with path, line and message.
Tier 1 code runs in the sandbox, so process, native, network and dynamic-execution facilities are rejected up front.
"""

import ast
import json
import sys

BANNED_MODULES = {
    "subprocess": "starts processes", "multiprocessing": "starts processes", "ctypes": "loads native code",
    "cffi": "loads native code", "socket": "opens network connections", "ssl": "opens network connections",
    "http.client": "opens network connections", "urllib.request": "opens network connections", "requests": "opens network connections",
    "httpx": "opens network connections", "ftplib": "opens network connections", "smtplib": "opens network connections",
    "telnetlib": "opens network connections", "asyncio.subprocess": "starts processes", "_winapi": "calls Windows APIs",
    "winreg": "reads or changes the registry", "msvcrt": "calls Windows APIs", "pty": "starts processes",
}
BANNED_OS = {"system", "popen", "startfile", "fork", "forkpty", "kill", "execl", "execle", "execlp", "execlpe", "execv", "execve",
             "execvp", "execvpe", "spawnl", "spawnle", "spawnlp", "spawnlpe", "spawnv", "spawnve", "spawnvp", "spawnvpe"}
DYNAMIC = {"eval", "exec", "compile", "__import__"}


def banned(module):
    for name, reason in BANNED_MODULES.items():
        if module == name or module.startswith(name + "."):
            return reason
    return None


def literal(node):
    return isinstance(node, ast.Constant) and isinstance(node.value, str)


def check(path, source):
    findings = []

    def add(node, message, rule):
        findings.append({"id": rule, "severity": "error", "file": path, "line": getattr(node, "lineno", None), "message": message})

    try:
        tree = ast.parse(source, filename=path)
    except SyntaxError as error:
        return [{"id": "static.python.syntax", "severity": "error", "file": path, "line": error.lineno,
                 "message": "Syntax error: %s" % error.msg}]
    os_aliases = {"os"}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                reason = banned(alias.name)
                if reason:
                    add(node, "import %s is not allowed in the sandbox (%s)" % (alias.name, reason), "static.python.import")
                if alias.name == "os" and alias.asname:
                    os_aliases.add(alias.asname)
        elif isinstance(node, ast.ImportFrom):
            module = node.module or ""
            reason = banned(module)
            if reason:
                add(node, "from %s import is not allowed in the sandbox (%s)" % (module, reason), "static.python.import")
            for alias in node.names:
                full = module + "." + alias.name
                reason = banned(full)
                if reason and not banned(module):
                    add(node, "%s is not allowed in the sandbox (%s)" % (full, reason), "static.python.import")
                if module == "os" and alias.name in BANNED_OS:
                    add(node, "os.%s is not allowed in the sandbox (starts processes)" % alias.name, "static.python.process")
        elif isinstance(node, ast.Attribute):
            if isinstance(node.value, ast.Name) and node.value.id in os_aliases and node.attr in BANNED_OS:
                add(node, "os.%s is not allowed in the sandbox (starts processes)" % node.attr, "static.python.process")
        elif isinstance(node, ast.Call):
            function = node.func
            name = function.id if isinstance(function, ast.Name) else None
            if name in DYNAMIC and not (node.args and literal(node.args[0])):
                add(node, "%s() with non-literal input is not allowed" % name, "static.python.dynamic")
            if isinstance(function, ast.Attribute) and function.attr == "import_module" and not (node.args and literal(node.args[0])):
                add(node, "importlib.import_module() needs a literal module name", "static.python.dynamic")
            if name in ("__import__",) and node.args and literal(node.args[0]):
                reason = banned(node.args[0].value)
                if reason:
                    add(node, "__import__(%r) is not allowed (%s)" % (node.args[0].value, reason), "static.python.import")
    return findings


def main():
    request = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    findings = []
    for path, source in sorted(request["files"].items()):
        findings.extend(check(path, source))
    sys.stdout.write(json.dumps({"findings": findings[:200]}))


if __name__ == "__main__":
    main()
