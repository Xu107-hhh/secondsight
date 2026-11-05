"""Check the exact committed deployment archive without writing or deleting files."""
import argparse
import ast
import io
import posixpath
import re
import shlex
import subprocess
import zipfile
from pathlib import Path


def validate_files(files, repository_files):
    errors = []
    if 'Dockerfile' in files:
        copied = []
        for line in files['Dockerfile'].decode('utf-8').splitlines():
            parts = shlex.split(line)
            if parts and parts[0].upper() == 'COPY':
                copied.extend(parts[1:-1])
        for name in files:
            if '/' not in name and name.endswith('.py') and name not in copied and '.' not in copied:
                errors.append(f'Dockerfile: missing COPY for {name}')
    for name, content in files.items():
        if name.endswith('.py'):
            tree = ast.parse(content.decode('utf-8-sig'), filename=name)
            for node in ast.walk(tree):
                modules = ([node.module] if isinstance(node, ast.ImportFrom) and node.module
                           else [item.name for item in node.names] if isinstance(node, ast.Import) else [])
                for module in modules:
                    target = module.split('.')[0] + '.py'
                    if target in repository_files and target not in files:
                        errors.append(f'{name}: missing local module {target}')
        elif name.endswith('.html'):
            for src in re.findall(r'<script\b[^>]*\bsrc=[\"\']([^\"\']+)', content.decode('utf-8'), re.I):
                if src.startswith(('http:', 'https:', '//', 'data:')):
                    continue
                relative = src.split('?')[0].split('#')[0]
                target = posixpath.normpath(posixpath.join(posixpath.dirname(name), relative))
                if relative.startswith('/'):
                    target = 'web/' + relative.lstrip('/')
                if target not in files:
                    errors.append(f'{name}: missing local script {target}')
    return sorted(set(errors))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ref', default='HEAD')
    args = parser.parse_args()
    repo = Path(__file__).resolve().parents[1]
    def git(*command):
        return subprocess.check_output(['git', '-C', str(repo), *command])
    source = git('rev-parse', args.ref + '^{commit}').decode().strip()
    deployment = ast.parse(git('show', source + ':scripts/deploy_candidate.py').decode('utf-8'))
    allowed = next(ast.literal_eval(node.value) for node in deployment.body
                   if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == 'ALLOW' for t in node.targets))
    tracked = set(git('ls-tree', '-r', '--name-only', source).decode('utf-8').splitlines())
    with zipfile.ZipFile(io.BytesIO(git('archive', '--format=zip', source, '--', *allowed))) as archive:
        files = {name: archive.read(name) for name in archive.namelist() if not name.endswith('/')}
    errors = validate_files(files, tracked)
    if errors:
        raise SystemExit('\n'.join(errors))
    print(f'Runtime archive OK: {len(files)} files from {source}')


if __name__ == '__main__':
    main()
