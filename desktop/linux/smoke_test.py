"""Exercise the installed Linux desktop with an isolated, disposable profile."""

import json
import sys

from gi.repository import GLib, WebKit2


MAIN_SCRIPT = """
void (async () => {
    if (!document.querySelector('#tab-radio')) throw Error('Missing survey application');
    for (const api of ['reading', 'scan']) {
        const response = await fetch('/api/' + api);
        const report = await response.json();
        if (typeof report.ok !== 'boolean' || response.status !== (report.ok ? 200 : 503)) {
            throw Error('Unexpected radio response: ' + api + ' ' + response.status);
        }
    }
    const project = {id: 'linux-smoke', name: 'Test survey', demo: false, plan: null, points: [], radioScans: []};
    await AtlasStore.saveProject(project);
    if (!(await AtlasStore.listProjects()).some(row => row.id === project.id)) throw Error('IndexedDB readback');
    await AtlasExports.downloadBackup(project);
    const network = {ssid: 'Fixture Wi-Fi', bssid: '00:00:5e:00:53:12', band: '2.4',
                     channel: 6, centerMHz: 2437, widthMHz: 20, rssi: -56, phyModes: ['n']};
    const host = AtlasGraphHost.create({
        model: () => ({contextId: 'smoke', contextLabel: 'Kali smoke test',
                       scan: {scannedAt: new Date().toISOString(), networks: [network]}}),
        command: (kind, action) => {
            if (kind === 'channel' && action === 'rescan') document.title = 'atlas-test:graph-ok';
        },
        closed: () => {}, error: message => { document.title = 'atlas-test:error:' + message; }
    });
    await host.open('channel');
})().catch(e => { document.title = 'atlas-test:error:' + e.message; });
"""

GRAPH_SCRIPT = """
void (async () => {
    for (let i = 0; i < 200; i++) {
        if (document.querySelector('#context')?.textContent === 'Kali smoke test' &&
            document.querySelector('.rc-channel-plot svg .rc-trace')) {
            document.querySelector('#once').click();
            return;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw Error('Graph missing opener or survey state');
})().catch(e => { document.title = 'atlas-test:error:' + e.message; });
"""


class SmokeTest:
    def __init__(self, application, directory):
        self.app = application
        self.directory = directory
        self.graph_ok = False
        self.export_ok = False
        self.app.exit_code = 1
        GLib.timeout_add_seconds(100, self.fail, "Desktop smoke test timed out")

    def fail(self, reason):
        print(reason, file=sys.stderr, flush=True)
        self.app.quit()
        return GLib.SOURCE_REMOVE

    def watch(self, view, kind):
        view.connect("notify::title", self.title_changed)
        view.connect("load-changed", self.loaded, kind)
        view.connect("web-process-terminated", lambda _, reason: self.fail("Web process exited: " + str(reason)))

    def loaded(self, view, event, kind):
        if event == WebKit2.LoadEvent.FINISHED:
            view.evaluate_javascript(GRAPH_SCRIPT if kind else MAIN_SCRIPT, -1, None, None, None, None, None)

    def title_changed(self, view, _):
        title = view.get_title() or ""
        if title.startswith("atlas-test:error:"):
            self.fail(title)
        elif title == "atlas-test:graph-ok":
            self.graph_ok = True
            self.check_results()

    def download_finished(self, _):
        try:
            data = json.loads((self.directory / "backup.json").read_text(encoding="utf-8"))
            if data["project"]["id"] != "linux-smoke":
                raise ValueError("Unexpected backup contents")
        except (OSError, KeyError, ValueError) as error:
            self.fail(str(error))
            return
        self.export_ok = True
        self.check_results()

    def check_results(self):
        if self.graph_ok and self.export_ok:
            print("PASS: Linux desktop, Wi-Fi API responses, IndexedDB, JSON export and graph round trip.", flush=True)
            self.app.exit_code = 0
            self.app.quit()
