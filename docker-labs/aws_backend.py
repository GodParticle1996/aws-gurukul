"""Lab ka backend: Moto (default) ya AWS ka official Emulator.

    python3 17-sqs-sns-fanout-dlq/lab.py                      # Moto (pehle jaisa)
    LAB_BACKEND=emulator python3 17-sqs-sns-fanout-dlq/lab.py # AWS Emulator

Emulator pehle ek baar install karo: aws-gurukul/asli/start.sh --check (bina sudo). Har run apna emulator
loopback par naye port par chalata hai, uska HOME lab ke .lab/emu-home mein rehta hai (~/.aws ko nahi chhoota),
telemetry band, aur script khatam hote hi band. Emulator sirf apni banayi keys maanta hai — woh yahin se padhi jaati hain.
"""
import atexit
import configparser
import ctypes
import json
import os
import shutil
import signal
import socket
import ssl
import subprocess
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
EMU_BIN = Path(os.environ.get('ASLI_EMU_BIN', ROOT.parent / 'asli/.emulator/opt/aws-emulator/bin/aws-emulator'))
REGION = 'ap-south-1'


def _die_with_parent():
    # Linux: python mare (SIGKILL bhi) toh kernel emulator ko SIGTERM bhej de.
    try:
        ctypes.CDLL('libc.so.6', use_errno=True).prctl(1, signal.SIGTERM)  # PR_SET_PDEATHSIG = 1
    except OSError:
        pass


def _exit_on_signal(signum, _frame):
    raise SystemExit(128 + signum)  # finally/atexit chalenge, emulator band hoga


def _free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


class Backend:
    """endpoint, client(service), stop(). kind = 'moto' | 'emulator'."""

    def __init__(self, lab_dir):
        self.lab_dir = Path(lab_dir)
        self.kind = os.environ.get('LAB_BACKEND', 'moto').strip().lower()
        if self.kind not in ('moto', 'emulator'):
            raise SystemExit("LAB_BACKEND sirf 'moto' ya 'emulator' ho sakta hai")
        self.label = 'AWS EMULATOR' if self.kind == 'emulator' else 'MOTO'
        self.verify = None
        self._proc = self._server = None
        self._stopped = False
        self.host, self.port = '127.0.0.1', None
        # Lab beech mein mare (exception, Ctrl+C, kill, terminal band) tab bhi server band ho.
        atexit.register(self.stop)
        for sig in (signal.SIGTERM, signal.SIGHUP):
            if signal.getsignal(sig) in (signal.SIG_DFL, None):
                signal.signal(sig, _exit_on_signal)
        try:
            (self._start_emulator if self.kind == 'emulator' else self._start_moto)()
        except BaseException:
            self.stop()
            raise
        self.endpoint = ('https' if self.kind == 'emulator' else 'http') + f'://{self.host}:{self.port}'

    @property
    def emulator(self):
        return self.kind == 'emulator'

    def _start_moto(self):
        import logging
        from moto.server import ThreadedMotoServer
        logging.getLogger('werkzeug').setLevel(logging.ERROR)
        os.environ.update(AWS_ACCESS_KEY_ID='test', AWS_SECRET_ACCESS_KEY='test')
        self.keys = ('test', 'test')
        self._server = ThreadedMotoServer(ip_address='127.0.0.1', port=0, verbose=False)
        self._server.start()
        self.host, self.port = self._server.get_host_and_port()

    def _start_emulator(self):
        if not EMU_BIN.is_file():
            raise SystemExit(f'AWS Emulator nahi mila ({EMU_BIN}). Pehle chalao: aws-gurukul/asli/start.sh --check')
        home = self.lab_dir / 'emu-home'
        shutil.rmtree(home, ignore_errors=True)
        home.mkdir(parents=True)
        # Emulator HTTPS par loopback hai — user ka HTTPS_PROXY ise proxy ko na bheje.
        for key in ('NO_PROXY', 'no_proxy'):
            have = [h for h in os.environ.get(key, '').split(',') if h]
            os.environ[key] = ','.join(have + [h for h in ('127.0.0.1', 'localhost') if h not in have])
        self.log = home / 'emulator.log'
        env = {'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'HOME': str(home), 'EMULATOR_TELEMETRY': 'off'}
        for attempt in range(3):  # free port aur emulator ke bind ke beech koi aur port le le, toh dobara
            self.port = _free_port()
            with open(self.log, 'ab') as out:
                self._proc = subprocess.Popen([str(EMU_BIN), '-p', str(self.port), '--telemetry', 'off', '-b', '127.0.0.1',
                                               '--idle-timeout', '900'], env=env, stdout=out, stderr=out,
                                              preexec_fn=_die_with_parent)
            time.sleep(0.5)
            if self._proc.poll() is None:
                break
        folder = home / '.aws' / 'emulator' / str(self.port)
        ca = folder / 'ca.pem'
        for _ in range(80):
            if self._proc.poll() is not None:
                raise SystemExit('AWS Emulator start nahi hua (exit %s). Log: %s\n%s' % (self._proc.returncode, self.log, self._tail()))
            if ca.is_file() and (folder / 'emulator_credentials').is_file():
                try:
                    ctx = ssl.create_default_context(cafile=str(ca))
                    with urllib.request.urlopen(f'https://127.0.0.1:{self.port}/__admin/health', context=ctx, timeout=2) as r:
                        if r.status == 200:
                            break
                except OSError:
                    pass
            time.sleep(0.25)
        else:
            raise SystemExit('AWS Emulator health check fail (20 s). Proxy ya firewall? Log: %s\n%s' % (self.log, self._tail()))
        creds = configparser.ConfigParser()
        creds.read(folder / 'emulator_credentials')
        self.keys = (creds['default']['aws_access_key_id'], creds['default']['aws_secret_access_key'])
        self.verify = str(ca)
        # CLI subprocess (awscli) bhi yahi keys aur CA use kare.
        os.environ.update(AWS_ACCESS_KEY_ID=self.keys[0], AWS_SECRET_ACCESS_KEY=self.keys[1], AWS_CA_BUNDLE=str(ca))

    def _tail(self, lines=8):
        try:
            return '\n'.join(self.log.read_text(errors='replace').splitlines()[-lines:])
        except OSError:
            return ''

    def client(self, service, region=REGION):
        import boto3
        return boto3.client(service, endpoint_url=self.endpoint, region_name=region, aws_access_key_id=self.keys[0],
                            aws_secret_access_key=self.keys[1], verify=self.verify)

    def settle(self, seconds=1.5):
        """Emulator mein SNS/EventBridge delivery async hai; Moto mein turant. Sirf emulator par ruko."""
        if self.emulator:
            time.sleep(seconds)

    def stop(self):
        if self._stopped:
            return f'OWNED {self.label} STOPPED / LISTENER CLOSED'
        self._stopped = True
        if self._server:
            self._server.stop()
            self._server._server.server_close()
        if self._proc and self._proc.poll() is None:
            self._proc.terminate()
            try:
                self._proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self._proc.kill()
                self._proc.wait()
        if self.port:
            try:
                with socket.create_connection((self.host, self.port), timeout=.5):
                    raise AssertionError('owned listener still open')
            except OSError:
                pass
        return f'OWNED {self.label} STOPPED / LISTENER CLOSED'

    def describe(self):
        return json.dumps({'backend': self.kind, 'endpoint': self.endpoint})


def start_backend(lab_dir):
    return Backend(lab_dir)
