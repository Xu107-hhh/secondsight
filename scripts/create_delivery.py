"""Create an immutable, source-only recovery bundle and a stage manifest. No deletion."""
import argparse
import hashlib
import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stage', required=True)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--ref', default='HEAD')
    parser.add_argument('--deployment-record', type=Path)
    parser.add_argument('--evidence', action='append', default=[])
    parser.add_argument('--known-limit', action='append', default=[])
    args = parser.parse_args()
    repo = Path(__file__).resolve().parents[1]
    def git(*command):
        return subprocess.check_output(['git', '-C', str(repo), *command], encoding='utf-8').strip()
    source = git('rev-parse', args.ref + '^{commit}')
    if source != git('rev-parse', 'HEAD'):
        raise SystemExit('Check out the requested source in a separate worktree before backing it up.')
    version = git('show', source + ':VERSION')
    output = args.output.resolve()
    if output.exists():
        raise SystemExit('Output already exists; choose a new stage directory. Nothing was overwritten.')
    output.mkdir(parents=True)
    bundle, archive = output / 'source-history.bundle', output / 'source.zip'
    git('bundle', 'create', str(bundle), 'HEAD')
    git('bundle', 'verify', str(bundle))
    git('archive', '--format=zip', '--output=' + str(archive), source)
    deployment = {}
    if args.deployment_record:
        deployment = json.loads(args.deployment_record.read_text(encoding='utf-8-sig'))
        if deployment.get('source_commit') != source:
            raise SystemExit('Deployment record source does not match; source backup kept, stage not certified.')
    manifest = {
        'stage': args.stage, 'version': version, 'source_commit': source,
        'source_tags': git('tag', '--points-at', source).splitlines(),
        'created_at': datetime.now(timezone.utc).isoformat(),
        'deployed_source_commit': deployment.get('source_commit'),
        'deployment_commit': deployment.get('deployment_commit'),
        'previous_deployment_commit': deployment.get('previous_deployment_commit'),
        'candidate': deployment.get('candidate'), 'evidence_paths': args.evidence,
        'known_limits': args.known_limit,
        'packages': [{'name': path.name, 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
                      'bytes': path.stat().st_size} for path in (bundle, archive)],
        'scope': 'Committed source history and source snapshot only; no credentials, environment or user media copied.'
    }
    (output / 'release-manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'source_commit': source, 'version': version, 'manifest': str(output / 'release-manifest.json')}, ensure_ascii=False))


if __name__ == '__main__':
    main()
