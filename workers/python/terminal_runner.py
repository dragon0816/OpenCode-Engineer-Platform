"""Run the allowed Python command forms in the builder AppContainer."""

import ast
import builtins
import contextlib
import importlib.machinery
import io
import os
import runpy
import shutil
import sys
import tempfile
import traceback
from pathlib import Path

from sandbox_runner import BoundedText


FORBIDDEN_MODULES = {
    '_ctypes', '_winapi', 'ctypes', 'ftplib', 'http', 'marshal', 'multiprocessing',
    'pip', 'requests', 'subprocess', 'urllib', 'winreg',
}
FORBIDDEN_NAMES = {'compile', 'eval', 'exec', '__import__', '__builtins__', '__stdin__', '__stdout__', '__stderr__'}
FORBIDDEN_EVENTS = {
    'ctypes.dlopen', 'ctypes.dlsym', 'ctypes.dlsym/handle', 'os.add_dll_directory',
    'os.link', 'os.symlink', 'os.system', 'os.startfile', 'os.startfile/2',
    'subprocess.Popen', 'tempfile.mktemp', 'sys.settrace', 'sys.setprofile',
}


class CommandRefused(PermissionError):
    pass


def validate_source(source, filename):
    tree = ast.parse(source, filename)
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            modules = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom) and not node.level:
            modules = [node.module or '']
        else:
            modules = []
        if any(name.split('.')[0] in FORBIDDEN_MODULES for name in modules):
            raise CommandRefused('This Python import is unavailable.')
        if isinstance(node, ast.Name) and node.id in FORBIDDEN_NAMES or (
            isinstance(node, ast.Attribute) and node.attr in FORBIDDEN_NAMES
        ):
            raise CommandRefused('Dynamic Python execution is unavailable.')
    return compile(tree, filename, 'exec')


def normalized_path(value):
    path = str(Path(value).resolve())
    if path.startswith('\\\\?\\UNC\\'):
        path = '\\\\' + path[8:]
    elif path.startswith('\\\\?\\'):
        path = path[4:]
    return Path(path)


class ProjectSource(importlib.machinery.SourceFileLoader):
    def get_code(self, fullname):
        path = self.get_filename(fullname)
        return validate_source(self.get_data(path), path)


class ProjectImports:
    def __init__(self, project):
        self.project = normalized_path(project)

    def find_spec(self, fullname, path=None, target=None):
        spec = importlib.machinery.PathFinder.find_spec(fullname, path, target)
        if spec and spec.origin and normalized_path(spec.origin).is_relative_to(self.project):
            if not isinstance(spec.loader, importlib.machinery.SourceFileLoader):
                raise CommandRefused('Only Python source modules can be loaded from the project.')
            spec.loader = ProjectSource(fullname, spec.origin)
        return spec


def policy(project, runtime):
    write_flags = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND
    project, runtime = normalized_path(project), normalized_path(runtime)

    def inside(value, root):
        return isinstance(value, (str, bytes, os.PathLike)) and normalized_path(os.fsdecode(value)).is_relative_to(root)

    def audit(event, args):
        if event in FORBIDDEN_EVENTS or event.startswith(('winreg.', 'os.exec', 'os.spawn')):
            raise CommandRefused('This operation is unavailable in the isolated terminal.')
        if event == 'import':
            name, filename = args[:2]
            if name.split('.')[0] in FORBIDDEN_MODULES or filename and (not inside(filename, runtime) or inside(filename, project)):
                raise CommandRefused('This Python import is unavailable.')
        if event == 'open' and not isinstance(args[0], int):
            path, _, flags = args
            if not inside(path, project) and (flags & write_flags or not inside(path, runtime)):
                raise PermissionError('This file is outside the isolated project.')
        if event in ('os.chdir', 'os.listdir', 'os.scandir') and args[0] is not None and not isinstance(args[0], int):
            if not inside(args[0], project) and not inside(args[0], runtime):
                raise PermissionError('This folder is outside the isolated project.')

    return audit


def run(request):
    runtime = Path(__file__).resolve().parents[1]
    project = runtime / 'workspace' / 'project'
    os.chdir(project)
    scratch = project / 'output' / '.oep-tmp'
    scratch.mkdir()
    tempfile.tempdir = str(scratch)
    os.environ['TEMP'] = os.environ['TMP'] = str(scratch)
    stdout, stderr = BoundedText(request['captureLimit']), BoundedText(request['captureLimit'])
    exit_code = 0
    denied = False
    args = request['args']
    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
        try:
            if args[0] in ('-V', '--version'):
                print('Python ' + sys.version.split()[0])
            else:
                for name in FORBIDDEN_MODULES:
                    sys.modules.pop(name, None)
                sys.addaudithook(policy(project, runtime))
                sys.stdin = io.StringIO()
                sys.path.append(str(project))
                sys.meta_path.remove(importlib.machinery.PathFinder)
                sys.meta_path.append(ProjectImports(project))
                if args[:2] == ['-m', 'unittest']:
                    sys.argv = ['unittest', *args[2:]]
                    runpy.run_module('unittest', run_name='__main__', alter_sys=True)
                else:
                    inline = args[0] == '-c'
                    filename = '<string>' if inline else str(project / args[0])
                    sys.argv = ['-c', *args[2:]] if inline else args
                    source = args[1] if inline else Path(filename).read_bytes()
                    available = {name: value for name, value in vars(builtins).items() if name not in FORBIDDEN_NAMES}
                    available['__import__'] = builtins.__import__
                    exec(validate_source(source, filename), {'__name__': '__main__', '__file__': filename, '__builtins__': available})
        except CommandRefused as error:
            denied = True
            exit_code = 1
            print(error, file=sys.stderr)
        except SystemExit as stop:
            if stop.code not in (None, 0):
                exit_code = stop.code if type(stop.code) is int and 0 < stop.code <= 255 else 1
                if not isinstance(stop.code, int):
                    print(stop.code, file=sys.stderr)
        except BaseException:
            exit_code = 1
            traceback.print_exc(limit=6)
    shutil.rmtree(scratch, ignore_errors=True)
    return {'stdout': stdout.getvalue(), 'stderr': stderr.getvalue(), 'exitCode': exit_code,
            'truncated': stdout.truncated or stderr.truncated, 'denied': denied}
