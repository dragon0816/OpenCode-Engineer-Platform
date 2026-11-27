# Synthetic stand-in for searx.webapp, started through OEP's real launcher in tests. No network access.
import json
import os
import re
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

settings = open(os.environ['SEARXNG_SETTINGS_PATH'], encoding='utf-8').read()
port = int(re.search(r'^\s*port:\s*(\d+)\s*$', settings, re.M).group(1))
secret = os.environ.get('SEARXNG_SECRET', '')
import pwd  # noqa: E402,F401 - on Windows this works only through OEP's shim on sys.path
if os.environ.get('OEP_FAKE_SEARXNG_FAIL') or len(secret) != 64:
    sys.exit(3)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header('content-type', 'application/json')
        self.send_header('content-length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        url = urlparse(self.path)
        if url.path == '/healthz':
            return self.reply(200, {'status': 'ok'})
        if url.path == '/search':
            query = parse_qs(url.query)
            q = query.get('q', [''])[0]
            if query.get('format') != ['json']:
                return self.reply(400, {})
            results = [] if 'nothing' in q else [
                {'url': 'https://weather.example.org/taipei', 'title': 'Synthetic weather for ' + q, 'content': 'Synthetic forecast.',
                 'engines': ['bing'], 'publishedDate': None},
                {'url': 'https://encyclopedia.example.org/Taipei', 'title': 'Synthetic encyclopedia', 'content': 'Synthetic entry.',
                 'engines': ['wikipedia']},
            ]
            return self.reply(200, {'query': q, 'language': query.get('language', [''])[0], 'results': results,
                                    'unresponsive_engines': [['wikidata', 'timeout']]})
        self.reply(404, {})


ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever()
